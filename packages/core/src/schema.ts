import { z } from "zod";

export const AspectRatioSchema = z.enum(["16:9", "9:16", "1:1"]);
export type AspectRatio = z.infer<typeof AspectRatioSchema>;

export const ResolutionTierSchema = z.enum(["1080p", "4k"]);
export type ResolutionTier = z.infer<typeof ResolutionTierSchema>;

export const ExportResolutionSchema = z.enum(["sequence", "1080p", "4k"]);
export type ExportResolution = z.infer<typeof ExportResolutionSchema>;

export const ExportQualitySchema = z.enum(["preview", "high", "master"]);
export type ExportQuality = z.infer<typeof ExportQualitySchema>;

export const RESOLUTION_DIMENSIONS: Record<
  ResolutionTier,
  Record<AspectRatio, { width: number; height: number }>
> = {
  "1080p": {
    "16:9": { width: 1920, height: 1080 },
    "9:16": { width: 1080, height: 1920 },
    "1:1": { width: 1080, height: 1080 },
  },
  "4k": {
    "16:9": { width: 3840, height: 2160 },
    "9:16": { width: 2160, height: 3840 },
    "1:1": { width: 2160, height: 2160 },
  },
};

export const ASPECT_DIMENSIONS: Record<AspectRatio, { width: number; height: number }> =
  RESOLUTION_DIMENSIONS["1080p"];

export const MediaKindSchema = z.enum(["video", "audio", "image"]);
export type MediaKind = z.infer<typeof MediaKindSchema>;

export const MediaAssetSchema = z.object({
  id: z.string(),
  kind: MediaKindSchema,
  name: z.string(),
  sourcePath: z.string(),
  proxyPath: z.string().optional(),
  peaksPath: z.string().optional(),
  durationMs: z.number().int().nonnegative(),
  width: z.number().int().positive().optional(),
  height: z.number().int().positive().optional(),
  fps: z.number().positive().optional(),
  hasAudio: z.boolean().default(true),
  hasVideo: z.boolean().default(true),
  status: z.enum(["ready", "processing", "error"]).default("ready"),
  error: z.string().optional(),
  transcriptId: z.string().optional(),
});
export type MediaAsset = z.infer<typeof MediaAssetSchema>;

export const TranscriptWordSchema = z.object({
  id: z.string(),
  text: z.string(),
  startMs: z.number().int().nonnegative(),
  endMs: z.number().int().nonnegative(),
  confidence: z.number().min(0).max(1).optional(),
  speaker: z.string().optional(),
});
export type TranscriptWord = z.infer<typeof TranscriptWordSchema>;

export const SilenceSpanSchema = z.object({
  startMs: z.number().int().nonnegative(),
  endMs: z.number().int().nonnegative(),
  avgDb: z.number().optional(),
});
export type SilenceSpan = z.infer<typeof SilenceSpanSchema>;

export const TranscriptSchema = z.object({
  id: z.string(),
  mediaId: z.string(),
  provider: z.string(),
  model: z.string().optional(),
  language: z.string().optional(),
  createdAt: z.string(),
  words: z.array(TranscriptWordSchema),
  silences: z.array(SilenceSpanSchema).default([]),
});
export type Transcript = z.infer<typeof TranscriptSchema>;

export const ClipTransformSchema = z.object({
  scale: z.number().min(0.1).max(8).default(1),
  x: z.number().min(-2).max(2).default(0), // normalized pan offset relative to target width
  y: z.number().min(-2).max(2).default(0), // normalized pan offset relative to target height
  cropMode: z.enum(["fit", "fill"]).default("fit"),
});
export type ClipTransform = z.infer<typeof ClipTransformSchema>;

export const TrackKindSchema = z.enum(["video", "broll", "audio", "caption", "overlay"]);
export type TrackKind = z.infer<typeof TrackKindSchema>;

export const TrackSchema = z.object({
  id: z.string(),
  kind: TrackKindSchema,
  name: z.string(),
  muted: z.boolean().default(false),
  locked: z.boolean().default(false),
  volumeDb: z.number().min(-60).max(24).default(0),
});
export type Track = z.infer<typeof TrackSchema>;

export const ClipSchema = z.object({
  id: z.string(),
  trackId: z.string(),
  mediaId: z.string(),
  timelineStartMs: z.number().int().nonnegative(),
  sourceInMs: z.number().int().nonnegative(),
  sourceOutMs: z.number().int().positive(),
  speed: z.number().min(0.25).max(4).default(1),
  volumeDb: z.number().min(-60).max(24).default(0),
  transform: ClipTransformSchema.default({ scale: 1, x: 0, y: 0, cropMode: "fit" }),
  enabled: z.boolean().default(true),
  label: z.string().optional(),
});
export type Clip = z.infer<typeof ClipSchema>;

