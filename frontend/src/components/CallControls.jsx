import React from 'react';
import { Mic, MicOff, Video, VideoOff, PhoneOff, Monitor, MonitorOff } from 'lucide-react';

export default function CallControls({
  isMuted,
  isCameraOff,
  sharedScreenCount = 0,
  onToggleMicrophone,
  onToggleCamera,
  onShareScreen,
  onStopScreenShare,
  onEndCall
}) {
  return (
    <div className="flex flex-wrap items-center justify-center gap-2.5 sm:gap-3 z-20">
      {/* Microphone Control (circular Meet-style button) */}
      <button
        type="button"
        onClick={onToggleMicrophone}
        className={`w-10 h-10 sm:w-11 sm:h-11 rounded-full flex items-center justify-center transition-all shadow-md cursor-pointer ${
          isMuted
            ? 'bg-rose-600 hover:bg-rose-500 text-white border border-rose-400/50'
            : 'bg-zinc-800 hover:bg-zinc-700 text-white border border-zinc-700'
        }`}
        title={isMuted ? 'Unmute microphone' : 'Mute microphone'}
        aria-label={isMuted ? 'Unmute microphone' : 'Mute microphone'}
      >
        {isMuted ? (
          <MicOff className="w-4 h-4 sm:w-5 sm:h-5" />
        ) : (
          <Mic className="w-4 h-4 sm:w-5 sm:h-5" />
        )}
      </button>

      {/* Camera Control (circular Meet-style button) */}
      <button
        type="button"
        onClick={onToggleCamera}
        className={`w-10 h-10 sm:w-11 sm:h-11 rounded-full flex items-center justify-center transition-all shadow-md cursor-pointer ${
          isCameraOff
            ? 'bg-rose-600 hover:bg-rose-500 text-white border border-rose-400/50'
            : 'bg-zinc-800 hover:bg-zinc-700 text-white border border-zinc-700'
        }`}
        title={isCameraOff ? 'Turn camera on' : 'Turn camera off'}
        aria-label={isCameraOff ? 'Turn camera on' : 'Turn camera off'}
      >
        {isCameraOff ? (
          <VideoOff className="w-4 h-4 sm:w-5 sm:h-5" />
        ) : (
          <Video className="w-4 h-4 sm:w-5 sm:h-5" />
        )}
      </button>

      {/* Screen Share Control (shares actual screen/window via browser picker without stopping camera) */}
      {onShareScreen && (
        <button
          type="button"
          onClick={onShareScreen}
          className={`relative h-10 sm:h-11 px-3.5 rounded-full flex items-center justify-center space-x-1.5 transition-all shadow-md cursor-pointer ${
            sharedScreenCount > 0
              ? 'bg-emerald-600 hover:bg-emerald-500 text-white border border-emerald-400/50'
              : 'bg-zinc-800 hover:bg-zinc-700 text-white border border-zinc-700'
          }`}
          title={sharedScreenCount > 0 ? 'Share another screen or window' : 'Share screen'}
          aria-label="Share screen"
        >
          <Monitor className="w-4 h-4 sm:w-5 sm:h-5" />
          {sharedScreenCount > 0 && (
            <span className="text-[11px] font-bold">+{sharedScreenCount}</span>
          )}
        </button>
      )}

      {sharedScreenCount > 0 && onStopScreenShare && (
        <button
          type="button"
          onClick={onStopScreenShare}
          className="h-10 sm:h-11 px-3 rounded-full flex items-center justify-center space-x-1.5 text-xs font-semibold bg-zinc-800 hover:bg-rose-600 text-slate-200 hover:text-white border border-zinc-700 transition-all shadow-md cursor-pointer"
          title="Stop active screen sharing"
          aria-label="Stop screen share"
        >
          <MonitorOff className="w-4 h-4" />
          <span className="hidden sm:inline">Stop</span>
        </button>
      )}

      {/* End Call Control (red rounded pill matching sample screenshot) */}
      <button
        type="button"
        onClick={onEndCall}
        className="h-10 sm:h-11 px-5 rounded-full bg-rose-600 hover:bg-rose-500 text-white flex items-center justify-center space-x-2 shadow-lg shadow-rose-600/25 transition-all cursor-pointer"
        title="End the current call"
        aria-label="End Call"
      >
        <PhoneOff className="w-4 h-4 sm:w-5 sm:h-5" />
        <span className="text-xs font-bold hidden sm:inline">End</span>
      </button>
    </div>
  );
}
