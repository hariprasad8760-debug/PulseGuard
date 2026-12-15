import React, { useState, useEffect, useRef } from 'react';
import { GripHorizontal, MicOff, VideoOff, User, Maximize2, Minimize2 } from 'lucide-react';

export default function MoveableUserVideo({
  stream,
  name,
  isMuted = false,
  isCameraOff = false,
  containerRef,
  isFullScreen = false,
  onToggleFullScreen
}) {
  const videoRef = useRef(null);
  const cardRef = useRef(null);
  const hasDraggedRef = useRef(false);

  // Position state: defaults to top edge, snapped to top-right once stage width is measured
  const [position, setPosition] = useState({ x: 16, y: 12 });
  const [isDragging, setIsDragging] = useState(false);
  const dragStartRef = useRef({ mouseX: 0, mouseY: 0, startX: 16, startY: 12 });

  // Attach media stream cleanly without resetting active playback
  useEffect(() => {
    const el = videoRef.current;
    if (el && stream) {
      if (el.srcObject !== stream) {
        el.srcObject = stream;
      }
      el.play().catch(() => {});
    }
  }, [stream]);

  // Initial top-right positioning + dynamic clamping when stage resizes (e.g., AI panel opens)
  useEffect(() => {
    const syncPosition = () => {
      if (!containerRef?.current || !cardRef?.current) return;
      const cRect = containerRef.current.getBoundingClientRect();
      const wRect = cardRef.current.getBoundingClientRect();
      if (cRect.width <= 0 || wRect.width <= 0) return;

      const maxX = Math.max(10, cRect.width - wRect.width - 12);
      const maxY = Math.max(10, cRect.height - wRect.height - 12);

      if (!hasDraggedRef.current) {
        setPosition({ x: maxX, y: 10 });
      } else {
        setPosition((prev) => ({
          x: Math.max(10, Math.min(maxX, prev.x)),
          y: Math.max(10, Math.min(maxY, prev.y))
        }));
      }
    };

    syncPosition();
    let ro = null;
    if (typeof ResizeObserver !== 'undefined' && containerRef?.current) {
      ro = new ResizeObserver(syncPosition);
      ro.observe(containerRef.current);
    }
    window.addEventListener('resize', syncPosition);
    return () => {
      if (ro) ro.disconnect();
      window.removeEventListener('resize', syncPosition);
    };
  }, [containerRef]);

  // Mouse Drag Handlers
  const handleMouseDown = (e) => {
    if (e.target.closest('button')) return;
    e.preventDefault();

    setIsDragging(true);
    dragStartRef.current = {
      mouseX: e.clientX,
      mouseY: e.clientY,
      startX: position.x,
      startY: position.y
    };
  };

  // Touch Drag Handlers
  const handleTouchStart = (e) => {
    if (e.target.closest('button')) return;
    const touch = e.touches[0];
    if (!touch) return;
    setIsDragging(true);
    dragStartRef.current = {
      mouseX: touch.clientX,
      mouseY: touch.clientY,
      startX: position.x,
      startY: position.y
    };
  };

  useEffect(() => {
    const clampAndSet = (clientX, clientY) => {
      const dx = clientX - dragStartRef.current.mouseX;
      const dy = clientY - dragStartRef.current.mouseY;
      if (Math.abs(dx) > 2 || Math.abs(dy) > 2) {
        hasDraggedRef.current = true;
      }

      let nextX = dragStartRef.current.startX + dx;
      let nextY = dragStartRef.current.startY + dy;

      if (containerRef?.current && cardRef?.current) {
        const cRect = containerRef.current.getBoundingClientRect();
        const wRect = cardRef.current.getBoundingClientRect();
        nextX = Math.max(10, Math.min(Math.max(10, cRect.width - wRect.width - 10), nextX));
        nextY = Math.max(10, Math.min(Math.max(10, cRect.height - wRect.height - 10), nextY));
      }

      setPosition({ x: nextX, y: nextY });
    };

    const handleMouseMove = (e) => {
      if (!isDragging) return;
      clampAndSet(e.clientX, e.clientY);
    };

    const handleTouchMove = (e) => {
      if (!isDragging) return;
      const touch = e.touches[0];
      if (touch) clampAndSet(touch.clientX, touch.clientY);
    };

    const handleMouseUp = () => {
      setIsDragging(false);
    };

    if (isDragging) {
      window.addEventListener('mousemove', handleMouseMove);
      window.addEventListener('mouseup', handleMouseUp);
      window.addEventListener('touchmove', handleTouchMove);
      window.addEventListener('touchend', handleMouseUp);
    }

    return () => {
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('mouseup', handleMouseUp);
      window.removeEventListener('touchmove', handleTouchMove);
      window.removeEventListener('touchend', handleMouseUp);
    };
  }, [isDragging, containerRef]);

  const hasActiveVideo = stream && stream.getVideoTracks().length > 0 && !isCameraOff;

  return (
    <div
      ref={cardRef}
      data-testid="local-pip-video"
      style={{
        transform: `translate3d(${position.x}px, ${position.y}px, 0)`,
        touchAction: 'none'
      }}
      className={`absolute top-0 left-0 z-30 w-32 sm:w-40 aspect-video bg-zinc-950 rounded-xl overflow-hidden shadow-2xl border transition-shadow select-none group ${
        isDragging
          ? 'cursor-grabbing border-sky-400 ring-2 ring-sky-400/60 shadow-black/80'
          : 'cursor-grab border-white/25 hover:border-sky-400/80 shadow-black/70'
      }`}
      onMouseDown={handleMouseDown}
      onTouchStart={handleTouchStart}
      onDoubleClick={() => {
        if (onToggleFullScreen) onToggleFullScreen();
      }}
    >
      {/* Draggable Top Bar Handle */}
      <div className="absolute top-0 inset-x-0 h-6 bg-gradient-to-b from-black/80 to-transparent z-20 flex items-center justify-between px-1.5">
        <div className="flex items-center space-x-1 pointer-events-none">
          <GripHorizontal className="w-3 h-3 text-slate-300" />
          <span className="text-[9px] uppercase font-bold text-sky-300 tracking-wider">
            You
          </span>
        </div>

        <div className="flex items-center space-x-1">
          {isMuted && (
            <span className="bg-rose-600/90 text-white p-0.5 rounded" title="Muted">
              <MicOff className="w-2.5 h-2.5" />
            </span>
          )}
          {isCameraOff && (
            <span className="bg-amber-500/90 text-white p-0.5 rounded" title="Camera off">
              <VideoOff className="w-2.5 h-2.5" />
            </span>
          )}
          {onToggleFullScreen && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onToggleFullScreen();
              }}
              aria-label={isFullScreen ? 'Exit full screen You' : 'Full size You'}
              className="p-0.5 rounded bg-black/65 hover:bg-zinc-800 text-slate-200 hover:text-white transition-colors cursor-pointer pointer-events-auto"
              title={isFullScreen ? 'Back to Tiny Top Box' : 'Expand Your Video Full Size'}
            >
              {isFullScreen ? (
                <Minimize2 className="w-2.5 h-2.5 text-sky-400" />
              ) : (
                <Maximize2 className="w-2.5 h-2.5" />
              )}
            </button>
          )}
        </div>
      </div>

      {/* Actual Local Webcam Stream */}
      <video
        ref={videoRef}
        autoPlay
        playsInline
        muted={true}
        className={`w-full h-full object-cover mirror-video transition-opacity duration-200 ${
          hasActiveVideo ? 'opacity-100' : 'opacity-0 absolute pointer-events-none'
        }`}
      />

      {/* Camera Off Placeholder */}
      {!hasActiveVideo && (
        <div className="w-full h-full flex flex-col items-center justify-center p-1.5 text-center bg-zinc-950">
          <div className="w-7 h-7 rounded-full bg-zinc-800 border border-zinc-700 flex items-center justify-center text-white mb-0.5">
            {isCameraOff ? (
              <VideoOff className="w-3.5 h-3.5 text-rose-400" />
            ) : (
              <User className="w-3.5 h-3.5 text-slate-300" />
            )}
          </div>
          <span className="text-[9px] text-slate-300 font-medium truncate max-w-[100px]">
            {name || 'You'}
          </span>
        </div>
      )}

      {/* Subtle Bottom Name Tag */}
      <div className="absolute bottom-1 left-1.5 z-10 pointer-events-none">
        <span className="bg-black/70 text-white text-[9px] font-medium px-1.5 py-0.5 rounded truncate max-w-[110px] inline-block">
          {name || 'You'}
        </span>
      </div>
    </div>
  );
}
