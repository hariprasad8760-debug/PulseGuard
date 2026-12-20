import React, { useEffect, useRef, useState } from 'react';
import { Shield } from 'lucide-react';

/**
 * PostLoginSplash — Black intro screen after successful login (< 4s total).
 * Sequence:
 *   1. Black screen + glowing deepsea rounded-square Shield icon appears first (~0.05s)
 *   2. Bold blue "PulseGuard AI" text appears cleanly underneath (~0.85s)
 *   3. Smooth fade reveal into the Home screen (~2.60s - 3.20s)
 */
export default function PostLoginSplash({ onComplete }) {
  const [showLogo, setShowLogo] = useState(false);
  const [showText, setShowText] = useState(false);
  const [fadingOut, setFadingOut] = useState(false);
  const onCompleteRef = useRef(onComplete);
  const completedRef = useRef(false);

  useEffect(() => {
    onCompleteRef.current = onComplete;
  }, [onComplete]);

  const finishSplash = () => {
    if (completedRef.current) return;
    completedRef.current = true;
    setFadingOut(true);
    if (onCompleteRef.current) onCompleteRef.current();
  };

  useEffect(() => {
    const tLogo = setTimeout(() => setShowLogo(true), 50);
    const tText = setTimeout(() => setShowText(true), 850);
    const tFade = setTimeout(() => setFadingOut(true), 2600);
    const tDone = setTimeout(() => {
      finishSplash();
    }, 3200);

    const handleKey = (e) => {
      if (e.key === 'Escape' || e.key === 'Enter' || e.key === ' ') {
        finishSplash();
      }
    };
    window.addEventListener('keydown', handleKey);

    return () => {
      clearTimeout(tLogo);
      clearTimeout(tText);
      clearTimeout(tFade);
      clearTimeout(tDone);
      window.removeEventListener('keydown', handleKey);
    };
  }, []);

  return (
    <div
      onClick={finishSplash}
      className={`fixed inset-0 z-50 bg-black flex flex-col items-center justify-center px-6 select-none cursor-pointer transition-all duration-500 ease-out ${
        fadingOut ? 'opacity-0 scale-105 pointer-events-none' : 'opacity-100 scale-100'
      }`}
      role="status"
      aria-label="Signing into PulseGuard AI"
    >
      <style>{`
        @keyframes pg-splash-glow {
          0%   { box-shadow: 0 0 14px 4px rgba(56,189,248,0.28), 0 0 36px 10px rgba(14,116,144,0.22); }
          50%  { box-shadow: 0 0 36px 14px rgba(56,189,248,0.62), 0 0 72px 22px rgba(14,116,144,0.42); }
          100% { box-shadow: 0 0 14px 4px rgba(56,189,248,0.28), 0 0 36px 10px rgba(14,116,144,0.22); }
        }
        .pg-splash-shield {
          animation: pg-splash-glow 2.2s ease-in-out infinite;
        }
      `}</style>

      {/* Ambient deep-blue center glow */}
      <div
        className={`absolute w-72 h-72 rounded-full bg-sky-500/20 blur-3xl transition-opacity duration-700 ${
          showLogo ? 'opacity-100' : 'opacity-0'
        }`}
        aria-hidden="true"
      />

      <div className="relative z-10 flex flex-col items-center space-y-6">
        {/* Step 1: Glowing Rounded-Square Deepsea Shield Logo */}
        <div
          className={`relative transition-all duration-700 ease-out ${
            showLogo
              ? 'opacity-100 scale-100 translate-y-0'
              : 'opacity-0 scale-75 translate-y-3'
          }`}
        >
          <span className="absolute -inset-3 rounded-3xl bg-sky-400/20 blur-2xl animate-pulse" />
          <div className="pg-splash-shield relative w-28 h-28 rounded-3xl bg-deepsea-900 flex items-center justify-center border-2 border-sky-500/60">
            <Shield style={{ width: '3.75rem', height: '3.75rem' }} className="text-sky-400" strokeWidth={2.2} />
          </div>
        </div>

        {/* Step 2: Bold Blue "PulseGuard AI" Text */}
        <div
          className={`transition-all duration-700 ease-out ${
            showText
              ? 'opacity-100 translate-y-0 scale-100'
              : 'opacity-0 translate-y-4 scale-95'
          }`}
        >
          <span className="block text-3xl sm:text-4xl font-extrabold tracking-tight text-transparent bg-clip-text bg-gradient-to-r from-sky-300 via-sky-400 to-deepsea-400 drop-shadow-[0_0_18px_rgba(56,189,248,0.45)]">
            PulseGuard AI
          </span>
        </div>
      </div>
    </div>
  );
}
