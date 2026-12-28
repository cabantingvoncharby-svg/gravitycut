import React, { useEffect, useState } from "react";
import { AlertCircle, X } from "lucide-react";
import { getClipDurationMs, getPrimaryVideoTrack, getSequenceDurationMs } from "@gravitycut/core";
import { useEditorStore, getActiveSequence } from "./store";
import { TopBar } from "./components/TopBar";
import { TranscriptPanel } from "./components/TranscriptPanel";
import { PreviewPlayer } from "./components/PreviewPlayer";
import { TimelinePanel } from "./components/TimelinePanel";
import { RightPanel } from "./components/RightPanel";
import { ExportModal, NewSequenceModal } from "./components/Modals";

export const App: React.FC = () => {
  const init = useEditorStore((s) => s.init);
  const errorBanner = useEditorStore((s) => s.errorBanner);
  const setError = useEditorStore((s) => s.setError);

  const [showExport, setShowExport] = useState(false);
  const [newSeqRange, setNewSeqRange] = useState<{ startMs: number; endMs: number } | null | undefined>(undefined);

  useEffect(() => {
    init();
  }, [init]);

  // Global NLE keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT")) {
        return;
      }
      const st = useEditorStore.getState();
      const seq = getActiveSequence(st.doc);
      const maxDur = seq ? getSequenceDurationMs(seq) : 0;

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
        e.preventDefault();
        if (e.shiftKey) st.performRedo();
        else st.performUndo();
        return;
      }

      if (e.code === "Space") {
        e.preventDefault();
        st.setIsPlaying(!st.isPlaying);
      } else if (e.key === "k" || e.key === "K") {
        e.preventDefault();
        st.setIsPlaying(false);
      } else if (e.key === "l" || e.key === "L") {
        e.preventDefault();
        st.setPlaybackRate(st.isPlaying ? Math.min(2, st.playbackRate + 0.5) : 1);
        st.setIsPlaying(true);
      } else if (e.key === "j" || e.key === "J") {
        e.preventDefault();
        st.setIsPlaying(false);
        st.setCurrentTimeMs(Math.max(0, st.currentTimeMs - 2000));
      } else if (e.key === ",") {
        e.preventDefault();
        st.setIsPlaying(false);
        st.setCurrentTimeMs(Math.max(0, st.currentTimeMs - 33));
      } else if (e.key === ".") {
        e.preventDefault();
        st.setIsPlaying(false);
        st.setCurrentTimeMs(Math.min(maxDur, st.currentTimeMs + 33));
      } else if (e.key.toLowerCase() === "s" && !e.ctrlKey && !e.metaKey && seq) {
        e.preventDefault();
        const v1 = getPrimaryVideoTrack(seq);
        const clip =
          seq.clips.find((c) => c.id === st.selectedClipId) ??
          seq.clips.find(
            (c) =>
              c.trackId === v1.id &&
              st.currentTimeMs > c.timelineStartMs + 40 &&
              st.currentTimeMs < c.timelineStartMs + getClipDurationMs(c) - 40
          );
        if (clip) {
          st.applyOps([{ type: "split_clip", clipId: clip.id, atTimelineMs: st.currentTimeMs }], "Split clip");
        }
      } else if ((e.key === "Delete" || e.key === "Backspace") && st.selectedClipId) {
        e.preventDefault();
        st.applyOps(
          [{ type: "delete_clip", clipId: st.selectedClipId, ripple: st.rippleMode }],
          st.rippleMode ? "Ripple deleted clip" : "Deleted clip"
        );
        st.setSelectedClipId(null);
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  return (
    <div className="h-screen w-screen flex flex-col bg-[#0a0c10] text-zinc-100 overflow-hidden">
      <TopBar
        onOpenExport={() => setShowExport(true)}
        onOpenNewSeq={() => setNewSeqRange(null)}
      />

      {errorBanner && (
        <div className="bg-rose-950/90 border-b border-rose-700/70 px-4 py-2 flex items-center justify-between text-xs text-rose-200 shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <AlertCircle className="w-4 h-4 shrink-0 text-rose-400" />
            <span className="truncate">{errorBanner}</span>
          </div>
          <button onClick={() => setError(null)} className="text-rose-300 hover:text-white ml-2">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Middle 3-column studio workspace */}
      <div className="flex-1 flex min-h-0 overflow-hidden">
        <TranscriptPanel onSpinOffRange={(startMs, endMs) => setNewSeqRange({ startMs, endMs })} />
        <PreviewPlayer />
        <RightPanel onOpenNewSeq={() => setNewSeqRange(null)} />
      </div>

      {/* Bottom Multi-Track Ripple Timeline */}
      <TimelinePanel />

      {showExport && <ExportModal onClose={() => setShowExport(false)} />}
      {newSeqRange !== undefined && (
        <NewSequenceModal initialRange={newSeqRange} onClose={() => setNewSeqRange(undefined)} />
      )}
    </div>
  );
};
