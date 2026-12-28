# GravityCut Co-Editing Rules

When editing videos through the `gravitycut` MCP server:

1. **Inspect State First:** Always call `project_get_state` before mutating a sequence so you have the active `sequenceId`, `mediaId`, and current `revision`.
2. **Respect Optimistic Concurrency:** Pass `baseRevision` on `timeline_apply_ops`. If a `REVISION_CONFLICT` occurs (because the user edited manually in the browser UI), call `project_get_state` again and adapt to their latest edit—never overwrite their manual work blindly.
3. **Batch Related Edits Atomically:** Group related cuts, trims, or markers into a single `timeline_apply_ops` call with a clear `label` so the user can undo the entire AI pass with one `Ctrl+Z`.
4. **Live Apply vs Proposals:**
   - Use **live apply** (`timeline_apply_ops` / `media_detect_silences(applyToSequenceId=...)`) for deterministic passes like tightening dead air, placing markers, or spinning off a new `9:16` sequence.
   - Use **proposals** (`proposals_create`) for subjective spoken-word cuts (stutters, retakes, tangents, editorial trims) unless the user explicitly asked for auto-apply. Always anchor proposals to exact `mediaId` + `sourceStartMs` + `sourceEndMs` from `transcript_get`.
5. **Visual QA Before Exporting Reframes:** Whenever you create or reframe a `9:16` clip from `16:9` footage, inspect at least one frame with `inspect_frame` to confirm the subject is well framed before exporting.
6. **Show the User:** After staging proposals or jumping to a key moment, call `player_seek` so the open GravityCut browser UI (`http://127.0.0.1:43110`) immediately jumps there.
