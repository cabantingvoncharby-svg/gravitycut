import {
  Clip,
  Marker,
  ProjectDocument,
  Sequence,
  SilenceSpan,
  TimelineOperation,
  Track,
  makeId,
} from "./schema.js";

export const MIN_CLIP_DURATION_MS = 40;

export interface ClipLayoutRect {
  drawWidth: number;
  drawHeight: number;
  offsetX: number;
  offsetY: number;
}

/**
 * Shared resolution-independent layout math used by BOTH the browser live preview
 * and the FFmpeg export filtergraph so 16:9 / 9:16 reframing and zooms match 1:1.
 */
export function computeClipLayout(
  sourceWidth: number,
  sourceHeight: number,
  targetWidth: number,
  targetHeight: number,
  transform: { scale: number; x: number; y: number; cropMode: "fit" | "fill" }
): ClipLayoutRect {
  const sW = Math.max(2, sourceWidth);
  const sH = Math.max(2, sourceHeight);
  const tW = Math.max(2, targetWidth);
  const tH = Math.max(2, targetHeight);
  const scale = Math.max(0.1, transform.scale || 1);

  const baseScale =
    transform.cropMode === "fill"
      ? Math.max(tW / sW, tH / sH)
      : Math.min(tW / sW, tH / sH);

  const drawWidth = Math.max(2, Math.round((sW * baseScale * scale) / 2) * 2);
  const drawHeight = Math.max(2, Math.round((sH * baseScale * scale) / 2) * 2);
  const offsetX = Math.round((tW - drawWidth) / 2 + (transform.x || 0) * tW);
  const offsetY = Math.round((tH - drawHeight) / 2 + (transform.y || 0) * tH);

  return { drawWidth, drawHeight, offsetX, offsetY };
}

export function getClipDurationMs(clip: Pick<Clip, "sourceInMs" | "sourceOutMs" | "speed">): number {
  const speed = clip.speed > 0 ? clip.speed : 1;
  return Math.max(1, Math.round((clip.sourceOutMs - clip.sourceInMs) / speed));
}

export function getClipTimelineEndMs(clip: Clip): number {
  return clip.timelineStartMs + getClipDurationMs(clip);
}

export function getSequenceDurationMs(sequence: Sequence): number {
  let maxEnd = 0;
  for (const clip of sequence.clips) {
    if (!clip.enabled) continue;
    const end = getClipTimelineEndMs(clip);
    if (end > maxEnd) maxEnd = end;
  }
  return maxEnd;
}

export function getPrimaryVideoTrack(sequence: Sequence): Track {
  const v = sequence.tracks.find((t) => t.kind === "video");
  if (!v) {
    throw new Error(`Sequence ${sequence.id} has no primary video track`);
  }
  return v;
}

export function getTrackClipsSorted(sequence: Sequence, trackId: string): Clip[] {
  return sequence.clips
    .filter((c) => c.trackId === trackId)
    .sort((a, b) => a.timelineStartMs - b.timelineStartMs || a.id.localeCompare(b.id));
}

function cloneDoc(doc: ProjectDocument): ProjectDocument {
  return structuredClone(doc);
}

function shiftMarkersAfter(sequence: Sequence, cutStartMs: number, removedMs: number): void {
  if (removedMs <= 0) return;
  const cutEndMs = cutStartMs + removedMs;
  for (const m of sequence.markers) {
    if (m.timeMs >= cutEndMs) {
      m.timeMs = Math.max(0, m.timeMs - removedMs);
    } else if (m.timeMs > cutStartMs) {
      m.timeMs = cutStartMs;
    }
  }
}

function rippleShiftTrackAfter(sequence: Sequence, trackId: string, afterTimelineMs: number, deltaMs: number): void {
  if (deltaMs === 0) return;
  for (const c of sequence.clips) {
    if (c.trackId === trackId && c.timelineStartMs >= afterTimelineMs) {
      c.timelineStartMs = Math.max(0, c.timelineStartMs + deltaMs);
    }
  }
}

