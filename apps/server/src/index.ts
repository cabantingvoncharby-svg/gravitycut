import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import cors from "cors";
import multer from "multer";
import { WebSocketServer, WebSocket } from "ws";
import { z } from "zod";
import {
  AspectRatioSchema,
  ExportQualitySchema,
  ExportResolutionSchema,
  JobInfo,
  ProposalActionSchema,
  ProposalKindSchema,
  RESOLUTION_DIMENSIONS,
  ResolutionTierSchema,
  TimelineOperationSchema,
  applyOperations,
  buildSequenceTranscript,
  computeKeepRangesFromSilences,
  createProposals,
  createSequence,
  getPrimaryVideoTrack,
  getSequenceDurationMs,
  makeId,
  mapSourceRangeToTimeline,
  resolveProposalsBatch,
} from "@gravitycut/core";
import { ProjectStore, RevisionConflictError } from "./store.js";
import {
  captureFrame,
  detectSilences,
  extractAudioPeaks,
  generateProxy,
  probeMedia,
  processMediaFfmpeg,
  renderSequence,
} from "./ffmpeg.js";
import { runTranscribeWorker } from "./stt.js";
import { runLibrosaAnalyzer } from "./audio.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../../..");
const DEFAULT_PROJECT_DIR = process.env.GRAVITYCUT_PROJECT_DIR || path.join(REPO_ROOT, "workspace", "default");
const PORT = Number(process.env.GRAVITYCUT_PORT || 43110);
const HOST = "127.0.0.1";

const store = new ProjectStore(DEFAULT_PROJECT_DIR);
const jobs = new Map<string, JobInfo>();

function createJob(kind: JobInfo["kind"], message: string, extra?: Partial<JobInfo>): JobInfo {
  const now = new Date().toISOString();
  const job: JobInfo = {
    id: makeId("job"),
    kind,
    status: "running",
    progress: 0,
    message,
    createdAt: now,
    updatedAt: now,
    ...extra,
  };
  jobs.set(job.id, job);
  broadcast({ type: "job_updated", payload: job });
  return job;
}

function updateJob(id: string, patch: Partial<JobInfo>): JobInfo | undefined {
  const job = jobs.get(id);
  if (!job) return undefined;
  Object.assign(job, patch, { updatedAt: new Date().toISOString() });
  broadcast({ type: "job_updated", payload: job });
  return job;
}

const app = express();
app.use(cors());
app.use(express.json({ limit: "25mb" }));

const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: "/ws" });
const wsClients = new Set<WebSocket>();

function broadcast(msg: { type: string; payload: unknown }): void {
  const raw = JSON.stringify(msg);
  for (const ws of wsClients) {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(raw);
    }
  }
}

store.onEvent((evt) => broadcast(evt));

wss.on("connection", (ws) => {
  wsClients.add(ws);
  ws.send(
    JSON.stringify({
      type: "hello",
      payload: {
        doc: store.getDoc(),
        undo: store.getUndoInfo(),
        projectDir: store.getProjectDir(),
        jobs: Array.from(jobs.values()).slice(-30),
        snapshots: store.listSnapshots(),
      },
    })
  );
  ws.on("close", () => wsClients.delete(ws));
});

// Upload handler for browser drag-and-drop media import
const upload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, store.getSubdir("media")),
    filename: (_req, file, cb) => {
      const safe = file.originalname.replace(/[^a-zA-Z0-9._-]/g, "_");
      cb(null, `${Date.now()}_${safe}`);
    },
  }),
});

