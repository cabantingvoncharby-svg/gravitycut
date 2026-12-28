import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  BookmarkPlus,
  Lock,
  Scissors,
  Trash2,
  Unlock,
  Volume2,
  VolumeX,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import {
  Clip,
  formatTimecode,
  getClipDurationMs,
  getPrimaryVideoTrack,
  getSequenceDurationMs,
  mapSourceRangeToTimeline,
} from "@gravitycut/core";
import { useEditorStore, getActiveSequence } from "../store";

const WaveformCanvas: React.FC<{
  peaks: number[];
  peaksPerSec: number;
  sourceInMs: number;
  sourceOutMs: number;
  widthPx: number;
  color: string;
}> = ({ peaks, peaksPerSec, sourceInMs, sourceOutMs, widthPx, color }) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || peaks.length === 0 || widthPx < 4) return;
    const w = Math.min(4096, Math.max(4, Math.round(widthPx)));
    const h = 36;
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = color;

    const startIdx = Math.floor((sourceInMs / 1000) * peaksPerSec);
    const endIdx = Math.min(peaks.length, Math.ceil((sourceOutMs / 1000) * peaksPerSec));
    const span = Math.max(1, endIdx - startIdx);
    const bars = Math.max(1, Math.floor(w / 2));

    for (let b = 0; b < bars; b++) {
      const i0 = startIdx + Math.floor((b / bars) * span);
      const i1 = Math.max(i0 + 1, startIdx + Math.floor(((b + 1) / bars) * span));
      let peak = 0;
      for (let i = i0; i < Math.min(peaks.length, i1); i++) {
        if (peaks[i] > peak) peak = peaks[i];
      }
      const barH = Math.max(2, Math.round(peak * (h - 4)));
      ctx.fillRect(b * 2, Math.round((h - barH) / 2), 1.5, barH);
    }
  }, [peaks, peaksPerSec, sourceInMs, sourceOutMs, widthPx, color]);

  return <canvas ref={canvasRef} className="w-full h-9 pointer-events-none opacity-75" />;
};