export function computeKeepRangesFromSilences(
  durationMs: number,
  silences: SilenceSpan[],
  options: {
    maxPauseMs?: number;
    padMs?: number;
    minKeepMs?: number;
  } = {}
): Array<{ startMs: number; endMs: number }> {
  const maxPauseMs = options.maxPauseMs ?? 350;
  const padMs = options.padMs ?? 70;
  const minKeepMs = options.minKeepMs ?? 120;

  if (durationMs <= 0) return [];
  const sorted = [...silences]
    .filter((s) => s.endMs > s.startMs)
    .sort((a, b) => a.startMs - b.startMs);

  const cutSpans: Array<{ startMs: number; endMs: number }> = [];
  for (const s of sorted) {
    const dur = s.endMs - s.startMs;
    if (dur <= maxPauseMs) continue;
    // Preserve padMs on each side of speech; trim leading/trailing dead air cleanly to edges
    const cutStart = s.startMs <= 20 ? 0 : Math.min(durationMs, Math.max(0, s.startMs + padMs));
    const cutEnd =
      s.endMs >= durationMs - 20 ? durationMs : Math.min(durationMs, Math.max(0, s.endMs - padMs));
    if (cutEnd - cutStart > 40) {
      cutSpans.push({ startMs: cutStart, endMs: cutEnd });
    }
  }

  // Merge overlapping cuts
  const mergedCuts: Array<{ startMs: number; endMs: number }> = [];
  for (const c of cutSpans) {
    const prev = mergedCuts[mergedCuts.length - 1];
    if (prev && c.startMs <= prev.endMs) {
      prev.endMs = Math.max(prev.endMs, c.endMs);
    } else {
      mergedCuts.push({ ...c });
    }
  }

  // Invert cuts into keep ranges
  const keeps: Array<{ startMs: number; endMs: number }> = [];
  let cursor = 0;
  for (const cut of mergedCuts) {
    if (cut.startMs - cursor >= minKeepMs) {
      keeps.push({ startMs: cursor, endMs: cut.startMs });
    }
    cursor = Math.max(cursor, cut.endMs);
  }
  if (durationMs - cursor >= minKeepMs) {
    keeps.push({ startMs: cursor, endMs: durationMs });
  }
  return keeps;
}