async function importLocalFile(
  filePath: string,
  options: { addToTimeline?: boolean; trackId?: string; actor?: string } = {}
) {
  const absPath = path.resolve(filePath);
  if (!fs.existsSync(absPath)) {
    throw new Error(`File not found: ${absPath}`);
  }
  const probe = await probeMedia(absPath);
  const mediaId = makeId("med");
  const name = path.basename(absPath);

  const asset = {
    id: mediaId,
    kind: probe.kind,
    name,
    sourcePath: absPath,
    durationMs: probe.durationMs,
    width: probe.width,
    height: probe.height,
    fps: probe.fps,
    hasAudio: probe.hasAudio,
    hasVideo: probe.hasVideo,
    status: (probe.hasVideo || probe.hasAudio ? "processing" : "ready") as "processing" | "ready",
  };

  let next = structuredClone(store.getDoc());
  next.media.push(asset);
  next.revision += 1;
  next.project.updatedAt = new Date().toISOString();

  // Auto-add to active sequence primary track if requested or if sequence is empty and media is video
  const activeSeq = next.sequences.find((s) => s.id === next.project.activeSequenceId);
  const shouldAdd =
    options.addToTimeline === true ||
    (options.addToTimeline !== false && activeSeq && activeSeq.clips.length === 0 && probe.kind === "video");

  if (shouldAdd && activeSeq) {
    const trackId =
      options.trackId ??
      (probe.kind === "audio"
        ? activeSeq.tracks.find((t) => t.kind === "audio")?.id
        : getPrimaryVideoTrack(activeSeq).id);
    if (trackId) {
      const startMs = getSequenceDurationMs(activeSeq);
      const applied = applyOperations(next, activeSeq.id, [
        {
          type: "add_clip",
          trackId,
          mediaId,
          timelineStartMs: startMs,
          sourceInMs: 0,
          sourceOutMs: probe.durationMs,
          label: name,
        },
      ]);
      next = applied.doc;
    }
  }

  store.commit(next, {
    actor: options.actor ?? "user",
    label: `Imported media ${name}`,
  });

  // Launch async proxy + waveform peaks generation
  const job = createJob("proxy", `Preparing proxy & waveform for ${name}`, { mediaId });
  (async () => {
    try {
      let proxyPath: string | undefined;
      let peaksPath: string | undefined;

      if (probe.hasVideo && probe.kind === "video") {
        proxyPath = path.join(store.getSubdir("proxies"), `${mediaId}_720p.mp4`);
        await generateProxy(absPath, proxyPath, probe.durationMs, (pct) => {
          updateJob(job.id, { progress: Math.round(pct * 0.8), message: `Generating 720p proxy (${pct}%)` });
        });
      }

      if (probe.hasAudio) {
        updateJob(job.id, { progress: 85, message: "Extracting audio waveform peaks..." });
        peaksPath = path.join(store.getSubdir("peaks"), `${mediaId}.peaks.json`);
        await extractAudioPeaks(absPath, peaksPath);
      }

      store.patchMetadata((draft) => {
        const m = draft.media.find((x) => x.id === mediaId);
        if (m) {
          if (proxyPath) m.proxyPath = proxyPath;
          if (peaksPath) m.peaksPath = peaksPath;
          m.status = "ready";
        }
      }, `Proxy & peaks ready for ${name}`);

      updateJob(job.id, { status: "completed", progress: 100, message: `Ready: ${name}` });
    } catch (err) {
      store.patchMetadata((draft) => {
        const m = draft.media.find((x) => x.id === mediaId);
        if (m) {
          m.status = "ready"; // still playable via original sourcePath fallback
          m.error = String(err);
        }
      }, `Proxy warning for ${name}`);
      updateJob(job.id, { status: "failed", error: String(err), message: `Proxy failed: ${String(err)}` });
    }
  })();

  return { asset, jobId: job.id };
}

// --- ROUTES ---

app.get("/api/health", (_req, res) => {
  res.json({
    ok: true,
    service: "gravitycut",
    port: PORT,
    projectDir: store.getProjectDir(),
    revision: store.getDoc().revision,
    clients: wsClients.size,
  });
});

app.get("/api/state", (_req, res) => {
  res.json({
    doc: store.getDoc(),
    undo: store.getUndoInfo(),
    projectDir: store.getProjectDir(),
    jobs: Array.from(jobs.values()).slice(-30),
    snapshots: store.listSnapshots(),
  });
});

app.post("/api/project/open", (req, res) => {
  try {
    const body = z
      .object({
        dirPath: z.string().min(1),
        name: z.string().optional(),
        aspectRatio: AspectRatioSchema.optional(),
      })
      .parse(req.body);
    const doc = store.openOrCreate(body.dirPath, body.name, body.aspectRatio ?? "16:9");
    res.json({ doc, projectDir: store.getProjectDir() });
  } catch (err) {
    res.status(400).json({ error: String(err) });
  }
});