export const TimelinePanel: React.FC = () => {
  const doc = useEditorStore((s) => s.doc);
  const currentTimeMs = useEditorStore((s) => s.currentTimeMs);
  const selectedClipId = useEditorStore((s) => s.selectedClipId);
  const selectedProposalId = useEditorStore((s) => s.selectedProposalId);
  const pxPerSec = useEditorStore((s) => s.pxPerSec);
  const rippleMode = useEditorStore((s) => s.rippleMode);
  const peaksCache = useEditorStore((s) => s.peaksCache);

  const setCurrentTimeMs = useEditorStore((s) => s.setCurrentTimeMs);
  const setSelectedClipId = useEditorStore((s) => s.setSelectedClipId);
  const setSelectedProposalId = useEditorStore((s) => s.setSelectedProposalId);
  const setPxPerSec = useEditorStore((s) => s.setPxPerSec);
  const applyOps = useEditorStore((s) => s.applyOps);

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [trimState, setTrimState] = useState<{
    clipId: string;
    edge: "left" | "right";
    startClientX: number;
    origIn: number;
    origOut: number;
    origStart: number;
    speed: number;
    maxDur: number;
    previewIn: number;
    previewOut: number;
  } | null>(null);

  const activeSeq = getActiveSequence(doc);
  const totalDurationMs = useMemo(() => (activeSeq ? Math.max(15000, getSequenceDurationMs(activeSeq) + 5000) : 30000), [activeSeq]);
  const timelineWidthPx = Math.max(800, Math.round((totalDurationMs / 1000) * pxPerSec));

  const msToPx = (ms: number) => (ms / 1000) * pxPerSec;
  const pxToMs = (px: number) => Math.max(0, Math.round((px / pxPerSec) * 1000));

  // Pending proposals mapped to live timeline coordinates
  const mappedProposals = useMemo(() => {
    if (!activeSeq) return [];
    const list: Array<{ proposalId: string; kind: string; reason: string; startMs: number; endMs: number }> = [];
    for (const p of activeSeq.proposals) {
      if (p.status !== "pending") continue;
      const spans = mapSourceRangeToTimeline(activeSeq, p.mediaId, p.sourceStartMs, p.sourceEndMs);
      for (const sp of spans) {
        list.push({
          proposalId: p.id,
          kind: p.kind,
          reason: p.reason,
          startMs: sp.timelineStartMs,
          endMs: sp.timelineEndMs,
        });
      }
    }
    return list;
  }, [activeSeq]);

  // Handle trim drag
  useEffect(() => {
    if (!trimState) return;
    const onMove = (e: MouseEvent) => {
      const dxPx = e.clientX - trimState.startClientX;
      const deltaTimelineMs = Math.round((dxPx / pxPerSec) * 1000);
      const deltaSrcMs = Math.round(deltaTimelineMs * trimState.speed);

      if (trimState.edge === "left") {
        const nextIn = Math.max(0, Math.min(trimState.origOut - 80, trimState.origIn + deltaSrcMs));
        setTrimState((s) => (s ? { ...s, previewIn: nextIn } : null));
      } else {
        const nextOut = Math.min(trimState.maxDur, Math.max(trimState.origIn + 80, trimState.origOut + deltaSrcMs));
        setTrimState((s) => (s ? { ...s, previewOut: nextOut } : null));
      }
    };
    const onUp = () => {
      const st = trimState;
      setTrimState(null);
      if (st.previewIn !== st.origIn || st.previewOut !== st.origOut) {
        applyOps(
          [
            {
              type: "trim_clip",
              clipId: st.clipId,
              sourceInMs: st.previewIn,
              sourceOutMs: st.previewOut,
              ripple: rippleMode,
            },
          ],
          "Trimmed clip"
        );
      }
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
  }, [trimState, pxPerSec, rippleMode, applyOps]);

  const handleRulerSeek = (e: React.MouseEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left;
    setCurrentTimeMs(pxToMs(x));
  };

  const handleSplitSelected = async () => {
    if (!activeSeq) return;
    const v1 = getPrimaryVideoTrack(activeSeq);
    const clip =
      activeSeq.clips.find((c) => c.id === selectedClipId) ??
      activeSeq.clips.find(
        (c) =>
          c.trackId === v1.id &&
          currentTimeMs > c.timelineStartMs + 40 &&
          currentTimeMs < c.timelineStartMs + getClipDurationMs(c) - 40
      );
    if (!clip) return;
    await applyOps([{ type: "split_clip", clipId: clip.id, atTimelineMs: currentTimeMs }], "Split clip");
  };

  const handleDeleteSelected = async () => {
    if (!selectedClipId) return;
    await applyOps(
      [{ type: "delete_clip", clipId: selectedClipId, ripple: rippleMode }],
      rippleMode ? "Ripple deleted clip" : "Deleted clip"
    );
    setSelectedClipId(null);
  };

  const handleAddMarker = async () => {
    await applyOps(
      [
        {
          type: "add_marker",
          timeMs: currentTimeMs,
          label: `Marker ${formatTimecode(currentTimeMs)}`,
          kind: "note",
        },
      ],
      "Added marker"
    );
  };

  // Ruler tick spacing based on zoom
  const tickStepSec = pxPerSec >= 100 ? 1 : pxPerSec >= 40 ? 2 : pxPerSec >= 18 ? 5 : 10;
  const ticks: number[] = [];
  for (let s = 0; s <= Math.ceil(totalDurationMs / 1000); s += tickStepSec) {
    ticks.push(s);
  }

  const startTrim = (clip: Clip, edge: "left" | "right", e: React.MouseEvent) => {
    e.stopPropagation();
    const media = doc?.media.find((m) => m.id === clip.mediaId);
    setTrimState({
      clipId: clip.id,
      edge,
      startClientX: e.clientX,
      origIn: clip.sourceInMs,
      origOut: clip.sourceOutMs,
      origStart: clip.timelineStartMs,
      speed: clip.speed || 1,
      maxDur: media?.durationMs ?? clip.sourceOutMs + 60000,
      previewIn: clip.sourceInMs,
      previewOut: clip.sourceOutMs,
    });
  };

  return (
    <section className="h-[270px] bg-[#0d1017] border-t border-zinc-800/90 flex flex-col shrink-0 select-none">
      {/* Timeline Toolbar */}
      <div className="h-9 px-3 bg-[#11151f] border-b border-zinc-800/80 flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <button
            onClick={handleSplitSelected}
            title="Split clip at playhead (S)"
            className="flex items-center gap-1 text-[11px] px-2 py-1 rounded bg-zinc-900 border border-zinc-800 text-zinc-300 hover:bg-zinc-800"
          >
            <Scissors className="w-3.5 h-3.5 text-sky-400" />
            Split (S)
          </button>
          <button
            onClick={handleDeleteSelected}
            disabled={!selectedClipId}
            title="Delete selected clip (Del)"
            className="flex items-center gap-1 text-[11px] px-2 py-1 rounded bg-zinc-900 border border-zinc-800 text-zinc-300 hover:bg-rose-950/60 hover:text-rose-200 disabled:opacity-35"
          >
            <Trash2 className="w-3.5 h-3.5 text-rose-400" />
            Delete
          </button>
          <button
            onClick={handleAddMarker}
            title="Drop marker at playhead"
            className="flex items-center gap-1 text-[11px] px-2 py-1 rounded bg-zinc-900 border border-zinc-800 text-zinc-300 hover:bg-zinc-800"
          >
            <BookmarkPlus className="w-3.5 h-3.5 text-amber-400" />
            Marker
          </button>
        </div>

        <div className="flex items-center gap-2 text-[11px] text-zinc-400">
          <span>
            {activeSeq?.clips.length ?? 0} clips · {activeSeq?.markers.length ?? 0} markers
          </span>
          <div className="h-4 w-px bg-zinc-800" />
          <button onClick={() => setPxPerSec(pxPerSec / 1.35)} className="p-1 hover:text-zinc-100">
            <ZoomOut className="w-3.5 h-3.5" />
          </button>
          <input
            type="range"
            min={10}
            max={220}
            value={pxPerSec}
            onChange={(e) => setPxPerSec(Number(e.target.value))}
            className="w-24 accent-amber-500"
          />
          <button onClick={() => setPxPerSec(pxPerSec * 1.35)} className="p-1 hover:text-zinc-100">
            <ZoomIn className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Main Track Headers + Scrollable Lanes */}
      <div className="flex-1 flex min-h-0 overflow-hidden">
        {/* Track Headers */}
        <div className="w-36 bg-[#10141d] border-r border-zinc-800/90 flex flex-col shrink-0">
          <div className="h-7 border-b border-zinc-800/80 px-2 flex items-center text-[10px] font-mono text-zinc-500 uppercase">
            Tracks
          </div>
          <div className="flex-1 overflow-hidden">
            {(activeSeq?.tracks ?? []).map((track) => (
              <div
                key={track.id}
                className="h-12 border-b border-zinc-800/60 px-2.5 flex items-center justify-between gap-1"
              >
                <div className="min-w-0">
                  <div className="text-[11px] font-medium text-zinc-200 truncate">{track.name}</div>
                  <div className="text-[9px] uppercase tracking-wider text-zinc-500">{track.kind}</div>
                </div>
                <div className="flex items-center gap-0.5">
                  <button
                    onClick={() =>
                      applyOps([{ type: "update_track", trackId: track.id, muted: !track.muted }], `Toggle mute ${track.name}`)
                    }
                    className={`p-1 rounded ${track.muted ? "text-rose-400 bg-rose-950/50" : "text-zinc-500 hover:text-zinc-200"}`}
                    title="Mute track"
                  >
                    {track.muted ? <VolumeX className="w-3 h-3" /> : <Volume2 className="w-3 h-3" />}
                  </button>
                  <button
                    onClick={() =>
                      applyOps([{ type: "update_track", trackId: track.id, locked: !track.locked }], `Toggle lock ${track.name}`)
                    }
                    className={`p-1 rounded ${track.locked ? "text-amber-400 bg-amber-950/50" : "text-zinc-500 hover:text-zinc-200"}`}
                    title="Lock track"
                  >
                    {track.locked ? <Lock className="w-3 h-3" /> : <Unlock className="w-3 h-3" />}
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* Scrollable Ruler + Lanes */}
        <div
          ref={scrollRef}
          onWheel={(e) => {
            if (e.ctrlKey) {
              e.preventDefault();
              setPxPerSec(pxPerSec * (e.deltaY < 0 ? 1.15 : 0.87));
            }
          }}
          className="flex-1 overflow-x-auto overflow-y-auto relative"
        >
          <div style={{ width: `${timelineWidthPx}px`, minWidth: "100%" }} className="relative min-h-full">
            {/* Ruler */}
            <div
              onMouseDown={handleRulerSeek}
              className="h-7 bg-[#121621] border-b border-zinc-800/90 sticky top-0 z-20 cursor-pointer relative"
            >
              {ticks.map((sec) => (
                <div
                  key={sec}
                  style={{ left: `${sec * pxPerSec}px` }}
                  className="absolute top-0 bottom-0 border-l border-zinc-700/70 pl-1 text-[10px] font-mono text-zinc-500 pointer-events-none"
                >
                  {formatTimecode(sec * 1000).slice(0, 5)}
                </div>
              ))}

              {/* Markers */}
              {(activeSeq?.markers ?? []).map((m) => (
                <div
                  key={m.id}
                  onMouseDown={(e) => {
                    e.stopPropagation();
                    setCurrentTimeMs(m.timeMs);
                  }}
                  style={{ left: `${msToPx(m.timeMs)}px`, backgroundColor: m.color }}
                  title={`${m.kind.toUpperCase()}: ${m.label} (${formatTimecode(m.timeMs)})`}
                  className="absolute bottom-0.5 px-1.5 py-0 rounded-sm text-[9px] font-semibold text-zinc-950 shadow cursor-pointer max-w-[120px] truncate"
                >
                  {m.label}
                </div>
              ))}
            </div>

            {/* Track Lanes */}
            {(activeSeq?.tracks ?? []).map((track) => {
              const clips = (activeSeq?.clips ?? []).filter((c) => c.trackId === track.id);
              const isPrimary = track.kind === "video";
              const isAudio = track.kind === "audio";
              const isBroll = track.kind === "broll";

              return (
                <div
                  key={track.id}
                  onMouseDown={(e) => {
                    if (e.target === e.currentTarget) {
                      const rect = e.currentTarget.getBoundingClientRect();
                      setCurrentTimeMs(pxToMs(e.clientX - rect.left));
                      setSelectedClipId(null);
                    }
                  }}
                  className={`h-12 border-b border-zinc-800/60 relative ${
                    track.muted ? "opacity-45" : ""
                  } ${isPrimary ? "bg-[#0e121c]" : "bg-[#0b0e15]"}`}
                >
                  {clips.map((clip) => {
                    const isTrimming = trimState?.clipId === clip.id;
                    const dispIn = isTrimming ? trimState.previewIn : clip.sourceInMs;
                    const dispOut = isTrimming ? trimState.previewOut : clip.sourceOutMs;
                    const durMs = getClipDurationMs({
                      sourceInMs: dispIn,
                      sourceOutMs: dispOut,
                      speed: clip.speed,
                    });
                    const leftPx = msToPx(clip.timelineStartMs);
                    const widthPx = Math.max(8, msToPx(durMs));
                    const selected = clip.id === selectedClipId;
                    const peaks = peaksCache[clip.mediaId];
                    const mediaName =
                      clip.label ?? doc?.media.find((m) => m.id === clip.mediaId)?.name ?? clip.mediaId;

                    const bgClass = isPrimary
                      ? "bg-sky-950/75 border-sky-500/50"
                      : isBroll
                        ? "bg-violet-950/75 border-violet-500/50"
                        : isAudio
                          ? "bg-emerald-950/75 border-emerald-500/50"
                          : "bg-zinc-800/80 border-zinc-600/50";

                    return (
                      <div
                        key={clip.id}
                        onMouseDown={(e) => {
                          e.stopPropagation();
                          setSelectedClipId(clip.id);
                          const laneRect = e.currentTarget.parentElement?.getBoundingClientRect();
                          if (laneRect) {
                            setCurrentTimeMs(pxToMs(e.clientX - laneRect.left));
                          }
                        }}
                        style={{ left: `${leftPx}px`, width: `${widthPx}px` }}
                        className={`absolute top-1 bottom-1 rounded border overflow-hidden cursor-pointer group ${bgClass} ${
                          selected ? "ring-2 ring-amber-400 border-amber-300 z-10" : "hover:brightness-110"
                        }`}
                      >
                        {/* Waveform inside clip */}
                        {peaks && (
                          <div className="absolute inset-0 flex items-center">
                            <WaveformCanvas
                              peaks={peaks.peaks}
                              peaksPerSec={peaks.peaksPerSec}
                              sourceInMs={dispIn}
                              sourceOutMs={dispOut}
                              widthPx={widthPx}
                              color={isAudio ? "#34d399" : "#38bdf8"}
                            />
                          </div>
                        )}

                        {/* Clip Label */}
                        <div className="relative z-10 px-2 pt-0.5 flex items-center justify-between gap-1 pointer-events-none">
                          <span className="text-[10px] font-medium text-zinc-100 truncate drop-shadow">
                            {mediaName}
                          </span>
                          <span className="text-[9px] font-mono text-zinc-300/80 shrink-0">
                            {(durMs / 1000).toFixed(1)}s
                          </span>
                        </div>

                        {/* Left / Right Trim Handles */}
                        {!track.locked && (
                          <>
                            <div
                              onMouseDown={(e) => startTrim(clip, "left", e)}
                              className="absolute left-0 top-0 bottom-0 w-2 cursor-ew-resize bg-amber-400/0 hover:bg-amber-400/60 z-20"
                              title="Drag to trim clip start"
                            />
                            <div
                              onMouseDown={(e) => startTrim(clip, "right", e)}
                              className="absolute right-0 top-0 bottom-0 w-2 cursor-ew-resize bg-amber-400/0 hover:bg-amber-400/60 z-20"
                              title="Drag to trim clip end"
                            />
                          </>
                        )}
                      </div>
                    );
                  })}

                  {/* Pending AI Proposal bands on V1 */}
                  {isPrimary &&
                    mappedProposals.map((mp, i) => {
                      const leftPx = msToPx(mp.startMs);
                      const widthPx = Math.max(6, msToPx(mp.endMs - mp.startMs));
                      const isSel = mp.proposalId === selectedProposalId;
                      return (
                        <div
                          key={`${mp.proposalId}_${i}`}
                          onMouseDown={(e) => {
                            e.stopPropagation();
                            setSelectedProposalId(mp.proposalId);
                            setCurrentTimeMs(mp.startMs);
                          }}
                          style={{ left: `${leftPx}px`, width: `${widthPx}px` }}
                          title={`AI Proposal (${mp.kind}): ${mp.reason}`}
                          className={`absolute top-0.5 bottom-0.5 rounded proposal-hatch border z-20 cursor-pointer ${
                            isSel
                              ? "border-amber-300 ring-2 ring-amber-400/80"
                              : "border-amber-500/80 hover:border-amber-300"
                          }`}
                        />
                      );
                    })}
                </div>
              );
            })}

            {/* Playhead Needle */}
            <div
              style={{ left: `${msToPx(currentTimeMs)}px` }}
              className="absolute top-0 bottom-0 w-px bg-amber-400 z-30 pointer-events-none shadow-[0_0_8px_rgba(245,158,11,0.8)]"
            >
              <div className="w-2.5 h-2.5 -ml-[4.5px] bg-amber-400 rotate-45 -mt-1 rounded-[1px]" />
            </div>
          </div>
        </div>
      </div>
    </section>
  );
};
