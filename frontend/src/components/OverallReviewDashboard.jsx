import React from 'react';
import { Shield, Cpu } from 'lucide-react';

const RACING_SEGMENT_COUNT = 22;

export const CORE_MODEL_KEYS = [
  'face_detection',
  'facial_landmarks',
  'rppg',
  'deepfake_cnn'
];

export const TEMPORAL_MODEL_KEYS = [
  'head_rotation',
  'lip_movement',
  'temporal_analysis'
];

/**
 * Resolves the racing-style segmented bar state directly from real backend risk assessment outputs.
 * Never fabricates a numerical score when the backend returns uncalibrated categories.
 */
export function resolveRacingRiskState(riskLevelText, displayedRisk, backendState) {
  const effectiveLevel = backendState === 'unavailable' ? 'INCONCLUSIVE' : (riskLevelText || 'INCONCLUSIVE');
  const hasCalibratedScore = Boolean(
    effectiveLevel !== 'INCONCLUSIVE' &&
      typeof displayedRisk?.risk_score_pct === 'number' &&
      !Number.isNaN(displayedRisk.risk_score_pct) &&
      displayedRisk?.score_calibrated !== false
  );

  const calibratedPct = hasCalibratedScore
    ? Math.max(0, Math.min(100, Math.round(displayedRisk.risk_score_pct)))
    : null;

  switch (effectiveLevel) {
    case 'LOW RISK':
      return {
        label: 'LOW RISK',
        tone: 'green',
        activeCount: calibratedPct !== null ? Math.max(1, Math.round((calibratedPct / 100) * RACING_SEGMENT_COUNT)) : 7,
        calibratedPct,
        badgeClass: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/45 shadow-[0_0_12px_rgba(16,185,129,0.2)]',
        dotClass: 'bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.9)]',
        activeSegmentClass: 'bg-emerald-400 border-emerald-300/75 shadow-[0_0_10px_rgba(52,211,153,0.75)]'
      };
    case 'MEDIUM RISK':
      return {
        label: 'MEDIUM RISK',
        tone: 'yellow',
        activeCount: calibratedPct !== null ? Math.max(1, Math.round((calibratedPct / 100) * RACING_SEGMENT_COUNT)) : 14,
        calibratedPct,
        badgeClass: 'bg-yellow-500/15 text-yellow-300 border-yellow-400/50 shadow-[0_0_12px_rgba(250,204,21,0.2)]',
        dotClass: 'bg-yellow-400 shadow-[0_0_8px_rgba(250,204,21,0.9)]',
        activeSegmentClass: 'bg-yellow-400 border-yellow-200/80 shadow-[0_0_10px_rgba(250,204,21,0.78)]'
      };
    case 'HIGH RISK':
      return {
        label: 'HIGH RISK',
        tone: 'red',
        activeCount: calibratedPct !== null ? Math.max(1, Math.round((calibratedPct / 100) * RACING_SEGMENT_COUNT)) : RACING_SEGMENT_COUNT,
        calibratedPct,
        badgeClass: 'bg-red-500/20 text-red-300 border-red-500/55 shadow-[0_0_14px_rgba(239,68,68,0.28)]',
        dotClass: 'bg-red-500 shadow-[0_0_8px_rgba(239,68,68,0.9)] animate-pulse',
        activeSegmentClass: 'bg-red-500 border-red-300/80 shadow-[0_0_12px_rgba(239,68,68,0.88)]'
      };
    default:
      return {
        label: 'INCONCLUSIVE',
        tone: 'grey',
        activeCount: 6,
        calibratedPct: null,
        badgeClass: 'bg-slate-800/90 text-slate-300 border-slate-600/75',
        dotClass: 'bg-slate-400',
        activeSegmentClass: 'bg-slate-600/65 border-slate-500/45 shadow-none'
      };
  }
}

function makeStatusItem(key, name, color, statusText, description) {
  return { key, name, color, statusText, description };
}

