import React, { useState } from "react";
import {
  Camera,
  Download,
  Film,
  Plus,
  Radio,
  Redo2,
  RotateCcw,
  Undo2,
  Sparkles,
} from "lucide-react";
import { useEditorStore, getActiveSequence } from "../store";
import { api } from "../api";

interface TopBarProps {
  onOpenExport: () => void;
  onOpenNewSeq: () => void;
}

export const TopBar: React.FC<TopBarProps> = ({ onOpenExport, onOpenNewSeq }) => {
  const doc = useEditorStore((s) => s.doc);
  const undo = useEditorStore((s) => s.undo);
  const wsConnected = useEditorStore((s) => s.wsConnected);
  const lastActivity = useEditorStore((s) => s.lastActivity);
  const snapshots = useEditorStore((s) => s.snapshots);
  const performUndo = useEditorStore((s) => s.performUndo);
  const performRedo = useEditorStore((s) => s.performRedo);
  const setError = useEditorStore((s) => s.setError);

  const [showSnaps, setShowSnaps] = useState(false);
  const [snapLabel, setSnapLabel] = useState("");
  const activeSeq = getActiveSequence(doc);

  const handleSaveSnap = async () => {
    const lbl = snapLabel.trim() || `Checkpoint rev #${doc?.revision ?? 0}`;
    try {
      await api.createSnapshot(lbl);
      setSnapLabel("");
    } catch (e) {
      setError(String(e));
    }
  };

  const handleRestoreSnap = async (id: string) => {
    try {
      await api.restoreSnapshot(id);
      setShowSnaps(false);
    } catch (e) {
      setError(String(e));
    }
  };

  return (
    <header className="h-12 bg-[#10131a] border-b border-zinc-800/90 px-3 flex items-center justify-between gap-3 shrink-0 select-none">
      {/* Left: Brand & Sequence Switcher */}
      <div className="flex items-center gap-3 min-w-0">
        <div className="flex items-center gap-2">
          <div className="w-7 h-7 rounded-lg bg-gradient-to-br from-amber-500 to-orange-600 flex items-center justify-center shadow-sm shadow-amber-950/60">
            <Film className="w-4 h-4 text-zinc-950" />
          </div>
          <div className="leading-tight">
            <div className="text-sm font-semibold tracking-tight text-zinc-100 flex items-center gap-1.5">
              GravityCut
              <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-zinc-800 text-zinc-400">
                rev {doc?.revision ?? 0}
              </span>
            </div>
            <div className="text-[11px] text-zinc-500 truncate max-w-[190px]">
              {doc?.project.name ?? "Loading..."}
            </div>
          </div>
        </div>

        <div className="h-5 w-px bg-zinc-800" />

        {/* Sequence selector */}
        <div className="flex items-center gap-1.5">
          <select
            value={activeSeq?.id ?? ""}
            onChange={(e) => api.activateSequence(e.target.value).catch((err) => setError(String(err)))}
            className="bg-[#171b26] border border-zinc-700/80 text-zinc-200 text-xs rounded-md px-2.5 py-1.5 focus:outline-none focus:border-amber-500"
          >
            {(doc?.sequences ?? []).map((s) => (
              <option key={s.id} value={s.id}>
                [{s.aspectRatio}] {s.name}
              </option>
            ))}
          </select>
          <button
            onClick={onOpenNewSeq}
            title="Create new sequence or spin off 9:16 vertical Short"
            className="flex items-center gap-1 text-xs px-2 py-1.5 rounded-md bg-zinc-800/90 hover:bg-zinc-700 text-zinc-200 border border-zinc-700/70 transition"
          >
            <Plus className="w-3.5 h-3.5" />
            <span className="hidden xl:inline">New / 9:16</span>
          </button>
        </div>
      </div>

      {/* Center: Live Antigravity Activity Pill */}
      <div className="hidden md:flex items-center gap-2 min-w-0 max-w-md">
        <div
          className={`flex items-center gap-1.5 text-[11px] px-2.5 py-1 rounded-full border ${
            wsConnected
              ? "bg-emerald-950/50 border-emerald-700/50 text-emerald-300"
              : "bg-rose-950/50 border-rose-700/50 text-rose-300"
          }`}
        >
          <Radio className={`w-3 h-3 ${wsConnected ? "animate-pulse" : ""}`} />
          <span>{wsConnected ? "Antigravity Live Sync" : "Reconnecting..."}</span>
        </div>
        {lastActivity && (
          <div className="flex items-center gap-1 text-[11px] text-zinc-400 truncate bg-zinc-900/90 border border-zinc-800 px-2.5 py-1 rounded-full">
            {lastActivity.actor !== "user" && lastActivity.actor !== "system" && (
              <Sparkles className="w-3 h-3 text-amber-400 shrink-0" />
            )}
            <span className="truncate">{lastActivity.label}</span>
          </div>
        )}
      </div>

      {/* Right: Undo, Redo, Snapshots, Export */}
      <div className="flex items-center gap-1.5 relative">
        <button
          onClick={performUndo}
          disabled={!undo.canUndo}
          title={undo.undoLabel ? `Undo: ${undo.undoLabel} (Ctrl+Z)` : "Undo (Ctrl+Z)"}
          className="p-1.5 rounded-md bg-zinc-900 border border-zinc-800 text-zinc-300 hover:bg-zinc-800 disabled:opacity-35 disabled:pointer-events-none"
        >
          <Undo2 className="w-4 h-4" />
        </button>
        <button
          onClick={performRedo}
          disabled={!undo.canRedo}
          title={undo.redoLabel ? `Redo: ${undo.redoLabel} (Ctrl+Shift+Z)` : "Redo (Ctrl+Shift+Z)"}
          className="p-1.5 rounded-md bg-zinc-900 border border-zinc-800 text-zinc-300 hover:bg-zinc-800 disabled:opacity-35 disabled:pointer-events-none"
        >
          <Redo2 className="w-4 h-4" />
        </button>

        {/* Snapshots popover */}
        <div className="relative">
          <button
            onClick={() => setShowSnaps((v) => !v)}
            className="flex items-center gap-1.5 text-xs px-2.5 py-1.5 rounded-md bg-zinc-900 border border-zinc-800 text-zinc-300 hover:bg-zinc-800"
          >
            <Camera className="w-3.5 h-3.5 text-sky-400" />
            <span className="hidden sm:inline">Snapshots</span>
            {snapshots.length > 0 && (
              <span className="text-[10px] font-mono text-zinc-500">({snapshots.length})</span>
            )}
          </button>

          {showSnaps && (
            <div className="absolute right-0 mt-2 w-80 bg-[#141822] border border-zinc-700 rounded-lg shadow-2xl p-3 z-50">
              <div className="text-xs font-semibold text-zinc-200 mb-2">Project Checkpoints</div>
              <div className="flex gap-1.5 mb-3">
                <input
                  value={snapLabel}
                  onChange={(e) => setSnapLabel(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && handleSaveSnap()}
                  placeholder="Checkpoint name..."
                  className="flex-1 text-xs bg-zinc-900 border border-zinc-700 rounded px-2 py-1.5 text-zinc-100 focus:outline-none focus:border-sky-500"
                />
                <button
                  onClick={handleSaveSnap}
                  className="text-xs px-2.5 py-1.5 rounded bg-sky-600 hover:bg-sky-500 text-white font-medium"
                >
                  Save
                </button>
              </div>
              <div className="max-h-56 overflow-y-auto space-y-1.5">
                {snapshots.length === 0 ? (
                  <div className="text-xs text-zinc-500 py-3 text-center">No snapshots saved yet</div>
                ) : (
                  snapshots.map((sn) => (
                    <div
                      key={sn.id}
                      className="flex items-center justify-between gap-2 text-xs bg-zinc-900/80 border border-zinc-800 rounded px-2.5 py-1.5"
                    >
                      <div className="min-w-0">
                        <div className="text-zinc-200 truncate">{sn.label}</div>
                        <div className="text-[10px] text-zinc-500">
                          rev {sn.revision} · {sn.actor}
                        </div>
                      </div>
                      <button
                        onClick={() => handleRestoreSnap(sn.id)}
                        className="shrink-0 flex items-center gap-1 px-2 py-1 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-200 text-[11px]"
                      >
                        <RotateCcw className="w-3 h-3" />
                        Restore
                      </button>
                    </div>
                  ))
                )}
              </div>
            </div>
          )}
        </div>

        <button
          onClick={onOpenExport}
          className="flex items-center gap-1.5 text-xs font-semibold px-3 py-1.5 rounded-md bg-amber-500 hover:bg-amber-400 text-zinc-950 transition shadow-sm"
        >
          <Download className="w-3.5 h-3.5" />
          Export MP4
        </button>
      </div>
    </header>
  );
};
