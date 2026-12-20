import { useState, useEffect, useRef, useCallback } from 'react';
import { getSocket } from '../services/socket';
import { getAuthToken } from '../services/api';

const ICE_SERVERS = {
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
    { urls: 'stun:stun2.l.google.com:19302' }
  ]
};

export function useWebRTC({
  roomCode,
  userName,
  isHost,
  clientSessionId = null,
  forceParticipant = false,
  initialParticipantId = null,
  initialStream = null,
  onCallEnded
}) {
  const socket = getSocket();

  // Streams
  const [localStream, setLocalStream] = useState(null);
  const [localParticipantId, setLocalParticipantId] = useState(initialParticipantId || null);

  useEffect(() => {
    if (initialParticipantId && !localParticipantId) {
      setLocalParticipantId(initialParticipantId);
    }
  }, [initialParticipantId, localParticipantId]);

  // Remote peers: Array of { peerId, peerName, participantId, userId, email, isHost, canViewSecurity, stream }
  const [remotePeers, setRemotePeers] = useState([]);

  // Shared screens: local user captures & remote peer screen streams
  const [localScreenShares, setLocalScreenShares] = useState([]);
  const [roomScreenSharesMeta, setRoomScreenSharesMeta] = useState([]);
  const [remoteScreenShares, setRemoteScreenShares] = useState([]);
  const [lastStoppedScreenId, setLastStoppedScreenId] = useState(null);

  // Call status
  const [callStatus, setCallStatus] = useState('requesting-media');
  const [statusMessage, setStatusMessage] = useState('Requesting camera & microphone...');

  // Media track controls
  const [isMuted, setIsMuted] = useState(false);
  const [isCameraOff, setIsCameraOff] = useState(false);

  // Permission handling
  const [permissionError, setPermissionError] = useState(null);

  // WebRTC mesh refs
  // Map of peerId -> RTCPeerConnection
  const peerConnectionsRef = useRef(new Map());
  // Map of peerId -> Array of queued RTCIceCandidate
  const iceCandidatesQueueRef = useRef(new Map());
  // Map of peerId -> peerName
  const peerNamesRef = useRef(new Map());
  // Map of peerId -> { userId, isHost }
  const peerMetaRef = useRef(new Map());
  const localStreamRef = useRef(null);

  // Screen sharing refs (separate from camera/mic so ongoing video/audio call never breaks)
  const localScreenSharesRef = useRef([]); // Array of local share objects
  const screenSendersRef = useRef(new Map()); // sourceId -> Array<{ peerId, sender }>
  const roomScreenMetaByStreamRef = useRef(new Map()); // streamId -> meta
  const remoteCameraStreamIdsRef = useRef(new Map()); // peerId -> primary camera streamId
  const remoteStreamsByIdRef = useRef(new Map()); // streamId -> MediaStream
  const shareCounterRef = useRef(0);

  const syncRemoteScreenShares = useCallback(() => {
    const metaList = Array.from(roomScreenMetaByStreamRef.current.values());
    const localIds = new Set(localScreenSharesRef.current.map((s) => s.sourceId));
    const resolved = [];
    metaList.forEach((meta) => {
      if (localIds.has(meta.sourceId)) return;
      const stream = meta.streamId ? remoteStreamsByIdRef.current.get(meta.streamId) : null;
      if (stream) {
        resolved.push({
          ...meta,
          stream,
          isLocal: false
        });
      }
    });
    setRemoteScreenShares(resolved);
  }, []);

  // 1. Acquire Local Media (Reuse pre-verified MediaStream if already captured seamlessly)
  const initLocalMedia = useCallback(async () => {
    setPermissionError(null);

    if (
      initialStream &&
      typeof initialStream.getTracks === 'function' &&
      initialStream.getTracks().some((t) => t.readyState === 'live')
    ) {
      localStreamRef.current = initialStream;
      setLocalStream(initialStream);
      if (isHost) {
        setCallStatus('waiting-peer');
        setStatusMessage('Waiting for participants to join (up to 5)...');
      } else {
        setCallStatus('connecting');
        setStatusMessage('Connecting to room...');
      }
      return initialStream;
    }

    setCallStatus('requesting-media');
    setStatusMessage('Requesting camera and microphone access...');

    try {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        throw new Error('MediaDevices API not supported on this browser or context.');
      }

      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          width: { ideal: 1280 },
          height: { ideal: 720 },
          facingMode: 'user'
        },
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true
        }
      });

      localStreamRef.current = stream;
      setLocalStream(stream);

      if (isHost) {
        setCallStatus('waiting-peer');
        setStatusMessage('Waiting for participants to join (up to 5)...');
      } else {
        setCallStatus('connecting');
        setStatusMessage('Connecting to room...');
      }

      return stream;
    } catch (err) {
      console.error('[WebRTC] Media access error:', err);
      let userFriendlyError = 'Could not access camera or microphone.';

      if (err.name === 'NotAllowedError' || err.name === 'PermissionDeniedError') {
        userFriendlyError = 'Camera and Microphone permissions were denied. Please allow device access in browser settings to continue.';
      } else if (err.name === 'NotFoundError' || err.name === 'DevicesNotFoundError') {
        userFriendlyError = 'No camera or microphone found on your device. Please plug in a media device and try again.';
      } else if (err.name === 'NotReadableError' || err.name === 'TrackStartError') {
        userFriendlyError = 'Camera or microphone is already in use by another application. Please close other apps and try again.';
      }

      setPermissionError(userFriendlyError);
      setCallStatus('failed');
      setStatusMessage('Permission Denied');
      return null;
    }
  }, [initialStream, isHost]);

  const cleanupCallResources = useCallback(() => {
    if (localStreamRef.current) {
      localStreamRef.current.getTracks().forEach((track) => track.stop());
      localStreamRef.current = null;
    }
    localScreenSharesRef.current.forEach((share) => {
      try {
        if (share.track) share.track.onended = null;
        share.stream?.getTracks().forEach((t) => t.stop());
        if (roomCode) socket.emit('screen-share-stopped', { roomCode, sourceId: share.sourceId });
      } catch (_) {}
    });
    localScreenSharesRef.current = [];
    screenSendersRef.current.clear();
    setLocalScreenShares([]);
    setRemoteScreenShares([]);
    setRoomScreenSharesMeta([]);
    setLocalStream(null);
    setRemotePeers([]);

    peerConnectionsRef.current.forEach((pc) => {
      try { pc.close(); } catch (_) {}
    });
    peerConnectionsRef.current.clear();
    iceCandidatesQueueRef.current.clear();
  }, [roomCode, socket]);

  // Helper to create or get an RTCPeerConnection for a given peer
  const getOrCreatePeerConnection = useCallback((targetPeerId, targetPeerName) => {
    if (peerConnectionsRef.current.has(targetPeerId)) {
      return peerConnectionsRef.current.get(targetPeerId);
    }

    if (targetPeerName) {
      peerNamesRef.current.set(targetPeerId, targetPeerName);
    }

    const pc = new RTCPeerConnection(ICE_SERVERS);
    peerConnectionsRef.current.set(targetPeerId, pc);

    // Attach local camera & mic tracks
    if (localStreamRef.current) {
      localStreamRef.current.getTracks().forEach((track) => {
        pc.addTrack(track, localStreamRef.current);
      });
    }

    // Attach any currently active local shared-screen tracks cleanly alongside camera
    localScreenSharesRef.current.forEach((share) => {
      if (share.track && share.stream && share.track.readyState === 'live') {
        const sender = pc.addTrack(share.track, share.stream);
        const list = screenSendersRef.current.get(share.sourceId) || [];
        list.push({ peerId: targetPeerId, sender });
        screenSendersRef.current.set(share.sourceId, list);
      }
    });

    // Remote track arrived (separate camera stream vs shared-screen streams)
    pc.ontrack = (event) => {
      console.log(`[WebRTC] Remote track received from ${targetPeerId}:`, event.track.kind);
      if (event.streams && event.streams[0]) {
        const stream = event.streams[0];
        remoteStreamsByIdRef.current.set(stream.id, stream);

        const existingCamId = remoteCameraStreamIdsRef.current.get(targetPeerId);
        const isKnownScreenStream = roomScreenMetaByStreamRef.current.has(stream.id);
        const isAdditionalPeerStream = Boolean(existingCamId && existingCamId !== stream.id);

        if (isKnownScreenStream || isAdditionalPeerStream) {
          syncRemoteScreenShares();
          return;
        }

        remoteCameraStreamIdsRef.current.set(targetPeerId, stream.id);
        setRemotePeers((prev) => {
          const name = peerNamesRef.current.get(targetPeerId) || targetPeerName || 'Participant';
          const meta = peerMetaRef.current.get(targetPeerId) || {};
          const entry = {
            peerId: targetPeerId,
            peerName: name,
            participantId: meta.participantId || null,
            userId: meta.userId || null,
            email: meta.email || null,
            isHost: Boolean(meta.isHost),
            canViewSecurity: Boolean(meta.canViewSecurity),
            stream
          };
          const existingIndex = prev.findIndex((p) => p.peerId === targetPeerId);
          if (existingIndex >= 0) {
            const updated = [...prev];
            updated[existingIndex] = entry;
            return updated;
          }
          return [...prev, entry];
        });
        setCallStatus('connected');
      }
    };

    // ICE candidates
    pc.onicecandidate = (event) => {
      if (event.candidate && roomCode) {
        socket.emit('ice-candidate', {
          roomCode,
          targetId: targetPeerId,
          candidate: event.candidate
        });
      }
    };

    // Connection state changes
    pc.onconnectionstatechange = () => {
      console.log(`[WebRTC] PC state with ${targetPeerId}:`, pc.connectionState);
      if (pc.connectionState === 'connected') {
        setCallStatus('connected');
      } else if (pc.connectionState === 'failed') {
        console.warn(`[WebRTC] PC connection failed with ${targetPeerId}`);
      }
    };

    return pc;
  }, [roomCode, socket, syncRemoteScreenShares]);

  // 2. Initiate Call to existing peer (sent by joining participant to each existing peer)
  const initiateOfferToPeer = useCallback(async (targetPeerId, targetPeerName) => {
    try {
      let stream = localStreamRef.current;
      if (!stream) {
        stream = await initLocalMedia();
      }

      const pc = getOrCreatePeerConnection(targetPeerId, targetPeerName);
      const offer = await pc.createOffer({
        offerToReceiveAudio: true,
        offerToReceiveVideo: true
      });
      await pc.setLocalDescription(offer);

      socket.emit('offer', {
        roomCode,
        targetId: targetPeerId,
        offer
      });
    } catch (err) {
      console.error(`[WebRTC] Error initiating offer to ${targetPeerId}:`, err);
    }
  }, [getOrCreatePeerConnection, initLocalMedia, roomCode, socket]);

  // 3. Socket Signaling Listeners
  useEffect(() => {
    if (!roomCode) return;

    // A. Existing peers list received when joining (or from socket callback)
    const handleJoinResponse = (data) => {
      if (data && data.existingPeers && Array.isArray(data.existingPeers)) {
        data.existingPeers.forEach((p) => {
          peerNamesRef.current.set(p.peerId, p.peerName);
          peerMetaRef.current.set(p.peerId, {
            participantId: p.participantId || null,
            userId: p.userId || null,
            email: p.email || null,
            isHost: Boolean(p.isHost),
            canViewSecurity: Boolean(p.canViewSecurity)
          });
          initiateOfferToPeer(p.peerId, p.peerName);
        });
      }
    };

    // B. Participant joins the room
    const handleUserJoined = ({ peerId, peerName, participantId, userId, email, isHost: peerIsHost, canViewSecurity: peerCanView }) => {
      console.log('[Socket] New participant joined:', peerName, participantId || peerId);
      peerNamesRef.current.set(peerId, peerName);
      peerMetaRef.current.set(peerId, {
        participantId: participantId || null,
        userId: userId || null,
        email: email || null,
        isHost: Boolean(peerIsHost),
        canViewSecurity: Boolean(peerCanView)
      });
      setRemotePeers((prev) =>
        prev.map((p) =>
          p.peerId === peerId
            ? {
                ...p,
                peerName: peerName || p.peerName,
                participantId: participantId || p.participantId || null,
                userId: userId || p.userId || null,
                email: email || p.email || null,
                isHost: Boolean(peerIsHost),
                canViewSecurity: Boolean(peerCanView)
              }
            : p
        )
      );
      // We wait for the joining peer to send the offer
    };

    // C. WebRTC Offer arrived
    const handleOffer = async ({ offer, senderId, senderName }) => {
      console.log(`[Socket] Received WebRTC offer from ${senderName} (${senderId})`);
      peerNamesRef.current.set(senderId, senderName);

      try {
        let stream = localStreamRef.current;
        if (!stream) {
          stream = await initLocalMedia();
        }

        const pc = getOrCreatePeerConnection(senderId, senderName);
        await pc.setRemoteDescription(new RTCSessionDescription(offer));

        // Process any queued ICE candidates for this peer
        const queue = iceCandidatesQueueRef.current.get(senderId) || [];
        while (queue.length > 0) {
          const candidate = queue.shift();
          try {
            await pc.addIceCandidate(candidate);
          } catch (e) {
            console.warn('[WebRTC] Error adding queued ICE candidate', e);
          }
        }
        iceCandidatesQueueRef.current.delete(senderId);

        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);

        socket.emit('answer', {
          roomCode,
          targetId: senderId,
          answer
        });
      } catch (err) {
        console.error(`[WebRTC] Error handling offer from ${senderId}:`, err);
      }
    };

    // D. WebRTC Answer arrived
    const handleAnswer = async ({ answer, senderId }) => {
      console.log(`[Socket] Received WebRTC answer from ${senderId}`);
      try {
        const pc = peerConnectionsRef.current.get(senderId);
        if (pc && pc.signalingState !== 'closed') {
          await pc.setRemoteDescription(new RTCSessionDescription(answer));

          // Process any queued ICE candidates for this peer
          const queue = iceCandidatesQueueRef.current.get(senderId) || [];
          while (queue.length > 0) {
            const candidate = queue.shift();
            try {
              await pc.addIceCandidate(candidate);
            } catch (e) {
              console.warn('[WebRTC] Error adding queued ICE candidate', e);
            }
          }
          iceCandidatesQueueRef.current.delete(senderId);
        }
      } catch (err) {
        console.error(`[WebRTC] Error handling answer from ${senderId}:`, err);
      }
    };

    // E. ICE candidate arrived
    const handleIceCandidate = async ({ candidate, senderId }) => {
      const pc = peerConnectionsRef.current.get(senderId);
      const iceCandidate = new RTCIceCandidate(candidate);

      if (pc && pc.remoteDescription && pc.remoteDescription.type) {
        try {
          await pc.addIceCandidate(iceCandidate);
        } catch (err) {
          console.warn(`[WebRTC] Error adding ICE candidate from ${senderId}:`, err);
        }
      } else {
        if (!iceCandidatesQueueRef.current.has(senderId)) {
          iceCandidatesQueueRef.current.set(senderId, []);
        }
        iceCandidatesQueueRef.current.get(senderId).push(iceCandidate);
      }
    };

    // F. Participant left
    const handleUserLeft = ({ disconnectedId, userName: leftUser, totalParticipants }) => {
      console.log('[Socket] Participant left:', leftUser, disconnectedId);
      
      // Close and remove PC for this peer
      if (peerConnectionsRef.current.has(disconnectedId)) {
        try {
          peerConnectionsRef.current.get(disconnectedId).close();
        } catch (_) {}
        peerConnectionsRef.current.delete(disconnectedId);
      }
      iceCandidatesQueueRef.current.delete(disconnectedId);
      peerNamesRef.current.delete(disconnectedId);
      peerMetaRef.current.delete(disconnectedId);
      remoteCameraStreamIdsRef.current.delete(disconnectedId);

      setRemotePeers((prev) => prev.filter((p) => p.peerId !== disconnectedId));

      if (totalParticipants !== undefined && totalParticipants <= 1) {
        setCallStatus('waiting-peer');
        setStatusMessage('Waiting for participants to join (up to 5)...');
      }
    };

    const handleScreenSharesUpdated = ({ screenShares }) => {
      const nextMap = new Map();
      (screenShares || []).forEach((item) => {
        if (item && item.streamId) {
          nextMap.set(item.streamId, item);
        }
      });
      roomScreenMetaByStreamRef.current = nextMap;
      setRoomScreenSharesMeta(screenShares || []);
      syncRemoteScreenShares();
    };

    const handleRoomScreenSnapshot = ({ screenShares }) => {
      handleScreenSharesUpdated({ screenShares });
    };

    const handleParticipantRemoved = (payload) => {
      cleanupCallResources();
      if (onCallEnded) {
        onCallEnded({
          removedByHost: true,
          action: payload?.action || 'kick',
          removalNotice:
            payload?.reason ||
            'You were removed from this interview call by the host.'
        });
      }
    };

    socket.on('user-joined', handleUserJoined);
    socket.on('offer', handleOffer);
    socket.on('answer', handleAnswer);
    socket.on('ice-candidate', handleIceCandidate);
    socket.on('user-left', handleUserLeft);
    socket.on('screen-shares-updated', handleScreenSharesUpdated);
    socket.on('room-screen-snapshot', handleRoomScreenSnapshot);
    socket.on('participant-removed', handleParticipantRemoved);
    socket.emit('request-screen-state', { roomCode });

    return () => {
      socket.off('user-joined', handleUserJoined);
      socket.off('offer', handleOffer);
      socket.off('answer', handleAnswer);
      socket.off('ice-candidate', handleIceCandidate);
      socket.off('user-left', handleUserLeft);
      socket.off('screen-shares-updated', handleScreenSharesUpdated);
      socket.off('room-screen-snapshot', handleRoomScreenSnapshot);
      socket.off('participant-removed', handleParticipantRemoved);
    };
  }, [cleanupCallResources, getOrCreatePeerConnection, initLocalMedia, initiateOfferToPeer, onCallEnded, roomCode, socket, syncRemoteScreenShares]);

  // Initial media acquisition & join initiation
  useEffect(() => {
    let isCancelled = false;

    async function setup() {
      const stream = await initLocalMedia();
      if (isCancelled || !stream) return;

      // If joining user, emit join-room with active auth token & unique clientSessionId to get existingPeers
      if (!isHost) {
        const token = getAuthToken() || '';
        socket.emit(
          'join-room',
          {
            roomCode,
            userName,
            token,
            isHost: false,
            forceParticipant: Boolean(forceParticipant || !isHost),
            clientSessionId: clientSessionId || null
          },
          (response) => {
            if (response && response.success) {
              if (response.participantId) {
                setLocalParticipantId(response.participantId);
              }
              if (Array.isArray(response.existingPeers)) {
                response.existingPeers.forEach((p) => {
                  peerNamesRef.current.set(p.peerId, p.peerName);
                  peerMetaRef.current.set(p.peerId, {
                    participantId: p.participantId || null,
                    userId: p.userId || null,
                    email: p.email || null,
                    isHost: Boolean(p.isHost),
                    canViewSecurity: Boolean(p.canViewSecurity)
                  });
                  initiateOfferToPeer(p.peerId, p.peerName);
                });
              }
            } else if (response && (response.error === 'user_blocked' || response.statusCode === 403)) {
              cleanupCallResources();
              if (onCallEnded) {
                onCallEnded({
                  removedByHost: true,
                  action: 'block',
                  removalNotice: response.message || 'You have been blocked by the host from joining this room.'
                });
              }
            } else if (response && (response.error === 'auth_required' || response.error === 'session_expired')) {
              setPermissionError(response.message || 'Authentication required to join this call.');
              setCallStatus('failed');
            }
          }
        );
      }
    }

    setup();

    return () => {
      isCancelled = true;
      cleanupCallResources();
    };
  }, [cleanupCallResources, clientSessionId, forceParticipant, initLocalMedia, initiateOfferToPeer, isHost, onCallEnded, roomCode, socket, userName]);

  // Controls: Mute / Unmute Microphone
  const toggleMicrophone = useCallback(() => {
    if (!localStreamRef.current) return;
    const audioTrack = localStreamRef.current.getAudioTracks()[0];
    if (audioTrack) {
      audioTrack.enabled = !audioTrack.enabled;
      setIsMuted(!audioTrack.enabled);
    }
  }, []);

  // Controls: Camera Off / Camera On
  const toggleCamera = useCallback(() => {
    if (!localStreamRef.current) return;
    const videoTrack = localStreamRef.current.getVideoTracks()[0];
    if (videoTrack) {
      videoTrack.enabled = !videoTrack.enabled;
      setIsCameraOff(!videoTrack.enabled);
    }
  }, []);

  const renegotiateAllPeers = useCallback(async () => {
    for (const [peerId, pc] of peerConnectionsRef.current.entries()) {
      if (pc.signalingState === 'stable') {
        try {
          const offer = await pc.createOffer();
          await pc.setLocalDescription(offer);
          socket.emit('offer', { roomCode, targetId: peerId, offer });
        } catch (err) {
          console.warn(`[WebRTC] Renegotiation warning with ${peerId}:`, err);
        }
      }
    }
  }, [roomCode, socket]);

  const stopScreenShare = useCallback(
    async (sourceId) => {
      const target = localScreenSharesRef.current.find((s) => s.sourceId === sourceId);
      if (!target) return;

      try {
        if (target.track) target.track.onended = null;
        target.stream?.getTracks().forEach((t) => t.stop());
      } catch (_) {}

      const senders = screenSendersRef.current.get(sourceId) || [];
      senders.forEach(({ peerId, sender }) => {
        const pc = peerConnectionsRef.current.get(peerId);
        if (pc && pc.signalingState !== 'closed') {
          try {
            pc.removeTrack(sender);
          } catch (_) {}
        }
      });
      screenSendersRef.current.delete(sourceId);

      setLastStoppedScreenId(sourceId);
      localScreenSharesRef.current = localScreenSharesRef.current.filter((s) => s.sourceId !== sourceId);
      setLocalScreenShares([...localScreenSharesRef.current]);

      if (roomCode) {
        socket.emit('screen-share-stopped', { roomCode, sourceId });
      }
      await renegotiateAllPeers();
    },
    [renegotiateAllPeers, roomCode, socket]
  );

  const startScreenShare = useCallback(async () => {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getDisplayMedia) {
      return { success: false, error: 'Screen sharing is not supported in this browser.' };
    }
    try {
      const stream = await navigator.mediaDevices.getDisplayMedia({
        video: { cursor: 'always' },
        audio: false
      });
      const videoTrack = stream.getVideoTracks()[0];
      if (!videoTrack) {
        stream.getTracks().forEach((t) => t.stop());
        return { success: false, error: 'No video track returned by screen selector.' };
      }

      shareCounterRef.current += 1;
      const settings = typeof videoTrack.getSettings === 'function' ? videoTrack.getSettings() : {};
      const displaySurface = settings.displaySurface || null;
      const ownerId = socket.id || 'local';
      const sourceId = `${ownerId}:${stream.id}:${videoTrack.id}`;
      const surfaceFriendly =
        displaySurface === 'monitor'
          ? `Screen ${shareCounterRef.current}`
          : displaySurface === 'window'
          ? `Window ${shareCounterRef.current}`
          : displaySurface === 'browser'
          ? `Tab ${shareCounterRef.current}`
          : `Screen ${shareCounterRef.current}`;
      const label = `${surfaceFriendly}`;

      const shareObj = {
        sourceId,
        ownerId,
        ownerName: userName || 'Participant',
        streamId: stream.id,
        trackId: videoTrack.id,
        label,
        rawTrackLabel: videoTrack.label || null,
        displaySurface,
        width: settings.width || null,
        height: settings.height || null,
        stream,
        track: videoTrack,
        isLocal: true,
        active: true
      };

      videoTrack.onended = () => {
        stopScreenShare(sourceId);
      };

      localScreenSharesRef.current = [...localScreenSharesRef.current, shareObj];
      setLocalScreenShares(localScreenSharesRef.current);

      const senderList = [];
      for (const [peerId, pc] of peerConnectionsRef.current.entries()) {
        if (pc.signalingState !== 'closed') {
          const sender = pc.addTrack(videoTrack, stream);
          senderList.push({ peerId, sender });
        }
      }
      screenSendersRef.current.set(sourceId, senderList);

      if (roomCode) {
        socket.emit('screen-share-started', {
          roomCode,
          source: {
            sourceId: shareObj.sourceId,
            ownerName: shareObj.ownerName,
            streamId: shareObj.streamId,
            trackId: shareObj.trackId,
            label: shareObj.label,
            displaySurface: shareObj.displaySurface,
            width: shareObj.width,
            height: shareObj.height
          }
        });
      }
      await renegotiateAllPeers();
      return { success: true, source: shareObj };
    } catch (err) {
      if (err && (err.name === 'NotAllowedError' || err.name === 'AbortError')) {
        return { success: false, cancelled: true };
      }
      console.warn('[WebRTC] Screen share error:', err);
      return { success: false, error: err?.message || 'Unable to start screen sharing.' };
    }
  }, [renegotiateAllPeers, roomCode, socket, stopScreenShare, userName]);

  // Controls: End Call
  const endCall = useCallback(() => {
    console.log('[WebRTC] Ending call...');
    cleanupCallResources();
    socket.emit('leave-room');

    if (onCallEnded) {
      onCallEnded({
        participantId: localParticipantId || initialParticipantId || null
      });
    }
  }, [cleanupCallResources, initialParticipantId, localParticipantId, onCallEnded, socket]);

  // Retry media acquisition if permission was denied
  const retryPermissions = useCallback(async () => {
    await initLocalMedia();
  }, [initLocalMedia]);

  // Merge available screen sources honestly from actual local captures + connected remote WebRTC screen shares
  const availableScreenSources = [
    ...localScreenShares,
    ...remoteScreenShares
  ];

  return {
    localStream,
    localParticipantId,
    localSocketId: socket?.id || null,
    remotePeers, // Array of { peerId, peerName, participantId, userId, email, isHost, canViewSecurity, stream }
    localScreenShares,
    remoteScreenShares,
    roomScreenSharesMeta,
    availableScreenSources,
    lastStoppedScreenId,
    remoteStream: remotePeers[0]?.stream || null, // legacy alias
    peerName: remotePeers[0]?.peerName || null,   // legacy alias
    participantCount: 1 + remotePeers.length,     // total active participants (1 to 5)
    callStatus,
    statusMessage,
    isMuted,
    isCameraOff,
    permissionError,
    toggleMicrophone,
    toggleCamera,
    startScreenShare,
    stopScreenShare,
    endCall,
    retryPermissions
  };
}
