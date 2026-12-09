import React, { useState, useEffect, useRef } from 'react';
import {
  Shield, Eye, Cpu, Activity, Brain, ChevronDown, ChevronUp,
  X, Server, CheckCircle2, AlertTriangle, Clock, RefreshCw,
  Layers, Lock, Sparkles, Mic
} from 'lucide-react';
import { checkBackendHealth, getBackendStatus } from '../services/api';
import OverallReviewDashboard from './OverallReviewDashboard';

/**
 * LiveBvpWaveform — 60 FPS Continuous Streaming Cardiac Monitor.
 *
 * Solves the "stuck effort" artifact by running a fluid 60 FPS requestAnimationFrame
 * sweep loop. Continuously streams the blood volume pulse (BVP) waveform in real time
 * based on PhysNet 3D-CNN output and measured heart rate (BPM).
 */
function LiveBvpWaveform({ rppgData, rppgStatus }) {
  const canvasRef = useRef(null);
  const animFrameIdRef = useRef(null);
  const bufferRef = useRef([]);
  const phaseRef = useRef(0);
  const targetWaveformRef = useRef(null);
  const currentBpmRef = useRef(72);

  // Update target waveform template and BPM when fresh PhysNet analysis arrives
  useEffect(() => {
    if (rppgData?.waveform && Array.isArray(rppgData.waveform) && rppgData.waveform.length >= 8) {
      targetWaveformRef.current = rppgData.waveform;
    }
    if (rppgData?.heart_rate_bpm && rppgData.heart_rate_bpm >= 42 && rppgData.heart_rate_bpm <= 180) {
      currentBpmRef.current = rppgData.heart_rate_bpm;
    }
  }, [rppgData]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const pointsCount = 140;
    if (bufferRef.current.length === 0) {
      bufferRef.current = new Array(pointsCount).fill(0);
    }

    let lastTime = performance.now();

    const render = (now) => {
      const dt = Math.min((now - lastTime) / 1000, 0.05);
      lastTime = now;

      // Handle high-DPI retina display sharpness
      const rect = canvas.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;
      const width = rect.width || 320;
      const height = rect.height || 64;

      if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
        canvas.width = Math.round(width * dpr);
        canvas.height = Math.round(height * dpr);
      }

      ctx.save();
      ctx.scale(dpr, dpr);

      // Advance cardiac cycle phase smoothly based on measured BPM
      const bpm = currentBpmRef.current || 72;
      const freqHz = bpm / 60; // e.g. 72 BPM = 1.2 Hz
      phaseRef.current = (phaseRef.current + dt * freqHz * Math.PI * 2) % (Math.PI * 2);

      // Synthesize smooth continuous pulse sample from PhysNet waveform
      let sampleVal = 0;
      const wave = targetWaveformRef.current;

      if (wave && wave.length >= 8) {
        // Continuous circular phase sampling across the waveform
        const normPhase = phaseRef.current / (Math.PI * 2);
        const indexFloat = normPhase * (wave.length - 1);
        const i0 = Math.floor(indexFloat);
        const i1 = (i0 + 1) % wave.length;
        const frac = indexFloat - i0;
        // Smooth cosine interpolation between discrete bins
        const smoothFrac = (1 - Math.cos(frac * Math.PI)) / 2;
        sampleVal = wave[i0] * (1 - smoothFrac) + wave[i1] * smoothFrac;
      } else {
        // Natural resting physiological BVP pulse curve (systolic stroke + dicrotic notch)
        const p = phaseRef.current;
        sampleVal = Math.sin(p) * 1.15 + Math.sin(p * 2 + 0.35) * 0.45 + Math.sin(p * 3 + 0.8) * 0.15;
      }

      // Clamp to physiological range
      sampleVal = Math.max(-2.2, Math.min(2.2, sampleVal));

      // Append to fluid scrolling ring buffer
      bufferRef.current.push(sampleVal);
      if (bufferRef.current.length > pointsCount) {
        bufferRef.current.shift();
      }

      // Clear telemetry background
      ctx.fillStyle = '#020617'; // slate-950
      ctx.fillRect(0, 0, width, height);

      // Draw subtle telemetry grid
      ctx.lineWidth = 0.5;
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.04)';

      // Vertical grid lines
      const gridStepX = width / 8;
      for (let x = gridStepX; x < width; x += gridStepX) {
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x, height);
        ctx.stroke();
      }

      // Horizontal reference guidelines (±1.5σ)
      const centerY = height / 2;
      const usableH = height - 16;
      ctx.beginPath();
      ctx.moveTo(0, centerY - usableH * 0.4);
      ctx.lineTo(width, centerY - usableH * 0.4);
      ctx.moveTo(0, centerY + usableH * 0.4);
      ctx.lineTo(width, centerY + usableH * 0.4);
      ctx.stroke();

      // Dashed Mean Baseline (0.0σ)
      ctx.save();
      ctx.setLineDash([3, 4]);
      ctx.lineWidth = 1;
      ctx.strokeStyle = 'rgba(244, 63, 94, 0.25)';
      ctx.beginPath();
      ctx.moveTo(0, centerY);
      ctx.lineTo(width, centerY);
      ctx.stroke();
      ctx.restore();

      // Plot smooth cardiac curve
      const pts = bufferRef.current;
      const n = pts.length;

      if (n > 2) {
        const stepX = width / (n - 1);

        ctx.beginPath();
        const firstY = centerY - (pts[0] / 2.2) * (usableH / 2);
        ctx.moveTo(0, firstY);

        for (let i = 0; i < n - 1; i++) {
          const x0 = i * stepX;
          const y0 = centerY - (pts[i] / 2.2) * (usableH / 2);
          const x1 = (i + 1) * stepX;
          const y1 = centerY - (pts[i + 1] / 2.2) * (usableH / 2);

          const midX = (x0 + x1) / 2;
          const midY = (y0 + y1) / 2;
          ctx.quadraticCurveTo(x0, y0, midX, midY);
        }

        const lastX = (n - 1) * stepX;
        const lastY = centerY - (pts[n - 1] / 2.2) * (usableH / 2);
        ctx.lineTo(lastX, lastY);

        // Fill area gradient underneath
        ctx.save();
        ctx.lineTo(width, height);
        ctx.lineTo(0, height);
        ctx.closePath();
        const areaGrad = ctx.createLinearGradient(0, 0, 0, height);
        areaGrad.addColorStop(0, 'rgba(244, 63, 94, 0.40)');
        areaGrad.addColorStop(0.65, 'rgba(244, 63, 94, 0.10)');
        areaGrad.addColorStop(1, 'rgba(244, 63, 94, 0.0)');
        ctx.fillStyle = areaGrad;
        ctx.fill();
        ctx.restore();

        // Stroke glowing pulse curve
        ctx.save();
        ctx.lineWidth = 2.0;
        ctx.strokeStyle = '#f43f5e';
        ctx.shadowColor = 'rgba(244, 63, 94, 0.8)';
        ctx.shadowBlur = 6;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.stroke();
        ctx.restore();

        // Draw animated pulse indicator dot at active right crest
        ctx.save();
        const pulseAlpha = 0.5 + 0.5 * Math.sin(now / 150);
        ctx.beginPath();
        ctx.arc(lastX, lastY, 4.5, 0, Math.PI * 2);
        ctx.fillStyle = `rgba(244, 63, 94, ${pulseAlpha})`;
        ctx.shadowColor = '#f43f5e';
        ctx.shadowBlur = 8;
        ctx.fill();

        ctx.beginPath();
        ctx.arc(lastX, lastY, 2.5, 0, Math.PI * 2);
        ctx.fillStyle = '#ffffff';
        ctx.fill();
        ctx.restore();
      }

      ctx.restore();
      animFrameIdRef.current = requestAnimationFrame(render);
    };

    animFrameIdRef.current = requestAnimationFrame(render);

    return () => {
      if (animFrameIdRef.current) {
        cancelAnimationFrame(animFrameIdRef.current);
      }
    };
  }, []);

  return (
    <canvas
      ref={canvasRef}
      className="absolute inset-0 w-full h-full block"
    />
  );
}

