import {
  Clip,
  ProjectDocument,
  Proposal,
  Sequence,
} from "./schema.js";
import { getClipTimelineEndMs, getPrimaryVideoTrack, getTrackClipsSorted } from "./engine.js";

export interface MappedTimelineSpan {
  clipId: string;
  timelineStartMs: number;
  timelineEndMs: number;
  sourceStartMs: number;
  sourceEndMs: number;
}

export function mapSourceRangeToTimeline(
  sequence: Sequence,
  mediaId: string,
  sourceStartMs: number,
  sourceEndMs: number,
  trackId?: string
): MappedTimelineSpan[] {
  const targetTrackId = trackId ?? getPrimaryVideoTrack(sequence).id;
  const clips = getTrackClipsSorted(sequence, targetTrackId);
  const spans: MappedTimelineSpan[] = [];

  for (const clip of clips) {
    if (!clip.enabled || clip.mediaId !== mediaId) continue;
    const overlapStart = Math.max(clip.sourceInMs, sourceStartMs);
    const overlapEnd = Math.min(clip.sourceOutMs, sourceEndMs);
    if (overlapEnd <= overlapStart) continue;

    const speed = clip.speed > 0 ? clip.speed : 1;
    const timelineStartMs = clip.timelineStartMs + Math.round((overlapStart - clip.sourceInMs) / speed);
    const timelineEndMs = clip.timelineStartMs + Math.round((overlapEnd - clip.sourceInMs) / speed);

    spans.push({
      clipId: clip.id,
      timelineStartMs,
      timelineEndMs,
      sourceStartMs: overlapStart,
      sourceEndMs: overlapEnd,
    });
  }

  return spans;
}

export function mapTimelineToSource(
  sequence: Sequence,
  timelineMs: number,
  trackKind: "video" | "broll" | "audio" = "video"
): { clip: Clip; sourceMs: number } | null {
  const tracks = sequence.tracks.filter((t) => t.kind === trackKind && !t.muted);
  for (const track of tracks) {
    const clips = getTrackClipsSorted(sequence, track.id);
    for (const clip of clips) {
      if (!clip.enabled) continue;
      const start = clip.timelineStartMs;
      const end = getClipTimelineEndMs(clip);
      if (timelineMs >= start && timelineMs < end) {
        const speed = clip.speed > 0 ? clip.speed : 1;
        const sourceMs = clip.sourceInMs + Math.round((timelineMs - start) * speed);
        return { clip, sourceMs: Math.min(clip.sourceOutMs, Math.max(clip.sourceInMs, sourceMs)) };
      }
    }
  }
  return null;
}

export interface SequenceTranscriptWordItem {
  kind: "word";
  id: string;
  text: string;
  clipId: string;
  mediaId: string;
  sourceStartMs: number;
  sourceEndMs: number;
  timelineStartMs: number;
  timelineEndMs: number;
  confidence?: number;
  pendingProposalIds: string[];
}

export interface SequenceTranscriptSilenceItem {
  kind: "silence";
  id: string;
  clipId: string;
  mediaId: string;
  sourceStartMs: number;
  sourceEndMs: number;
  timelineStartMs: number;
  timelineEndMs: number;
  durationMs: number;
  pendingProposalIds: string[];
}

export type SequenceTranscriptItem = SequenceTranscriptWordItem | SequenceTranscriptSilenceItem;

export interface SequenceTranscriptResult {
  sequenceId: string;
  items: SequenceTranscriptItem[];
  wordCount: number;
  totalDurationMs: number;
  formattedText: string;
}

