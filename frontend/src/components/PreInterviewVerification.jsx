import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
  Eye,
  Mic,
  ShieldCheck,
  CheckCircle2,
  AlertCircle,
  Loader2,
  Video,
  RefreshCw,
  X
} from 'lucide-react';
import {
  verifyEyeCalibrationStep,
  enrollVoiceBaseline,
  resetEyeCalibration,
  resetVoiceBaseline
} from '../services/api';
import {
  buildVoicePromptSentence,
  computeAudioRms,
  encodeFloat32PcmToBase64,
  mergeFloat32Chunks
} from '../utils/audioPcm';

export const EYE_CALIBRATION_STEPS = [
  { id: 'top_left', label: 'Look at the Top-Left Corner Dot', shortLabel: 'Top-Left', posClass: 'top-5 left-5' },
  { id: 'top_center', label: 'Look at the Top-Centre Dot', shortLabel: 'Top-Centre', posClass: 'top-5 left-1/2 -translate-x-1/2' },
  { id: 'top_right', label: 'Look at the Top-Right Corner Dot', shortLabel: 'Top-Right', posClass: 'top-5 right-5' },
  { id: 'left_center', label: 'Look at the Left-Centre Dot', shortLabel: 'Left-Centre', posClass: 'top-1/2 left-5 -translate-y-1/2' },
  { id: 'center', label: 'Look at the Centre Dot', shortLabel: 'Centre', posClass: 'top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2' },
  { id: 'right_center', label: 'Look at the Right-Centre Dot', shortLabel: 'Right-Centre', posClass: 'top-1/2 right-5 -translate-y-1/2' },
  { id: 'bottom_left', label: 'Look at the Bottom-Left Corner Dot', shortLabel: 'Bottom-Left', posClass: 'bottom-5 left-5' },
  { id: 'bottom_center', label: 'Look at the Bottom-Centre Dot', shortLabel: 'Bottom-Centre', posClass: 'bottom-5 left-1/2 -translate-x-1/2' },
  { id: 'bottom_right', label: 'Look at the Bottom-Right Corner Dot', shortLabel: 'Bottom-Right', posClass: 'bottom-5 right-5' }
];