function checkBackendModuleReady(backendModules, apiKey, displayName) {
  if (!backendModules) {
    return makeStatusItem(apiKey, displayName, 'yellow', 'Checking', 'Verifying backend module');
  }
  const raw = backendModules[apiKey];
  if (!raw || raw === 'not_implemented') {
    return makeStatusItem(apiKey, displayName, 'grey', 'Not Configured', 'Module disabled on server');
  }
  if (
    raw === 'unavailable' ||
    raw === 'error' ||
    raw === 'missing_weights' ||
    raw === 'model_missing' ||
    raw === 'closed' ||
    raw === 'failed'
  ) {
    return makeStatusItem(apiKey, displayName, 'red', 'Unavailable', `Backend: ${raw.replace('_', ' ')}`);
  }
  if (raw === 'uninitialized' || raw === 'initializing') {
    return makeStatusItem(apiKey, displayName, 'yellow', 'Processing', 'Initializing model');
  }
  return null; // Ready/active — proceed to live telemetry check
}

function resolveRemoteModuleStatus(key, name, displayedRisk) {
  const mod =
    displayedRisk?.module_status?.[key] ||
    (key === 'lip_movement'
      ? displayedRisk?.module_status?.lip_audio_sync || displayedRisk?.module_status?.lip_analysis
      : null);
  if (!mod) {
    return makeStatusItem(key, name, 'yellow', 'Insufficient Data', 'Awaiting peer update');
  }
  if (mod.status === 'Unavailable') {
    return makeStatusItem(key, name, 'red', 'Unavailable', mod.summary || 'Stream unavailable');
  }
  if (mod.status === 'Insufficient Data') {
    return makeStatusItem(key, name, 'yellow', 'Insufficient Data', mod.summary || 'Collecting frames');
  }
  if (mod.available) {
    return makeStatusItem(key, name, 'green', 'Active', mod.summary || 'Operational');
  }
  return makeStatusItem(key, name, 'yellow', 'Limited', mod.summary || 'Limited telemetry');
}

/**
 * Resolves AI Security Dashboard module statuses from GET /api/status plus live pipeline telemetry.
 * Note: Speaker voice monitoring is strictly separated into pre-interview verification and bottom popup alerts.
 */
