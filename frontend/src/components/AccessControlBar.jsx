import React, { useState, useRef, useEffect } from 'react';
import { Shield, Lock, Unlock, Users, ChevronDown, Ban } from 'lucide-react';

/**
 * Compact dark-themed ACCESS PRIVILEGE bar integrated at the top-left below the call header.
 * Strictly handles Access Privilege ONLY: a down-arrow dropdown listing all room users with
 * ON/OFF privilege toggles. No Manage All controls and no screen details are shown here.
 */
export default function AccessControlBar({
  roomParticipants = [],
  updatingPermKey = null,
  onToggleSecurityPermission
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

  const sortedUsers = [...roomParticipants].sort((a, b) => {
    if (Boolean(a.is_host) !== Boolean(b.is_host)) return a.is_host ? -1 : 1;
    if (Boolean(a.is_blocked) !== Boolean(b.is_blocked)) return a.is_blocked ? 1 : -1;
    if (Boolean(a.is_active) !== Boolean(b.is_active)) return a.is_active ? -1 : 1;
    return String(a.display_name || '').localeCompare(String(b.display_name || ''));
  });

  const nonHostCandidates = sortedUsers.filter((p) => !p.is_host && !p.is_blocked);
  const activeCandidates = nonHostCandidates.filter((p) => p.is_active);
  const grantedUsers = activeCandidates.filter((p) => p.can_view_security);
  const grantedCount = grantedUsers.length;

  return (
    <div
      ref={containerRef}
      data-testid="access-control-bar"
      className="w-full bg-[#060911] border-b border-zinc-900 px-3 sm:px-5 py-2 flex flex-wrap items-center justify-between gap-2 z-20 shrink-0"
      role="region"
      aria-label="Access Privilege Bar"
    >
      {/* Left: ACCESS PRIVILEGE Label & Down-Arrow Dropdown Button */}
      <div className="flex flex-wrap items-center gap-2.5 min-w-0">
        <span className="inline-flex items-center space-x-1.5 text-[11px] font-extrabold uppercase tracking-[0.14em] text-sky-400 shrink-0">
          <Shield className="w-3.5 h-3.5 text-sky-400" />
          <span>ACCESS PRIVILEGE</span>
        </span>

        <div className="relative">
          <button
            type="button"
            onClick={() => setDropdownOpen((o) => !o)}
            data-testid="access-privilege-dropdown-btn"
            aria-haspopup="menu"
            aria-expanded={dropdownOpen}
            aria-label="Toggle Access Privilege user list"
            className="bg-[#0d1424] hover:bg-[#131d33] border border-slate-700/85 rounded-lg px-3 py-1.5 text-xs font-semibold text-slate-100 flex items-center justify-between gap-2.5 min-w-[200px] sm:min-w-[245px] transition-colors cursor-pointer shadow-xs"
          >
            <span className="flex items-center space-x-2 min-w-0">
              <Users className="w-3.5 h-3.5 text-sky-400 shrink-0" />
              <span className="truncate">Access Privilege</span>
              <span
                className={`px-1.5 py-0.5 rounded text-[10px] font-bold shrink-0 ${
                  grantedCount > 0
                    ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                    : 'bg-zinc-800 text-zinc-400 border border-zinc-700'
                }`}
              >
                {activeCandidates.length === 0 ? 'Host Only' : `${grantedCount}/${activeCandidates.length} ON`}
              </span>
            </span>
            <ChevronDown
              className={`w-3.5 h-3.5 text-slate-400 shrink-0 transition-transform duration-150 ${
                dropdownOpen ? 'rotate-180' : ''
              }`}
            />
          </button>

          {/* Dropdown listing all users with unique Participant ID & individual ON/OFF toggles */}
          {dropdownOpen && (
            <div
              data-testid="access-privilege-dropdown-menu"
              className="absolute left-0 mt-1.5 w-80 sm:w-96 rounded-xl bg-[#0b111e] border border-slate-700/90 shadow-2xl p-2 z-50 space-y-1.5"
              role="menu"
              aria-label="Participant Access Privilege Toggles"
            >
              <div className="px-2 py-1 border-b border-slate-800">
                <p className="text-[11px] font-extrabold uppercase tracking-wider text-sky-400">
                  Participant Privileges
                </p>
                <p className="text-[10px] text-slate-400 mt-0.5">
                  Host-only control. Toggle ON to grant AI Security Bar access &amp; monitoring eligibility to an individual candidate.
                </p>
              </div>

              {sortedUsers.length === 0 ? (
                <div className="px-3 py-3 text-xs text-slate-400 text-center">
                  Loading room users...
                </div>
              ) : (
                <div className="space-y-1 max-h-72 overflow-y-auto pr-0.5">
                  {sortedUsers.map((p) => {
                    const pid = p.participant_id || `P-${String(p.participant_record_id || p.user_id).padStart(6, '0')}`;
                    const isHostUser = Boolean(p.is_host);
                    const isBlocked = Boolean(p.is_blocked);
                    const isActive = Boolean(p.is_active) && !isBlocked;
                    const isOn = isHostUser || (isActive && Boolean(p.can_view_security));
                    const isBusy = updatingPermKey === pid;

                    return (
                      <div
                        key={pid}
                        data-testid={`access-privilege-row-${pid}`}
                        className="flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg bg-slate-900/90 border border-slate-800/90 text-xs"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center space-x-1.5 flex-wrap gap-y-0.5">
                            <span className="font-semibold text-slate-100 truncate max-w-[140px]">
                              {p.display_name}
                            </span>
                            <span
                              className={`text-[9px] font-extrabold uppercase px-1.5 py-0.5 rounded border shrink-0 ${
                                isHostUser
                                  ? 'bg-sky-500/20 text-sky-300 border-sky-500/40'
                                  : 'bg-slate-800 text-slate-300 border-slate-700'
                              }`}
                            >
                              {isHostUser ? 'Host' : 'Candidate'}
                            </span>
                          </div>
                          <p
                            data-testid={`access-privilege-id-${pid}`}
                            className="text-[10px] font-mono text-sky-300/90 mt-0.5 break-all"
                          >
                            ID: {pid}
                          </p>
                          <p className="text-[10px] text-slate-400 truncate">
                            {isHostUser
                              ? 'Full Host Privilege'
                              : isBlocked
                              ? 'Blocked for this room'
                              : isActive
                              ? isOn
                                ? 'AI Security Privilege ON'
                                : 'Normal Video Call Only'
                              : 'Left call'}
                          </p>
                        </div>

                        {isHostUser ? (
                          <span className="inline-flex items-center space-x-1 px-2.5 py-0.5 rounded-full text-[10px] font-extrabold uppercase tracking-wider bg-emerald-500/20 text-emerald-300 border border-emerald-500/40 shrink-0">
                            <Unlock className="w-2.5 h-2.5" />
                            <span>ON</span>
                          </span>
                        ) : isBlocked ? (
                          <span className="inline-flex items-center space-x-1 px-2 py-0.5 rounded-full text-[10px] font-extrabold uppercase bg-rose-500/20 text-rose-300 border border-rose-500/40 shrink-0">
                            <Ban className="w-2.5 h-2.5" />
                            <span>Blocked</span>
                          </span>
                        ) : (
                          <button
                            type="button"
                            role="switch"
                            aria-checked={isOn}
                            aria-label={`Toggle Access Privilege for ${p.display_name} (${pid})`}
                            data-testid={`access-toggle-inline-${pid}`}
                            disabled={isBusy || !isActive}
                            onClick={() => onToggleSecurityPermission && onToggleSecurityPermission(p)}
                            className={`inline-flex items-center space-x-1.5 px-2.5 py-1 rounded-full text-[10px] font-extrabold uppercase tracking-wider border transition-all cursor-pointer disabled:opacity-45 shrink-0 ${
                              isOn
                                ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/50 hover:bg-emerald-500/30'
                                : 'bg-zinc-800 text-zinc-300 border-zinc-700 hover:bg-zinc-700 hover:text-white'
                            }`}
                          >
                            {isOn ? <Unlock className="w-2.5 h-2.5" /> : <Lock className="w-2.5 h-2.5" />}
                            <span>{isBusy ? '...' : isOn ? 'ON' : 'OFF'}</span>
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}

              {activeCandidates.length === 0 && (
                <p className="px-2 py-1 text-[10px] text-slate-400">
                  No active candidates in the call yet.
                </p>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Right: Concise Privilege Status Only (No Manage All button, no screen details) */}
      <div className="flex flex-wrap items-center gap-2 min-w-0">
        {grantedCount > 0 ? (
          <span className="inline-flex items-center space-x-1.5 px-2.5 py-0.5 rounded-full border border-emerald-500/40 bg-emerald-500/15 text-[10px] font-bold uppercase tracking-wider text-emerald-300">
            <Unlock className="w-3 h-3 text-emerald-400" />
            <span className="truncate max-w-[300px]">
              Privilege ON: {grantedUsers.map((u) => `${u.display_name} (${u.participant_id})`).join(', ')}
            </span>
          </span>
        ) : (
          <span className="inline-flex items-center space-x-1.5 px-2.5 py-0.5 rounded-full border border-zinc-800 bg-zinc-900/90 text-[10px] font-bold uppercase tracking-wider text-zinc-400">
            <Lock className="w-3 h-3 text-sky-400" />
            <span>
              {activeCandidates.length === 0 ? 'Host Only · Waiting for participants' : 'Host Only Privilege'}
            </span>
          </span>
        )}
      </div>
    </div>
  );
}
