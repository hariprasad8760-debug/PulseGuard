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
    <div className="flex flex-wrap items-center justify-center gap-2 sm:gap-3 bg-white/95 backdrop-blur-md px-4 sm:px-6 py-3 rounded-2xl shadow-call-controls border border-slate-200/90 z-20">
      
      {/* Microphone Control */}
      <button
        type="button"
        onClick={onToggleMicrophone}
        className={`flex items-center space-x-2 px-3.5 sm:px-4 py-2.5 rounded-xl font-semibold text-xs sm:text-sm transition-all shadow-xs cursor-pointer ${
          isMuted
            ? 'bg-rose-50 text-rose-700 border border-rose-200 hover:bg-rose-100'
            : 'bg-deepsea-50 text-deepsea-900 border border-deepsea-200/80 hover:bg-deepsea-100'
        }`}
        title={isMuted ? 'Unmute microphone' : 'Mute microphone'}
      >
        {isMuted ? (
          <>
            <MicOff className="w-4 h-4 sm:w-5 sm:h-5 text-rose-600" />
            <span>Unmute</span>
          </>
        ) : (
          <>
            <Mic className="w-4 h-4 sm:w-5 sm:h-5 text-deepsea-800" />
            <span>Mute</span>
          </>
        )}
      </button>

      {/* Camera Control */}
      <button
        type="button"
        onClick={onToggleCamera}
        className={`flex items-center space-x-2 px-3.5 sm:px-4 py-2.5 rounded-xl font-semibold text-xs sm:text-sm transition-all shadow-xs cursor-pointer ${
          isCameraOff
            ? 'bg-amber-50 text-amber-700 border border-amber-200 hover:bg-amber-100'
            : 'bg-deepsea-50 text-deepsea-900 border border-deepsea-200/80 hover:bg-deepsea-100'
        }`}
        title={isCameraOff ? 'Turn camera on' : 'Turn camera off'}
      >
        {isCameraOff ? (
          <>
            <VideoOff className="w-4 h-4 sm:w-5 sm:h-5 text-amber-600" />
            <span>Camera On</span>
          </>
        ) : (
          <>
            <Video className="w-4 h-4 sm:w-5 sm:h-5 text-deepsea-800" />
            <span>Camera Off</span>
          </>
        )}
      </button>

      {/* Screen Share Control (shares actual screen/window via browser picker without stopping camera) */}
      {onShareScreen && (
        <button
          type="button"
          onClick={onShareScreen}
          className={`flex items-center space-x-2 px-3.5 sm:px-4 py-2.5 rounded-xl font-semibold text-xs sm:text-sm transition-all shadow-xs cursor-pointer ${
            sharedScreenCount > 0
              ? 'bg-emerald-50 text-emerald-700 border border-emerald-200 hover:bg-emerald-100'
              : 'bg-deepsea-50 text-deepsea-900 border border-deepsea-200/80 hover:bg-deepsea-100'
          }`}
          title={sharedScreenCount > 0 ? 'Share another screen or window' : 'Share screen for AI analysis'}
        >
          <Monitor className={`w-4 h-4 sm:w-5 sm:h-5 ${sharedScreenCount > 0 ? 'text-emerald-600' : 'text-deepsea-800'}`} />
          <span>{sharedScreenCount > 0 ? `+ Share Screen (${sharedScreenCount})` : 'Share Screen'}</span>
        </button>
      )}

      {sharedScreenCount > 0 && onStopScreenShare && (
        <button
          type="button"
          onClick={onStopScreenShare}
          className="flex items-center space-x-1.5 px-3 py-2.5 rounded-xl font-semibold text-xs sm:text-sm bg-slate-100 text-slate-700 border border-slate-200 hover:bg-rose-50 hover:text-rose-700 hover:border-rose-200 transition-all shadow-xs cursor-pointer"
          title="Stop active screen sharing"
        >
          <MonitorOff className="w-4 h-4" />
          <span className="hidden sm:inline">Stop Share</span>
        </button>
      )}

      {/* Divider */}
      <div className="h-6 w-px bg-slate-200 mx-0.5 hidden sm:block" />

      {/* End Call Control */}
      <button
        type="button"
        onClick={onEndCall}
        className="flex items-center space-x-2 px-4 sm:px-5 py-2.5 rounded-xl bg-rose-600 hover:bg-rose-700 text-white font-semibold text-xs sm:text-sm shadow-md shadow-rose-600/20 transition-all cursor-pointer"
        title="End the current call"
      >
        <PhoneOff className="w-4 h-4 sm:w-5 sm:h-5" />
        <span>End Call</span>
      </button>

    </div>
  );
}
