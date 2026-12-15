import React, { useState, useRef, useEffect } from 'react';
import { Monitor, ChevronDown, Check, Lock, AlertTriangle } from 'lucide-react';

const STATUS_BADGE_THEME = {
  green: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40',
  yellow: 'bg-yellow-500/15 text-yellow-300 border-yellow-400/45',
  grey: 'bg-slate-800/90 text-slate-300 border-slate-600/75',
  red: 'bg-red-500/20 text-red-300 border-red-500/50'
};

const DOT_THEME = {
  green: 'bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.9)]',
  yellow: 'bg-yellow-400 shadow-[0_0_8px_rgba(250,204,21,0.85)] animate-pulse',
  grey: 'bg-slate-400',
  red: 'bg-red-500 shadow-[0_0_8px_rgba(239,68,68,0.85)]'
};

/**
 * Resolves status indicators cleanly using exact spec labels & colours.
 */
export function resolveScreenStatusIndicators({
  selectionStatus = null,
  analysisPhase = 'idle',
  selectedSource = null
}) {
  if (selectionStatus === 'SCREEN UNAVAILABLE') {
    return {
      primaryLabel: 'SCREEN UNAVAILABLE',
      primaryColor: 'red',
      secondaryLabel: null,
      secondaryColor: null
    };
  }
  if (selectionStatus === 'SCREEN SHARING STOPPED') {
    return {
      primaryLabel: 'SCREEN SHARING STOPPED',
      primaryColor: 'grey',
      secondaryLabel: null,
      secondaryColor: null
    };
  }
  if (!selectedSource) {
    return {
      primaryLabel: 'NO SCREEN SELECTED',
      primaryColor: 'grey',
      secondaryLabel: null,
      secondaryColor: null
    };
  }

  let secondaryLabel = 'ANALYZING';
  let secondaryColor = 'yellow';
  if (analysisPhase === 'active') {
    secondaryLabel = 'ANALYSIS ACTIVE';
    secondaryColor = 'green';
  } else if (analysisPhase === 'unavailable') {
    secondaryLabel = 'SCREEN UNAVAILABLE';
    secondaryColor = 'red';
  } else if (analysisPhase === 'stopped') {
    secondaryLabel = 'SCREEN SHARING STOPPED';
    secondaryColor = 'grey';
  }

  return {
    primaryLabel: 'SCREEN SELECTED',
    primaryColor: 'green',
    secondaryLabel,
    secondaryColor
  };
}

/**
 * Compact dark-themed SCREEN ANALYSIS selector strip integrated below the call header.
 * - Interviewer (Host): selects/switches among actual shared WebRTC screen sources.
 * - Candidate: read-only indicator showing which screen is actively selected & status.
 */
