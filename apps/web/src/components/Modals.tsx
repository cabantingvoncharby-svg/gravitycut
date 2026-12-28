import React, { useState } from "react";
import { Download, Smartphone, X, CheckCircle2 } from "lucide-react";
import {
  AspectRatio,
  ExportQuality,
  ExportResolution,
  RESOLUTION_DIMENSIONS,
  ResolutionTier,
  formatTimecode,
  getSequenceDurationMs,
} from "@gravitycut/core";
import { useEditorStore, getActiveSequence } from "../store";
import { api } from "../api";

export const ExportModal: React.FC<{ onClose: () => void }> = ({ onClose }) => {
  const doc = useEditorStore((s) => s.doc);
  const jobs = useEditorStore((s) => s.jobs);
  const setError = useEditorStore((s) => s.setError);
  const activeSeq = getActiveSequence(doc);

  const [fileName, setFileName] = useState(
    `${(activeSeq?.name ?? "export").replace(/[^a-zA-Z0-9_-]/g, "_")}.mp4`
  );
  const [resolution, setResolution] = useState<ExportResolution>(
    activeSeq && (activeSeq.width >= 2160 || activeSeq.height >= 2160) ? "4k" : "1080p"
  );
  const [fps, setFps] = useState<number>(activeSeq?.fps === 60 ? 60 : activeSeq?.fps === 24 ? 24 : 30);
  const [quality, setQuality] = useState<ExportQuality>("high");
  const [activeJobId, setActiveJobId] = useState<string | null>(null);

  const job = activeJobId ? jobs.find((j) => j.id === activeJobId) : null;
  const durMs = activeSeq ? getSequenceDurationMs(activeSeq) : 0;

  const resolvedDims = activeSeq
    ? resolution === "4k"
      ? RESOLUTION_DIMENSIONS["4k"][activeSeq.aspectRatio]
      : resolution === "1080p"
        ? RESOLUTION_DIMENSIONS["1080p"][activeSeq.aspectRatio]
        : { width: activeSeq.width, height: activeSeq.height }
    : { width: 1920, height: 1080 };

  const handleExport = async () => {
    if (!activeSeq) return;
    try {
      const res = await api.renderExport(activeSeq.id, { fileName, quality, resolution, fps });
      setActiveJobId(res.jobId);
    } catch (e) {
      setError(String(e));
    }
  };

  return (
    <div className="fixed inset-0 bg-black/70 backdrop-blur-xs z-50 flex items-center justify-center p-4">
      <div className="w-full max-w-lg bg-[#131722] border border-zinc-700 rounded-xl shadow-2xl overflow-hidden">
        <div className="px-4 py-3 border-b border-zinc-800 flex items-center justify-between">
          <div className="flex items-center gap-2 text-sm font-semibold text-zinc-100">
            <Download className="w-4 h-4 text-amber-400" />
            Export Sequence to MP4
          </div>
          <button onClick={onClose} className="text-zinc-500 hover:text-zinc-200">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-4 space-y-4">
          <div className="bg-zinc-900/90 border border-zinc-800 rounded-lg p-3 text-xs text-zinc-300 flex items-center justify-between gap-2">
            <div>
              <div className="font-medium text-zinc-100">{activeSeq?.name}</div>
              <div className="font-mono text-[11px] text-amber-300 mt-0.5">
                {resolvedDims.width}×{resolvedDims.height} ({activeSeq?.aspectRatio}) · {fps} fps ·{" "}
                {formatTimecode(durMs)}
              </div>
            </div>
            {resolution === "4k" && (
              <span className="px-2 py-0.5 rounded bg-amber-500/20 border border-amber-400/60 text-amber-300 font-mono text-[11px] font-bold">
                4K UHD
              </span>
            )}
          </div>

          <label className="block space-y-1">
            <span className="text-xs text-zinc-400">Output Filename</span>
            <input
              value={fileName}
              onChange={(e) => setFileName(e.target.value)}
              className="w-full bg-zinc-950 border border-zinc-800 rounded-md px-3 py-2 text-xs text-zinc-100 focus:outline-none focus:border-amber-500"
            />
          </label>

          {/* Resolution & Frame Rate row */}
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <span className="text-xs text-zinc-400">Resolution</span>
              <div className="grid grid-cols-2 gap-1.5">
                {(
                  [
                    { id: "1080p", label: "1080p HD" },
                    { id: "4k", label: "4K UHD" },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.id}
                    onClick={() => setResolution(opt.id)}
                    className={`py-2 rounded-md border text-xs font-semibold transition ${
                      resolution === opt.id
                        ? "bg-amber-500/20 border-amber-400 text-amber-200"
                        : "bg-zinc-900 border-zinc-800 text-zinc-400 hover:text-zinc-200"
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-1">
              <span className="text-xs text-zinc-400">Frame Rate</span>
              <div className="grid grid-cols-3 gap-1.5">
                {[24, 30, 60].map((rate) => (
                  <button
                    key={rate}
                    onClick={() => setFps(rate)}
                    className={`py-2 rounded-md border text-xs font-mono font-semibold transition ${
                      fps === rate
                        ? "bg-sky-500/20 border-sky-400 text-sky-200"
                        : "bg-zinc-900 border-zinc-800 text-zinc-400 hover:text-zinc-200"
                    }`}
                  >
                    {rate}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="grid grid-cols-3 gap-2">
            <button
              onClick={() => setQuality("preview")}
              className={`p-2 rounded-lg border text-left transition ${
                quality === "preview"
                  ? "bg-sky-500/15 border-sky-400 text-sky-200"
                  : "bg-zinc-900 border-zinc-800 text-zinc-400"
              }`}
            >
              <div className="text-xs font-semibold">Fast Preview</div>
              <div className="text-[10px] opacity-80">CRF 25 · 128k</div>
            </button>
            <button
              onClick={() => setQuality("high")}
              className={`p-2 rounded-lg border text-left transition ${
                quality === "high"
                  ? "bg-amber-500/15 border-amber-400 text-amber-200"
                  : "bg-zinc-900 border-zinc-800 text-zinc-400"
              }`}
            >
              <div className="text-xs font-semibold">High</div>
              <div className="text-[10px] opacity-80">CRF 18 · 192k</div>
            </button>
            <button
              onClick={() => setQuality("master")}
              className={`p-2 rounded-lg border text-left transition ${
                quality === "master"
                  ? "bg-emerald-500/15 border-emerald-400 text-emerald-200"
                  : "bg-zinc-900 border-zinc-800 text-zinc-400"
              }`}
            >
              <div className="text-xs font-semibold">4K Master</div>
              <div className="text-[10px] opacity-80">CRF 15 · 320k</div>
            </button>
          </div>

          {job && (
            <div className="bg-zinc-950 border border-zinc-800 rounded-lg p-3 space-y-2">
              <div className="flex items-center justify-between text-xs">
                <span className="text-zinc-300 truncate">{job.message}</span>
                <span className="font-mono text-amber-300">{job.progress}%</span>
              </div>
              <div className="h-1.5 bg-zinc-800 rounded overflow-hidden">
                <div
                  style={{ width: `${job.progress}%` }}
                  className={`h-full transition-all ${
                    job.status === "failed"
                      ? "bg-rose-500"
                      : job.status === "completed"
                        ? "bg-emerald-500"
                        : "bg-amber-500"
                  }`}
                />
              </div>
              {job.status === "completed" && job.outputPath && (
                <div className="flex items-start gap-1.5 text-[11px] text-emerald-300 pt-1">
                  <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
                  <span className="font-mono break-all">{job.outputPath}</span>
                </div>
              )}
            </div>
          )}
        </div>

        <div className="px-4 py-3 bg-[#0f131c] border-t border-zinc-800 flex justify-end gap-2">
          <button onClick={onClose} className="px-3 py-1.5 rounded-md text-xs text-zinc-300 hover:bg-zinc-800">
            Close
          </button>
          <button
            disabled={durMs <= 0 || job?.status === "running"}
            onClick={handleExport}
            className="px-4 py-1.5 rounded-md text-xs font-semibold bg-amber-500 hover:bg-amber-400 disabled:opacity-40 text-zinc-950"
          >
            {job?.status === "running" ? "Rendering..." : "Start Export"}
          </button>
        </div>
      </div>
    </div>
  );
};

export const NewSequenceModal: React.FC<{
  initialRange?: { startMs: number; endMs: number } | null;
  onClose: () => void;
}> = ({ initialRange, onClose }) => {
  const doc = useEditorStore((s) => s.doc);
  const setError = useEditorStore((s) => s.setError);
  const activeSeq = getActiveSequence(doc);

  const [name, setName] = useState(initialRange ? "Short 9:16 Clip" : "New 9:16 Short");
  const [aspectRatio, setAspectRatio] = useState<AspectRatio>("9:16");
  const [resolution, setResolution] = useState<ResolutionTier>("4k");
  const [fps, setFps] = useState<number>(60);
  const [spinOff, setSpinOff] = useState(Boolean(activeSeq && activeSeq.clips.length > 0));
  const [startSec, setStartSec] = useState(initialRange ? (initialRange.startMs / 1000).toFixed(1) : "0");
  const [endSec, setEndSec] = useState(
    initialRange
      ? (initialRange.endMs / 1000).toFixed(1)
      : activeSeq
        ? (Math.min(60000, getSequenceDurationMs(activeSeq)) / 1000).toFixed(1)
        : "30"
  );

  const handleCreate = async () => {
    try {
      await api.createSequence({
        name: name.trim() || "New Sequence",
        aspectRatio,
        resolution,
        fps,
        sourceSequenceId: spinOff && activeSeq ? activeSeq.id : undefined,
        startMs: spinOff ? Math.max(0, Math.round(Number(startSec) * 1000)) : undefined,
        endMs: spinOff ? Math.max(100, Math.round(Number(endSec) * 1000)) : undefined,
      });
      onClose();
    } catch (e) {
      setError(String(e));
    }
  };

  return (
    <div className="fixed inset-0 bg-black/70 backdrop-blur-xs z-50 flex items-center justify-center p-4">
      <div className="w-full max-w-md bg-[#131722] border border-zinc-700 rounded-xl shadow-2xl overflow-hidden">
        <div className="px-4 py-3 border-b border-zinc-800 flex items-center justify-between">
          <div className="flex items-center gap-2 text-sm font-semibold text-zinc-100">
            <Smartphone className="w-4 h-4 text-amber-400" />
            Create Sequence / Spin Off 9:16 Short
          </div>
          <button onClick={onClose} className="text-zinc-500 hover:text-zinc-200">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-4 space-y-3">
          <label className="block space-y-1">
            <span className="text-xs text-zinc-400">Sequence Name</span>
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="w-full bg-zinc-950 border border-zinc-800 rounded-md px-3 py-2 text-xs text-zinc-100 focus:outline-none focus:border-amber-500"
            />
          </label>

          <div className="space-y-1">
            <span className="text-xs text-zinc-400">Aspect Ratio</span>
            <div className="grid grid-cols-3 gap-2">
              {(["16:9", "9:16", "1:1"] as AspectRatio[]).map((ar) => (
                <button
                  key={ar}
                  onClick={() => setAspectRatio(ar)}
                  className={`py-2 rounded-md border text-xs font-mono ${
                    aspectRatio === ar
                      ? "bg-amber-500/20 border-amber-400 text-amber-200"
                      : "bg-zinc-900 border-zinc-800 text-zinc-400"
                  }`}
                >
                  {ar}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <span className="text-xs text-zinc-400">Resolution</span>
              <div className="grid grid-cols-2 gap-1.5">
                {(["1080p", "4k"] as ResolutionTier[]).map((res) => (
                  <button
                    key={res}
                    onClick={() => setResolution(res)}
                    className={`py-1.5 rounded-md border text-xs font-semibold uppercase ${
                      resolution === res
                        ? "bg-amber-500/20 border-amber-400 text-amber-200"
                        : "bg-zinc-900 border-zinc-800 text-zinc-400"
                    }`}
                  >
                    {res}
                  </button>
                ))}
              </div>
            </div>
            <div className="space-y-1">
              <span className="text-xs text-zinc-400">Frame Rate</span>
              <div className="grid grid-cols-3 gap-1">
                {[24, 30, 60].map((rate) => (
                  <button
                    key={rate}
                    onClick={() => setFps(rate)}
                    className={`py-1.5 rounded-md border text-xs font-mono ${
                      fps === rate
                        ? "bg-sky-500/20 border-sky-400 text-sky-200"
                        : "bg-zinc-900 border-zinc-800 text-zinc-400"
                    }`}
                  >
                    {rate}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {activeSeq && activeSeq.clips.length > 0 && (
            <div className="bg-zinc-900/80 border border-zinc-800 rounded-lg p-3 space-y-2.5">
              <label className="flex items-center gap-2 text-xs text-zinc-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={spinOff}
                  onChange={(e) => setSpinOff(e.target.checked)}
                  className="accent-amber-500"
                />
                <span>Spin off from "{activeSeq.name}" (preserves edits + auto-fills 9:16)</span>
              </label>
              {spinOff && (
                <div className="grid grid-cols-2 gap-2">
                  <label className="block space-y-1">
                    <span className="text-[11px] text-zinc-400">Start (sec)</span>
                    <input
                      type="number"
                      step="0.1"
                      value={startSec}
                      onChange={(e) => setStartSec(e.target.value)}
                      className="w-full bg-zinc-950 border border-zinc-800 rounded px-2 py-1.5 text-xs font-mono text-zinc-100"
                    />
                  </label>
                  <label className="block space-y-1">
                    <span className="text-[11px] text-zinc-400">End (sec)</span>
                    <input
                      type="number"
                      step="0.1"
                      value={endSec}
                      onChange={(e) => setEndSec(e.target.value)}
                      className="w-full bg-zinc-950 border border-zinc-800 rounded px-2 py-1.5 text-xs font-mono text-zinc-100"
                    />
                  </label>
                </div>
              )}
            </div>
          )}
        </div>

        <div className="px-4 py-3 bg-[#0f131c] border-t border-zinc-800 flex justify-end gap-2">
          <button onClick={onClose} className="px-3 py-1.5 rounded-md text-xs text-zinc-300 hover:bg-zinc-800">
            Cancel
          </button>
          <button
            onClick={handleCreate}
            className="px-4 py-1.5 rounded-md text-xs font-semibold bg-amber-500 hover:bg-amber-400 text-zinc-950"
          >
            Create Sequence
          </button>
        </div>
      </div>
    </div>
  );
};
