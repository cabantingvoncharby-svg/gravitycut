import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import {
  AspectRatioSchema,
  ExportQualitySchema,
  ExportResolutionSchema,
  ProposalActionSchema,
  ProposalKindSchema,
  ResolutionTierSchema,
  TimelineOperationSchema,
  getSequenceDurationMs,
} from "@gravitycut/core";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.GRAVITYCUT_PORT || 43110);
const BASE_URL = process.env.GRAVITYCUT_URL || `http://127.0.0.1:${PORT}`;
const SERVER_ENTRY = path.resolve(__dirname, "../../server/dist/index.js");

async function isServerAlive(): Promise<boolean> {
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 900);
    const res = await fetch(`${BASE_URL}/api/health`, { signal: ctrl.signal });
    clearTimeout(timer);
    return res.ok;
  } catch {
    return false;
  }
}

async function ensureServerRunning(): Promise<void> {
  if (await isServerAlive()) return;

  const child = spawn(process.execPath, [SERVER_ENTRY], {
    detached: true,
    stdio: "ignore",
    windowsHide: true,
    env: { ...process.env, GRAVITYCUT_PORT: String(PORT) },
  });
  child.unref();

  const deadline = Date.now() + 9000;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 300));
    if (await isServerAlive()) return;
  }
  throw new Error(
    `GravityCut local server at ${BASE_URL} could not be started automatically. Start it with "npm start" inside gravitycut.`
  );
}

async function apiCall<T>(endpoint: string, init?: RequestInit): Promise<T> {
  await ensureServerRunning();
  const res = await fetch(`${BASE_URL}${endpoint}`, {
    headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) },
    ...init,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error((data as { error?: string }).error || `HTTP ${res.status} on ${endpoint}`);
  }
  return data as T;
}

function textResult(obj: unknown) {
  return {
    content: [
      {
        type: "text" as const,
        text: typeof obj === "string" ? obj : JSON.stringify(obj, null, 2),
      },
    ],
  };
}

const server = new McpServer({
  name: "gravitycut",
  version: "0.1.0",
});

// 1. project_get_state
server.tool(
  "project_get_state",
  "Get the current GravityCut project state, sequences, media assets, pending proposal counts, active jobs, revision token, and local browser editor URL.",
  {},
  async () => {
    const st = await apiCall<any>("/api/state");
    const doc = st.doc;
    const summary = {
      editorUrl: BASE_URL,
      projectDir: st.projectDir,
      projectName: doc.project.name,
      revision: doc.revision,
      activeSequenceId: doc.project.activeSequenceId,
      undo: st.undo,
      media: doc.media.map((m: any) => ({
        id: m.id,
        name: m.name,
        kind: m.kind,
        sourcePath: m.sourcePath,
        durationMs: m.durationMs,
        width: m.width,
        height: m.height,
        fps: m.fps,
        status: m.status,
        hasProxy: Boolean(m.proxyPath),
        hasTranscript: Boolean(m.transcriptId && doc.transcripts[m.transcriptId]?.words?.length > 0),
        silenceCount: m.transcriptId ? doc.transcripts[m.transcriptId]?.silences?.length ?? 0 : 0,
      })),
      sequences: doc.sequences.map((s: any) => ({
        id: s.id,
        name: s.name,
        aspectRatio: s.aspectRatio,
        width: s.width,
        height: s.height,
        fps: s.fps,
        durationMs: getSequenceDurationMs(s),
        clipCount: s.clips.length,
        markerCount: s.markers.length,
        pendingProposals: s.proposals.filter((p: any) => p.status === "pending").length,
        tracks: s.tracks.map((t: any) => ({ id: t.id, kind: t.kind, name: t.name, muted: t.muted })),
        clips: s.clips.map((c: any) => ({
          id: c.id,
          trackId: c.trackId,
          mediaId: c.mediaId,
          timelineStartMs: c.timelineStartMs,
          sourceInMs: c.sourceInMs,
          sourceOutMs: c.sourceOutMs,
          transform: c.transform,
        })),
      })),
      recentJobs: (st.jobs ?? []).slice(-6),
    };
    return textResult(summary);
  }
);

