import React, { useState, useRef, useEffect } from 'react';
import { useWebRTC } from '../hooks/useWebRTC';
import VideoPanel from './VideoPanel';
import MoveableUserVideo from './MoveableUserVideo';
import CallControls from './CallControls';
import PermissionModal from './PermissionModal';
import SecurityPanel from './SecurityPanel';
import SecurityIndicator from './SecurityIndicator';
import ScreenAnalysisBar from './ScreenAnalysisBar';
import {
  detectFaceFromFrame,
  analyzeRPPGSequence,
  analyzeDeepfakeFrame,
  analyzeTemporalSequence,
  resetTemporalSession,
  analyzeLipSequence,
  resetLipSession,
  analyzeGazeSequence,
  resetGazeSession,
  assessRiskState,
  resetRiskSession,
  analyzeScreenFrame,
  resetScreenSession
} from '../services/api';
import { getSocket } from '../services/socket';

const LIP_LANDMARK_IDS = [61, 291, 13, 14, 82, 87, 312, 317, 0, 17, 33, 263];
const EYE_LANDMARK_IDS = [33, 133, 159, 145, 158, 153, 362, 263, 386, 374, 385, 380, 468, 473, 1, 10, 152, 234, 454];

function extractLandmarkSubset(landmarks, indices) {
  if (!Array.isArray(landmarks) || landmarks.length === 0) return null;
  const subset = {};
  for (const idx of indices) {
    if (idx < landmarks.length && landmarks[idx]) {
      subset[String(idx)] = landmarks[idx];
    }
  }
  return Object.keys(subset).length > 0 ? subset : null;
}

/**
 * Lightweight strided luminance sampler for global frame vs facial ROI comparison.
 * Avoids extra image encoding overhead while supporting Step 5 lighting separation.
 */
function sampleRegionLuminance(ctx, width, height, bbox) {
  try {
    const imgData = ctx.getImageData(0, 0, width, height).data;
    let sumAll = 0;
    let countAll = 0;
    let sumFace = 0;
    let countFace = 0;

    const fx1 = bbox ? Math.floor(Math.max(0, bbox.x) * width) : 0;
    const fy1 = bbox ? Math.floor(Math.max(0, bbox.y) * height) : 0;
    const fx2 = bbox ? Math.ceil(Math.min(1, bbox.x + bbox.width) * width) : 0;
    const fy2 = bbox ? Math.ceil(Math.min(1, bbox.y + bbox.height) * height) : 0;

    for (let y = 0; y < height; y += 4) {
      for (let x = 0; x < width; x += 4) {
        const idx = (y * width + x) * 4;
        const luma = 0.299 * imgData[idx] + 0.587 * imgData[idx + 1] + 0.114 * imgData[idx + 2];
        sumAll += luma;
        countAll += 1;
        if (bbox && x >= fx1 && x <= fx2 && y >= fy1 && y <= fy2) {
          sumFace += luma;
          countFace += 1;
        }
      }
    }
    return {
      frameLuma: countAll > 0 ? Math.round((sumAll / countAll) * 10) / 10 : null,
      faceLuma: countFace > 0 ? Math.round((sumFace / countFace) * 10) / 10 : null
    };
  } catch {
    return { frameLuma: null, faceLuma: null };
  }
}
import { 
  Copy, 
  Check, 
  Shield, 
  Wifi, 
  WifiOff, 
  Users, 
  PanelRight, 
  PanelRightClose, 
  UserPlus, 
  Sparkles,
  Minimize2,
  Grid
} from 'lucide-react';

