---
name: starter-talking-head-playbook
description: >-
  Starter creator style and pacing playbook for GravityCut. Tightens dead air
  live, stages retake/mistake cuts as reviewable proposals, marks hooks and
  chapters, and optionally spins off a visually verified 9:16 vertical Short.
  Use when asked to run the starter GravityCut edit or clone as a template for
  a custom channel playbook.
---

# Starter Talking-Head Pacing Playbook

First load `gravitycut-contract` for tool rules and coordinate conventions.

## Step 1: Checkpoint & Analyze
1. Call `project_get_state`. If no media is loaded and the user provided a file path, import it via `project_import_media`.
2. Call `snapshot_create({ label: "Before starter playbook pass" })`.
3. For the primary A-Roll media:
   - If `hasTranscript` is false, run `media_transcribe({ mediaId, provider: "faster-whisper", model: "small", wait: true })`.
   - Run `media_detect_silences({ mediaId, noiseDb: -35, minDurationSec: 0.42, maxPauseMs: 340, padMs: 70, applyToSequenceId: activeSequenceId })` to tighten dead air cleanly in one undoable batch.

## Step 2: Review Transcript for Mistakes & Retakes (Proposals Only)
1. Call `transcript_get({ sequenceId: activeSequenceId, includeWords: true })`.
2. Scan carefully for:
   - **Retakes:** Speaker starts a sentence, stops, and re-delivers the same line cleaner. Propose cutting the abandoned take (`kind: "cut_retake"`).
   - **Mistakes / Stutters:** Obvious verbal flubs, false starts, or "wait / let me say that again" self-corrections (`kind: "cut_mistake"`).
   - **Dead Tangents:** Long filler ramblings that stall momentum (`kind: "cut_tangent"`).
3. Submit all spoken-word cuts in one batch via `proposals_create` using exact `mediaId`, `sourceStartMs`, and `sourceEndMs` (add ~40ms safety buffer so adjacent kept words aren't clipped). Include the exact `transcriptExcerpt` and a short human reason.

## Step 3: Structure Markers
1. Re-read `project_get_state` for the latest `revision`.
2. Drop `hook` markers on the strongest curiosity/payoff lines and `chapter` markers on topic transitions in one `timeline_apply_ops` batch.

## Step 4: Hand Off to the User in the Live UI
1. Call `player_seek` to jump the GravityCut browser playhead to the first pending proposal (or the opening hook).
2. Report:
   - How many seconds of dead air were removed.
   - How many retake/mistake proposals are waiting in the **Proposals** panel at `http://127.0.0.1:43110`.
   - Ask if they want to review in the UI, tweak pacing, or spin off a `9:16` vertical Short from any marked beat.

## Optional Step 5: Spin Off & Verify a 9:16 Short (When Requested)
1. Call `sequence_create({ name: "Short 9:16", aspectRatio: "9:16", sourceSequenceId, startMs, endMs })`.
2. Call `inspect_frame` at `timelineMs = 500` and halfway through the sequence.
3. If the speaker is off-center, adjust `set_clip_transform` (`cropMode: "fill"`, `x`, `y`, `scale`) and verify again with `inspect_frame` before running `render_export`.
