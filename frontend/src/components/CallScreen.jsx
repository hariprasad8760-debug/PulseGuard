import React, { useState, useRef, useEffect } from 'react';
import { useWebRTC } from '../hooks/useWebRTC';
import VideoPanel from './VideoPanel';
import MoveableUserVideo from './MoveableUserVideo';
import CallControls from './CallControls';
import PermissionModal from './PermissionModal';
import SecurityPanel from './SecurityPanel';
import SecurityIndicator from './SecurityIndicator';
import AccessControlBar from './AccessControlBar';
import {
  detectFaceFromFrame,
  analyzeRPPGSequence,
  analyzeDeepfakeFrame,
  analyzeTemporalSequence,
  resetTemporalSession,
  analyzeLipSequence,
  resetLipSession,
  assessRiskState,
  getLatestRiskAssessment,
  resetRiskSession,
  analyzeScreenFrame,
  resetScreenSession,
  verifyVoiceSegment,
  resetVoiceBaseline,
  fetchRoomParticipants,
  updateRoomSecurityPermission,
  kickRoomParticipant,
  blockRoomParticipant,
  unblockRoomParticipant,
  setActiveAnalysisTarget,
  fetchMyRoomPermissions,
  getCurrentUser,
  ALL_ANALYSIS_KEYS
} from '../services/api';
import { getSocket } from '../services/socket';
import { computeAudioRms, encodeFloat32PcmToBase64, mergeFloat32Chunks } from '../utils/audioPcm';

const LIP_LANDMARK_IDS = [61, 291, 13, 14, 82, 87, 312, 317, 0, 17, 33, 263];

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

function compactFaceSnapshot(faceRes) {
  if (!faceRes) return null;
  const firstFace = faceRes.faces?.[0];
  return {
    status: faceRes.status,
    face_detected: faceRes.face_detected,
    face_count: faceRes.face_count,
    faces: firstFace
      ? [
          {
            bounding_box: firstFace.bounding_box || null,
            landmark_count: firstFace.landmark_count || 0,
            key_regions: firstFace.key_regions || null
          }
        ]
      : []
  };
}

function createEmptyParticipantAnalysis(target) {
  return {
    participantId: target.id,
    participantName: target.name,
    role: target.role,
    isHost: Boolean(target.isHost),
    isLocal: Boolean(target.isLocal),
    hasVideo: Boolean(target.hasVideo),
    faceData: null,
    analysisState: 'inconclusive',
    lastAnalyzedAt: null,
    rppgData: null,
    rppgStatus: 'idle',
    deepfakeData: null,
    deepfakeStatus: 'idle',
    lastDeepfakeAnalyzedAt: null,
    temporalData: null,
    temporalStatus: 'idle',
    lipData: null,
    lipStatus: 'idle',
    riskAssessment: null,
    updatedAt: Date.now()
  };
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
  Grid,
  Mic,
  Lock,
  Unlock,
  X,
  UserCheck,
  Video,
  PhoneOff,
  Ban,
  RotateCcw,
  AlertTriangle,
  CheckCircle2
} from 'lucide-react';