// 2. project_open_or_create
server.tool(
  "project_open_or_create",
  "Open an existing GravityCut project directory or initialize a new project folder on disk.",
  {
    dirPath: z.string().min(1).describe("Absolute path to the project folder"),
    name: z.string().optional().describe("Display name if creating a new project"),
    aspectRatio: AspectRatioSchema.optional().describe("Initial sequence aspect ratio (16:9, 9:16, or 1:1)"),
  },
  async (args) => {
    const res = await apiCall<any>("/api/project/open", {
      method: "POST",
      body: JSON.stringify(args),
    });
    return textResult({
      editorUrl: BASE_URL,
      projectDir: res.projectDir,
      projectName: res.doc.project.name,
      revision: res.doc.revision,
      activeSequenceId: res.doc.project.activeSequenceId,
    });
  }
);

// 3. project_import_media
server.tool(
  "project_import_media",
  "Import a local video, audio, or image file by path into the GravityCut project (zero-copy) and start proxy/waveform generation.",
  {
    filePath: z.string().min(1).describe("Absolute path to the local media file"),
    addToTimeline: z.boolean().optional().describe("Whether to add the imported asset to the active sequence (defaults true if timeline is empty)"),
    trackId: z.string().optional().describe("Optional specific track ID (e.g. trk_v1, trk_v2, trk_a2)"),
  },
  async (args) => {
    const res = await apiCall<any>("/api/media/import", {
      method: "POST",
      body: JSON.stringify({ ...args, actor: "antigravity" }),
    });
    return textResult({
      editorUrl: BASE_URL,
      asset: res.asset,
      proxyJobId: res.jobId,
      revision: res.doc.revision,
    });
  }
);

// 4. sequence_create
server.tool(
  "sequence_create",
  "Create a new 16:9, 9:16, or 1:1 sequence at 1080p or 4K UHD and 24/30/60 fps—optionally spinning off a time range from an existing sequence (preserving cuts and auto-filling 9:16).",
  {
    name: z.string().min(1),
    aspectRatio: AspectRatioSchema,
    resolution: ResolutionTierSchema.default("1080p").describe("1080p or 4k (3840x2160 for 16:9, 2160x3840 for 9:16)"),
    fps: z.number().positive().default(30).describe("Frame rate, e.g. 24, 30, or 60"),
    sourceSequenceId: z.string().optional().describe("Optional source sequence ID to slice from"),
    startMs: z.number().int().nonnegative().optional().describe("Start time in ms when slicing"),
    endMs: z.number().int().positive().optional().describe("End time in ms when slicing"),
    mediaId: z.string().optional().describe("Optional media ID to populate a fresh sequence"),
    switchActive: z.boolean().default(true),
  },
  async (args) => {
    const res = await apiCall<any>("/api/sequences", {
      method: "POST",
      body: JSON.stringify({ ...args, actor: "antigravity" }),
    });
    return textResult({
      sequenceId: res.sequence.id,
      name: res.sequence.name,
      aspectRatio: res.sequence.aspectRatio,
      width: res.sequence.width,
      height: res.sequence.height,
      fps: res.sequence.fps,
      clipCount: res.sequence.clips.length,
      revision: res.doc.revision,
    });
  }
);

// 5. sequence_switch
server.tool(
  "sequence_switch",
  "Switch the active sequence shown in the live GravityCut browser NLE.",
  {
    sequenceId: z.string().min(1),
  },
  async ({ sequenceId }) => {
    const res = await apiCall<any>(`/api/sequences/${sequenceId}/activate`, { method: "POST" });
    return textResult({ activeSequenceId: res.activeSequenceId, revision: res.doc.revision });
  }
);

// 6. media_transcribe
server.tool(
  "media_transcribe",
  "Transcribe a media asset into word-level timestamps using OpenAI Whisper models via faster-whisper (default CPU int8), openai-whisper, SRT/JSON import, or Gemini API.",
  {
    mediaId: z.string().min(1),
    provider: z.enum(["faster-whisper", "openai-whisper", "srt", "json", "gemini"]).default("faster-whisper"),
    model: z.string().default("small").describe("Whisper model: tiny, base, small (recommended CPU), medium, large-v3-turbo"),
    language: z.string().default("auto"),
    inputPath: z.string().optional().describe("Path to .srt or .json file when provider is srt or json"),
    wait: z.boolean().default(true).describe("Wait for transcription to finish before returning"),
  },
  async ({ mediaId, ...rest }) => {
    const res = await apiCall<any>(`/api/media/${mediaId}/transcribe`, {
      method: "POST",
      body: JSON.stringify({ ...rest, actor: "antigravity" }),
    });
    return textResult({
      jobId: res.jobId,
      status: res.status ?? "completed",
      wordCount: res.wordCount,
      language: res.transcript?.language,
      provider: res.transcript?.provider,
    });
  }
);