export function formatTimecode(ms: number): string {
  const safe = Math.max(0, Math.round(ms));
  const totalSec = Math.floor(safe / 1000);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  const hundredths = Math.floor((safe % 1000) / 10);
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}.${String(hundredths).padStart(2, "0")}`;
}

function findOverlappingPendingProposals(
  proposals: Proposal[],
  mediaId: string,
  sourceStartMs: number,
  sourceEndMs: number
): string[] {
  const ids: string[] = [];
  for (const p of proposals) {
    if (p.status !== "pending" || p.mediaId !== mediaId) continue;
    if (Math.min(p.sourceEndMs, sourceEndMs) > Math.max(p.sourceStartMs, sourceStartMs)) {
      ids.push(p.id);
    }
  }
  return ids;
}

export function buildSequenceTranscript(
  doc: ProjectDocument,
  sequenceId: string,
  options: { minSilenceGapMs?: number } = {}
): SequenceTranscriptResult {
  const minSilenceGapMs = options.minSilenceGapMs ?? 350;
  const sequence = doc.sequences.find((s) => s.id === sequenceId);
  if (!sequence) {
    throw new Error(`Sequence ${sequenceId} not found`);
  }

  const primaryTrack = getPrimaryVideoTrack(sequence);
  const clips = getTrackClipsSorted(sequence, primaryTrack.id).filter((c) => c.enabled);
  const items: SequenceTranscriptItem[] = [];
  let wordCount = 0;

  for (const clip of clips) {
    const media = doc.media.find((m) => m.id === clip.mediaId);
    const transcript = media?.transcriptId ? doc.transcripts[media.transcriptId] : undefined;
    if (!transcript) continue;

    const speed = clip.speed > 0 ? clip.speed : 1;
    const clipWords = transcript.words.filter((w) => {
      const mid = (w.startMs + w.endMs) / 2;
      return mid >= clip.sourceInMs && mid <= clip.sourceOutMs;
    });

    let prevSourceEnd = clip.sourceInMs;
    let silenceIdx = 0;

    for (const w of clipWords) {
      const clampedStart = Math.max(clip.sourceInMs, w.startMs);
      const clampedEnd = Math.min(clip.sourceOutMs, Math.max(clampedStart + 10, w.endMs));

      // Check leading/internal silence gap
      const gapSourceMs = clampedStart - prevSourceEnd;
      const gapTimelineMs = Math.round(gapSourceMs / speed);
      if (gapTimelineMs >= minSilenceGapMs) {
        const tStart = clip.timelineStartMs + Math.round((prevSourceEnd - clip.sourceInMs) / speed);
        const tEnd = clip.timelineStartMs + Math.round((clampedStart - clip.sourceInMs) / speed);
        items.push({
          kind: "silence",
          id: `sil_${clip.id}_${silenceIdx++}`,
          clipId: clip.id,
          mediaId: clip.mediaId,
          sourceStartMs: prevSourceEnd,
          sourceEndMs: clampedStart,
          timelineStartMs: tStart,
          timelineEndMs: tEnd,
          durationMs: tEnd - tStart,
          pendingProposalIds: findOverlappingPendingProposals(
            sequence.proposals,
            clip.mediaId,
            prevSourceEnd,
            clampedStart
          ),
        });
      }

      const tStart = clip.timelineStartMs + Math.round((clampedStart - clip.sourceInMs) / speed);
      const tEnd = clip.timelineStartMs + Math.round((clampedEnd - clip.sourceInMs) / speed);

      items.push({
        kind: "word",
        id: `${clip.id}_${w.id}`,
        text: w.text,
        clipId: clip.id,
        mediaId: clip.mediaId,
        sourceStartMs: clampedStart,
        sourceEndMs: clampedEnd,
        timelineStartMs: tStart,
        timelineEndMs: Math.max(tStart + 10, tEnd),
        confidence: w.confidence,
        pendingProposalIds: findOverlappingPendingProposals(
          sequence.proposals,
          clip.mediaId,
          clampedStart,
          clampedEnd
        ),
      });
      wordCount++;
      prevSourceEnd = Math.max(prevSourceEnd, clampedEnd);
    }

    // Trailing silence inside clip
    const trailGapSource = clip.sourceOutMs - prevSourceEnd;
    const trailGapTimeline = Math.round(trailGapSource / speed);
    if (trailGapTimeline >= minSilenceGapMs) {
      const tStart = clip.timelineStartMs + Math.round((prevSourceEnd - clip.sourceInMs) / speed);
      const tEnd = getClipTimelineEndMs(clip);
      items.push({
        kind: "silence",
        id: `sil_${clip.id}_trail`,
        clipId: clip.id,
        mediaId: clip.mediaId,
        sourceStartMs: prevSourceEnd,
        sourceEndMs: clip.sourceOutMs,
        timelineStartMs: tStart,
        timelineEndMs: tEnd,
        durationMs: tEnd - tStart,
        pendingProposalIds: findOverlappingPendingProposals(
          sequence.proposals,
          clip.mediaId,
          prevSourceEnd,
          clip.sourceOutMs
        ),
      });
    }
  }

  // Build compact LLM-friendly timestamped lines (new line every ~12 words or after a silence)
  const lines: string[] = [];
  let curLine: string[] = [];
  let lineStart: string | null = null;
  let lineSourceStart: number | null = null;
  let wordsInLine = 0;

  const flushLine = () => {
    if (curLine.length > 0 && lineStart) {
      lines.push(`[t=${lineStart} | src=${lineSourceStart}ms] ${curLine.join(" ")}`);
      curLine = [];
      lineStart = null;
      lineSourceStart = null;
      wordsInLine = 0;
    }
  };

  for (const item of items) {
    if (item.kind === "silence") {
      flushLine();
      lines.push(
        `[SILENCE ${(item.durationMs / 1000).toFixed(2)}s | t=${formatTimecode(item.timelineStartMs)}-${formatTimecode(item.timelineEndMs)} | src=${item.sourceStartMs}-${item.sourceEndMs}ms | media=${item.mediaId}]`
      );
      continue;
    }
    if (!lineStart) {
      lineStart = formatTimecode(item.timelineStartMs);
      lineSourceStart = item.sourceStartMs;
    }
    curLine.push(item.text);
    wordsInLine++;
    if (wordsInLine >= 12 || /[.!?]$/.test(item.text)) {
      flushLine();
    }
  }
  flushLine();

  const totalDurationMs =
    clips.length > 0 ? getClipTimelineEndMs(clips[clips.length - 1]) : 0;

  return {
    sequenceId,
    items,
    wordCount,
    totalDurationMs,
    formattedText: lines.join("\n"),
  };
}
