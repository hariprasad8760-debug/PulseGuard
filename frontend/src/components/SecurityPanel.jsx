import React, { useState, useEffect, useRef } from 'react';
import {
  Shield, Cpu, Activity, Brain, ChevronDown, ChevronUp,
  X, Server, CheckCircle2, AlertTriangle, Clock, RefreshCw,
  Layers, Lock, Unlock, Sparkles, Users, Monitor, PhoneOff, Ban
} from 'lucide-react';
import { checkBackendHealth, getBackendStatus } from '../services/api';
import OverallReviewDashboard from './OverallReviewDashboard';
import { resolveScreenStatusIndicators } from './ScreenAnalysisBar';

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
  const currentBpmRef = useRef(null);
  const amplitudeRef = useRef(0); // 0 = straight line, low/medium/high smooth wave scaled by real PhysNet result

  // Smooth the real PhysNet waveform and scale amplitude strictly from real signal quality
  useEffect(() => {
    const hasRealPulse = Boolean(
      rppgData?.signal_available &&
        rppgData?.heart_rate_bpm &&
        rppgData.heart_rate_bpm >= 42 &&
        rppgData.heart_rate_bpm <= 180 &&
        Array.isArray(rppgData?.waveform) &&
        rppgData.waveform.length >= 8
    );

    if (hasRealPulse) {
      const raw = rppgData.waveform;
      // Gentle smoothing passes to restore the clean liquid BVP look (no jagged noise)
      let smooth = raw.map((v) => Number(v) || 0);
      for (let pass = 0; pass < 2; pass += 1) {
        smooth = smooth.map((_, idx) => {
          const prev = smooth[(idx - 1 + smooth.length) % smooth.length];
          const curr = smooth[idx];
          const next = smooth[(idx + 1) % smooth.length];
          return prev * 0.25 + curr * 0.5 + next * 0.25;
        });
      }
      const maxAbs = Math.max(...smooth.map((v) => Math.abs(v)), 0.001);
      targetWaveformRef.current = smooth.map((v) => v / maxAbs);
      currentBpmRef.current = Number(rppgData.heart_rate_bpm);

      const q = (rppgData.signal_quality || '').toLowerCase();
      if (q === 'high') {
        amplitudeRef.current = 1.75; // big smooth wave
      } else if (q === 'medium') {
        amplitudeRef.current = 1.35; // strong smooth wave
      } else if (q === 'low') {
        amplitudeRef.current = 0.95; // clear visible smooth wave
      } else {
        amplitudeRef.current = 0;
      }
    } else {
      targetWaveformRef.current = null;
      currentBpmRef.current = null;
      amplitudeRef.current = 0;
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

      // Smooth continuous scrolling: straight flat line when result is 0 (never freezes),
      // big smooth cosine-interpolated BVP wave whenever a real pulse result arrives
      let sampleVal = 0;
      const wave = targetWaveformRef.current;
      const bpm = currentBpmRef.current;
      const amp = amplitudeRef.current;

      if (wave && wave.length >= 8 && bpm && bpm >= 42 && bpm <= 180 && amp > 0) {
        const freqHz = bpm / 60;
        phaseRef.current = (phaseRef.current + dt * freqHz * Math.PI * 2) % (Math.PI * 2);
        const normPhase = phaseRef.current / (Math.PI * 2);
        const indexFloat = normPhase * (wave.length - 1);
        const i0 = Math.floor(indexFloat);
        const i1 = (i0 + 1) % wave.length;
        const frac = indexFloat - i0;
        const smoothFrac = (1 - Math.cos(frac * Math.PI)) / 2;
        sampleVal = (wave[i0] * (1 - smoothFrac) + wave[i1] * smoothFrac) * amp;
      } else {
        // Keep phase & scrolling buffer continuously running on exact flat 0 line
        phaseRef.current = (phaseRef.current + dt * Math.PI * 1.4) % (Math.PI * 2);
        sampleVal = 0;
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

        // Stroke smooth rose glowing pulse curve (original style)
        ctx.save();
        ctx.lineWidth = amplitudeRef.current > 0 ? 2.0 : 1.5;
        ctx.strokeStyle = amplitudeRef.current > 0 ? '#f43f5e' : '#64748b';
        ctx.shadowColor = amplitudeRef.current > 0 ? 'rgba(244, 63, 94, 0.8)' : 'transparent';
        ctx.shadowBlur = amplitudeRef.current > 0 ? 6 : 0;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.stroke();
        ctx.restore();

        // Draw moving sweep glow bar so even straight-line mode visibly runs continuously
        const sweepX = ((now * 0.08) % (width + 40)) - 20;
        ctx.save();
        const sweepGrad = ctx.createLinearGradient(sweepX - 24, 0, sweepX + 10, 0);
        sweepGrad.addColorStop(0, 'rgba(244, 63, 94, 0.0)');
        sweepGrad.addColorStop(0.7, amplitudeRef.current > 0 ? 'rgba(244, 63, 94, 0.22)' : 'rgba(148, 163, 184, 0.22)');
        sweepGrad.addColorStop(1, 'rgba(244, 63, 94, 0.0)');
        ctx.fillStyle = sweepGrad;
        ctx.fillRect(sweepX - 24, 0, 34, height);
        ctx.restore();

        // Draw animated pulse indicator dot at active right crest
        ctx.save();
        const pulseAlpha = 0.55 + 0.45 * Math.sin(now / 150);
        const dotColor = amplitudeRef.current > 0 ? `rgba(244, 63, 94, ${pulseAlpha})` : `rgba(148, 163, 184, ${pulseAlpha})`;
        ctx.beginPath();
        ctx.arc(lastX, lastY, 4.5, 0, Math.PI * 2);
        ctx.fillStyle = dotColor;
        ctx.shadowColor = amplitudeRef.current > 0 ? '#f43f5e' : '#94a3b8';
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
  riskAssessment = null,
  peerRiskMap = {},
  isHost = false,
  userName = 'You',
  lastAnalyzedAt = null,
  isDocked = false,
  eligibleCandidates = [],
  selectedAnalysisCandidate = null,
  onSelectAnalysisCandidate = null,
  roomParticipants = [],
  onToggleSecurityPermission,
  onKickParticipant,
  onBlockParticipant,
  updatingPermKey = null,
  moderatingKey = null,
  onOpenPermissionsModal,
  canManageParticipants = false,
  enabledAnalyses = null,
  enableScreenAnalysis = false,
  availableScreenSources = [],
  selectedScreenSourceId = null,
  selectedScreenMeta = null,
  screenSelectionStatus = null,
  screenAnalysisPhase = 'idle',
  screenAnalysisResult = null,
  screenAnalysesBySource = {},
  screenPhasesBySource = {},
  onFocusScreenSource = null,
  onSelectScreenSource = null
}) {
  const [technicalExpanded, setTechnicalExpanded] = useState(false);
  const [analysisDropdownOpen, setAnalysisDropdownOpen] = useState(false);
  const analysisDropdownRef = useRef(null);
  const [backendState, setBackendState] = useState('checking'); // 'checking' | 'connected' | 'unavailable'
  const [backendModules, setBackendModules] = useState(null);
  const [selectedRiskView, setSelectedRiskView] = useState('auto'); // legacy fallback

  useEffect(() => {
    const handleOutside = (e) => {
      if (analysisDropdownRef.current && !analysisDropdownRef.current.contains(e.target)) {
        setAnalysisDropdownOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, []);

  const hasSelectedCandidate = Boolean(selectedAnalysisCandidate && selectedAnalysisCandidate.participant_id);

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

  const showParticipantControls = Boolean(isHost && canManageParticipants);
  const selectedLiveScreen =
    availableScreenSources.find((src) => src.sourceId === selectedScreenSourceId) || null;
  const effectiveSelectedScreen =
    selectedLiveScreen || (selectedScreenMeta?.active ? selectedScreenMeta : null);
  const screenIndicators = resolveScreenStatusIndicators({
    selectionStatus: screenSelectionStatus,
    analysisPhase: screenAnalysisPhase,
    selectedSource: effectiveSelectedScreen
  });

  // Derive visual-only Lip Movement display label (no voice/audio analysis in SecurityPanel)
  const lipReady = backendState !== 'unavailable' && lipStatus !== 'unavailable' && lipData?.status === 'success';
  const lipTrackingLabel =
    backendState === 'unavailable' || lipStatus === 'unavailable' || lipData?.status === 'unavailable'
      ? 'Tracking Unavailable'
      : lipReady
      ? lipData.lip_tracking_status || 'Normal'
      : 'Insufficient Data';

  // Resolve active Unified Risk Dashboard target strictly for the single selected candidate
  const peerRiskList = Object.values(peerRiskMap || {});
  const displayedRisk = hasSelectedCandidate ? riskAssessment : null;
  const displayedTargetLabel = hasSelectedCandidate
    ? `${selectedAnalysisCandidate.display_name} (${selectedAnalysisCandidate.participant_id})`
    : eligibleCandidates.length === 0
    ? 'No candidate screen'
    : 'No screen selected';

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

          {/* ALL SCREENS LIVE ANALYSIS — Host Candidate Screen Selection Dropdown */}
          <section
            ref={analysisDropdownRef}
            data-testid="all-screens-analysis-overview"
            className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5 shadow-xs space-y-2.5"
          >
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 dark:border-slate-800 pb-2.5">
              <div className="flex items-center space-x-2 min-w-0">
                <Layers className="w-4 h-4 text-deepsea-700 dark:text-sky-400 shrink-0" />
                <h3 className="text-xs font-bold uppercase tracking-wider text-deepsea-900 dark:text-white truncate">
                  All Screens Live Analysis
                </h3>
              </div>

              <div className="flex items-center gap-2 shrink-0 ml-auto">
                {isHost ? (
                  <div className="relative shrink-0">
                    <button
                      type="button"
                      data-testid="analysis-candidate-dropdown-btn"
                      aria-haspopup="listbox"
                      aria-expanded={analysisDropdownOpen}
                      aria-label="Select candidate screen for live AI analysis"
                      onClick={() => setAnalysisDropdownOpen((open) => !open)}
                      className="inline-flex items-center space-x-1.5 px-2.5 py-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-[11px] font-semibold text-slate-800 dark:text-slate-100 transition-colors cursor-pointer"
                    >
                      <span className="truncate max-w-[130px]">
                        {hasSelectedCandidate
                          ? selectedAnalysisCandidate.display_name
                          : 'Select Screen'}
                      </span>
                      <ChevronDown
                        className={`w-3.5 h-3.5 text-sky-500 dark:text-sky-400 shrink-0 transition-transform duration-150 ${
                          analysisDropdownOpen ? 'rotate-180' : ''
                        }`}
                      />
                    </button>

                    {analysisDropdownOpen && (
                      <div
                        data-testid="analysis-candidate-dropdown-menu"
                        role="listbox"
                        aria-label="Candidate screens for AI analysis"
                        className="absolute right-0 mt-1.5 w-64 sm:w-72 max-w-[calc(100vw-3rem)] rounded-xl bg-white dark:bg-[#0b111e] border border-slate-200 dark:border-slate-700/90 shadow-2xl p-1.5 z-50 space-y-1"
                      >
                        <div className="px-2 py-1 border-b border-slate-100 dark:border-slate-800">
                          <p className="text-[10px] font-extrabold uppercase tracking-wider text-sky-600 dark:text-sky-400">
                            Screen Selection ({eligibleCandidates.length})
                          </p>
                          <p className="text-[10px] text-slate-500 dark:text-slate-400">
                            Only the selected screen runs active AI analysis.
                          </p>
                        </div>

                        {eligibleCandidates.length === 0 ? (
                          <p className="px-2.5 py-2 text-[11px] text-slate-500 dark:text-slate-400">
                            No candidate screens joined the call yet.
                          </p>
                        ) : (
                          <>
                            {eligibleCandidates.map((cand) => {
                              const isSelected =
                                selectedAnalysisCandidate?.participant_id === cand.participant_id;
                              return (
                                <button
                                  key={cand.participant_id}
                                  type="button"
                                  role="option"
                                  aria-selected={isSelected}
                                  data-testid={`analysis-candidate-option-${cand.participant_id}`}
                                  onClick={() => {
                                    setAnalysisDropdownOpen(false);
                                    if (onSelectAnalysisCandidate) {
                                      onSelectAnalysisCandidate(cand.participant_id);
                                    }
                                  }}
                                  className={`w-full text-left px-2.5 py-2 rounded-lg border transition-all cursor-pointer flex items-center justify-between gap-2 ${
                                    isSelected
                                      ? 'bg-sky-50 dark:bg-sky-950/60 border-sky-400 dark:border-sky-500/70'
                                      : 'bg-slate-50 dark:bg-slate-900/90 border-transparent hover:border-slate-300 dark:hover:border-slate-700'
                                  }`}
                                >
                                  <div className="min-w-0">
                                    <div className="flex items-center space-x-1.5">
                                      <span
                                        className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                                          cand.hasLiveVideo ? 'bg-emerald-500' : 'bg-amber-400'
                                        }`}
                                      />
                                      <span className="text-xs font-bold text-slate-900 dark:text-white truncate">
                                        {cand.display_name}
                                        {cand.is_host ? ' (You · Self)' : ''}
                                      </span>
                                    </div>
                                    <p className="text-[10px] font-mono text-sky-600 dark:text-sky-300 pl-3 break-all">
                                      ID: {cand.participant_id}
                                    </p>
                                  </div>
                                  <span
                                    className={`text-[9px] font-extrabold uppercase px-1.5 py-0.5 rounded shrink-0 ${
                                      isSelected
                                        ? 'bg-sky-500/20 text-sky-700 dark:text-sky-300'
                                        : 'bg-slate-200/70 dark:bg-slate-800 text-slate-600 dark:text-slate-400'
                                    }`}
                                  >
                                    {isSelected ? 'Active' : cand.hasLiveVideo ? 'Ready' : 'No Cam'}
                                  </span>
                                </button>
                              );
                            })}
                            {hasSelectedCandidate && (
                              <button
                                type="button"
                                data-testid="analysis-candidate-clear-btn"
                                onClick={() => {
                                  setAnalysisDropdownOpen(false);
                                  if (onSelectAnalysisCandidate) {
                                    onSelectAnalysisCandidate(null);
                                  }
                                }}
                                className="w-full text-center py-1.5 rounded-lg text-[10px] font-bold text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                              >
                                Stop Active Analysis
                              </button>
                            )}
                          </>
                        )}
                      </div>
                    )}
                  </div>
                ) : (
                  <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-700 shrink-0">
                    Host Controlled
                  </span>
                )}
                <span className="text-[10px] font-semibold text-slate-500 dark:text-slate-400 shrink-0">
                  {eligibleCandidates.length} {eligibleCandidates.length === 1 ? 'screen' : 'screens'}
                </span>
              </div>
            </div>

            {eligibleCandidates.length === 0 ? (
              <div
                data-testid="analysis-empty-no-permission"
                className="rounded-xl p-3 bg-slate-50 dark:bg-slate-800/50 border border-dashed border-slate-300 dark:border-slate-700 text-xs text-slate-600 dark:text-slate-300 space-y-1"
              >
                <p className="font-semibold text-slate-800 dark:text-slate-100">
                  No candidate screens joined yet.
                </p>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  Once candidates join the call, pick a screen from the dropdown to run live AI analysis.
                </p>
              </div>
            ) : !hasSelectedCandidate ? (
              <div
                data-testid="analysis-empty-select-prompt"
                className="rounded-xl p-3 bg-sky-50/70 dark:bg-sky-950/30 border border-sky-200 dark:border-sky-800/70 text-xs text-sky-900 dark:text-sky-200 space-y-1"
              >
                <p className="font-semibold">
                  Select a candidate screen from the dropdown to start live AI analysis.
                </p>
                <p className="text-[11px] text-sky-700 dark:text-sky-300/85">
                  Only one selected screen undergoes active AI analysis at a time.
                </p>
              </div>
            ) : (() => {
              const cand = selectedAnalysisCandidate;
              const entryRisk =
                riskAssessment?.risk_level && backendState !== 'unavailable'
                  ? riskAssessment.risk_level
                  : 'INCONCLUSIVE';
              const entryRiskPct =
                riskAssessment?.risk_score_pct !== null && riskAssessment?.risk_score_pct !== undefined
                  ? `${Math.round(riskAssessment.risk_score_pct)}%`
                  : '--%';
              const entryFaceOk = Boolean(faceData?.face_detected);
              const entryBpm =
                rppgData?.signal_available && rppgData?.heart_rate_bpm
                  ? `${rppgData.heart_rate_bpm} BPM`
                  : rppgStatus === 'collecting'
                  ? 'Collecting'
                  : rppgStatus === 'analyzing'
                  ? 'Analyzing'
                  : '-- BPM';
              const entryDf =
                dfDisplay?.label || (deepfakeStatus === 'analyzing' ? 'Analyzing' : 'Inconclusive');
              const entryLip = lipTrackingLabel || 'Insufficient Data';
              const entryTemp = tempDisplay?.label || 'Insufficient Data';

              const riskPillClass =
                entryRisk === 'HIGH RISK'
                  ? 'bg-rose-500/15 text-rose-600 dark:text-rose-300 border-rose-500/40'
                  : entryRisk === 'MEDIUM RISK'
                  ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/40'
                  : entryRisk === 'LOW RISK'
                  ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/40'
                  : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700';

              return (
                <div
                  data-testid={`screen-analysis-card-${cand.participant_id}`}
                  className="w-full rounded-xl p-3 border bg-sky-50/80 dark:bg-sky-950/40 border-sky-400 dark:border-sky-500/80 ring-1 ring-sky-400/30 space-y-2 transition-all"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center space-x-1.5 flex-wrap gap-y-0.5">
                        <span
                          className={`w-2 h-2 rounded-full shrink-0 ${
                            entryFaceOk ? 'bg-emerald-500' : 'bg-amber-400'
                          }`}
                        />
                        <span className="text-xs font-bold text-slate-900 dark:text-white truncate">
                          {cand.display_name}
                        </span>
                        <span className="text-[9px] font-bold uppercase px-1.5 py-0.5 rounded bg-slate-200/80 dark:bg-slate-700 text-slate-700 dark:text-slate-200 shrink-0">
                          Candidate · Active
                        </span>
                      </div>
                      <p
                        data-testid="active-analysis-participant-id"
                        className="text-[10px] font-mono text-sky-700 dark:text-sky-300 pl-3.5 mt-0.5 break-all"
                      >
                        ID: {cand.participant_id}
                      </p>
                    </div>
                    <span
                      className={`text-[9px] font-extrabold uppercase px-2 py-0.5 rounded-full border shrink-0 ${riskPillClass}`}
                    >
                      {entryRisk} · {entryRiskPct}
                    </span>
                  </div>

                  <div className="grid grid-cols-2 gap-x-3 gap-y-1 text-[10px] text-slate-700 dark:text-slate-200 font-medium pl-3.5 pt-1 border-t border-sky-200/60 dark:border-sky-800/50">
                    <span>
                      Face: <strong>{entryFaceOk ? `${faceData.face_count || 1} Detected` : 'None'}</strong>
                    </span>
                    <span>
                      rPPG: <strong>{entryBpm}</strong>
                    </span>
                    <span>
                      CNN: <strong>{entryDf}</strong>
                    </span>
                    <span>
                      Lip: <strong>{entryLip}</strong>
                    </span>
                    <span className="col-span-2">
                      Consistency / Temporal: <strong>{entryTemp}</strong>
                    </span>
                    <span className="col-span-2">
                      Risk Score: <strong>{entryRisk} ({entryRiskPct})</strong>
                    </span>
                  </div>
                </div>
              );
            })()}
          </section>

          <OverallReviewDashboard
            riskLevelText={riskLevelText}
            displayedRisk={displayedRisk}
            backendState={backendState}
            backendModules={backendModules}
            enabledAnalyses={enabledAnalyses}
            peerRiskList={[]}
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
            temporalData={temporalData}
            temporalStatus={temporalStatus}
          />

          {/* Section 1: Human Liveness Assessment (Interlinked with Landmarks, rPPG & Temporal) */}
          {(() => {
            const hasKeyRegions = Boolean(
              primaryFace?.key_regions &&
                primaryFace.key_regions.forehead &&
                primaryFace.key_regions.left_cheek &&
                primaryFace.key_regions.right_cheek &&
                primaryFace.key_regions.nose_tip
            );
            const realBpm = rppgData?.signal_available && rppgData?.heart_rate_bpm
              ? Number(rppgData.heart_rate_bpm)
              : null;
            const realQuality = rppgData?.signal_quality && rppgData.signal_quality !== 'unavailable'
              ? rppgData.signal_quality
              : null;
            const isTempInconsistent = Boolean(
              temporalData?.status === 'success' &&
                temporalData?.consistency_status &&
                temporalData.consistency_status.toLowerCase().includes('inconsisten')
            );
            const isLiveSupported = Boolean(
              backendState !== 'unavailable' &&
                hasFace &&
                faceCount === 1 &&
                realBpm &&
                (realQuality === 'high' || realQuality === 'medium') &&
                !isTempInconsistent
            );

            let livenessBadge = 'INCONCLUSIVE';
            let livenessBadgeClass = 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950 dark:text-amber-400';
            let livenessStatusText = 'Awaiting face & rPPG data';

            if (backendState === 'unavailable') {
              livenessBadge = 'ANALYSIS UNAVAILABLE';
              livenessBadgeClass = 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-950 dark:text-rose-400';
              livenessStatusText = 'Backend detector unavailable';
            } else if (!hasFace) {
              livenessBadge = 'NO FACE';
              livenessBadgeClass = 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950 dark:text-amber-400';
              livenessStatusText = 'No face visible in camera';
            } else if (faceCount > 1) {
              livenessBadge = 'MULTIPLE FACES';
              livenessBadgeClass = 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-950 dark:text-rose-400';
              livenessStatusText = `${faceCount} faces detected — isolate 1 face`;
            } else if (isLiveSupported) {
              livenessBadge = 'LIVENESS SUPPORTED';
              livenessBadgeClass = 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950 dark:text-emerald-400';
              livenessStatusText = `Live pulse & landmarks active (${realBpm} BPM)`;
            } else if (rppgStatus === 'collecting' || rppgStatus === 'analyzing') {
              livenessBadge = 'EVALUATING';
              livenessBadgeClass = 'bg-sky-50 text-sky-700 border-sky-200 dark:bg-sky-950 dark:text-sky-300';
              livenessStatusText = rppgStatus === 'collecting' ? 'Collecting real frames for rPPG...' : 'Running PhysNet rPPG analysis...';
            } else if (isTempInconsistent) {
              livenessBadge = 'CHECK SIGNAL';
              livenessBadgeClass = 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950 dark:text-amber-400';
              livenessStatusText = 'Temporal inconsistency observed';
            } else if (realBpm && realQuality === 'low') {
              livenessBadge = 'WEAK SIGNAL';
              livenessBadgeClass = 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950 dark:text-amber-400';
              livenessStatusText = `Weak rPPG signal (${realBpm} BPM)`;
            } else {
              livenessBadge = 'FACE DETECTED';
              livenessBadgeClass = 'bg-sky-50 text-sky-700 border-sky-200 dark:bg-sky-950 dark:text-sky-300';
              livenessStatusText = 'Face tracked · awaiting real rPPG pulse';
            }

            return (
              <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 shadow-xs space-y-3">
                <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-2.5">
                  <div className="flex items-center space-x-2">
                    <Shield className="w-4 h-4 text-deepsea-700 dark:text-sky-400" />
                    <h3 className="text-xs font-bold uppercase tracking-wider text-deepsea-900 dark:text-white">
                      Human Liveness Assessment
                    </h3>
                  </div>
                  <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full border ${livenessBadgeClass}`}>
                    {livenessBadge}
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
                    <span className="text-slate-500 dark:text-slate-400">Key rPPG ROIs Tracked:</span>
                    <span className="font-semibold text-slate-800 dark:text-slate-200">
                      {hasKeyRegions ? 'Forehead, Cheeks & Nose' : hasFace ? 'Bounding Box ROI' : 'None'}
                    </span>
                  </div>
                  <div className="flex justify-between py-1 border-b border-slate-50 dark:border-slate-800/60">
                    <span className="text-slate-500 dark:text-slate-400">rPPG Pulse Link:</span>
                    <span className="font-semibold text-slate-800 dark:text-slate-200">
                      {realBpm
                        ? `${realBpm} BPM (${realQuality || 'measured'})`
                        : rppgStatus === 'collecting'
                        ? 'Collecting frames...'
                        : rppgStatus === 'analyzing'
                        ? 'Analyzing...'
                        : 'Not Available'}
                    </span>
                  </div>
                  <div className="flex justify-between py-1 border-b border-slate-50 dark:border-slate-800/60">
                    <span className="text-slate-500 dark:text-slate-400">Liveness Model Status:</span>
                    <span className="font-semibold text-slate-800 dark:text-slate-200 text-right max-w-[58%]">
                      {livenessStatusText}
                    </span>
                  </div>
                </div>
              </section>
            );
          })()}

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
                <span className="text-slate-500 dark:text-slate-400">Pulse Strength (0–100%):</span>
                <span className="font-mono font-bold text-slate-900 dark:text-white">
                  {rppgData?.signal_available && typeof rppgData?.confidence === 'number'
                    ? `${Math.round(Math.max(0, Math.min(1, rppgData.confidence)) * 100)}%`
                    : '0%'}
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

            {/* Smooth BVP Cardiac Waveform Board (original rose style: big wave / low wave / straight line) */}
            {(() => {
              const pulsePct =
                rppgData?.signal_available && typeof rppgData?.confidence === 'number'
                  ? Math.round(Math.max(0, Math.min(1, rppgData.confidence)) * 100)
                  : 0;
              const q = (rppgData?.signal_quality || '').toLowerCase();
              const waveLabel = !rppgData?.signal_available || !rppgData?.heart_rate_bpm
                ? 'STRAIGHT LINE (0%)'
                : q === 'high'
                ? `BIG WAVE · ${pulsePct}%`
                : q === 'medium'
                ? `MEDIUM WAVE · ${pulsePct}%`
                : q === 'low'
                ? `LOW WAVE · ${pulsePct}%`
                : 'STRAIGHT LINE (0%)';
              const hasPulse = rppgData?.signal_available && Boolean(rppgData?.heart_rate_bpm);
              return (
                <div className="pt-2">
                  <div className="flex justify-between items-center text-[10px] text-slate-400 mb-1.5">
                    <div className="flex items-center space-x-1.5">
                      <Activity className={`w-3.5 h-3.5 ${hasPulse ? 'text-rose-500 animate-pulse' : 'text-slate-500'}`} />
                      <span className="font-semibold text-slate-700 dark:text-slate-300">
                        Normalized BVP Waveform (PhysNet)
                      </span>
                    </div>
                    <div className="flex items-center space-x-1.5">
                      <span
                        data-testid="rppg-strength-badge"
                        className={`text-[9px] font-mono px-1.5 py-0.5 rounded-full border ${
                          hasPulse
                            ? 'bg-rose-50 dark:bg-rose-950/60 text-rose-600 dark:text-rose-400 border-rose-200 dark:border-rose-900/50'
                            : 'bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400 border-slate-200 dark:border-slate-700'
                        }`}
                      >
                        {waveLabel}
                      </span>
                      <span className="text-[10px] text-slate-500 font-mono">
                        {rppgData?.frames_processed || 0} Frames
                      </span>
                    </div>
                  </div>

                  {/* Clean waveform animation box — NO text typed inside */}
                  <div className="relative h-20 w-full bg-slate-950 rounded-xl overflow-hidden border border-slate-800/80 shadow-inner">
                    <LiveBvpWaveform rppgData={rppgData} rppgStatus={rppgStatus} />
                  </div>
                </div>
              );
            })()}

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

          {/* Section 3: Lip & Audio Sync Analysis */}
          {(() => {
            const syncStatus = lipData?.audio_video_sync_status || null;
            const syncConsistent = lipData?.sync_consistent;
            const avCorr = typeof lipData?.av_correlation === 'number' ? lipData.av_correlation : null;
            const avOffsetMs = typeof lipData?.estimated_av_offset_ms === 'number' ? lipData.estimated_av_offset_ms : null;

            let lipGrade = 'MEDIUM';
            let lipGradeClass = 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/70 dark:text-amber-300 dark:border-amber-800';
            let lipGradeDetail = 'Checking audio & lip sync...';

            if (backendState === 'unavailable' || lipStatus === 'unavailable' || lipData?.status === 'unavailable') {
              lipGrade = 'MEDIUM';
              lipGradeClass = 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-950/70 dark:text-rose-300 dark:border-rose-800';
              lipGradeDetail = 'Tracking unavailable';
            } else if (syncStatus === 'Possible Inconsistency' || syncConsistent === false) {
              lipGrade = 'MEDIUM';
              lipGradeClass = 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-950/70 dark:text-rose-300 dark:border-rose-800';
              lipGradeDetail = avOffsetMs !== null && Math.abs(avOffsetMs) >= 250
                ? `Mismatch / Delay (${Math.round(Math.abs(avOffsetMs))} ms)`
                : 'Audio & lip movement out of sync';
            } else if (syncConsistent === true && avCorr !== null && avCorr >= 0.55) {
              lipGrade = 'HIGH';
              lipGradeClass = 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/70 dark:text-emerald-300 dark:border-emerald-800';
              lipGradeDetail = `Strong alignment (r=${avCorr.toFixed(2)})`;
            } else if (syncStatus === 'Normal' || syncConsistent === true) {
              lipGrade = 'GOOD';
              lipGradeClass = 'bg-sky-50 text-sky-700 border-sky-200 dark:bg-sky-950/70 dark:text-sky-300 dark:border-sky-800';
              lipGradeDetail = avCorr !== null
                ? `Good alignment (r=${avCorr.toFixed(2)})`
                : 'Audio & lips aligned';
            } else if (lipReady) {
              lipGrade = 'MEDIUM';
              lipGradeClass = 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/70 dark:text-amber-300 dark:border-amber-800';
              lipGradeDetail = avCorr !== null
                ? `Stabilizing sync (r=${avCorr.toFixed(2)})`
                : 'Collecting audio & lip overlap...';
            }

            return (
              <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 shadow-xs space-y-3">
                <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-2.5">
                  <div className="flex items-center space-x-2">
                    <Activity className="w-4 h-4 text-deepsea-700 dark:text-sky-400" />
                    <h3 className="text-xs font-bold uppercase tracking-wider text-deepsea-900 dark:text-white">
                      Lip &amp; Audio Sync Analysis
                    </h3>
                  </div>
                  <span
                    data-testid="lip-sync-grade-badge"
                    className={`text-[10px] font-extrabold px-2.5 py-0.5 rounded-full border uppercase tracking-wider ${lipGradeClass}`}
                  >
                    {lipGrade}
                  </span>
                </div>

                <div className="space-y-2 text-xs">
                  <div className="flex justify-between py-1 border-b border-slate-50 dark:border-slate-800/60">
                    <span className="text-slate-500 dark:text-slate-400">Audio &amp; Lip Sync Result:</span>
                    <span className="font-bold text-slate-900 dark:text-white text-right">
                      {lipGrade} — {lipGradeDetail}
                    </span>
                  </div>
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
                    <span className="text-slate-500 dark:text-slate-400">A/V Correlation / Offset:</span>
                    <span className="font-mono font-semibold text-slate-700 dark:text-slate-300">
                      {avCorr !== null
                        ? `r=${avCorr.toFixed(2)}${avOffsetMs !== null ? ` (${avOffsetMs >= 0 ? '+' : ''}${Math.round(avOffsetMs)} ms)` : ''}`
                        : 'Insufficient Data'}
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
            );
          })()}

          {/* Section 4: Temporal Analysis (Step 5) */}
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
                <span className="text-slate-500 dark:text-slate-400">rPPG / CNN / Lip:</span>
                <span className="font-mono text-[11px] font-semibold text-slate-700 dark:text-slate-300">
                  {backendState === 'unavailable'
                    ? 'Unavailable'
                    : `${tempRppgAvail === 'Available' ? 'rPPG:OK' : 'rPPG:--'} | ${tempCnnAvail === 'Available' ? 'CNN:OK' : 'CNN:--'} | ${tempLipAvail === 'Available' ? 'Lip:OK' : 'Lip:--'}`}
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
                  {temporalData.facial_behaviour.lighting_adaptation_detected && (
                    <span>Lighting: <strong>Ambient Shift (Normal)</strong></span>
                  )}
                </div>
              )}
            </div>

            <div className="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/80 dark:border-slate-700/60 text-[11px] text-slate-600 dark:text-slate-300 leading-snug">
              <strong>Scientific Limitation:</strong> Normal blinking, expressions, and lighting adaptation are tolerated as human behaviour. Blinking or tracking continuity alone cannot prove authenticity, and missing models never trigger manipulation flags.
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
                    <span className="text-slate-500">Lip Movement Tracking:</span>
                    <span className="font-mono text-slate-700 dark:text-slate-300">
                      {`Lip: ${lipTrackingLabel}`}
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
                      {riskLevelText} ({Math.min(displayedRisk?.active_modules_count || 0, 6)}/6 modules)
                    </span>
                  </div>
                </div>
              </div>
            )}
          </section>

          {/* Dedicated Shared Screen Analysis Section (shows ALL active shared screens, separate from Manage All) */}
          {enableScreenAnalysis && (
            <section
              data-testid="shared-screen-analysis-section"
              className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 shadow-xs space-y-3"
            >
              <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-2">
                <div className="flex items-center space-x-2">
                  <Monitor className="w-4 h-4 text-deepsea-700 dark:text-sky-400" />
                  <h3 className="text-xs font-bold uppercase tracking-wider text-deepsea-900 dark:text-white">
                    Shared Screen Analysis ({availableScreenSources.length || Object.keys(screenAnalysesBySource).length})
                  </h3>
                </div>
                <span className="text-[10px] font-bold px-2 py-0.5 rounded-full border bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700">
                  {availableScreenSources.length > 0 ? 'MONITORING ALL' : (screenIndicators.secondaryLabel || screenIndicators.primaryLabel)}
                </span>
              </div>

              {(() => {
                const mergedMap = new Map();
                availableScreenSources.forEach((src) => {
                  mergedMap.set(src.sourceId, {
                    sourceId: src.sourceId,
                    label: src.label,
                    ownerName: src.isLocal ? `${userName || 'You'} (You)` : (src.ownerName || 'Participant'),
                    displaySurface: src.displaySurface || null,
                    width: src.width || null,
                    height: src.height || null,
                    isLive: true,
                    phase: screenPhasesBySource[src.sourceId] || 'analyzing',
                    result: screenAnalysesBySource[src.sourceId] || null
                  });
                });
                Object.entries(screenAnalysesBySource || {}).forEach(([sid, res]) => {
                  if (!mergedMap.has(sid) && res) {
                    mergedMap.set(sid, {
                      sourceId: sid,
                      label: res.source_label || sid,
                      ownerName: res.owner_name || 'Participant',
                      displaySurface: res.display_surface || null,
                      width: res.resolution?.width || null,
                      height: res.resolution?.height || null,
                      isLive: true,
                      phase: screenPhasesBySource[sid] || 'active',
                      result: res
                    });
                  }
                });
                const cards = Array.from(mergedMap.values());

                if (cards.length === 0) {
                  return (
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">
                      No active shared screens in this call yet. Every shared screen will appear and be analyzed automatically here.
                    </p>
                  );
                }

                return (
                  <div className="space-y-2">
                    {cards.map((card) => {
                      const r = card.result;
                      const resText =
                        r?.resolution?.width && r?.resolution?.height
                          ? `${r.resolution.width}×${r.resolution.height}`
                          : card.width && card.height
                          ? `${card.width}×${card.height}`
                          : null;
                      const phaseColor =
                        card.phase === 'active'
                          ? 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800'
                          : card.phase === 'unavailable'
                          ? 'bg-rose-50 dark:bg-rose-950/60 text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-800'
                          : 'bg-amber-50 dark:bg-amber-950/60 text-amber-700 dark:text-amber-300 border-amber-200 dark:border-amber-800';

                      return (
                        <div
                          key={card.sourceId}
                          data-testid={`shared-screen-card-${card.sourceId}`}
                          className="rounded-xl p-3 bg-slate-50 dark:bg-slate-800/60 border border-slate-200/80 dark:border-slate-700/70 space-y-2 text-[11px]"
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <p className="font-bold text-slate-900 dark:text-white truncate">{card.label}</p>
                              <p className="text-[10px] text-slate-500 dark:text-slate-400 truncate">
                                Owner: {card.ownerName}
                                {card.displaySurface ? ` · ${card.displaySurface}` : ''}
                                {resText ? ` · ${resText}` : ''}
                              </p>
                            </div>
                            <span className={`text-[9px] font-extrabold uppercase px-1.5 py-0.5 rounded-full border shrink-0 ${phaseColor}`}>
                              {card.phase === 'active' ? 'Active' : card.phase === 'unavailable' ? 'Unavailable' : 'Analyzing'}
                            </span>
                          </div>

                          {r ? (
                            <div className="space-y-1 border-t border-slate-200/70 dark:border-slate-700/60 pt-1.5">
                              <div className="flex justify-between gap-2">
                                <span className="text-slate-500 dark:text-slate-400">Activity:</span>
                                <span className={`font-bold ${r.unexpected_change_detected ? 'text-rose-600 dark:text-rose-400' : 'text-slate-800 dark:text-white'}`}>
                                  {r.activity_state || 'Monitoring'}
                                </span>
                              </div>
                              {r.visual_content_profile && (
                                <div className="flex justify-between gap-2">
                                  <span className="text-slate-500 dark:text-slate-400">Profile:</span>
                                  <span className="font-semibold text-slate-700 dark:text-slate-200 truncate">
                                    {r.visual_content_profile}
                                  </span>
                                </div>
                              )}
                              <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-[10px] text-slate-600 dark:text-slate-300">
                                {r.frame_change_score !== null && r.frame_change_score !== undefined && (
                                  <span>Diff: <strong>{Number(r.frame_change_score).toFixed(3)}</strong></span>
                                )}
                                <span>Switches: <strong>{r.switch_count_in_window ?? 0}</strong></span>
                                {r.external_overlay_or_split_detected && (
                                  <span className="text-amber-600 dark:text-amber-400 font-bold">Split/Overlay</span>
                                )}
                              </div>
                              {Array.isArray(r.observations) && r.observations.length > 0 && (
                                <p className="text-[10px] text-slate-500 dark:text-slate-400 leading-snug pt-0.5">
                                  {r.observations[0]}
                                </p>
                              )}
                            </div>
                          ) : (
                            <p className="text-[10px] text-slate-500 dark:text-slate-400 italic">
                              Capturing frames for visual screen analysis...
                            </p>
                          )}

                          <div className="flex items-center gap-2 pt-0.5">
                            {onFocusScreenSource && (
                              <button
                                type="button"
                                onClick={() => onFocusScreenSource(card.sourceId)}
                                className="px-2 py-1 rounded-lg text-[10px] font-bold bg-sky-500/15 text-sky-700 dark:text-sky-300 border border-sky-500/30 hover:bg-sky-500/25 cursor-pointer"
                              >
                                Full Size in Call
                              </button>
                            )}
                            {onSelectScreenSource && selectedScreenSourceId !== card.sourceId && (
                              <button
                                type="button"
                                onClick={() => onSelectScreenSource(card.sourceId)}
                                className="px-2 py-1 rounded-lg text-[10px] font-semibold bg-slate-200/70 dark:bg-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-300/80 dark:hover:bg-slate-600 cursor-pointer"
                              >
                                Set Primary
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                );
              })()}
            </section>
          )}

          {/* Separate Participant Access & Moderation Section (ZERO screen details inside) */}
          {showParticipantControls && (
            <section
              data-testid="participant-moderation-section"
              className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 shadow-xs space-y-2.5"
            >
              <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-2">
                <div className="flex items-center space-x-2">
                  <Users className="w-4 h-4 text-deepsea-700 dark:text-sky-400" />
                  <h3 className="text-xs font-bold uppercase tracking-wider text-deepsea-900 dark:text-white">
                    Participant Security Access
                  </h3>
                </div>
                {onOpenPermissionsModal && (
                  <button
                    type="button"
                    data-testid="security-panel-manage-all-btn"
                    onClick={onOpenPermissionsModal}
                    className="text-[11px] font-bold px-2.5 py-1 rounded-lg bg-sky-50 dark:bg-sky-950/60 text-deepsea-700 dark:text-sky-300 border border-sky-200/80 dark:border-sky-800/70 hover:bg-sky-100 dark:hover:bg-sky-900/60 transition-colors cursor-pointer"
                  >
                    Manage All
                  </button>
                )}
              </div>

              {roomParticipants.filter((p) => !p.is_host).length === 0 ? (
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  No external participants joined yet. AI Security is Host-only by default.
                </p>
              ) : (
                <div className="space-y-1.5">
                  {roomParticipants
                    .filter((p) => !p.is_host)
                    .map((p) => {
                      const pid = p.participant_id || `P-${String(p.participant_record_id || p.user_id).padStart(6, '0')}`;
                      const busy = updatingPermKey === pid || moderatingKey === pid;
                      const isBlocked = Boolean(p.is_blocked);
                      const isActive = Boolean(p.is_active) && !isBlocked;
                      return (
                        <div
                          key={pid}
                          className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/70 dark:border-slate-700/60 text-xs"
                        >
                          <div className="min-w-0">
                            <p className="font-semibold text-slate-800 dark:text-white truncate">{p.display_name}</p>
                            <p className="text-[10px] font-mono text-sky-600 dark:text-sky-300 break-all">ID: {pid}</p>
                            <p className="text-[10px] text-slate-500 dark:text-slate-400">
                              {isBlocked
                                ? 'Blocked for room'
                                : isActive
                                ? p.can_view_security
                                  ? 'Privilege ON'
                                  : 'Restricted'
                                : 'Left call'}
                            </p>
                          </div>
                          <div className="flex items-center space-x-1.5 shrink-0">
                            {onToggleSecurityPermission && !isBlocked && (
                              <button
                                type="button"
                                disabled={busy || !isActive}
                                onClick={() => onToggleSecurityPermission(p)}
                                className={`inline-flex items-center space-x-1 px-2 py-1 rounded-lg text-[11px] font-bold border transition-colors cursor-pointer disabled:opacity-45 ${
                                  p.can_view_security
                                    ? 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800'
                                    : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700'
                                }`}
                              >
                                {p.can_view_security ? <Unlock className="w-3 h-3" /> : <Lock className="w-3 h-3" />}
                                <span>{updatingPermKey === pid ? '...' : p.can_view_security ? 'ON' : 'OFF'}</span>
                              </button>
                            )}
                            {onKickParticipant && isActive && (
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => onKickParticipant(p)}
                                title={`Cut ${p.display_name} (${pid}) from call`}
                                className="inline-flex items-center space-x-1 px-2 py-1 rounded-lg text-[11px] font-bold bg-amber-50 dark:bg-amber-950/60 text-amber-700 dark:text-amber-300 border border-amber-200 dark:border-amber-800 hover:bg-amber-100 cursor-pointer disabled:opacity-45"
                              >
                                <PhoneOff className="w-3 h-3" />
                                <span>Cut</span>
                              </button>
                            )}
                            {onBlockParticipant && !isBlocked && (
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => onBlockParticipant(p)}
                                title={`Block ${p.display_name} (${pid}) from rejoining room`}
                                className="inline-flex items-center space-x-1 px-2 py-1 rounded-lg text-[11px] font-bold bg-rose-50 dark:bg-rose-950/60 text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-800 hover:bg-rose-100 cursor-pointer disabled:opacity-45"
                              >
                                <Ban className="w-3 h-3" />
                                <span>Block</span>
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                </div>
              )}
            </section>
          )}

        </div>
      </aside>
    </>
  );
}