export function resolveAllModuleStatuses({
  backendState,
  backendModules,
  enabledAnalyses = null,
  isViewingRemotePeer,
  displayedRisk,
  analysisState,
  faceData,
  rppgData,
  rppgStatus,
  deepfakeData,
  deepfakeStatus,
  lipData,
  lipStatus,
  temporalData,
  temporalStatus
}) {
  const definitions = [
    { key: 'face_detection', name: 'Face Detection', apiKey: 'face_detection', optionKey: 'face_liveness' },
    { key: 'facial_landmarks', name: 'Facial Landmark Tracking', apiKey: 'face_detection', optionKey: 'face_liveness' },
    { key: 'rppg', name: 'PhysNet rPPG', apiKey: 'rppg', optionKey: 'face_liveness' },
    { key: 'deepfake_cnn', name: 'Deepfake CNN Detection', apiKey: 'deepfake_detection', optionKey: 'deepfake' },
    { key: 'head_rotation', name: 'Head Rotation Analysis', apiKey: 'temporal_analysis', optionKey: 'temporal' },
    { key: 'lip_movement', name: 'Lip Movement Analysis', apiKey: 'lip_analysis', optionKey: 'lip' },
    { key: 'temporal_analysis', name: 'Temporal Analysis', apiKey: 'temporal_analysis', optionKey: 'temporal' }
  ];

  const byKey = {};

  definitions.forEach(({ key, name, apiKey, optionKey }) => {
    if (Array.isArray(enabledAnalyses) && !enabledAnalyses.includes(optionKey)) {
      byKey[key] = makeStatusItem(key, name, 'grey', 'Disabled', 'Not enabled for room');
      return;
    }

    if (isViewingRemotePeer) {
      byKey[key] = resolveRemoteModuleStatus(key, name, displayedRisk);
      return;
    }

    if (backendState === 'unavailable') {
      byKey[key] = makeStatusItem(key, name, 'red', 'Unavailable', 'AI backend offline');
      return;
    }

    if (backendState === 'checking') {
      byKey[key] = makeStatusItem(key, name, 'yellow', 'Checking', 'Connecting to backend');
      return;
    }

    const backendBlocked = checkBackendModuleReady(backendModules, apiKey, name);
    if (backendBlocked) {
      byKey[key] = { ...backendBlocked, key, name };
      return;
    }

    // Backend /api/status confirms service is initialized ("active" / "ready").
    // Now inspect real live execution telemetry before marking Active (GREEN).
    switch (key) {
      case 'face_detection': {
        if (analysisState === 'unavailable') {
          byKey[key] = makeStatusItem(key, name, 'red', 'Unavailable', 'Detection call failed');
        } else if (faceData?.face_detected) {
          byKey[key] = makeStatusItem(key, name, 'green', 'Active', `Tracking ${faceData.face_count || 1} face(s)`);
        } else {
          byKey[key] = makeStatusItem(
            key,
            name,
            'yellow',
            'Insufficient Data',
            faceData ? 'No face in frame' : 'Awaiting camera frames'
          );
        }
        break;
      }
      case 'facial_landmarks': {
        const lmCount = faceData?.faces?.[0]?.landmark_count || 0;
        if (analysisState === 'unavailable') {
          byKey[key] = makeStatusItem(key, name, 'red', 'Unavailable', 'Landmark tracker failed');
        } else if (faceData?.face_detected && lmCount >= 400) {
          byKey[key] = makeStatusItem(key, name, 'green', 'Active', `${lmCount} 3D landmarks`);
        } else {
          byKey[key] = makeStatusItem(key, name, 'yellow', 'Insufficient Data', 'Awaiting 3D mesh');
        }
        break;
      }
      case 'rppg': {
        if (rppgStatus === 'error' || rppgStatus === 'unavailable' || rppgData?.status === 'error') {
          byKey[key] = makeStatusItem(key, name, 'red', 'Error', 'PhysNet inference failed');
        } else if (rppgData?.status === 'success' && rppgData?.signal_available) {
          byKey[key] = makeStatusItem(
            key,
            name,
            'green',
            'Active',
            rppgData.heart_rate_bpm ? `${rppgData.heart_rate_bpm} BPM pulse` : 'Pulse signal locked'
          );
        } else if (rppgStatus === 'collecting' || rppgStatus === 'analyzing') {
          byKey[key] = makeStatusItem(key, name, 'yellow', 'Processing', 'Collecting pulse buffer');
        } else {
          byKey[key] = makeStatusItem(key, name, 'yellow', 'Insufficient Data', 'Awaiting stable face');
        }
        break;
      }
      case 'deepfake_cnn': {
        if (deepfakeStatus === 'unavailable' || deepfakeData?.status === 'error') {
          byKey[key] = makeStatusItem(key, name, 'red', 'Unavailable', 'CNN inference unavailable');
        } else if (
          deepfakeData?.status === 'success' &&
          deepfakeData?.prediction &&
          deepfakeData.prediction !== 'Inconclusive'
        ) {
          byKey[key] = makeStatusItem(key, name, 'green', 'Active', 'EfficientNet-B4 active');
        } else if (deepfakeStatus === 'analyzing') {
          byKey[key] = makeStatusItem(key, name, 'yellow', 'Processing', 'Evaluating face frame');
        } else {
          byKey[key] = makeStatusItem(
            key,
            name,
            'yellow',
            deepfakeData?.prediction === 'Inconclusive' ? 'Limited' : 'Insufficient Data',
            deepfakeData?.prediction === 'Inconclusive' ? 'Boundary prediction' : 'Awaiting face crop'
          );
        }
        break;
      }
      case 'head_rotation': {
        const headState = temporalData?.facial_behaviour?.head_movement_state;
        if (temporalStatus === 'unavailable' || temporalData?.status === 'error') {
          byKey[key] = makeStatusItem(key, name, 'red', 'Unavailable', 'Head pose unavailable');
        } else if (temporalData?.status === 'success' && headState && headState !== 'Insufficient Data') {
          byKey[key] = makeStatusItem(key, name, 'green', 'Active', headState);
        } else {
          byKey[key] = makeStatusItem(key, name, 'yellow', 'Insufficient Data', 'Collecting pose samples');
        }
        break;
      }
      case 'lip_movement': {
        if (lipStatus === 'unavailable' || lipData?.status === 'unavailable') {
          byKey[key] = makeStatusItem(key, name, 'red', 'Unavailable', 'Lip tracking unavailable');
        } else if (lipData?.status === 'success') {
          byKey[key] = makeStatusItem(
            key,
            name,
            'green',
            'Active',
            lipData.mouth_activity_state || lipData.lip_tracking_status || 'Tracking mouth dynamics'
          );
        } else {
          byKey[key] = makeStatusItem(key, name, 'yellow', 'Insufficient Data', 'Collecting lip frames');
        }
        break;
      }
      case 'temporal_analysis': {
        if (temporalStatus === 'unavailable' || temporalData?.status === 'error') {
          byKey[key] = makeStatusItem(key, name, 'red', 'Unavailable', 'Temporal engine failed');
        } else if (temporalData?.status === 'success') {
          byKey[key] = makeStatusItem(
            key,
            name,
            'green',
            'Active',
            temporalData.temporal_status || 'Consistent sequence'
          );
        } else {
          byKey[key] = makeStatusItem(key, name, 'yellow', 'Processing', 'Building frame window');
        }
        break;
      }
      default:
        byKey[key] = makeStatusItem(key, name, 'grey', 'Not Configured', 'Unknown module');
    }
  });

  const coreModels = CORE_MODEL_KEYS.map((k) => byKey[k]);
  const temporalModels = TEMPORAL_MODEL_KEYS.map((k) => byKey[k]);
  const activeCount = [...coreModels, ...temporalModels].filter((m) => m.color === 'green').length;
  const totalCount = coreModels.length + temporalModels.length;

  return { coreModels, temporalModels, activeCount, totalCount };
}