export default function PreInterviewVerification({
  roomData,
  candidateName = '',
  onVerificationComplete,
  onCancel
}) {
  const roomCode = roomData?.roomCode || 'default';
  const participantId = candidateName || roomData?.userName || 'candidate';
  const enabledList = Array.isArray(roomData?.enabledAnalyses) ? roomData.enabledAnalyses : ['eye', 'voice'];
  const needEye = enabledList.includes('eye');
  const needVoice = enabledList.includes('voice');

  // 'consent' | 'eye' | 'eye-complete' | 'voice' | 'complete'
  const [stage, setStage] = useState('consent');
  const [consentChecked, setConsentChecked] = useState(false);

  // Shared single MediaStream (reused seamlessly into CallScreen -> useWebRTC without duplicate getUserMedia)
  const [mediaStream, setMediaStream] = useState(null);
  const [mediaError, setMediaError] = useState('');
  const [isAcquiringMedia, setIsAcquiringMedia] = useState(false);

  // Eye Calibration & Eye Zoom Tracking state
  const [eyeStepIndex, setEyeStepIndex] = useState(0);
  const [completedEyeDirs, setCompletedEyeDirs] = useState([]);
  const [eyeFeedback, setEyeFeedback] = useState('');
  const [eyeRetryNotice, setEyeRetryNotice] = useState('');
  const [isCheckingEye, setIsCheckingEye] = useState(false);
  const [dotVisible, setDotVisible] = useState(true);
  const [eyeDetected, setEyeDetected] = useState(false);

  // Voice Baseline state
  const [voiceRecordingState, setVoiceRecordingState] = useState('idle'); // 'idle' | 'recording' | 'analyzing' | 'recorded' | 'retry'
  const [voiceFeedback, setVoiceFeedback] = useState('');
  const [voiceLevelPct, setVoiceLevelPct] = useState(0);
  const [recordSeconds, setRecordSeconds] = useState(0);

  const videoRef = useRef(null);
  const canvasRef = useRef(null);
  const overlayCanvasRef = useRef(null);
  const eyeTrackingRef = useRef(null);
  const smoothEyeBoxRef = useRef({ x: 0.28, y: 0.26, width: 0.44, height: 0.20 });
  const settleUntilRef = useRef(0);
  const stepAdvanceTimerRef = useRef(null);
  const streamRef = useRef(null);
  const completedCleanlyRef = useRef(false);
  const isEyeBusyRef = useRef(false);
  const eyeFrameBatchRef = useRef([]);

  const audioCtxRef = useRef(null);
  const audioChunksRef = useRef([]);
  const isRecordingVoiceRef = useRef(false);
  const voiceTimerRef = useRef(null);

  const voiceSentence = buildVoicePromptSentence(candidateName || roomData?.userName);

  const stopAudioCapture = useCallback(() => {
    isRecordingVoiceRef.current = false;
    if (voiceTimerRef.current) {
      clearInterval(voiceTimerRef.current);
      voiceTimerRef.current = null;
    }
    if (audioCtxRef.current) {
      try { audioCtxRef.current.close(); } catch (_) {}
      audioCtxRef.current = null;
    }
  }, []);

  // Cleanup ONLY if verification was aborted before entering the video call
  useEffect(() => {
    return () => {
      if (stepAdvanceTimerRef.current) {
        clearTimeout(stepAdvanceTimerRef.current);
        stepAdvanceTimerRef.current = null;
      }
      stopAudioCapture();
      if (!completedCleanlyRef.current && streamRef.current) {
        streamRef.current.getTracks().forEach((t) => {
          try { t.stop(); } catch (_) {}
        });
        streamRef.current = null;
      }
    };
  }, [stopAudioCapture]);

  // Attach shared live webcam stream to visible preview whenever stream/stage changes
  useEffect(() => {
    if (videoRef.current && mediaStream) {
      videoRef.current.srcObject = mediaStream;
      videoRef.current.play().catch(() => {});
    }
  }, [mediaStream, stage]);

  const handleCancelAll = async () => {
    completedCleanlyRef.current = false;
    stopAudioCapture();
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => {
        try { t.stop(); } catch (_) {}
      });
      streamRef.current = null;
    }
    setMediaStream(null);
    await Promise.all([
      resetEyeCalibration(roomCode, participantId),
      resetVoiceBaseline(roomCode, participantId)
    ]);
    if (onCancel) onCancel();
  };

  const acquireCameraAndMic = async () => {
    if (!consentChecked) return;
    setMediaError('');
    setIsAcquiringMedia(true);

    try {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        throw new Error('Browser camera and microphone API is unavailable.');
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

      const hasVideo = stream.getVideoTracks().some((t) => t.readyState === 'live');
      const hasAudio = stream.getAudioTracks().some((t) => t.readyState === 'live');
      if (!hasVideo || !hasAudio) {
        stream.getTracks().forEach((t) => t.stop());
        throw new Error('Both working camera and microphone devices are required for pre-interview verification.');
      }

      streamRef.current = stream;
      eyeTrackingRef.current = null;
      setEyeDetected(false);
      setDotVisible(true);
      setMediaStream(stream);
      setEyeStepIndex(0);
      setCompletedEyeDirs([]);
      setEyeRetryNotice('');
      setEyeFeedback('');
      setStage(needEye ? 'eye' : 'voice');
    } catch (err) {
      let friendly = err?.message || 'Unable to access camera or microphone.';
      if (err?.name === 'NotAllowedError' || err?.name === 'PermissionDeniedError') {
        friendly = 'Camera or microphone permission was denied. Please allow access in your browser and click Try Again.';
      } else if (err?.name === 'NotFoundError' || err?.name === 'DevicesNotFoundError') {
        friendly = 'No camera or microphone hardware was detected. Connect your devices and retry.';
      } else if (err?.name === 'NotReadableError' || err?.name === 'TrackStartError') {
        friendly = 'Your camera or microphone is currently busy in another application.';
      }
      setMediaError(friendly);
    } finally {
      setIsAcquiringMedia(false);
    }
  };

  // ── STAGE 1A: 60 FPS User Face + Crisp Rectangular Eye Box Landmark Overlay ──
  useEffect(() => {
    if (stage !== 'eye' || !mediaStream) return undefined;

    let rafId = null;

    const drawEyeOverlayLoop = () => {
      const vid = videoRef.current;
      const overlay = overlayCanvasRef.current;

      if (vid && vid.readyState >= 2 && vid.videoWidth > 0 && vid.videoHeight > 0 && overlay) {
        const vw = vid.videoWidth;
        const vh = vid.videoHeight;
        const track = eyeTrackingRef.current;

        if (track?.eye_region_box) {
          const tb = track.eye_region_box;
          const sb = smoothEyeBoxRef.current;
          const alpha = 0.40;
          sb.x = sb.x + alpha * (tb.x - sb.x);
          sb.y = sb.y + alpha * (tb.y - sb.y);
          sb.width = sb.width + alpha * (tb.width - sb.width);
          sb.height = sb.height + alpha * (tb.height - sb.height);
        }

        const box = smoothEyeBoxRef.current;
        const ow = overlay.clientWidth || 480;
        const oh = overlay.clientHeight || 270;
        if (overlay.width !== ow || overlay.height !== oh) {
          overlay.width = ow;
          overlay.height = oh;
        }
        const octx = overlay.getContext('2d');
        if (octx) {
          octx.clearRect(0, 0, ow, oh);
          const coverScale = Math.max(ow / vw, oh / vh);
          const dw = vw * coverScale;
          const dh = vh * coverScale;
          const dx = (ow - dw) * 0.5;
          const dy = (oh - dh) * 0.5;

          const rx = dx + box.x * dw;
          const ry = dy + box.y * dh;
          const rw = box.width * dw;
          const rh = box.height * dh;

          // Subtle focus vignette outside the rectangular eye detection frame
          octx.fillStyle = 'rgba(2, 6, 23, 0.22)';
          octx.fillRect(0, 0, ow, Math.max(0, ry));
          octx.fillRect(0, ry + rh, ow, Math.max(0, oh - (ry + rh)));

          // Rectangular eye detection box around both eyes
          octx.strokeStyle = track?.detected ? '#38bdf8' : '#94a3b8';
          octx.lineWidth = 2;
          octx.setLineDash(track?.detected ? [] : [5, 4]);
          octx.strokeRect(rx, ry, rw, rh);
          octx.setLineDash([]);

          // Sharp cyan corner brackets on rectangular eye box
          const tick = Math.min(14, Math.max(7, Math.min(rw, rh) * 0.28));
          octx.strokeStyle = track?.detected ? '#22d3ee' : '#cbd5e1';
          octx.lineWidth = 3;
          const corners = [
            [rx, ry, tick, 0, 0, tick],
            [rx + rw, ry, -tick, 0, 0, tick],
            [rx, ry + rh, tick, 0, 0, -tick],
            [rx + rw, ry + rh, -tick, 0, 0, -tick]
          ];
          corners.forEach(([cx, cy, hx, hy, vx, vy]) => {
            octx.beginPath();
            octx.moveTo(cx + hx, cy + hy);
            octx.lineTo(cx, cy);
            octx.lineTo(cx + vx, cy + vy);
            octx.stroke();
          });

          // Draw real-time eye contours and iris markers directly inside the eye box
          if (track?.detected) {
            const mapX = (nx) => dx + nx * dw;
            const mapY = (ny) => dy + ny * dh;

            [track.right_eye_contour, track.left_eye_contour].forEach((contour) => {
              if (!Array.isArray(contour) || contour.length < 3) return;
              octx.beginPath();
              contour.forEach((pt, i) => {
                const px = mapX(pt.x);
                const py = mapY(pt.y);
                if (i === 0) octx.moveTo(px, py);
                else octx.lineTo(px, py);
              });
              octx.closePath();
              octx.strokeStyle = 'rgba(56, 189, 248, 0.85)';
              octx.lineWidth = 1.4;
              octx.stroke();
            });

            [track.right_iris, track.left_iris].forEach((iris) => {
              if (!iris) return;
              const ix = mapX(iris.x);
              const iy = mapY(iris.y);
              octx.beginPath();
              octx.arc(ix, iy, 5.5, 0, Math.PI * 2);
              octx.strokeStyle = '#22d3ee';
              octx.lineWidth = 1.8;
              octx.stroke();

              octx.beginPath();
              octx.arc(ix, iy, 2.1, 0, Math.PI * 2);
              octx.fillStyle = '#34d399';
              octx.fill();
            });
          }
        }
      }

      rafId = requestAnimationFrame(drawEyeOverlayLoop);
    };

    rafId = requestAnimationFrame(drawEyeOverlayLoop);
    return () => {
      if (rafId !== null) cancelAnimationFrame(rafId);
    };
  }, [stage, mediaStream]);

  // ── STAGE 1B: Fast One-Look 9-Point Blinking Dot Eye Calibration Loop ───────────
  useEffect(() => {
    if (stage !== 'eye' || !mediaStream) return undefined;

    eyeFrameBatchRef.current = [];
    isEyeBusyRef.current = false;
    settleUntilRef.current = Date.now() + 200;
    setDotVisible(true);
    const currentTarget = EYE_CALIBRATION_STEPS[eyeStepIndex]?.id || 'top_left';

    const intervalId = setInterval(async () => {
      if (isEyeBusyRef.current || Date.now() < settleUntilRef.current) return;
      const vid = videoRef.current;
      const cvs = canvasRef.current;
      if (!vid || !cvs || vid.readyState < 2 || vid.videoWidth === 0) return;

      const videoTrack = mediaStream.getVideoTracks()[0];
      if (!videoTrack || videoTrack.readyState !== 'live') {
        setEyeRetryNotice('Camera feed interrupted. Please check your webcam connection.');
        return;
      }

      const ctx = cvs.getContext('2d');
      if (!ctx) return;
      cvs.width = 224;
      cvs.height = 168;
      ctx.drawImage(vid, 0, 0, 224, 168);
      const frameBase64 = cvs.toDataURL('image/jpeg', 0.65);

      eyeFrameBatchRef.current.push({
        timestamp_ms: Date.now(),
        frame_base64: frameBase64
      });

      if (eyeFrameBatchRef.current.length < 2) return;

      const batch = eyeFrameBatchRef.current.splice(0, eyeFrameBatchRef.current.length);
      isEyeBusyRef.current = true;
      setIsCheckingEye(true);

      try {
        const res = await verifyEyeCalibrationStep({
          session_id: roomCode,
          participant_id: participantId,
          target_direction: currentTarget,
          mirrored: true,
          frames: batch
        });

        if (res.success && res.data) {
          const d = res.data;
          if (d.eye_tracking) {
            eyeTrackingRef.current = d.eye_tracking;
            setEyeDetected(Boolean(d.eye_tracking.detected));
          }
          if (Array.isArray(d.completed_directions)) {
            setCompletedEyeDirs(d.completed_directions);
          }

          if (d.verified) {
            setEyeRetryNotice('');
            setEyeFeedback(d.message || `${currentTarget.replace('_', ' ')} verified`);
            setDotVisible(false);
            if (stepAdvanceTimerRef.current) clearTimeout(stepAdvanceTimerRef.current);
            stepAdvanceTimerRef.current = setTimeout(() => {
              if (d.all_completed || eyeStepIndex >= EYE_CALIBRATION_STEPS.length - 1) {
                setStage('eye-complete');
              } else {
                setEyeStepIndex((prev) => Math.min(EYE_CALIBRATION_STEPS.length - 1, prev + 1));
              }
            }, 120);
          } else {
            setEyeRetryNotice(d.message || 'Look directly at the blinking dot until it disappears.');
          }
        } else {
          setEyeRetryNotice('Eye calibration service temporarily unavailable. Retrying...');
        }
      } catch {
        setEyeRetryNotice('Network check failed while validating eye movement. Retrying...');
      } finally {
        isEyeBusyRef.current = false;
        setIsCheckingEye(false);
      }
    }, 100);

    return () => {
      clearInterval(intervalId);
      isEyeBusyRef.current = false;
      if (stepAdvanceTimerRef.current) {
        clearTimeout(stepAdvanceTimerRef.current);
        stepAdvanceTimerRef.current = null;
      }
    };
  }, [eyeStepIndex, mediaStream, participantId, roomCode, stage]);

  // Brief celebration screen ("Eye Calibration Completed Successfully.") -> advance to Voice Verification or Call
  useEffect(() => {
    if (stage !== 'eye-complete') return undefined;
    const t = setTimeout(() => {
      if (needVoice) {
        setStage('voice');
      } else {
        setStage('complete');
        completedCleanlyRef.current = true;
        if (onVerificationComplete && streamRef.current) {
          onVerificationComplete(streamRef.current);
        }
      }
    }, 1100);
    return () => clearTimeout(t);
  }, [needVoice, onVerificationComplete, stage]);

  // ── STAGE 2: Voice Baseline Capture & Encoding (reuses local audio track) ─────
  const submitRecordedVoice = useCallback(async (chunksSnapshot, sampleRateHz) => {
    stopAudioCapture();
    setVoiceRecordingState('analyzing');
    setVoiceFeedback('Analyzing vocal characteristics & speaker embedding...');

    const merged = mergeFloat32Chunks(chunksSnapshot);
    if (merged.length < sampleRateHz * 1.2) {
      setVoiceRecordingState('retry');
      setVoiceFeedback('Recording was too short. Please read the entire sentence clearly.');
      return;
    }

    const b64 = encodeFloat32PcmToBase64(merged);
    const res = await enrollVoiceBaseline({
      session_id: roomCode,
      participant_id: participantId,
      candidate_name: candidateName || roomData?.userName || participantId,
      sample_rate: sampleRateHz,
      pcm_f32_base64: b64
    });

    if (res.success && res.data?.baseline_recorded) {
      setVoiceRecordingState('recorded');
      setVoiceFeedback('Voice Baseline Successfully Recorded');
      setStage('complete');
      completedCleanlyRef.current = true;
      setTimeout(() => {
        if (onVerificationComplete && streamRef.current) {
          onVerificationComplete(streamRef.current);
        }
      }, 1100);
    } else {
      setVoiceRecordingState('retry');
      setVoiceFeedback(
        res.data?.message ||
          res.error ||
          'Unable to establish a clear voice baseline. Please read the sentence clearly and retry.'
      );
    }
  }, [candidateName, onVerificationComplete, participantId, roomCode, roomData?.userName, stopAudioCapture]);

  const startVoiceRecording = () => {
    if (!streamRef.current) return;
    const audioTrack = streamRef.current.getAudioTracks()[0];
    if (!audioTrack || audioTrack.readyState !== 'live') {
      setVoiceRecordingState('retry');
      setVoiceFeedback('Microphone is unavailable or disconnected. Please check your microphone.');
      return;
    }

    stopAudioCapture();
    audioChunksRef.current = [];
    setVoiceFeedback('');
    setRecordSeconds(0);
    setVoiceRecordingState('recording');
    isRecordingVoiceRef.current = true;

    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      const ctx = new AudioCtx();
      audioCtxRef.current = ctx;
      const source = ctx.createMediaStreamSource(streamRef.current);
      const processor = ctx.createScriptProcessor(4096, 1, 1);

      processor.onaudioprocess = (ev) => {
        if (!isRecordingVoiceRef.current) return;
        const input = ev.inputBuffer.getChannelData(0);
        const copy = new Float32Array(input.length);
        copy.set(input);
        audioChunksRef.current.push(copy);
        const rms = computeAudioRms(copy);
        setVoiceLevelPct(Math.min(100, Math.round(rms * 420)));
      };

      // Connect through muted GainNode to prevent loudspeaker feedback
      const zeroGain = ctx.createGain();
      zeroGain.gain.value = 0;
      source.connect(processor);
      processor.connect(zeroGain);
      zeroGain.connect(ctx.destination);

      const sr = ctx.sampleRate || 16000;
      let elapsed = 0;
      voiceTimerRef.current = setInterval(() => {
        elapsed += 0.25;
        setRecordSeconds(elapsed);
        if (elapsed >= 4.5) {
          const snapshot = [...audioChunksRef.current];
          submitRecordedVoice(snapshot, sr);
        }
      }, 250);
    } catch {
      setVoiceRecordingState('retry');
      setVoiceFeedback('Microphone audio capture failed in this browser.');
    }
  };

  const stopAndSubmitVoiceEarly = () => {
    const sr = audioCtxRef.current?.sampleRate || 16000;
    const snapshot = [...audioChunksRef.current];
    submitRecordedVoice(snapshot, sr);
  };

  const activeStep = EYE_CALIBRATION_STEPS[eyeStepIndex] || EYE_CALIBRATION_STEPS[0];

  return (
    <div className="min-h-screen flex-1 bg-slate-950 text-white flex items-center justify-center p-4 sm:p-6">
      <div className="w-full max-w-3xl bg-slate-900 border border-slate-800 rounded-3xl shadow-2xl overflow-hidden">
        {/* Top Bar */}
        <div className="px-6 py-4 bg-slate-950/70 border-b border-slate-800 flex items-center justify-between">
          <div className="flex items-center space-x-3">
            <div className="w-9 h-9 rounded-xl bg-deepsea-800 border border-sky-500/40 flex items-center justify-center text-sky-400">
              <ShieldCheck className="w-5 h-5" />
            </div>
            <div>
              <p className="text-xs font-bold uppercase tracking-wider text-sky-400">
                Pre-Interview Security Check
              </p>
              <p className="text-xs text-slate-400">
                Room <span className="font-mono font-bold text-slate-200">{roomCode}</span>
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={handleCancelAll}
            className="inline-flex items-center space-x-1.5 px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs font-semibold text-slate-300 transition-colors cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
            <span>Leave</span>
          </button>
        </div>

        {/* Body */}
        <div className="p-6 sm:p-8 space-y-6">
          {/* STAGE 0: Consent & Media Device Acquisition */}
          {stage === 'consent' && (
            <div className="space-y-6">
              <div className="space-y-2 text-center">
                <h1 className="text-2xl sm:text-3xl font-extrabold text-white">
                  Pre-Interview Verification Required
                </h1>
                <p className="text-sm text-slate-300 max-w-xl mx-auto leading-relaxed">
                  {needEye && needVoice
                    ? 'Before joining your live video interview, PulseGuard AI performs two quick checks: a 9-point eye calibration and a voice baseline recording.'
                    : needEye
                    ? 'Before joining your live video interview, PulseGuard AI performs a quick 9-point eye calibration.'
                    : 'Before joining your live video interview, PulseGuard AI performs a quick voice baseline recording.'}
                </p>
              </div>

              <div className={`grid grid-cols-1 ${needEye && needVoice ? 'sm:grid-cols-2' : ''} gap-4`}>
                {needEye && (
                  <div className="p-4 rounded-2xl bg-slate-950/80 border border-slate-800 space-y-1.5">
                    <div className="flex items-center space-x-2 text-sky-400 font-bold text-sm">
                      <Eye className="w-4 h-4" />
                      <span>Eye Movement Verification</span>
                    </div>
                    <p className="text-xs text-slate-400 leading-relaxed">
                      Look at the blinking calibration dots while the rectangular eye box locks onto your screen viewing boundaries.
                    </p>
                  </div>
                )}

                {needVoice && (
                  <div className="p-4 rounded-2xl bg-slate-950/80 border border-slate-800 space-y-1.5">
                    <div className="flex items-center space-x-2 text-emerald-400 font-bold text-sm">
                      <Mic className="w-4 h-4" />
                      <span>Voice Verification</span>
                    </div>
                    <p className="text-xs text-slate-400 leading-relaxed">
                      Read one short sentence aloud to create a temporary voiceprint solely for this interview session.
                    </p>
                  </div>
                )}
              </div>

              <label className="flex items-start space-x-3 p-4 rounded-2xl bg-slate-950/60 border border-slate-800 cursor-pointer">
                <input
                  type="checkbox"
                  checked={consentChecked}
                  onChange={(e) => setConsentChecked(e.target.checked)}
                  className="mt-0.5 w-4 h-4 rounded border-slate-600 accent-sky-500 cursor-pointer"
                />
                <span className="text-xs text-slate-300 leading-relaxed">
                  I consent to webcam facial landmark calibration and microphone voice-baseline processing for this meeting. Temporary biometric templates remain isolated to this session and are deleted when the call ends.
                </span>
              </label>

              {mediaError && (
                <div className="p-4 rounded-2xl bg-rose-950/60 border border-rose-500/40 flex items-start space-x-3">
                  <AlertCircle className="w-5 h-5 text-rose-400 shrink-0 mt-0.5" />
                  <div className="space-y-1 text-xs text-rose-200">
                    <p className="font-bold">Camera / Microphone Access Needed</p>
                    <p>{mediaError}</p>
                  </div>
                </div>
              )}

              <div className="flex flex-col sm:flex-row gap-3 justify-end">
                <button
                  type="button"
                  onClick={acquireCameraAndMic}
                  disabled={!consentChecked || isAcquiringMedia}
                  className="px-6 py-3 rounded-xl bg-sky-500 hover:bg-sky-400 text-slate-950 font-extrabold text-sm flex items-center justify-center space-x-2 shadow-lg shadow-sky-500/20 disabled:opacity-40 cursor-pointer transition-all"
                >
                  {isAcquiringMedia ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      <span>Enabling Camera & Microphone...</span>
                    </>
                  ) : (
                    <>
                      <Video className="w-4 h-4" />
                      <span>
                        {mediaError ? 'Try Again' : needEye ? 'Continue to Eye Verification' : 'Continue to Voice Verification'}
                      </span>
                    </>
                  )}
                </button>
              </div>
            </div>
          )}

          {/* STAGE 1: Streamlined User Face + Rectangular Eye Box + 9-Point Blinking Dots */}
          {(stage === 'eye' || stage === 'eye-complete') && (
            <div className="space-y-4">
              {/* Viewport-wide Sequential Blinking Calibration Dot (one dot at a time) */}
              {stage === 'eye' && dotVisible && (
                <div
                  data-testid={`calibration-dot-${activeStep.id}`}
                  className={`fixed ${activeStep.posClass} z-50 pointer-events-none flex flex-col items-center`}
                >
                  <div className="relative flex items-center justify-center w-9 h-9">
                    <span className="absolute inset-0 rounded-full bg-sky-400/50 animate-ping" />
                    <span className="relative w-5 h-5 rounded-full bg-sky-400 border-2 border-white shadow-[0_0_20px_rgba(56,189,248,0.95)]" />
                  </div>
                </div>
              )}

              <div className="text-center space-y-1">
                <h1 className="text-2xl font-extrabold text-white">Eye Movement Verification</h1>
                <p className="text-sm text-slate-300">
                  Look directly at each blinking dot on screen until it disappears.
                </p>
              </div>

              {/* Clean Centered User Face Feed with Crisp Rectangular Eye Detection Box */}
              <div className="relative w-full max-w-lg mx-auto aspect-video rounded-2xl overflow-hidden bg-black border-2 border-slate-700 shadow-2xl">
                <div className="relative w-full h-full mirror-video">
                  <video
                    ref={videoRef}
                    autoPlay
                    playsInline
                    muted
                    className="w-full h-full object-cover"
                  />
                  <canvas
                    ref={overlayCanvasRef}
                    className="absolute inset-0 w-full h-full pointer-events-none"
                  />
                </div>
                <div className="absolute top-3 left-3 px-2.5 py-1 rounded-lg bg-slate-950/85 border border-slate-700/80 text-[10px] font-bold tracking-wider uppercase flex items-center space-x-1.5">
                  <span className={`w-2 h-2 rounded-full ${eyeDetected ? 'bg-emerald-400 animate-pulse' : 'bg-amber-400'}`} />
                  <span className="text-slate-200">{eyeDetected ? 'Eye Box Locked' : 'Locating Eyes'}</span>
                </div>
                <div className="absolute top-3 right-3 px-2.5 py-1 rounded-lg bg-slate-950/85 border border-slate-700/80 text-[10px] font-bold text-sky-300">
                  {completedEyeDirs.length} / {EYE_CALIBRATION_STEPS.length}
                </div>
              </div>

              {/* Instruction / Verification Feedback */}
              {stage === 'eye-complete' ? (
                <div className="p-4 rounded-2xl bg-emerald-950/70 border border-emerald-500/50 text-emerald-200 flex items-center justify-center space-x-2.5 text-sm font-bold">
                  <CheckCircle2 className="w-5 h-5 text-emerald-400" />
                  <span>Eye Calibration Completed Successfully.</span>
                </div>
              ) : (
                <div className="text-center space-y-1.5">
                  <p className="text-base font-bold text-sky-300 flex items-center justify-center space-x-2">
                    {isCheckingEye && <Loader2 className="w-4 h-4 animate-spin text-sky-400" />}
                    <span>Point ({eyeStepIndex + 1}/{EYE_CALIBRATION_STEPS.length}): {activeStep.label}</span>
                  </p>
                  {eyeRetryNotice ? (
                    <p className="text-xs text-amber-300 bg-amber-950/50 border border-amber-500/30 rounded-xl px-3.5 py-1.5 inline-block">
                      {eyeRetryNotice}
                    </p>
                  ) : eyeFeedback ? (
                    <p className="text-xs text-emerald-300">{eyeFeedback}</p>
                  ) : (
                    <p className="text-xs text-slate-400">
                      Keep your eyes inside the glowing box and look directly at the dot.
                    </p>
                  )}
                </div>
              )}
            </div>
          )}

          {/* STAGE 2: Voice Baseline Verification */}
          {(stage === 'voice' || stage === 'complete') && (
            <div className="space-y-6">
              <div className="text-center space-y-1.5">
                <h1 className="text-2xl font-extrabold text-white">Voice Verification</h1>
                <p className="text-sm text-slate-300">
                  Please read the following sentence clearly into your microphone to establish your session voice baseline.
                </p>
              </div>

              {/* Required Sentence Card */}
              <div className="p-5 sm:p-6 rounded-2xl bg-slate-950 border border-sky-500/40 text-center space-y-3 shadow-inner">
                <span className="text-[11px] font-bold uppercase tracking-wider text-sky-400">
                  Read Aloud Sentence
                </span>
                <p className="text-base sm:text-lg font-semibold text-white leading-relaxed">
                  &ldquo;{voiceSentence}&rdquo;
                </p>
              </div>

              {/* Live Mic Level Meter */}
              <div className="space-y-1.5 max-w-md mx-auto">
                <div className="flex items-center justify-between text-xs text-slate-400">
                  <span className="flex items-center space-x-1.5">
                    <Mic className={`w-3.5 h-3.5 ${voiceRecordingState === 'recording' ? 'text-rose-400 animate-pulse' : 'text-sky-400'}`} />
                    <span>
                      {voiceRecordingState === 'recording'
                        ? `Recording (${recordSeconds.toFixed(1)}s / 4.5s)...`
                        : 'Microphone Input Level'}
                    </span>
                  </span>
                  <span>{voiceRecordingState === 'recording' ? 'Listening' : 'Ready'}</span>
                </div>
                <div className="w-full h-2.5 rounded-full bg-slate-950 border border-slate-800 overflow-hidden">
                  <div
                    className="h-full bg-gradient-to-r from-sky-500 to-emerald-400 transition-all duration-100"
                    style={{ width: `${voiceRecordingState === 'recording' ? Math.max(6, voiceLevelPct) : 0}%` }}
                  />
                </div>
              </div>

              {/* Status Feedback */}
              {voiceRecordingState === 'recorded' || stage === 'complete' ? (
                <div className="p-4 rounded-2xl bg-emerald-950/70 border border-emerald-500/50 text-emerald-200 flex items-center justify-center space-x-2.5 text-sm font-bold">
                  <CheckCircle2 className="w-5 h-5 text-emerald-400" />
                  <span>Voice Baseline Successfully Recorded</span>
                </div>
              ) : (
                <>
                  {voiceFeedback && (
                    <div className={`p-3.5 rounded-xl border text-xs text-center ${
                      voiceRecordingState === 'retry'
                        ? 'bg-amber-950/60 border-amber-500/40 text-amber-200'
                        : 'bg-slate-950 border-slate-800 text-sky-300'
                    }`}>
                      {voiceFeedback}
                    </div>
                  )}

                  <div className="flex flex-wrap items-center justify-center gap-3">
                    {voiceRecordingState !== 'recording' && voiceRecordingState !== 'analyzing' && (
                      <button
                        type="button"
                        onClick={startVoiceRecording}
                        className="px-6 py-3 rounded-xl bg-sky-500 hover:bg-sky-400 text-slate-950 font-extrabold text-sm flex items-center space-x-2 shadow-lg shadow-sky-500/20 cursor-pointer transition-all"
                      >
                        {voiceRecordingState === 'retry' ? <RefreshCw className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
                        <span>{voiceRecordingState === 'retry' ? 'Retry Voice Recording' : 'Start Voice Recording'}</span>
                      </button>
                    )}

                    {voiceRecordingState === 'recording' && (
                      <button
                        type="button"
                        onClick={stopAndSubmitVoiceEarly}
                        disabled={recordSeconds < 2.2}
                        className="px-6 py-3 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-extrabold text-sm flex items-center space-x-2 disabled:opacity-40 cursor-pointer transition-all"
                      >
                        <CheckCircle2 className="w-4 h-4" />
                        <span>Verify Recorded Voice</span>
                      </button>
                    )}

                    {voiceRecordingState === 'analyzing' && (
                      <div className="inline-flex items-center space-x-2 px-5 py-3 rounded-xl bg-slate-800 text-sky-300 text-sm font-semibold">
                        <Loader2 className="w-4 h-4 animate-spin" />
                        <span>Recording Speaker Baseline...</span>
                      </div>
                    )}
                  </div>
                </>
              )}
            </div>
          )}

          {/* Hidden canvas for webcam frame extraction */}
          <canvas ref={canvasRef} style={{ display: 'none' }} aria-hidden="true" />
        </div>
      </div>
    </div>
  );
}