app.post("/api/media/import", async (req, res) => {
  try {
    const body = z
      .object({
        filePath: z.string().min(1),
        addToTimeline: z.boolean().optional(),
        trackId: z.string().optional(),
        actor: z.string().optional(),
      })
      .parse(req.body);
    const result = await importLocalFile(body.filePath, body);
    res.json({ ...result, doc: store.getDoc() });
  } catch (err) {
    res.status(400).json({ error: String(err) });
  }
});

app.post("/api/media/upload", upload.single("file"), async (req, res) => {
  try {
    if (!req.file) {
      res.status(400).json({ error: "No file uploaded" });
      return;
    }
    const result = await importLocalFile(req.file.path, { addToTimeline: true, actor: "user" });
    res.json({ ...result, doc: store.getDoc() });
  } catch (err) {
    res.status(400).json({ error: String(err) });
  }
});

app.get("/api/media/:mediaId/video", (req, res) => {
  const media = store.getDoc().media.find((m) => m.id === req.params.mediaId);
  if (!media) {
    res.status(404).json({ error: "Media not found" });
    return;
  }
  const preferOriginal = req.query.original === "1";
  const filePath =
    !preferOriginal && media.proxyPath && fs.existsSync(media.proxyPath)
      ? media.proxyPath
      : media.sourcePath;
  if (!fs.existsSync(filePath)) {
    res.status(404).json({ error: "Media file missing on disk" });
    return;
  }
  res.sendFile(path.resolve(filePath), { dotfiles: "allow" });
});

app.get("/api/media/:mediaId/peaks", (req, res) => {
  const media = store.getDoc().media.find((m) => m.id === req.params.mediaId);
  if (!media?.peaksPath || !fs.existsSync(media.peaksPath)) {
    res.json({ peaksPerSec: 40, peaks: [] });
    return;
  }
  res.sendFile(path.resolve(media.peaksPath), { dotfiles: "allow" });
});

app.post("/api/media/:mediaId/transcribe", async (req, res) => {
  try {
    const media = store.getDoc().media.find((m) => m.id === req.params.mediaId);
    if (!media) {
      res.status(404).json({ error: `Media ${req.params.mediaId} not found` });
      return;
    }
    const body = z
      .object({
        provider: z.enum(["faster-whisper", "openai-whisper", "srt", "json", "gemini"]).default("faster-whisper"),
        model: z.string().default("small"),
        language: z.string().default("auto"),
        inputPath: z.string().optional(),
        wait: z.boolean().default(false),
        actor: z.string().default("user"),
      })
      .parse(req.body ?? {});

    const inputPath = body.inputPath ? path.resolve(body.inputPath) : media.sourcePath;
    const outPath = path.join(store.getSubdir("transcripts"), `${media.id}_${Date.now()}.json`);
    const job = createJob("transcribe", `Transcribing ${media.name} (${body.provider}/${body.model})`, {
      mediaId: media.id,
    });

    const run = async () => {
      try {
        const transcript = await runTranscribeWorker({
          inputPath,
          outputPath: outPath,
          mediaId: media.id,
          provider: body.provider,
          model: body.model,
          language: body.language,
          onProgress: (pct, message) => updateJob(job.id, { progress: pct, message }),
        });

        // Preserve any previously detected silences on existing transcript
        const existingTrId = store.getDoc().media.find((m) => m.id === media.id)?.transcriptId;
        const existingSilences = existingTrId ? store.getDoc().transcripts[existingTrId]?.silences ?? [] : [];
        if (transcript.silences.length === 0 && existingSilences.length > 0) {
          transcript.silences = existingSilences;
        }

        store.patchMetadata((draft) => {
          draft.transcripts[transcript.id] = transcript;
          const m = draft.media.find((x) => x.id === media.id);
          if (m) m.transcriptId = transcript.id;
        }, `Transcribed ${media.name} (${transcript.words.length} words)`);

        updateJob(job.id, {
          status: "completed",
          progress: 100,
          message: `Transcribed ${transcript.words.length} words`,
        });
        return transcript;
      } catch (err) {
        updateJob(job.id, { status: "failed", error: String(err), message: String(err) });
        throw err;
      }
    };

    if (body.wait) {
      const transcript = await run();
      res.json({ jobId: job.id, transcript, wordCount: transcript.words.length });
    } else {
      run().catch(() => {});
      res.json({ jobId: job.id, status: "running" });
    }
  } catch (err) {
    res.status(400).json({ error: String(err) });
  }
});

