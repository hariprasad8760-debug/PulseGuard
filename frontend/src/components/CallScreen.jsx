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
  assessRiskState,
  getLatestRiskAssessment,
  resetRiskSession,
  analyzeScreenFrame,
  resetScreenSession,
  monitorEyeCalibration,
  resetEyeCalibration,
  verifyVoiceSegment,
  resetVoiceBaseline,
  fetchRoomParticipants,
  updateRoomSecurityPermission,
  fetchMyRoomPermissions,
  ALL_ANALYSIS_KEYS
} from '../services/api';
import { getSocket } from '../services/socket';
import { encodeFloat32PcmToBase64, mergeFloat32Chunks } from '../utils/audioPcm';

const LIP_LANDMARK_IDS = [61, 291, 13, 14, 82, 87, 312, 317, 0, 17, 33, 263];
const EYE_LANDMARK_IDS = [
  33, 133, 159, 145, 158, 153,
  362, 263, 386, 374, 385, 380,
  468, 469, 470, 471, 472,
  473, 474, 475, 476, 477,
  1, 10, 152, 234, 454
];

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
  Grid,
  Eye,
  Mic,
  Lock,
  Unlock,
  X,
  UserCheck,
  Video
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
  const enableEyeAnalysis = !isNormalMode && enabledAnalyses.includes('eye');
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

  // Role-based AI Security access control: Host enabled by default; Candidate restricted until Host grants permission
  const [canViewSecurity, setCanViewSecurity] = useState(Boolean(isHost));
  const hasSecurityAccess = Boolean((isHost || canViewSecurity) && hasAnyDashboardAI);
  const hasSecurityAccessRef = useRef(hasSecurityAccess);
  useEffect(() => {
    hasSecurityAccessRef.current = hasSecurityAccess;
  }, [hasSecurityAccess]);
  const [permissionsModalOpen, setPermissionsModalOpen] = useState(false);
  const [roomParticipants, setRoomParticipants] = useState([]);
  const [loadingParticipants, setLoadingParticipants] = useState(false);
  const [updatingPermUserId, setUpdatingPermUserId] = useState(null);
  const [permFeedback, setPermFeedback] = useState(null);
  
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

  // Visual-only Lip Movement state (Eye Gaze & Voice Verification are strictly isolated in independent pre-interview & bottom popup monitors)
  const [lipData, setLipData] = useState(null);
  const [lipStatus, setLipStatus] = useState('idle');
  const lipQueueRef = useRef([]);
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

  const hiddenVideoRef = useRef(null);
  const remoteTargetVideoRef = useRef(null);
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

  // Independent Pre-Interview Eye Calibration & Continuous Voice Verification Bottom Popup Alerts
  // Kept strictly isolated from AI Security Bar, Model Status, and Overall Risk Dashboard.
  const [bottomVerificationAlerts, setBottomVerificationAlerts] = useState([]);
  const calEyeMonitorQueueRef = useRef([]);
  const isCalEyeMonitoringRef = useRef(false);
  const lastCalEyeMonitorRef = useRef(0);
  const isVoiceVerifyingRef = useRef(false);
  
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
    initialStream,
    onCallEnded: onLeaveCall
  });

  const participantRosterKey = remotePeers.map((p) => p.peerId).sort().join(',');

  // Keep mic mute status synced for independent Voice Baseline Verification monitor
  useEffect(() => {
    isMutedRef.current = Boolean(isMuted);
  }, [isMuted]);

  // Independent Continuous Speaker Verification Monitor (runs ONLY for Candidate when voice is enabled)
  useEffect(() => {
    if (isHost || !enableVoiceAnalysis || !localStream || !roomCode) return undefined;
    const audioTracks = localStream.getAudioTracks();
    if (!audioTracks || audioTracks.length === 0) return undefined;

    let audioCtx = null;
    let source = null;
    let processor = null;
    let zeroGain = null;
    let chunks = [];
    let isCancelled = false;

    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return undefined;

      audioCtx = new AudioCtx();
      source = audioCtx.createMediaStreamSource(localStream);
      processor = audioCtx.createScriptProcessor(4096, 1, 1);
      zeroGain = audioCtx.createGain();
      zeroGain.gain.value = 0;

      const sampleRateHz = audioCtx.sampleRate || 16000;
      const targetSamples = Math.round(sampleRateHz * 2.5);
      let collectedSamples = 0;

      processor.onaudioprocess = (ev) => {
        if (isCancelled) return;
        const trackLive = audioTracks[0] && audioTracks[0].readyState === 'live' && audioTracks[0].enabled;
        if (!trackLive || isMutedRef.current) {
          chunks = [];
          collectedSamples = 0;
          return;
        }

        const input = ev.inputBuffer.getChannelData(0);
        const copy = new Float32Array(input.length);
        copy.set(input);
        chunks.push(copy);
        collectedSamples += copy.length;

        if (collectedSamples >= targetSamples && !isVoiceVerifyingRef.current) {
          const snapshot = chunks;
          chunks = [];
          collectedSamples = 0;
          isVoiceVerifyingRef.current = true;

          const merged = mergeFloat32Chunks(snapshot);
          const b64 = encodeFloat32PcmToBase64(merged);
          verifyVoiceSegment({
            session_id: roomCode,
            participant_id: participantVerificationId,
            sample_rate: sampleRateHz,
            pcm_f32_base64: b64
          })
            .then((res) => {
              if (isCancelled || !res.success || !res.data) return;
              const sock = getSocket();
              if (!sock) return;
              if (res.data.should_alert && res.data.alert_message) {
                sock.emit('verification-alert', {
                  roomCode,
                  alertType: res.data.alert_type || 'speaker_mismatch',
                  severity: res.data.alert_type === 'inconclusive' ? 'info' : 'warning',
                  message: res.data.alert_message,
                  participantName: userName,
                  timestampMs: Date.now()
                });
              } else if (res.data.alert_cleared) {
                sock.emit('verification-alert', {
                  roomCode,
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
        }
      };

      source.connect(processor);
      processor.connect(zeroGain);
      zeroGain.connect(audioCtx.destination);
    } catch {
      // Non-fatal fallback
    }

    return () => {
      isCancelled = true;
      isVoiceVerifyingRef.current = false;
      try { if (processor) processor.disconnect(); } catch {}
      try { if (source) source.disconnect(); } catch {}
      try { if (zeroGain) zeroGain.disconnect(); } catch {}
      try { if (audioCtx && audioCtx.state !== 'closed') audioCtx.close(); } catch {}
    };
  }, [enableVoiceAnalysis, isHost, localStream, participantVerificationId, roomCode, userName]);

  // Load room participants & permissions (Host only when AI dashboard modules are active)
  const loadRoomParticipantPermissions = React.useCallback(async () => {
    if (!isHost || !hasAnyDashboardAI || !roomCode) return;
    setLoadingParticipants(true);
    const res = await fetchRoomParticipants(roomCode);
    setLoadingParticipants(false);
    if (res?.success && res.data?.participants) {
      setRoomParticipants(res.data.participants);
    }
  }, [isHost, roomCode]);

  useEffect(() => {
    if (!isHost || !hasAnyDashboardAI || !roomCode) return;
    loadRoomParticipantPermissions();
  }, [isHost, hasAnyDashboardAI, participantRosterKey, roomCode, loadRoomParticipantPermissions]);

  // Sync Candidate permission state directly with MySQL /my-permissions endpoint after joining
  useEffect(() => {
    if (isHost || !hasAnyDashboardAI || !roomCode) return;
    let active = true;
    const syncMyPerms = async () => {
      const res = await fetchMyRoomPermissions(roomCode);
      if (!active || !res?.success || !res.data) return;
      // Never auto-grant creator privileges when explicitly joined via Candidate "Join Room"
      const allowed = !res.data.is_host && Boolean(res.data.can_view_security);
      setCanViewSecurity(allowed);
      if (allowed) {
        const sock = getSocket();
        if (sock) sock.emit('request-risk-state', { roomCode });
        const latest = await getLatestRiskAssessment(roomCode);
        if (active && latest?.success && latest.data) {
          setRiskAssessment(latest.data);
        }
      }
    };
    const t = setTimeout(syncMyPerms, 700);
    return () => {
      active = false;
      clearTimeout(t);
    };
  }, [isHost, callStatus, roomCode]);

  const handleToggleParticipantPermission = async (participant) => {
    if (!isHost || !participant || participant.is_host) return;
    const nextGranted = !Boolean(participant.can_view_security);
    setUpdatingPermUserId(participant.user_id);
    setPermFeedback(null);

    const res = await updateRoomSecurityPermission(roomCode, participant.user_id, nextGranted);
    setUpdatingPermUserId(null);

    if (res?.success) {
      setRoomParticipants((prev) =>
        prev.map((p) => (p.user_id === participant.user_id ? { ...p, can_view_security: nextGranted } : p))
      );
      const matchedPeer = remotePeers.find((rp) => rp.userId && Number(rp.userId) === Number(participant.user_id));
      const sock = getSocket();
      if (sock) {
        sock.emit('security-permission-sync', {
          roomCode,
          targetUserId: participant.user_id,
          targetPeerId: matchedPeer?.peerId || null,
          canViewSecurity: nextGranted
        });
      }
      setPermFeedback({
        type: 'success',
        text: `AI Security access ${nextGranted ? 'granted to' : 'revoked from'} ${participant.display_name}.`
      });
    } else {
      setPermFeedback({
        type: 'error',
        text: res?.error || 'Unable to update participant permission.'
      });
    }
  };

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
        getLatestRiskAssessment(roomCode).then((latest) => {
          if (latest?.success && latest.data) {
            setRiskAssessment(latest.data);
          }
        });
      } else {
        hasSecurityAccessRef.current = false;
        // Immediate lockdown: close dashboard & clear all cached security data from memory
        setCanViewSecurity(false);
        setSecurityPanelOpen(false);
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
        latestRppgRef.current = null;
        latestDeepfakeRef.current = null;
        latestTemporalRef.current = null;
        latestLipRef.current = null;
        latestFaceDataRef.current = null;
      }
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

    const handleVerificationAlert = (payload) => {
      if (!payload || !payload.alertType) return;
      const alertKey = `${payload.senderId || 'local'}:${payload.alertType}`;
      if (payload.clear) {
        setBottomVerificationAlerts((prev) =>
          prev.filter(
            (item) =>
              item.alertKey !== alertKey &&
              !(payload.alertType === 'eye_look_away' && item.alertType === 'eye_status')
          )
        );
        return;
      }
      if (!payload.message) return;
      const alertId = `${alertKey}-${payload.timestampMs || Date.now()}`;
      setBottomVerificationAlerts((prev) => {
        const filtered = prev.filter(
          (item) =>
            item.alertKey !== alertKey &&
            !(payload.alertType === 'eye_look_away' && item.alertType === 'eye_status')
        );
        return [
          ...filtered,
          {
            id: alertId,
            alertKey,
            alertType: payload.alertType,
            severity: payload.severity || 'warning',
            message: payload.message,
            timestampMs: payload.timestampMs || Date.now()
          }
        ].slice(-2);
      });
      setTimeout(() => {
        setBottomVerificationAlerts((prev) => prev.filter((item) => item.id !== alertId));
      }, payload.alertType === 'eye_look_away' ? 14000 : 8000);
    };

    socket.on('screen-analysis-selected', handleScreenSelected);
    socket.on('screen-analysis-status-updated', handleScreenStatusUpdated);
    socket.on('room-screen-snapshot', handleScreenSnapshot);
    socket.on('verification-alert', handleVerificationAlert);
    socket.on('security-permission-updated', handleSecurityPermissionUpdated);
    socket.emit('request-screen-state', { roomCode });

    return () => {
      socket.off('risk-assessment-updated', handlePeerRiskUpdate);
      socket.off('room-risk-snapshot', handleRoomSnapshot);
      socket.off('user-left', handlePeerLeft);
      socket.off('screen-analysis-selected', handleScreenSelected);
      socket.off('screen-analysis-status-updated', handleScreenStatusUpdated);
      socket.off('room-screen-snapshot', handleScreenSnapshot);
      socket.off('verification-alert', handleVerificationAlert);
      socket.off('security-permission-updated', handleSecurityPermissionUpdated);
    };
  }, [hasSecurityAccess, isHost, roomCode]);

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

    if (!enableScreenAnalysis || !isHost || !selectedScreenSourceId) {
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
  }, [enableScreenAnalysis, isHost, lastStoppedScreenId, roomCode, selectedLiveScreen, selectedScreenSourceId, screenSelectionStatus]);

  // Reset Step 5/6 buffers cleanly when participants join/leave or room changes
  useEffect(() => {
    temporalObsQueueRef.current = [];
    lipQueueRef.current = [];
    lastTemporalRunRef.current = 0;
    lastLipRunRef.current = 0;
    lastRiskRunRef.current = 0;
    lastNotifiedSigRef.current = {};
    setTemporalData(null);
    setTemporalStatus('idle');
    setLipData(null);
    setLipStatus('idle');
    setRiskAssessment(null);
    setRiskNotifications([]);
    latestLipRef.current = null;
    latestTemporalRef.current = null;
    if (isHost) {
      resetTemporalSession(roomCode, userName || 'local');
      resetLipSession(roomCode, userName || 'local');
      resetRiskSession(roomCode, userName || 'local');
    }
  }, [isHost, participantRosterKey, roomCode, userName]);

  // Host-Only AI Security Pipeline (monitors primary remote Candidate video if present, else Host solo local stream)
  const activeRemoteCandidate = isHost
    ? (remotePeers.find(
        (p) => !p.isHost && p.stream && p.stream.getVideoTracks().some((t) => t.readyState === 'live')
      ) || null)
    : null;
  const hostAnalysisStream = activeRemoteCandidate?.stream || (!isCameraOff ? localStream : null);
  const analysisTargetPid = activeRemoteCandidate
    ? (activeRemoteCandidate.peerId || activeRemoteCandidate.peerName || 'candidate')
    : (userName || 'local');
  const analysisTargetName = activeRemoteCandidate
    ? (activeRemoteCandidate.peerName || 'Candidate')
    : (userName || 'Host');
  const analysisTargetRole = activeRemoteCandidate ? 'candidate' : 'interviewer';
  const usingRemoteSource = Boolean(activeRemoteCandidate);

  useEffect(() => {
    if (!isHost || !hasVisionPipeline || !hostAnalysisStream) {
      if (isHost) {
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
        setTemporalData(null);
        setTemporalStatus('idle');
        setLipData(null);
        setLipStatus('idle');
        latestLipRef.current = null;
        latestTemporalRef.current = null;
        latestFaceDataRef.current = null;
        setRiskAssessment(null);
        isFacePresentRef.current = false;
        latestFaceBboxRef.current = null;
      }
      return;
    }

    const activeVideoEl = usingRemoteSource ? remoteTargetVideoRef.current : hiddenVideoRef.current;
    if (activeVideoEl && activeVideoEl.srcObject !== hostAnalysisStream) {
      activeVideoEl.srcObject = hostAnalysisStream;
      activeVideoEl.play().catch(() => {});
    }

    if (lastRiskRunRef.current === 0) {
      lastRiskRunRef.current = Date.now() - 2500;
    }

    // 1. Controlled Face & Landmark Tracking loop (~350ms cadence)
    const faceIntervalId = setInterval(async () => {
      if (isAnalyzingRef.current) return;
      const video = usingRemoteSource ? remoteTargetVideoRef.current : hiddenVideoRef.current;
      const canvas = hiddenCanvasRef.current;
      if (!video || !canvas || video.readyState < 2) return;

      try {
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

            // Dispatch EfficientNet-B4 Deepfake CNN inference every ~2.4s (when enabled)
            if (enableDeepfake && !isDeepfakeAnalyzingRef.current && captureTs - lastDeepfakeRunRef.current >= 2400) {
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

          // Queue compact visual Lip observations & dispatch every ~1.6s (when enabled)
          if (enableLip) {
            const lipSubset = hasFace ? extractLandmarkSubset(landmarks, LIP_LANDMARK_IDS) : null;

            lipQueueRef.current.push({
              timestamp_ms: captureTs,
              face_detected: hasFace,
              lip_landmarks: lipSubset
            });
            if (lipQueueRef.current.length > 24) lipQueueRef.current.shift();

            if (!isLipAnalyzingRef.current && captureTs - lastLipRunRef.current >= 1600) {
              const lipBatch = lipQueueRef.current.splice(0, lipQueueRef.current.length);
              if (lipBatch.length > 0) {
                isLipAnalyzingRef.current = true;
                lastLipRunRef.current = captureTs;

                analyzeLipSequence({
                  session_id: roomCode,
                  participant_id: analysisTargetPid,
                  append_to_session: true,
                  frames: lipBatch,
                  audio_samples: [],
                  audio_available: false,
                  audio_muted: false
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
          }

          // Queue & dispatch Temporal & Behavioural Analysis (when enabled)
          if (enableTemporal) {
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
                rppg_result: enableFaceLiveness ? latestRppgRef.current : null,
                deepfake_result: enableDeepfake ? latestDeepfakeRef.current : null
              });
              if (temporalObsQueueRef.current.length > 12) {
                temporalObsQueueRef.current.shift();
              }
            }

            if (!isTemporalAnalyzingRef.current && captureTs - lastTemporalRunRef.current >= 2400) {
              const batch = temporalObsQueueRef.current.splice(0, temporalObsQueueRef.current.length);
              if (batch.length > 0) {
                isTemporalAnalyzingRef.current = true;
                lastTemporalRunRef.current = captureTs;
                setTemporalStatus((prev) => (prev === 'idle' ? 'insufficient_data' : 'analyzing'));

                analyzeTemporalSequence({
                  session_id: roomCode,
                  participant_id: analysisTargetPid,
                  append_to_session: true,
                  frames: batch,
                  latest_rppg: enableFaceLiveness ? latestRppgRef.current : null,
                  latest_deepfake: enableDeepfake ? latestDeepfakeRef.current : null,
                  latest_lip: enableLip ? latestLipRef.current : null,
                  latest_gaze: null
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
          }

          // Dispatch Unified AI Risk Assessment (once every 5 seconds / 5000ms, Host-only across enabled modules)
          if (!isRiskAssessingRef.current && captureTs - lastRiskRunRef.current >= 5000) {
            isRiskAssessingRef.current = true;
            lastRiskRunRef.current = captureTs;
            const curFace = enableFaceLiveness ? (latestFaceDataRef.current || response.data) : null;
            const curPrimary = curFace?.faces?.[0] || null;
            const curTemp = enableTemporal ? latestTemporalRef.current : null;

            assessRiskState({
              session_id: roomCode,
              participant_id: analysisTargetPid,
              participant_name: analysisTargetName,
              role: analysisTargetRole,
              timestamp_ms: captureTs,
              face_detection: curFace,
              facial_landmarks: curPrimary ? { landmark_count: curPrimary.landmark_count || 0 } : null,
              rppg: enableFaceLiveness ? latestRppgRef.current : null,
              deepfake_cnn: enableDeepfake ? latestDeepfakeRef.current : null,
              head_rotation: enableTemporal
                ? {
                    head_movement_state: curTemp?.facial_behaviour?.head_movement_state || null,
                    extreme_head_turn_frames: 0
                  }
                : null,
              lip_audio_sync: enableLip ? latestLipRef.current : null,
              eye_gaze: null,
              temporal_analysis: curTemp
            })
              .then((riskRes) => {
                if (riskRes.success && riskRes.data) {
                  setRiskAssessment(riskRes.data);
                  const sock = getSocket();
                  if (sock) {
                    sock.emit('risk-assessment-update', {
                      roomCode,
                      assessment: { ...riskRes.data, peer_id: analysisTargetPid }
                    });
                  }
                  if (riskRes.data.risk_changed) {
                    pushRiskNotification(
                      riskRes.data,
                      analysisTargetRole === 'interviewer' ? `${analysisTargetName} (Host)` : analysisTargetName
                    );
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
        }
      } catch (err) {
        console.warn('Face detection frame capture error:', err);
        setAnalysisState('unavailable');
        isFacePresentRef.current = false;
      } finally {
        isAnalyzingRef.current = false;
      }
    }, 350);

    // 2. High-Frequency rPPG Collector loop (every 100ms = 10 FPS, ONLY when face_liveness enabled)
    const rppgIntervalId = enableFaceLiveness
      ? setInterval(() => {
      if (!isFacePresentRef.current) {
        if (rppgBufferRef.current.length > 0 && !isRppgAnalyzingRef.current) {
          if (rppgStatus !== 'idle' && rppgStatus !== 'collecting') {
            setRppgStatus('collecting');
          }
        }
        return;
      }

      const video = usingRemoteSource ? remoteTargetVideoRef.current : hiddenVideoRef.current;
      const rppgCanvas = rppgCanvasRef.current;
      if (!video || !rppgCanvas || video.readyState < 2) return;
      if (video.videoWidth === 0 || video.videoHeight === 0) return;

      const rppgCtx = rppgCanvas.getContext('2d');
      if (!rppgCtx) return;

      const vw = video.videoWidth;
      const vh = video.videoHeight;
      const bbox = latestFaceBboxRef.current;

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

      if (rppgBufferRef.current.length > 24) {
        rppgBufferRef.current.shift();
      }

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
            if (rppgBufferRef.current.length > 8) {
              rppgBufferRef.current = rppgBufferRef.current.slice(-8);
            }
          });
      }
    }, 100)
      : null;

    return () => {
      clearInterval(faceIntervalId);
      if (rppgIntervalId) clearInterval(rppgIntervalId);
      isAnalyzingRef.current = false;
      isRppgAnalyzingRef.current = false;
      isDeepfakeAnalyzingRef.current = false;
      isTemporalAnalyzingRef.current = false;
      isLipAnalyzingRef.current = false;
      isRiskAssessingRef.current = false;
      resetTemporalSession(roomCode, analysisTargetPid);
      resetLipSession(roomCode, analysisTargetPid);
      resetRiskSession(roomCode, analysisTargetPid);
    };
  }, [
    isHost,
    hasVisionPipeline,
    enableFaceLiveness,
    enableDeepfake,
    enableTemporal,
    enableLip,
    hostAnalysisStream,
    usingRemoteSource,
    analysisTargetPid,
    analysisTargetName,
    analysisTargetRole,
    isCameraOff,
    localStream,
    roomCode
  ]);

  // Fast Independent Candidate Eye Monitoring Loop (strictly separate from AI Security Bar & RBAC)
  useEffect(() => {
    if (isHost || !enableEyeAnalysis || !localStream || isCameraOff || !roomCode) return undefined;

    const videoEl = hiddenVideoRef.current;
    if (videoEl && videoEl.srcObject !== localStream) {
      videoEl.srcObject = localStream;
      videoEl.play().catch(() => {});
    }

    calEyeMonitorQueueRef.current = [];
    isCalEyeMonitoringRef.current = false;
    lastCalEyeMonitorRef.current = 0;

    const eyeIntervalId = setInterval(() => {
      const vid = hiddenVideoRef.current;
      const cvs = hiddenCanvasRef.current;
      if (!vid || !cvs || vid.readyState < 2 || vid.videoWidth === 0) return;

      const ctx = cvs.getContext('2d');
      if (!ctx) return;
      cvs.width = 256;
      cvs.height = 192;
      ctx.drawImage(vid, 0, 0, 256, 192);
      const frameBase64 = cvs.toDataURL('image/jpeg', 0.68);
      const captureTs = Date.now();

      calEyeMonitorQueueRef.current.push({
        timestamp_ms: captureTs,
        frame_base64: frameBase64
      });
      if (calEyeMonitorQueueRef.current.length > 8) {
        calEyeMonitorQueueRef.current.shift();
      }

      if (
        !isCalEyeMonitoringRef.current &&
        calEyeMonitorQueueRef.current.length >= 2 &&
        captureTs - lastCalEyeMonitorRef.current >= 600
      ) {
        const calBatch = calEyeMonitorQueueRef.current.splice(0, calEyeMonitorQueueRef.current.length);
        isCalEyeMonitoringRef.current = true;
        lastCalEyeMonitorRef.current = captureTs;

        monitorEyeCalibration({
          session_id: roomCode,
          participant_id: participantVerificationId,
          candidate_name: userName,
          include_name_in_alert: Boolean(userName && userName.trim()),
          mirrored: true,
          look_away_threshold_ms: 2000.0,
          alert_cooldown_ms: 10000.0,
          frames: calBatch
        })
          .then((calRes) => {
            if (!calRes.success || !calRes.data) return;
            const d = calRes.data;
            const sock = getSocket();

            if (d.status === 'unreliable' && d.verification_status) {
              setBottomVerificationAlerts((prev) => {
                const others = prev.filter((item) => item.alertType !== 'eye_status' && item.alertType !== 'eye_look_away');
                return [
                  ...others,
                  {
                    id: 'eye-status-local',
                    alertKey: 'local:eye_status',
                    alertType: 'eye_status',
                    severity: 'info',
                    message: `Eye Detection: ${d.verification_status}`,
                    timestampMs: Date.now()
                  }
                ].slice(-2);
              });
            } else if (d.status === 'normal' || d.status === 'looking_away') {
              setBottomVerificationAlerts((prev) => prev.filter((item) => item.alertType !== 'eye_status'));
            }

            if (d.alert_cleared) {
              setBottomVerificationAlerts((prev) =>
                prev.filter((item) => item.alertType !== 'eye_look_away' && item.alertType !== 'eye_status')
              );
            }

            if (!sock) return;
            if (d.should_alert && d.alert_message) {
              sock.emit('verification-alert', {
                roomCode,
                alertType: 'eye_look_away',
                directionKey: d.direction_key,
                severity: 'warning',
                message: d.alert_message,
                participantName: userName,
                timestampMs: Date.now()
              });
            } else if (d.alert_cleared) {
              sock.emit('verification-alert', {
                roomCode,
                alertType: 'eye_look_away',
                clear: true,
                participantName: userName,
                timestampMs: Date.now()
              });
            }
          })
          .catch(() => {})
          .finally(() => {
            isCalEyeMonitoringRef.current = false;
          });
      }
    }, 300);

    return () => {
      clearInterval(eyeIntervalId);
      isCalEyeMonitoringRef.current = false;
    };
  }, [enableEyeAnalysis, isHost, localStream, isCameraOff, participantCount, participantVerificationId, roomCode, userName]);

  // Clear temporary eye calibration and voice baseline strictly when CallScreen unmounts (call ends)
  useEffect(() => {
    return () => {
      if (!isHost && roomCode) {
        resetEyeCalibration(roomCode, participantVerificationId);
        resetVoiceBaseline(roomCode, participantVerificationId);
      }
    };
  }, [isHost, participantVerificationId, roomCode]);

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
    return entries;
  }, [remotePeers]);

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

  // Clear full screen selection cleanly if focused remote participant disconnects
  useEffect(() => {
    if (focusedPeerId && focusedPeerId !== 'local' && !remotePeers.some((p) => p.peerId === focusedPeerId)) {
      setFocusedPeerId(null);
    }
  }, [focusedPeerId, remotePeers]);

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
              {isHost && hasAnyDashboardAI && (
                <button
                  type="button"
                  onClick={() => {
                    setPermFeedback(null);
                    setPermissionsModalOpen(true);
                    loadRoomParticipantPermissions();
                  }}
                  className="flex items-center space-x-1.5 px-2.5 py-1 rounded-lg border border-zinc-800 bg-zinc-900 text-zinc-200 hover:bg-zinc-800 hover:text-white text-xs font-semibold transition-all cursor-pointer"
                  title="Manage AI Security Permissions"
                  aria-label="Manage Participant Permissions"
                >
                  <Lock className="w-3.5 h-3.5 text-sky-400" />
                  <span className="hidden sm:inline">Permissions</span>
                  {roomParticipants.some((p) => !p.is_host && p.can_view_security) && (
                    <span className="px-1.5 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 text-[10px] font-bold">
                      {roomParticipants.filter((p) => !p.is_host && p.can_view_security).length}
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

      {/* Compact Dark SCREEN ANALYSIS Selector Bar (Host-only, or permitted Participant when Host grants AI Security access) */}
      {enableScreenAnalysis && hasSecurityAccess && (
        <ScreenAnalysisBar
          isHost={isHost}
          hasSecurityAccess={hasSecurityAccess}
          availableSources={availableScreenSources}
          selectedSourceId={selectedScreenSourceId}
          selectedScreenMeta={selectedScreenMeta}
          selectionStatus={screenSelectionStatus}
          analysisPhase={screenAnalysisPhase}
          analysisResult={hasSecurityAccess ? screenAnalysisResult : null}
          onSelectSource={handleSelectScreenSource}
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
              roomParticipants={roomParticipants}
              onToggleSecurityPermission={handleToggleParticipantPermission}
              updatingPermUserId={updatingPermUserId}
              onOpenPermissionsModal={() => {
                setPermissionsModalOpen(true);
                loadRoomParticipantPermissions();
              }}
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
                resetEyeCalibration(roomCode, participantVerificationId);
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

      {/* Synchronized Bottom Temporary Popups for Eye Movement & Voice Verification (when Eye/Voice selected) */}
      {!isNormalMode && (enableEyeAnalysis || enableVoiceAnalysis) && bottomVerificationAlerts.length > 0 && (
        <div
          className="fixed bottom-20 left-1/2 -translate-x-1/2 z-40 w-full max-w-md px-4 space-y-2 pointer-events-none"
          aria-live="polite"
        >
          {bottomVerificationAlerts.map((alert) => {
            const isEye = alert.alertType === 'eye_look_away' || alert.alertType === 'eye_status';
            const isInfo = alert.alertType === 'inconclusive' || alert.alertType === 'eye_status';
            const boxStyle = isInfo
              ? 'bg-slate-900/95 border-sky-400/60 text-sky-100'
              : 'bg-amber-950/95 border-amber-400/70 text-amber-100';
            return (
              <div
                key={alert.id}
                role="alert"
                className={`pointer-events-auto rounded-2xl border px-4 py-2.5 shadow-2xl backdrop-blur-md flex items-center justify-between space-x-3 text-xs font-semibold ${boxStyle}`}
              >
                <div className="flex items-center space-x-2.5">
                  {isEye ? (
                    <Eye className={`w-4 h-4 shrink-0 ${isInfo ? 'text-sky-300' : 'text-amber-300'}`} />
                  ) : (
                    <Mic className={`w-4 h-4 shrink-0 ${isInfo ? 'text-sky-300' : 'text-amber-300'}`} />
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

      {/* Hidden elements for background camera, remote target stream & single-selected screen capture */}
      <video
        ref={hiddenVideoRef}
        autoPlay
        playsInline
        muted
        style={{ display: 'none' }}
        aria-hidden="true"
      />
      <video
        ref={remoteTargetVideoRef}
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

      {/* Host Participant AI Security Permission Management Modal */}
      {isHost && permissionsModalOpen && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/75 backdrop-blur-xs flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="perm-modal-title"
          onClick={() => setPermissionsModalOpen(false)}
        >
          <div
            className="w-full max-w-lg rounded-2xl bg-slate-900 border border-slate-700/80 shadow-2xl overflow-hidden text-white"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-4 bg-slate-950/80 border-b border-slate-800 flex items-center justify-between">
              <div className="flex items-center space-x-2.5">
                <div className="w-9 h-9 rounded-xl bg-deepsea-800 border border-sky-500/40 flex items-center justify-center text-sky-400">
                  <Lock className="w-4 h-4" />
                </div>
                <div>
                  <h3 id="perm-modal-title" className="text-sm font-extrabold uppercase tracking-wider text-white">
                    AI Security Access Control
                  </h3>
                  <p className="text-[11px] text-slate-400">
                    Grant or revoke participant access to AI Security reports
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
                <div className="space-y-2 max-h-72 overflow-y-auto pr-1">
                  {roomParticipants.map((p) => {
                    const isUpdating = updatingPermUserId === p.user_id;
                    return (
                      <div
                        key={p.user_id}
                        className="flex items-center justify-between gap-3 p-3 rounded-xl bg-slate-950/80 border border-slate-800"
                      >
                        <div className="min-w-0">
                          <div className="flex items-center space-x-2">
                            <UserCheck className="w-3.5 h-3.5 text-sky-400 shrink-0" />
                            <span className="text-xs font-bold text-white truncate">{p.display_name}</span>
                            <span
                              className={`text-[10px] font-bold px-2 py-0.5 rounded-full uppercase ${
                                p.is_host
                                  ? 'bg-sky-500/20 text-sky-300 border border-sky-500/40'
                                  : p.is_active
                                  ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30'
                                  : 'bg-slate-800 text-slate-400 border border-slate-700'
                              }`}
                            >
                              {p.is_host ? 'Host' : p.is_active ? 'Participant' : 'Left'}
                            </span>
                          </div>
                          {p.email && <p className="text-[11px] text-slate-400 truncate mt-0.5 pl-5">{p.email}</p>}
                        </div>

                        {p.is_host ? (
                          <span className="text-[11px] font-semibold text-emerald-400 px-2.5 py-1 rounded-lg bg-emerald-950/60 border border-emerald-800/50 shrink-0">
                            Default Access
                          </span>
                        ) : (
                          <button
                            type="button"
                            disabled={isUpdating || !p.is_active}
                            onClick={() => handleToggleParticipantPermission(p)}
                            className={`inline-flex items-center space-x-1.5 px-3 py-1.5 rounded-xl text-xs font-bold border transition-all cursor-pointer disabled:opacity-45 shrink-0 ${
                              p.can_view_security
                                ? 'bg-rose-600/20 hover:bg-rose-600/30 text-rose-300 border-rose-500/50'
                                : 'bg-emerald-600/20 hover:bg-emerald-600/30 text-emerald-300 border-emerald-500/50'
                            }`}
                          >
                            {p.can_view_security ? (
                              <>
                                <Lock className="w-3.5 h-3.5" />
                                <span>{isUpdating ? 'Updating...' : 'Revoke Access'}</span>
                              </>
                            ) : (
                              <>
                                <Unlock className="w-3.5 h-3.5" />
                                <span>{isUpdating ? 'Updating...' : 'Grant Access'}</span>
                              </>
                            )}
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}

              <div className="flex items-center justify-between pt-2 border-t border-slate-800 text-[11px] text-slate-400">
                <span>AI Security access is restricted to the Host unless granted here.</span>
                <button
                  type="button"
                  onClick={loadRoomParticipantPermissions}
                  className="text-sky-400 hover:text-sky-300 font-semibold cursor-pointer"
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