export default function ScreenAnalysisBar({
  isHost = false,
  hasSecurityAccess = true,
  availableSources = [],
  selectedSourceId = null,
  selectedScreenMeta = null,
  selectionStatus = null,
  analysisPhase = 'idle',
  analysisResult = null,
  onSelectSource
}) {
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const containerRef = useRef(null);

  useEffect(() => {
    const handleOutside = (e) => {
      if (containerRef.current && !containerRef.current.contains(e.target)) {
        setDropdownOpen(false);
      }
    };
    const handleEsc = (e) => {
      if (e.key === 'Escape') setDropdownOpen(false);
    };
    document.addEventListener('mousedown', handleOutside);
    window.addEventListener('keydown', handleEsc);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      window.removeEventListener('keydown', handleEsc);
    };
  }, []);

  const selectedLiveSource =
    availableSources.find((src) => src.sourceId === selectedSourceId) || null;
  const effectiveSelected = selectedLiveSource || (selectedScreenMeta?.active ? selectedScreenMeta : null);

  const indicators = resolveScreenStatusIndicators({
    selectionStatus,
    analysisPhase,
    selectedSource: effectiveSelected
  });

  const displayButtonLabel = effectiveSelected
    ? effectiveSelected.label
    : selectionStatus === 'SCREEN UNAVAILABLE'
    ? 'Screen unavailable'
    : availableSources.length === 0
    ? 'No screen available'
    : 'Select shared screen';

  return (
    <div
      ref={containerRef}
      className="w-full bg-[#060911] border-b border-slate-800/90 px-3 sm:px-6 py-2 flex flex-wrap items-center justify-between gap-2 z-20 shrink-0"
      role="region"
      aria-label="Screen Analysis Selector Bar"
    >
      {/* Left: Bar Title + Compact Dark Selector Dropdown */}
      <div className="flex flex-wrap items-center gap-2.5 min-w-0">
        <span className="text-[11px] font-extrabold uppercase tracking-[0.14em] text-sky-400 shrink-0">
          SCREEN ANALYSIS
        </span>

        <div className="relative">
          {isHost ? (
            <button
              type="button"
              onClick={() => setDropdownOpen((o) => !o)}
              className="bg-[#0d1424] hover:bg-[#131d33] border border-slate-700/85 rounded-lg px-3 py-1.5 text-xs font-semibold text-slate-100 flex items-center justify-between gap-2.5 min-w-[190px] sm:min-w-[230px] max-w-[290px] transition-colors cursor-pointer shadow-xs"
              aria-haspopup="listbox"
              aria-expanded={dropdownOpen}
              aria-label="Select shared screen for AI analysis"
            >
              <span className="flex items-center space-x-2 min-w-0">
                <Monitor className="w-3.5 h-3.5 text-sky-400 shrink-0" />
                <span className="truncate">{displayButtonLabel}</span>
              </span>
              <ChevronDown
                className={`w-3.5 h-3.5 text-slate-400 shrink-0 transition-transform duration-150 ${
                  dropdownOpen ? 'rotate-180' : ''
                }`}
              />
            </button>
          ) : (
            <div
              className="bg-[#0d1424] border border-slate-700/85 rounded-lg px-3 py-1.5 text-xs font-semibold text-slate-100 flex items-center justify-between gap-2 min-w-[190px] sm:min-w-[220px] max-w-[280px]"
              aria-label="Active screen selected by interviewer"
            >
              <span className="flex items-center space-x-2 min-w-0">
                <Monitor className="w-3.5 h-3.5 text-sky-400 shrink-0" />
                <span className="truncate">{displayButtonLabel}</span>
              </span>
              <span title="Controlled by interviewer" className="shrink-0">
                <Lock className="w-3 h-3 text-slate-500" />
              </span>
            </div>
          )}

          {/* Interviewer Dropdown Options Menu */}
          {isHost && dropdownOpen && (
            <div
              className="absolute left-0 mt-1.5 w-64 sm:w-72 rounded-xl bg-[#0b111e] border border-slate-700/90 shadow-2xl p-1.5 z-50 space-y-1"
              role="listbox"
              aria-label="Available shared screen sources"
            >
              {availableSources.length === 0 ? (
                <div className="px-3 py-2.5 text-xs text-slate-400 text-center">
                  No screen available
                </div>
              ) : (
                <>
                  {availableSources.map((src) => {
                    const isSelected = src.sourceId === selectedSourceId;
                    return (
                      <button
                        key={src.sourceId}
                        type="button"
                        role="option"
                        aria-selected={isSelected}
                        onClick={() => {
                          onSelectSource && onSelectSource(src.sourceId);
                          setDropdownOpen(false);
                        }}
                        className={`w-full text-left px-2.5 py-2 rounded-lg text-xs flex items-center justify-between gap-2 transition-colors cursor-pointer ${
                          isSelected
                            ? 'bg-emerald-500/15 text-emerald-200 border border-emerald-500/40'
                            : 'text-slate-200 hover:bg-slate-800/85 border border-transparent'
                        }`}
                      >
                        <div className="flex items-center space-x-2 min-w-0">
                          <Monitor
                            className={`w-3.5 h-3.5 shrink-0 ${
                              isSelected ? 'text-emerald-400' : 'text-sky-400'
                            }`}
                          />
                          <div className="min-w-0">
                            <div className="font-bold truncate">{src.label}</div>
                            <div className="text-[10px] text-slate-400 truncate">
                              {src.isLocal ? 'You' : src.ownerName}
                              {src.displaySurface ? ` · ${src.displaySurface}` : ''}
                              {src.width && src.height ? ` · ${src.width}×${src.height}` : ''}
                            </div>
                          </div>
                        </div>
                        {isSelected && <Check className="w-3.5 h-3.5 text-emerald-400 shrink-0" />}
                      </button>
                    );
                  })}

                  {selectedSourceId && (
                    <button
                      type="button"
                      onClick={() => {
                        onSelectSource && onSelectSource(null);
                        setDropdownOpen(false);
                      }}
                      className="w-full text-center px-2.5 py-1.5 rounded-lg text-[11px] font-semibold text-slate-400 hover:text-white hover:bg-slate-800/70 transition-colors cursor-pointer border-t border-slate-800 mt-1 pt-2"
                    >
                      Stop Selecting Screen
                    </button>
                  )}
                </>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Right: Status Indicators & Concise Visible Observation */}
      <div className="flex flex-wrap items-center gap-2 min-w-0">
        <span
          className={`inline-flex items-center space-x-1.5 px-2 py-0.5 rounded-full border text-[10px] font-bold uppercase tracking-wider shrink-0 ${
            STATUS_BADGE_THEME[indicators.primaryColor]
          }`}
        >
          <span className={`w-1.5 h-1.5 rounded-full ${DOT_THEME[indicators.primaryColor]}`} />
          <span>{indicators.primaryLabel}</span>
        </span>

        {indicators.secondaryLabel && (
          <span
            className={`inline-flex items-center space-x-1.5 px-2 py-0.5 rounded-full border text-[10px] font-bold uppercase tracking-wider shrink-0 ${
              STATUS_BADGE_THEME[indicators.secondaryColor]
            }`}
          >
            <span className={`w-1.5 h-1.5 rounded-full ${DOT_THEME[indicators.secondaryColor]}`} />
            <span>{indicators.secondaryLabel}</span>
          </span>
        )}

        {hasSecurityAccess && effectiveSelected && analysisResult?.status === 'success' && analysisResult.activity_state && (
          <span
            className={`hidden md:inline-flex items-center space-x-1.5 px-2.5 py-0.5 rounded-lg border text-[10px] font-medium truncate max-w-[260px] ${
              analysisResult.unexpected_change_detected
                ? 'bg-yellow-500/15 text-yellow-200 border-yellow-500/40'
                : 'bg-slate-900 text-slate-300 border-slate-800'
            }`}
            title={analysisResult.observations?.join(' ') || analysisResult.activity_state}
          >
            {analysisResult.unexpected_change_detected && (
              <AlertTriangle className="w-3 h-3 text-yellow-400 shrink-0" />
            )}
            <span className="truncate">
              {analysisResult.activity_state}
              {analysisResult.visual_content_profile ? ` · ${analysisResult.visual_content_profile}` : ''}
            </span>
          </span>
        )}
      </div>
    </div>
  );
}
