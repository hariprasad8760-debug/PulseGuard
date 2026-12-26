import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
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
  enrollVoiceBaseline,
  resetVoiceBaseline
} from '../services/api';
import {
  buildVoicePromptSentence,
  computeAudioRms,
  encodeFloat32PcmToBase64,
  mergeFloat32Chunks
} from '../utils/audioPcm';

export default function PreInterviewVerification({
  roomData,
  candidateName = '',
  onVerificationComplete,
  onCancel
}) {
  const roomCode = roomData?.roomCode || 'default';
  const resolvedCandidateName = roomData?.userName || candidateName || 'Candidate';
  const participantId =
    roomData?.participantId ||
    roomData?.clientSessionId ||
    resolvedCandidateName ||
    'candidate';

  // 'consent' | 'voice' | 'complete'
  const [stage, setStage] = useState('consent');
  const [consentChecked, setConsentChecked] = useState(false);

  // Shared single MediaStream (reused seamlessly into CallScreen -> useWebRTC without duplicate getUserMedia)
  const [mediaStream, setMediaStream] = useState(null);
  const [mediaError, setMediaError] = useState('');
  const [isAcquiringMedia, setIsAcquiringMedia] = useState(false);

  // Voice Baseline state
  const [voiceRecordingState, setVoiceRecordingState] = useState('idle'); // 'idle' | 'recording' | 'analyzing' | 'recorded' | 'retry'
  const [voiceFeedback, setVoiceFeedback] = useState('');
  const [voiceLevelPct, setVoiceLevelPct] = useState(0);
  const [recordSeconds, setRecordSeconds] = useState(0);
  const [activeVoiceSeconds, setActiveVoiceSeconds] = useState(0);
  const [voiceAnalysisResult, setVoiceAnalysisResult] = useState(null);

  const streamRef = useRef(null);
  const completedCleanlyRef = useRef(false);

  const audioCtxRef = useRef(null);
  const audioChunksRef = useRef([]);
  const isRecordingVoiceRef = useRef(false);
  const voiceTimerRef = useRef(null);
  const enterCallTimerRef = useRef(null);
  const activeVoiceSecRef = useRef(0);

  const voiceSentence = buildVoicePromptSentence(resolvedCandidateName);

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

  const clearEnterCallTimer = useCallback(() => {
    if (enterCallTimerRef.current) {
      clearTimeout(enterCallTimerRef.current);
      enterCallTimerRef.current = null;
    }
  }, []);

  // Cleanup ONLY if verification was aborted before entering the video call
  useEffect(() => {
    return () => {
      clearEnterCallTimer();
      stopAudioCapture();
      if (!completedCleanlyRef.current && streamRef.current) {
        streamRef.current.getTracks().forEach((t) => {
          try { t.stop(); } catch (_) {}
        });
        streamRef.current = null;
      }
    };
  }, [clearEnterCallTimer, stopAudioCapture]);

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
    await resetVoiceBaseline(roomCode, participantId);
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
      setMediaStream(stream);
      setStage('voice');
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

  // ── Voice Baseline Capture & Encoding (reuses local audio track) ─────
  const proceedToCallNow = useCallback(() => {
    clearEnterCallTimer();
    completedCleanlyRef.current = true;
    if (onVerificationComplete && streamRef.current) {
      onVerificationComplete(streamRef.current);
    }
  }, [clearEnterCallTimer, onVerificationComplete]);

  const submitRecordedVoice = useCallback(async (chunksSnapshot, sampleRateHz) => {
    stopAudioCapture();
    clearEnterCallTimer();
    setVoiceRecordingState('analyzing');
    setVoiceFeedback('Extracting vocal clarity, pitch profile & 256-dim speaker baseline...');

    const merged = mergeFloat32Chunks(chunksSnapshot);
    if (merged.length < sampleRateHz * 1.2) {
      setVoiceRecordingState('retry');
      setVoiceAnalysisResult(null);
      setVoiceFeedback('Recording was too short. Please read the entire sentence clearly.');
      return;
    }

    const b64 = encodeFloat32PcmToBase64(merged);
    const res = await enrollVoiceBaseline({
      session_id: roomCode,
      participant_id: participantId,
      candidate_name: resolvedCandidateName,
      sample_rate: sampleRateHz,
      pcm_f32_base64: b64
    });

    if (res.success && res.data) {
      setVoiceAnalysisResult(res.data);
    }

    if (res.success && res.data?.baseline_recorded) {
      setVoiceRecordingState('recorded');
      setVoiceFeedback('Voice Baseline Successfully Recorded');
      setStage('complete');
      completedCleanlyRef.current = true;
      enterCallTimerRef.current = setTimeout(() => {
        if (onVerificationComplete && streamRef.current) {
          onVerificationComplete(streamRef.current);
        }
      }, 2200);
    } else if (res.data?.status === 'error') {
      setVoiceRecordingState('unavailable');
      setVoiceFeedback(
        res.data?.message ||
          'Speaker verification model is unavailable on this server. You can retry or continue to the call.'
      );
    } else {
      setVoiceRecordingState('retry');
      setVoiceFeedback(
        res.data?.message ||
          res.error ||
          'Unable to establish a clear voice baseline. Please read the sentence clearly and retry.'
      );
    }
  }, [clearEnterCallTimer, onVerificationComplete, participantId, resolvedCandidateName, roomCode, stopAudioCapture]);

  const startVoiceRecording = () => {
    if (!streamRef.current) return;
    const audioTrack = streamRef.current.getAudioTracks()[0];
    if (!audioTrack || audioTrack.readyState !== 'live') {
      setVoiceRecordingState('retry');
      setVoiceFeedback('Microphone is unavailable or disconnected. Please check your microphone.');
      return;
    }

    clearEnterCallTimer();
    stopAudioCapture();
    completedCleanlyRef.current = false;
    setStage('voice');
    audioChunksRef.current = [];
    activeVoiceSecRef.current = 0;
    setVoiceAnalysisResult(null);
    setVoiceFeedback('');
    setRecordSeconds(0);
    setActiveVoiceSeconds(0);
    setVoiceRecordingState('recording');
    isRecordingVoiceRef.current = true;

    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      const ctx = new AudioCtx();
      if (ctx.state === 'suspended') {
        ctx.resume().catch(() => {});
      }
      audioCtxRef.current = ctx;
      const source = ctx.createMediaStreamSource(streamRef.current);
      const processor = ctx.createScriptProcessor(4096, 1, 1);
      const sr = ctx.sampleRate || 16000;

      processor.onaudioprocess = (ev) => {
        if (!isRecordingVoiceRef.current) return;
        const input = ev.inputBuffer.getChannelData(0);
        const copy = new Float32Array(input.length);
        copy.set(input);
        audioChunksRef.current.push(copy);
        const rms = computeAudioRms(copy);
        if (rms >= 0.012) {
          activeVoiceSecRef.current += copy.length / sr;
          setActiveVoiceSeconds(Number(activeVoiceSecRef.current.toFixed(1)));
        }
        setVoiceLevelPct(Math.min(100, Math.round(rms * 420)));
      };

      // Connect through muted GainNode to prevent loudspeaker feedback
      const zeroGain = ctx.createGain();
      zeroGain.gain.value = 0;
      source.connect(processor);
      processor.connect(zeroGain);
      zeroGain.connect(ctx.destination);

      let elapsed = 0;
      voiceTimerRef.current = setInterval(() => {
        elapsed += 0.25;
        setRecordSeconds(elapsed);
        if (elapsed >= 5.5) {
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
                  Before joining your live video interview, PulseGuard AI performs a quick voice baseline recording.
                </p>
              </div>

              <div className="grid grid-cols-1 gap-4">
                <div className="p-4 rounded-2xl bg-slate-950/80 border border-slate-800 space-y-1.5">
                  <div className="flex items-center space-x-2 text-emerald-400 font-bold text-sm">
                    <Mic className="w-4 h-4" />
                    <span>Voice Verification</span>
                  </div>
                  <p className="text-xs text-slate-400 leading-relaxed">
                    Read one short sentence aloud to create a temporary voiceprint solely for this interview session.
                  </p>
                </div>
              </div>

              <label className="flex items-start space-x-3 p-4 rounded-2xl bg-slate-950/60 border border-slate-800 cursor-pointer">
                <input
                  type="checkbox"
                  checked={consentChecked}
                  onChange={(e) => setConsentChecked(e.target.checked)}
                  className="mt-0.5 w-4 h-4 rounded border-slate-600 accent-sky-500 cursor-pointer"
                />
                <span className="text-xs text-slate-300 leading-relaxed">
                  I consent to microphone voice-baseline processing for this meeting. Temporary voice templates remain isolated to this session and are deleted when the call ends.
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
                        {mediaError ? 'Try Again' : 'Continue to Voice Verification'}
                      </span>
                    </>
                  )}
                </button>
              </div>
            </div>
          )}

          {/* Voice Baseline Verification */}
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
                        ? `Recording (${recordSeconds.toFixed(1)}s / 5.5s) · Speech: ${activeVoiceSeconds.toFixed(1)}s`
                        : 'Microphone Input Level'}
                    </span>
                  </span>
                  <span className={activeVoiceSeconds >= 1.6 ? 'text-emerald-400 font-semibold' : ''}>
                    {voiceRecordingState === 'recording'
                      ? (activeVoiceSeconds >= 1.6 ? 'Clear Speech Captured' : 'Speak Clearly...')
                      : voiceRecordingState === 'recorded'
                      ? 'Analyzed'
                      : 'Ready'}
                  </span>
                </div>
                <div className="w-full h-2.5 rounded-full bg-slate-950 border border-slate-800 overflow-hidden">
                  <div
                    className="h-full bg-gradient-to-r from-sky-500 to-emerald-400 transition-all duration-100"
                    style={{ width: `${voiceRecordingState === 'recording' ? Math.max(6, voiceLevelPct) : 0}%` }}
                  />
                </div>
              </div>

              {/* Acoustic Clarity Diagnostic Metrics Card */}
              {voiceAnalysisResult && (
                <div
                  data-testid="pre-voice-clarity-card"
                  className="max-w-xl mx-auto p-4 rounded-2xl bg-slate-950/90 border border-slate-800 space-y-3"
                >
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-bold uppercase tracking-wider text-sky-400">
                      Pre-Interview Voice Analysis
                    </span>
                    <span
                      className={`px-2.5 py-0.5 rounded-full font-bold ${
                        voiceAnalysisResult.baseline_recorded
                          ? 'bg-emerald-500/15 border border-emerald-500/40 text-emerald-300'
                          : 'bg-amber-500/15 border border-amber-500/40 text-amber-300'
                      }`}
                    >
                      {voiceAnalysisResult.clarity_label || 'Analyzed'} ({voiceAnalysisResult.clarity_score_pct ?? 0}%)
                    </span>
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-center">
                    <div className="p-2.5 rounded-xl bg-slate-900 border border-slate-800/80">
                      <div className="text-[10px] text-slate-400 uppercase font-semibold">Active Speech</div>
                      <div className="text-sm font-extrabold text-white mt-0.5">
                        {(voiceAnalysisResult.active_speech_seconds ?? 0).toFixed(2)}s
                      </div>
                    </div>
                    <div className="p-2.5 rounded-xl bg-slate-900 border border-slate-800/80">
                      <div className="text-[10px] text-slate-400 uppercase font-semibold">Signal Clarity (SNR)</div>
                      <div className="text-sm font-extrabold text-emerald-300 mt-0.5">
                        {(voiceAnalysisResult.snr_db ?? 0).toFixed(1)} dB
                      </div>
                    </div>
                    <div className="p-2.5 rounded-xl bg-slate-900 border border-slate-800/80">
                      <div className="text-[10px] text-slate-400 uppercase font-semibold">Vocal Pitch (F0)</div>
                      <div className="text-sm font-extrabold text-sky-300 mt-0.5">
                        {voiceAnalysisResult.estimated_pitch_hz
                          ? `${Math.round(voiceAnalysisResult.estimated_pitch_hz)} Hz`
                          : 'Captured'}
                      </div>
                    </div>
                    <div className="p-2.5 rounded-xl bg-slate-900 border border-slate-800/80">
                      <div className="text-[10px] text-slate-400 uppercase font-semibold">Voiceprint Dim</div>
                      <div className="text-sm font-extrabold text-white mt-0.5">
                        {voiceAnalysisResult.embedding_dim || 256}-D GE2E
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {/* Status Feedback */}
              {voiceRecordingState === 'recorded' || stage === 'complete' ? (
                <div className="space-y-3">
                  <div className="p-4 rounded-2xl bg-emerald-950/70 border border-emerald-500/50 text-emerald-200 flex items-center justify-center space-x-2.5 text-sm font-bold">
                    <CheckCircle2 className="w-5 h-5 text-emerald-400" />
                    <span>Voice Baseline Successfully Recorded — Entering Call...</span>
                  </div>
                  <div className="flex items-center justify-center gap-3">
                    <button
                      type="button"
                      onClick={startVoiceRecording}
                      className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-bold flex items-center space-x-1.5 cursor-pointer transition-colors"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                      <span>Re-record Voice</span>
                    </button>
                    <button
                      type="button"
                      onClick={proceedToCallNow}
                      className="px-5 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-extrabold flex items-center space-x-1.5 cursor-pointer transition-colors"
                    >
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      <span>Join Call Now</span>
                    </button>
                  </div>
                </div>
              ) : (
                <>
                  {voiceFeedback && (
                    <div className={`p-3.5 rounded-xl border text-xs text-center ${
                      voiceRecordingState === 'retry' || voiceRecordingState === 'unavailable'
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
                        {voiceRecordingState === 'retry' || voiceRecordingState === 'unavailable' ? (
                          <RefreshCw className="w-4 h-4" />
                        ) : (
                          <Mic className="w-4 h-4" />
                        )}
                        <span>
                          {voiceRecordingState === 'retry' || voiceRecordingState === 'unavailable'
                            ? 'Retry Voice Recording'
                            : 'Start Voice Recording'}
                        </span>
                      </button>
                    )}

                    {voiceRecordingState === 'unavailable' && (
                      <button
                        type="button"
                        onClick={() => {
                          setStage('complete');
                          completedCleanlyRef.current = true;
                          setTimeout(() => {
                            if (onVerificationComplete && streamRef.current) {
                              onVerificationComplete(streamRef.current);
                            }
                          }, 400);
                        }}
                        className="px-6 py-3 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-extrabold text-sm flex items-center space-x-2 shadow-lg shadow-amber-500/20 cursor-pointer transition-all"
                      >
                        <CheckCircle2 className="w-4 h-4" />
                        <span>Continue to Call</span>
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

        </div>
      </div>
    </div>
  );
}