// 7. media_detect_silences
server.tool(
  "media_detect_silences",
  "Detect silence intervals via FFmpeg silencedetect, compute padded keep ranges, and optionally apply silence tightening live to a sequence.",
  {
    mediaId: z.string().min(1),
    noiseDb: z.number().min(-70).max(-5).default(-35),
    minDurationSec: z.number().min(0.1).max(10).default(0.4),
    maxPauseMs: z.number().int().min(80).max(5000).default(350),
    padMs: z.number().int().min(0).max(500).default(70),
    applyToSequenceId: z.string().optional().describe("If provided, immediately applies the keep ranges to this sequence as one undoable transaction"),
  },
  async ({ mediaId, ...rest }) => {
    const res = await apiCall<any>(`/api/media/${mediaId}/silences`, {
      method: "POST",
      body: JSON.stringify({ ...rest, actor: "antigravity" }),
    });
    return textResult(res);
  }
);

// 8. transcript_get
server.tool(
  "transcript_get",
  "Read the live re-timed transcript of a sequence, mapping every spoken word and silence gap to both timeline timecodes and immutable source media milliseconds.",
  {
    sequenceId: z.string().min(1),
    minSilenceGapMs: z.number().int().min(100).max(5000).default(350),
    includeWords: z.boolean().default(false).describe("Include full per-word JSON array in addition to compact formattedText"),
  },
  async ({ sequenceId, minSilenceGapMs, includeWords }) => {
    const res = await apiCall<any>(`/api/sequences/${sequenceId}/transcript?minSilenceGapMs=${minSilenceGapMs}`);
    if (includeWords) return textResult(res);
    return textResult({
      sequenceId: res.sequenceId,
      wordCount: res.wordCount,
      totalDurationMs: res.totalDurationMs,
      formattedText: res.formattedText,
    });
  }
);

// 9. inspect_frame
server.tool(
  "inspect_frame",
  "Capture a framed PNG snapshot at a specific timeline timestamp (applying exact 16:9/9:16 crop & transform) so you can visually verify framing, cuts, or reframes.",
  {
    sequenceId: z.string().min(1),
    timelineMs: z.number().int().nonnegative(),
  },
  async ({ sequenceId, timelineMs }) => {
    const res = await apiCall<any>(`/api/sequences/${sequenceId}/inspect-frame`, {
      method: "POST",
      body: JSON.stringify({ timelineMs, includeBase64: true }),
    });
    const content: Array<any> = [
      {
        type: "text",
        text: JSON.stringify(
          {
            outputPath: res.outputPath,
            clipId: res.clipId,
            sourceMs: res.sourceMs,
            width: res.width,
            height: res.height,
          },
          null,
          2
        ),
      },
    ];
    if (res.base64) {
      content.push({
        type: "image",
        data: res.base64,
        mimeType: "image/png",
      });
    }
    return { content };
  }
);

// 10. timeline_apply_ops
server.tool(
  "timeline_apply_ops",
  "Apply an atomic batch of timeline operations live (broadcasts immediately to the browser UI as one undoable transaction).",
  {
    sequenceId: z.string().min(1),
    baseRevision: z.number().int().optional().describe("Current project revision from project_get_state for optimistic concurrency safety"),
    label: z.string().min(1).describe("Human-readable label shown in Undo history and live activity banner"),
    actor: z.string().default("antigravity").describe("Skill or agent identifier, e.g. skill:my-youtube-playbook"),
    operations: z.array(TimelineOperationSchema).min(1),
  },
  async ({ sequenceId, ...body }) => {
    const res = await apiCall<any>(`/api/sequences/${sequenceId}/ops`, {
      method: "POST",
      body: JSON.stringify(body),
    });
    return textResult({
      changed: res.changed,
      appliedCount: res.appliedCount,
      durationBeforeMs: res.durationBeforeMs,
      durationAfterMs: res.durationAfterMs,
      revision: res.revision,
    });
  }
);