app.post("/api/media/:mediaId/silences", async (req, res) => {
  try {
    const media = store.getDoc().media.find((m) => m.id === req.params.mediaId);
    if (!media) {
      res.status(404).json({ error: `Media ${req.params.mediaId} not found` });
      return;
    }
    const body = z
      .object({
        noiseDb: z.number().min(-70).max(-5).default(-35),
        minDurationSec: z.number().min(0.1).max(10).default(0.4),
        maxPauseMs: z.number().int().min(80).max(5000).default(350),
        padMs: z.number().int().min(0).max(500).default(70),
        applyToSequenceId: z.string().optional(),
        actor: z.string().default("user"),
      })
      .parse(req.body ?? {});

    const silences = await detectSilences(media.sourcePath, media.durationMs, {
      noiseDb: body.noiseDb,
      minDurationSec: body.minDurationSec,
    });

    const keepRanges = computeKeepRangesFromSilences(media.durationMs, silences, {
      maxPauseMs: body.maxPauseMs,
      padMs: body.padMs,
    });

    // Save silences onto transcript (creating shell transcript if none yet)
    store.patchMetadata((draft) => {
      const m = draft.media.find((x) => x.id === media.id);
      if (!m) return;
      if (m.transcriptId && draft.transcripts[m.transcriptId]) {
        draft.transcripts[m.transcriptId].silences = silences;
      } else {
        const trId = makeId("tr");
        draft.transcripts[trId] = {
          id: trId,
          mediaId: media.id,
          provider: "silencedetect",
          createdAt: new Date().toISOString(),
          words: [],
          silences,
        };
        m.transcriptId = trId;
      }
    }, `Detected ${silences.length} silences in ${media.name}`);

    let appliedSummary: unknown = undefined;
    if (body.applyToSequenceId) {
      const applied = applyOperations(store.getDoc(), body.applyToSequenceId, [
        { type: "keep_source_ranges", mediaId: media.id, ranges: keepRanges },
      ]);
      const savedMs = Math.max(0, applied.durationBeforeMs - applied.durationAfterMs);
      store.commit(applied.doc, {
        actor: body.actor,
        label: `Tightened silences (-${(savedMs / 1000).toFixed(1)}s)`,
      });
      appliedSummary = {
        durationBeforeMs: applied.durationBeforeMs,
        durationAfterMs: applied.durationAfterMs,
        savedMs,
        revision: store.getDoc().revision,
      };
    }

    res.json({
      mediaId: media.id,
      silenceCount: silences.length,
      totalSilenceMs: silences.reduce((acc, s) => acc + (s.endMs - s.startMs), 0),
      silences,
      suggestedKeepRanges: keepRanges,
      applied: appliedSummary,
    });
  } catch (err) {
    res.status(400).json({ error: String(err) });
  }
});

