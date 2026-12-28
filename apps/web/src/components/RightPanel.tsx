import React, { useMemo, useState } from "react";
import {
  Check,
  CheckCheck,
  FolderInput,
  Mic,
  Play,
  RotateCcw,
  Scissors,
  Sliders,
  Sparkles,
  Upload,
  VolumeX,
  X,
  Film,
  Smartphone,
} from "lucide-react";
import {
  formatTimecode,
  getPrimaryVideoTrack,
  getSequenceDurationMs,
  mapSourceRangeToTimeline,
} from "@gravitycut/core";
import { useEditorStore, getActiveSequence } from "../store";
import { api } from "../api";

interface RightPanelProps {
  onOpenNewSeq: () => void;
}

export const RightPanel: React.FC<RightPanelProps> = ({ onOpenNewSeq }) => {
  const doc = useEditorStore((s) => s.doc);
  const jobs = useEditorStore((s) => s.jobs);
  const selectedClipId = useEditorStore((s) => s.selectedClipId);
  const selectedProposalId = useEditorStore((s) => s.selectedProposalId);
  const setSelectedProposalId = useEditorStore((s) => s.setSelectedProposalId);
  const setCurrentTimeMs = useEditorStore((s) => s.setCurrentTimeMs);
  const startProposalPreview = useEditorStore((s) => s.startProposalPreview);
  const resolveProposals = useEditorStore((s) => s.resolveProposals);
  const applyOps = useEditorStore((s) => s.applyOps);
  const setError = useEditorStore((s) => s.setError);

  const [tab, setTab] = useState<"proposals" | "media" | "inspector">("proposals");
  const [localPathInput, setLocalPathInput] = useState("");
  const [busyAction, setBusyAction] = useState<string | null>(null);

  const activeSeq = getActiveSequence(doc);

  const pendingProposals = useMemo(
    () => (activeSeq?.proposals ?? []).filter((p) => p.status === "pending"),
    [activeSeq]
  );
  const resolvedProposals = useMemo(
    () => (activeSeq?.proposals ?? []).filter((p) => p.status !== "pending"),
    [activeSeq]
  );

  const selectedClip = useMemo(
    () => activeSeq?.clips.find((c) => c.id === selectedClipId) ?? null,
    [activeSeq, selectedClipId]
  );

  // Switch automatically to inspector if user picks a clip and there are no pending proposals
  const handleImportPath = async () => {
    const p = localPathInput.trim().replace(/^"|"$/g, "");
    if (!p) return;
    setBusyAction("import");
    try {
      await api.importMediaPath(p, true);
      setLocalPathInput("");
    } catch (e) {
      setError(String(e));
    } finally {
      setBusyAction(null);
    }
  };

  const handleUploadFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setBusyAction("upload");
    try {
      await api.uploadMediaFile(file);
    } catch (err) {
      setError(String(err));
    } finally {
      setBusyAction(null);
      e.target.value = "";
    }
  };

  const handleTightenSilences = async (mediaId: string) => {
    if (!activeSeq) return;
    setBusyAction(`sil_${mediaId}`);
    try {
      await api.detectSilences(mediaId, {
        noiseDb: -35,
        minDurationSec: 0.4,
        maxPauseMs: 350,
        padMs: 70,
        applyToSequenceId: activeSeq.id,
      });
    } catch (e) {
      setError(String(e));
    } finally {
      setBusyAction(null);
    }
  };

  const handleAddMediaToTrack = async (mediaId: string, trackKind: "video" | "broll" | "audio") => {
    if (!doc || !activeSeq) return;
    const media = doc.media.find((m) => m.id === mediaId);
    if (!media) return;
    const track =
      trackKind === "video"
        ? getPrimaryVideoTrack(activeSeq)
        : trackKind === "broll"
          ? activeSeq.tracks.find((t) => t.kind === "broll")
          : activeSeq.tracks.find((t) => t.id === "trk_a2") ?? activeSeq.tracks.find((t) => t.kind === "audio");
    if (!track) return;

    const startMs = trackKind === "video" ? getSequenceDurationMs(activeSeq) : useEditorStore.getState().currentTimeMs;
    await applyOps(
      [
        {
          type: "add_clip",
          trackId: track.id,
          mediaId: media.id,
          timelineStartMs: startMs,
          sourceInMs: 0,
          sourceOutMs: media.durationMs,
          label: media.name,
        },
      ],
      `Added ${media.name} to ${track.name}`
    );
  };

  const recentJobs = [...jobs].reverse().slice(0, 6);

  return (
    <aside className="w-[330px] xl:w-[370px] bg-[#0e1118] border-l border-zinc-800/90 flex flex-col min-h-0 shrink-0">
      {/* Tab Header */}
      <div className="grid grid-cols-3 border-b border-zinc-800/90 bg-[#10131b] text-xs font-medium shrink-0">
        <button
          onClick={() => setTab("proposals")}
          className={`py-2.5 flex items-center justify-center gap-1.5 border-b-2 transition ${
            tab === "proposals"
              ? "border-amber-400 text-amber-300 bg-amber-500/5"
              : "border-transparent text-zinc-400 hover:text-zinc-200"
          }`}
        >
          <Sparkles className="w-3.5 h-3.5" />
          <span>Proposals</span>
          {pendingProposals.length > 0 && (
            <span className="px-1.5 py-0.2 rounded-full text-[10px] font-mono bg-amber-500 text-zinc-950 font-bold">
              {pendingProposals.length}
            </span>
          )}
        </button>
        <button
          onClick={() => setTab("media")}
          className={`py-2.5 flex items-center justify-center gap-1.5 border-b-2 transition ${
            tab === "media"
              ? "border-sky-400 text-sky-300 bg-sky-500/5"
              : "border-transparent text-zinc-400 hover:text-zinc-200"
          }`}
        >
          <Film className="w-3.5 h-3.5" />
          <span>Media</span>
          <span className="text-[10px] font-mono text-zinc-500">({doc?.media.length ?? 0})</span>
        </button>
        <button
          onClick={() => setTab("inspector")}
          className={`py-2.5 flex items-center justify-center gap-1.5 border-b-2 transition ${
            tab === "inspector"
              ? "border-violet-400 text-violet-300 bg-violet-500/5"
              : "border-transparent text-zinc-400 hover:text-zinc-200"
          }`}
        >
          <Sliders className="w-3.5 h-3.5" />
          <span>Inspector</span>
        </button>
      </div>

      {/* TAB 1: AI PROPOSALS */}
      {tab === "proposals" && (
        <div className="flex-1 flex flex-col min-h-0">
          {pendingProposals.length > 0 && (
            <div className="p-2.5 border-b border-zinc-800/80 flex items-center justify-between gap-2 bg-[#121622]">
              <span className="text-[11px] text-zinc-400">
                {pendingProposals.length} pending AI cut(s)
              </span>
              <div className="flex items-center gap-1.5">
                <button
                  onClick={() => resolveProposals(pendingProposals.map((p) => p.id), "accepted")}
                  className="flex items-center gap-1 text-[11px] font-medium px-2 py-1 rounded bg-emerald-600 hover:bg-emerald-500 text-white"
                >
                  <CheckCheck className="w-3.5 h-3.5" />
                  Accept All
                </button>
                <button
                  onClick={() => resolveProposals(pendingProposals.map((p) => p.id), "rejected")}
                  className="text-[11px] px-2 py-1 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-300"
                >
                  Reject All
                </button>
              </div>
            </div>
          )}

          <div className="flex-1 overflow-y-auto p-3 space-y-2.5">
            {pendingProposals.length === 0 ? (
              <div className="text-center py-10 px-4 space-y-2">
                <Sparkles className="w-7 h-7 text-zinc-600 mx-auto" />
                <div className="text-xs text-zinc-400 font-medium">No pending AI proposals</div>
                <div className="text-[11px] text-zinc-500 leading-relaxed">
                  Ask Antigravity to run a creator playbook (e.g., review retakes, mistakes, or tighten pacing) and staged cuts will appear here live for A/B review.
                </div>
              </div>
            ) : (
              pendingProposals.map((p) => {
                const spans = activeSeq
                  ? mapSourceRangeToTimeline(activeSeq, p.mediaId, p.sourceStartMs, p.sourceEndMs)
                  : [];
                const firstSpan = spans[0];
                const durSec = ((p.sourceEndMs - p.sourceStartMs) / 1000).toFixed(2);
                const isSel = p.id === selectedProposalId;

                return (
                  <div
                    key={p.id}
                    onClick={() => {
                      setSelectedProposalId(p.id);
                      if (firstSpan) setCurrentTimeMs(firstSpan.timelineStartMs);
                    }}
                    className={`rounded-lg border p-2.5 space-y-2 cursor-pointer transition ${
                      isSel
                        ? "bg-amber-950/25 border-amber-400/80"
                        : "bg-[#141824] border-zinc-800 hover:border-zinc-700"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[10px] font-semibold uppercase tracking-wider px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 border border-amber-500/30">
                        {p.kind.replace("_", " ")} · -{durSec}s
                      </span>
                      <span className="text-[10px] font-mono text-zinc-400">
                        {firstSpan
                          ? `${formatTimecode(firstSpan.timelineStartMs)}–${formatTimecode(firstSpan.timelineEndMs)}`
                          : "Already cut"}
                      </span>
                    </div>

                    {p.transcriptExcerpt && (
                      <div className="text-xs italic text-zinc-300 bg-zinc-950/70 border border-zinc-800/80 rounded px-2 py-1.5 line-through decoration-amber-500/70">
                        “{p.transcriptExcerpt}”
                      </div>
                    )}

                    <div className="text-[11px] text-zinc-400 leading-snug">{p.reason}</div>

                    <div className="flex items-center justify-between gap-1.5 pt-1">
                      <div className="flex items-center gap-1">
                        {firstSpan && (
                          <>
                            <button
                              onClick={(e) => {
                                e.stopPropagation();
                                startProposalPreview(firstSpan.timelineStartMs, firstSpan.timelineEndMs, "cut");
                              }}
                              title="Play across this cut (skipping proposed segment)"
                              className="flex items-center gap-1 text-[11px] px-2 py-1 rounded bg-sky-600/25 hover:bg-sky-600/40 text-sky-200 border border-sky-500/40"
                            >
                              <Scissors className="w-3 h-3" />
                              Preview Cut
                            </button>
                            <button
                              onClick={(e) => {
                                e.stopPropagation();
                                startProposalPreview(firstSpan.timelineStartMs, firstSpan.timelineEndMs, "original");
                              }}
                              title="Play original uncut audio"
                              className="flex items-center gap-1 text-[11px] px-2 py-1 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-300"
                            >
                              <Play className="w-3 h-3" />
                              Orig
                            </button>
                          </>
                        )}
                      </div>
                      <div className="flex items-center gap-1">
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            resolveProposals([p.id], "accepted");
                          }}
                          title="Accept and apply cut"
                          className="p-1.5 rounded bg-emerald-600 hover:bg-emerald-500 text-white"
                        >
                          <Check className="w-3.5 h-3.5" />
                        </button>
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            resolveProposals([p.id], "rejected");
                          }}
                          title="Reject proposal"
                          className="p-1.5 rounded bg-zinc-800 hover:bg-rose-600 text-zinc-300 hover:text-white"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })
            )}

            {resolvedProposals.length > 0 && (
              <div className="pt-3 border-t border-zinc-800/80 space-y-1.5">
                <div className="text-[10px] uppercase tracking-wider text-zinc-500 font-semibold">
                  Resolved ({resolvedProposals.length})
                </div>
                {resolvedProposals.slice(-10).reverse().map((p) => (
                  <div
                    key={p.id}
                    className="flex items-center justify-between text-[11px] px-2 py-1.5 rounded bg-zinc-900/60 border border-zinc-800/70"
                  >
                    <span className="truncate text-zinc-400">{p.transcriptExcerpt || p.reason}</span>
                    <span
                      className={`ml-2 shrink-0 text-[10px] font-semibold uppercase ${
                        p.status === "accepted" ? "text-emerald-400" : "text-zinc-500"
                      }`}
                    >
                      {p.status}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 2: MEDIA & JOBS */}
      {tab === "media" && (
        <div className="flex-1 overflow-y-auto p-3 space-y-3">
          {/* Import by local path */}
          <div className="bg-[#141824] border border-zinc-800 rounded-lg p-2.5 space-y-2">
            <div className="text-[11px] font-semibold text-zinc-300 flex items-center gap-1.5">
              <FolderInput className="w-3.5 h-3.5 text-sky-400" />
              Import Local Media (Zero-Copy)
            </div>
            <div className="flex gap-1.5">
              <input
                value={localPathInput}
                onChange={(e) => setLocalPathInput(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && handleImportPath()}
                placeholder="C:\Videos\talking_head.mp4"
                className="flex-1 bg-zinc-950 border border-zinc-800 rounded px-2 py-1.5 text-xs text-zinc-200 placeholder:text-zinc-600 focus:outline-none focus:border-sky-500"
              />
              <button
                onClick={handleImportPath}
                disabled={busyAction === "import" || !localPathInput.trim()}
                className="px-2.5 py-1.5 rounded bg-sky-600 hover:bg-sky-500 disabled:opacity-40 text-xs font-medium text-white"
              >
                Import
              </button>
            </div>
            <label className="flex items-center justify-center gap-1.5 text-[11px] py-1.5 rounded border border-dashed border-zinc-700 hover:border-zinc-500 text-zinc-400 hover:text-zinc-200 cursor-pointer">
              <Upload className="w-3.5 h-3.5" />
              <span>{busyAction === "upload" ? "Uploading..." : "Or pick a file to upload"}</span>
              <input type="file" accept="video/*,audio/*,image/*" onChange={handleUploadFile} className="hidden" />
            </label>
          </div>

          {/* Media List */}
          <div className="space-y-2">
            {(doc?.media ?? []).map((m) => (
              <div key={m.id} className="bg-[#141824] border border-zinc-800 rounded-lg p-2.5 space-y-2">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-xs font-medium text-zinc-200 truncate">{m.name}</div>
                    <div className="text-[10px] font-mono text-zinc-500">
                      {formatTimecode(m.durationMs)}
                      {m.width && m.height ? ` · ${m.width}×${m.height}` : ""}
                      {m.proxyPath ? " · Proxy Ready" : m.status === "processing" ? " · Building Proxy..." : ""}
                    </div>
                  </div>
                  <span className="text-[10px] font-mono text-zinc-500 shrink-0">{m.id}</span>
                </div>

                <div className="flex flex-wrap gap-1.5">
                  <button
                    onClick={() =>
                      api
                        .transcribeMedia(m.id, { provider: "faster-whisper", model: "small" })
                        .catch((e) => setError(String(e)))
                    }
                    className="flex items-center gap-1 text-[11px] px-2 py-1 rounded bg-sky-600/20 hover:bg-sky-600/35 text-sky-200 border border-sky-500/40"
                  >
                    <Mic className="w-3 h-3" />
                    {m.transcriptId ? "Re-Transcribe" : "Transcribe"}
                  </button>
                  <button
                    disabled={busyAction === `sil_${m.id}`}
                    onClick={() => handleTightenSilences(m.id)}
                    className="flex items-center gap-1 text-[11px] px-2 py-1 rounded bg-amber-500/15 hover:bg-amber-500/30 text-amber-200 border border-amber-500/40 disabled:opacity-40"
                  >
                    <VolumeX className="w-3 h-3" />
                    Tighten Silences
                  </button>
                  <button
                    onClick={() => handleAddMediaToTrack(m.id, "video")}
                    className="text-[11px] px-2 py-1 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-200"
                  >
                    + V1
                  </button>
                  <button
                    onClick={() => handleAddMediaToTrack(m.id, "broll")}
                    className="text-[11px] px-2 py-1 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-200"
                  >
                    + V2 B-Roll
                  </button>
                  <button
                    onClick={() => handleAddMediaToTrack(m.id, "audio")}
                    className="text-[11px] px-2 py-1 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-200"
                  >
                    + A2 Audio
                  </button>
                </div>
              </div>
            ))}
          </div>

          {/* Background Jobs */}
          {recentJobs.length > 0 && (
            <div className="pt-2 border-t border-zinc-800/80 space-y-1.5">
              <div className="text-[10px] uppercase tracking-wider text-zinc-500 font-semibold">
                Background Jobs
              </div>
              {recentJobs.map((j) => (
                <div key={j.id} className="bg-zinc-900/80 border border-zinc-800 rounded p-2 text-[11px] space-y-1">
                  <div className="flex justify-between gap-2">
                    <span className="text-zinc-300 truncate">{j.message}</span>
                    <span
                      className={`font-mono text-[10px] shrink-0 ${
                        j.status === "completed"
                          ? "text-emerald-400"
                          : j.status === "failed"
                            ? "text-rose-400"
                            : "text-amber-300"
                      }`}
                    >
                      {j.progress}%
                    </span>
                  </div>
                  <div className="h-1 bg-zinc-800 rounded overflow-hidden">
                    <div
                      style={{ width: `${j.progress}%` }}
                      className={`h-full transition-all ${
                        j.status === "failed"
                          ? "bg-rose-500"
                          : j.status === "completed"
                            ? "bg-emerald-500"
                            : "bg-sky-500"
                      }`}
                    />
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* TAB 3: INSPECTOR (TRANSFORM / REFRAME / AUDIO) */}
      {tab === "inspector" && (
        <div className="flex-1 overflow-y-auto p-3 space-y-4">
          {!selectedClip ? (
            <div className="text-center py-10 px-4 space-y-3">
              <Sliders className="w-7 h-7 text-zinc-600 mx-auto" />
              <div className="text-xs text-zinc-400">Select a clip on the timeline to inspect trim, audio, and 16:9 / 9:16 reframing.</div>
              <button
                onClick={onOpenNewSeq}
                className="inline-flex items-center gap-1.5 text-xs px-3 py-1.5 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-200 border border-zinc-700"
              >
                <Smartphone className="w-3.5 h-3.5 text-amber-400" />
                Spin off 9:16 Vertical Short
              </button>
            </div>
          ) : (
            <>
              <div className="bg-[#141824] border border-zinc-800 rounded-lg p-3 space-y-2">
                <div className="flex items-center justify-between">
                  <div className="text-xs font-semibold text-zinc-200 truncate">
                    {selectedClip.label ?? selectedClip.id}
                  </div>
                  <span className="text-[10px] font-mono text-zinc-500">{selectedClip.id}</span>
                </div>
                <div className="grid grid-cols-2 gap-2 text-[11px] font-mono text-zinc-400">
                  <div>In: {formatTimecode(selectedClip.sourceInMs)}</div>
                  <div>Out: {formatTimecode(selectedClip.sourceOutMs)}</div>
                </div>
              </div>

              {/* Transform / Reframe */}
              <div className="bg-[#141824] border border-zinc-800 rounded-lg p-3 space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-zinc-200">Framing & Zoom</span>
                  <button
                    onClick={() =>
                      applyOps(
                        [
                          {
                            type: "set_clip_transform",
                            clipId: selectedClip.id,
                            transform: {
                              scale: 1,
                              x: 0,
                              y: 0,
                              cropMode: activeSeq?.aspectRatio === "9:16" ? "fill" : "fit",
                            },
                          },
                        ],
                        "Reset clip transform"
                      )
                    }
                    className="flex items-center gap-1 text-[11px] text-zinc-400 hover:text-zinc-200"
                  >
                    <RotateCcw className="w-3 h-3" /> Reset
                  </button>
                </div>

                <div className="flex gap-1.5">
                  {(["fit", "fill"] as const).map((mode) => (
                    <button
                      key={mode}
                      onClick={() =>
                        applyOps(
                          [{ type: "set_clip_transform", clipId: selectedClip.id, transform: { cropMode: mode } }],
                          `Set crop mode ${mode}`
                        )
                      }
                      className={`flex-1 py-1.5 text-xs rounded border capitalize ${
                        selectedClip.transform.cropMode === mode
                          ? "bg-amber-500/20 border-amber-400 text-amber-200"
                          : "bg-zinc-900 border-zinc-800 text-zinc-400"
                      }`}
                    >
                      {mode === "fill" ? "Fill (Crop 9:16)" : "Fit (Letterbox)"}
                    </button>
                  ))}
                </div>

                <label className="block space-y-1">
                  <div className="flex justify-between text-[11px] text-zinc-400">
                    <span>Scale (Punch-in Zoom)</span>
                    <span className="font-mono text-zinc-200">{selectedClip.transform.scale.toFixed(2)}x</span>
                  </div>
                  <input
                    type="range"
                    min={0.5}
                    max={2.5}
                    step={0.02}
                    value={selectedClip.transform.scale}
                    onChange={(e) =>
                      applyOps(
                        [{ type: "set_clip_transform", clipId: selectedClip.id, transform: { scale: Number(e.target.value) } }],
                        "Adjusted clip zoom"
                      )
                    }
                    className="w-full accent-amber-500"
                  />
                </label>

                <label className="block space-y-1">
                  <div className="flex justify-between text-[11px] text-zinc-400">
                    <span>Pan X (Horizontal Reframe)</span>
                    <span className="font-mono text-zinc-200">{(selectedClip.transform.x * 100).toFixed(0)}%</span>
                  </div>
                  <input
                    type="range"
                    min={-0.6}
                    max={0.6}
                    step={0.01}
                    value={selectedClip.transform.x}
                    onChange={(e) =>
                      applyOps(
                        [{ type: "set_clip_transform", clipId: selectedClip.id, transform: { x: Number(e.target.value) } }],
                        "Adjusted pan X"
                      )
                    }
                    className="w-full accent-amber-500"
                  />
                </label>

                <label className="block space-y-1">
                  <div className="flex justify-between text-[11px] text-zinc-400">
                    <span>Pan Y (Vertical Reframe)</span>
                    <span className="font-mono text-zinc-200">{(selectedClip.transform.y * 100).toFixed(0)}%</span>
                  </div>
                  <input
                    type="range"
                    min={-0.6}
                    max={0.6}
                    step={0.01}
                    value={selectedClip.transform.y}
                    onChange={(e) =>
                      applyOps(
                        [{ type: "set_clip_transform", clipId: selectedClip.id, transform: { y: Number(e.target.value) } }],
                        "Adjusted pan Y"
                      )
                    }
                    className="w-full accent-amber-500"
                  />
                </label>
              </div>

              {/* Audio & Speed */}
              <div className="bg-[#141824] border border-zinc-800 rounded-lg p-3 space-y-3">
                <div className="text-xs font-semibold text-zinc-200">Audio & Speed</div>
                <label className="block space-y-1">
                  <div className="flex justify-between text-[11px] text-zinc-400">
                    <span>Clip Gain</span>
                    <span className="font-mono text-zinc-200">{selectedClip.volumeDb} dB</span>
                  </div>
                  <input
                    type="range"
                    min={-30}
                    max={12}
                    step={1}
                    value={selectedClip.volumeDb}
                    onChange={(e) =>
                      applyOps(
                        [{ type: "set_clip_audio", clipId: selectedClip.id, volumeDb: Number(e.target.value) }],
                        "Adjusted clip volume"
                      )
                    }
                    className="w-full accent-emerald-500"
                  />
                </label>
                <div className="flex items-center justify-between text-[11px] text-zinc-400">
                  <span>Speed</span>
                  <div className="flex gap-1">
                    {[0.75, 1, 1.15, 1.25, 1.5].map((sp) => (
                      <button
                        key={sp}
                        onClick={() =>
                          applyOps([{ type: "set_clip_audio", clipId: selectedClip.id, speed: sp }], `Set clip speed ${sp}x`)
                        }
                        className={`px-2 py-1 rounded font-mono text-[10px] border ${
                          Math.abs(selectedClip.speed - sp) < 0.01
                            ? "bg-sky-500/20 border-sky-400 text-sky-200"
                            : "bg-zinc-900 border-zinc-800 text-zinc-400"
                        }`}
                      >
                        {sp}x
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            </>
          )}
        </div>
      )}
    </aside>
  );
};