function applySingleOperation(doc: ProjectDocument, sequence: Sequence, op: TimelineOperation): boolean {
  const primaryTrack = getPrimaryVideoTrack(sequence);

  switch (op.type) {
    case "keep_source_ranges": {
      const targetTrackId = op.trackId ?? primaryTrack.id;
      const media = doc.media.find((m) => m.id === op.mediaId);
      const maxDur = media?.durationMs ?? Number.MAX_SAFE_INTEGER;

      // Preserve existing transform/volume from first existing clip of this media if present
      const existing = sequence.clips.find(
        (c) => c.trackId === targetTrackId && c.mediaId === op.mediaId
      );
      const baseTransform = existing?.transform ?? {
        scale: 1,
        x: 0,
        y: 0,
        cropMode: sequence.aspectRatio === "9:16" ? "fill" : "fit",
      };
      const baseVolumeDb = existing?.volumeDb ?? 0;

      // Sort & merge ranges
      const cleaned = op.ranges
        .map((r) => ({
          startMs: Math.max(0, Math.min(maxDur, Math.round(r.startMs))),
          endMs: Math.max(0, Math.min(maxDur, Math.round(r.endMs))),
        }))
        .filter((r) => r.endMs - r.startMs >= MIN_CLIP_DURATION_MS)
        .sort((a, b) => a.startMs - b.startMs);

      const merged: Array<{ startMs: number; endMs: number }> = [];
      for (const r of cleaned) {
        const prev = merged[merged.length - 1];
        if (prev && r.startMs <= prev.endMs) {
          prev.endMs = Math.max(prev.endMs, r.endMs);
        } else {
          merged.push({ ...r });
        }
      }

      // Remove existing clips of this media on targetTrackId
      const otherClips = sequence.clips.filter(
        (c) => !(c.trackId === targetTrackId && c.mediaId === op.mediaId)
      );
      let cursorMs = 0;
      const newClips: Clip[] = merged.map((r) => {
        const clip: Clip = {
          id: makeId("clp"),
          trackId: targetTrackId,
          mediaId: op.mediaId,
          timelineStartMs: cursorMs,
          sourceInMs: r.startMs,
          sourceOutMs: r.endMs,
          speed: 1,
          volumeDb: baseVolumeDb,
          transform: { ...baseTransform },
          enabled: true,
        };
        cursorMs += getClipDurationMs(clip);
        return clip;
      });
      sequence.clips = [...otherClips, ...newClips];
      return true;
    }

    case "cut_source_range": {
      const targetTrackId = op.trackId ?? primaryTrack.id;
      const cutStart = Math.round(op.sourceStartMs);
      const cutEnd = Math.round(op.sourceEndMs);
      if (cutEnd <= cutStart) return false;
      const ripple = op.ripple ?? true;

      let changed = false;
      // Process clips on targetTrackId in timeline order
      const sorted = getTrackClipsSorted(sequence, targetTrackId);
      const otherClips = sequence.clips.filter((c) => c.trackId !== targetTrackId);
      const nextTrackClips: Clip[] = [];
      let cumulativeRippleMs = 0;

      for (const clip of sorted) {
        const shiftedStart = Math.max(0, clip.timelineStartMs - cumulativeRippleMs);
        if (clip.mediaId !== op.mediaId) {
          nextTrackClips.push({ ...clip, timelineStartMs: shiftedStart });
          continue;
        }

        const overlapStart = Math.max(clip.sourceInMs, cutStart);
        const overlapEnd = Math.min(clip.sourceOutMs, cutEnd);
        if (overlapEnd <= overlapStart) {
          nextTrackClips.push({ ...clip, timelineStartMs: shiftedStart });
          continue;
        }

        changed = true;
        const speed = clip.speed > 0 ? clip.speed : 1;
        const origDur = getClipDurationMs(clip);
        const leftDurSource = overlapStart - clip.sourceInMs;
        const rightDurSource = clip.sourceOutMs - overlapEnd;

        const keepLeft = leftDurSource >= MIN_CLIP_DURATION_MS;
        const keepRight = rightDurSource >= MIN_CLIP_DURATION_MS;

        let keptTimelineDur = 0;
        if (keepLeft) {
          const leftClip: Clip = {
            ...clip,
            id: keepRight ? makeId("clp") : clip.id,
            timelineStartMs: shiftedStart,
            sourceOutMs: overlapStart,
          };
          keptTimelineDur += getClipDurationMs(leftClip);
          nextTrackClips.push(leftClip);
        }

        if (keepRight) {
          const removedBeforeRightMs = Math.round((overlapEnd - clip.sourceInMs) / speed);
          const rightTimelineStart = ripple
            ? shiftedStart + keptTimelineDur
            : shiftedStart + removedBeforeRightMs;
          const rightClip: Clip = {
            ...clip,
            id: keepLeft ? makeId("clp") : clip.id,
            timelineStartMs: rightTimelineStart,
            sourceInMs: overlapEnd,
          };
          keptTimelineDur += getClipDurationMs(rightClip);
          nextTrackClips.push(rightClip);
        }

        const removedTimelineMs = Math.max(0, origDur - keptTimelineDur);
        if (ripple && removedTimelineMs > 0) {
          const cutTimelinePos = shiftedStart + Math.round(leftDurSource / speed);
          if (targetTrackId === primaryTrack.id) {
            shiftMarkersAfter(sequence, cutTimelinePos, removedTimelineMs);
          }
          cumulativeRippleMs += removedTimelineMs;
        }
      }

      if (changed) {
        sequence.clips = [...otherClips, ...nextTrackClips];
      }
      return changed;
    }

    case "cut_timeline_range": {
      const targetTrackId = op.trackId ?? primaryTrack.id;
      const cutStart = Math.round(op.startMs);
      const cutEnd = Math.round(op.endMs);
      if (cutEnd <= cutStart) return false;
      const ripple = op.ripple ?? true;
      const removedRangeDur = cutEnd - cutStart;

      const sorted = getTrackClipsSorted(sequence, targetTrackId);
      const otherClips = sequence.clips.filter((c) => c.trackId !== targetTrackId);
      const nextTrackClips: Clip[] = [];
      let changed = false;

      for (const clip of sorted) {
        const clipStart = clip.timelineStartMs;
        const clipEnd = getClipTimelineEndMs(clip);
        const speed = clip.speed > 0 ? clip.speed : 1;

        if (clipEnd <= cutStart) {
          nextTrackClips.push(clip);
          continue;
        }
        if (clipStart >= cutEnd) {
          nextTrackClips.push({
            ...clip,
            timelineStartMs: ripple ? Math.max(0, clipStart - removedRangeDur) : clipStart,
          });
          if (ripple) changed = true;
          continue;
        }

        // Overlaps [cutStart, cutEnd]
        changed = true;
        const overlapStart = Math.max(clipStart, cutStart);
        const overlapEnd = Math.min(clipEnd, cutEnd);

        const leftDurMs = overlapStart - clipStart;
        const rightDurMs = clipEnd - overlapEnd;

        const keepLeft = leftDurMs >= MIN_CLIP_DURATION_MS;
        const keepRight = rightDurMs >= MIN_CLIP_DURATION_MS;

        if (keepLeft) {
          const newSourceOut = clip.sourceInMs + Math.round(leftDurMs * speed);
          nextTrackClips.push({
            ...clip,
            id: keepRight ? makeId("clp") : clip.id,
            timelineStartMs: clipStart,
            sourceOutMs: Math.min(clip.sourceOutMs, newSourceOut),
          });
        }
        if (keepRight) {
          const rightSourceIn = clip.sourceInMs + Math.round((overlapEnd - clipStart) * speed);
          const rightStart = ripple ? Math.max(0, overlapEnd - removedRangeDur) : overlapEnd;
          nextTrackClips.push({
            ...clip,
            id: keepLeft ? makeId("clp") : clip.id,
            timelineStartMs: rightStart,
            sourceInMs: Math.max(clip.sourceInMs, rightSourceIn),
          });
        }
      }

      if (changed) {
        sequence.clips = [...otherClips, ...nextTrackClips];
        if (ripple && targetTrackId === primaryTrack.id) {
          shiftMarkersAfter(sequence, cutStart, removedRangeDur);
        }
      }
      return changed;
    }

    case "split_clip": {
      const idx = sequence.clips.findIndex((c) => c.id === op.clipId);
      if (idx === -1) return false;
      const clip = sequence.clips[idx];
      const clipStart = clip.timelineStartMs;
      const clipEnd = getClipTimelineEndMs(clip);
      const splitAt = Math.round(op.atTimelineMs);

      if (splitAt <= clipStart + MIN_CLIP_DURATION_MS || splitAt >= clipEnd - MIN_CLIP_DURATION_MS) {
        return false;
      }

      const speed = clip.speed > 0 ? clip.speed : 1;
      const splitSourceMs = clip.sourceInMs + Math.round((splitAt - clipStart) * speed);

      const left: Clip = {
        ...clip,
        sourceOutMs: splitSourceMs,
      };
      const right: Clip = {
        ...clip,
        id: makeId("clp"),
        timelineStartMs: splitAt,
        sourceInMs: splitSourceMs,
      };

      sequence.clips.splice(idx, 1, left, right);
      return true;
    }

    case "trim_clip": {
      const clip = sequence.clips.find((c) => c.id === op.clipId);
      if (!clip) return false;
      const oldDur = getClipDurationMs(clip);
      const oldEnd = getClipTimelineEndMs(clip);

      const nextIn = op.sourceInMs !== undefined ? Math.round(op.sourceInMs) : clip.sourceInMs;
      const nextOut = op.sourceOutMs !== undefined ? Math.round(op.sourceOutMs) : clip.sourceOutMs;
      if (nextOut - nextIn < MIN_CLIP_DURATION_MS) return false;

      clip.sourceInMs = nextIn;
      clip.sourceOutMs = nextOut;
      const newDur = getClipDurationMs(clip);
      const deltaMs = newDur - oldDur;

      if (op.ripple && deltaMs !== 0) {
        rippleShiftTrackAfter(sequence, clip.trackId, oldEnd, deltaMs);
        if (clip.trackId === primaryTrack.id && deltaMs < 0) {
          shiftMarkersAfter(sequence, clip.timelineStartMs + newDur, -deltaMs);
        }
      }
      return true;
    }

    case "move_clip": {
      const clip = sequence.clips.find((c) => c.id === op.clipId);
      if (!clip) return false;
      clip.timelineStartMs = Math.max(0, Math.round(op.timelineStartMs));
      if (op.trackId && sequence.tracks.some((t) => t.id === op.trackId)) {
        clip.trackId = op.trackId;
      }
      return true;
    }

    case "delete_clip": {
      const idx = sequence.clips.findIndex((c) => c.id === op.clipId);
      if (idx === -1) return false;
      const clip = sequence.clips[idx];
      const dur = getClipDurationMs(clip);
      const end = getClipTimelineEndMs(clip);
      sequence.clips.splice(idx, 1);

      if (op.ripple) {
        rippleShiftTrackAfter(sequence, clip.trackId, end, -dur);
        if (clip.trackId === primaryTrack.id) {
          shiftMarkersAfter(sequence, clip.timelineStartMs, dur);
        }
      }
      return true;
    }

    case "add_clip": {
      if (!sequence.tracks.some((t) => t.id === op.trackId)) {
        throw new Error(`Track ${op.trackId} not found`);
      }
      if (!doc.media.some((m) => m.id === op.mediaId)) {
        throw new Error(`Media ${op.mediaId} not found`);
      }
      if (op.sourceOutMs - op.sourceInMs < MIN_CLIP_DURATION_MS) return false;
      const clip: Clip = {
        id: makeId("clp"),
        trackId: op.trackId,
        mediaId: op.mediaId,
        timelineStartMs: Math.max(0, Math.round(op.timelineStartMs)),
        sourceInMs: Math.max(0, Math.round(op.sourceInMs)),
        sourceOutMs: Math.round(op.sourceOutMs),
        speed: op.speed ?? 1,
        volumeDb: op.volumeDb ?? 0,
        transform: {
          scale: op.transform?.scale ?? 1,
          x: op.transform?.x ?? 0,
          y: op.transform?.y ?? 0,
          cropMode: op.transform?.cropMode ?? (sequence.aspectRatio === "9:16" ? "fill" : "fit"),
        },
        enabled: true,
        label: op.label,
      };
      sequence.clips.push(clip);
      return true;
    }

    case "set_clip_transform": {
      const clip = sequence.clips.find((c) => c.id === op.clipId);
      if (!clip) return false;
      clip.transform = {
        ...clip.transform,
        ...op.transform,
      };
      return true;
    }

    case "set_clip_audio": {
      const clip = sequence.clips.find((c) => c.id === op.clipId);
      if (!clip) return false;
      if (op.volumeDb !== undefined) clip.volumeDb = op.volumeDb;
      if (op.enabled !== undefined) clip.enabled = op.enabled;
      if (op.speed !== undefined) clip.speed = op.speed;
      return true;
    }

    case "add_marker": {
      const colorMap: Record<Marker["kind"], string> = {
        chapter: "#38bdf8",
        hook: "#f59e0b",
        note: "#a78bfa",
        beat: "#34d399",
      };
      const kind = op.kind ?? "note";
      sequence.markers.push({
        id: makeId("mrk"),
        timeMs: Math.max(0, Math.round(op.timeMs)),
        durationMs: op.durationMs !== undefined ? Math.round(op.durationMs) : undefined,
        label: op.label,
        kind,
        color: op.color ?? colorMap[kind],
      });
      sequence.markers.sort((a, b) => a.timeMs - b.timeMs);
      return true;
    }

    case "remove_marker": {
      const before = sequence.markers.length;
      sequence.markers = sequence.markers.filter((m) => m.id !== op.markerId);
      return sequence.markers.length !== before;
    }

    case "update_track": {
      const track = sequence.tracks.find((t) => t.id === op.trackId);
      if (!track) return false;
      if (op.muted !== undefined) track.muted = op.muted;
      if (op.locked !== undefined) track.locked = op.locked;
      if (op.volumeDb !== undefined) track.volumeDb = op.volumeDb;
      if (op.name !== undefined) track.name = op.name;
      return true;
    }
  }
}

export interface ApplyResult {
  doc: ProjectDocument;
  changed: boolean;
  appliedCount: number;
  durationBeforeMs: number;
  durationAfterMs: number;
}

export function applyOperations(
  doc: ProjectDocument,
  sequenceId: string,
  operations: TimelineOperation[]
): ApplyResult {
  const next = cloneDoc(doc);
  const sequence = next.sequences.find((s) => s.id === sequenceId);
  if (!sequence) {
    throw new Error(`Sequence ${sequenceId} not found`);
  }

  const durationBeforeMs = getSequenceDurationMs(sequence);
  let appliedCount = 0;

  for (const op of operations) {
    if (applySingleOperation(next, sequence, op)) {
      appliedCount++;
    }
  }

  const durationAfterMs = getSequenceDurationMs(sequence);
  const changed = appliedCount > 0;
  if (changed) {
    next.revision += 1;
    next.project.updatedAt = new Date().toISOString();
  }

  return {
    doc: next,
    changed,
    appliedCount,
    durationBeforeMs,
    durationAfterMs,
  };
}
