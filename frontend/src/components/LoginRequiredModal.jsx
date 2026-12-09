import React, { useEffect } from 'react';
import { Lock, LogIn, UserPlus, X } from 'lucide-react';

/**
 * LoginRequiredModal — Dark-themed modal blocking Guest Participants from
 * creating or joining rooms without authenticating first.
 */
export default function LoginRequiredModal({
  isOpen = false,
  actionType = 'create', // 'create' | 'join'
  sessionExpired = false,
  onClose,
  onLogin,
  onRegister
}) {
  useEffect(() => {
    if (!isOpen) return undefined;
    const handleEsc = (e) => {
      if (e.key === 'Escape' && onClose) onClose();
    };
    window.addEventListener('keydown', handleEsc);
    return () => window.removeEventListener('keydown', handleEsc);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const message =
    actionType === 'join'
      ? 'Please log in to your PulseGuard AI account before joining an interview room.'
      : 'Please log in to your PulseGuard AI account to create an interview room. Authentication is required to access this feature.';

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 backdrop-blur-md p-4 animate-fadeIn"
      onClick={() => onClose && onClose()}
      role="dialog"
      aria-modal="true"
      aria-labelledby="login-required-heading"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="relative w-full max-w-md rounded-3xl border border-slate-800 bg-[#070b14] p-7 sm:p-9 text-center text-white shadow-2xl space-y-5 animate-scaleUp"
      >
        {/* Top-Right Close Button */}
        <button
          type="button"
          onClick={onClose}
          className="absolute top-4 right-4 p-2 rounded-xl border border-slate-800 bg-slate-900/90 text-slate-400 hover:text-white hover:bg-slate-800 transition-colors cursor-pointer"
          aria-label="Close popup"
          title="Close"
        >
          <X className="w-4 h-4" />
        </button>

        {/* Lock Icon at Top */}
        <div className="mx-auto w-16 h-16 rounded-2xl bg-sky-500/15 border border-sky-500/40 flex items-center justify-center text-sky-400 shadow-[0_0_24px_rgba(56,189,248,0.2)]">
          <Lock className="w-8 h-8" />
        </div>

        {/* Heading & Exact Required Message */}
        <div className="space-y-2.5">
          <h2
            id="login-required-heading"
            className="text-xl sm:text-2xl font-extrabold uppercase tracking-wider text-white"
          >
            LOGIN REQUIRED
          </h2>
          {sessionExpired && (
            <p className="text-xs font-semibold text-amber-300 bg-amber-500/10 border border-amber-500/30 rounded-xl px-3 py-1.5">
              Your previous session has expired. Please authenticate again.
            </p>
          )}
          <p className="text-sm text-slate-300 leading-relaxed">
            {message}
          </p>
        </div>

        {/* Primary Login + Secondary Register Actions */}
        <div className="space-y-2.5 pt-2">
          <button
            type="button"
            onClick={onLogin}
            className="w-full py-3 px-5 rounded-2xl bg-sky-500 hover:bg-sky-400 text-slate-950 font-extrabold text-sm shadow-lg shadow-sky-500/20 flex items-center justify-center space-x-2 transition-all cursor-pointer active:scale-[0.99]"
          >
            <LogIn className="w-4 h-4" />
            <span>Login</span>
          </button>

          <button
            type="button"
            onClick={onRegister}
            className="w-full py-3 px-5 rounded-2xl bg-slate-900 hover:bg-slate-800 text-slate-100 border border-slate-700 font-bold text-sm flex items-center justify-center space-x-2 transition-all cursor-pointer"
          >
            <UserPlus className="w-4 h-4 text-sky-400" />
            <span>Register</span>
          </button>
        </div>
      </div>
    </div>
  );
}
