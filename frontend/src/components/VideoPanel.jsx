import React, { useEffect, useRef } from 'react';
import { MicOff, VideoOff, User, Maximize2, Minimize2 } from 'lucide-react';

export default function VideoPanel({
  stream,
  name,
  isLocal = false,
  isHost = false,
  isMuted = false,
  isCameraOff = false,
  isWaiting = false,
  statusLabel,
  isFullScreen = false,
  onToggleFullScreen
}) {
  const videoRef = useRef(null);

  useEffect(() => {
    const el = videoRef.current;
    if (el && stream) {
      if (el.srcObject !== stream) {
        el.srcObject = stream;
      }
      el.play().catch(() => {});
    }
  }, [stream]);

  const hasActiveVideo = stream && stream.getVideoTracks().length > 0 && !isCameraOff && !isWaiting;

  return (
    <div
      onDoubleClick={() => {
        if (onToggleFullScreen && !isWaiting) onToggleFullScreen();
      }}
      className={`relative w-full h-full min-h-0 min-w-0 bg-zinc-950 rounded-xl overflow-hidden shadow-lg border flex items-center justify-center group ${
        isFullScreen ? 'border-sky-400/70 ring-1 ring-sky-400/50' : 'border-zinc-800/80 hover:border-zinc-700'
      }`}
    >
      {/* Actual Live Video Stream */}
      <video
        ref={videoRef}
        autoPlay
        playsInline
        muted={isLocal} // Always mute local video element to avoid audio feedback loops
        className={`w-full h-full object-cover ${
          isLocal ? 'mirror-video' : ''
        } ${hasActiveVideo ? 'opacity-100' : 'opacity-0 absolute pointer-events-none'}`}
      />

      {/* Camera Off / Waiting Placeholder Screen */}
      {!hasActiveVideo && (
        <div className="flex flex-col items-center justify-center text-center p-4 space-y-3 select-none">
          <div className="w-16 h-16 sm:w-20 sm:h-20 rounded-full bg-zinc-900 border border-zinc-700 flex items-center justify-center text-white shadow-xl">
            {isCameraOff ? (
              <VideoOff className="w-7 h-7 sm:w-9 sm:h-9 text-rose-400" />
            ) : (
              <User className="w-8 h-8 sm:w-10 sm:h-10 text-slate-300" />
            )}
          </div>
          <div className="space-y-1">
            <h4 className="text-white text-sm sm:text-base font-semibold tracking-wide">
              {name || (isLocal ? 'You' : 'Remote Participant')}
            </h4>
            <p className="text-xs text-slate-400 font-medium">
              {isWaiting
                ? 'Waiting for participant to connect...'
                : isCameraOff
                ? 'Camera is turned off'
                : 'Connecting camera stream...'}
            </p>
          </div>
        </div>
      )}

      {/* Top Right Overlay: Indicators & Fast Full Size Button */}
      <div className="absolute top-2.5 right-2.5 flex items-center space-x-1.5 z-10">
        {isMuted && (
          <div className="bg-rose-600/90 text-white p-1.5 rounded-full backdrop-blur-md shadow-md flex items-center" title="Microphone is muted">
            <MicOff className="w-3.5 h-3.5" />
          </div>
        )}
        {isCameraOff && (
          <div className="bg-amber-500/90 text-white p-1.5 rounded-full backdrop-blur-md shadow-md flex items-center" title="Camera is disabled">
            <VideoOff className="w-3.5 h-3.5" />
          </div>
        )}

        {/* Full Size Toggle Button on Each Participant Tile */}
        {onToggleFullScreen && !isWaiting && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onToggleFullScreen();
            }}
            aria-label={isFullScreen ? `Exit full size for ${name}` : `Full size ${name}`}
            className={`inline-flex items-center space-x-1 px-2 py-1 rounded-lg text-[11px] font-semibold backdrop-blur-md shadow-md transition-all cursor-pointer ${
              isFullScreen
                ? 'bg-sky-600 hover:bg-sky-500 text-white ring-1 ring-sky-300'
                : 'bg-black/60 hover:bg-zinc-800/90 text-slate-100 border border-white/15 opacity-90 sm:opacity-75 group-hover:opacity-100'
            }`}
            title={isFullScreen ? 'Back to Equal Grid' : 'View this screen Full Size'}
          >
            {isFullScreen ? (
              <>
                <Minimize2 className="w-3.5 h-3.5 text-sky-100" />
                <span className="hidden sm:inline">Equal Grid</span>
              </>
            ) : (
              <>
                <Maximize2 className="w-3.5 h-3.5 text-sky-300" />
                <span className="hidden sm:inline">Full Size</span>
              </>
            )}
          </button>
        )}
      </div>

      {/* Bottom Left Clean Meet-style Name Pill */}
      <div className="absolute bottom-2.5 left-2.5 flex items-center space-x-1.5 z-10 pointer-events-none">
        <div className="bg-black/65 backdrop-blur-sm px-2.5 py-1 rounded-lg border border-white/10 flex items-center space-x-1.5 text-white text-xs font-medium shadow">
          <span className="truncate max-w-[160px]">{name || (isLocal ? 'You' : 'Participant')}</span>
          {isLocal && (
            <span className="text-[10px] uppercase font-bold text-sky-300">
              (You)
            </span>
          )}
        </div>
        {(isHost || statusLabel) && (
          <div
            className={`backdrop-blur-sm px-2 py-1 rounded-lg border text-[10px] uppercase tracking-wider font-bold ${
              isHost
                ? 'bg-sky-500/20 border-sky-400/40 text-sky-200'
                : 'bg-black/60 border-white/10 text-slate-300'
            }`}
          >
            {isHost ? 'Host' : statusLabel}
          </div>
        )}
      </div>

      {/* Bottom Subtle Overlay Gradient */}
      <div className="absolute inset-x-0 bottom-0 h-14 bg-gradient-to-t from-black/60 to-transparent pointer-events-none" />
    </div>
  );
}