const COLOR_STYLES = {
  green: {
    light: 'bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.9)]',
    badge: 'text-emerald-300 bg-emerald-500/15 border-emerald-500/35'
  },
  yellow: {
    light: 'bg-yellow-400 shadow-[0_0_8px_rgba(250,204,21,0.85)] animate-pulse',
    badge: 'text-yellow-300 bg-yellow-500/15 border-yellow-400/35'
  },
  red: {
    light: 'bg-red-500 shadow-[0_0_8px_rgba(239,68,68,0.85)]',
    badge: 'text-red-300 bg-red-500/15 border-red-500/35'
  },
  grey: {
    light: 'bg-slate-500',
    badge: 'text-slate-400 bg-slate-800/80 border-slate-700'
  }
};

function ModuleStatusRow({ item }) {
  const theme = COLOR_STYLES[item.color] || COLOR_STYLES.grey;
  return (
    <div
      className="bg-[#04070d] border border-slate-800/90 rounded-xl px-2.5 py-2 space-y-1 min-w-0"
      data-module-key={item.key}
      data-status-color={item.color}
    >
      <div className="flex items-center gap-1.5 min-w-0">
        <span className={`w-2 h-2 rounded-full shrink-0 ${theme.light}`} aria-hidden="true" />
        <span className="text-[11px] font-bold text-slate-100 leading-tight truncate" title={item.name}>
          {item.name}
        </span>
      </div>

      <div className="flex items-center gap-1.5 min-w-0 pl-3.5">
        <span className={`text-[9px] font-bold uppercase tracking-wide px-1.5 py-0.5 rounded border whitespace-nowrap shrink-0 ${theme.badge}`}>
          {item.statusText}
        </span>
        {item.description && (
          <span className="text-[9.5px] text-slate-400 leading-tight truncate min-w-0" title={item.description}>
            {item.description}
          </span>
        )}
      </div>
    </div>
  );
}

/**
 * OverallReviewDashboard — Digital racing-meter risk indicator + 2-column split Model Status.
 */
