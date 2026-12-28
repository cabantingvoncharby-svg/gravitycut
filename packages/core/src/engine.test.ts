import { describe, it, expect } from "vitest";
import {
  createEmptyProject,
  applyOperations,
  computeKeepRangesFromSilences,
  createProposals,
  resolveProposalsBatch,
  buildSequenceTranscript,
  mapSourceRangeToTimeline,
  createSequence,
  getSequenceDurationMs,
} from "./index.js";

function makeSeededProject() {
  const doc = createEmptyProject("Test Episode", "16:9");
  doc.media.push({
    id: "med_1",
    kind: "video",
    name: "raw.mp4",
    sourcePath: "C:/video/raw.mp4",
    durationMs: 20000,
    width: 1920,
    height: 1080,
    fps: 30,
    hasAudio: true,
    hasVideo: true,
    status: "ready",
    transcriptId: "tr_1",
  });
  doc.transcripts["tr_1"] = {
    id: "tr_1",
    mediaId: "med_1",
    provider: "faster-whisper",
    model: "small",
    language: "en",
    createdAt: new Date().toISOString(),
    words: [
      { id: "w1", text: "Hello", startMs: 1000, endMs: 1400, confidence: 0.99 },
      { id: "w2", text: "um", startMs: 2000, endMs: 2400, confidence: 0.91 },
      { id: "w3", text: "wait", startMs: 2450, endMs: 2900, confidence: 0.95 },
      { id: "w4", text: "Hello", startMs: 5000, endMs: 5400, confidence: 0.99 },
      { id: "w5", text: "everyone", startMs: 5450, endMs: 6100, confidence: 0.98 },
      { id: "w6", text: "today", startMs: 10000, endMs: 10500, confidence: 0.97 },
      { id: "w7", text: "we", startMs: 10550, endMs: 10800, confidence: 0.99 },
      { id: "w8", text: "build", startMs: 10850, endMs: 11300, confidence: 0.99 },
    ],
    silences: [
      { startMs: 0, endMs: 950, avgDb: -50 },
      { startMs: 6200, endMs: 9900, avgDb: -52 },
      { startMs: 11400, endMs: 20000, avgDb: -55 },
    ],
  };

  const res = applyOperations(doc, "seq_main", [
    {
      type: "add_clip",
      trackId: "trk_v1",
      mediaId: "med_1",
      timelineStartMs: 0,
      sourceInMs: 0,
      sourceOutMs: 20000,
    },
  ]);
  return res.doc;
}

describe("@gravitycut/core timeline engine", () => {
  it("computes silence-tightened keep ranges with breathing room padding", () => {
    const keeps = computeKeepRangesFromSilences(
      20000,
      [
        { startMs: 0, endMs: 1000 },
        { startMs: 6000, endMs: 10000 },
      ],
      { maxPauseMs: 350, padMs: 100, minKeepMs: 100 }
    );
    expect(keeps).toEqual([
      { startMs: 900, endMs: 6100 },
      { startMs: 9900, endMs: 20000 },
    ]);
  });

  it("keeps source-anchored proposals accurate even when accepted out of order after earlier ripple cuts", () => {
    let doc = makeSeededProject();

    // Create two proposals anchored in source media time
    const created = createProposals(doc, "seq_main", {
      createdBy: "skill:test",
      proposals: [
        {
          kind: "cut_retake",
          mediaId: "med_1",
          sourceStartMs: 1000,
          sourceEndMs: 3000,
          reason: "False start",
          transcriptExcerpt: "Hello um wait",
        },
        {
          kind: "cut_silence",
          mediaId: "med_1",
          sourceStartMs: 6200,
          sourceEndMs: 9800,
          reason: "Long pause",
        },
      ],
    });
    doc = created.doc;
    const [p1, p2] = created.created;

    // Accept p1 FIRST (removes 2000ms from timeline, rippling everything left!)
    const r1 = resolveProposalsBatch(doc, "seq_main", [p1.id], "accepted");
    doc = r1.doc;
    expect(getSequenceDurationMs(doc.sequences[0])).toBe(18000);

    // p2 should STILL map cleanly to its new timeline coordinates (6200-2000=4200 .. 9800-2000=7800)
    const p2Mapped = mapSourceRangeToTimeline(
      doc.sequences[0],
      p2.mediaId,
      p2.sourceStartMs,
      p2.sourceEndMs
    );
    expect(p2Mapped).toHaveLength(1);
    expect(p2Mapped[0].timelineStartMs).toBe(4200);
    expect(p2Mapped[0].timelineEndMs).toBe(7800);

    // Accept p2 SECOND (removes 3600ms -> 14400ms total)
    const r2 = resolveProposalsBatch(doc, "seq_main", [p2.id], "accepted");
    doc = r2.doc;
    expect(getSequenceDurationMs(doc.sequences[0])).toBe(14400);

    // Verify transcript reflects remaining spoken words re-timed accurately
    const tr = buildSequenceTranscript(doc, "seq_main", { minSilenceGapMs: 300 });
    const spokenWords = tr.items.filter((i) => i.kind === "word").map((i) => i.text);
    expect(spokenWords).toEqual(["Hello", "everyone", "today", "we", "build"]);
  });

  it("supports timeline range ripple-cutting and shifts markers cleanly", () => {
    let doc = makeSeededProject();
    doc = applyOperations(doc, "seq_main", [
      { type: "add_marker", timeMs: 10000, label: "Topic 2", kind: "chapter" },
    ]).doc;

    const cutRes = applyOperations(doc, "seq_main", [
      { type: "cut_timeline_range", startMs: 2000, endMs: 5000, ripple: true },
    ]);
    doc = cutRes.doc;
    expect(getSequenceDurationMs(doc.sequences[0])).toBe(17000);
    expect(doc.sequences[0].markers[0].timeMs).toBe(7000);
  });

  it("spins off a 9:16 vertical sequence from a 16:9 time window preserving cuts and fill cropMode", () => {
    let doc = makeSeededProject();
    // Cut 2000ms out of the middle first
    doc = applyOperations(doc, "seq_main", [
      { type: "cut_source_range", mediaId: "med_1", sourceStartMs: 2000, sourceEndMs: 4000, ripple: true },
    ]).doc;

    const spun = createSequence(doc, {
      name: "Short Hook #1",
      aspectRatio: "9:16",
      sourceSequenceId: "seq_main",
      startMs: 1000,
      endMs: 9000,
    });

    expect(spun.sequence.aspectRatio).toBe("9:16");
    expect(spun.sequence.width).toBe(1080);
    expect(spun.sequence.height).toBe(1920);
    expect(getSequenceDurationMs(spun.sequence)).toBe(8000);
    expect(spun.sequence.clips.length).toBe(2);
    expect(spun.sequence.clips[0].transform.cropMode).toBe("fill");
    expect(spun.doc.project.activeSequenceId).toBe(spun.sequence.id);
  });
});
