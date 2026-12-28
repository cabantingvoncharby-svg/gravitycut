---
name: gravitycut-librosa
description: >-
  Librosa audio analysis skill for GravityCut (https://github.com/librosa/librosa).
  Use to detect music BPM and exact beat timestamps, locate transient onsets,
  find high-energy vocal emphasis moments for punch-in zooms or hook clips, and
  automatically drop beat/emphasis markers onto a GravityCut sequence timeline.
---

# GravityCut × Librosa Skill

Upstream project: https://github.com/librosa/librosa

Load `gravitycut-contract` first.

## Available MCP Tool: `media_analyze_audio`

GravityCut includes a built-in Python Librosa worker (`workers/audio/analyze.py`) exposed directly through the `media_analyze_audio` MCP tool. It decodes audio at `22050 Hz` via FFmpeg and computes:

- **`bpm` & `beatsMs[]`:** Tempo and musical beat timestamps (`librosa.beat.beat_track`).
- **`onsetsMs[]`:** Sharp acoustic transient timestamps (`librosa.onset.onset_detect` with backtracking).
- **`emphasisMoments[]`:** Top-K vocal/RMS energy peaks (`librosa.feature.rms`), spaced by `minEmphasisGapSec` (default `2.0s`), with normalized `0..1` energy scores.
- **Auto Timeline Markers:** Pass `applyMarkersToSequenceId` + `markerMode: "emphasis" | "beats"` to automatically drop `beat` markers mapped onto the live timeline (honoring any existing cuts/ripples!).

## Playbook Workflows

### 1. Dynamic Punch-In Zooms on Vocal Emphasis (Talking-Head)
1. Call `media_analyze_audio({ mediaId, markerMode: "emphasis", topKEmphasis: 10, minEmphasisGapSec: 4.0, applyMarkersToSequenceId: activeSequenceId })`.
2. Inspect the returned `emphasisMoments` and cross-check against `transcript_get` to confirm those spikes fall on punchy statements or key takeaways.
3. For each selected beat, split the clip (`split_clip`) slightly before/after the statement and apply a subtle punch-in zoom (`set_clip_transform({ clipId, transform: { scale: 1.14 } })`) in one atomic `timeline_apply_ops` batch.

### 2. Beat-Synced B-Roll & Shorts Cutting (Music Bed)
1. Import a background music track (`project_import_media`) and place it on `trk_a2` (`A2 Music / SFX`).
2. Call `media_analyze_audio({ mediaId: musicMediaId, markerMode: "beats", maxMarkers: 32, applyMarkersToSequenceId: activeSequenceId })`.
3. Snap B-roll clip starts (`add_clip` on `trk_v2`) or fast montage cuts to the exact `beatsMs` timestamps for tight, rhythmic edits.

### 3. Finding High-Energy 9:16 Short Candidates
- Combine `emphasisMoments` (highest vocal energy) with `transcript_get` to pinpoint the most energetic 25–55s story beat, then spin it off into a `4K 60 fps` `9:16` Short via `sequence_create`.