// 11. timeline_undo
server.tool(
  "timeline_undo",
  "Undo the last atomic timeline transaction.",
  {},
  async () => {
    const res = await apiCall<any>("/api/undo", {
      method: "POST",
      body: JSON.stringify({ actor: "antigravity" }),
    });
    return textResult({ undone: res.undone, label: res.label, revision: res.doc.revision });
  }
);

// 12. timeline_redo
server.tool(
  "timeline_redo",
  "Redo the last undone timeline transaction.",
  {},
  async () => {
    const res = await apiCall<any>("/api/redo", {
      method: "POST",
      body: JSON.stringify({ actor: "antigravity" }),
    });
    return textResult({ redone: res.redone, label: res.label, revision: res.doc.revision });
  }
);

// 13. snapshot_create
server.tool(
  "snapshot_create",
  "Save a named project checkpoint on disk before running a major editorial pass.",
  {
    label: z.string().min(1),
  },
  async ({ label }) => {
    const res = await apiCall<any>("/api/snapshots", {
      method: "POST",
      body: JSON.stringify({ label, actor: "antigravity" }),
    });
    return textResult(res.snapshot);
  }
);

// 14. snapshot_restore
server.tool(
  "snapshot_restore",
  "Restore a previously saved project checkpoint by snapshot ID.",
  {
    snapshotId: z.string().min(1),
  },
  async ({ snapshotId }) => {
    const res = await apiCall<any>(`/api/snapshots/${snapshotId}/restore`, {
      method: "POST",
      body: JSON.stringify({ actor: "antigravity" }),
    });
    return textResult({ restored: true, revision: res.doc.revision });
  }
);

// 15. proposals_create
server.tool(
  "proposals_create",
  "Stage a batch of source-anchored cut/edit proposals (mistakes, retakes, tangents) into the GravityCut Review Queue for the user to A/B preview and Accept/Reject.",
  {
    sequenceId: z.string().min(1),
    createdBy: z.string().default("skill:playbook"),
    batchId: z.string().optional(),
    proposals: z
      .array(
        z.object({
          kind: ProposalKindSchema,
          mediaId: z.string(),
          sourceStartMs: z.number().int().nonnegative(),
          sourceEndMs: z.number().int().positive(),
          reason: z.string(),
          transcriptExcerpt: z.string().optional(),
          action: ProposalActionSchema.optional(),
        })
      )
      .min(1),
  },
  async ({ sequenceId, ...body }) => {
    const res = await apiCall<any>(`/api/sequences/${sequenceId}/proposals`, {
      method: "POST",
      body: JSON.stringify(body),
    });
    return textResult({
      batchId: res.batchId,
      createdCount: res.created.length,
      proposalIds: res.created.map((p: any) => p.id),
      revision: res.revision,
    });
  }
);

// 16. proposals_list
server.tool(
  "proposals_list",
  "List proposals on a sequence (optionally filtered by status) with their live mapped timeline spans.",
  {
    sequenceId: z.string().min(1),
    status: z.enum(["pending", "accepted", "rejected"]).optional(),
  },
  async ({ sequenceId, status }) => {
    const q = status ? `?status=${status}` : "";
    const res = await apiCall<any>(`/api/sequences/${sequenceId}/proposals${q}`);
    return textResult(res);
  }
);

// 17. proposals_resolve
server.tool(
  "proposals_resolve",
  "Accept or reject specific proposal IDs (only call when the user explicitly approves or rejects them in chat).",
  {
    sequenceId: z.string().min(1),
    proposalIds: z.array(z.string()).min(1),
    decision: z.enum(["accepted", "rejected"]),
  },
  async ({ sequenceId, proposalIds, decision }) => {
    const res = await apiCall<any>(`/api/sequences/${sequenceId}/proposals/resolve`, {
      method: "POST",
      body: JSON.stringify({ proposalIds, decision, actor: "antigravity" }),
    });
    return textResult({
      resolvedCount: res.resolvedCount,
      skippedIds: res.skippedIds,
      revision: res.revision,
    });
  }
);

// 18. player_seek
server.tool(
  "player_seek",
  "Jump the playhead in the user's open GravityCut browser editor to a specific timestamp (and optionally start playback).",
  {
    timeMs: z.number().int().nonnegative(),
    sequenceId: z.string().optional(),
    play: z.boolean().default(false),
  },
  async (args) => {
    const res = await apiCall<any>("/api/player/seek", {
      method: "POST",
      body: JSON.stringify(args),
    });
    return textResult(res);
  }
);