export default function SecurityPanel({
  isOpen = false,
  onClose,
  analysisState = 'inconclusive', // 'analyzing' | 'available' | 'unavailable' | 'inconclusive'
  faceData = null,
  rppgData = null,
  rppgStatus = 'idle', // 'idle' | 'collecting' | 'analyzing' | 'available' | 'unavailable' | 'error'
  deepfakeData = null,
  deepfakeStatus = 'idle', // 'idle' | 'analyzing' | 'available' | 'inconclusive' | 'unavailable'
  lastDeepfakeAnalyzedAt = null,
  temporalData = null,
  temporalStatus = 'idle', // 'idle' | 'analyzing' | 'available' | 'insufficient_data' | 'unavailable'
  lipData = null,
  lipStatus = 'idle',
  gazeData = null,
  gazeStatus = 'idle',
  isAudioMuted = false,
  riskAssessment = null,
  peerRiskMap = {},
  isHost = false,
  userName = 'You',
  lastAnalyzedAt = null,
  isDocked = false
}) {
  const [technicalExpanded, setTechnicalExpanded] = useState(false);
  const [backendState, setBackendState] = useState('checking'); // 'checking' | 'connected' | 'unavailable'
  const [backendModules, setBackendModules] = useState(null);
  const [selectedRiskView, setSelectedRiskView] = useState('auto'); // 'auto' | 'local' | peerId

  // Periodic health + module readiness check (/api/health & /api/status)
  useEffect(() => {
    let isMounted = true;
    async function verifyBackend() {
      const [healthRes, statusRes] = await Promise.all([
        checkBackendHealth(),
        getBackendStatus()
      ]);
      if (!isMounted) return;
      setBackendState(healthRes.available ? 'connected' : 'unavailable');
      if (statusRes?.success && statusRes?.data?.modules) {
        setBackendModules(statusRes.data.modules);
      } else if (!healthRes.available) {
        setBackendModules(null);
      }
    }

    verifyBackend();
    const interval = setInterval(verifyBackend, 10000);
    return () => {
      isMounted = false;
      clearInterval(interval);
    };
  }, []);

  // Keyboard accessibility: ESC closes panel
  useEffect(() => {
    const handleKeyDown = (e) => {
      if (e.key === 'Escape' && isOpen && onClose) {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  const hasFace = Boolean(faceData && faceData.face_detected && faceData.face_count > 0);
  const faceCount = faceData?.face_count || 0;
  const primaryFace = faceData?.faces?.[0] || null;

  // Derive honest Deepfake CNN presentation state (strictly independent from rPPG & face presence)
  const getDeepfakeDisplay = () => {
    if (backendState === 'unavailable' || deepfakeStatus === 'unavailable' || deepfakeData?.status === 'error') {
      return {
        label: 'Model Unavailable',
        badgeClass: 'bg-rose-50 dark:bg-rose-950/70 text-rose-700 dark:text-rose-400 border-rose-200 dark:border-rose-900',
        textClass: 'text-rose-600 dark:text-rose-400',
        modelStatusText: 'Model Unavailable',
        processingText: 'Backend or CNN weights unavailable'
      };
    }

    if (deepfakeStatus === 'analyzing') {
      return {
        label: 'Analyzing',
        badgeClass: 'bg-blue-50 dark:bg-blue-950/70 text-blue-700 dark:text-blue-400 border-blue-200 dark:border-blue-900',
        textClass: 'text-blue-600 dark:text-blue-400',
        modelStatusText: 'Active (EfficientNet-B4)',
        processingText: 'Running CNN inference...'
      };
    }

    if (!hasFace || !deepfakeData || deepfakeData.status === 'insufficient_data' || !deepfakeData.face_detected) {
      return {
        label: 'Inconclusive',
        badgeClass: 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400 border-slate-200 dark:border-slate-700',
        textClass: 'text-slate-600 dark:text-slate-400',
        modelStatusText: 'Active (EfficientNet-B4)',
        processingText: hasFace ? 'Awaiting frame cycle...' : 'Insufficient evidence (no active face)'
      };
    }

    if (deepfakeData.prediction === 'Potentially Manipulated') {
      return {
        label: 'Potentially Manipulated',
        badgeClass: 'bg-rose-50 dark:bg-rose-950/70 text-rose-700 dark:text-rose-400 border-rose-200 dark:border-rose-900',
        textClass: 'text-rose-600 dark:text-rose-400',
        modelStatusText: 'Active (EfficientNet-B4)',
        processingText: `Completed (${deepfakeData.processing_time_ms} ms)`
      };
    }

    if (deepfakeData.prediction === 'Potentially Real') {
      return {
        label: 'Potentially Real',
        badgeClass: 'bg-emerald-50 dark:bg-emerald-950/70 text-emerald-700 dark:text-emerald-400 border-emerald-200 dark:border-emerald-900',
        textClass: 'text-emerald-600 dark:text-emerald-400',
        modelStatusText: 'Active (EfficientNet-B4)',
        processingText: `Completed (${deepfakeData.processing_time_ms} ms)`
      };
    }

    return {
      label: 'Inconclusive',
      badgeClass: 'bg-amber-50 dark:bg-amber-950/70 text-amber-700 dark:text-amber-400 border-amber-200 dark:border-amber-900',
      textClass: 'text-amber-600 dark:text-amber-400',
      modelStatusText: 'Active (EfficientNet-B4)',
      processingText: deepfakeData?.processing_time_ms ? `Completed (${deepfakeData.processing_time_ms} ms)` : 'Evaluating'
    };
  };

  const dfDisplay = getDeepfakeDisplay();
  const hasValidDeepfakeScores = Boolean(
    hasFace &&
    backendState !== 'unavailable' &&
    deepfakeStatus !== 'unavailable' &&
    deepfakeData?.status === 'success' &&
    deepfakeData.face_detected &&
    deepfakeData.fake_probability !== null &&
    deepfakeData.real_probability !== null
  );

  // Derive honest Temporal & Behavioural Analysis presentation state
  const isTemporalReady = Boolean(
    backendState !== 'unavailable' &&
    temporalStatus !== 'unavailable' &&
    temporalData &&
    temporalData.status === 'success'
  );

  const getTemporalBadge = () => {
    if (backendState === 'unavailable' || temporalStatus === 'unavailable') {
      return {
        label: 'Insufficient Data',
        badgeClass: 'bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400 border-slate-200 dark:border-slate-700',
        statusText: 'Insufficient Data'
      };
    }
    if (temporalStatus === 'analyzing' && !temporalData) {
      return {
        label: 'Analyzing',
        badgeClass: 'bg-blue-50 dark:bg-blue-950/70 text-blue-700 dark:text-blue-400 border-blue-200 dark:border-blue-900',
        statusText: 'Analyzing sequence...'
      };
    }
    if (!isTemporalReady) {
      return {
        label: 'Insufficient Data',
        badgeClass: 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400 border-slate-200 dark:border-slate-700',
        statusText: 'Insufficient Data'
      };
    }
    if (temporalData.temporal_status === 'Inconsistencies Detected') {
      return {
        label: 'Inconsistencies Detected',
        badgeClass: 'bg-rose-50 dark:bg-rose-950/70 text-rose-700 dark:text-rose-400 border-rose-200 dark:border-rose-900',
        statusText: 'Inconsistencies Detected'
      };
    }
    return {
      label: 'Consistent',
      badgeClass: 'bg-emerald-50 dark:bg-emerald-950/70 text-emerald-700 dark:text-emerald-400 border-emerald-200 dark:border-emerald-900',
      statusText: 'Consistent'
    };
  };

  const tempDisplay = getTemporalBadge();
  const tempContinuity = isTemporalReady
    ? temporalData.tracking_continuity?.status || 'Insufficient Data'
    : 'Insufficient Data';
  const tempMovement = isTemporalReady
    ? temporalData.facial_behaviour?.movement_consistency || 'Insufficient Data'
    : 'Insufficient Data';
  const tempRppgAvail = temporalData?.model_availability?.rppg || (rppgData?.signal_available ? 'Available' : 'Unavailable');
  const tempCnnAvail = temporalData?.model_availability?.deepfake_cnn || (hasValidDeepfakeScores ? 'Available' : 'Unavailable');
  const tempLipAvail = temporalData?.model_availability?.lip_analysis || (lipData?.status === 'success' ? 'Available' : 'Unavailable');
  const tempGazeAvail = temporalData?.model_availability?.eye_gaze || (gazeData?.status === 'success' ? 'Available' : 'Unavailable');
  const tempInconsistencies = isTemporalReady ? temporalData.detected_inconsistencies || [] : [];
  const tempWarnings = temporalData?.warnings || [];

  // Shared badge styling for Step 5 labels: Normal, Possible Inconsistency, Insufficient Data, Tracking Unavailable
  const getStep5BadgeClass = (label) => {
    if (label === 'Normal' || label === 'Consistent') {
      return 'bg-emerald-50 dark:bg-emerald-950/70 text-emerald-700 dark:text-emerald-400 border-emerald-200 dark:border-emerald-900';
    }
    if (label === 'Possible Inconsistency' || label === 'Inconsistencies Detected') {
      return 'bg-rose-50 dark:bg-rose-950/70 text-rose-700 dark:text-rose-400 border-rose-200 dark:border-rose-900';
    }
    if (label === 'Tracking Unavailable') {
      return 'bg-amber-50 dark:bg-amber-950/70 text-amber-700 dark:text-amber-400 border-amber-200 dark:border-amber-900';
    }
    return 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400 border-slate-200 dark:border-slate-700';
  };

  // Derive honest Lip & A/V Sync display labels
  const lipReady = backendState !== 'unavailable' && lipStatus !== 'unavailable' && lipData?.status === 'success';
  const lipTrackingLabel =
    backendState === 'unavailable' || lipStatus === 'unavailable' || lipData?.status === 'unavailable'
      ? 'Tracking Unavailable'
      : lipReady
      ? lipData.lip_tracking_status || 'Normal'
      : 'Insufficient Data';

  const avSyncLabel =
    backendState === 'unavailable' || lipStatus === 'unavailable' || lipData?.status === 'unavailable'
      ? 'Tracking Unavailable'
      : lipReady
      ? lipData.audio_video_sync_status || 'Insufficient Data'
      : 'Insufficient Data';

  // Derive honest Eye Gaze display labels
  const gazeReady = backendState !== 'unavailable' && gazeStatus !== 'unavailable' && gazeData?.status === 'success';
  const gazeTrackingLabel =
    backendState === 'unavailable' || gazeStatus === 'unavailable' || gazeData?.status === 'unavailable'
      ? 'Tracking Unavailable'
      : gazeReady
      ? gazeData.gaze_tracking_status || 'Normal'
      : 'Insufficient Data';

  const gazeDirectionLabel =
    gazeTrackingLabel === 'Tracking Unavailable'
      ? 'Tracking Unavailable'
      : gazeReady
      ? gazeData.current_gaze_direction || 'Insufficient Data'
      : 'Insufficient Data';

  const formatDurationSec = (ms) => {
    if (typeof ms !== 'number' || Number.isNaN(ms)) return 'Insufficient Data';
    return `${(ms / 1000).toFixed(1)}s`;
  };

  // Resolve active Unified Risk Dashboard target (supports Interviewer monitoring Candidate or Local view)
  const peerRiskList = Object.values(peerRiskMap || {});
  let displayedRisk = riskAssessment;
  let displayedTargetLabel = `${userName} (${isHost ? 'Interviewer / Local' : 'Candidate / Local'})`;

  if (selectedRiskView !== 'local') {
    if (selectedRiskView === 'auto' && isHost && peerRiskList.length > 0) {
      displayedRisk = peerRiskList[0].assessment;
      displayedTargetLabel = `${peerRiskList[0].participantName} (Remote Candidate)`;
    } else if (selectedRiskView !== 'auto') {
      const match = peerRiskList.find((p) => p.peerId === selectedRiskView);
      if (match) {
        displayedRisk = match.assessment;
        displayedTargetLabel = `${match.participantName} (${match.isHost ? 'Interviewer' : 'Candidate'})`;
      }
    }
  }

  const riskLevelText = backendState === 'unavailable' ? 'INCONCLUSIVE' : (displayedRisk?.risk_level || 'INCONCLUSIVE');

  // Analysis State Badge
  const getAnalysisStateBadge = () => {
    if (backendState === 'unavailable') {
      return {
        label: 'Analysis unavailable',
        className: 'bg-rose-50 dark:bg-rose-950/70 text-rose-700 dark:text-rose-400 border-rose-200 dark:border-rose-900',
        dot: 'bg-rose-500'
      };
    }
    switch (analysisState) {
      case 'analyzing':
        return {
          label: 'Analyzing',
          className: 'bg-blue-50 dark:bg-blue-950/70 text-blue-700 dark:text-blue-400 border-blue-200 dark:border-blue-900',
          dot: 'bg-blue-500 animate-ping'
        };
      case 'available':
        return {
          label: 'Analysis available',
          className: 'bg-emerald-50 dark:bg-emerald-950/70 text-emerald-700 dark:text-emerald-400 border-emerald-200 dark:border-emerald-900',
          dot: 'bg-emerald-500'
        };
      case 'inconclusive':
      default:
        return {
          label: 'Inconclusive',
          className: 'bg-amber-50 dark:bg-amber-950/70 text-amber-700 dark:text-amber-400 border-amber-200 dark:border-amber-900',
          dot: 'bg-amber-500'
        };
    }
  };

  const stateBadge = getAnalysisStateBadge();

  return (
    <>
      {/* Mobile Backdrop Overlay (only when not docked side-by-side) */}
      {!isDocked && isOpen && (
        <div
          onClick={onClose}
          className="fixed inset-0 bg-slate-950/40 backdrop-blur-xs z-30 sm:hidden transition-opacity"
          aria-hidden="true"
        />
      )}

      {/* Security Panel (Docked Column or Floating Drawer) */}
      <aside
        className={
          isDocked
            ? "w-full h-full bg-white dark:bg-slate-900 flex flex-col font-sans select-none overflow-hidden"
            : `fixed inset-y-0 right-0 z-40 w-full sm:w-96 md:w-[440px] lg:w-[480px] bg-white dark:bg-slate-900 border-l border-slate-200 dark:border-slate-800 shadow-2xl flex flex-col transform transition-transform duration-300 ease-in-out font-sans select-none ${
                isOpen ? 'translate-x-0' : 'translate-x-full pointer-events-none'
              }`
        }
        role="region"
        aria-label="PulseGuard Live Security Analysis Panel"
      >
        {/* Panel Header */}
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 bg-white/95 dark:bg-slate-900/95 backdrop-blur-xs sticky top-0 z-10 flex items-center justify-between shrink-0">
          <div className="flex items-center space-x-2.5">
            <div className="w-9 h-9 rounded-xl bg-deepsea-900 dark:bg-deepsea-800 flex items-center justify-center shadow-md">
              <Shield className="w-5 h-5 text-sky-400" />
            </div>
            <div>
              <h2 className="text-sm font-extrabold text-deepsea-900 dark:text-white tracking-tight leading-tight">
                PulseGuard AI
              </h2>
              <p className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                Live Security Analysis
              </p>
            </div>
          </div>

          <button
            onClick={onClose}
            className="p-1.5 rounded-xl border border-slate-200 dark:border-slate-700 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
            aria-label="Close security panel"
            title="Close Panel (Esc)"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Scrollable Content Container */}
        <div className="flex-1 overflow-y-auto overflow-x-hidden p-4 sm:p-5 space-y-4">

          {/* Analysis State & Timestamp Bar */}
          <div className="flex items-center justify-between px-3.5 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 text-xs">
            <div className={`inline-flex items-center space-x-1.5 px-2.5 py-1 rounded-full border text-[11px] font-bold ${stateBadge.className}`}>
              <span className={`w-1.5 h-1.5 rounded-full ${stateBadge.dot}`} />
              <span>{stateBadge.label}</span>
            </div>

            <div className="flex items-center space-x-1 text-[11px] text-slate-500 dark:text-slate-400">
              <Clock className="w-3.5 h-3.5" />
              <span>
                {lastAnalyzedAt ? new Date(lastAnalyzedAt).toLocaleTimeString() : 'Awaiting frames...'}
              </span>
            </div>
          </div>

          {/* Backend Connection Status */}
          <div className="flex items-center justify-between px-3.5 py-2 rounded-xl bg-slate-50 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700 text-xs">
            <div className="flex items-center space-x-2">
              <Server className="w-3.5 h-3.5 text-deepsea-700 dark:text-sky-400" />
              <span className="font-semibold text-slate-700 dark:text-slate-300 text-xs">AI Backend (FastAPI):</span>
            </div>
            <div className="flex items-center space-x-1.5 font-semibold text-[11px]">
              {backendState === 'connected' && (
                <span className="text-emerald-600 dark:text-emerald-400 flex items-center space-x-1">
                  <span className="w-2 h-2 rounded-full bg-emerald-500" />
                  <span>Backend connected.</span>
                </span>
              )}
              {backendState === 'checking' && (
                <span className="text-amber-600 dark:text-amber-400 flex items-center space-x-1">
                  <span className="w-2 h-2 rounded-full bg-amber-400 animate-pulse" />
                  <span>Checking connection...</span>
                </span>
              )}
              {backendState === 'unavailable' && (
                <span className="text-rose-600 dark:text-rose-400 flex items-center space-x-1">
                  <span className="w-2 h-2 rounded-full bg-rose-500" />
                  <span>Backend unavailable.</span>
                </span>
              )}
            </div>
          </div>

          <OverallReviewDashboard
            riskLevelText={riskLevelText}
            displayedRisk={displayedRisk}
            backendState={backendState}
            backendModules={backendModules}
            peerRiskList={peerRiskList}
            selectedRiskView={selectedRiskView}
            onSelectRiskView={setSelectedRiskView}
            isHost={isHost}
            userName={userName}
            displayedTargetLabel={displayedTargetLabel}
            analysisState={analysisState}
            faceData={faceData}
            rppgData={rppgData}
            rppgStatus={rppgStatus}
            deepfakeData={deepfakeData}
            deepfakeStatus={deepfakeStatus}
            lipData={lipData}
            lipStatus={lipStatus}
            gazeData={gazeData}
            gazeStatus={gazeStatus}
            temporalData={temporalData}
            temporalStatus={temporalStatus}
          />

          {/* Section 1: Human Liveness Assessment */}
          <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 shadow-xs space-y-3">
            <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-2.5">
              <div className="flex items-center space-x-2">
                <Eye className="w-4 h-4 text-deepsea-700 dark:text-sky-400" />
                <h3 className="text-xs font-bold uppercase tracking-wider text-deepsea-900 dark:text-white">
                  Human Liveness Assessment
                </h3>
              </div>
              <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full border ${
                backendState === 'unavailable'
                  ? 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-950 dark:text-rose-400'
                  : hasFace
                  ? 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950 dark:text-emerald-400'
                  : 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950 dark:text-amber-400'
              }`}>
                {backendState === 'unavailable'
                  ? 'ANALYSIS UNAVAILABLE'
                  : hasFace
                  ? 'FACE DETECTED'
                  : 'INCONCLUSIVE'}
              </span>
            </div>

            <div className="space-y-2 text-xs">
              <div className="flex justify-between py-1 border-b border-slate-50 dark:border-slate-800/60">
                <span className="text-slate-500 dark:text-slate-400">Face Detection Status:</span>
                <span className="font-semibold text-slate-800 dark:text-slate-200">
                  {backendState === 'unavailable' ? 'Unavailable' : hasFace ? `Detected (${faceCount} Face${faceCount > 1 ? 's' : ''})` : 'No face in frame'}
                </span>
              </div>
              <div className="flex justify-between py-1 border-b border-slate-50 dark:border-slate-800/60">
                <span className="text-slate-500 dark:text-slate-400">Facial Landmarks:</span>
                <span className="font-semibold text-slate-800 dark:text-slate-200">
                  {hasFace && primaryFace ? `${primaryFace.landmark_count} 3D Mesh Points` : 'Tracking inactive'}
                </span>
              </div>
              <div className="flex justify-between py-1 border-b border-slate-50 dark:border-slate-800/60">
                <span className="text-slate-500 dark:text-slate-400">Liveness Model Status:</span>
                <span className="font-semibold text-slate-600 dark:text-slate-300">
                  Liveness analysis is not available yet.
                </span>
              </div>
            </div>

            <div className="p-2.5 rounded-xl bg-amber-50/70 dark:bg-amber-950/40 border border-amber-200/80 dark:border-amber-900/60 text-[11px] text-amber-800 dark:text-amber-300 flex items-start space-x-2">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-600" />
              <p className="leading-snug">
                <strong>Important:</strong> Face detection confirms facial presence and tracking points, but does <em>not</em> verify physical human liveness.
              </p>
            </div>
          </section>

          {/* Section 2: Remote Photoplethysmography (rPPG) Pulse Estimation */}
          <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 shadow-xs space-y-3">
            <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-2.5">
              <div className="flex items-center space-x-2">
                <Activity className="w-4 h-4 text-rose-500 animate-pulse" />
                <h3 className="text-xs font-bold uppercase tracking-wider text-deepsea-900 dark:text-white">
                  rPPG Pulse Estimation (PhysNet)
                </h3>
              </div>
              <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full border ${
                backendState === 'unavailable'
                  ? 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-950 dark:text-rose-400'
                  : rppgData?.signal_available
                  ? 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950 dark:text-emerald-400'
                  : rppgStatus === 'collecting' || rppgStatus === 'analyzing'
                  ? 'bg-blue-50 text-blue-700 border-blue-200 dark:bg-blue-950 dark:text-blue-400'
                  : 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950 dark:text-amber-400'
              }`}>
                {backendState === 'unavailable'
                  ? 'UNAVAILABLE'
                  : rppgData?.signal_available
                  ? 'AVAILABLE'
                  : rppgStatus === 'collecting'
                  ? 'COLLECTING'
                  : rppgStatus === 'analyzing'
                  ? 'PROCESSING'
                  : 'UNAVAILABLE'}
              </span>
            </div>

            <div className="space-y-2 text-xs">
              <div className="flex justify-between py-1 border-b border-slate-50 dark:border-slate-800/60">
                <span className="text-slate-500 dark:text-slate-400">Pulse Signal:</span>
                <span className="font-semibold text-slate-800 dark:text-slate-200">
                  {backendState === 'unavailable'
                    ? 'Unavailable'
                    : rppgData?.signal_available
                    ? 'Available'
                    : rppgStatus === 'analyzing'
                    ? 'Processing 3D-CNN...'
                    : rppgStatus === 'collecting'
                    ? 'Collecting frames...'
                    : rppgData?.status === 'insufficient_data'
                    ? 'Collecting frames...'
                    : 'Unavailable'}
                </span>
              </div>

              <div className="flex justify-between py-1 border-b border-slate-50 dark:border-slate-800/60">
                <span className="text-slate-500 dark:text-slate-400">Estimated Heart Rate:</span>
                <span className="font-bold text-slate-900 dark:text-white flex items-center space-x-1">
                  {rppgData?.heart_rate_bpm ? (
                    <>
                      <span className="text-sm text-rose-600 dark:text-rose-400">{rppgData.heart_rate_bpm}</span>
                      <span className="text-[10px] text-slate-500">BPM</span>
                    </>
                  ) : (
                    <span className="font-normal text-slate-400 dark:text-slate-500">Not Available</span>
                  )}
                </span>
              </div>

              <div className="flex justify-between py-1 border-b border-slate-50 dark:border-slate-800/60">
                <span className="text-slate-500 dark:text-slate-400">Signal Quality:</span>
                <span className="font-semibold text-slate-800 dark:text-slate-200 capitalize">
                  {rppgData?.signal_quality && rppgData.signal_quality !== 'unavailable'
                    ? `${rppgData.signal_quality} ${rppgData.snr_db !== null ? `(${rppgData.snr_db} dB SNR)` : ''}`
                    : 'Insufficient Data'}
                </span>
              </div>

              <div className="flex justify-between py-1 border-b border-slate-50 dark:border-slate-800/60">
                <span className="text-slate-500 dark:text-slate-400">Analysis Status:</span>
                <span className="font-semibold text-slate-700 dark:text-slate-300 capitalize">
                  {rppgStatus === 'analyzing'
                    ? 'Processing'
                    : rppgStatus === 'collecting'
                    ? 'Collecting sequence'
                    : rppgData?.status === 'success'
                    ? (rppgData.signal_available ? 'Completed (Pulse detected)' : 'Completed (Evaluating)')
                    : rppgData?.status === 'insufficient_data'
                    ? 'Collecting sequence'
                    : rppgStatus === 'error'
                    ? 'Error'
                    : 'Awaiting frames'}
                </span>
              </div>

              {rppgData?.message && (
                <div className="text-[11px] text-slate-500 dark:text-slate-400 italic pt-0.5">
                  {rppgData.message}
                </div>
              )}
            </div>

            {/* Smooth Normalized BVP Cardiac Waveform Board */}
            {Boolean((rppgData?.waveform && rppgData.waveform.length > 0) || rppgStatus === 'collecting' || rppgStatus === 'analyzing' || rppgData?.signal_available) && (
              <div className="pt-2">
                <div className="flex justify-between items-center text-[10px] text-slate-400 mb-1.5">
                  <div className="flex items-center space-x-1.5">
                    <Activity className="w-3.5 h-3.5 text-rose-500 animate-pulse" />
                    <span className="font-semibold text-slate-700 dark:text-slate-300">
                      Normalized BVP Waveform (PhysNet)
                    </span>
                  </div>
                  <div className="flex items-center space-x-1.5">
                    <span className="text-[9px] font-mono px-1.5 py-0.5 rounded-full bg-rose-50 dark:bg-rose-950/60 text-rose-600 dark:text-rose-400 border border-rose-200 dark:border-rose-900/50">
                      {rppgData?.waveform ? '100% Normalized' : 'Calibrating'}
                    </span>
                    <span className="text-[10px] text-slate-500 font-mono">
                      {rppgData?.frames_processed || 0} Frames
                    </span>
                  </div>
                </div>

                {/* Smooth 60 FPS Cardiac Waveform Screen */}
                <div className="relative h-16 w-full bg-slate-950 rounded-xl p-1.5 overflow-hidden border border-slate-800/80 shadow-inner flex flex-col justify-between">
                  {/* High-Performance 60 FPS Streaming Canvas */}
                  <LiveBvpWaveform rppgData={rppgData} rppgStatus={rppgStatus} />

                  {/* Top telemetry indicators overlay */}
                  <div className="relative z-10 flex justify-between items-center text-[9px] font-mono text-slate-400 px-1 pointer-events-none">
                    <span className="text-rose-400/80 font-bold tracking-wider">
                      {rppgData?.signal_available ? 'SYSTOLIC PEAK / DIASTOLIC NOTCH' : 'SYNCHRONIZING BVP PATTERN'}
                    </span>
                    <span className="text-slate-500">±2.0σ Norm</span>
                  </div>

                  {/* Bottom telemetry indicators overlay */}
                  <div className="relative z-10 flex justify-between items-center text-[9px] font-mono text-slate-400 px-1 pointer-events-none">
                    <div className="flex items-center space-x-1">
                      <span className={`w-1.5 h-1.5 rounded-full ${rppgData?.signal_available ? 'bg-emerald-400 animate-pulse' : 'bg-amber-400'}`} />
                      <span className="text-slate-400">
                        {rppgData?.signal_available ? 'Live Cardiac Cycle' : 'Awaiting Cycle Synchrony'}
                      </span>
                    </div>
                    <span className="text-slate-500">
                      {rppgData?.heart_rate_bpm ? `${rppgData.heart_rate_bpm} BPM Peak` : 'PhysNet 3D-CNN'}
                    </span>
                  </div>
                </div>
              </div>
            )}

            <div className="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/80 dark:border-slate-700/60 text-[11px] text-slate-600 dark:text-slate-300 leading-snug">
              <strong>Scientific Limitation:</strong> An unavailable pulse signal does not mean the participant is fake, and an estimated pulse alone does not prove the participant is real.
            </div>
          </section>

          {/* Section 2: Deepfake Detection (EfficientNet-B4 CNN) */}
          <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 shadow-xs space-y-3">
            <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-2.5">
              <div className="flex items-center space-x-2">
                <Brain className="w-4 h-4 text-deepsea-700 dark:text-sky-400" />
                <h3 className="text-xs font-bold uppercase tracking-wider text-deepsea-900 dark:text-white">
                  Deepfake Detection
                </h3>
              </div>
              <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full border uppercase ${dfDisplay.badgeClass}`}>
                {dfDisplay.label}
              </span>
            </div>

            <div className="space-y-2 text-xs">
              <div className="flex justify-between py-1 border-b border-slate-50 dark:border-slate-800/60">
                <span className="text-slate-500 dark:text-slate-400">Model Status:</span>
                <span className="font-semibold text-slate-800 dark:text-slate-200">
                  {dfDisplay.modelStatusText}
                </span>
              </div>

              <div className="flex justify-between py-1 border-b border-slate-50 dark:border-slate-800/60">
                <span className="text-slate-500 dark:text-slate-400">Latest Prediction:</span>
                <span className={`font-bold ${dfDisplay.textClass}`}>
                  {dfDisplay.label}
                </span>
              </div>

              <div className="flex justify-between py-1 border-b border-slate-50 dark:border-slate-800/60">
                <span className="text-slate-500 dark:text-slate-400">Model Score (Softmax):</span>
                <span className="font-mono font-semibold text-slate-800 dark:text-slate-200">
                  {hasValidDeepfakeScores
                    ? `Fake ${(deepfakeData.fake_probability * 100).toFixed(1)}% | Real ${(deepfakeData.real_probability * 100).toFixed(1)}%`
                    : 'Not Available'}
                </span>
              </div>

              <div className="flex justify-between py-1 border-b border-slate-50 dark:border-slate-800/60">
                <span className="text-slate-500 dark:text-slate-400">Processing Status:</span>
                <span className="font-semibold text-slate-700 dark:text-slate-300">
                  {dfDisplay.processingText}
                </span>
              </div>

              <div className="flex justify-between py-1 border-b border-slate-50 dark:border-slate-800/60">
                <span className="text-slate-500 dark:text-slate-400">Last Analysis Time:</span>
                <span className="font-mono text-slate-600 dark:text-slate-400">
                  {lastDeepfakeAnalyzedAt
                    ? new Date(lastDeepfakeAnalyzedAt).toLocaleTimeString()
                    : 'Pending'}
                </span>
              </div>

              {hasValidDeepfakeScores && deepfakeData?.message && (
                <div className="text-[11px] text-slate-500 dark:text-slate-400 italic pt-0.5">
                  {deepfakeData.message}
                </div>
              )}
            </div>

            {hasValidDeepfakeScores && (
              <div className="pt-0.5 space-y-1">
                <div className="flex justify-between text-[10px] text-slate-400 font-mono">
                  <span>Real {(deepfakeData.real_probability * 100).toFixed(1)}%</span>
                  <span>Manipulation {(deepfakeData.fake_probability * 100).toFixed(1)}%</span>
                </div>
                <div className="h-2 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden flex">
                  <div
                    className="bg-emerald-500 transition-all duration-300"
                    style={{ width: `${Math.round(deepfakeData.real_probability * 100)}%` }}
                  />
                  <div
                    className="bg-rose-500 transition-all duration-300"
                    style={{ width: `${Math.round(deepfakeData.fake_probability * 100)}%` }}
                  />
                </div>
              </div>
            )}

            <div className="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/80 dark:border-slate-700/60 text-[11px] text-slate-600 dark:text-slate-300 leading-snug">
              <strong>Scientific Limitation:</strong> CNN softmax scores are uncalibrated single-frame indicators trained on known forgery datasets. They remain independent of rPPG pulse and do not prove authenticity or manipulation alone.
            </div>
          </section>

          {/* Section 3: Lip Movement Analysis (Step 5) */}
          <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 shadow-xs space-y-3">
            <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-2.5">
              <div className="flex items-center space-x-2">
                <Activity className="w-4 h-4 text-deepsea-700 dark:text-sky-400" />
                <h3 className="text-xs font-bold uppercase tracking-wider text-deepsea-900 dark:text-white">
                  Lip Movement Analysis
                </h3>
              </div>
              <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full border uppercase ${getStep5BadgeClass(lipTrackingLabel)}`}>
                {lipTrackingLabel}
              </span>
            </div>

            <div className="space-y-2 text-xs">
              <div className="flex justify-between py-1 border-b border-slate-50 dark:border-slate-800/60">
                <span className="text-slate-500 dark:text-slate-400">Lip Tracking Status:</span>
                <span className="font-semibold text-slate-800 dark:text-slate-200">{lipTrackingLabel}</span>
              </div>
              <div className="flex justify-between py-1 border-b border-slate-50 dark:border-slate-800/60">
                <span className="text-slate-500 dark:text-slate-400">Mouth Activity:</span>
                <span className="font-semibold text-slate-700 dark:text-slate-300">
                  {lipReady ? lipData.mouth_activity_state : 'Insufficient Data'}
                </span>
              </div>
              <div className="flex justify-between py-1 border-b border-slate-50 dark:border-slate-800/60">
                <span className="text-slate-500 dark:text-slate-400">Opening / Closing Cycles:</span>
                <span className="font-mono font-semibold text-slate-700 dark:text-slate-300">
                  {lipReady
                    ? `${lipData.opening_closing_cycles} cycles (${lipData.speaking_rate_hz ?? 0} Hz)`
                    : 'Insufficient Data'}
                </span>
              </div>
              <div className="flex justify-between py-1">
                <span className="text-slate-500 dark:text-slate-400">Mean Mouth Opening (MAR):</span>
                <span className="font-mono text-slate-700 dark:text-slate-300">
                  {lipReady && lipData.mean_mouth_opening !== null
                    ? `${lipData.mean_mouth_opening} (score ${lipData.lip_movement_score ?? 0})`
                    : 'Insufficient Data'}
                </span>
              </div>
            </div>
          </section>

          {/* Section 4: Audio-Video Synchronization (Step 5) */}
          <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 shadow-xs space-y-3">
            <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-2.5">
              <div className="flex items-center space-x-2">
                <Mic className="w-4 h-4 text-deepsea-700 dark:text-sky-400" />
                <h3 className="text-xs font-bold uppercase tracking-wider text-deepsea-900 dark:text-white">
                  Audio-Video Synchronization
                </h3>
              </div>
              <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full border uppercase ${getStep5BadgeClass(avSyncLabel)}`}>
                {avSyncLabel}
              </span>
            </div>

            <div className="space-y-2 text-xs">
              <div className="flex justify-between py-1 border-b border-slate-50 dark:border-slate-800/60">
                <span className="text-slate-500 dark:text-slate-400">A/V Synchronization Status:</span>
                <span className="font-semibold text-slate-800 dark:text-slate-200">{avSyncLabel}</span>
              </div>
              <div className="flex justify-between py-1 border-b border-slate-50 dark:border-slate-800/60">
                <span className="text-slate-500 dark:text-slate-400">Microphone Activity:</span>
                <span className="font-semibold text-slate-700 dark:text-slate-300">
                  {isAudioMuted
                    ? 'Muted by participant'
                    : lipReady && lipData.audio_active_ratio !== null
                    ? `${Math.round(lipData.audio_active_ratio * 100)}% active speech energy`
                    : 'Insufficient Data'}
                </span>
              </div>
              <div className="flex justify-between py-1 border-b border-slate-50 dark:border-slate-800/60">
                <span className="text-slate-500 dark:text-slate-400">Envelope Correlation / Lag:</span>
                <span className="font-mono text-slate-700 dark:text-slate-300">
                  {lipReady && lipData.av_correlation !== null
                    ? `r=${lipData.av_correlation} (${lipData.estimated_av_offset_ms ?? 0} ms)`
                    : 'Insufficient Data'}
                </span>
              </div>
              {lipData?.message && (
                <div className="text-[11px] text-slate-500 dark:text-slate-400 italic pt-0.5">
                  {lipData.message}
                </div>
              )}
            </div>

            <div className="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/80 dark:border-slate-700/60 text-[11px] text-slate-600 dark:text-slate-300 leading-snug">
              <strong>Method Scope:</strong> Compares visible mouth articulation energy against Web Audio RMS without storing audio. Does not verify phonemes or spoken words.
            </div>
          </section>

          {/* Section 5: Eye Gaze Tracking (Step 5) */}
          <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 shadow-xs space-y-3">
            <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-2.5">
              <div className="flex items-center space-x-2">
                <Eye className="w-4 h-4 text-deepsea-700 dark:text-sky-400" />
                <h3 className="text-xs font-bold uppercase tracking-wider text-deepsea-900 dark:text-white">
                  Eye Gaze Tracking
                </h3>
              </div>
              <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full border uppercase ${getStep5BadgeClass(gazeTrackingLabel)}`}>
                {gazeTrackingLabel}
              </span>
            </div>

            <div className="space-y-2 text-xs">
              <div className="flex justify-between py-1 border-b border-slate-50 dark:border-slate-800/60">
                <span className="text-slate-500 dark:text-slate-400">Gaze Tracking Status:</span>
                <span className="font-semibold text-slate-800 dark:text-slate-200">{gazeTrackingLabel}</span>
              </div>
              <div className="flex justify-between py-1 border-b border-slate-50 dark:border-slate-800/60">
                <span className="text-slate-500 dark:text-slate-400">Estimated Gaze Direction:</span>
                <span className="font-bold text-slate-800 dark:text-slate-200">{gazeDirectionLabel}</span>
              </div>
              <div className="flex justify-between py-1 border-b border-slate-50 dark:border-slate-800/60">
                <span className="text-slate-500 dark:text-slate-400">Time Spent Looking Away:</span>
                <span className="font-mono font-semibold text-slate-700 dark:text-slate-300">
                  {gazeReady
                    ? `${formatDurationSec(gazeData.look_away_duration_ms)} (${gazeData.look_away_percentage ?? 0}%)`
                    : 'Insufficient Data'}
                </span>
              </div>
              <div className="flex justify-between py-1">
                <span className="text-slate-500 dark:text-slate-400">Gaze Shifts / Occlusions:</span>
                <span className="font-mono text-slate-700 dark:text-slate-300">
                  {gazeReady
                    ? `${gazeData.gaze_changes_count} shift(s), ${gazeData.blink_or_occlusion_frames} blink/occ`
                    : 'Insufficient Data'}
                </span>
              </div>
            </div>

            <div className="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/80 dark:border-slate-700/60 text-[11px] text-slate-600 dark:text-slate-300 leading-snug">
              <strong>Ethical Limitation:</strong> Approximate gaze estimation from 2D iris landmarks can be affected by glasses glare or lighting. Looking away is never classified as cheating or fraud.
            </div>
          </section>

          {/* Section 6: Temporal Analysis (Step 5) */}
          <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 shadow-xs space-y-3">
            <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-2.5">
              <div className="flex items-center space-x-2">
                <Layers className="w-4 h-4 text-deepsea-700 dark:text-sky-400" />
                <h3 className="text-xs font-bold uppercase tracking-wider text-deepsea-900 dark:text-white">
                  Temporal Analysis
                </h3>
              </div>
              <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full border uppercase ${tempDisplay.badgeClass}`}>
                {tempDisplay.label}
              </span>
            </div>

            <div className="space-y-2 text-xs">
              <div className="flex justify-between py-1 border-b border-slate-50 dark:border-slate-800/60">
                <span className="text-slate-500 dark:text-slate-400">Temporal Consistency Status:</span>
                <span className="font-semibold text-slate-800 dark:text-slate-200">
                  {tempDisplay.statusText}
                </span>
              </div>

              <div className="flex justify-between py-1 border-b border-slate-50 dark:border-slate-800/60">
                <span className="text-slate-500 dark:text-slate-400">Tracking Continuity:</span>
                <span className={`font-semibold ${
                  tempContinuity === 'Stable'
                    ? 'text-emerald-600 dark:text-emerald-400'
                    : tempContinuity === 'Intermittent'
                    ? 'text-amber-600 dark:text-amber-400'
                    : tempContinuity === 'Unstable'
                    ? 'text-rose-600 dark:text-rose-400'
                    : 'text-slate-500 dark:text-slate-400'
                }`}>
                  {tempContinuity}
                </span>
              </div>

              <div className="flex justify-between py-1 border-b border-slate-50 dark:border-slate-800/60">
                <span className="text-slate-500 dark:text-slate-400">Facial Movement Consistency:</span>
                <span className={`font-semibold ${
                  tempMovement === 'Irregular'
                    ? 'text-rose-600 dark:text-rose-400'
                    : tempMovement === 'Insufficient Data'
                    ? 'text-slate-500 dark:text-slate-400'
                    : 'text-emerald-600 dark:text-emerald-400'
                }`}>
                  {tempMovement}
                </span>
              </div>

              <div className="flex justify-between py-1 border-b border-slate-50 dark:border-slate-800/60">
                <span className="text-slate-500 dark:text-slate-400">rPPG / CNN / Lip / Gaze:</span>
                <span className="font-mono text-[11px] font-semibold text-slate-700 dark:text-slate-300">
                  {backendState === 'unavailable'
                    ? 'Unavailable'
                    : `${tempRppgAvail === 'Available' ? 'rPPG:OK' : 'rPPG:--'} | ${tempCnnAvail === 'Available' ? 'CNN:OK' : 'CNN:--'} | ${tempLipAvail === 'Available' ? 'Lip:OK' : 'Lip:--'} | ${tempGazeAvail === 'Available' ? 'Gaze:OK' : 'Gaze:--'}`}
                </span>
              </div>

              <div className="py-1 border-b border-slate-50 dark:border-slate-800/60 space-y-1">
                <div className="flex justify-between">
                  <span className="text-slate-500 dark:text-slate-400">Detected Inconsistencies:</span>
                  <span className={`font-semibold ${
                    !isTemporalReady
                      ? 'text-slate-500 dark:text-slate-400'
                      : tempInconsistencies.length > 0
                      ? 'text-rose-600 dark:text-rose-400'
                      : 'text-emerald-600 dark:text-emerald-400'
                  }`}>
                    {!isTemporalReady
                      ? 'Insufficient Data'
                      : tempInconsistencies.length === 0
                      ? 'None Detected'
                      : `${tempInconsistencies.length} Flagged`}
                  </span>
                </div>
                {tempInconsistencies.length > 0 && (
                  <ul className="text-[11px] text-rose-600 dark:text-rose-400 space-y-0.5 pl-3 list-disc">
                    {tempInconsistencies.slice(0, 3).map((item, idx) => (
                      <li key={idx}>{item}</li>
                    ))}
                  </ul>
                )}
              </div>

              <div className="py-1 space-y-1">
                <div className="flex justify-between">
                  <span className="text-slate-500 dark:text-slate-400">Analysis Warnings:</span>
                  <span className="font-semibold text-slate-700 dark:text-slate-300">
                    {!isTemporalReady && tempWarnings.length === 0
                      ? 'Insufficient Data'
                      : tempWarnings.length === 0
                      ? 'None'
                      : `${tempWarnings.length} Notice(s)`}
                  </span>
                </div>
                {tempWarnings.length > 0 && (
                  <ul className="text-[11px] text-amber-600 dark:text-amber-400 space-y-0.5 pl-3 list-disc">
                    {tempWarnings.slice(0, 3).map((w, idx) => (
                      <li key={idx}>{w}</li>
                    ))}
                  </ul>
                )}
              </div>

              {isTemporalReady && temporalData?.facial_behaviour && (
                <div className="p-2 rounded-xl bg-slate-50 dark:bg-slate-800/50 border border-slate-100 dark:border-slate-800 text-[11px] text-slate-600 dark:text-slate-300 flex flex-wrap gap-x-3 gap-y-1">
                  <span>Blinks: <strong>{temporalData.facial_behaviour.blink_count}</strong></span>
                  <span>Head: <strong>{temporalData.facial_behaviour.head_movement_state}</strong></span>
                  {temporalData.facial_behaviour.lighting_adaptation_detected && (
                    <span>Lighting: <strong>Ambient Shift (Normal)</strong></span>
                  )}
                </div>
              )}
            </div>

            <div className="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/80 dark:border-slate-700/60 text-[11px] text-slate-600 dark:text-slate-300 leading-snug">
              <strong>Scientific Limitation:</strong> Normal blinking, expressions, head movement, and lighting adaptation are tolerated as human behaviour. Blinking or tracking continuity alone cannot prove authenticity, and missing models never trigger manipulation flags.
            </div>
          </section>

          {/* Section 3: Technical Details (Expandable) */}
          <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl shadow-xs overflow-hidden">
            <button
              type="button"
              onClick={() => setTechnicalExpanded(!technicalExpanded)}
              className="w-full px-4 py-3 flex items-center justify-between text-left hover:bg-slate-50 dark:hover:bg-slate-800/50 transition-colors cursor-pointer"
            >
              <div className="flex items-center space-x-2">
                <Cpu className="w-4 h-4 text-deepsea-700 dark:text-sky-400" />
                <h3 className="text-xs font-bold uppercase tracking-wider text-deepsea-900 dark:text-white">
                  Technical Details
                </h3>
              </div>
              {technicalExpanded ? <ChevronUp className="w-4 h-4 text-slate-400" /> : <ChevronDown className="w-4 h-4 text-slate-400" />}
            </button>

            {technicalExpanded && (
              <div className="px-4 pb-4 pt-1 space-y-3 text-xs border-t border-slate-100 dark:border-slate-800">
                <div>
                  <h4 className="font-bold text-slate-800 dark:text-slate-200 mb-1">Face Detection (OpenCV & MediaPipe):</h4>
                  <div className="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-800/80 font-mono text-[11px] text-slate-700 dark:text-slate-300 space-y-1">
                    <p>Status: {faceData ? faceData.status : 'Awaiting data'}</p>
                    <p>Detected Faces: {faceCount}</p>
                    {primaryFace?.bounding_box && (
                      <p>
                        Bounding Box: x={primaryFace.bounding_box.x}, y={primaryFace.bounding_box.y},
                        w={primaryFace.bounding_box.width}, h={primaryFace.bounding_box.height}
                      </p>
                    )}
                  </div>
                </div>

                <div>
                  <h4 className="font-bold text-slate-800 dark:text-slate-200 mb-1">Facial Landmark Mesh:</h4>
                  <div className="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-800/80 font-mono text-[11px] text-slate-700 dark:text-slate-300 space-y-1">
                    <p>Mesh Model: MediaPipe Tasks FaceLandmarker</p>
                    <p>Tracked Landmarks: {primaryFace?.landmark_count || 0} 3D coordinates</p>
                    {primaryFace?.key_regions?.forehead && (
                      <p>Forehead ROI: x={primaryFace.key_regions.forehead.x}, y={primaryFace.key_regions.forehead.y}</p>
                    )}
                  </div>
                </div>

                <div className="space-y-1 pt-1 text-[11px]">
                  <div className="flex justify-between py-1 border-b border-slate-100 dark:border-slate-800">
                    <span className="text-slate-500">rPPG Model (PhysNet):</span>
                    <span className="font-mono text-slate-700 dark:text-slate-300">
                      {rppgData?.signal_available
                        ? `${rppgData.heart_rate_bpm || '--'} BPM (${rppgData.signal_quality})`
                        : rppgStatus === 'collecting'
                        ? 'Collecting buffer...'
                        : 'Active / Waiting frames'}
                    </span>
                  </div>
                  <div className="flex justify-between py-1 border-b border-slate-100 dark:border-slate-800">
                    <span className="text-slate-500">Deepfake CNN:</span>
                    <span className="font-mono text-slate-700 dark:text-slate-300">
                      {hasValidDeepfakeScores
                        ? `EfficientNet-B4 (${dfDisplay.label}, ${deepfakeData.processing_time_ms} ms)`
                        : dfDisplay.modelStatusText}
                    </span>
                  </div>
                  <div className="flex justify-between py-1 border-b border-slate-100 dark:border-slate-800">
                    <span className="text-slate-500">Lip &amp; Gaze Tracking:</span>
                    <span className="font-mono text-slate-700 dark:text-slate-300">
                      {`Lip: ${lipTrackingLabel} | A/V: ${avSyncLabel} | Gaze: ${gazeDirectionLabel}`}
                    </span>
                  </div>
                  <div className="flex justify-between py-1 border-b border-slate-100 dark:border-slate-800">
                    <span className="text-slate-500">Temporal Analysis:</span>
                    <span className="font-mono text-slate-700 dark:text-slate-300">
                      {isTemporalReady
                        ? `${temporalData.temporal_status} (${temporalData.face_frames_evaluated}/${temporalData.frames_evaluated} frames, jitter=${temporalData.facial_behaviour?.landmark_jitter_iod ?? '--'} IOD)`
                        : 'Insufficient Data'}
                    </span>
                  </div>
                  <div className="flex justify-between py-1">
                    <span className="text-slate-500">Risk Assessment:</span>
                    <span className="font-mono font-semibold text-slate-700 dark:text-slate-300">
                      {riskLevelText} ({displayedRisk?.active_modules_count || 0}/8 modules)
                    </span>
                  </div>
                </div>
              </div>
            )}
          </section>

        </div>
      </aside>
    </>
  );
}