app.post("/api/media/:mediaId/analyze-audio", async (req, res) => {
  try {
    const media = store.getDoc().media.find((m) => m.id === req.params.mediaId);
    if (!media) {
      res.status(404).json({ error: `Media ${req.params.mediaId} not found` });
      return;
    }
    const body = z
      .object({
        minEmphasisGapSec: z.number().min(0.5).max(30).default(2.0),
        topKEmphasis: z.number().int().min(1).max(60).default(12),
        applyMarkersToSequenceId: z.string().optional(),
        markerMode: z.enum(["beats", "emphasis"]).default("emphasis"),
        maxMarkers: z.number().int().min(1).max(80).default(24),
        actor: z.string().default("user"),
      })
      .parse(req.body ?? {});

    const outPath = path.join(store.getSubdir("peaks"), `${media.id}_librosa_${Date.now()}.json`);
    const job = createJob("analyze", `Analyzing audio beats & energy (Librosa) for ${media.name}`, {
      mediaId: media.id,
    });

    try {
      const analysis = await runLibrosaAnalyzer({
        inputPath: media.sourcePath,
        outputPath: outPath,
        minEmphasisGapSec: body.minEmphasisGapSec,
        topKEmphasis: body.topKEmphasis,
      });

      let markersAdded = 0;
      if (body.applyMarkersToSequenceId) {
        const seq = store.getDoc().sequences.find((s) => s.id === body.applyMarkersToSequenceId);
        if (seq) {
          const ops: Array<{ type: "add_marker"; timeMs: number; label: string; kind: "beat" }> = [];
          if (body.markerMode === "beats") {
            const step = Math.max(1, Math.ceil(analysis.beatsMs.length / body.maxMarkers));
            for (let i = 0; i < analysis.beatsMs.length && ops.length < body.maxMarkers; i += step) {
              const spans = mapSourceRangeToTimeline(seq, media.id, analysis.beatsMs[i], analysis.beatsMs[i] + 50);
              const tMs = spans[0]?.timelineStartMs ?? analysis.beatsMs[i];
              ops.push({ type: "add_marker", timeMs: tMs, label: `Beat ${i + 1}`, kind: "beat" });
            }
          } else {
            for (const [idx, em] of analysis.emphasisMoments.slice(0, body.maxMarkers).entries()) {
              const spans = mapSourceRangeToTimeline(seq, media.id, em.timeMs, em.timeMs + 50);
              const tMs = spans[0]?.timelineStartMs ?? em.timeMs;
              ops.push({
                type: "add_marker",
                timeMs: tMs,
                label: `Energy #${idx + 1} (${Math.round(em.energy * 100)}%)`,
                kind: "beat",
              });
            }
          }
          if (ops.length > 0) {
            const applied = applyOperations(store.getDoc(), seq.id, ops);
            store.commit(applied.doc, {
              actor: body.actor,
              label: `Librosa: Added ${ops.length} ${body.markerMode} marker(s) (${analysis.bpm} BPM)`,
            });
            markersAdded = ops.length;
          }
        }
      }

      updateJob(job.id, {
        status: "completed",
        progress: 100,
        message: `Librosa ready (${analysis.bpm} BPM, ${analysis.beatCount} beats)`,
      });

      res.json({ jobId: job.id, analysis, markersAdded, revision: store.getDoc().revision });
    } catch (err) {
      updateJob(job.id, { status: "failed", error: String(err), message: String(err) });
      throw err;
    }
  } catch (err) {
    res.status(400).json({ error: String(err) });
  }
});

app.post("/api/media/:mediaId/ffmpeg-process", async (req, res) => {
  try {
    const media = store.getDoc().media.find((m) => m.id === req.params.mediaId);
    if (!media) {
      res.status(404).json({ error: `Media ${req.params.mediaId} not found` });
      return;
    }
    const body = z
      .object({
        preset: z.enum(["loudnorm", "voice_clean", "upscale_4k", "custom"]).default("loudnorm"),
        videoFilter: z.string().optional(),
        audioFilter: z.string().optional(),
        fps: z.number().positive().optional(),
        fileName: z.string().optional(),
        importResult: z.boolean().default(true),
        actor: z.string().default("user"),
      })
      .parse(req.body ?? {});

    const base = path.parse(media.name).name.replace(/[^a-zA-Z0-9_-]/g, "_");
    const outName = (body.fileName || `${base}_${body.preset}_${Date.now()}.mp4`).replace(/\.mp4$/i, "") + ".mp4";
    const outPath = path.join(store.getSubdir("media"), outName);

    const job = createJob("process", `FFmpeg ${body.preset} processing ${media.name}...`, { mediaId: media.id });
    try {
      await processMediaFfmpeg(media.sourcePath, outPath, body);
      let importedAsset: unknown = undefined;
      if (body.importResult) {
        const imp = await importLocalFile(outPath, { addToTimeline: false, actor: body.actor });
        importedAsset = imp.asset;
      }
      updateJob(job.id, { status: "completed", progress: 100, message: `FFmpeg processed: ${outName}`, outputPath: outPath });
      res.json({ jobId: job.id, outputPath: outPath, importedAsset, revision: store.getDoc().revision });
    } catch (err) {
      updateJob(job.id, { status: "failed", error: String(err), message: String(err) });
      throw err;
    }
  } catch (err) {
    res.status(400).json({ error: String(err) });
  }
});

app.get("/api/sequences/:seqId/transcript", (req, res) => {
  try {
    const minSilenceGapMs = req.query.minSilenceGapMs ? Number(req.query.minSilenceGapMs) : 350;
    const result = buildSequenceTranscript(store.getDoc(), req.params.seqId, { minSilenceGapMs });
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: String(err) });
  }
});