export default function OverallReviewDashboard({
  riskLevelText = 'INCONCLUSIVE',
  displayedRisk = null,
  backendState = 'checking',
  backendModules = null,
  enabledAnalyses = null,
  peerRiskList = [],
  selectedRiskView = 'auto',
  onSelectRiskView,
  isHost = false,
  userName = 'You',
  displayedTargetLabel = '',
  analysisState = 'inconclusive',
  faceData = null,
  rppgData = null,
  rppgStatus = 'idle',
  deepfakeData = null,
  deepfakeStatus = 'idle',
  lipData = null,
  lipStatus = 'idle',
  temporalData = null,
  temporalStatus = 'idle'
}) {
  const isViewingRemotePeer = Boolean(
    selectedRiskView !== 'local' &&
      peerRiskList.length > 0 &&
      ((selectedRiskView === 'auto' && isHost) || peerRiskList.some((p) => p.peerId === selectedRiskView))
  );

  const racing = resolveRacingRiskState(riskLevelText, displayedRisk, backendState);
  const { coreModels, temporalModels, activeCount, totalCount } = resolveAllModuleStatuses({
    backendState,
    backendModules,
    enabledAnalyses,
    isViewingRemotePeer,
    displayedRisk,
    analysisState,
    faceData,
    rppgData,
    rppgStatus,
    deepfakeData,
    deepfakeStatus,
    lipData,
    lipStatus,
    temporalData,
    temporalStatus
  });

  return (
    <div className="space-y-4 w-full min-w-0">
      {/* ── 1. OVERALL REVIEW – RACING-STYLE RISK BAR ── */}
      <section
        className="rounded-2xl border border-slate-800 bg-[#05080f] p-4 shadow-xl space-y-3.5"
        aria-label="Overall Review Risk Meter"
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center space-x-2 min-w-0">
            <Shield className="w-4 h-4 text-sky-400 shrink-0" />
            <div className="min-w-0">
              <h3 className="text-xs font-extrabold uppercase tracking-[0.14em] text-white">
                OVERALL REVIEW
              </h3>
              {displayedTargetLabel && (
                <p className="text-[10px] text-slate-400 truncate" data-testid="overall-review-target-label">
                  {displayedTargetLabel}
                </p>
              )}
            </div>
          </div>

          <div className="flex items-center space-x-1.5 shrink-0">
            <span
              className={`inline-flex items-center space-x-1.5 text-[10px] font-extrabold px-2.5 py-1 rounded-full border uppercase tracking-wider ${racing.badgeClass}`}
            >
              <span className={`w-1.5 h-1.5 rounded-full ${racing.dotClass}`} />
              <span>{racing.label}</span>
            </span>
            <span
              data-testid="overall-risk-percentage"
              className="text-[10px] font-mono font-bold tabular-nums px-1.5 py-0.5 rounded bg-slate-900/90 border border-slate-700/80 text-slate-200"
              title="Final analysis score (updates every 5 seconds)"
            >
              {racing.calibratedPct !== null ? `${racing.calibratedPct}%` : '--%'}
            </span>
          </div>
        </div>

        {/* Participant Switcher (when remote telemetry is present) */}
        {peerRiskList.length > 0 && onSelectRiskView && (
          <div className="flex items-center space-x-1.5 overflow-x-auto pb-0.5">
            <button
              type="button"
              onClick={() => onSelectRiskView('local')}
              className={`px-2 py-1 rounded-lg text-[10px] font-semibold border cursor-pointer shrink-0 transition-colors ${
                selectedRiskView === 'local' || (selectedRiskView === 'auto' && !isHost)
                  ? 'bg-sky-500/20 text-sky-300 border-sky-500/50'
                  : 'bg-slate-900 text-slate-400 border-slate-800 hover:text-slate-200'
              }`}
            >
              Local ({userName})
            </button>
            {peerRiskList.map((peer) => {
              const isActive =
                selectedRiskView === peer.peerId ||
                (selectedRiskView === 'auto' && isHost && peerRiskList[0]?.peerId === peer.peerId);
              return (
                <button
                  key={peer.peerId}
                  type="button"
                  onClick={() => onSelectRiskView(peer.peerId)}
                  className={`px-2 py-1 rounded-lg text-[10px] font-semibold border cursor-pointer shrink-0 transition-colors ${
                    isActive
                      ? 'bg-sky-500/20 text-sky-300 border-sky-500/50'
                      : 'bg-slate-900 text-slate-400 border-slate-800 hover:text-slate-200'
                  }`}
                >
                  {peer.participantName}
                </button>
              );
            })}
          </div>
        )}

        {/* Digital Racing Segmented Bar (22 slanted segments in one horizontal line) */}
        <div className="bg-[#020408] rounded-xl border border-slate-800/90 px-3 py-3.5 shadow-inner space-y-2.5">
          <div
            className="flex items-center gap-[3px] sm:gap-1 w-full px-1 py-0.5 overflow-hidden"
            role="meter"
            aria-label={`Risk level: ${racing.label}`}
          >
            {Array.from({ length: RACING_SEGMENT_COUNT }).map((_, idx) => {
              const isLit = idx < racing.activeCount;
              return (
                <span
                  key={idx}
                  className={`-skew-x-[18deg] flex-1 h-5 sm:h-6 rounded-[2px] border transition-all duration-300 ease-out ${
                    isLit ? racing.activeSegmentClass : 'bg-[#0c111b] border-slate-800/85 shadow-none'
                  }`}
                  style={{ transitionDelay: `${idx * 15}ms` }}
                  data-segment-active={isLit ? 'true' : 'false'}
                />
              );
            })}
          </div>

          <div className="flex items-center justify-between text-[9px] font-bold uppercase tracking-widest px-1">
            <span className={racing.label === 'LOW RISK' ? 'text-emerald-400' : 'text-slate-600'}>
              Low
            </span>
            <span className={racing.label === 'MEDIUM RISK' ? 'text-yellow-300' : 'text-slate-600'}>
              Medium
            </span>
            <span className={racing.label === 'HIGH RISK' ? 'text-red-400' : 'text-slate-600'}>
              High
            </span>
          </div>
        </div>
      </section>

      {/* ── 2. MODEL STATUS – TWO SPLIT SECTIONS ── */}
      <section
        className="rounded-2xl border border-slate-800 bg-[#05080f] p-4 shadow-xl space-y-3 overflow-hidden"
        aria-label="Model Status Dashboard"
      >
        <div className="flex items-center justify-between border-b border-slate-800/85 pb-2.5">
          <div className="flex items-center space-x-2">
            <Cpu className="w-4 h-4 text-sky-400 shrink-0" />
            <h3 className="text-xs font-extrabold uppercase tracking-[0.14em] text-white">
              MODEL STATUS
            </h3>
          </div>
          <span className="text-[10px] font-mono font-bold px-2 py-0.5 rounded-full bg-slate-900 border border-slate-700 text-slate-300">
            <span className={activeCount > 0 ? 'text-emerald-400' : 'text-slate-400'}>{activeCount}</span>/{totalCount} Active
          </span>
        </div>

        {/* Desktop: 2 equal columns side by side; Mobile: stacked vertically */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 w-full min-w-0">
          {/* LEFT SECTION: CORE AI MODELS */}
          <div className="rounded-xl border border-slate-800/90 bg-[#080c15] p-3 space-y-2 min-w-0">
            <h4 className="text-[10px] font-extrabold uppercase tracking-wider text-sky-400 border-b border-slate-800/80 pb-1.5">
              Core AI Models
            </h4>
            <div className="space-y-1.5">
              {coreModels.map((mod) => (
                <ModuleStatusRow key={mod.key} item={mod} />
              ))}
            </div>
          </div>

          {/* RIGHT SECTION: TEMPORAL ANALYSIS */}
          <div className="rounded-xl border border-slate-800/90 bg-[#080c15] p-3 space-y-2 min-w-0">
            <h4 className="text-[10px] font-extrabold uppercase tracking-wider text-sky-400 border-b border-slate-800/80 pb-1.5">
              Temporal Analysis
            </h4>
            <div className="space-y-1.5">
              {temporalModels.map((mod) => (
                <ModuleStatusRow key={mod.key} item={mod} />
              ))}
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}