export const MarkerKindSchema = z.enum(["chapter", "hook", "note", "beat"]);
export type MarkerKind = z.infer<typeof MarkerKindSchema>;

export const MarkerSchema = z.object({
  id: z.string(),
  timeMs: z.number().int().nonnegative(),
  durationMs: z.number().int().nonnegative().optional(),
  label: z.string(),
  kind: MarkerKindSchema.default("note"),
  color: z.string().default("#f59e0b"),
});
export type Marker = z.infer<typeof MarkerSchema>;

export const ProposalKindSchema = z.enum([
  "cut_silence",
  "cut_mistake",
  "cut_retake",
  "cut_tangent",
  "trim",
  "transform",
  "marker",
]);
export type ProposalKind = z.infer<typeof ProposalKindSchema>;

export const ProposalActionSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("cut_source_range"),
    ripple: z.boolean().default(true),
  }),
  z.object({
    type: z.literal("set_transform"),
    transform: ClipTransformSchema.partial(),
  }),
]);
export type ProposalAction = z.infer<typeof ProposalActionSchema>;

export const ProposalSchema = z.object({
  id: z.string(),
  batchId: z.string(),
  createdBy: z.string(),
  createdAt: z.string(),
  kind: ProposalKindSchema,
  status: z.enum(["pending", "accepted", "rejected"]).default("pending"),
  mediaId: z.string(),
  sourceStartMs: z.number().int().nonnegative(),
  sourceEndMs: z.number().int().nonnegative(),
  reason: z.string(),
  transcriptExcerpt: z.string().optional(),
  action: ProposalActionSchema.default({ type: "cut_source_range", ripple: true }),
});
export type Proposal = z.infer<typeof ProposalSchema>;

export const SequenceSchema = z.object({
  id: z.string(),
  name: z.string(),
  aspectRatio: AspectRatioSchema.default("16:9"),
  width: z.number().int().positive().default(1920),
  height: z.number().int().positive().default(1080),
  fps: z.number().positive().default(30),
  tracks: z.array(TrackSchema),
  clips: z.array(ClipSchema),
  markers: z.array(MarkerSchema).default([]),
  proposals: z.array(ProposalSchema).default([]),
});
export type Sequence = z.infer<typeof SequenceSchema>;

export const ProjectMetaSchema = z.object({
  id: z.string(),
  name: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
  activeSequenceId: z.string(),
});
export type ProjectMeta = z.infer<typeof ProjectMetaSchema>;

export const ProjectDocumentSchema = z.object({
  schemaVersion: z.literal("1.0.0").default("1.0.0"),
  revision: z.number().int().nonnegative().default(1),
  project: ProjectMetaSchema,
  media: z.array(MediaAssetSchema).default([]),
  transcripts: z.record(z.string(), TranscriptSchema).default({}),
  sequences: z.array(SequenceSchema),
  phase2Slots: z
    .object({
      captionStyle: z.unknown().nullable().default(null),
      audioMixPreset: z.unknown().nullable().default(null),
    })
    .default({ captionStyle: null, audioMixPreset: null }),
});
export type ProjectDocument = z.infer<typeof ProjectDocumentSchema>;