export default function CallScreen({ roomData, initialStream = null, candidateId = null, onLeaveCall }) {
  const { roomCode, userName, isHost, maxParticipants = 5 } = roomData;
  const participantVerificationId = candidateId || userName || 'local';
  const roomMode = roomData?.roomMode === 'normal' ? 'normal' : 'interview';
  const isNormalMode = roomMode === 'normal';
  const enabledAnalyses = isNormalMode
    ? []
    : Array.isArray(roomData?.enabledAnalyses)
    ? roomData.enabledAnalyses
    : ALL_ANALYSIS_KEYS;

  const enableFaceLiveness = !isNormalMode && enabledAnalyses.includes('face_liveness');
  const enableDeepfake = !isNormalMode && enabledAnalyses.includes('deepfake');
  const enableTemporal = !isNormalMode && enabledAnalyses.includes('temporal');
  const enableLip = !isNormalMode && enabledAnalyses.includes('lip');
  const enableScreenAnalysis = !isNormalMode && enabledAnalyses.includes('screen');
  const enableVoiceAnalysis = !isNormalMode && enabledAnalyses.includes('voice');

  const hasVisionPipeline = enableFaceLiveness || enableDeepfake || enableTemporal || enableLip;
  const hasAnyDashboardAI = hasVisionPipeline || enableScreenAnalysis;

  const [isCopied, setIsCopied] = useState(false);
  const [securityPanelOpen, setSecurityPanelOpen] = useState(false);
  const [callClock, setCallClock] = useState(() =>
    new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  );

  useEffect(() => {
    const id = setInterval(() => {
      setCallClock(new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }));
    }, 30000);
    return () => clearInterval(id);
  }, []);

  // Role-based AI Security & Call Privilege control:
  // Host ALWAYS holds full authority (Access Privilege toggles, Cut/Block, active candidate selection).
  // Newly joined candidates default to normal video call ONLY (canViewSecurity=false).
  // When Host grants AI security privilege ON, the candidate receives AI Security Bar viewing privileges
  // and becomes eligible for Host-selected AI analysis — WITHOUT gaining Host moderation/permission powers.
  const currentAuthUser = getCurrentUser();
  const currentAuthUserId = currentAuthUser?.id || null;
  const [canViewSecurity, setCanViewSecurity] = useState(Boolean(isHost));
  const hasHostPrivilege = Boolean(isHost);
  const hasSecurityAccess = Boolean((isHost || canViewSecurity) && hasAnyDashboardAI);
  const canManageParticipants = Boolean(!isNormalMode && isHost);
  const hasSecurityAccessRef = useRef(hasSecurityAccess);
  useEffect(() => {
    hasSecurityAccessRef.current = hasSecurityAccess;
  }, [hasSecurityAccess]);
  const [permissionsModalOpen, setPermissionsModalOpen] = useState(false);
  const [roomParticipants, setRoomParticipants] = useState([]);
  const [loadingParticipants, setLoadingParticipants] = useState(false);
  const [updatingPermKey, setUpdatingPermKey] = useState(null);
  const [moderatingKey, setModeratingKey] = useState(null);
  const [permFeedback, setPermFeedback] = useState(null);
  const hasLoadedParticipantsRef = useRef(false);
  
  // Real-time Face Detection & Security Analysis state
  const [faceData, setFaceData] = useState(null);
  const [analysisState, setAnalysisState] = useState('inconclusive'); // 'analyzing' | 'available' | 'unavailable' | 'inconclusive'
  const [lastAnalyzedAt, setLastAnalyzedAt] = useState(null);

  // rPPG Pulse Estimation state (PhysNet 3D-CNN)
  const [rppgData, setRppgData] = useState(null);
  const [rppgStatus, setRppgStatus] = useState('idle'); // 'idle' | 'collecting' | 'analyzing' | 'available' | 'unavailable' | 'error'
  const rppgBufferRef = useRef([]); // Stores sequence of { frame_base64, timestamp_ms }
  const isRppgAnalyzingRef = useRef(false);
  const rppgRetryAfterRef = useRef(0);
  const latestFaceBboxRef = useRef(null);
  const isFacePresentRef = useRef(false);
  const noFaceMissStreakRef = useRef(0);
  const isCameraBlackRef = useRef(false);

  // Deepfake CNN Detection state (EfficientNet-B4)
  const [deepfakeData, setDeepfakeData] = useState(null);
  const [deepfakeStatus, setDeepfakeStatus] = useState('idle'); // 'idle' | 'analyzing' | 'available' | 'inconclusive' | 'unavailable'
  const [lastDeepfakeAnalyzedAt, setLastDeepfakeAnalyzedAt] = useState(null);
  const isDeepfakeAnalyzingRef = useRef(false);
  const lastDeepfakeRunRef = useRef(0);
  const deepfakeRetryAfterRef = useRef(0);

  // Temporal & Behavioural Analysis state (Step 5)
  const [temporalData, setTemporalData] = useState(null);
  const [temporalStatus, setTemporalStatus] = useState('idle'); // 'idle' | 'analyzing' | 'available' | 'insufficient_data' | 'unavailable'
  const temporalObsQueueRef = useRef([]);
  const isTemporalAnalyzingRef = useRef(false);
  const lastTemporalRunRef = useRef(0);
  const latestRppgRef = useRef(null);
  const latestDeepfakeRef = useRef(null);

  // Visual-only Lip Movement state (Voice Verification is strictly isolated in independent pre-interview & bottom popup monitors)
  const [lipData, setLipData] = useState(null);
  const [lipStatus, setLipStatus] = useState('idle');
  const lipQueueRef = useRef([]);
  const lipAudioQueueRef = useRef([]);
  const isLipAnalyzingRef = useRef(false);
  const lastLipRunRef = useRef(0);
  const lastUiFaceSyncRef = useRef(0);
  const latestLipRef = useRef(null);
  const latestTemporalRef = useRef(null);
  const latestFaceDataRef = useRef(null);
  const isMutedRef = useRef(false);

  // Unified AI Risk Assessment & Real-Time Notifications state (Step 6)
  const [riskAssessment, setRiskAssessment] = useState(null);
  const [peerRiskMap, setPeerRiskMap] = useState({});
  const [riskNotifications, setRiskNotifications] = useState([]);
  const isRiskAssessingRef = useRef(false);
  const lastRiskRunRef = useRef(0);
  const lastNotifiedSigRef = useRef({});

  // Single-target candidate-wise AI analysis state (strictly NO round-robin, NO Host self-analysis)
  const [selectedAnalysisPid, setSelectedAnalysisPid] = useState(null);
  const [analysisTargetReadyPid, setAnalysisTargetReadyPid] = useState(null);
  const [remoteSelectedCandidate, setRemoteSelectedCandidate] = useState(null);
  const [remoteEligibleCandidates, setRemoteEligibleCandidates] = useState([]);
  const analysisRunTokenRef = useRef(0);
  const selectedAnalysisPidRef = useRef(null);
  useEffect(() => {
    selectedAnalysisPidRef.current = selectedAnalysisPid;
  }, [selectedAnalysisPid]);
  const remoteSelectedCandidateRef = useRef(null);
  useEffect(() => {
    remoteSelectedCandidateRef.current = remoteSelectedCandidate;
  }, [remoteSelectedCandidate]);
  const lastRppgRunRef = useRef(0);
  const prevEligibleIdsRef = useRef('');

  const hiddenVideoRef = useRef(null);
  const remoteTargetVideoRef = useRef(null);
  const hiddenCanvasRef = useRef(null);
  const rppgCanvasRef = useRef(null);
  const isAnalyzingRef = useRef(false);

  // Screen Analysis Selector & Multi-Source Analyzer state
  const [selectedScreenSourceId, setSelectedScreenSourceId] = useState(null);
  const [selectedScreenMeta, setSelectedScreenMeta] = useState(null);
  const [screenSelectionStatus, setScreenSelectionStatus] = useState(null);
  const [screenAnalysisPhase, setScreenAnalysisPhase] = useState('idle');
  const [screenAnalysisResult, setScreenAnalysisResult] = useState(null);
  const [screenAnalysesBySource, setScreenAnalysesBySource] = useState({});
  const [screenPhasesBySource, setScreenPhasesBySource] = useState({});
  const screenVideoRef = useRef(null);
  const screenCanvasRef = useRef(null);
  const screenVideoElsRef = useRef({});
  const screenRrIndexRef = useRef(0);
  const availableScreenSourcesRef = useRef([]);
  const isScreenAnalyzingRef = useRef(false);
  const screenLoopTokenRef = useRef(0);
  const lastScreenNoticeSigRef = useRef('');
  
  // Choose which screen will be full screen: null (default grid) | 'local' | peerId
  const [focusedPeerId, setFocusedPeerId] = useState(null);

  // Independent Pre-Interview & Continuous Voice Verification Bottom Popup Alerts & Live Match State
  // Visible across BOTH Host and Candidate screens whenever Voice Analysis is enabled.
  const [bottomVerificationAlerts, setBottomVerificationAlerts] = useState([]);
  const [voiceStatusByPid, setVoiceStatusByPid] = useState({});
  const isVoiceVerifyingRef = useRef(false);
  const faceAlertStateRef = useRef({
    pid: null,
    lastState: 'ok',
    lastEmitMs: 0,
    noFaceStreak: 0,
    multiFaceStreak: 0,
    normalStreak: 0
  });
  
  const stageContainerRef = useRef(null);

  // Phase 2: Live face detection data passed into security indicators
  const analysisResult = null;

  const {
    localStream,
    localParticipantId,
    remotePeers, // Array of { peerId, peerName, participantId, userId, email, isHost, canViewSecurity, stream }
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
    clientSessionId: roomData?.clientSessionId || null,
    forceParticipant: Boolean(roomData?.forceParticipant),
    initialParticipantId: roomData?.participantId || null,
    initialStream,
    onCallEnded: onLeaveCall
  });

  const participantRosterKey = remotePeers
    .map((p) => p.participantId || p.peerId)
    .sort()
    .join(',');

  // Match a DB roomParticipant record to its live WebRTC peer without confusing same-account tabs
  const findMatchingPeer = React.useCallback(
    (participant) => {
      if (!participant) return null;
      if (participant.participant_id) {
        const byPid = remotePeers.find(
          (rp) => rp.participantId && rp.participantId === participant.participant_id
        );
        if (byPid) return byPid;
      }
      // Fallback strictly for distinct non-creator accounts when participantId hasn't arrived yet
      if (
        participant.user_id &&
        (!currentAuthUserId || Number(participant.user_id) !== Number(currentAuthUserId))
      ) {
        return remotePeers.find(
          (rp) => !rp.isHost && !rp.participantId && rp.userId && Number(rp.userId) === Number(participant.user_id)
        ) || null;
      }
      return null;
    },
    [currentAuthUserId, remotePeers]
  );

  // Keep mic mute status synced for independent Voice Baseline Verification monitor
  useEffect(() => {
    isMutedRef.current = Boolean(isMuted);
  }, [isMuted]);

  // Independent Continuous Speaker Verification Monitor (runs for Candidate when voice is enabled)
  useEffect(() => {
    if (isHost || !enableVoiceAnalysis || !localStream || !roomCode) return undefined;
    const audioTracks = localStream.getAudioTracks();
    if (!audioTracks || audioTracks.length === 0) return undefined;

    let audioCtx = null;
    let source = null;
    let processor = null;
    let zeroGain = null;
    let speechChunks = [];
    let collectedSpeechSamples = 0;
    let silenceChunkCount = 0;
    let preRollChunk = null;
    let isCancelled = false;

    const unlockAudioContext = () => {
      if (audioCtx && audioCtx.state === 'suspended') {
        audioCtx.resume().catch(() => {});
      }
    };

    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return undefined;

      audioCtx = new AudioCtx();
      unlockAudioContext();
      window.addEventListener('pointerdown', unlockAudioContext, { passive: true });
      window.addEventListener('keydown', unlockAudioContext, { passive: true });

      source = audioCtx.createMediaStreamSource(localStream);
      processor = audioCtx.createScriptProcessor(4096, 1, 1);
      zeroGain = audioCtx.createGain();
      zeroGain.gain.value = 0;

      const sampleRateHz = audioCtx.sampleRate || 16000;
      const targetActiveSamples = Math.round(sampleRateHz * 1.5);
      const overlapSamples = Math.round(sampleRateHz * 0.7);
      const minPauseFlushSamples = Math.round(sampleRateHz * 0.85);
      const speechRmsThreshold = 0.008;

      const submitVoiceChunks = (snapshotChunks) => {
        if (!snapshotChunks || snapshotChunks.length === 0) return;
        isVoiceVerifyingRef.current = true;
        const merged = mergeFloat32Chunks(snapshotChunks);
        const b64 = encodeFloat32PcmToBase64(merged);

        verifyVoiceSegment({
          session_id: roomCode,
          participant_id: participantVerificationId,
          sample_rate: sampleRateHz,
          pcm_f32_base64: b64,
          alert_cooldown_ms: 15000
        })
          .then((res) => {
            if (isCancelled || !res.success || !res.data) return;
            const d = res.data;
            const sock = getSocket();

            if (d.status === 'no_baseline') {
              console.warn('[VoiceVerification] No baseline found on backend for', roomCode, participantVerificationId);
              return;
            }

            if (!sock) return;
            // Strictly alert ONLY when another/different voice is detected (no positive verify popups)
            if (d.should_alert && d.alert_type === 'speaker_mismatch') {
              sock.emit('verification-alert', {
                roomCode,
                participantId: participantVerificationId,
                alertType: 'speaker_mismatch',
                matchLabel: 'Other Voice Detected',
                similarityPct: d.similarity_pct,
                severity: 'warning',
                message: `Other Voice Detected (${userName}) — voice does not match baseline.`,
                participantName: userName,
                timestampMs: Date.now()
              });
            } else if (d.alert_cleared) {
              sock.emit('verification-alert', {
                roomCode,
                participantId: participantVerificationId,
                alertType: 'speaker_mismatch',
                clear: true,
                participantName: userName,
                timestampMs: Date.now()
              });
            }
          })
          .catch(() => {})
          .finally(() => {
            isVoiceVerifyingRef.current = false;
          });
      };

      processor.onaudioprocess = (ev) => {
        if (isCancelled) return;
        const trackLive = audioTracks[0] && audioTracks[0].readyState === 'live' && audioTracks[0].enabled;
        if (!trackLive || isMutedRef.current) {
          speechChunks = [];
          collectedSpeechSamples = 0;
          silenceChunkCount = 0;
          preRollChunk = null;
          return;
        }

        const input = ev.inputBuffer.getChannelData(0);
        const copy = new Float32Array(input.length);
        copy.set(input);
        const rms = computeAudioRms(copy);

        if (rms >= speechRmsThreshold) {
          if (speechChunks.length === 0 && preRollChunk) {
            speechChunks.push(preRollChunk);
            collectedSpeechSamples += preRollChunk.length;
          }
          speechChunks.push(copy);
          collectedSpeechSamples += copy.length;
          silenceChunkCount = 0;
          preRollChunk = null;

          if (collectedSpeechSamples >= targetActiveSamples && !isVoiceVerifyingRef.current) {
            const snapshot = speechChunks;
            // Retain trailing ~0.8s overlap so rapid speech transitions detect within ~1s
            const mergedAll = mergeFloat32Chunks(snapshot);
            if (mergedAll.length > overlapSamples) {
              const tail = mergedAll.slice(mergedAll.length - overlapSamples);
              speechChunks = [tail];
              collectedSpeechSamples = tail.length;
            } else {
              speechChunks = [];
              collectedSpeechSamples = 0;
            }
            submitVoiceChunks(snapshot);
          }
        } else {
          preRollChunk = copy;
          silenceChunkCount += 1;
          if (
            silenceChunkCount >= 3 &&
            collectedSpeechSamples >= minPauseFlushSamples &&
            !isVoiceVerifyingRef.current
          ) {
            const snapshot = speechChunks;
            speechChunks = [];
            collectedSpeechSamples = 0;
            silenceChunkCount = 0;
            submitVoiceChunks(snapshot);
          } else if (silenceChunkCount >= 12) {
            speechChunks = [];
            collectedSpeechSamples = 0;
          }
        }
      };

      source.connect(processor);
      processor.connect(zeroGain);
      zeroGain.connect(audioCtx.destination);

      return () => {
        isCancelled = true;
        isVoiceVerifyingRef.current = false;
        window.removeEventListener('pointerdown', unlockAudioContext);
        window.removeEventListener('keydown', unlockAudioContext);
        try { if (processor) processor.disconnect(); } catch {}
        try { if (source) source.disconnect(); } catch {}
        try { if (zeroGain) zeroGain.disconnect(); } catch {}
        try { if (audioCtx && audioCtx.state !== 'closed') audioCtx.close(); } catch {}
      };
    } catch {
      return undefined;
    }
  }, [enableVoiceAnalysis, isHost, localStream, participantVerificationId, roomCode, userName]);

  // Load room participants & permissions (Host ONLY)
  const loadRoomParticipantPermissions = React.useCallback(async () => {
    if (!canManageParticipants || !roomCode) return;
    setLoadingParticipants(true);
    const res = await fetchRoomParticipants(roomCode);
    setLoadingParticipants(false);
    if (res?.success && res.data?.participants) {
      hasLoadedParticipantsRef.current = true;
      setRoomParticipants(res.data.participants);
    }
  }, [canManageParticipants, roomCode]);

  useEffect(() => {
    if (!canManageParticipants || !roomCode) return;
    loadRoomParticipantPermissions();
  }, [canManageParticipants, participantRosterKey, roomCode, loadRoomParticipantPermissions]);

  // Sync Candidate permission state directly with MySQL /my-permissions endpoint using exact participantId / clientSessionId
  useEffect(() => {
    if (isHost || isNormalMode || !roomCode) return;
    let active = true;
    const syncMyPerms = async () => {
      const res = await fetchMyRoomPermissions(
        roomCode,
        localParticipantId || roomData?.participantId || null,
        roomData?.clientSessionId || null
      );
      if (!active || !res?.success || !res.data) return;
      // Never auto-grant creator privileges when explicitly joined via Candidate "Join Room"
      const allowed = !res.data.is_host && !res.data.is_blocked && Boolean(res.data.can_view_security);
      setCanViewSecurity(allowed);
      if (allowed) {
        const sock = getSocket();
        if (sock) {
          sock.emit('request-risk-state', { roomCode });
          sock.emit('request-screen-state', { roomCode });
        }
      }
    };
    const t = setTimeout(syncMyPerms, 700);
    return () => {
      active = false;
      clearTimeout(t);
    };
  }, [isHost, isNormalMode, callStatus, roomCode, localParticipantId, roomData?.clientSessionId, roomData?.participantId]);

  const handleToggleParticipantPermission = async (participant) => {
    if (!canManageParticipants || !participant || participant.is_host || participant.is_blocked) return;
    const pid = participant.participant_id;
    const nextGranted = !Boolean(participant.can_view_security);
    setUpdatingPermKey(pid);
    setPermFeedback(null);

    const res = await updateRoomSecurityPermission(
      roomCode,
      {
        participant_id: pid,
        participant_record_id: participant.participant_record_id,
        user_id: participant.user_id
      },
      nextGranted
    );
    setUpdatingPermKey(null);

    if (res?.success) {
      setRoomParticipants((prev) =>
        prev.map((p) => (p.participant_id === pid ? { ...p, can_view_security: nextGranted } : p))
      );
      const matchedPeer = findMatchingPeer(participant);
      const sock = getSocket();
      if (sock) {
        sock.emit('security-permission-sync', {
          roomCode,
          targetParticipantId: pid,
          targetUserId: participant.user_id,
          targetPeerId: matchedPeer?.peerId || null,
          canViewSecurity: nextGranted
        });
      }
      setPermFeedback({
        type: 'success',
        text: `AI Security privilege ${nextGranted ? 'enabled for' : 'revoked for'} ${participant.display_name} (${pid}).`
      });
    } else {
      setPermFeedback({
        type: 'error',
        text: res?.error || 'Unable to update participant privilege.'
      });
    }
  };

  const runModerationAction = async (participant, action) => {
    if (!canManageParticipants || !participant || participant.is_host) return;
    const pid = participant.participant_id;

    setModeratingKey(pid);
    setPermFeedback(null);

    const apiFn =
      action === 'block'
        ? blockRoomParticipant
        : action === 'unblock'
        ? unblockRoomParticipant
        : kickRoomParticipant;

    const res = await apiFn(roomCode, {
      participant_id: pid,
      participant_record_id: participant.participant_record_id,
      user_id: participant.user_id
    });
    setModeratingKey(null);

    if (res?.success) {
      setRoomParticipants((prev) =>
        prev.map((p) => {
          if (p.participant_id !== pid) return p;
          if (action === 'block') {
            return { ...p, is_active: false, is_blocked: true, can_view_security: false };
          }
          if (action === 'unblock') {
            return { ...p, is_blocked: false };
          }
          return { ...p, is_active: false, can_view_security: false };
        })
      );

      const matchedPeer = findMatchingPeer(participant);
      const sock = getSocket();
      if (sock) {
        sock.emit('moderate-participant', {
          roomCode,
          targetParticipantId: pid,
          targetUserId: participant.user_id,
          targetPeerId: matchedPeer?.peerId || null,
          action
        });
      }

      const verb =
        action === 'block'
          ? `removed from call and blocked from room ${roomCode}`
          : action === 'unblock'
          ? `unblocked for room ${roomCode}`
          : `cut from the active call`;
      setPermFeedback({
        type: 'success',
        text: `${participant.display_name} (${pid}) ${verb}.`
      });
    } else {
      setPermFeedback({
        type: 'error',
        text: res?.error || `Unable to ${action} participant.`
      });
    }
  };

  const handleKickParticipant = (participant) => runModerationAction(participant, 'kick');
  const handleBlockParticipant = (participant) => runModerationAction(participant, 'block');
  const handleUnblockParticipant = (participant) => runModerationAction(participant, 'unblock');

  // Push a non-disruptive risk change toast notification (deduplicated per participant & transition, ONLY when permitted)
  const pushRiskNotification = (assessment, sourceLabel = null) => {
    if (!hasSecurityAccess || !assessment || !assessment.risk_changed) return;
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
      if (!hasSecurityAccessRef.current || !entry || !entry.peerId || !entry.assessment) return;
      setPeerRiskMap((prev) => ({
        ...prev,
        [entry.peerId]: entry
      }));
      if (!isHost) {
        setRiskAssessment(entry.assessment);
      }
      if (entry.assessment.risk_changed) {
        pushRiskNotification(entry.assessment, entry.participantName);
      }
    };

    const handleRoomSnapshot = (entries) => {
      if (!hasSecurityAccessRef.current || !Array.isArray(entries)) {
        setPeerRiskMap({});
        return;
      }
      const next = {};
      let latestSnapshotAssessment = null;
      entries.forEach((e) => {
        if (e && e.assessment) {
          latestSnapshotAssessment = e.assessment;
        }
        if (e && e.peerId && e.peerId !== socket.id && e.assessment) {
          next[e.peerId] = e;
        }
      });
      setPeerRiskMap(next);
      if (!isHost && latestSnapshotAssessment) {
        setRiskAssessment(latestSnapshotAssessment);
      }
    };

    const handleSecurityPermissionUpdated = (payload) => {
      if (!payload || isHost) return;
      const granted = Boolean(payload.canViewSecurity);
      if (granted) {
        hasSecurityAccessRef.current = Boolean(hasAnyDashboardAI);
        setCanViewSecurity(true);
        socket.emit('request-risk-state', { roomCode });
        socket.emit('request-screen-state', { roomCode });
      } else {
        hasSecurityAccessRef.current = false;
        // Immediate lockdown: close dashboard, modals & clear all cached security data from memory
        setCanViewSecurity(false);
        setSecurityPanelOpen(false);
        setPermissionsModalOpen(false);
        setRoomParticipants([]);
        setRemoteSelectedCandidate(null);
        setRemoteEligibleCandidates([]);
        setRiskAssessment(null);
        setPeerRiskMap({});
        setRiskNotifications([]);
        setFaceData(null);
        setRppgData(null);
        setRppgStatus('idle');
        setDeepfakeData(null);
        setDeepfakeStatus('idle');
        setTemporalData(null);
        setTemporalStatus('idle');
        setLipData(null);
        setLipStatus('idle');
        setScreenAnalysisResult(null);
        setScreenAnalysesBySource({});
        setScreenPhasesBySource({});
        latestRppgRef.current = null;
        latestDeepfakeRef.current = null;
        latestTemporalRef.current = null;
        latestLipRef.current = null;
        latestFaceDataRef.current = null;
      }
    };

    const handleActiveTargetUpdated = (payload) => {
      if (isHost || !hasSecurityAccessRef.current || !payload) return;
      if (!payload.activeParticipantId) {
        setRemoteSelectedCandidate(null);
        setFaceData(null);
        setRppgData(null);
        setRppgStatus('idle');
        setDeepfakeData(null);
        setDeepfakeStatus('idle');
        setTemporalData(null);
        setTemporalStatus('idle');
        setLipData(null);
        setLipStatus('idle');
        setRiskAssessment(null);
        setAnalysisState('inconclusive');
        setLastAnalyzedAt(null);
      }
    };

    const applyTelemetrySnapshot = (telemetry) => {
      if (isHost || !hasSecurityAccessRef.current || !telemetry) return;
      if (telemetry.selectedAnalysisCandidate !== undefined) {
        setRemoteSelectedCandidate(telemetry.selectedAnalysisCandidate || null);
      }
      if (Array.isArray(telemetry.eligibleCandidates)) {
        setRemoteEligibleCandidates(telemetry.eligibleCandidates);
      }
      if (telemetry.faceData !== undefined) setFaceData(telemetry.faceData);
      if (telemetry.analysisState) setAnalysisState(telemetry.analysisState);
      if (telemetry.lastAnalyzedAt !== undefined) setLastAnalyzedAt(telemetry.lastAnalyzedAt);
      if (telemetry.rppgData !== undefined) setRppgData(telemetry.rppgData);
      if (telemetry.rppgStatus) setRppgStatus(telemetry.rppgStatus);
      if (telemetry.deepfakeData !== undefined) setDeepfakeData(telemetry.deepfakeData);
      if (telemetry.deepfakeStatus) setDeepfakeStatus(telemetry.deepfakeStatus);
      if (telemetry.lastDeepfakeAnalyzedAt !== undefined) {
        setLastDeepfakeAnalyzedAt(telemetry.lastDeepfakeAnalyzedAt);
      }
      if (telemetry.temporalData !== undefined) setTemporalData(telemetry.temporalData);
      if (telemetry.temporalStatus) setTemporalStatus(telemetry.temporalStatus);
      if (telemetry.lipData !== undefined) setLipData(telemetry.lipData);
      if (telemetry.lipStatus) setLipStatus(telemetry.lipStatus);
      if (telemetry.riskAssessment !== undefined) setRiskAssessment(telemetry.riskAssessment);
      if (telemetry.screenAnalysisResult !== undefined) {
        setScreenAnalysisResult(telemetry.screenAnalysisResult);
      }
      if (telemetry.screenAnalysisPhase) {
        setScreenAnalysisPhase(telemetry.screenAnalysisPhase);
      }
      if (telemetry.screenAnalysesBySource && typeof telemetry.screenAnalysesBySource === 'object') {
        setScreenAnalysesBySource(telemetry.screenAnalysesBySource);
      }
      if (telemetry.screenPhasesBySource && typeof telemetry.screenPhasesBySource === 'object') {
        setScreenPhasesBySource(telemetry.screenPhasesBySource);
      }
    };

    const handlePeerLeft = ({ disconnectedId, participantId }) => {
      if (disconnectedId) {
        setPeerRiskMap((prev) => {
          const copy = { ...prev };
          delete copy[disconnectedId];
          if (participantId) delete copy[participantId];
          return copy;
        });
      }
      if (!isHost && participantId && remoteSelectedCandidateRef.current?.participant_id === participantId) {
        setRemoteSelectedCandidate(null);
      }
    };

    socket.on('risk-assessment-updated', handlePeerRiskUpdate);
    socket.on('room-risk-snapshot', handleRoomSnapshot);
    socket.on('security-telemetry-updated', applyTelemetrySnapshot);
    socket.on('room-telemetry-snapshot', applyTelemetrySnapshot);
    socket.on('active-analysis-target-updated', handleActiveTargetUpdated);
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
        const normalized = {
          status: 'success',
          source_id: payload.sourceId,
          source_label: payload.label || payload.sourceId,
          owner_name: payload.ownerName || 'Participant',
          display_surface: payload.displaySurface || null,
          analysis_status_label: payload.statusLabel || 'ANALYSIS ACTIVE',
          activity_state: payload.activityState,
          visual_content_profile: payload.visualContentProfile,
          unexpected_change_detected: payload.unexpectedChangeDetected,
          application_switch_detected: payload.applicationSwitchDetected,
          external_overlay_or_split_detected: payload.externalOverlayDetected,
          frame_change_score: payload.frameChangeScore ?? null,
          edge_density_score: payload.edgeDensityScore ?? null,
          switch_count_in_window: payload.switchCountInWindow ?? 0,
          resolution: payload.resolution || null,
          observations: Array.isArray(payload.observations) ? payload.observations : [],
          timestamp_ms: payload.timestampMs || Date.now()
        };
        if (payload.sourceId) {
          setScreenAnalysesBySource((prev) => ({ ...prev, [payload.sourceId]: normalized }));
          setScreenPhasesBySource((prev) => ({
            ...prev,
            [payload.sourceId]:
              payload.statusLabel === 'ANALYSIS ACTIVE'
                ? 'active'
                : payload.statusLabel === 'SCREEN UNAVAILABLE'
                ? 'unavailable'
                : payload.statusLabel === 'SCREEN SHARING STOPPED'
                ? 'stopped'
                : 'analyzing'
          }));
        }
        if (!selectedScreenSourceId || selectedScreenSourceId === payload.sourceId) {
          setScreenAnalysisResult(normalized);
        }
      }
    };

    const handleScreenSnapshot = ({ selectedScreenAnalysis, screenAnalysisResults }) => {
      if (selectedScreenAnalysis) {
        applyRemoteScreenSelection(selectedScreenAnalysis, false);
        if (selectedScreenAnalysis.statusLabel === 'ANALYSIS ACTIVE') {
          setScreenAnalysisPhase('active');
        }
      }
      if (Array.isArray(screenAnalysisResults) && screenAnalysisResults.length > 0) {
        const nextResults = {};
        const nextPhases = {};
        screenAnalysisResults.forEach((rec) => {
          if (!rec?.sourceId) return;
          nextResults[rec.sourceId] = {
            status: 'success',
            source_id: rec.sourceId,
            source_label: rec.label || rec.sourceId,
            owner_name: rec.ownerName || 'Participant',
            display_surface: rec.displaySurface || null,
            analysis_status_label: rec.statusLabel || 'ANALYSIS ACTIVE',
            activity_state: rec.activityState,
            visual_content_profile: rec.visualContentProfile,
            unexpected_change_detected: rec.unexpectedChangeDetected,
            application_switch_detected: rec.applicationSwitchDetected,
            external_overlay_or_split_detected: rec.externalOverlayDetected,
            frame_change_score: rec.frameChangeScore ?? null,
            edge_density_score: rec.edgeDensityScore ?? null,
            switch_count_in_window: rec.switchCountInWindow ?? 0,
            resolution: rec.resolution || null,
            observations: Array.isArray(rec.observations) ? rec.observations : [],
            timestamp_ms: rec.timestampMs || Date.now()
          };
          nextPhases[rec.sourceId] =
            rec.statusLabel === 'ANALYSIS ACTIVE'
              ? 'active'
              : rec.statusLabel === 'SCREEN UNAVAILABLE'
              ? 'unavailable'
              : rec.statusLabel === 'SCREEN SHARING STOPPED'
              ? 'stopped'
              : 'analyzing';
        });
        setScreenAnalysesBySource(nextResults);
        setScreenPhasesBySource(nextPhases);
      }
    };

    socket.on('screen-analysis-selected', handleScreenSelected);
    socket.on('screen-analysis-status-updated', handleScreenStatusUpdated);
    socket.on('room-screen-snapshot', handleScreenSnapshot);
    socket.on('security-permission-updated', handleSecurityPermissionUpdated);
    socket.emit('request-screen-state', { roomCode });

    return () => {
      socket.off('risk-assessment-updated', handlePeerRiskUpdate);
      socket.off('room-risk-snapshot', handleRoomSnapshot);
      socket.off('security-telemetry-updated', applyTelemetrySnapshot);
      socket.off('room-telemetry-snapshot', applyTelemetrySnapshot);
      socket.off('active-analysis-target-updated', handleActiveTargetUpdated);
      socket.off('user-left', handlePeerLeft);
      socket.off('screen-analysis-selected', handleScreenSelected);
      socket.off('screen-analysis-status-updated', handleScreenStatusUpdated);
      socket.off('room-screen-snapshot', handleScreenSnapshot);
      socket.off('security-permission-updated', handleSecurityPermissionUpdated);
    };
  }, [hasAnyDashboardAI, hasSecurityAccess, isHost, roomCode]);

  // Synchronized Live Voice & Face Detection Alerts Listener (Visible to BOTH Host & Candidate)
  useEffect(() => {
    if (isNormalMode || (!enableVoiceAnalysis && !enableFaceLiveness) || !roomCode) return undefined;
    const socket = getSocket();
    if (!socket) return undefined;

    const handleVoiceStatusUpdate = (payload) => {
      if (!payload) return;
      const key = payload.participantId || payload.senderId || payload.participantName || 'candidate';
      setVoiceStatusByPid((prev) => ({
        ...prev,
        [key]: payload
      }));
    };

    const handleRoomVoiceSnapshot = ({ voiceStatuses }) => {
      if (!Array.isArray(voiceStatuses)) return;
      const next = {};
      voiceStatuses.forEach((v) => {
        if (!v) return;
        const key = v.participantId || v.senderId || v.participantName || 'candidate';
        next[key] = v;
      });
      setVoiceStatusByPid(next);
    };

    const handleVerificationAlert = (payload) => {
      if (!payload || !payload.alertType) return;
      const alertKey = `${payload.participantId || payload.senderId || 'local'}:${payload.alertType}`;
      if (payload.clear) {
        setBottomVerificationAlerts((prev) =>
          prev.filter((item) => item.alertKey !== alertKey)
        );
        return;
      }
      if (!payload.message) return;
      const alertId = `${alertKey}-${payload.timestampMs || Date.now()}`;
      setBottomVerificationAlerts((prev) => {
        const filtered = prev.filter((item) => item.alertKey !== alertKey);
        return [
          ...filtered,
          {
            id: alertId,
            alertKey,
            alertType: payload.alertType,
            matchLabel: payload.matchLabel || null,
            similarityPct: payload.similarityPct ?? null,
            participantName: payload.participantName || 'Candidate',
            severity: payload.severity || 'warning',
            message: payload.message,
            timestampMs: payload.timestampMs || Date.now()
          }
        ].slice(-3);
      });
      setTimeout(() => {
        setBottomVerificationAlerts((prev) => prev.filter((item) => item.id !== alertId));
      }, 7000);
    };

    socket.on('voice-status-update', handleVoiceStatusUpdate);
    socket.on('room-voice-snapshot', handleRoomVoiceSnapshot);
    socket.on('verification-alert', handleVerificationAlert);
    socket.emit('request-voice-state', { roomCode });

    return () => {
      socket.off('voice-status-update', handleVoiceStatusUpdate);
      socket.off('room-voice-snapshot', handleRoomVoiceSnapshot);
      socket.off('verification-alert', handleVerificationAlert);
    };
  }, [enableFaceLiveness, enableVoiceAnalysis, isNormalMode, roomCode]);

  // Keep participant access & block list synced whenever moderation/joins happen
  useEffect(() => {
    if (!canManageParticipants || !roomCode) return;
    const sock = getSocket();
    if (!sock) return;
    const handleRosterRefresh = () => {
      loadRoomParticipantPermissions();
    };
    sock.on('participants-roster-updated', handleRosterRefresh);
    sock.on('user-joined', handleRosterRefresh);
    sock.on('user-left', handleRosterRefresh);
    return () => {
      sock.off('participants-roster-updated', handleRosterRefresh);
      sock.off('user-joined', handleRosterRefresh);
      sock.off('user-left', handleRosterRefresh);
    };
  }, [canManageParticipants, loadRoomParticipantPermissions, roomCode]);

  // Build list of active, non-blocked screens available for Host screen selection (including Host Self-Analysis)
  const eligibleCandidates = React.useMemo(() => {
    if (!isHost) return remoteEligibleCandidates;
    const list = roomParticipants
      .filter((p) => p.is_active && !p.is_blocked)
      .map((p) => {
        if (p.is_host) {
          const hasLiveVideo = Boolean(
            localStream &&
              localStream.getVideoTracks().some((t) => t.readyState === 'live' && t.enabled)
          );
          return {
            ...p,
            peerId: 'local',
            isSelf: true,
            hasLiveVideo,
            stream: localStream || null
          };
        }
        const matchedPeer = findMatchingPeer(p);
        const hasLiveVideo = Boolean(
          matchedPeer?.stream &&
            matchedPeer.stream.getVideoTracks().some((t) => t.readyState === 'live')
        );
        return {
          ...p,
          peerId: matchedPeer?.peerId || null,
          isSelf: false,
          hasLiveVideo,
          stream: matchedPeer?.stream || null
        };
      });
    // Sort so Host (Self) appears first, followed by candidates
    list.sort((a, b) => (a.is_host === b.is_host ? 0 : a.is_host ? -1 : 1));
    return list;
  }, [findMatchingPeer, isCameraOff, isHost, localStream, remoteEligibleCandidates, roomParticipants]);

  const activeCandidateTarget = React.useMemo(() => {
    if (!isHost) return remoteSelectedCandidate;
    if (!selectedAnalysisPid) return null;
    return eligibleCandidates.find((c) => c.participant_id === selectedAnalysisPid) || null;
  }, [eligibleCandidates, isHost, remoteSelectedCandidate, selectedAnalysisPid]);

  const clearActiveAnalysisState = React.useCallback(() => {
    rppgBufferRef.current = [];
    lipQueueRef.current = [];
    lipAudioQueueRef.current = [];
    temporalObsQueueRef.current = [];
    latestFaceDataRef.current = null;
    latestFaceBboxRef.current = null;
    isFacePresentRef.current = false;
    noFaceMissStreakRef.current = 0;
    isCameraBlackRef.current = false;
    latestRppgRef.current = null;
    latestDeepfakeRef.current = null;
    latestLipRef.current = null;
    latestTemporalRef.current = null;
    lastUiFaceSyncRef.current = 0;
    lastDeepfakeRunRef.current = 0;
    lastLipRunRef.current = 0;
    lastTemporalRunRef.current = 0;
    lastRiskRunRef.current = 0;
    lastRppgRunRef.current = 0;
    deepfakeRetryAfterRef.current = 0;
    rppgRetryAfterRef.current = 0;
    isAnalyzingRef.current = false;
    isRppgAnalyzingRef.current = false;
    isDeepfakeAnalyzingRef.current = false;
    isLipAnalyzingRef.current = false;
    isTemporalAnalyzingRef.current = false;
    isRiskAssessingRef.current = false;

    setFaceData(null);
    setAnalysisState('inconclusive');
    setLastAnalyzedAt(null);
    setRppgData(null);
    setRppgStatus('idle');
    setDeepfakeData(null);
    setDeepfakeStatus('idle');
    setLastDeepfakeAnalyzedAt(null);
    setTemporalData(null);
    setTemporalStatus('idle');
    setLipData(null);
    setLipStatus('idle');
    setRiskAssessment(null);
    if (remoteTargetVideoRef.current) {
      try {
        remoteTargetVideoRef.current.srcObject = null;
      } catch {}
    }
  }, []);

  const handleSelectAnalysisCandidate = React.useCallback(
    async (nextPid) => {
      if (!isHost) return;
      const cleanedPid = nextPid || null;
      const prevPid = selectedAnalysisPidRef.current;
      const switchToken = ++analysisRunTokenRef.current;

      clearActiveAnalysisState();
      setSelectedAnalysisPid(cleanedPid);
      setAnalysisTargetReadyPid(null);

      if (prevPid && prevPid !== cleanedPid) {
        resetTemporalSession(roomCode, prevPid);
        resetLipSession(roomCode, prevPid);
        resetRiskSession(roomCode, prevPid);
      }

      const res = await setActiveAnalysisTarget(roomCode, cleanedPid);
      if (switchToken !== analysisRunTokenRef.current) return;

      const sock = getSocket();
      if (res?.success) {
        setAnalysisTargetReadyPid(cleanedPid);
        if (sock) {
          sock.emit('active-analysis-target-select', {
            roomCode,
            targetParticipantId: cleanedPid
          });
        }
      } else {
        setSelectedAnalysisPid(null);
        setAnalysisTargetReadyPid(null);
        if (res?.error) {
          setPermFeedback({ type: 'error', text: res.error });
        }
        if (sock) {
          sock.emit('active-analysis-target-select', {
            roomCode,
            targetParticipantId: null
          });
        }
      }
    },
    [clearActiveAnalysisState, isHost, roomCode]
  );

  // When the currently selected candidate disconnects, is cut, is blocked, or loses permission:
  // immediately stop their analysis and auto-select another eligible candidate if available.
  useEffect(() => {
    if (!isHost || !hasLoadedParticipantsRef.current) return;
    const eligibleKey = eligibleCandidates.map((c) => c.participant_id).sort().join(',');
    prevEligibleIdsRef.current = eligibleKey;

    if (!selectedAnalysisPid) return;
    const stillEligible = eligibleCandidates.some((c) => c.participant_id === selectedAnalysisPid);
    if (!stillEligible) {
      const nextCandidate = eligibleCandidates[0]?.participant_id || null;
      handleSelectAnalysisCandidate(nextCandidate);
    }
  }, [eligibleCandidates, handleSelectAnalysisCandidate, isHost, selectedAnalysisPid]);

  // Host streams compact live AI telemetry for the SINGLE active selected candidate to permitted viewers
  useEffect(() => {
    if (!isHost || !hasAnyDashboardAI || !roomCode) return;
    const timerId = setTimeout(() => {
      const sock = getSocket();
      if (!sock) return;
      const firstFace = faceData?.faces?.[0];
      const compactFaceData = faceData
        ? {
            status: faceData.status,
            face_detected: faceData.face_detected,
            face_count: faceData.face_count,
            faces: firstFace
              ? [
                  {
                    bounding_box: firstFace.bounding_box || null,
                    landmark_count: firstFace.landmark_count || 0,
                    key_regions: firstFace.key_regions || null
                  }
                ]
              : []
          }
        : null;
      const sanitizedSelected = activeCandidateTarget
        ? {
            participant_id: activeCandidateTarget.participant_id,
            display_name: activeCandidateTarget.display_name,
            email: activeCandidateTarget.email || null,
            user_id: activeCandidateTarget.user_id,
            is_host: Boolean(activeCandidateTarget.is_host),
            isSelf: Boolean(activeCandidateTarget.isSelf),
            hasLiveVideo: Boolean(activeCandidateTarget.hasLiveVideo)
          }
        : null;
      const sanitizedEligible = eligibleCandidates.map((c) => ({
        participant_id: c.participant_id,
        display_name: c.display_name,
        email: c.email || null,
        user_id: c.user_id,
        is_host: Boolean(c.is_host),
        isSelf: Boolean(c.isSelf),
        hasLiveVideo: Boolean(c.hasLiveVideo)
      }));
      sock.emit('security-telemetry-update', {
        roomCode,
        telemetry: {
          selectedAnalysisCandidate: sanitizedSelected,
          eligibleCandidates: sanitizedEligible,
          faceData: compactFaceData,
          analysisState,
          lastAnalyzedAt,
          rppgData,
          rppgStatus,
          deepfakeData,
          deepfakeStatus,
          lastDeepfakeAnalyzedAt,
          temporalData,
          temporalStatus,
          lipData,
          lipStatus,
          riskAssessment,
          screenAnalysisResult,
          screenAnalysisPhase,
          screenAnalysesBySource,
          screenPhasesBySource
        }
      });
    }, 350);
    return () => clearTimeout(timerId);
  }, [
    activeCandidateTarget,
    analysisState,
    deepfakeData,
    deepfakeStatus,
    eligibleCandidates,
    faceData,
    hasAnyDashboardAI,
    isHost,
    lastAnalyzedAt,
    lastDeepfakeAnalyzedAt,
    lipData,
    lipStatus,
    riskAssessment,
    roomCode,
    rppgData,
    rppgStatus,
    screenAnalysesBySource,
    screenAnalysisPhase,
    screenAnalysisResult,
    screenPhasesBySource,
    temporalData,
    temporalStatus
  ]);

  // Host (or Privileged Candidate) selection of shared screen source to analyze
  const handleSelectScreenSource = (sourceId) => {
    if (!hasHostPrivilege) return;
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

  // Keep latest shared-screen list synced for round-robin multi-screen analysis
  useEffect(() => {
    availableScreenSourcesRef.current = availableScreenSources;
    const liveIds = new Set(availableScreenSources.map((s) => s.sourceId));

    // Attach hidden <video> elements for every live shared screen
    availableScreenSources.forEach((src) => {
      const track = src.stream?.getVideoTracks?.()?.[0];
      if (!track || track.readyState !== 'live') return;
      let vid = screenVideoElsRef.current[src.sourceId];
      if (!vid) {
        vid = document.createElement('video');
        vid.autoplay = true;
        vid.playsInline = true;
        vid.muted = true;
        screenVideoElsRef.current[src.sourceId] = vid;
      }
      if (vid.srcObject !== src.stream) {
        vid.srcObject = src.stream;
        vid.play().catch(() => {});
      }
    });

    // Clean up stopped shared screens
    Object.keys(screenVideoElsRef.current).forEach((sid) => {
      if (!liveIds.has(sid)) {
        try {
          screenVideoElsRef.current[sid].srcObject = null;
        } catch {}
        delete screenVideoElsRef.current[sid];
      }
    });
    if (availableScreenSources.length > 0 && !selectedScreenSourceId) {
      setSelectedScreenSourceId(availableScreenSources[0].sourceId);
      setSelectedScreenMeta({ ...availableScreenSources[0], statusLabel: 'SCREEN SELECTED', active: true });
      setScreenSelectionStatus('SCREEN SELECTED');
    }
  }, [availableScreenSources, selectedScreenSourceId]);

  // Multi-Source AI Screen Analysis Loop (analyzes ALL active shared screens round-robin)
  useEffect(() => {
    const shouldRunAllScreens =
      enableScreenAnalysis &&
      (isHost || (canViewSecurity && !remotePeers.some((p) => p.isHost)));
    if (!shouldRunAllScreens) {
      screenLoopTokenRef.current += 1;
      isScreenAnalyzingRef.current = false;
      return;
    }

    const loopToken = ++screenLoopTokenRef.current;

    const runMultiScreenCycle = async () => {
      if (loopToken !== screenLoopTokenRef.current || isScreenAnalyzingRef.current) return;
      const liveSources = (availableScreenSourcesRef.current || []).filter((s) => {
        const track = s.stream?.getVideoTracks?.()?.[0];
        return Boolean(track && track.readyState === 'live');
      });
      if (liveSources.length === 0) return;

      const idx = screenRrIndexRef.current % liveSources.length;
      screenRrIndexRef.current += 1;
      const src = liveSources[idx];
      const vid = screenVideoElsRef.current[src.sourceId];
      const cvs = screenCanvasRef.current;
      if (!vid || !cvs || vid.readyState < 2 || vid.videoWidth === 0 || vid.videoHeight === 0) return;
      const ctx = cvs.getContext('2d');
      if (!ctx) return;

      cvs.width = 480;
      cvs.height = 270;
      ctx.drawImage(vid, 0, 0, 480, 270);
      const frameBase64 = cvs.toDataURL('image/jpeg', 0.65);

      isScreenAnalyzingRef.current = true;
      setScreenPhasesBySource((prev) => ({
        ...prev,
        [src.sourceId]: prev[src.sourceId] === 'active' ? 'active' : 'analyzing'
      }));
      if (!selectedScreenSourceId || selectedScreenSourceId === src.sourceId) {
        setScreenAnalysisPhase((prev) => (prev === 'idle' ? 'analyzing' : prev));
      }

      try {
        const res = await analyzeScreenFrame({
          session_id: roomCode,
          source_id: src.sourceId,
          source_label: src.label,
          display_surface: src.displaySurface,
          frame_base64: frameBase64,
          timestamp_ms: Date.now()
        });
        if (loopToken !== screenLoopTokenRef.current) return;

        if (res.success && res.data) {
          const enriched = {
            ...res.data,
            owner_name: src.isLocal ? `${userName || 'You'} (You)` : (src.ownerName || 'Participant'),
            display_surface: src.displaySurface || null
          };
          const nextPhase =
            res.data.analysis_status_label === 'ANALYSIS ACTIVE'
              ? 'active'
              : res.data.analysis_status_label === 'SCREEN UNAVAILABLE'
              ? 'unavailable'
              : 'analyzing';

          setScreenAnalysesBySource((prev) => ({ ...prev, [src.sourceId]: enriched }));
          setScreenPhasesBySource((prev) => ({ ...prev, [src.sourceId]: nextPhase }));

          if (!selectedScreenSourceId || selectedScreenSourceId === src.sourceId) {
            setScreenAnalysisResult(enriched);
            setScreenAnalysisPhase(nextPhase);
          }

          const sock = getSocket();
          if (sock) {
            sock.emit('screen-analysis-status', {
              roomCode,
              sourceId: src.sourceId,
              sourceLabel: src.label,
              statusLabel: res.data.analysis_status_label,
              activityState: res.data.activity_state,
              visualContentProfile: res.data.visual_content_profile,
              unexpectedChangeDetected: res.data.unexpected_change_detected,
              applicationSwitchDetected: res.data.application_switch_detected,
              externalOverlayDetected: res.data.external_overlay_or_split_detected,
              frameChangeScore: res.data.frame_change_score,
              edgeDensityScore: res.data.edge_density_score,
              switchCountInWindow: res.data.switch_count_in_window,
              resolution: res.data.resolution,
              observations: res.data.observations,
              timestampMs: res.data.timestamp_ms
            });
          }
        } else {
          setScreenPhasesBySource((prev) => ({ ...prev, [src.sourceId]: 'unavailable' }));
        }
      } catch (err) {
        if (loopToken === screenLoopTokenRef.current) {
          console.warn('Multi-screen analysis cycle error:', err);
          setScreenPhasesBySource((prev) => ({ ...prev, [src.sourceId]: 'unavailable' }));
        }
      } finally {
        isScreenAnalyzingRef.current = false;
      }
    };

    const initialTimer = setTimeout(runMultiScreenCycle, 500);
    const intervalId = setInterval(runMultiScreenCycle, 1800);

    return () => {
      screenLoopTokenRef.current += 1;
      clearTimeout(initialTimer);
      clearInterval(intervalId);
      isScreenAnalyzingRef.current = false;
    };
  }, [canViewSecurity, enableScreenAnalysis, isHost, remotePeers, roomCode, selectedScreenSourceId, userName]);

  // Single-Target Candidate-Wise Active AI Analysis Loop
  // Runs ONLY for the one Host-selected permitted candidate after backend confirmation.
  // Never analyzes unselected candidates, unpermitted candidates, or the Host's own camera.
  useEffect(() => {
    if (
      !isHost ||
      !hasVisionPipeline ||
      !selectedAnalysisPid ||
      analysisTargetReadyPid !== selectedAnalysisPid ||
      !activeCandidateTarget?.stream
    ) {
      return undefined;
    }

    const activePid = selectedAnalysisPid;
    const activeName = activeCandidateTarget.display_name || 'Candidate';
    const activePeerId = activeCandidateTarget.peerId || activePid;
    const activeStream = activeCandidateTarget.stream;
    const runToken = analysisRunTokenRef.current;

    const video = remoteTargetVideoRef.current;
    if (video) {
      video.srcObject = activeStream;
      video.play().catch(() => {});
    }

    const isStale = () => runToken !== analysisRunTokenRef.current;

    // Lightweight Web Audio RMS sampler for real Audio-vs-Lip Synchronization
    let lipAudioCtx = null;
    let lipAudioSource = null;
    let lipAnalyser = null;
    let lipAudioIntervalId = null;
    const remoteAudioTracks = activeStream.getAudioTracks ? activeStream.getAudioTracks() : [];
    const hasRemoteAudioTrack = remoteAudioTracks.some((t) => t.readyState === 'live');
    if (enableLip && hasRemoteAudioTrack) {
      try {
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        if (AudioCtx) {
          lipAudioCtx = new AudioCtx();
          if (lipAudioCtx.state === 'suspended') {
            lipAudioCtx.resume().catch(() => {});
          }
          lipAudioSource = lipAudioCtx.createMediaStreamSource(activeStream);
          lipAnalyser = lipAudioCtx.createAnalyser();
          lipAnalyser.fftSize = 512;
          lipAudioSource.connect(lipAnalyser);
          const timeBuf = new Float32Array(lipAnalyser.fftSize);
          lipAudioIntervalId = setInterval(() => {
            if (isStale() || !lipAnalyser) return;
            const live = remoteAudioTracks.some((t) => t.readyState === 'live' && t.enabled);
            if (!live) return;
            lipAnalyser.getFloatTimeDomainData(timeBuf);
            let sumSq = 0;
            for (let i = 0; i < timeBuf.length; i += 1) {
              sumSq += timeBuf[i] * timeBuf[i];
            }
            const rms = Math.sqrt(sumSq / timeBuf.length);
            lipAudioQueueRef.current.push({
              timestamp_ms: Date.now(),
              rms_level: Math.min(1, rms * 2.5),
              speech_active: rms >= 0.015
            });
            if (lipAudioQueueRef.current.length > 80) {
              lipAudioQueueRef.current.splice(0, lipAudioQueueRef.current.length - 80);
            }
          }, 100);
        }
      } catch {
        // Non-fatal fallback if browser blocks Web Audio analyser
      }
    }

    const faceIntervalId = setInterval(async () => {
      if (isStale() || isAnalyzingRef.current) return;
      const canvas = hiddenCanvasRef.current;
      const vid = remoteTargetVideoRef.current;
      if (!canvas || !vid || vid.readyState < 2 || vid.videoWidth === 0 || vid.videoHeight === 0) {
        return;
      }

      try {
        const ctx = canvas.getContext('2d');
        if (!ctx) return;

        // Preserve native video aspect ratio (never squish 16:9 webcam into 4:3)
        const vw = vid.videoWidth;
        const vh = vid.videoHeight;
        const targetW = Math.min(640, vw);
        const targetH = Math.max(180, Math.round(targetW * (vh / vw)));
        canvas.width = targetW;
        canvas.height = targetH;
        ctx.drawImage(vid, 0, 0, targetW, targetH);

        // Fast pixel check for remote camera-off (solid black stream)
        const lumaStats = sampleRegionLuminance(ctx, targetW, targetH, null);
        const isBlackFrame = lumaStats.frameLuma !== null && lumaStats.frameLuma < 4;
        isCameraBlackRef.current = isBlackFrame;
        if (isBlackFrame) {
          isFacePresentRef.current = false;
          noFaceMissStreakRef.current = 3;
          latestFaceBboxRef.current = null;
          if (rppgBufferRef.current.length > 0 || latestRppgRef.current !== null) {
            rppgBufferRef.current = [];
            latestRppgRef.current = null;
            lastRppgRunRef.current = 0;
            setRppgData(null);
            setRppgStatus('idle');
          }
          setFaceData({ status: 'success', face_detected: false, face_count: 0, faces: [] });
          setLastAnalyzedAt(Date.now());
          setAnalysisState('inconclusive');
          return;
        }

        const frameBase64 = canvas.toDataURL('image/jpeg', 0.85);
        const captureTs = Date.now();

        isAnalyzingRef.current = true;
        const response = await detectFaceFromFrame(frameBase64, roomCode, activePid);
        if (isStale()) return;

        if (response.success && response.data) {
          const hasFace = Boolean(response.data.face_detected);
          latestFaceDataRef.current = response.data;
          isFacePresentRef.current = hasFace;
          const primaryFace = hasFace ? response.data.faces?.[0] : null;
          const primaryBbox = primaryFace?.bounding_box || null;
          const landmarks = primaryFace?.landmarks || null;
          const compactFace = compactFaceSnapshot(response.data);

          if (hasFace && primaryBbox) {
            noFaceMissStreakRef.current = 0;
            latestFaceBboxRef.current = primaryBbox;
          } else {
            noFaceMissStreakRef.current += 1;
            // Tolerate brief 1-2 frame blur/blink misses while face is visible; clear cleanly after 3 misses
            if (noFaceMissStreakRef.current >= 3) {
              latestFaceBboxRef.current = null;
              if (rppgBufferRef.current.length > 0 || latestRppgRef.current !== null) {
                rppgBufferRef.current = [];
                latestRppgRef.current = null;
                lastRppgRunRef.current = 0;
                setRppgData(null);
                setRppgStatus('idle');
              }
            }
          }

          setFaceData(compactFace);
          setLastAnalyzedAt(captureTs);
          setAnalysisState(hasFace ? 'available' : 'inconclusive');
          lastUiFaceSyncRef.current = captureTs;

          // Synchronized Face Detection Popups for BOTH Host & Candidate (no face / multiple faces ONLY)
          if (enableFaceLiveness) {
            const faceCount = hasFace ? Math.max(1, Number(response.data.face_count) || 0) : 0;
            const targetLabel = activeCandidateTarget?.name || 'Candidate';
            const st = faceAlertStateRef.current;
            if (st.pid !== activePid) {
              st.pid = activePid;
              st.lastState = 'ok';
              st.lastEmitMs = 0;
              st.noFaceStreak = 0;
              st.multiFaceStreak = 0;
              st.normalStreak = 0;
            }
            const sock = getSocket();
            const cooldownMs = 15000;

            if (faceCount === 0) {
              st.noFaceStreak += 1;
              st.multiFaceStreak = 0;
              st.normalStreak = 0;
              if (
                sock &&
                st.noFaceStreak >= 2 &&
                (st.lastState !== 'no_face' || captureTs - st.lastEmitMs >= cooldownMs)
              ) {
                if (st.lastState === 'multiple_faces') {
                  sock.emit('verification-alert', {
                    roomCode,
                    participantId: activePid,
                    alertType: 'multiple_faces',
                    clear: true,
                    participantName: targetLabel,
                    timestampMs: captureTs
                  });
                }
                st.lastState = 'no_face';
                st.lastEmitMs = captureTs;
                sock.emit('verification-alert', {
                  roomCode,
                  participantId: activePid,
                  alertType: 'no_face',
                  severity: 'warning',
                  message: `No Face Detected (${targetLabel}) — no human face visible in camera.`,
                  participantName: targetLabel,
                  timestampMs: captureTs
                });
              }
            } else if (faceCount > 1) {
              st.multiFaceStreak += 1;
              st.noFaceStreak = 0;
              st.normalStreak = 0;
              if (
                sock &&
                st.multiFaceStreak >= 2 &&
                (st.lastState !== 'multiple_faces' || captureTs - st.lastEmitMs >= cooldownMs)
              ) {
                if (st.lastState === 'no_face') {
                  sock.emit('verification-alert', {
                    roomCode,
                    participantId: activePid,
                    alertType: 'no_face',
                    clear: true,
                    participantName: targetLabel,
                    timestampMs: captureTs
                  });
                }
                st.lastState = 'multiple_faces';
                st.lastEmitMs = captureTs;
                sock.emit('verification-alert', {
                  roomCode,
                  participantId: activePid,
                  alertType: 'multiple_faces',
                  severity: 'warning',
                  message: `Multiple Faces Detected (${targetLabel}) — ${faceCount} faces visible in camera.`,
                  participantName: targetLabel,
                  timestampMs: captureTs
                });
              }
            } else {
              st.normalStreak += 1;
              st.noFaceStreak = 0;
              st.multiFaceStreak = 0;
              if (sock && st.normalStreak >= 2 && st.lastState !== 'ok') {
                const clearType = st.lastState;
                st.lastState = 'ok';
                sock.emit('verification-alert', {
                  roomCode,
                  participantId: activePid,
                  alertType: clearType,
                  clear: true,
                  participantName: targetLabel,
                  timestampMs: captureTs
                });
              }
            }
          }

          // Deepfake CNN (EfficientNet-B4) for ONLY this selected candidate
          if (hasFace && primaryBbox) {
            if (
              enableDeepfake &&
              !isDeepfakeAnalyzingRef.current &&
              captureTs >= deepfakeRetryAfterRef.current &&
              captureTs - lastDeepfakeRunRef.current >= 2800
            ) {
              isDeepfakeAnalyzingRef.current = true;
              lastDeepfakeRunRef.current = captureTs;
              setDeepfakeStatus('analyzing');

              analyzeDeepfakeFrame(frameBase64, primaryBbox, roomCode, activePid)
                .then((dfRes) => {
                  if (isStale()) return;
                  if (dfRes.success && dfRes.data) {
                    deepfakeRetryAfterRef.current = 0;
                    const dfStatus =
                      dfRes.data.status === 'success'
                        ? dfRes.data.prediction === 'Inconclusive'
                          ? 'inconclusive'
                          : 'available'
                        : dfRes.data.status === 'insufficient_data'
                        ? 'inconclusive'
                        : 'unavailable';
                    latestDeepfakeRef.current = dfRes.data;
                    setDeepfakeData(dfRes.data);
                    setLastDeepfakeAnalyzedAt(dfRes.data.analyzed_at_ms || Date.now());
                    setDeepfakeStatus(dfStatus);
                  } else if (dfRes.statusCode !== 409 && dfRes.statusCode !== 403) {
                    if (dfRes.unavailable || dfRes.statusCode === 503) {
                      deepfakeRetryAfterRef.current = Date.now() + 15000;
                    }
                    setDeepfakeStatus('unavailable');
                  }
                })
                .catch(() => {
                  if (!isStale()) setDeepfakeStatus('unavailable');
                })
                .finally(() => {
                  if (!isStale()) isDeepfakeAnalyzingRef.current = false;
                });
            }
          } else {
            setDeepfakeStatus('inconclusive');
          }

          // Lip Movement for ONLY this selected candidate
          if (enableLip) {
            const lipSubset = hasFace ? extractLandmarkSubset(landmarks, LIP_LANDMARK_IDS) : null;
            const q = lipQueueRef.current;
            q.push({ timestamp_ms: captureTs, face_detected: hasFace, lip_landmarks: lipSubset });
            if (q.length > 24) q.shift();

            if (!isLipAnalyzingRef.current && captureTs - lastLipRunRef.current >= 1800) {
              const lipBatch = q.splice(0, q.length);
              const aq = lipAudioQueueRef.current;
              const audioBatch = aq.splice(0, aq.length);
              if (lipBatch.length > 0) {
                isLipAnalyzingRef.current = true;
                lastLipRunRef.current = captureTs;
                analyzeLipSequence({
                  session_id: roomCode,
                  participant_id: activePid,
                  append_to_session: true,
                  frames: lipBatch,
                  audio_samples: audioBatch,
                  audio_available: hasRemoteAudioTrack && audioBatch.length > 0,
                  audio_muted: false
                })
                  .then((lipRes) => {
                    if (isStale()) return;
                    if (lipRes.success && lipRes.data) {
                      latestLipRef.current = lipRes.data;
                      setLipData(lipRes.data);
                      setLipStatus(lipRes.data.status);
                    } else if (lipRes.statusCode !== 409 && lipRes.statusCode !== 403) {
                      setLipStatus('unavailable');
                    }
                  })
                  .catch(() => {
                    if (!isStale()) setLipStatus('unavailable');
                  })
                  .finally(() => {
                    if (!isStale()) isLipAnalyzingRef.current = false;
                  });
              }
            }
          }

          // Temporal & Behavioural Analysis for ONLY this selected candidate
          if (enableTemporal) {
            const lumaStats = sampleRegionLuminance(ctx, targetW, targetH, primaryBbox);
            const tq = temporalObsQueueRef.current;
            const lastTs = tq.length ? tq[tq.length - 1].timestamp_ms : 0;
            if (captureTs - lastTs >= 600) {
              tq.push({
                timestamp_ms: captureTs,
                face_detected: hasFace,
                bounding_box: primaryBbox,
                landmarks,
                frame_luma: lumaStats.frameLuma,
                face_luma: lumaStats.faceLuma,
                rppg_result: enableFaceLiveness ? latestRppgRef.current : null,
                deepfake_result: enableDeepfake ? latestDeepfakeRef.current : null
              });
              if (tq.length > 12) tq.shift();
            }

            if (!isTemporalAnalyzingRef.current && captureTs - lastTemporalRunRef.current >= 2400) {
              const batch = tq.splice(0, tq.length);
              if (batch.length > 0) {
                isTemporalAnalyzingRef.current = true;
                lastTemporalRunRef.current = captureTs;
                analyzeTemporalSequence({
                  session_id: roomCode,
                  participant_id: activePid,
                  append_to_session: true,
                  frames: batch,
                  latest_rppg: enableFaceLiveness ? latestRppgRef.current : null,
                  latest_deepfake: enableDeepfake ? latestDeepfakeRef.current : null,
                  latest_lip: enableLip ? latestLipRef.current : null
                })
                  .then((tempRes) => {
                    if (isStale()) return;
                    if (tempRes.success && tempRes.data) {
                      const tStatus =
                        tempRes.data.status === 'insufficient_data' ? 'insufficient_data' : 'available';
                      latestTemporalRef.current = tempRes.data;
                      setTemporalData(tempRes.data);
                      setTemporalStatus(tStatus);
                    } else if (tempRes.statusCode !== 409 && tempRes.statusCode !== 403) {
                      setTemporalStatus('unavailable');
                    }
                  })
                  .catch(() => {
                    if (!isStale()) setTemporalStatus('unavailable');
                  })
                  .finally(() => {
                    if (!isStale()) isTemporalAnalyzingRef.current = false;
                  });
              }
            }
          }

          // Unified AI Risk Assessment for ONLY this selected candidate
          if (!isRiskAssessingRef.current && captureTs - lastRiskRunRef.current >= 4000) {
            isRiskAssessingRef.current = true;
            lastRiskRunRef.current = captureTs;
            const curFace = enableFaceLiveness ? latestFaceDataRef.current : null;
            const curPrimary = curFace?.faces?.[0] || null;
            const curTemp = enableTemporal ? latestTemporalRef.current : null;

            assessRiskState({
              session_id: roomCode,
              participant_id: activePid,
              participant_name: activeName,
              role: activeCandidateTarget?.is_host ? 'host' : 'candidate',
              timestamp_ms: captureTs,
              face_detection: curFace,
              facial_landmarks: curPrimary ? { landmark_count: curPrimary.landmark_count || 0 } : null,
              rppg: enableFaceLiveness ? latestRppgRef.current : null,
              deepfake_cnn: enableDeepfake ? latestDeepfakeRef.current : null,
              lip_audio_sync: enableLip ? latestLipRef.current : null,
              temporal_analysis: curTemp
            })
              .then((riskRes) => {
                if (isStale()) return;
                if (riskRes.success && riskRes.data) {
                  setRiskAssessment(riskRes.data);
                  const sock = getSocket();
                  if (sock) {
                    sock.emit('risk-assessment-update', {
                      roomCode,
                      assessment: { ...riskRes.data, peer_id: activePeerId }
                    });
                  }
                  if (riskRes.data.risk_changed) {
                    pushRiskNotification(riskRes.data, `${activeName} (${activePid})`);
                  }
                }
              })
              .catch((err) => {
                if (!isStale()) console.warn('Unified risk assessment error:', err);
              })
              .finally(() => {
                if (!isStale()) isRiskAssessingRef.current = false;
              });
          }
        } else if (response.statusCode === 403) {
          loadRoomParticipantPermissions();
        } else if (response.statusCode !== 409) {
          setAnalysisState('unavailable');
          setDeepfakeStatus('unavailable');
          setTemporalStatus('unavailable');
          setLipStatus('unavailable');
        }
      } catch (err) {
        if (!isStale()) {
          console.warn('Single-target face detection error:', err);
          setAnalysisState('unavailable');
        }
      } finally {
        if (!isStale()) isAnalyzingRef.current = false;
      }
    }, 450);

    // 2. Single-target rPPG pulse collector for ONLY this selected candidate
    const rppgIntervalId = enableFaceLiveness
      ? setInterval(() => {
          if (isStale()) return;
          const rppgCanvas = rppgCanvasRef.current;
          const bbox = latestFaceBboxRef.current;
          const vid = remoteTargetVideoRef.current;
          const videoTracks = activeStream?.getVideoTracks ? activeStream.getVideoTracks() : [];
          const hasLiveVideoTrack = videoTracks.length === 0 || videoTracks.some((t) => t.readyState === 'live' && t.enabled);
          if (isCameraBlackRef.current || !hasLiveVideoTrack || !rppgCanvas || !bbox || !vid || vid.readyState < 2 || vid.videoWidth === 0 || vid.videoHeight === 0) {
            if (isCameraBlackRef.current || !hasLiveVideoTrack || noFaceMissStreakRef.current >= 3) {
              if (rppgBufferRef.current.length > 0 || latestRppgRef.current !== null) {
                rppgBufferRef.current = [];
                latestRppgRef.current = null;
                lastRppgRunRef.current = 0;
                setRppgData(null);
                setRppgStatus('idle');
              }
            }
            return;
          }
          const rppgCtx = rppgCanvas.getContext('2d');
          if (!rppgCtx) return;

          const vw = vid.videoWidth;
          const vh = vid.videoHeight;
          rppgCanvas.width = 64;
          rppgCanvas.height = 64;

          const padW = bbox.width * 0.1;
          const padH = bbox.height * 0.1;
          const sx = Math.max(0, (bbox.x - padW) * vw);
          const sy = Math.max(0, (bbox.y - padH) * vh);
          const sw = Math.min(vw - sx, (bbox.width + padW * 2) * vw);
          const sh = Math.min(vh - sy, (bbox.height + padH * 2) * vh);
          rppgCtx.drawImage(vid, sx, sy, sw, sh, 0, 0, 64, 64);

          const buf = rppgBufferRef.current;
          buf.push({
            frame_base64: rppgCanvas.toDataURL('image/jpeg', 0.7),
            timestamp_ms: Date.now()
          });
          if (buf.length > 24) buf.shift();

          if (
            isRppgAnalyzingRef.current ||
            Date.now() < rppgRetryAfterRef.current ||
            buf.length < 16 ||
            Date.now() - lastRppgRunRef.current < 6000
          ) {
            return;
          }

          const snapshot = [...buf];
          isRppgAnalyzingRef.current = true;
          lastRppgRunRef.current = Date.now();
          setRppgStatus('analyzing');

          analyzeRPPGSequence(snapshot, 6.5, roomCode, activePid)
            .then((rppgRes) => {
              if (isStale() || isCameraBlackRef.current || noFaceMissStreakRef.current >= 3) return;
              if (rppgRes.success && rppgRes.data) {
                rppgRetryAfterRef.current = 0;
                const statusVal =
                  rppgRes.data.status === 'insufficient_data'
                    ? 'collecting'
                    : rppgRes.data.signal_available
                    ? 'available'
                    : 'unavailable';
                latestRppgRef.current = { ...rppgRes.data, analyzed_at_ms: Date.now() };
                setRppgData(rppgRes.data);
                setRppgStatus(statusVal);
              } else if (rppgRes.statusCode !== 409 && rppgRes.statusCode !== 403) {
                const errStatus = rppgRes.unavailable || rppgRes.statusCode === 503 ? 'unavailable' : 'error';
                if (errStatus === 'unavailable') rppgRetryAfterRef.current = Date.now() + 15000;
                setRppgStatus(errStatus);
              }
            })
            .catch(() => {
              if (!isStale()) setRppgStatus('error');
            })
            .finally(() => {
              if (!isStale()) {
                isRppgAnalyzingRef.current = false;
                if (rppgBufferRef.current.length > 8) {
                  rppgBufferRef.current = rppgBufferRef.current.slice(-8);
                }
              }
            });
        }, 160)
      : null;

    return () => {
      clearInterval(faceIntervalId);
      if (rppgIntervalId) clearInterval(rppgIntervalId);
      if (lipAudioIntervalId) clearInterval(lipAudioIntervalId);
      try { if (lipAudioSource) lipAudioSource.disconnect(); } catch {}
      try { if (lipAudioCtx && lipAudioCtx.state !== 'closed') lipAudioCtx.close(); } catch {}
      isAnalyzingRef.current = false;
      isRppgAnalyzingRef.current = false;
      isDeepfakeAnalyzingRef.current = false;
      isTemporalAnalyzingRef.current = false;
      isLipAnalyzingRef.current = false;
      isRiskAssessingRef.current = false;
    };
  }, [
    activeCandidateTarget,
    analysisTargetReadyPid,
    enableDeepfake,
    enableFaceLiveness,
    enableLip,
    enableTemporal,
    hasVisionPipeline,
    isHost,
    loadRoomParticipantPermissions,
    roomCode,
    selectedAnalysisPid
  ]);

  // NOTE: Do NOT call resetVoiceBaseline inside a mount/unmount useEffect cleanup.
  // React 18 StrictMode runs cleanup on initial mount in development, which wiped
  // the candidate's pre-interview voice baseline before the call even started.
  // Session voice baselines are already cleared by the signaling server on leave/disconnect.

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
          <div className="flex items-center space-x-1.5 px-2.5 py-1 rounded-full bg-emerald-950/80 border border-emerald-500/40 text-emerald-300 text-xs font-semibold">
            <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
            <Users className="w-3.5 h-3.5" />
            <span>{participantCount} / {maxCapacity} in call</span>
          </div>
        );
      case 'connecting':
        return (
          <div className="flex items-center space-x-1.5 px-2.5 py-1 rounded-full bg-amber-950/80 border border-amber-500/40 text-amber-300 text-xs font-semibold">
            <span className="w-2 h-2 rounded-full bg-amber-400 animate-ping" />
            <Wifi className="w-3.5 h-3.5" />
            <span>Connecting...</span>
          </div>
        );
      case 'waiting-peer':
        return (
          <div className="flex items-center space-x-1.5 px-2.5 py-1 rounded-full bg-zinc-900 border border-zinc-700 text-zinc-200 text-xs font-semibold">
            <span className="w-2 h-2 rounded-full bg-sky-400 animate-soft-pulse" />
            <span>{participantCount} / {maxCapacity} (Waiting for peers)</span>
          </div>
        );
      case 'peer-disconnected':
        return (
          <div className="flex items-center space-x-1.5 px-2.5 py-1 rounded-full bg-zinc-900 border border-zinc-700 text-zinc-300 text-xs font-semibold">
            <WifiOff className="w-3.5 h-3.5 text-zinc-400" />
            <span>Participant Disconnected</span>
          </div>
        );
      case 'failed':
        return (
          <div className="flex items-center space-x-1.5 px-2.5 py-1 rounded-full bg-rose-950/80 border border-rose-500/40 text-rose-300 text-xs font-semibold">
            <WifiOff className="w-3.5 h-3.5 text-rose-400" />
            <span>Connection Failed – Please try again</span>
          </div>
        );
      default:
        return (
          <div className="flex items-center space-x-1.5 px-2.5 py-1 rounded-full bg-zinc-900 border border-zinc-800 text-zinc-300 text-xs font-semibold">
            <span>{statusMessage}</span>
          </div>
        );
    }
  };

  // Own screen stays in a tiny top movable PiP; incoming remote users fill the equal sample grid
  const localScreen = React.useMemo(
    () => ({
      id: 'local',
      stream: localStream,
      name: userName || (isHost ? 'Host' : 'Candidate'),
      isLocal: true,
      isHost: Boolean(isHost),
      isMuted,
      isCameraOff,
      statusLabel: isHost ? 'Host' : 'Candidate'
    }),
    [isCameraOff, isHost, isMuted, localStream, userName]
  );

  const sharedScreenTiles = React.useMemo(() => {
    return availableScreenSources.map((src) => ({
      id: `share:${src.sourceId}`,
      sourceId: src.sourceId,
      stream: src.stream,
      name: `${src.label} · ${src.isLocal ? 'You' : (src.ownerName || 'Participant')}`,
      isLocal: false, // Never mirror shared screen text
      isHost: false,
      isMuted: false,
      isCameraOff: false,
      isScreenShare: true,
      statusLabel: 'Shared Screen'
    }));
  }, [availableScreenSources]);

  const remoteScreens = React.useMemo(() => {
    const entries = remotePeers.map((peer) => ({
      id: peer.peerId,
      stream: peer.stream,
      name: peer.peerName || (peer.isHost ? 'Host' : 'Candidate'),
      isLocal: false,
      isHost: Boolean(peer.isHost),
      isMuted: false,
      isCameraOff: false,
      statusLabel: peer.isHost ? 'Host' : 'Candidate'
    }));
    entries.sort((a, b) => (a.isHost === b.isHost ? 0 : a.isHost ? -1 : 1));
    return [...sharedScreenTiles, ...entries];
  }, [remotePeers, sharedScreenTiles]);

  const galleryScreens = React.useMemo(
    () => [...remoteScreens, localScreen],
    [localScreen, remoteScreens]
  );

  const getEqualGridClasses = (count) => {
    if (count <= 1) return 'grid-cols-1 grid-rows-1';
    if (count === 2) return 'grid-cols-1 grid-rows-2 sm:grid-cols-2 sm:grid-rows-1';
    if (count === 3) return 'grid-cols-1 grid-rows-3 sm:grid-cols-2 sm:grid-rows-2 lg:grid-cols-3 lg:grid-rows-1';
    if (count === 4) return 'grid-cols-2 grid-rows-2';
    return 'grid-cols-2 grid-rows-3 sm:grid-cols-3 sm:grid-rows-2';
  };

  // Clear full screen selection cleanly if focused remote participant or shared screen disconnects
  useEffect(() => {
    if (!focusedPeerId || focusedPeerId === 'local') return;
    if (focusedPeerId.startsWith('share:')) {
      const sid = focusedPeerId.slice('share:'.length);
      if (!availableScreenSources.some((s) => s.sourceId === sid)) {
        setFocusedPeerId(null);
      }
      return;
    }
    if (!remotePeers.some((p) => p.peerId === focusedPeerId)) {
      setFocusedPeerId(null);
    }
  }, [availableScreenSources, focusedPeerId, remotePeers]);

  // Resolve active full-screen tile (either local user or selected remote participant)
  const focusedScreen = focusedPeerId
    ? galleryScreens.find((s) => s.id === focusedPeerId) || null
    : null;

  return (
    <div className="flex-1 flex flex-col h-full overflow-hidden bg-black">
      {/* Compact Dark Call Header Bar matching Meet/Zoom black call surface */}
      <div className="bg-black border-b border-zinc-900 px-3 sm:px-5 py-2 flex flex-wrap items-center justify-between gap-2 z-20 shrink-0">
        {/* Room info & Status */}
        <div className="flex items-center space-x-2 flex-wrap gap-2">
          <div className="flex items-center space-x-2 bg-zinc-900/90 px-2.5 py-1 rounded-lg border border-zinc-800">
            <Shield className="w-3.5 h-3.5 text-sky-400" />
            <span className="text-[11px] font-medium text-zinc-400">Room:</span>
            <span className="text-xs font-mono font-bold text-white tracking-wider">{roomCode}</span>
          </div>
          <button
            onClick={handleCopyCode}
            className={`inline-flex items-center space-x-1 px-2.5 py-1 rounded-lg text-xs font-semibold transition-all cursor-pointer ${
              isCopied ? 'bg-emerald-600 text-white' : 'bg-zinc-900 border border-zinc-800 text-zinc-200 hover:bg-zinc-800'
            }`}
          >
            {isCopied ? <><Check className="w-3.5 h-3.5" /><span>Copied!</span></> : <><Copy className="w-3.5 h-3.5" /><span>Copy</span></>}
          </button>
          {getStatusBadge()}

          {/* Reset to Equal Grid button when a screen is currently Full Size */}
          {focusedScreen && (
            <button
              onClick={() => setFocusedPeerId(null)}
              className="inline-flex items-center space-x-1 px-2.5 py-1 rounded-lg text-xs font-semibold bg-sky-500/20 text-sky-200 border border-sky-500/40 hover:bg-sky-500/30 transition-colors cursor-pointer"
              title="Return to Equal Screen Grid"
              data-testid="reset-equal-grid-btn"
            >
              <Grid className="w-3.5 h-3.5" />
              <span>Equal Grid</span>
            </button>
          )}
        </div>

        {/* Right: Mode Indicator OR Host Permission Management + Role-Gated AI Security Controls */}
        <div className="flex items-center space-x-2">
          {isNormalMode ? (
            <div
              className="inline-flex items-center space-x-1.5 px-2.5 py-1 rounded-full border border-zinc-800 bg-zinc-900 text-zinc-200 text-xs font-semibold"
              data-testid="normal-mode-badge"
            >
              <Video className="w-3.5 h-3.5 text-sky-400" />
              <span>Normal Video Call</span>
            </div>
          ) : (
            <>
              {canManageParticipants && (
                <button
                  type="button"
                  onClick={() => {
                    setPermFeedback(null);
                    setPermissionsModalOpen(true);
                    loadRoomParticipantPermissions();
                  }}
                  className="flex items-center space-x-1.5 px-2.5 py-1 rounded-lg border border-zinc-800 bg-zinc-900 text-zinc-200 hover:bg-zinc-800 hover:text-white text-xs font-semibold transition-all cursor-pointer"
                  title="Manage Access Privilege, Cut & Block"
                  aria-label="Manage Participant Permissions"
                >
                  <Lock className="w-3.5 h-3.5 text-sky-400" />
                  <span className="hidden sm:inline">Manage All</span>
                  {roomParticipants.some((p) => !p.is_host && p.is_active && p.can_view_security) && (
                    <span className="px-1.5 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 text-[10px] font-bold">
                      {roomParticipants.filter((p) => !p.is_host && p.is_active && p.can_view_security).length}
                    </span>
                  )}
                </button>
              )}

              {hasSecurityAccess ? (
                <>
                  <SecurityIndicator
                    analysisResult={riskAssessment}
                    faceData={faceData}
                    analysisState={analysisState}
                  />
                  <button
                    onClick={() => setSecurityPanelOpen(!securityPanelOpen)}
                    className={`flex items-center space-x-1.5 px-2.5 py-1 rounded-lg border text-xs font-semibold transition-all cursor-pointer ${
                      securityPanelOpen
                        ? 'bg-sky-600 text-white border-sky-500 shadow-xs'
                        : 'bg-zinc-900 border-zinc-800 text-zinc-200 hover:bg-zinc-800 hover:text-white'
                    }`}
                    title={securityPanelOpen ? 'Hide AI Security Panel' : 'Show AI Security Panel'}
                    aria-label="Toggle AI Security Panel"
                  >
                    <Shield className="w-3.5 h-3.5 text-sky-400" />
                    <span className="hidden sm:inline">AI Security</span>
                    {securityPanelOpen ? <PanelRightClose className="w-3.5 h-3.5" /> : <PanelRight className="w-3.5 h-3.5" />}
                  </button>
                </>
              ) : (
                <div
                  className="inline-flex items-center space-x-1.5 px-2.5 py-1 rounded-full border border-emerald-500/30 bg-emerald-950/70 text-emerald-300 text-xs font-semibold"
                  data-testid="participant-verified-badge"
                >
                  <Shield className="w-3.5 h-3.5 text-emerald-400" />
                  <span>{isHost ? 'Verification Active' : 'Verified Participant'}</span>
                </div>
              )}
            </>
          )}
        </div>
      </div>

      {/* Separate Top-Left ACCESS PRIVILEGE Dropdown Bar (Strictly User Names + Unique IDs + ON/OFF Toggles) */}
      {canManageParticipants && (
        <AccessControlBar
          roomParticipants={roomParticipants}
          updatingPermKey={updatingPermKey}
          onToggleSecurityPermission={handleToggleParticipantPermission}
        />
      )}

      {/* Main Call Viewport (Auto-Adjusting Side-by-Side Layout) */}
      <div className="flex-1 flex flex-row overflow-hidden relative w-full h-full">
        {/* Non-disruptive Live Risk Change Notifications (Authorized Host & Permitted Participants ONLY) */}
        {hasSecurityAccess && riskNotifications.length > 0 && (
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
        {/* Primary Video Stage — Incoming participants divide cleanly in sample Meet layout; own screen floats tiny & moveable at top */}
        <div
          ref={stageContainerRef}
          className="flex-1 min-w-0 h-full relative flex flex-col p-2 sm:p-2.5 overflow-hidden bg-black transition-all duration-150 ease-out"
        >
          {/* STAGE CONTAINER */}
          <div className="flex-1 w-full h-full min-h-0 relative overflow-hidden rounded-xl flex items-center justify-center">

            {/* ── MODE 1: ANY PARTICULAR SCREEN IS FULL SIZE ── */}
            {focusedScreen ? (
              <div className="w-full h-full relative" data-testid="fullscreen-video-stage">
                <VideoPanel
                  stream={focusedScreen.stream}
                  name={focusedScreen.name}
                  isLocal={focusedScreen.isLocal}
                  isHost={focusedScreen.isHost}
                  isMuted={focusedScreen.isMuted}
                  isCameraOff={focusedScreen.isCameraOff}
                  statusLabel={focusedScreen.isHost ? 'Host' : 'Full Size'}
                  isFullScreen={true}
                  onToggleFullScreen={() => setFocusedPeerId(null)}
                />

                {/* Quick switcher strip for Equal Grid or jumping between participants */}
                {galleryScreens.length > 1 && (
                  <div className="absolute top-3 left-1/2 -translate-x-1/2 z-20 hidden sm:flex items-center space-x-1.5 bg-black/85 backdrop-blur-md p-1 rounded-xl border border-white/10 shadow-lg max-w-[60%] overflow-x-auto">
                    <button
                      type="button"
                      onClick={() => setFocusedPeerId(null)}
                      className="px-2.5 py-1 rounded-lg text-[11px] font-bold text-slate-200 hover:bg-zinc-800 hover:text-white cursor-pointer shrink-0 flex items-center space-x-1"
                    >
                      <Grid className="w-3 h-3 text-sky-400" />
                      <span>All Equal</span>
                    </button>
                    {galleryScreens.map((screen) => (
                      <button
                        key={screen.id}
                        type="button"
                        onClick={() => setFocusedPeerId(screen.id === focusedScreen.id ? null : screen.id)}
                        className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold transition-all cursor-pointer shrink-0 ${
                          screen.id === focusedScreen.id
                            ? 'bg-sky-600 text-white shadow-xs'
                            : 'text-slate-300 hover:bg-zinc-800 hover:text-white'
                        }`}
                      >
                        {screen.name}{screen.isLocal ? ' (You)' : screen.isHost ? ' (Host)' : ''}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            ) : remoteScreens.length === 0 ? (
              /* ── MODE 2: SOLO WAITING STAGE (NO REMOTE PARTICIPANTS YET) ── */
              <div className="w-full h-full flex flex-col items-center justify-center p-6 text-center space-y-5 bg-zinc-950 rounded-xl border border-zinc-900">
                <div className="relative">
                  <div className="w-20 h-20 rounded-3xl bg-zinc-900 border border-zinc-800 flex items-center justify-center text-sky-400 shadow-2xl">
                    <UserPlus className="w-10 h-10 text-sky-400" />
                  </div>
                  <span className="absolute -top-1 -right-1 w-4 h-4 bg-emerald-500 rounded-full border-2 border-black animate-pulse" />
                </div>

                <div className="space-y-2 max-w-md">
                  <h3 className="text-xl sm:text-2xl font-bold text-white tracking-tight">
                    Waiting for Participants to Join
                  </h3>
                  <p className="text-xs sm:text-sm text-zinc-400 leading-relaxed">
                    Incoming participant video screens will appear cleanly in this layout (up to <strong className="text-sky-400">{maxCapacity} participants</strong>), while your preview stays tiny and moveable at the top.
                  </p>
                </div>

                {/* Room Code Card */}
                <div className="bg-zinc-900 border border-zinc-800 px-6 py-3 rounded-2xl flex items-center space-x-3 shadow-lg">
                  <span className="font-mono text-xl sm:text-2xl font-extrabold text-white tracking-wider">
                    {roomCode}
                  </span>
                  <button
                    onClick={handleCopyCode}
                    className="p-2 rounded-xl bg-zinc-800 hover:bg-zinc-700 text-white transition-all cursor-pointer"
                    title="Copy Room Code"
                  >
                    {isCopied ? <Check className="w-4 h-4 text-emerald-400" /> : <Copy className="w-4 h-4" />}
                  </button>
                </div>

                <div className="inline-flex items-center space-x-2 text-xs text-sky-400 bg-zinc-900 border border-zinc-800 px-3.5 py-1.5 rounded-full">
                  <Sparkles className="w-3.5 h-3.5" />
                  <span>Drag your tiny self-preview box at the top anywhere on screen.</span>
                </div>
              </div>
            ) : (
              /* ── MODE 3: INCOMING PARTICIPANT EQUAL GRID SAMPLE LAYOUT ── */
              <div
                data-testid="equal-video-grid"
                className={`w-full h-full min-h-0 grid ${getEqualGridClasses(remoteScreens.length)} auto-rows-fr gap-2 items-stretch justify-items-stretch overflow-hidden`}
              >
                {remoteScreens.map((screen) => (
                  <div key={screen.id} className="w-full h-full min-h-0 min-w-0">
                    <VideoPanel
                      stream={screen.stream}
                      name={screen.name}
                      isLocal={false}
                      isHost={screen.isHost}
                      isMuted={screen.isMuted}
                      isCameraOff={screen.isCameraOff}
                      statusLabel={screen.statusLabel}
                      isFullScreen={false}
                      onToggleFullScreen={() => setFocusedPeerId(screen.id)}
                    />
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Each user's OWN screen stays in a tiny moveable PiP box at the top (solo AND multi-peer) */}
          {focusedPeerId !== 'local' && (
            <MoveableUserVideo
              stream={localStream}
              name={userName}
              isMuted={isMuted}
              isCameraOff={isCameraOff}
              containerRef={stageContainerRef}
              isFullScreen={false}
              onToggleFullScreen={() => setFocusedPeerId('local')}
            />
          )}
        </div>

        {/* Docked AI Security Screen (Strictly gated: Host & Permitted Participants ONLY) */}
        {hasSecurityAccess && (
          <div
            className={`h-full shrink-0 border-l border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 transition-all duration-150 ease-out flex flex-col z-20 ${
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
              riskAssessment={riskAssessment}
              peerRiskMap={peerRiskMap}
              isHost={isHost}
              userName={userName}
              lastAnalyzedAt={lastAnalyzedAt}
              isDocked={true}
              enabledAnalyses={enabledAnalyses}
              eligibleCandidates={eligibleCandidates}
              selectedAnalysisCandidate={activeCandidateTarget}
              onSelectAnalysisCandidate={handleSelectAnalysisCandidate}
              roomParticipants={roomParticipants}
              canManageParticipants={canManageParticipants}
              onToggleSecurityPermission={handleToggleParticipantPermission}
              onKickParticipant={handleKickParticipant}
              onBlockParticipant={handleBlockParticipant}
              updatingPermKey={updatingPermKey}
              moderatingKey={moderatingKey}
              onOpenPermissionsModal={() => {
                setPermFeedback(null);
                setPermissionsModalOpen(true);
                loadRoomParticipantPermissions();
              }}
              enableScreenAnalysis={enableScreenAnalysis}
              availableScreenSources={availableScreenSources}
              selectedScreenSourceId={selectedScreenSourceId}
              selectedScreenMeta={selectedScreenMeta}
              screenSelectionStatus={screenSelectionStatus}
              screenAnalysisPhase={screenAnalysisPhase}
              screenAnalysisResult={screenAnalysisResult}
              screenAnalysesBySource={screenAnalysesBySource}
              screenPhasesBySource={screenPhasesBySource}
              onFocusScreenSource={(sid) => setFocusedPeerId(sid ? `share:${sid}` : null)}
              onSelectScreenSource={handleSelectScreenSource}
            />
          </div>
        )}
      </div>

      {/* Floating Right-Edge Tab Trigger when closed (Authorized Host & Permitted Participants ONLY) */}
      {hasSecurityAccess && !securityPanelOpen && (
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

      {/* Bottom Black Control Bar matching Meet sample layout */}
      <div className="bg-black border-t border-zinc-900 px-4 sm:px-6 py-2.5 flex items-center justify-between gap-3 z-30 shrink-0">
        {/* Bottom-Left: Clock & participant count */}
        <div
          className="hidden sm:flex items-center space-x-2 text-xs text-zinc-300 font-medium min-w-[160px]"
          data-testid="call-bottom-info"
        >
          <span className="tabular-nums font-semibold text-white">{callClock}</span>
          <span className="text-zinc-600">|</span>
          <span>
            {participantCount} {participantCount === 1 ? 'person' : 'people'} in the call
          </span>
        </div>

        {/* Bottom-Center: Circular controls */}
        <div className="flex-1 flex justify-center">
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
            onEndCall={() => {
              if (!isHost) {
                resetVoiceBaseline(roomCode, participantVerificationId);
              }
              endCall();
            }}
          />
        </div>

        {/* Bottom-Right: Compact utility icons matching sample layout */}
        <div className="hidden sm:flex items-center justify-end space-x-2 min-w-[160px]">
          <button
            type="button"
            onClick={handleCopyCode}
            className="w-9 h-9 rounded-full bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-zinc-300 hover:text-white flex items-center justify-center transition-colors cursor-pointer"
            title="Copy Room Code"
            aria-label="Copy Room Code Footer"
          >
            {isCopied ? <Check className="w-4 h-4 text-emerald-400" /> : <Copy className="w-4 h-4" />}
          </button>
          {hasSecurityAccess && (
            <button
              type="button"
              onClick={() => setSecurityPanelOpen(!securityPanelOpen)}
              className={`w-9 h-9 rounded-full border flex items-center justify-center transition-colors cursor-pointer ${
                securityPanelOpen
                  ? 'bg-sky-600 border-sky-500 text-white'
                  : 'bg-zinc-900 hover:bg-zinc-800 border-zinc-800 text-sky-400'
              }`}
              title={securityPanelOpen ? 'Hide AI Security Panel' : 'Open AI Security Panel'}
              aria-label="Toggle AI Security Quick"
            >
              <Shield className="w-4 h-4" />
            </button>
          )}
        </div>
      </div>

      {/* Synchronized Bottom Temporary Popups for Face & Voice Alerts ONLY (Visible to BOTH Host & Candidate, auto-hides) */}
      {!isNormalMode && (enableVoiceAnalysis || enableFaceLiveness) && bottomVerificationAlerts.length > 0 && (
        <div
          data-testid="voice-verification-alerts"
          className="fixed bottom-20 left-1/2 -translate-x-1/2 z-40 w-full max-w-md px-4 space-y-2 pointer-events-none"
          aria-live="polite"
        >
          {bottomVerificationAlerts.map((alert) => {
            const isInfo = alert.alertType === 'inconclusive';
            const isNoFace = alert.alertType === 'no_face';
            const isMultiFace = alert.alertType === 'multiple_faces';
            const boxStyle = isInfo
              ? 'bg-slate-900/95 border-sky-400/60 text-sky-100'
              : isNoFace
              ? 'bg-amber-950/95 border-amber-400/80 text-amber-50'
              : 'bg-rose-950/95 border-rose-400/80 text-rose-50';
            return (
              <div
                key={alert.id}
                role="alert"
                className={`pointer-events-auto rounded-2xl border px-4 py-2.5 shadow-2xl backdrop-blur-md flex items-center justify-between space-x-3 text-xs font-semibold ${boxStyle}`}
              >
                <div className="flex items-center space-x-2.5">
                  {isInfo ? (
                    <Mic className="w-4 h-4 shrink-0 text-sky-300" />
                  ) : isMultiFace ? (
                    <Users className="w-4 h-4 shrink-0 text-rose-300" />
                  ) : isNoFace ? (
                    <AlertTriangle className="w-4 h-4 shrink-0 text-amber-300" />
                  ) : (
                    <AlertTriangle className="w-4 h-4 shrink-0 text-rose-300" />
                  )}
                  <span className="leading-snug">{alert.message}</span>
                </div>
                <button
                  type="button"
                  onClick={() => setBottomVerificationAlerts((prev) => prev.filter((x) => x.id !== alert.id))}
                  className="text-white/70 hover:text-white text-xs font-bold px-1 cursor-pointer"
                  aria-label="Dismiss alert"
                >
                  ✕
                </button>
              </div>
            );
          })}
        </div>
      )}

      {/* Offscreen 1x1 elements (opacity 0, NOT display:none so Chromium never throttles frame decoding) */}
      <video
        ref={hiddenVideoRef}
        autoPlay
        playsInline
        muted
        style={{ position: 'fixed', left: '-9999px', top: 0, width: 1, height: 1, opacity: 0, pointerEvents: 'none' }}
        aria-hidden="true"
      />
      <video
        ref={remoteTargetVideoRef}
        autoPlay
        playsInline
        muted
        style={{ position: 'fixed', left: '-9999px', top: 0, width: 1, height: 1, opacity: 0, pointerEvents: 'none' }}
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

      {/* Manage All: Access Privilege, Cut from Call & Block User Modal */}
      {canManageParticipants && permissionsModalOpen && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/75 backdrop-blur-xs flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="perm-modal-title"
          onClick={() => setPermissionsModalOpen(false)}
        >
          <div
            className="w-full max-w-xl rounded-2xl bg-slate-900 border border-slate-700/80 shadow-2xl overflow-hidden text-white"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-4 bg-slate-950/80 border-b border-slate-800 flex items-center justify-between">
              <div className="flex items-center space-x-2.5">
                <div className="w-9 h-9 rounded-xl bg-deepsea-800 border border-sky-500/40 flex items-center justify-center text-sky-400">
                  <Shield className="w-4 h-4" />
                </div>
                <div>
                  <h3 id="perm-modal-title" className="text-sm font-extrabold uppercase tracking-wider text-white">
                    Manage All · Access, Cut &amp; Block
                  </h3>
                  <p className="text-[11px] text-slate-400">
                    Grant AI Security privileges, cut users from the call, or block accounts for {roomCode}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setPermissionsModalOpen(false)}
                className="text-slate-400 hover:text-white p-1.5 rounded-lg cursor-pointer"
                aria-label="Close permissions modal"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-4">
              {permFeedback && (
                <div
                  role="status"
                  className={`rounded-xl border px-3.5 py-2.5 text-xs font-semibold ${
                    permFeedback.type === 'success'
                      ? 'bg-emerald-950/70 border-emerald-500/40 text-emerald-300'
                      : 'bg-rose-950/70 border-rose-500/40 text-rose-300'
                  }`}
                >
                  {permFeedback.text}
                </div>
              )}

              {loadingParticipants && roomParticipants.length === 0 ? (
                <p className="text-xs text-slate-400 text-center py-6">Loading meeting participants...</p>
              ) : roomParticipants.length === 0 ? (
                <p className="text-xs text-slate-400 text-center py-6">No room participants found yet.</p>
              ) : (
                <div className="space-y-2 max-h-80 overflow-y-auto pr-1">
                  {roomParticipants.map((p) => {
                    const pid = p.participant_id || `P-${String(p.participant_record_id || p.user_id).padStart(6, '0')}`;
                    const isUpdating = updatingPermKey === pid;
                    const isModerating = moderatingKey === pid;
                    const isBusy = isUpdating || isModerating;
                    const isBlocked = Boolean(p.is_blocked);
                    const isActive = Boolean(p.is_active) && !isBlocked;

                    return (
                      <div
                        key={pid}
                        data-testid={`manage-all-row-${pid}`}
                        className="flex flex-wrap items-center justify-between gap-3 p-3 rounded-xl bg-slate-950/80 border border-slate-800"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center space-x-2 flex-wrap gap-y-1">
                            <UserCheck className="w-3.5 h-3.5 text-sky-400 shrink-0" />
                            <span className="text-xs font-bold text-white truncate">{p.display_name}</span>
                            <span
                              className={`text-[10px] font-bold px-2 py-0.5 rounded-full uppercase ${
                                p.is_host
                                  ? 'bg-sky-500/20 text-sky-300 border border-sky-500/40'
                                  : isBlocked
                                  ? 'bg-rose-500/20 text-rose-300 border border-rose-500/40'
                                  : isActive
                                  ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30'
                                  : 'bg-slate-800 text-slate-400 border border-slate-700'
                              }`}
                            >
                              {p.is_host ? 'Host' : isBlocked ? 'Blocked' : isActive ? 'In Call' : 'Left'}
                            </span>
                            {!p.is_host && isActive && p.can_view_security && (
                              <span className="text-[10px] font-bold px-2 py-0.5 rounded-full uppercase bg-emerald-500/20 text-emerald-300 border border-emerald-500/40">
                                Privilege ON
                              </span>
                            )}
                          </div>
                          {p.email && <p className="text-[11px] text-slate-400 truncate mt-0.5 pl-5">{p.email}</p>}
                          <p
                            data-testid={`manage-all-id-${pid}`}
                            className="text-[10px] font-mono text-sky-300 mt-0.5 pl-5 break-all"
                          >
                            ID: {pid}
                          </p>
                        </div>

                        {p.is_host ? (
                          <span className="text-[11px] font-semibold text-emerald-400 px-2.5 py-1 rounded-lg bg-emerald-950/60 border border-emerald-800/50 shrink-0">
                            Protected Host
                          </span>
                        ) : (
                          <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                            {!isBlocked && (
                              <button
                                type="button"
                                disabled={isBusy || !isActive}
                                data-testid={`manage-all-toggle-${pid}`}
                                onClick={() => handleToggleParticipantPermission(p)}
                                className={`inline-flex items-center space-x-1 px-2.5 py-1.5 rounded-xl text-xs font-bold border transition-all cursor-pointer disabled:opacity-45 ${
                                  p.can_view_security
                                    ? 'bg-emerald-600/20 hover:bg-emerald-600/30 text-emerald-300 border-emerald-500/50'
                                    : 'bg-slate-800 hover:bg-slate-700 text-slate-200 border-slate-700'
                                }`}
                              >
                                {p.can_view_security ? <Unlock className="w-3.5 h-3.5" /> : <Lock className="w-3.5 h-3.5" />}
                                <span>{isUpdating ? '...' : p.can_view_security ? 'Privilege ON' : 'Grant ON'}</span>
                              </button>
                            )}

                            {isActive && (
                              <button
                                type="button"
                                disabled={isBusy}
                                data-testid={`manage-all-kick-${pid}`}
                                onClick={() => handleKickParticipant(p)}
                                title={`Cut ${p.display_name} (${pid}) from the call`}
                                className="inline-flex items-center space-x-1 px-2.5 py-1.5 rounded-xl text-xs font-bold bg-amber-600/20 hover:bg-amber-600/30 text-amber-300 border border-amber-500/50 transition-all cursor-pointer disabled:opacity-45"
                              >
                                <PhoneOff className="w-3.5 h-3.5" />
                                <span>{isModerating ? '...' : 'Cut'}</span>
                              </button>
                            )}

                            {isBlocked ? (
                              <button
                                type="button"
                                disabled={isBusy}
                                data-testid={`manage-all-unblock-${pid}`}
                                onClick={() => handleUnblockParticipant(p)}
                                title={`Unblock ${p.display_name} (${pid}) for room ${roomCode}`}
                                className="inline-flex items-center space-x-1 px-2.5 py-1.5 rounded-xl text-xs font-bold bg-sky-600/20 hover:bg-sky-600/30 text-sky-300 border border-sky-500/50 transition-all cursor-pointer disabled:opacity-45"
                              >
                                <RotateCcw className="w-3.5 h-3.5" />
                                <span>{isModerating ? '...' : 'Unblock'}</span>
                              </button>
                            ) : (
                              <button
                                type="button"
                                disabled={isBusy}
                                data-testid={`manage-all-block-${pid}`}
                                onClick={() => handleBlockParticipant(p)}
                                title={`Block ${p.display_name} (${pid}) from rejoining ${roomCode}`}
                                className="inline-flex items-center space-x-1 px-2.5 py-1.5 rounded-xl text-xs font-bold bg-rose-600/20 hover:bg-rose-600/30 text-rose-300 border border-rose-500/50 transition-all cursor-pointer disabled:opacity-45"
                              >
                                <Ban className="w-3.5 h-3.5" />
                                <span>{isModerating ? '...' : 'Block'}</span>
                              </button>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}

              <div className="flex items-center justify-between gap-3 pt-2 border-t border-slate-800 text-[11px] text-slate-400">
                <span>
                  Cut removes a user from this call. Block removes them and prevents their account from rejoining {roomCode}.
                </span>
                <button
                  type="button"
                  onClick={loadRoomParticipantPermissions}
                  className="text-sky-400 hover:text-sky-300 font-semibold cursor-pointer shrink-0"
                >
                  Refresh
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Permission Modal */}
      <PermissionModal
        error={permissionError}
        onRetry={retryPermissions}
        onExit={endCall}
      />
    </div>
  );
}
