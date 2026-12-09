import React from 'react';

/**
 * BrandLogo — Stylized PulseGuard crescent + ECG waveform emblem with two-tone
 * slanted wordmark adapted to PulseGuard AI's deepsea & sky blue palette.
 */
export default function BrandLogo({ size = 'md', className = '' }) {
  const heightClass =
    size === 'lg'
      ? 'h-11 sm:h-12 w-auto'
      : size === 'sm'
      ? 'h-8 w-auto'
      : 'h-9 sm:h-10 w-auto';

  const uid = React.useId().replace(/:/g, '');
  const outerArcGradId = `pg-outer-${uid}`;
  const waveGradId = `pg-wave-${uid}`;

  return (
    <svg
      viewBox="0 0 288 84"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={`${heightClass} select-none overflow-visible ${className}`}
      role="img"
      aria-label="PulseGuard"
    >
      <defs>
        {/* Outer crescent arc gradient aligned to PulseGuard deepsea/sky palette */}
        <linearGradient id={outerArcGradId} x1="12" y1="8" x2="64" y2="76" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#38bdf8" />
          <stop offset="55%" stopColor="#1774c1" />
          <stop offset="100%" stopColor="#0a3663" />
        </linearGradient>

        {/* ECG pulse wave gradient passing cleanly behind wordmark */}
        <linearGradient id={waveGradId} x1="28" y1="42" x2="255" y2="42" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#38bdf8" stopOpacity="0.22" />
          <stop offset="35%" stopColor="#38bdf8" stopOpacity="0.85" />
          <stop offset="65%" stopColor="#7dd3fc" stopOpacity="0.8" />
          <stop offset="100%" stopColor="#1774c1" stopOpacity="0.16" />
        </linearGradient>
      </defs>

      {/* Outer Bold Crescent Embracing "P" */}
      <path
        d="M66 13C40 5 11 18 11 43C11 67 39 81 66 72C45 74 26 61 26 43C26 24 45 12 66 13Z"
        fill={`url(#${outerArcGradId})`}
      />

      {/* Inner Concentric Crescent Offset Inside Outer Ring */}
      <path
        d="M57 22C39 18 22 28 22 45C22 61 38 71 57 65C43 65 32 56 32 45C32 33 43 23 57 22Z"
        className="fill-deepsea-700/80 dark:fill-slate-400/70"
      />

      {/* ECG Heartbeat Waveform Cutting Behind "PulseGuard" */}
      <path
        d="M28 45H96L101 51L109 12L119 72L129 25L136 50L142 45H258"
        stroke={`url(#${waveGradId})`}
        strokeWidth="4.2"
        strokeLinecap="round"
        strokeLinejoin="round"
        className="opacity-65 dark:opacity-90"
      />

      {/* Bold Slanted Wordmark with Dual-Theme High Contrast */}
      <text
        x="38"
        y="55"
        fontFamily="Inter, 'Segoe UI', system-ui, -apple-system, sans-serif"
        fontSize="36"
        fontWeight="900"
        fontStyle="italic"
        letterSpacing="-1.2"
      >
        <tspan className="fill-slate-700 dark:fill-slate-200">Pulse</tspan>
        <tspan className="fill-deepsea-600 dark:fill-sky-400">Guard</tspan>
      </text>
    </svg>
  );
}
