import {
  AspectRatio,
  Clip,
  ProjectDocument,
  RESOLUTION_DIMENSIONS,
  ResolutionTier,
  Sequence,
  createDefaultTracks,
  makeId,
} from "./schema.js";
import { getClipTimelineEndMs, getPrimaryVideoTrack, getTrackClipsSorted, MIN_CLIP_DURATION_MS } from "./engine.js";

export interface CreateSequenceOptions {
  name: string;
  aspectRatio: AspectRatio;
  resolution?: ResolutionTier;
  fps?: number;
  sourceSequenceId?: string;
  startMs?: number;
  endMs?: number;
  mediaId?: string;
  switchActive?: boolean;
}

export function createSequence(
  doc: ProjectDocument,
  options: CreateSequenceOptions
): { doc: ProjectDocument; sequence: Sequence } {
  const next = structuredClone(doc);
  const resTier: ResolutionTier = options.resolution ?? "1080p";
  const dims = RESOLUTION_DIMENSIONS[resTier][options.aspectRatio];
  const tracks = createDefaultTracks();
  const v1 = tracks.find((t) => t.kind === "video")!;
  const clips: Clip[] = [];
  const defaultCropMode = options.aspectRatio === "9:16" ? "fill" : "fit";

  if (options.sourceSequenceId) {
    const srcSeq = next.sequences.find((s) => s.id === options.sourceSequenceId);
    if (!srcSeq) {
      throw new Error(`Source sequence ${options.sourceSequenceId} not found`);
    }
    const srcPrimary = getPrimaryVideoTrack(srcSeq);
    const srcClips = getTrackClipsSorted(srcSeq, srcPrimary.id).filter((c) => c.enabled);

    const winStart = Math.max(0, Math.round(options.startMs ?? 0));
    const winEnd =
      options.endMs !== undefined ? Math.round(options.endMs) : Number.MAX_SAFE_INTEGER;

    let cursorMs = 0;
    for (const c of srcClips) {
      const cStart = c.timelineStartMs;
      const cEnd = getClipTimelineEndMs(c);
      const ovStart = Math.max(cStart, winStart);
      const ovEnd = Math.min(cEnd, winEnd);
      if (ovEnd - ovStart < MIN_CLIP_DURATION_MS) continue;

      const speed = c.speed > 0 ? c.speed : 1;
      const newSourceIn = c.sourceInMs + Math.round((ovStart - cStart) * speed);
      const newSourceOut = c.sourceInMs + Math.round((ovEnd - cStart) * speed);

      const cloned: Clip = {
        ...structuredClone(c),
        id: makeId("clp"),
        trackId: v1.id,
        timelineStartMs: cursorMs,
        sourceInMs: newSourceIn,
        sourceOutMs: Math.min(c.sourceOutMs, newSourceOut),
        transform: {
          scale: c.transform.scale,
          x: c.transform.x,
          y: c.transform.y,
          cropMode: defaultCropMode,
        },
      };
      clips.push(cloned);
      cursorMs += ovEnd - ovStart;
    }
  } else if (options.mediaId) {
    const media = next.media.find((m) => m.id === options.mediaId);
    if (!media) throw new Error(`Media ${options.mediaId} not found`);
    const inMs = Math.max(0, Math.round(options.startMs ?? 0));
    const outMs = Math.min(media.durationMs, Math.round(options.endMs ?? media.durationMs));
    if (outMs - inMs >= MIN_CLIP_DURATION_MS) {
      clips.push({
        id: makeId("clp"),
        trackId: v1.id,
        mediaId: media.id,
        timelineStartMs: 0,
        sourceInMs: inMs,
        sourceOutMs: outMs,
        speed: 1,
        volumeDb: 0,
        transform: { scale: 1, x: 0, y: 0, cropMode: defaultCropMode },
        enabled: true,
      });
    }
  }

  const sequence: Sequence = {
    id: makeId("seq"),
    name: options.name,
    aspectRatio: options.aspectRatio,
    width: dims.width,
    height: dims.height,
    fps: options.fps ?? 30,
    tracks,
    clips,
    markers: [],
    proposals: [],
  };

  next.sequences.push(sequence);
  if (options.switchActive !== false) {
    next.project.activeSequenceId = sequence.id;
  }
  next.revision += 1;
  next.project.updatedAt = new Date().toISOString();

  return { doc: next, sequence };
}
