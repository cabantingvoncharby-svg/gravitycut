import React, { useMemo, useState, useEffect, useRef } from "react";
import {
  FileText,
  Mic,
  Scissors,
  Search,
  Sparkles,
  Smartphone,
  X,
} from "lucide-react";
import {
  buildSequenceTranscript,
  formatTimecode,
  getPrimaryVideoTrack,
  SequenceTranscriptItem,
} from "@gravitycut/core";
import { useEditorStore, getActiveSequence } from "../store";
import { api } from "../api";

interface TranscriptPanelProps {
  onSpinOffRange: (startMs: number, endMs: number) => void;
}

export const TranscriptPanel: React.FC<TranscriptPanelProps> = ({ onSpinOffRange }) => {
  const doc = useEditorStore((s) => s.doc);
  const currentTimeMs = useEditorStore((s) => s.currentTimeMs);
  const setCurrentTimeMs = useEditorStore((s) => s.setCurrentTimeMs);
  const setSelectedProposalId = useEditorStore((s) => s.setSelectedProposalId);
  const applyOps = useEditorStore((s) => s.applyOps);
  const jobs = useEditorStore((s) => s.jobs);
  const setError = useEditorStore((s) => s.setError);

  const [query, setQuery] = useState("");
  const [autoScroll, setAutoScroll] = useState(true);
  const [selAnchorIdx, setSelAnchorIdx] = useState<number | null>(null);
  const [selEndIdx, setSelEndIdx] = useState<number | null>(null);
  const activeWordRef = useRef<HTMLSpanElement | null>(null);

  const activeSeq = getActiveSequence(doc);

  const seqTranscript = useMemo(() => {
    if (!doc || !activeSeq) return null;
    try {
      return buildSequenceTranscript(doc, activeSeq.id, { minSilenceGapMs: 350 });
    } catch {
      return null;
    }
  }, [doc, activeSeq]);

  const items = seqTranscript?.items ?? [];

  // Active item at current playhead
  const activeItemIdx = useMemo(() => {
    for (let i = 0; i < items.length; i++) {
      if (currentTimeMs >= items[i].timelineStartMs && currentTimeMs <= items[i].timelineEndMs + 40) {
        return i;
      }
    }
    return -1;
  }, [items, currentTimeMs]);

  useEffect(() => {
    if (autoScroll && activeWordRef.current) {
      activeWordRef.current.scrollIntoView({ block: "nearest", behavior: "smooth" });
    }
  }, [activeItemIdx, autoScroll]);

  // Clear selection when transcript changes length
  useEffect(() => {
    setSelAnchorIdx(null);
    setSelEndIdx(null);
  }, [doc?.revision, activeSeq?.id]);

  const selBounds = useMemo(() => {
    if (selAnchorIdx === null || selEndIdx === null) return null;
    const lo = Math.min(selAnchorIdx, selEndIdx);
    const hi = Math.max(selAnchorIdx, selEndIdx);
    const first = items[lo];
    const last = items[hi];
    if (!first || !last) return null;
    return {
      lo,
      hi,
      count: hi - lo + 1,
      startMs: first.timelineStartMs,
      endMs: last.timelineEndMs,
    };
  }, [selAnchorIdx, selEndIdx, items]);

  const handleCutSelection = async () => {
    if (!selBounds) return;
    await applyOps(
      [
        {
          type: "cut_timeline_range",
          startMs: selBounds.startMs,
          endMs: selBounds.endMs,
          ripple: true,
        },
      ],
      `Transcript cut (${((selBounds.endMs - selBounds.startMs) / 1000).toFixed(2)}s)`
    );
    setSelAnchorIdx(null);
    setSelEndIdx(null);
  };

  // Delete / Backspace shortcut while transcript words are selected
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!selBounds) return;
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA") return;
      if (e.key === "Backspace" || e.key === "Delete") {
        e.preventDefault();
        handleCutSelection();
      } else if (e.key === "Escape") {
        setSelAnchorIdx(null);
        setSelEndIdx(null);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [selBounds]);

  // Find primary media without transcript for quick CTA
  const primaryMedia = useMemo(() => {
    if (!doc || !activeSeq) return null;
    const v1 = getPrimaryVideoTrack(activeSeq);
    const firstClip = activeSeq.clips.find((c) => c.trackId === v1.id);
    if (firstClip) return doc.media.find((m) => m.id === firstClip.mediaId) ?? null;
    return doc.media[0] ?? null;
  }, [doc, activeSeq]);

  const activeSttJob = jobs.find(
    (j) => j.kind === "transcribe" && j.status === "running" && (!primaryMedia || j.mediaId === primaryMedia.id)
  );

  const handleItemClick = (idx: number, item: SequenceTranscriptItem, e: React.MouseEvent) => {
    if (e.shiftKey && selAnchorIdx !== null) {
      setSelEndIdx(idx);
      return;
    }
    setSelAnchorIdx(idx);
    setSelEndIdx(idx);
    setCurrentTimeMs(item.timelineStartMs);
    if (item.pendingProposalIds.length > 0) {
      setSelectedProposalId(item.pendingProposalIds[0]);
    }
  };

  const handleCutSilence = async (item: Extract<SequenceTranscriptItem, { kind: "silence" }>, e: React.MouseEvent) => {
    e.stopPropagation();
    const pad = Math.min(70, Math.floor(item.durationMs / 4));
    const cutStart = item.timelineStartMs + pad;
    const cutEnd = item.timelineEndMs - pad;
    if (cutEnd - cutStart < 40) return;
    await applyOps(
      [{ type: "cut_timeline_range", startMs: cutStart, endMs: cutEnd, ripple: true }],
      `Cut ${(item.durationMs / 1000).toFixed(2)}s pause`
    );
  };

  const lowerQ = query.trim().toLowerCase();

  return (
    <aside className="w-[310px] xl:w-[350px] bg-[#0e1118] border-r border-zinc-800/90 flex flex-col min-h-0 shrink-0">
      {/* Header */}
      <div className="px-3 py-2 border-b border-zinc-800/80 flex items-center justify-between">
        <div className="flex items-center gap-1.5 text-xs font-semibold text-zinc-200">
          <FileText className="w-3.5 h-3.5 text-sky-400" />
          <span>Transcript</span>
          {seqTranscript && seqTranscript.wordCount > 0 && (
            <span className="text-[10px] font-mono text-zinc-500 ml-1">
              {seqTranscript.wordCount}w
            </span>
          )}
        </div>
        <label className="flex items-center gap-1 text-[11px] text-zinc-400 cursor-pointer">
          <input
            type="checkbox"
            checked={autoScroll}
            onChange={(e) => setAutoScroll(e.target.checked)}
            className="accent-amber-500 rounded"
          />
          Follow
        </label>
      </div>

      {/* Search bar */}
      <div className="px-2.5 py-2 border-b border-zinc-800/60">
        <div className="relative">
          <Search className="w-3.5 h-3.5 text-zinc-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search words... (Shift+Click to select range)"
            className="w-full bg-[#151923] border border-zinc-800 rounded-md pl-8 pr-7 py-1.5 text-xs text-zinc-200 placeholder:text-zinc-500 focus:outline-none focus:border-sky-500"
          />
          {query && (
            <button
              onClick={() => setQuery("")}
              className="absolute right-2 top-1/2 -translate-y-1/2 text-zinc-500 hover:text-zinc-300"
            >
              <X className="w-3 h-3" />
            </button>
          )}
        </div>
      </div>

      {/* Body */}
      <div className="flex-1 overflow-y-auto px-3 py-3 text-[13px] leading-7 select-none">
        {items.length === 0 ? (
          <div className="h-full flex flex-col items-center justify-center text-center px-4 gap-3">
            <div className="w-10 h-10 rounded-full bg-zinc-900 border border-zinc-800 flex items-center justify-center">
              <Mic className="w-5 h-5 text-zinc-500" />
            </div>
            <div className="text-xs text-zinc-400 leading-relaxed">
              {primaryMedia
                ? `No word-level transcript yet for "${primaryMedia.name}".`
                : "Import a talking-head video in the Media tab to start editing by text and timeline."}
            </div>
            {primaryMedia && (
              <button
                disabled={Boolean(activeSttJob)}
                onClick={() =>
                  api
                    .transcribeMedia(primaryMedia.id, { provider: "faster-whisper", model: "small" })
                    .catch((e) => setError(String(e)))
                }
                className="flex items-center gap-1.5 text-xs font-medium px-3 py-2 rounded-md bg-sky-600 hover:bg-sky-500 disabled:opacity-50 text-white transition"
              >
                <Sparkles className="w-3.5 h-3.5" />
                {activeSttJob
                  ? `${activeSttJob.message} (${activeSttJob.progress}%)`
                  : "Transcribe Locally (Whisper CPU)"}
              </button>
            )}
          </div>
        ) : (
          <div className="flex flex-wrap items-baseline gap-y-1">
            {items.map((item, idx) => {
              const isSelected = selBounds !== null && idx >= selBounds.lo && idx <= selBounds.hi;
              const isActive = idx === activeItemIdx;
              const hasProposal = item.pendingProposalIds.length > 0;

              if (item.kind === "silence") {
                return (
                  <span
                    key={item.id}
                    ref={isActive ? activeWordRef : undefined}
                    onClick={(e) => handleItemClick(idx, item, e)}
                    title={`Pause ${(item.durationMs / 1000).toFixed(2)}s at ${formatTimecode(item.timelineStartMs)} — click × to tighten`}
                    className={`group inline-flex items-center gap-0.5 mx-1 px-1.5 py-0 rounded text-[10px] font-mono cursor-pointer border transition ${
                      isSelected
                        ? "bg-rose-500/30 border-rose-400 text-rose-100"
                        : hasProposal
                          ? "bg-amber-500/20 border-amber-500/70 text-amber-200"
                          : isActive
                            ? "bg-sky-500/25 border-sky-400 text-sky-100"
                            : "bg-zinc-900 border-zinc-800 text-zinc-500 hover:border-zinc-600 hover:text-zinc-300"
                    }`}
                  >
                    <span>{(item.durationMs / 1000).toFixed(1)}s</span>
                    <button
                      onClick={(e) => handleCutSilence(item, e)}
                      className="opacity-60 group-hover:opacity-100 hover:text-rose-400 ml-0.5"
                      title="Cut this pause"
                    >
                      ×
                    </button>
                  </span>
                );
              }

              const matchesQuery = lowerQ.length > 0 && item.text.toLowerCase().includes(lowerQ);

              return (
                <span
                  key={item.id}
                  ref={isActive ? activeWordRef : undefined}
                  onClick={(e) => handleItemClick(idx, item, e)}
                  title={`${formatTimecode(item.timelineStartMs)}${hasProposal ? " · Pending AI proposal" : ""}`}
                  className={`px-1 py-0.5 rounded cursor-pointer transition-colors ${
                    isSelected
                      ? "bg-rose-500/35 text-rose-50 ring-1 ring-rose-400/70"
                      : isActive
                        ? "bg-sky-500/35 text-sky-50 font-medium"
                        : hasProposal
                          ? "bg-amber-500/20 text-amber-100 border-b-2 border-amber-400/90"
                          : matchesQuery
                            ? "bg-emerald-500/30 text-emerald-100"
                            : "text-zinc-200 hover:bg-zinc-800/80"
                  }`}
                >
                  {item.text}{" "}
                </span>
              );
            })}
          </div>
        )}
      </div>

      {/* Selection floating action bar */}
      {selBounds && (
        <div className="p-2.5 bg-[#151a26] border-t border-zinc-700/80 flex flex-col gap-2">
          <div className="flex items-center justify-between text-[11px] text-zinc-300">
            <span>
              Selected {selBounds.count} item(s) ·{" "}
              <span className="font-mono text-amber-300">
                {formatTimecode(selBounds.startMs)}–{formatTimecode(selBounds.endMs)}
              </span>
            </span>
            <button
              onClick={() => {
                setSelAnchorIdx(null);
                setSelEndIdx(null);
              }}
              className="text-zinc-500 hover:text-zinc-300"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              onClick={handleCutSelection}
              className="flex-1 flex items-center justify-center gap-1.5 text-xs font-medium px-2.5 py-1.5 rounded bg-rose-600 hover:bg-rose-500 text-white"
            >
              <Scissors className="w-3.5 h-3.5" />
              Ripple Cut (Del)
            </button>
            <button
              onClick={() => onSpinOffRange(selBounds.startMs, selBounds.endMs)}
              title="Create a 9:16 vertical Short sequence from this exact spoken span"
              className="flex items-center justify-center gap-1 text-xs font-medium px-2.5 py-1.5 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-100 border border-zinc-700"
            >
              <Smartphone className="w-3.5 h-3.5 text-amber-400" />
              9:16 Clip
            </button>
          </div>
        </div>
      )}
    </aside>
  );
};
