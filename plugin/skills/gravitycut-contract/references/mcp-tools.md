# GravityCut MCP Tools Reference

## Project & Sequences
- `project_get_state()` — Returns `editorUrl`, `revision`, `activeSequenceId`, `media[]`, `sequences[]`, `undo`, `recentJobs`.
- `project_open_or_create({ dirPath, name?, aspectRatio? })` — Open or initialize a project folder.
- `project_import_media({ filePath, addToTimeline?, trackId? })` — Zero-copy import of a local file; starts 720p proxy + waveform peak generation.
- `sequence_create({ name, aspectRatio, resolution?: "1080p"|"4k", fps?: 24|30|60, sourceSequenceId?, startMs?, endMs?, mediaId?, switchActive? })` — Create a `16:9`, `9:16`, or `1:1` sequence at 1080p or 4K UHD and 24/30/60 fps (can slice a window from an existing sequence and auto-set `cropMode: "fill"` for `9:16`).
- `sequence_switch({ sequenceId })` — Switch active sequence in the live UI.

## Speech, Audio Analysis & Visual QA
- `media_transcribe({ mediaId, provider?: "faster-whisper"|"openai-whisper"|"srt"|"json"|"gemini", model?: "small", language?: "auto", inputPath?, wait?: true })`
- `media_detect_silences({ mediaId, noiseDb?: -35, minDurationSec?: 0.4, maxPauseMs?: 350, padMs?: 70, applyToSequenceId? })`
- `media_analyze_audio({ mediaId, minEmphasisGapSec?: 2.0, topKEmphasis?: 12, applyMarkersToSequenceId?, markerMode?: "emphasis"|"beats", maxMarkers?: 24 })` — Librosa BPM, beats, onsets & vocal emphasis energy peaks.
- `media_ffmpeg_process({ mediaId, preset?: "loudnorm"|"voice_clean"|"upscale_4k"|"custom", videoFilter?, audioFilter?, fps?, fileName?, importResult?: true })` — FFmpeg audio mastering / custom filter pass.
- `transcript_get({ sequenceId, minSilenceGapMs?: 350, includeWords?: false })`
- `inspect_frame({ sequenceId, timelineMs })` — Returns framed PNG file path + embedded image so you can inspect framing visually.

## Timeline Mutations (Atomic & Undoable)
- `timeline_apply_ops({ sequenceId, baseRevision?, label, actor?, operations })`
  - `keep_source_ranges`: `{ type, mediaId, trackId?, ranges: [{ startMs, endMs }] }`
  - `cut_source_range`: `{ type, mediaId, sourceStartMs, sourceEndMs, trackId?, ripple?: true }`
  - `cut_timeline_range`: `{ type, startMs, endMs, trackId?, ripple?: true }`
  - `split_clip`: `{ type, clipId, atTimelineMs }`
  - `trim_clip`: `{ type, clipId, sourceInMs?, sourceOutMs?, ripple?: true }`
  - `move_clip`: `{ type, clipId, timelineStartMs, trackId? }`
  - `delete_clip`: `{ type, clipId, ripple?: true }`
  - `add_clip`: `{ type, trackId, mediaId, timelineStartMs, sourceInMs, sourceOutMs, speed?, volumeDb?, transform?, label? }`
  - `set_clip_transform`: `{ type, clipId, transform: { scale?, x?, y?, cropMode?: "fit"|"fill" } }`
  - `set_clip_audio`: `{ type, clipId, volumeDb?, enabled?, speed? }`
  - `add_marker`: `{ type, timeMs, durationMs?, label, kind?: "chapter"|"hook"|"note"|"beat", color? }`
  - `remove_marker`: `{ type, markerId }`
  - `update_track`: `{ type, trackId, muted?, locked?, volumeDb?, name? }`
- `timeline_undo()`, `timeline_redo()`
- `snapshot_create({ label })`, `snapshot_restore({ snapshotId })`

## Proposals (Human Review Queue)
- `proposals_create({ sequenceId, createdBy, batchId?, proposals: [{ kind, mediaId, sourceStartMs, sourceEndMs, reason, transcriptExcerpt?, action? }] })`
- `proposals_list({ sequenceId, status? })`
- `proposals_resolve({ sequenceId, proposalIds, decision: "accepted"|"rejected" })`

## Playback & Export
- `player_seek({ timeMs, sequenceId?, play?: false })`
- `render_preview_clip({ sequenceId, startMs, endMs, fileName? })`
- `render_export({ sequenceId, outputPath?, fileName?, resolution?: "sequence"|"1080p"|"4k", fps?: 24|30|60, quality?: "preview"|"high"|"master", wait?: true })`