app.post("/api/sequences", (req, res) => {
  try {
    const body = z
      .object({
        name: z.string().min(1),
        aspectRatio: AspectRatioSchema,
        resolution: ResolutionTierSchema.default("1080p"),
        fps: z.number().positive().optional(),
        sourceSequenceId: z.string().optional(),
        startMs: z.number().int().nonnegative().optional(),
        endMs: z.number().int().positive().optional(),
        mediaId: z.string().optional(),
        switchActive: z.boolean().default(true),
        actor: z.string().default("user"),
      })
      .parse(req.body);

    const created = createSequence(store.getDoc(), body);
    store.commit(created.doc, {
      actor: body.actor,
      label: `Created ${body.resolution.toUpperCase()} ${body.fps ?? 30}fps ${body.aspectRatio} sequence "${body.name}"`,
    });
    res.json({ sequence: created.sequence, doc: store.getDoc() });
  } catch (err) {
    res.status(400).json({ error: String(err) });
  }
});

app.post("/api/sequences/:seqId/settings", (req, res) => {
  try {
    const body = z
      .object({
        name: z.string().min(1).optional(),
        aspectRatio: AspectRatioSchema.optional(),
        resolution: ResolutionTierSchema.optional(),
        fps: z.number().positive().optional(),
        actor: z.string().default("user"),
      })
      .parse(req.body);

    const next = structuredClone(store.getDoc());
    const seq = next.sequences.find((s) => s.id === req.params.seqId);
    if (!seq) {
      res.status(404).json({ error: `Sequence ${req.params.seqId} not found` });
      return;
    }
    if (body.name) seq.name = body.name;
    if (body.aspectRatio) seq.aspectRatio = body.aspectRatio;
    if (body.resolution || body.aspectRatio) {
      const tier = body.resolution ?? (seq.width >= 2160 || seq.height >= 2160 ? "4k" : "1080p");
      const dims = RESOLUTION_DIMENSIONS[tier][seq.aspectRatio];
      seq.width = dims.width;
      seq.height = dims.height;
    }
    if (body.fps) seq.fps = body.fps;
    next.revision += 1;
    next.project.updatedAt = new Date().toISOString();
    store.commit(next, {
      actor: body.actor,
      label: `Updated sequence settings (${seq.width}×${seq.height} @ ${seq.fps}fps)`,
    });
    res.json({ sequence: seq, doc: store.getDoc() });
  } catch (err) {
    res.status(400).json({ error: String(err) });
  }
});

app.post("/api/sequences/:seqId/activate", (req, res) => {
  const seqId = req.params.seqId;
  const doc = store.getDoc();
  if (!doc.sequences.some((s) => s.id === seqId)) {
    res.status(404).json({ error: `Sequence ${seqId} not found` });
    return;
  }
  store.patchMetadata((draft) => {
    draft.project.activeSequenceId = seqId;
  }, `Switched active sequence to ${seqId}`);
  res.json({ activeSequenceId: seqId, doc: store.getDoc() });
});

app.post("/api/sequences/:seqId/ops", (req, res) => {
  try {
    const body = z
      .object({
        baseRevision: z.number().int().optional(),
        actor: z.string().default("user"),
        label: z.string().default("Timeline edit"),
        operations: z.array(TimelineOperationSchema).min(1),
      })
      .parse(req.body);

    const current = store.getDoc();
    if (body.baseRevision !== undefined && body.baseRevision !== current.revision) {
      throw new RevisionConflictError(body.baseRevision, current.revision);
    }

    const applied = applyOperations(current, req.params.seqId, body.operations);
    if (applied.changed) {
      store.commit(applied.doc, {
        actor: body.actor,
        label: body.label,
        expectedRevision: body.baseRevision,
      });
    }

    res.json({
      changed: applied.changed,
      appliedCount: applied.appliedCount,
      durationBeforeMs: applied.durationBeforeMs,
      durationAfterMs: applied.durationAfterMs,
      revision: store.getDoc().revision,
      doc: store.getDoc(),
    });
  } catch (err) {
    if (err instanceof RevisionConflictError) {
      res.status(409).json({
        error: err.message,
        code: "REVISION_CONFLICT",
        expectedRevision: err.expectedRevision,
        currentRevision: err.currentRevision,
      });
      return;
    }
    res.status(400).json({ error: String(err) });
  }
});