export const TimelineOperationSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("keep_source_ranges"),
    mediaId: z.string(),
    trackId: z.string().optional(),
    ranges: z.array(
      z.object({
        startMs: z.number().int().nonnegative(),
        endMs: z.number().int().positive(),
      })
    ),
  }),
  z.object({
    type: z.literal("cut_source_range"),
    mediaId: z.string(),
    sourceStartMs: z.number().int().nonnegative(),
    sourceEndMs: z.number().int().positive(),
    trackId: z.string().optional(),
    ripple: z.boolean().default(true),
  }),
  z.object({
    type: z.literal("cut_timeline_range"),
    startMs: z.number().int().nonnegative(),
    endMs: z.number().int().positive(),
    trackId: z.string().optional(),
    ripple: z.boolean().default(true),
  }),
  z.object({
    type: z.literal("split_clip"),
    clipId: z.string(),
    atTimelineMs: z.number().int().nonnegative(),
  }),
  z.object({
    type: z.literal("trim_clip"),
    clipId: z.string(),
    sourceInMs: z.number().int().nonnegative().optional(),
    sourceOutMs: z.number().int().positive().optional(),
    ripple: z.boolean().default(true),
  }),
  z.object({
    type: z.literal("move_clip"),
    clipId: z.string(),
    timelineStartMs: z.number().int().nonnegative(),
    trackId: z.string().optional(),
  }),
  z.object({
    type: z.literal("delete_clip"),
    clipId: z.string(),
    ripple: z.boolean().default(true),
  }),
  z.object({
    type: z.literal("add_clip"),
    trackId: z.string(),
    mediaId: z.string(),
    timelineStartMs: z.number().int().nonnegative(),
    sourceInMs: z.number().int().nonnegative(),
    sourceOutMs: z.number().int().positive(),
    speed: z.number().min(0.25).max(4).optional(),
    volumeDb: z.number().min(-60).max(24).optional(),
    transform: ClipTransformSchema.partial().optional(),
    label: z.string().optional(),
  }),
  z.object({
    type: z.literal("set_clip_transform"),
    clipId: z.string(),
    transform: ClipTransformSchema.partial(),
  }),
  z.object({
    type: z.literal("set_clip_audio"),
    clipId: z.string(),
    volumeDb: z.number().min(-60).max(24).optional(),
    enabled: z.boolean().optional(),
    speed: z.number().min(0.25).max(4).optional(),
  }),
  z.object({
    type: z.literal("add_marker"),
    timeMs: z.number().int().nonnegative(),
    durationMs: z.number().int().nonnegative().optional(),
    label: z.string(),
    kind: MarkerKindSchema.optional(),
    color: z.string().optional(),
  }),
  z.object({
    type: z.literal("remove_marker"),
    markerId: z.string(),
  }),
  z.object({
    type: z.literal("update_track"),
    trackId: z.string(),
    muted: z.boolean().optional(),
    locked: z.boolean().optional(),
    volumeDb: z.number().min(-60).max(24).optional(),
    name: z.string().optional(),
  }),
]);
export type TimelineOperation = z.infer<typeof TimelineOperationSchema>;

export interface JobInfo {
  id: string;
  kind: "proxy" | "transcribe" | "silence" | "analyze" | "process" | "export" | "preview";
  status: "queued" | "running" | "completed" | "failed";
  progress: number; // 0..100
  message: string;
  mediaId?: string;
  sequenceId?: string;
  outputPath?: string;
  error?: string;
  createdAt: string;
  updatedAt: string;
}

export interface SnapshotMeta {
  id: string;
  label: string;
  revision: number;
  createdAt: string;
  actor: string;
}

export function makeId(prefix: string): string {
  const rand =
    typeof globalThis.crypto !== "undefined" && typeof globalThis.crypto.randomUUID === "function"
      ? globalThis.crypto.randomUUID().replace(/-/g, "").slice(0, 8)
      : Math.random().toString(16).slice(2, 10);
  return `${prefix}_${rand}`;
}

export function createDefaultTracks(): Track[] {
  return [
    { id: "trk_v2", kind: "broll", name: "V2 B-Roll", muted: false, locked: false, volumeDb: 0 },
    { id: "trk_v1", kind: "video", name: "V1 A-Roll", muted: false, locked: false, volumeDb: 0 },
    { id: "trk_a1", kind: "audio", name: "A1 Dialogue", muted: false, locked: false, volumeDb: 0 },
    { id: "trk_a2", kind: "audio", name: "A2 Music / SFX", muted: false, locked: false, volumeDb: -12 },
  ];
}

export function createEmptyProject(
  name = "Untitled GravityCut Project",
  aspectRatio: AspectRatio = "16:9"
): ProjectDocument {
  const now = new Date().toISOString();
  const dims = ASPECT_DIMENSIONS[aspectRatio];
  const seqId = "seq_main";
  return {
    schemaVersion: "1.0.0",
    revision: 1,
    project: {
      id: makeId("proj"),
      name,
      createdAt: now,
      updatedAt: now,
      activeSequenceId: seqId,
    },
    media: [],
    transcripts: {},
    sequences: [
      {
        id: seqId,
        name: aspectRatio === "9:16" ? "Main 9:16 Cut" : "Main 16:9 Cut",
        aspectRatio,
        width: dims.width,
        height: dims.height,
        fps: 30,
        tracks: createDefaultTracks(),
        clips: [],
        markers: [],
        proposals: [],
      },
    ],
    phase2Slots: {
      captionStyle: null,
      audioMixPreset: null,
    },
  };
}
