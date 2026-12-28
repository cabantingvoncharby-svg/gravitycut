---
name: gravitycut-contract
description: >-
  Canonical MCP Skill Contract for GravityCut (local AI talking-head video editor).
  Load this skill whenever running any creator style/pacing playbook or editing a
  video inside GravityCut so you use the exact MCP tools, coordinate systems,
  source-anchored proposals, and safe co-editing conventions.
---

# GravityCut MCP Skill Contract

GravityCut runs a local web NLE at `http://127.0.0.1:43110` synced live over WebSocket with Antigravity via the `gravitycut` MCP server. Any creator playbook skill you write controls the editor cleanly through this contract—no raw FFmpeg commands or brittle JSON file edits needed.

## Core Coordinate Rules

1. **Two Clocks — Never Mix Them Up:**
   - **Source time (`sourceStartMs`, `sourceEndMs`):** Immutable timestamps inside the original media file. Use these for `cut_source_range`, `keep_source_ranges`, and **all `proposals_create` items** so user ripples never invalidate pending proposals.
   - **Timeline time (`timelineMs`, `startMs`, `endMs`):** Live positions on the active sequence. Use these for `cut_timeline_range`, `split_clip`, `add_marker`, `player_seek`, `inspect_frame`, and `sequence_create` spin-offs.
   - `transcript_get` gives you **both** on every line (`[t=MM:SS.cc | src=1234ms]`).

2. **Standard Track IDs:**
   - `trk_v1` — Primary A-Roll video + dialogue storyline (ripple edits shift downstream clips and markers cleanly).
   - `trk_v2` — B-Roll video overlays.
   - `trk_a1` — Dialogue audio lane.
   - `trk_a2` — Music / SFX lane.

3. **Standard Editorial Loop:**
   1. `project_get_state` → get `activeSequenceId`, `revision`, `media`, `sequences`.
   2. `snapshot_create` → checkpoint before major passes.
   3. `media_transcribe` (if `!hasTranscript`) + `media_detect_silences`.
   4. `transcript_get` → inspect the live spoken words and `[SILENCE]` gaps.
   5. Apply deterministic passes via `timeline_apply_ops` (with `baseRevision` and descriptive `label`).
   6. Stage subjective spoken cuts (stutters, false starts, duplicate takes) via `proposals_create` with clear `reason` + `transcriptExcerpt`.
   7. Call `player_seek` to point the user's open browser UI at the first proposal or key beat.
   8. When spinning off `9:16` Shorts via `sequence_create`, verify framing with `inspect_frame` and adjust `set_clip_transform` (`cropMode: "fill"`, `scale`, `x`, `y`) if the speaker is off-center.

## Reference Guides

- Full MCP tool parameter catalog: [mcp-tools.md](./references/mcp-tools.md)
- How to author your own Creator Style & Pacing Playbook skills: [playbook-authoring.md](./references/playbook-authoring.md)