app.get("/api/sequences/:seqId/proposals", (req, res) => {
  const seq = store.getDoc().sequences.find((s) => s.id === req.params.seqId);
  if (!seq) {
    res.status(404).json({ error: `Sequence ${req.params.seqId} not found` });
    return;
  }
  const statusFilter = req.query.status as string | undefined;
  const enriched = seq.proposals
    .filter((p) => !statusFilter || p.status === statusFilter)
    .map((p) => ({
      ...p,
      timelineSpans: mapSourceRangeToTimeline(seq, p.mediaId, p.sourceStartMs, p.sourceEndMs),
    }));
  res.json({ proposals: enriched, revision: store.getDoc().revision });
});

app.post("/api/sequences/:seqId/proposals", (req, res) => {
  try {
    const body = z
      .object({
        batchId: z.string().optional(),
        createdBy: z.string().default("ai"),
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
      })
      .parse(req.body);

    const created = createProposals(store.getDoc(), req.params.seqId, body);
    if (created.created.length > 0) {
      store.commit(created.doc, {
        actor: body.createdBy,
        label: `Proposed ${created.created.length} edit(s) (${body.createdBy})`,
      });
    }
    res.json({
      batchId: created.batchId,
      created: created.created,
      revision: store.getDoc().revision,
    });
  } catch (err) {
    res.status(400).json({ error: String(err) });
  }
});

app.post("/api/sequences/:seqId/proposals/resolve", (req, res) => {
  try {
    const body = z
      .object({
        proposalIds: z.array(z.string()).min(1),
        decision: z.enum(["accepted", "rejected"]),
        actor: z.string().default("user"),
      })
      .parse(req.body);

    const resolved = resolveProposalsBatch(
      store.getDoc(),
      req.params.seqId,
      body.proposalIds,
      body.decision
    );
    if (resolved.resolvedCount > 0) {
      store.commit(resolved.doc, {
        actor: body.actor,
        label: `${body.decision === "accepted" ? "Accepted" : "Rejected"} ${resolved.resolvedCount} proposal(s)`,
      });
    }
    res.json({
      resolvedCount: resolved.resolvedCount,
      skippedIds: resolved.skippedIds,
      revision: store.getDoc().revision,
      doc: store.getDoc(),
    });
  } catch (err) {
    res.status(400).json({ error: String(err) });
  }
});

app.post("/api/undo", (req, res) => {
  const actor = String(req.body?.actor ?? "user");
  res.json(store.undo(actor));
});

app.post("/api/redo", (req, res) => {
  const actor = String(req.body?.actor ?? "user");
  res.json(store.redo(actor));
});

app.get("/api/snapshots", (_req, res) => {
  res.json({ snapshots: store.listSnapshots() });
});

app.post("/api/snapshots", (req, res) => {
  try {
    const body = z
      .object({ label: z.string().min(1), actor: z.string().default("user") })
      .parse(req.body);
    const snapshot = store.createSnapshot(body.label, body.actor);
    broadcast({ type: "snapshots_updated", payload: store.listSnapshots() });
    res.json({ snapshot, snapshots: store.listSnapshots() });
  } catch (err) {
    res.status(400).json({ error: String(err) });
  }
});

app.post("/api/snapshots/:snapId/restore", (req, res) => {
  try {
    const actor = String(req.body?.actor ?? "user");
    const doc = store.restoreSnapshot(req.params.snapId, actor);
    res.json({ doc });
  } catch (err) {
    res.status(400).json({ error: String(err) });
  }
});

app.post("/api/player/seek", (req, res) => {
  try {
    const body = z
      .object({
        sequenceId: z.string().optional(),
        timeMs: z.number().int().nonnegative(),
        play: z.boolean().optional(),
      })
      .parse(req.body);
    broadcast({
      type: "player_seek",
      payload: {
        sequenceId: body.sequenceId ?? store.getDoc().project.activeSequenceId,
        timeMs: body.timeMs,
        play: body.play ?? false,
      },
    });
    res.json({ ok: true, clientsNotified: wsClients.size });
  } catch (err) {
    res.status(400).json({ error: String(err) });
  }
});

