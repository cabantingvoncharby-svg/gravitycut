import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  ChevronLeft,
  ChevronRight,
  Pause,
  Play,
  Scissors,
  Shield,
  Magnet,
} from "lucide-react";
import {
  computeClipLayout,
  formatTimecode,
  getSequenceDurationMs,
  mapTimelineToSource,
} from "@gravitycut/core";
import { useEditorStore, getActiveSequence } from "../store";

export const PreviewPlayer: React.FC = () => {
  const doc = useEditorStore((s) => s.doc);
  const currentTimeMs = useEditorStore((s) => s.currentTimeMs);
  const isPlaying = useEditorStore((s) => s.isPlaying);
  const playbackRate = useEditorStore((s) => s.playbackRate);
  const showSafeZones = useEditorStore((s) => s.showSafeZones);
  const rippleMode = useEditorStore((s) => s.rippleMode);
  const previewSkip = useEditorStore((s) => s.previewSkip);
  const selectedClipId = useEditorStore((s) => s.selectedClipId);

  const setCurrentTimeMs = useEditorStore((s) => s.setCurrentTimeMs);
  const setIsPlaying = useEditorStore((s) => s.setIsPlaying);
  const setPlaybackRate = useEditorStore((s) => s.setPlaybackRate);
  const setShowSafeZones = useEditorStore((s) => s.setShowSafeZones);
  const setRippleMode = useEditorStore((s) => s.setRippleMode);
  const clearProposalPreview = useEditorStore((s) => s.clearProposalPreview);
  const applyOps = useEditorStore((s) => s.applyOps);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<{ startClientX: number; startClientY: number; origX: number; origY: number; clipId: string } | null>(null);
  const [dragTransform, setDragTransform] = useState<{ x: number; y: number } | null>(null);

  const activeSeq = getActiveSequence(doc);
  const totalDurationMs = useMemo(() => (activeSeq ? getSequenceDurationMs(activeSeq) : 0), [activeSeq]);

  // Active visual clip (V2 B-roll overrides V1 A-roll)
  const activeVisual = useMemo(() => {
    if (!activeSeq) return null;
    return (
      mapTimelineToSource(activeSeq, currentTimeMs, "broll") ??
      mapTimelineToSource(activeSeq, currentTimeMs, "video")
    );
  }, [activeSeq, currentTimeMs]);

  const activeMedia = useMemo(() => {
    if (!doc || !activeVisual) return null;
    return doc.media.find((m) => m.id === activeVisual.clip.mediaId) ?? null;
  }, [doc, activeVisual]);

  const videoSrc = activeMedia ? `/api/media/${activeMedia.id}/video` : undefined;

  // Timeline playback loop (requestAnimationFrame clock)
  useEffect(() => {
    if (!isPlaying || !activeSeq) return;
    let rafId = 0;
    let lastTs = performance.now();

    const tick = (now: number) => {
      const dt = Math.min(100, now - lastTs);
      lastTs = now;
      const state = useEditorStore.getState();
      if (!state.isPlaying) return;

      let nextMs = state.currentTimeMs + dt * state.playbackRate;

      // Proposal A/B cut preview logic
      if (state.previewSkip) {
        if (
          state.previewSkip.mode === "cut" &&
          nextMs >= state.previewSkip.startMs &&
          nextMs < state.previewSkip.endMs
        ) {
          nextMs = state.previewSkip.endMs;
        }
        if (nextMs >= state.previewSkip.stopAtMs) {
          state.setCurrentTimeMs(state.previewSkip.stopAtMs);
          state.setIsPlaying(false);
          state.clearProposalPreview();
          return;
        }
      }

      const seq = getActiveSequence(state.doc);
      const maxDur = seq ? getSequenceDurationMs(seq) : 0;
      if (nextMs >= maxDur) {
        state.setCurrentTimeMs(maxDur);
        state.setIsPlaying(false);
        return;
      }

      state.setCurrentTimeMs(nextMs);
      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [isPlaying, activeSeq?.id]);

  // Sync underlying HTML5 <video> element to exact clip sourceMs
  useEffect(() => {
    const vid = videoRef.current;
    if (!vid || !activeVisual || !activeMedia) return;

    const targetSec = activeVisual.sourceMs / 1000;
    const effectiveRate = Math.max(0.25, Math.min(4, (activeVisual.clip.speed || 1) * playbackRate));
    if (Math.abs(vid.playbackRate - effectiveRate) > 0.01) {
      vid.playbackRate = effectiveRate;
    }

    const v1Muted = activeSeq?.tracks.find((t) => t.id === activeVisual.clip.trackId)?.muted ?? false;
    vid.muted = v1Muted;
    const volLinear = Math.min(1, Math.max(0, Math.pow(10, (activeVisual.clip.volumeDb ?? 0) / 20)));
    vid.volume = volLinear;

    const drift = Math.abs(vid.currentTime - targetSec);
    if (isPlaying) {
      // Only hard-seek on cuts / large drift (> 180ms) to keep audio glitch-free
      if (drift > 0.18 && vid.readyState >= 1) {
        vid.currentTime = targetSec;
      }
      if (vid.paused) {
        vid.play().catch(() => {});
      }
    } else {
      if (!vid.paused) vid.pause();
      if (drift > 0.03 && vid.readyState >= 1) {
        vid.currentTime = targetSec;
      }
    }
  }, [activeVisual?.clip.id, activeVisual?.sourceMs, isPlaying, playbackRate, activeMedia?.id]);

  // Pause video when no clip is at playhead (gap)
  useEffect(() => {
    const vid = videoRef.current;
    if (!vid) return;
    if (!activeVisual && !vid.paused) {
      vid.pause();
    }
  }, [activeVisual]);

  // Compute exact FFmpeg-matching CSS transform rect
  const videoStyle = useMemo<React.CSSProperties>(() => {
    if (!activeSeq || !activeVisual || !activeMedia) return { display: "none" };
    const t = dragTransform
      ? { ...activeVisual.clip.transform, x: dragTransform.x, y: dragTransform.y }
      : activeVisual.clip.transform;

    const rect = computeClipLayout(
      activeMedia.width ?? activeSeq.width,
      activeMedia.height ?? activeSeq.height,
      activeSeq.width,
      activeSeq.height,
      t
    );
    return {
      position: "absolute",
      width: `${(rect.drawWidth / activeSeq.width) * 100}%`,
      height: `${(rect.drawHeight / activeSeq.height) * 100}%`,
      left: `${(rect.offsetX / activeSeq.width) * 100}%`,
      top: `${(rect.offsetY / activeSeq.height) * 100}%`,
      maxWidth: "none",
      maxHeight: "none",
    };
  }, [activeSeq, activeVisual, activeMedia, dragTransform]);

  // Drag on preview canvas to pan/reframe active clip (super handy for 16:9 -> 9:16!)
  const handleStageMouseDown = (e: React.MouseEvent) => {
    if (!activeVisual || !stageRef.current) return;
    dragRef.current = {
      startClientX: e.clientX,
      startClientY: e.clientY,
      origX: activeVisual.clip.transform.x,
      origY: activeVisual.clip.transform.y,
      clipId: activeVisual.clip.id,
    };
  };

  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      if (!dragRef.current || !stageRef.current) return;
      const box = stageRef.current.getBoundingClientRect();
      const dx = (e.clientX - dragRef.current.startClientX) / Math.max(1, box.width);
      const dy = (e.clientY - dragRef.current.startClientY) / Math.max(1, box.height);
      setDragTransform({
        x: Math.max(-1.5, Math.min(1.5, Math.round((dragRef.current.origX + dx) * 1000) / 1000)),
        y: Math.max(-1.5, Math.min(1.5, Math.round((dragRef.current.origY + dy) * 1000) / 1000)),
      });
    };
    const onUp = () => {
      if (!dragRef.current) return;
      const { clipId } = dragRef.current;
      dragRef.current = null;
      setDragTransform((cur) => {
        if (cur) {
          applyOps(
            [{ type: "set_clip_transform", clipId, transform: { x: cur.x, y: cur.y } }],
            "Reframed clip position"
          );
        }
        return null;
      });
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
  }, [applyOps]);

  const handleSplitAtPlayhead = async () => {
    if (!activeVisual) return;
    const clipId = selectedClipId ?? activeVisual.clip.id;
    await applyOps(
      [{ type: "split_clip", clipId, atTimelineMs: currentTimeMs }],
      `Split clip at ${formatTimecode(currentTimeMs)}`
    );
  };

  const aspectRatioCss = activeSeq ? `${activeSeq.width} / ${activeSeq.height}` : "16 / 9";
  const isVertical = activeSeq?.aspectRatio === "9:16";

  return (
    <section className="flex-1 bg-[#090b0f] flex flex-col min-w-0 min-h-0">
      {/* Stage Container */}
      <div className="flex-1 flex items-center justify-center p-4 min-h-0 relative overflow-hidden">
        {previewSkip && (
          <div className="absolute top-3 left-1/2 -translate-x-1/2 z-20 flex items-center gap-2 px-3 py-1 rounded-full bg-amber-500/20 border border-amber-400/60 text-amber-200 text-xs font-medium backdrop-blur">
            <span>
              {previewSkip.mode === "cut" ? "Previewing Jump Cut (skipping proposal)" : "Playing Original Uncut"}
            </span>
            <button onClick={() => { setIsPlaying(false); clearProposalPreview(); }} className="underline text-amber-100">
              Stop
            </button>
          </div>
        )}

        <div
          ref={stageRef}
          onMouseDown={handleStageMouseDown}
          style={{ aspectRatio: aspectRatioCss }}
          className={`relative bg-black rounded-md overflow-hidden shadow-2xl ring-1 ring-zinc-800 cursor-grab active:cursor-grabbing ${
            isVertical ? "h-full max-h-full w-auto" : "w-full max-w-full max-h-full"
          }`}
        >
          {videoSrc ? (
            <video
              ref={videoRef}
              src={videoSrc}
              playsInline
              preload="auto"
              style={videoStyle}
              className="pointer-events-none select-none"
            />
          ) : (
            <div className="w-full h-full flex flex-col items-center justify-center text-zinc-600 text-xs gap-1">
              <div className="font-mono text-zinc-500">
                {activeSeq?.width ?? 1920}×{activeSeq?.height ?? 1080} ({activeSeq?.aspectRatio ?? "16:9"})
              </div>
              <div>No clip at playhead</div>
            </div>
          )}

          {/* 9:16 Shorts / Reels Safe-Zone Guides */}
          {showSafeZones && isVertical && (
            <div className="absolute inset-0 pointer-events-none">
              <div className="absolute top-0 inset-x-0 h-[12%] border-b border-dashed border-amber-400/40 bg-amber-500/5" />
              <div className="absolute bottom-0 inset-x-0 h-[22%] border-t border-dashed border-amber-400/40 bg-amber-500/5" />
              <div className="absolute right-0 top-[20%] bottom-[22%] w-[16%] border-l border-dashed border-amber-400/35 bg-amber-500/5" />
              <div className="absolute top-2 left-2 text-[9px] font-mono text-amber-300/70 bg-black/50 px-1.5 py-0.5 rounded">
                9:16 Safe Zone · Drag video to reframe
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Transport Bar */}
      <div className="h-11 bg-[#10131a] border-t border-zinc-800/90 px-4 flex items-center justify-between gap-3 shrink-0 select-none">
        {/* Left: Timecode */}
        <div className="font-mono text-xs flex items-center gap-1.5">
          <span className="text-amber-400 font-semibold">{formatTimecode(currentTimeMs)}</span>
          <span className="text-zinc-600">/</span>
          <span className="text-zinc-400">{formatTimecode(totalDurationMs)}</span>
        </div>

        {/* Center: Playback controls */}
        <div className="flex items-center gap-1.5">
          <button
            onClick={() => setCurrentTimeMs(Math.max(0, currentTimeMs - 33))}
            title="Previous frame (,)"
            className="p-1.5 rounded hover:bg-zinc-800 text-zinc-400 hover:text-zinc-100"
          >
            <ChevronLeft className="w-4 h-4" />
          </button>
          <button
            onClick={() => setIsPlaying(!isPlaying)}
            title="Play / Pause (Space)"
            className="w-8 h-8 rounded-full bg-zinc-100 hover:bg-white text-zinc-950 flex items-center justify-center shadow"
          >
            {isPlaying ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4 ml-0.5" />}
          </button>
          <button
            onClick={() => setCurrentTimeMs(Math.min(totalDurationMs, currentTimeMs + 33))}
            title="Next frame (.)"
            className="p-1.5 rounded hover:bg-zinc-800 text-zinc-400 hover:text-zinc-100"
          >
            <ChevronRight className="w-4 h-4" />
          </button>

          <button
            onClick={() => setPlaybackRate(playbackRate === 1 ? 1.5 : playbackRate === 1.5 ? 2 : 1)}
            className="ml-1 px-2 py-1 rounded bg-zinc-900 border border-zinc-800 text-[11px] font-mono text-zinc-300 hover:bg-zinc-800"
            title="Playback speed"
          >
            {playbackRate}x
          </button>
        </div>

        {/* Right: Quick edit toggles */}
        <div className="flex items-center gap-1.5">
          <button
            onClick={handleSplitAtPlayhead}
            disabled={!activeVisual}
            title="Split clip at playhead (S)"
            className="flex items-center gap-1 text-xs px-2 py-1 rounded bg-zinc-900 border border-zinc-800 text-zinc-300 hover:bg-zinc-800 disabled:opacity-35"
          >
            <Scissors className="w-3.5 h-3.5 text-sky-400" />
            <span className="hidden sm:inline">Split</span>
          </button>
          <button
            onClick={() => setRippleMode(!rippleMode)}
            title="Ripple edit mode (closes gaps automatically)"
            className={`flex items-center gap-1 text-xs px-2 py-1 rounded border transition ${
              rippleMode
                ? "bg-amber-500/15 border-amber-500/50 text-amber-300"
                : "bg-zinc-900 border-zinc-800 text-zinc-400"
            }`}
          >
            <Magnet className="w-3.5 h-3.5" />
            <span className="hidden lg:inline">Ripple</span>
          </button>
          {isVertical && (
            <button
              onClick={() => setShowSafeZones(!showSafeZones)}
              title="Toggle 9:16 safe-zone guides"
              className={`p-1.5 rounded border ${
                showSafeZones
                  ? "bg-amber-500/15 border-amber-500/50 text-amber-300"
                  : "bg-zinc-900 border-zinc-800 text-zinc-400"
              }`}
            >
              <Shield className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>
    </section>
  );
};