export default function CallScreen({ roomData, onLeaveCall }) {
  const { roomCode, userName, isHost, maxParticipants = 5 } = roomData;
  const [isCopied, setIsCopied] = useState(false);
  const [securityPanelOpen, setSecurityPanelOpen] = useState(false);
  
  // Real-time Face Detection & Security Analysis state
  const [faceData, setFaceData] = useState(null);
  const [analysisState, setAnalysisState] = useState('inconclusive'); // 'analyzing' | 'available' | 'unavailable' | 'inconclusive'
  const [lastAnalyzedAt, setLastAnalyzedAt] = useState(null);

  // rPPG Pulse Estimation state (PhysNet 3D-CNN)
  const [rppgData, setRppgData] = useState(null);
  const [rppgStatus, setRppgStatus] = useState('idle'); // 'idle' | 'collecting' | 'analyzing' | 'available' | 'unavailable' | 'error'
  const rppgBufferRef = useRef([]); // Stores sequence of { frame_base64, timestamp_ms }
  const isRppgAnalyzingRef = useRef(false);
  const latestFaceBboxRef = useRef(null);
  const isFacePresentRef = useRef(false);

  // Deepfake CNN Detection state (EfficientNet-B4)
  const [deepfakeData, setDeepfakeData] = useState(null);
  const [deepfakeStatus, setDeepfakeStatus] = useState('idle'); // 'idle' | 'analyzing' | 'available' | 'inconclusive' | 'unavailable'
  const [lastDeepfakeAnalyzedAt, setLastDeepfakeAnalyzedAt] = useState(null);
  const isDeepfakeAnalyzingRef = useRef(false);
  const lastDeepfakeRunRef = useRef(0);

  // Temporal & Behavioural Analysis state (Step 5)
  const [temporalData, setTemporalData] = useState(null);
  const [temporalStatus, setTemporalStatus] = useState('idle'); // 'idle' | 'analyzing' | 'available' | 'insufficient_data' | 'unavailable'
  const temporalObsQueueRef = useRef([]);
  const isTemporalAnalyzingRef = useRef(false);
  const lastTemporalRunRef = useRef(0);
  const latestRppgRef = useRef(null);
  const latestDeepfakeRef = useRef(null);

  // Lip Movement, Audio Activity & Eye Gaze state (Step 5)
  const [lipData, setLipData] = useState(null);
  const [lipStatus, setLipStatus] = useState('idle');
  const [gazeData, setGazeData] = useState(null);
  const [gazeStatus, setGazeStatus] = useState('idle');
  const lipQueueRef = useRef([]);
  const gazeQueueRef = useRef([]);
  const audioBufferRef = useRef([]);
  const isLipAnalyzingRef = useRef(false);
  const isGazeAnalyzingRef = useRef(false);
  const lastLipRunRef = useRef(0);
  const lastGazeRunRef = useRef(0);
  const lastUiFaceSyncRef = useRef(0);
  const latestLipRef = useRef(null);
  const latestGazeRef = useRef(null);
  const latestTemporalRef = useRef(null);
  const latestFaceDataRef = useRef(null);
  const isMutedRef = useRef(false);
  const audioAvailableRef = useRef(false);

  // Unified AI Risk Assessment & Real-Time Notifications state (Step 6)
  const [riskAssessment, setRiskAssessment] = useState(null);
  const [peerRiskMap, setPeerRiskMap] = useState({});
  const [riskNotifications, setRiskNotifications] = useState([]);
  const isRiskAssessingRef = useRef(false);
  const lastRiskRunRef = useRef(0);
  const lastNotifiedSigRef = useRef({});

  const hiddenVideoRef = useRef(null);
  const hiddenCanvasRef = useRef(null);
  const rppgCanvasRef = useRef(null);
  const isAnalyzingRef = useRef(false);

  // Screen Analysis Selector & Single-Source Analyzer state
  const [selectedScreenSourceId, setSelectedScreenSourceId] = useState(null);
  const [selectedScreenMeta, setSelectedScreenMeta] = useState(null);
  const [screenSelectionStatus, setScreenSelectionStatus] = useState(null);
  const [screenAnalysisPhase, setScreenAnalysisPhase] = useState('idle');
  const [screenAnalysisResult, setScreenAnalysisResult] = useState(null);
  const screenVideoRef = useRef(null);
  const screenCanvasRef = useRef(null);
  const isScreenAnalyzingRef = useRef(false);
  const screenLoopTokenRef = useRef(0);
  const lastScreenNoticeSigRef = useRef('');
  
  // Choose which screen will be full screen: null (default grid) | 'local' | peerId
  const [focusedPeerId, setFocusedPeerId] = useState(null);
  
  const stageContainerRef = useRef(null);

  // Phase 2: Live face detection data passed into security indicators
  const analysisResult = null;

  const {
    localStream,
    remotePeers, // Array of { peerId, peerName, stream }
    localScreenShares,
    availableScreenSources,
    lastStoppedScreenId,
    participantCount,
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
  } = useWebRTC({
    roomCode,
    userName,
    isHost,
    onCallEnded: onLeaveCall
  });

  const participantRosterKey = remotePeers.map((p) => p.peerId).sort().join(',');

  // Keep mic mute status synced for passive audio RMS monitor
  useEffect(() => {
    isMutedRef.current = Boolean(isMuted);
  }, [isMuted]);

  // Passive Web Audio RMS sampler reusing existing localStream audio track (zero extra permissions)
  useEffect(() => {
    if (!localStream) {
      audioAvailableRef.current = false;
      audioBufferRef.current = [];
      return;
    }

    const audioTracks = localStream.getAudioTracks();
    if (!audioTracks || audioTracks.length === 0) {
      audioAvailableRef.current = false;
      return;
    }

    let audioCtx = null;
    let source = null;
    let analyser = null;
    let intervalId = null;

    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) {
        audioAvailableRef.current = false;
        return;
      }
      audioCtx = new AudioCtx();
      source = audioCtx.createMediaStreamSource(localStream);
      analyser = audioCtx.createAnalyser();
      analyser.fftSize = 512;
      source.connect(analyser);

      const pcmBuf = new Float32Array(analyser.fftSize);
      audioAvailableRef.current = true;

      intervalId = setInterval(() => {
        const trackLive = audioTracks[0] && audioTracks[0].readyState === 'live' && audioTracks[0].enabled;
        const ts = Date.now();
        if (!trackLive || isMutedRef.current) {
          audioBufferRef.current.push({ timestamp_ms: ts, rms_level: 0.0, speech_active: false });
        } else {
          if (audioCtx.state === 'suspended') {
            audioCtx.resume().catch(() => {});
          }
          analyser.getFloatTimeDomainData(pcmBuf);
          let sumSq = 0;
          for (let i = 0; i < pcmBuf.length; i += 1) {
            sumSq += pcmBuf[i] * pcmBuf[i];
          }
          const rms = Math.min(1.0, Math.sqrt(sumSq / pcmBuf.length) * 3.0);
          audioBufferRef.current.push({
            timestamp_ms: ts,
            rms_level: Math.round(rms * 1000) / 1000,
            speech_active: rms >= 0.035
          });
        }
        if (audioBufferRef.current.length > 50) {
          audioBufferRef.current.shift();
        }
      }, 100);
    } catch (err) {
      console.warn('Audio RMS monitor unavailable:', err);
      audioAvailableRef.current = false;
    }

    return () => {
      if (intervalId) clearInterval(intervalId);
      try { if (source) source.disconnect(); } catch {}
      try { if (analyser) analyser.disconnect(); } catch {}
      try { if (audioCtx && audioCtx.state !== 'closed') audioCtx.close(); } catch {}
      audioAvailableRef.current = false;
    };
  }, [localStream]);

  // Push a non-disruptive risk change toast notification (deduplicated per participant & transition)
  const pushRiskNotification = (assessment, sourceLabel = null) => {
    if (!assessment || !assessment.risk_changed) return;
    const pid = assessment.participant_id || 'local';
    const sig = `${pid}:${assessment.previous_risk_level || 'NONE'}->${assessment.risk_level}:${assessment.change_reason || ''}`;
    if (lastNotifiedSigRef.current[pid] === sig) return;
    lastNotifiedSigRef.current[pid] = sig;

    const notifId = `${pid}-${Date.now()}`;
    const displayName = sourceLabel || assessment.participant_name || 'Participant';
    const note = {
      id: notifId,
      participantName: displayName,
      role: assessment.role || 'candidate',
      riskLevel: assessment.risk_level,
      previousLevel: assessment.previous_risk_level,
      reason: assessment.change_reason || `Assessment changed to ${assessment.risk_level}.`,
      timestamp: Date.now()
    };

    setRiskNotifications((prev) => [note, ...prev].slice(0, 3));
    setTimeout(() => {
      setRiskNotifications((prev) => prev.filter((item) => item.id !== notifId));
    }, 8500);
  };

  // Socket.IO live risk synchronization between Candidate and Interviewer dashboards
  useEffect(() => {
    const socket = getSocket();
    if (!socket || !roomCode) return;

    const handlePeerRiskUpdate = (entry) => {
      if (!entry || !entry.peerId || !entry.assessment) return;
      setPeerRiskMap((prev) => ({
        ...prev,
        [entry.peerId]: entry
      }));
      if (entry.assessment.risk_changed) {
        pushRiskNotification(entry.assessment, entry.participantName);
      }
    };

    const handleRoomSnapshot = (entries) => {
      if (!Array.isArray(entries)) return;
      const next = {};
      entries.forEach((e) => {
        if (e && e.peerId && e.peerId !== socket.id && e.assessment) {
          next[e.peerId] = e;
        }
      });
      setPeerRiskMap((prev) => ({ ...prev, ...next }));
    };

    const handlePeerLeft = ({ disconnectedId }) => {
      if (!disconnectedId) return;
      setPeerRiskMap((prev) => {
        const copy = { ...prev };
        delete copy[disconnectedId];
        return copy;
      });
    };

    socket.on('risk-assessment-updated', handlePeerRiskUpdate);
    socket.on('room-risk-snapshot', handleRoomSnapshot);
    socket.on('user-left', handlePeerLeft);
    socket.emit('request-risk-state', { roomCode });

    const pushScreenChangeNotice = (label, reason, statusText) => {
      const sig = `${label}:${statusText}:${reason}`;
      if (lastScreenNoticeSigRef.current === sig) return;
      lastScreenNoticeSigRef.current = sig;

      const noteId = `screen-${Date.now()}`;
      const mappedLevel =
        statusText === 'SCREEN UNAVAILABLE'
          ? 'HIGH RISK'
          : statusText === 'SCREEN SHARING STOPPED'
          ? 'INCONCLUSIVE'
          : 'LOW RISK';
      setRiskNotifications((prev) =>
        [
          {
            id: noteId,
            participantName: 'Screen Analysis',
            role: 'system',
            riskLevel: mappedLevel,
            reason,
            timestamp: Date.now()
          },
          ...prev
        ].slice(0, 3)
      );
      setTimeout(() => {
        setRiskNotifications((prev) => prev.filter((item) => item.id !== noteId));
      }, 6500);
    };

    const applyRemoteScreenSelection = (payload, announce = true) => {
      if (!payload) {
        setSelectedScreenSourceId(null);
        setSelectedScreenMeta(null);
        setScreenSelectionStatus(null);
        setScreenAnalysisPhase('idle');
        setScreenAnalysisResult(null);
        return;
      }
      setSelectedScreenSourceId(payload.sourceId || null);
      setSelectedScreenMeta(payload);
      setScreenSelectionStatus(payload.statusLabel || null);

      if (payload.statusLabel === 'SCREEN SHARING STOPPED') {
        setScreenAnalysisPhase('stopped');
        setScreenAnalysisResult(null);
        if (announce && !isHost) {
          pushScreenChangeNotice(payload.label, 'Shared screen sharing stopped.', 'SCREEN SHARING STOPPED');
        }
      } else if (payload.statusLabel === 'SCREEN UNAVAILABLE') {
        setScreenAnalysisPhase('unavailable');
        setScreenAnalysisResult(null);
        if (announce && !isHost) {
          pushScreenChangeNotice(payload.label, payload.reason || 'Selected screen became unavailable.', 'SCREEN UNAVAILABLE');
        }
      } else {
        setScreenAnalysisPhase('analyzing');
        if (announce && !isHost) {
          pushScreenChangeNotice(
            payload.label,
            `Interviewer selected ${payload.label || 'shared screen'} for AI screen analysis.`,
            'SCREEN SELECTED'
          );
        }
      }
    };

    const handleScreenSelected = (payload) => {
      applyRemoteScreenSelection(payload, true);
    };

    const handleScreenStatusUpdated = (payload) => {
      if (!payload) return;
      setSelectedScreenMeta((prev) => ({ ...(prev || {}), ...payload }));
      if (payload.statusLabel) {
        setScreenSelectionStatus(
          payload.statusLabel === 'SCREEN UNAVAILABLE' || payload.statusLabel === 'SCREEN SHARING STOPPED'
            ? payload.statusLabel
            : 'SCREEN SELECTED'
        );
        if (payload.statusLabel === 'ANALYSIS ACTIVE') setScreenAnalysisPhase('active');
        else if (payload.statusLabel === 'ANALYZING') setScreenAnalysisPhase('analyzing');
        else if (payload.statusLabel === 'SCREEN UNAVAILABLE') setScreenAnalysisPhase('unavailable');
        else if (payload.statusLabel === 'SCREEN SHARING STOPPED') setScreenAnalysisPhase('stopped');
      }
      if (payload.activityState) {
        setScreenAnalysisResult({
          status: 'success',
          activity_state: payload.activityState,
          visual_content_profile: payload.visualContentProfile,
          unexpected_change_detected: payload.unexpectedChangeDetected
        });
      }
    };

    const handleScreenSnapshot = ({ selectedScreenAnalysis }) => {
      if (selectedScreenAnalysis) {
        applyRemoteScreenSelection(selectedScreenAnalysis, false);
        if (selectedScreenAnalysis.statusLabel === 'ANALYSIS ACTIVE') {
          setScreenAnalysisPhase('active');
        }
      }
    };

    socket.on('screen-analysis-selected', handleScreenSelected);
    socket.on('screen-analysis-status-updated', handleScreenStatusUpdated);
    socket.on('room-screen-snapshot', handleScreenSnapshot);
    socket.emit('request-screen-state', { roomCode });

    return () => {
      socket.off('risk-assessment-updated', handlePeerRiskUpdate);
      socket.off('room-risk-snapshot', handleRoomSnapshot);
      socket.off('user-left', handlePeerLeft);
      socket.off('screen-analysis-selected', handleScreenSelected);
      socket.off('screen-analysis-status-updated', handleScreenStatusUpdated);
      socket.off('room-screen-snapshot', handleScreenSnapshot);
    };
  }, [isHost, roomCode]);

  // Host (Interviewer) authoritative selection of which shared screen source to analyze
  const handleSelectScreenSource = (sourceId) => {
    if (!isHost) return;
    screenLoopTokenRef.current += 1;
    if (selectedScreenSourceId && selectedScreenSourceId !== sourceId) {
      resetScreenSession(roomCode, selectedScreenSourceId);
    }

    const socket = getSocket();
    if (!sourceId) {
      setSelectedScreenSourceId(null);
      setSelectedScreenMeta(null);
      setScreenSelectionStatus(null);
      setScreenAnalysisPhase('idle');
      setScreenAnalysisResult(null);
      if (socket) socket.emit('screen-analysis-select', { roomCode, sourceId: null });
      return;
    }

    const found = availableScreenSources.find((s) => s.sourceId === sourceId);
    setSelectedScreenSourceId(sourceId);
    setScreenAnalysisResult(null);
    if (!found) {
      setSelectedScreenMeta({ sourceId, label: sourceId, active: false });
      setScreenSelectionStatus('SCREEN UNAVAILABLE');
      setScreenAnalysisPhase('unavailable');
    } else {
      setSelectedScreenMeta({ ...found, statusLabel: 'SCREEN SELECTED', active: true });
      setScreenSelectionStatus('SCREEN SELECTED');
      setScreenAnalysisPhase('analyzing');
    }

    if (socket) {
      socket.emit('screen-analysis-select', { roomCode, sourceId });
    }
  };

  // Controlled Single-Source AI Screen Analysis Loop (runs strictly for ONLY selectedScreenSourceId on Host/Interviewer)
  const selectedLiveScreen =
    availableScreenSources.find((s) => s.sourceId === selectedScreenSourceId) || null;

  useEffect(() => {
    const videoEl = screenVideoRef.current;

    if (!isHost || !selectedScreenSourceId) {
      screenLoopTokenRef.current += 1;
      isScreenAnalyzingRef.current = false;
      if (videoEl) videoEl.srcObject = null;
      return;
    }

    const activeStream = selectedLiveScreen?.stream || null;
    const videoTrack = activeStream?.getVideoTracks?.()?.[0] || null;

    if (!activeStream || !videoTrack || videoTrack.readyState !== 'live') {
      screenLoopTokenRef.current += 1;
      isScreenAnalyzingRef.current = false;
      if (videoEl) videoEl.srcObject = null;

      if (lastStoppedScreenId === selectedScreenSourceId || screenSelectionStatus === 'SCREEN SHARING STOPPED') {
        setScreenSelectionStatus('SCREEN SHARING STOPPED');
        setScreenAnalysisPhase('stopped');
        setScreenAnalysisResult(null);
      } else {
        setScreenSelectionStatus('SCREEN UNAVAILABLE');
        setScreenAnalysisPhase('unavailable');
        setScreenAnalysisResult(null);
        const sock = getSocket();
        if (sock) {
          sock.emit('screen-analysis-status', {
            roomCode,
            sourceId: selectedScreenSourceId,
            statusLabel: 'SCREEN UNAVAILABLE'
          });
        }
      }
      return;
    }

    const loopToken = ++screenLoopTokenRef.current;
    if (videoEl && videoEl.srcObject !== activeStream) {
      videoEl.srcObject = activeStream;
      videoEl.play().catch(() => {});
    }

    const handleTrackEnded = () => {
      if (loopToken !== screenLoopTokenRef.current) return;
      screenLoopTokenRef.current += 1;
      isScreenAnalyzingRef.current = false;
      if (videoEl) videoEl.srcObject = null;
      setScreenSelectionStatus('SCREEN SHARING STOPPED');
      setScreenAnalysisPhase('stopped');
      setScreenAnalysisResult(null);
    };
    videoTrack.addEventListener('ended', handleTrackEnded);

    const runScreenCycle = async () => {
      if (loopToken !== screenLoopTokenRef.current) return;
      if (isScreenAnalyzingRef.current) return;
      if (!screenVideoRef.current || !screenCanvasRef.current) return;
      if (screenVideoRef.current.readyState < 2 || videoTrack.readyState !== 'live') return;

      const vid = screenVideoRef.current;
      const cvs = screenCanvasRef.current;
      const ctx = cvs.getContext('2d');
      if (!ctx || vid.videoWidth === 0 || vid.videoHeight === 0) return;

      cvs.width = 480;
      cvs.height = 270;
      ctx.drawImage(vid, 0, 0, 480, 270);
      const frameBase64 = cvs.toDataURL('image/jpeg', 0.65);

      isScreenAnalyzingRef.current = true;
      setScreenAnalysisPhase((prev) => (prev === 'idle' ? 'analyzing' : prev));

      try {
        const res = await analyzeScreenFrame({
          session_id: roomCode,
          source_id: selectedLiveScreen.sourceId,
          source_label: selectedLiveScreen.label,
          display_surface: selectedLiveScreen.displaySurface,
          frame_base64: frameBase64,
          timestamp_ms: Date.now()
        });

        if (loopToken !== screenLoopTokenRef.current) return;

        if (res.success && res.data) {
          setScreenAnalysisResult(res.data);
          const nextPhase =
            res.data.analysis_status_label === 'ANALYSIS ACTIVE'
              ? 'active'
              : res.data.analysis_status_label === 'SCREEN UNAVAILABLE'
              ? 'unavailable'
              : 'analyzing';
          setScreenAnalysisPhase(nextPhase);

          const sock = getSocket();
          if (sock) {
            sock.emit('screen-analysis-status', {
              roomCode,
              sourceId: selectedLiveScreen.sourceId,
              statusLabel: res.data.analysis_status_label,
              activityState: res.data.activity_state,
              visualContentProfile: res.data.visual_content_profile,
              unexpectedChangeDetected: res.data.unexpected_change_detected
            });
          }
        } else {
          setScreenAnalysisPhase('unavailable');
        }
      } catch (err) {
        if (loopToken === screenLoopTokenRef.current) {
          console.warn('Screen analysis cycle error:', err);
          setScreenAnalysisPhase('unavailable');
        }
      } finally {
        isScreenAnalyzingRef.current = false;
      }
    };

    const initialTimer = setTimeout(runScreenCycle, 450);
    const intervalId = setInterval(runScreenCycle, 1800);

    return () => {
      screenLoopTokenRef.current += 1;
      clearTimeout(initialTimer);
      clearInterval(intervalId);
      videoTrack.removeEventListener('ended', handleTrackEnded);
      isScreenAnalyzingRef.current = false;
      if (videoEl) videoEl.srcObject = null;
    };
  }, [isHost, lastStoppedScreenId, roomCode, selectedLiveScreen, selectedScreenSourceId, screenSelectionStatus]);

  // Reset Step 5/6 buffers cleanly when participants join/leave or room changes
  useEffect(() => {
    temporalObsQueueRef.current = [];
    lipQueueRef.current = [];
    gazeQueueRef.current = [];
    lastTemporalRunRef.current = 0;
    lastLipRunRef.current = 0;
    lastGazeRunRef.current = 0;
    lastRiskRunRef.current = 0;
    lastNotifiedSigRef.current = {};
    setTemporalData(null);
    setTemporalStatus('idle');
    setLipData(null);
    setLipStatus('idle');
    setGazeData(null);
    setGazeStatus('idle');
    setRiskAssessment(null);
    setRiskNotifications([]);
    latestLipRef.current = null;
    latestGazeRef.current = null;
    latestTemporalRef.current = null;
    resetTemporalSession(roomCode, userName || 'local');
    resetLipSession(roomCode, userName || 'local');
    resetGazeSession(roomCode, userName || 'local');
    resetRiskSession(roomCode, userName || 'local');
  }, [participantRosterKey, roomCode, userName]);

  // Background Face Detection & Tracking + High-Frequency rPPG Collector loops
  useEffect(() => {
    if (!localStream || isCameraOff) {
      setFaceData(null);
      setAnalysisState('inconclusive');
      rppgBufferRef.current = [];
      setRppgStatus('idle');
      setDeepfakeData(null);
      setDeepfakeStatus('idle');
      setLastDeepfakeAnalyzedAt(null);
      latestRppgRef.current = null;
      latestDeepfakeRef.current = null;
      temporalObsQueueRef.current = [];
      lipQueueRef.current = [];
      gazeQueueRef.current = [];
      setTemporalData(null);
      setTemporalStatus('idle');
      setLipData(null);
      setLipStatus('idle');
      setGazeData(null);
      setGazeStatus('idle');
      latestLipRef.current = null;
      latestGazeRef.current = null;
      latestTemporalRef.current = null;
      latestFaceDataRef.current = null;
      setRiskAssessment(null);
      resetTemporalSession(roomCode, userName || 'local');
      resetLipSession(roomCode, userName || 'local');
      resetGazeSession(roomCode, userName || 'local');
      resetRiskSession(roomCode, userName || 'local');
      isFacePresentRef.current = false;
      latestFaceBboxRef.current = null;
      return;
    }

    const videoEl = hiddenVideoRef.current;
    if (videoEl && videoEl.srcObject !== localStream) {
      videoEl.srcObject = localStream;
      videoEl.play().catch(() => {});
    }

    // 1. Controlled Face & Landmark Tracking loop (~350ms cadence for lip & iris Nyquist resolution)
    const faceIntervalId = setInterval(async () => {
      if (isAnalyzingRef.current) return;
      if (!hiddenVideoRef.current || !hiddenCanvasRef.current) return;
      if (hiddenVideoRef.current.readyState < 2) return;

      try {
        const video = hiddenVideoRef.current;
        const canvas = hiddenCanvasRef.current;
        const ctx = canvas.getContext('2d');
        if (!ctx || video.videoWidth === 0 || video.videoHeight === 0) return;

        // Downscaled 320x240 frame for face tracking
        canvas.width = 320;
        canvas.height = 240;
        ctx.drawImage(video, 0, 0, 320, 240);

        const frameBase64 = canvas.toDataURL('image/jpeg', 0.7);
        const captureTs = Date.now();

        isAnalyzingRef.current = true;
        if (captureTs - lastUiFaceSyncRef.current >= 1000 && analysisState === 'inconclusive') {
          setAnalysisState('analyzing');
        }

        const response = await detectFaceFromFrame(frameBase64, roomCode);

        if (response.success && response.data) {
          const hasFace = Boolean(response.data.face_detected);
          isFacePresentRef.current = hasFace;
          latestFaceDataRef.current = response.data;
          const primaryFace = hasFace ? response.data.faces?.[0] : null;
          const primaryBbox = primaryFace?.bounding_box || null;
          const landmarks = primaryFace?.landmarks || null;

          // Throttle heavy faceData React UI state updates to ~1.0s to keep video rendering silky-smooth
          if (captureTs - lastUiFaceSyncRef.current >= 950) {
            lastUiFaceSyncRef.current = captureTs;
            setFaceData(response.data);
            setLastAnalyzedAt(captureTs);
            setAnalysisState(hasFace ? 'available' : 'inconclusive');
          }

          if (hasFace && primaryBbox) {
            latestFaceBboxRef.current = primaryBbox;

            // Dispatch EfficientNet-B4 Deepfake CNN inference every ~2.4s (reusing captured frame & bbox)
            if (!isDeepfakeAnalyzingRef.current && captureTs - lastDeepfakeRunRef.current >= 2400) {
              isDeepfakeAnalyzingRef.current = true;
              lastDeepfakeRunRef.current = captureTs;
              setDeepfakeStatus('analyzing');

              analyzeDeepfakeFrame(frameBase64, primaryBbox, roomCode)
                .then((dfRes) => {
                  if (dfRes.success && dfRes.data) {
                    setDeepfakeData(dfRes.data);
                    latestDeepfakeRef.current = dfRes.data;
                    setLastDeepfakeAnalyzedAt(dfRes.data.analyzed_at_ms || Date.now());
                    if (dfRes.data.status === 'success') {
                      setDeepfakeStatus(
                        dfRes.data.prediction === 'Inconclusive' ? 'inconclusive' : 'available'
                      );
                    } else if (dfRes.data.status === 'insufficient_data') {
                      setDeepfakeStatus('inconclusive');
                    } else {
                      setDeepfakeStatus('unavailable');
                    }
                  } else {
                    setDeepfakeStatus('unavailable');
                  }
                })
                .catch((err) => {
                  console.warn('Deepfake CNN analysis error:', err);
                  setDeepfakeStatus('unavailable');
                })
                .finally(() => {
                  isDeepfakeAnalyzingRef.current = false;
                });
            }
          } else if (!hasFace) {
            latestFaceBboxRef.current = null;
            setDeepfakeStatus('inconclusive');
          }

          // Queue compact Lip & Eye Gaze observations cleanly
          const lipSubset = hasFace ? extractLandmarkSubset(landmarks, LIP_LANDMARK_IDS) : null;
          const eyeSubset = hasFace ? extractLandmarkSubset(landmarks, EYE_LANDMARK_IDS) : null;

          lipQueueRef.current.push({
            timestamp_ms: captureTs,
            face_detected: hasFace,
            lip_landmarks: lipSubset
          });
          if (lipQueueRef.current.length > 24) lipQueueRef.current.shift();

          gazeQueueRef.current.push({
            timestamp_ms: captureTs,
            face_detected: hasFace,
            bounding_box: primaryBbox,
            eye_landmarks: eyeSubset
          });
          if (gazeQueueRef.current.length > 24) gazeQueueRef.current.shift();

          // Dispatch Lip & A/V Sync analysis every ~1.6s
          if (!isLipAnalyzingRef.current && captureTs - lastLipRunRef.current >= 1600) {
            const lipBatch = lipQueueRef.current.splice(0, lipQueueRef.current.length);
            if (lipBatch.length > 0) {
              isLipAnalyzingRef.current = true;
              lastLipRunRef.current = captureTs;
              const audioSlice = audioBufferRef.current.slice(-30);

              analyzeLipSequence({
                session_id: roomCode,
                participant_id: userName || 'local',
                append_to_session: true,
                frames: lipBatch,
                audio_samples: audioSlice,
                audio_available: audioAvailableRef.current,
                audio_muted: isMutedRef.current
              })
                .then((lipRes) => {
                  if (lipRes.success && lipRes.data) {
                    setLipData(lipRes.data);
                    latestLipRef.current = lipRes.data;
                    setLipStatus(lipRes.data.status);
                  } else {
                    setLipStatus('unavailable');
                  }
                })
                .catch(() => setLipStatus('unavailable'))
                .finally(() => {
                  isLipAnalyzingRef.current = false;
                });
            }
          }

          // Dispatch Eye Gaze analysis every ~1.6s
          if (!isGazeAnalyzingRef.current && captureTs - lastGazeRunRef.current >= 1600) {
            const gazeBatch = gazeQueueRef.current.splice(0, gazeQueueRef.current.length);
            if (gazeBatch.length > 0) {
              isGazeAnalyzingRef.current = true;
              lastGazeRunRef.current = captureTs;

              analyzeGazeSequence({
                session_id: roomCode,
                participant_id: userName || 'local',
                append_to_session: true,
                frames: gazeBatch
              })
                .then((gazeRes) => {
                  if (gazeRes.success && gazeRes.data) {
                    setGazeData(gazeRes.data);
                    latestGazeRef.current = gazeRes.data;
                    setGazeStatus(gazeRes.data.status);
                  } else {
                    setGazeStatus('unavailable');
                  }
                })
                .catch(() => setGazeStatus('unavailable'))
                .finally(() => {
                  isGazeAnalyzingRef.current = false;
                });
            }
          }

          // Queue timestamped observation for Step 5 Temporal & Behavioural Analysis (every ~700ms)
          const lumaStats = sampleRegionLuminance(ctx, 320, 240, primaryBbox);
          const lastTempTs = temporalObsQueueRef.current.length
            ? temporalObsQueueRef.current[temporalObsQueueRef.current.length - 1].timestamp_ms
            : 0;
          if (captureTs - lastTempTs >= 700) {
            temporalObsQueueRef.current.push({
              timestamp_ms: captureTs,
              face_detected: hasFace,
              bounding_box: primaryBbox,
              landmarks: landmarks,
              frame_luma: lumaStats.frameLuma,
              face_luma: lumaStats.faceLuma,
              rppg_result: latestRppgRef.current,
              deepfake_result: latestDeepfakeRef.current
            });
            if (temporalObsQueueRef.current.length > 12) {
              temporalObsQueueRef.current.shift();
            }
          }

          // Dispatch periodic non-overlapping temporal analysis every ~2.4s
          if (!isTemporalAnalyzingRef.current && captureTs - lastTemporalRunRef.current >= 2400) {
            const batch = temporalObsQueueRef.current.splice(0, temporalObsQueueRef.current.length);
            if (batch.length > 0) {
              isTemporalAnalyzingRef.current = true;
              lastTemporalRunRef.current = captureTs;
              setTemporalStatus((prev) => (prev === 'idle' ? 'insufficient_data' : 'analyzing'));

              analyzeTemporalSequence({
                session_id: roomCode,
                participant_id: userName || 'local',
                append_to_session: true,
                frames: batch,
                latest_rppg: latestRppgRef.current,
                latest_deepfake: latestDeepfakeRef.current,
                latest_lip: latestLipRef.current,
                latest_gaze: latestGazeRef.current
              })
                .then((tempRes) => {
                  if (tempRes.success && tempRes.data) {
                    setTemporalData(tempRes.data);
                    latestTemporalRef.current = tempRes.data;
                    setTemporalStatus(
                      tempRes.data.status === 'insufficient_data' ? 'insufficient_data' : 'available'
                    );
                  } else {
                    setTemporalStatus('unavailable');
                  }
                })
                .catch((err) => {
                  console.warn('Temporal analysis error:', err);
                  setTemporalStatus('unavailable');
                })
                .finally(() => {
                  isTemporalAnalyzingRef.current = false;
                });
            }
          }

          // Dispatch Unified AI Risk Assessment (~1.8s non-overlapping, reusing all 8 actual modules)
          if (!isRiskAssessingRef.current && captureTs - lastRiskRunRef.current >= 1800) {
            isRiskAssessingRef.current = true;
            lastRiskRunRef.current = captureTs;
            const curFace = latestFaceDataRef.current || response.data;
            const curPrimary = curFace?.faces?.[0] || null;
            const curTemp = latestTemporalRef.current;
            const curGaze = latestGazeRef.current;

            assessRiskState({
              session_id: roomCode,
              participant_id: userName || 'local',
              participant_name: userName || 'Participant',
              role: isHost ? 'interviewer' : 'candidate',
              timestamp_ms: captureTs,
              face_detection: curFace,
              facial_landmarks: curPrimary ? { landmark_count: curPrimary.landmark_count || 0 } : null,
              rppg: latestRppgRef.current,
              deepfake_cnn: latestDeepfakeRef.current,
              head_rotation: {
                head_movement_state: curTemp?.facial_behaviour?.head_movement_state || null,
                extreme_head_turn_frames: curGaze?.extreme_head_turn_frames || 0
              },
              lip_audio_sync: latestLipRef.current,
              eye_gaze: curGaze,
              temporal_analysis: curTemp
            })
              .then((riskRes) => {
                if (riskRes.success && riskRes.data) {
                  setRiskAssessment(riskRes.data);
                  const sock = getSocket();
                  if (sock) {
                    sock.emit('risk-assessment-update', {
                      roomCode,
                      assessment: riskRes.data
                    });
                  }
                  if (riskRes.data.risk_changed) {
                    pushRiskNotification(riskRes.data, isHost ? `${userName} (Host)` : userName);
                  }
                }
              })
              .catch((err) => console.warn('Unified risk assessment error:', err))
              .finally(() => {
                isRiskAssessingRef.current = false;
              });
          }
        } else {
          setAnalysisState('unavailable');
          isFacePresentRef.current = false;
          setDeepfakeStatus('unavailable');
          setTemporalStatus('unavailable');
          setLipStatus('unavailable');
          setGazeStatus('unavailable');
        }
      } catch (err) {
        console.warn('Face detection frame capture error:', err);
        setAnalysisState('unavailable');
        isFacePresentRef.current = false;
      } finally {
        isAnalyzingRef.current = false;
      }
    }, 350);

    // 2. High-Frequency rPPG Collector loop (every 100ms = 10 FPS)
    const rppgIntervalId = setInterval(() => {
      if (!isFacePresentRef.current) {
        if (rppgBufferRef.current.length > 0 && !isRppgAnalyzingRef.current) {
          if (rppgStatus !== 'idle' && rppgStatus !== 'collecting') {
            setRppgStatus('collecting');
          }
        }
        return;
      }

      const video = hiddenVideoRef.current;
      const rppgCanvas = rppgCanvasRef.current;
      if (!video || !rppgCanvas || video.readyState < 2) return;
      if (video.videoWidth === 0 || video.videoHeight === 0) return;

      const rppgCtx = rppgCanvas.getContext('2d');
      if (!rppgCtx) return;

      const vw = video.videoWidth;
      const vh = video.videoHeight;
      const bbox = latestFaceBboxRef.current;

      // Crop directly to 64x64 matching PhysNet model requirements
      rppgCanvas.width = 64;
      rppgCanvas.height = 64;

      if (bbox && bbox.width > 0 && bbox.height > 0) {
        const padW = bbox.width * 0.1;
        const padH = bbox.height * 0.1;
        const sx = Math.max(0, (bbox.x - padW) * vw);
        const sy = Math.max(0, (bbox.y - padH) * vh);
        const sw = Math.min(vw - sx, (bbox.width + padW * 2) * vw);
        const sh = Math.min(vh - sy, (bbox.height + padH * 2) * vh);

        rppgCtx.drawImage(video, sx, sy, sw, sh, 0, 0, 64, 64);
      } else {
        const minDim = Math.min(vw, vh);
        const sx = (vw - minDim) / 2;
        const sy = (vh - minDim) / 2;
        rppgCtx.drawImage(video, sx, sy, minDim, minDim, 0, 0, 64, 64);
      }

      const frameBase64 = rppgCanvas.toDataURL('image/jpeg', 0.7);
      const captureTs = Date.now();

      rppgBufferRef.current.push({
        frame_base64: frameBase64,
        timestamp_ms: captureTs
      });

      // Keep maximum sliding buffer of 24 frames (~2.4s)
      if (rppgBufferRef.current.length > 24) {
        rppgBufferRef.current.shift();
      }

      // Buffer status update & dispatch PhysNet analysis
      if (rppgBufferRef.current.length < 18) {
        if (!isRppgAnalyzingRef.current && rppgStatus !== 'collecting') {
          setRppgStatus('collecting');
        }
      } else if (!isRppgAnalyzingRef.current) {
        isRppgAnalyzingRef.current = true;
        setRppgStatus('analyzing');

        const sequenceSnapshot = [...rppgBufferRef.current];

        analyzeRPPGSequence(sequenceSnapshot, 10.0, roomCode)
          .then((rppgRes) => {
            if (rppgRes.success && rppgRes.data) {
              setRppgData(rppgRes.data);
              latestRppgRef.current = { ...rppgRes.data, analyzed_at_ms: Date.now() };
              if (rppgRes.data.status === 'insufficient_data') {
                setRppgStatus('collecting');
              } else if (rppgRes.data.signal_available) {
                setRppgStatus('available');
              } else {
                setRppgStatus('unavailable');
              }
            } else {
              setRppgStatus('error');
            }
          })
          .catch((err) => {
            console.warn('rPPG sequence analysis error:', err);
            setRppgStatus('error');
          })
          .finally(() => {
            isRppgAnalyzingRef.current = false;
            // Keep recent 8 frames so next ~1 sec of capture provides a fresh full sequence
            if (rppgBufferRef.current.length > 8) {
              rppgBufferRef.current = rppgBufferRef.current.slice(-8);
            }
          });
      }
    }, 100);

    return () => {
      clearInterval(faceIntervalId);
      clearInterval(rppgIntervalId);
      isAnalyzingRef.current = false;
      isRppgAnalyzingRef.current = false;
      isDeepfakeAnalyzingRef.current = false;
      isTemporalAnalyzingRef.current = false;
      isLipAnalyzingRef.current = false;
      isGazeAnalyzingRef.current = false;
      isRiskAssessingRef.current = false;
      resetTemporalSession(roomCode, userName || 'local');
      resetLipSession(roomCode, userName || 'local');
      resetGazeSession(roomCode, userName || 'local');
      resetRiskSession(roomCode, userName || 'local');
    };
  }, [localStream, isCameraOff, roomCode, userName]);

  const maxCapacity = maxParticipants || 5;

  const handleCopyCode = async () => {
    try {
      await navigator.clipboard.writeText(roomCode);
      setIsCopied(true);
      setTimeout(() => setIsCopied(false), 2000);
    } catch (err) {
      console.warn('Copy failed', err);
    }
  };

  const getStatusBadge = () => {
    switch (callStatus) {
      case 'connected':
        return (
          <div className="flex items-center space-x-1.5 px-3 py-1.5 rounded-full bg-emerald-50 border border-emerald-200 text-emerald-700 text-xs font-semibold">
            <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
            <Users className="w-3.5 h-3.5" />
            <span>{participantCount} / {maxCapacity} Participants</span>
          </div>
        );
      case 'connecting':
        return (
          <div className="flex items-center space-x-1.5 px-3 py-1.5 rounded-full bg-amber-50 border border-amber-200 text-amber-700 text-xs font-semibold">
            <span className="w-2 h-2 rounded-full bg-amber-500 animate-ping" />
            <Wifi className="w-3.5 h-3.5" />
            <span>Connecting...</span>
          </div>
        );
      case 'waiting-peer':
        return (
          <div className="flex items-center space-x-1.5 px-3 py-1.5 rounded-full bg-deepsea-50 border border-deepsea-200 text-deepsea-800 text-xs font-semibold">
            <span className="w-2 h-2 rounded-full bg-deepsea-600 animate-soft-pulse" />
            <span>{participantCount} / {maxCapacity} (Waiting for peers)</span>
          </div>
        );
      case 'peer-disconnected':
        return (
          <div className="flex items-center space-x-1.5 px-3 py-1.5 rounded-full bg-slate-100 border border-slate-300 text-slate-700 text-xs font-semibold">
            <WifiOff className="w-3.5 h-3.5 text-slate-500" />
            <span>Participant Disconnected</span>
          </div>
        );
      case 'failed':
        return (
          <div className="flex items-center space-x-1.5 px-3 py-1.5 rounded-full bg-rose-50 border border-rose-200 text-rose-700 text-xs font-semibold">
            <WifiOff className="w-3.5 h-3.5 text-rose-500" />
            <span>Connection Failed – Please try again</span>
          </div>
        );
      default:
        return (
          <div className="flex items-center space-x-1.5 px-3 py-1.5 rounded-full bg-slate-100 border border-slate-200 text-slate-600 text-xs font-semibold">
            <span>{statusMessage}</span>
          </div>
        );
    }
  };

  // Helper to dynamically size remote participants grid in normal mode
  const getGridClasses = () => {
    const count = remotePeers.length;
    if (count <= 1) return 'grid-cols-1 grid-rows-1';
    if (count === 2) return 'grid-cols-1 md:grid-cols-2';
    return 'grid-cols-1 sm:grid-cols-2 md:grid-cols-2';
  };

  // Find the peer that is currently focused in full screen (if any)
  const fullScreenRemotePeer = remotePeers.find((p) => p.peerId === focusedPeerId);

  return (
    <div className="flex-1 flex flex-col h-full overflow-hidden bg-slate-950">
      {/* Call Header Bar (shown clearly in video call) */}
      <div className="bg-white border-b border-slate-200 px-4 sm:px-6 py-2.5 flex flex-wrap items-center justify-between gap-2 z-20 shrink-0">
        {/* Room info & Status */}
        <div className="flex items-center space-x-2 flex-wrap gap-2">
          <div className="flex items-center space-x-2 bg-slate-50 px-3 py-1.5 rounded-xl border border-slate-200">
            <Shield className="w-4 h-4 text-deepsea-700" />
            <span className="text-xs font-medium text-slate-500">Room:</span>
            <span className="text-sm font-mono font-bold text-deepsea-900 tracking-wider">{roomCode}</span>
          </div>
          <button
            onClick={handleCopyCode}
            className={`inline-flex items-center space-x-1.5 px-2.5 py-1.5 rounded-xl text-xs font-semibold transition-all shadow-xs cursor-pointer ${
              isCopied ? 'bg-emerald-600 text-white' : 'bg-white border border-slate-200 text-slate-700 hover:bg-slate-50'
            }`}
          >
            {isCopied ? <><Check className="w-3.5 h-3.5" /><span>Copied!</span></> : <><Copy className="w-3.5 h-3.5" /><span>Copy</span></>}
          </button>
          {getStatusBadge()}

          {/* Reset to Grid button if a screen is currently full screen */}
          {focusedPeerId && (
            <button
              onClick={() => setFocusedPeerId(null)}
              className="inline-flex items-center space-x-1 px-2.5 py-1.5 rounded-xl text-xs font-semibold bg-sky-50 text-sky-800 border border-sky-200 hover:bg-sky-100 transition-colors cursor-pointer"
              title="Reset to Grid View"
            >
              <Grid className="w-3.5 h-3.5" />
              <span>Grid View</span>
            </button>
          )}
        </div>

        {/* Right: Security indicator + panel toggle */}
        <div className="flex items-center space-x-2">
          <SecurityIndicator 
            analysisResult={riskAssessment}
            faceData={faceData}
            analysisState={analysisState}
          />
          <button
            onClick={() => setSecurityPanelOpen(!securityPanelOpen)}
            className={`flex items-center space-x-1.5 px-3 py-1.5 rounded-xl border text-xs font-semibold transition-all cursor-pointer ${
              securityPanelOpen 
                ? 'bg-deepsea-900 text-white border-deepsea-900 shadow-xs' 
                : 'border-slate-200 text-slate-700 hover:bg-slate-50 hover:text-deepsea-900'
            }`}
            title={securityPanelOpen ? 'Hide AI Security Panel' : 'Show AI Security Panel'}
            aria-label="Toggle AI Security Panel"
          >
            <Shield className="w-3.5 h-3.5 text-sky-400" />
            <span className="hidden sm:inline">AI Security</span>
            {securityPanelOpen ? <PanelRightClose className="w-3.5 h-3.5" /> : <PanelRight className="w-3.5 h-3.5" />}
          </button>
        </div>
      </div>

      {/* Compact Dark SCREEN ANALYSIS Selector Bar directly under call header (zero video overlap) */}
      <ScreenAnalysisBar
        isHost={isHost}
        availableSources={availableScreenSources}
        selectedSourceId={selectedScreenSourceId}
        selectedScreenMeta={selectedScreenMeta}
        selectionStatus={screenSelectionStatus}
        analysisPhase={screenAnalysisPhase}
        analysisResult={screenAnalysisResult}
        onSelectSource={handleSelectScreenSource}
      />

      {/* Main Call Viewport (Auto-Adjusting Side-by-Side Layout) */}
      <div className="flex-1 flex flex-row overflow-hidden relative w-full h-full">
        {/* Non-disruptive Live Risk Change Notifications (Candidate & Interviewer) */}
        {riskNotifications.length > 0 && (
          <div className="fixed top-16 right-4 z-50 space-y-2 max-w-xs sm:max-w-sm pointer-events-auto">
            {riskNotifications.map((note) => {
              const badgeColor =
                note.riskLevel === 'HIGH RISK'
                  ? 'border-rose-500/70 bg-rose-950/95 text-rose-100'
                  : note.riskLevel === 'MEDIUM RISK'
                  ? 'border-amber-500/70 bg-amber-950/95 text-amber-100'
                  : note.riskLevel === 'LOW RISK'
                  ? 'border-emerald-500/70 bg-emerald-950/95 text-emerald-100'
                  : 'border-slate-600 bg-slate-900/95 text-slate-100';
              return (
                <div
                  key={note.id}
                  className={`rounded-xl border px-3.5 py-2.5 shadow-2xl backdrop-blur-md text-xs flex items-start justify-between space-x-2.5 transition-all ${badgeColor}`}
                  role="status"
                >
                  <div className="space-y-0.5">
                    <div className="flex items-center space-x-1.5 font-bold">
                      <Shield className="w-3.5 h-3.5 shrink-0" />
                      <span>
                        {note.participantName}: {note.riskLevel}
                      </span>
                    </div>
                    <p className="text-[11px] opacity-90 leading-snug">{note.reason}</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setRiskNotifications((prev) => prev.filter((x) => x.id !== note.id))}
                    className="text-white/70 hover:text-white text-[11px] font-bold px-1 cursor-pointer"
                    aria-label="Dismiss notification"
                  >
                    ✕
                  </button>
                </div>
              );
            })}
          </div>
        )}
        {/* Primary Video Stage — Automatically resizes when AI Security screen opens */}
        <div 
          ref={stageContainerRef}
          className="flex-1 min-w-0 h-full relative flex flex-col p-3 sm:p-4 overflow-hidden bg-slate-900 transition-all duration-300 ease-in-out"
        >
          {/* STAGE CONTAINER */}
          <div className="flex-1 w-full h-full relative overflow-hidden rounded-2xl flex items-center justify-center">

            {/* ── MODE 1: A SPECIFIC REMOTE PARTICIPANT IS FULL SCREEN ── */}
            {fullScreenRemotePeer ? (
              <div className="w-full h-full relative">
                <VideoPanel
                  stream={fullScreenRemotePeer.stream}
                  name={fullScreenRemotePeer.peerName || 'Remote Participant'}
                  isLocal={false}
                  statusLabel="Full Screen"
                  isFullScreen={true}
                  onToggleFullScreen={() => setFocusedPeerId(null)}
                />

                {/* Strip of other participants at top for easy switching */}
                {remotePeers.length > 1 && (
                  <div className="absolute top-4 left-1/2 -translate-x-1/2 z-20 flex items-center space-x-2 bg-slate-950/80 backdrop-blur-md p-1.5 rounded-xl border border-white/10 shadow-lg max-w-full overflow-x-auto">
                    {remotePeers.map((p) => (
                      <button
                        key={p.peerId}
                        onClick={() => setFocusedPeerId(p.peerId === focusedPeerId ? null : p.peerId)}
                        className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold transition-all ${
                          p.peerId === focusedPeerId
                            ? 'bg-sky-500 text-white shadow-xs'
                            : 'text-slate-300 hover:bg-slate-800 hover:text-white'
                        }`}
                      >
                        {p.peerName || 'Participant'}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            ) : focusedPeerId === 'local' ? (
              /* ── MODE 2: LOCAL USER SCREEN IS EXPANDED TO FULL SCREEN ── */
              <div className="w-full h-full relative">
                <VideoPanel
                  stream={localStream}
                  name={`${userName} (You)`}
                  isLocal={true}
                  isMuted={isMuted}
                  isCameraOff={isCameraOff}
                  statusLabel="Your Full Screen"
                  isFullScreen={true}
                  onToggleFullScreen={() => setFocusedPeerId(null)}
                />
              </div>
            ) : (
              /* ── MODE 3: DEFAULT PARTICIPANTS STAGE (BIG PARTICIPANTS GRID) ── */
              remotePeers.length === 0 ? (
                /* No remote participants yet -> Large waiting room screen */
                <div className="w-full h-full flex flex-col items-center justify-center p-6 text-center space-y-5 bg-gradient-to-b from-slate-900 to-slate-950 rounded-2xl border border-slate-800/80">
                  <div className="relative">
                    <div className="w-20 h-20 rounded-3xl bg-deepsea-900 border-2 border-deepsea-700/60 flex items-center justify-center text-sky-400 shadow-2xl">
                      <UserPlus className="w-10 h-10 text-sky-400" />
                    </div>
                    <span className="absolute -top-1 -right-1 w-5 h-5 bg-emerald-500 rounded-full border-2 border-slate-900 animate-pulse" />
                  </div>

                  <div className="space-y-2 max-w-md">
                    <h3 className="text-xl sm:text-2xl font-bold text-white tracking-tight">
                      Waiting for Participants to Join
                    </h3>
                    <p className="text-xs sm:text-sm text-slate-400 leading-relaxed">
                      This room accepts <strong className="text-sky-300">up to {maxCapacity} participants</strong>. Share the room code below to invite others into this secure session.
                    </p>
                  </div>

                  {/* Room Code Card */}
                  <div className="bg-slate-800/80 border border-slate-700 px-6 py-3 rounded-2xl flex items-center space-x-3 shadow-lg">
                    <span className="font-mono text-xl sm:text-2xl font-extrabold text-white tracking-wider">
                      {roomCode}
                    </span>
                    <button
                      onClick={handleCopyCode}
                      className="p-2 rounded-xl bg-deepsea-700 hover:bg-deepsea-600 text-white transition-all cursor-pointer"
                      title="Copy Room Code"
                    >
                      {isCopied ? <Check className="w-4 h-4 text-emerald-400" /> : <Copy className="w-4 h-4" />}
                    </button>
                  </div>

                  <div className="inline-flex items-center space-x-2 text-xs text-sky-400 bg-sky-950/60 border border-sky-800/40 px-3.5 py-1.5 rounded-full">
                    <Sparkles className="w-3.5 h-3.5" />
                    <span>Your camera window is in the corner and can be dragged anywhere.</span>
                  </div>
                </div>
              ) : (
                /* Grid of Remote Participants (Big Screen) */
                <div className={`w-full h-full grid ${getGridClasses()} gap-3 items-stretch justify-items-stretch overflow-hidden`}>
                  {remotePeers.map((peer) => (
                    <div key={peer.peerId} className="w-full h-full min-h-0 min-w-0">
                      <VideoPanel
                        stream={peer.stream}
                        name={peer.peerName || 'Remote Participant'}
                        isLocal={false}
                        statusLabel="Participant"
                        isFullScreen={false}
                        onToggleFullScreen={() => setFocusedPeerId(peer.peerId)}
                      />
                    </div>
                  ))}
                </div>
              )
            )}

            {/* SHORT & MOVEABLE: Local User's Camera Screen (when not full screen) */}
            {focusedPeerId !== 'local' && (
              <MoveableUserVideo
                stream={localStream}
                name={`${userName}`}
                isMuted={isMuted}
                isCameraOff={isCameraOff}
                containerRef={stageContainerRef}
                isFullScreen={false}
                onToggleFullScreen={() => setFocusedPeerId('local')}
              />
            )}
          </div>

          {/* Spacer for floating bottom controls */}
          <div className="h-16" />
        </div>

        {/* Docked AI Security Screen (Auto-Adjusts Side-by-Side without overlaying) */}
        <div
          className={`h-full shrink-0 border-l border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 transition-all duration-300 ease-in-out flex flex-col z-20 ${
            securityPanelOpen
              ? 'w-full sm:w-96 md:w-[440px] lg:w-[480px] xl:w-[510px] opacity-100'
              : 'w-0 overflow-hidden border-l-0 opacity-0 pointer-events-none'
          }`}
        >
          <SecurityPanel
            isOpen={securityPanelOpen}
            onClose={() => setSecurityPanelOpen(false)}
            analysisState={analysisState}
            faceData={faceData}
            rppgData={rppgData}
            rppgStatus={rppgStatus}
            deepfakeData={deepfakeData}
            deepfakeStatus={deepfakeStatus}
            lastDeepfakeAnalyzedAt={lastDeepfakeAnalyzedAt}
            temporalData={temporalData}
            temporalStatus={temporalStatus}
            lipData={lipData}
            lipStatus={lipStatus}
            gazeData={gazeData}
            gazeStatus={gazeStatus}
            isAudioMuted={isMuted}
            riskAssessment={riskAssessment}
            peerRiskMap={peerRiskMap}
            isHost={isHost}
            userName={userName}
            lastAnalyzedAt={lastAnalyzedAt}
            isDocked={true}
          />
        </div>
      </div>

      {/* Floating Right-Edge Tab Trigger when closed */}
      {!securityPanelOpen && (
        <button
          onClick={() => setSecurityPanelOpen(true)}
          className="fixed right-0 top-1/2 -translate-y-1/2 z-30 hidden sm:flex items-center space-x-1 py-3 px-2 rounded-l-xl bg-deepsea-900/90 hover:bg-deepsea-900 text-white shadow-xl backdrop-blur-xs border border-r-0 border-white/20 transition-all cursor-pointer group hover:pl-3"
          title="Open AI Security Panel"
          aria-label="Open AI Security Panel"
        >
          <Shield className="w-4 h-4 text-sky-400 group-hover:scale-110 transition-transform" />
          <span className="text-[11px] font-bold [writing-mode:vertical-lr] rotate-180 tracking-wider">
            AI SECURITY
          </span>
        </button>
      )}

      {/* Floating Bottom Controls */}
      <div className="fixed bottom-6 left-1/2 -translate-x-1/2 z-30">
        <CallControls
          isMuted={isMuted}
          isCameraOff={isCameraOff}
          sharedScreenCount={localScreenShares.length}
          onToggleMicrophone={toggleMicrophone}
          onToggleCamera={toggleCamera}
          onShareScreen={startScreenShare}
          onStopScreenShare={() => {
            if (localScreenShares.some((s) => s.sourceId === selectedScreenSourceId)) {
              setScreenSelectionStatus('SCREEN SHARING STOPPED');
              setScreenAnalysisPhase('stopped');
              setScreenAnalysisResult(null);
            }
            localScreenShares.forEach((share) => stopScreenShare(share.sourceId));
          }}
          onEndCall={endCall}
        />
      </div>

      {/* Hidden elements for background camera & single-selected screen capture */}
      <video
        ref={hiddenVideoRef}
        autoPlay
        playsInline
        muted
        style={{ display: 'none' }}
        aria-hidden="true"
      />
      <canvas
        ref={hiddenCanvasRef}
        style={{ display: 'none' }}
        aria-hidden="true"
      />
      <canvas
        ref={rppgCanvasRef}
        width={64}
        height={64}
        style={{ display: 'none' }}
        aria-hidden="true"
      />
      <video
        ref={screenVideoRef}
        autoPlay
        playsInline
        muted
        style={{ display: 'none' }}
        aria-hidden="true"
      />
      <canvas
        ref={screenCanvasRef}
        width={480}
        height={270}
        style={{ display: 'none' }}
        aria-hidden="true"
      />

      {/* Permission Modal */}
      <PermissionModal
        error={permissionError}
        onRetry={retryPermissions}
        onExit={endCall}
      />
    </div>
  );
}