app.post("/api/sequences/:seqId/inspect-frame", async (req, res) => {
  try {
    const body = z
      .object({
        timelineMs: z.number().int().nonnegative(),
        includeBase64: z.boolean().default(true),
      })
      .parse(req.body);

    const outPath = path.join(
      store.getSubdir("frames"),
      `frame_${req.params.seqId}_${body.timelineMs}_${Date.now()}.png`
    );
    const info = await captureFrame(store.getDoc(), req.params.seqId, body.timelineMs, outPath);
    const base64 = body.includeBase64 ? fs.readFileSync(info.outputPath).toString("base64") : undefined;
    res.json({ ...info, base64 });
  } catch (err) {
    res.status(400).json({ error: String(err) });
  }
});

app.post("/api/sequences/:seqId/render", async (req, res) => {
  try {
    const body = z
      .object({
        outputPath: z.string().optional(),
        fileName: z.string().optional(),
        startMs: z.number().int().nonnegative().optional(),
        endMs: z.number().int().positive().optional(),
        quality: ExportQualitySchema.default("high"),
        resolution: ExportResolutionSchema.default("sequence"),
        fps: z.number().positive().optional(),
        wait: z.boolean().default(false),
      })
      .parse(req.body ?? {});

    const seq = store.getDoc().sequences.find((s) => s.id === req.params.seqId);
    if (!seq) {
      res.status(404).json({ error: `Sequence ${req.params.seqId} not found` });
      return;
    }

    const safeName = (body.fileName || `${seq.name.replace(/[^a-zA-Z0-9_-]/g, "_")}_${Date.now()}.mp4`).replace(/\.mp4$/i, "") + ".mp4";
    const finalOut = body.outputPath
      ? path.resolve(body.outputPath)
      : path.join(store.getSubdir("exports"), safeName);

    const targetFps = body.fps ?? seq.fps ?? 30;
    const job = createJob(
      body.quality === "preview" ? "preview" : "export",
      `Rendering ${seq.name} (${body.resolution === "4k" ? "4K" : seq.aspectRatio} @ ${targetFps}fps)...`,
      { sequenceId: seq.id, outputPath: finalOut }
    );

    const run = async () => {
      try {
        const result = await renderSequence(store.getDoc(), seq.id, finalOut, {
          startMs: body.startMs,
          endMs: body.endMs,
          quality: body.quality,
          resolution: body.resolution,
          fps: body.fps,
          onProgress: (pct, msg) => updateJob(job.id, { progress: pct, message: msg }),
        });
        updateJob(job.id, {
          status: "completed",
          progress: 100,
          message: `Exported ${result.width}×${result.height} @ ${result.fps}fps to ${result.outputPath}`,
          outputPath: result.outputPath,
        });
        return result;
      } catch (err) {
        updateJob(job.id, { status: "failed", error: String(err), message: String(err) });
        throw err;
      }
    };

    if (body.wait) {
      const result = await run();
      res.json({ jobId: job.id, ...result });
    } else {
      run().catch(() => {});
      res.json({ jobId: job.id, status: "running", outputPath: finalOut });
    }
  } catch (err) {
    res.status(400).json({ error: String(err) });
  }
});

app.get("/api/jobs", (_req, res) => {
  res.json({ jobs: Array.from(jobs.values()).slice(-50) });
});

app.get("/api/jobs/:jobId", (req, res) => {
  const job = jobs.get(req.params.jobId);
  if (!job) {
    res.status(404).json({ error: "Job not found" });
    return;
  }
  res.json(job);
});

// Serve built web NLE UI in production mode
const WEB_DIST = path.resolve(__dirname, "../../web/dist");
if (fs.existsSync(WEB_DIST)) {
  app.use(express.static(WEB_DIST, { dotfiles: "allow" }));
  app.get("/{*splat}", (_req, res) => {
    res.sendFile(path.join(WEB_DIST, "index.html"), { dotfiles: "allow" });
  });
}

server.listen(PORT, HOST, () => {
  console.log(`[GravityCut] Local NLE server listening at http://${HOST}:${PORT}`);
  console.log(`[GravityCut] Active project directory: ${store.getProjectDir()}`);
});