// 19. render_preview_clip
server.tool(
  "render_preview_clip",
  "Render a fast preview MP4 slice around a cut or segment for QA.",
  {
    sequenceId: z.string().min(1),
    startMs: z.number().int().nonnegative(),
    endMs: z.number().int().positive(),
    fileName: z.string().optional(),
  },
  async ({ sequenceId, startMs, endMs, fileName }) => {
    const res = await apiCall<any>(`/api/sequences/${sequenceId}/render`, {
      method: "POST",
      body: JSON.stringify({
        startMs,
        endMs,
        fileName: fileName ?? `preview_${startMs}_${endMs}.mp4`,
        quality: "preview",
        wait: true,
      }),
    });
    return textResult(res);
  }
);

// 20. render_export
server.tool(
  "render_export",
  "Export a full sequence (16:9, 9:16, or 1:1) to MP4 at 1080p or 4K UHD and 24/30/60 fps using full-resolution original media via FFmpeg.",
  {
    sequenceId: z.string().min(1),
    outputPath: z.string().optional().describe("Optional explicit absolute output path for the MP4"),
    fileName: z.string().optional(),
    resolution: ExportResolutionSchema.default("sequence").describe("sequence (default), 1080p, or 4k (3840x2160 / 2160x3840)"),
    fps: z.number().positive().optional().describe("Override output frame rate, e.g. 24, 30, or 60"),
    quality: ExportQualitySchema.default("high").describe("preview (CRF 25), high (CRF 18), or master (CRF 15 · 320k audio · H.264 L5.2)"),
    wait: z.boolean().default(true),
  },
  async ({ sequenceId, ...body }) => {
    const res = await apiCall<any>(`/api/sequences/${sequenceId}/render`, {
      method: "POST",
      body: JSON.stringify(body),
    });
    return textResult(res);
  }
);

// 21. media_analyze_audio (Librosa)
server.tool(
  "media_analyze_audio",
  "Analyze a media asset with Librosa to detect BPM, musical beat timestamps, transient onsets, and high-energy vocal emphasis peaks—optionally placing beat/emphasis markers onto a sequence timeline.",
  {
    mediaId: z.string().min(1),
    minEmphasisGapSec: z.number().min(0.5).max(30).default(2.0),
    topKEmphasis: z.number().int().min(1).max(60).default(12),
    applyMarkersToSequenceId: z.string().optional().describe("Optional sequence ID to automatically drop beat/emphasis markers onto"),
    markerMode: z.enum(["beats", "emphasis"]).default("emphasis"),
    maxMarkers: z.number().int().min(1).max(80).default(24),
  },
  async ({ mediaId, ...body }) => {
    const res = await apiCall<any>(`/api/media/${mediaId}/analyze-audio`, {
      method: "POST",
      body: JSON.stringify({ ...body, actor: "antigravity" }),
    });
    return textResult(res);
  }
);

// 22. media_ffmpeg_process (FFmpeg mastering & custom filter chains)
server.tool(
  "media_ffmpeg_process",
  "Run an FFmpeg audio/video processing pass (EBU R128 loudnorm, voice cleanup denoise+EQ, 4K Lanczos upscale, or custom -vf/-af filter chain) on a media asset and optionally import the result back into GravityCut.",
  {
    mediaId: z.string().min(1),
    preset: z.enum(["loudnorm", "voice_clean", "upscale_4k", "custom"]).default("loudnorm"),
    videoFilter: z.string().optional().describe("Custom FFmpeg -vf filtergraph (used when preset='custom' or to override)"),
    audioFilter: z.string().optional().describe("Custom FFmpeg -af filtergraph (used when preset='custom' or to override)"),
    fps: z.number().positive().optional(),
    fileName: z.string().optional(),
    importResult: z.boolean().default(true),
  },
  async ({ mediaId, ...body }) => {
    const res = await apiCall<any>(`/api/media/${mediaId}/ffmpeg-process`, {
      method: "POST",
      body: JSON.stringify({ ...body, actor: "antigravity" }),
    });
    return textResult(res);
  }
);

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err) => {
  console.error("[gravitycut-mcp] fatal:", err);
  process.exit(1);
});
