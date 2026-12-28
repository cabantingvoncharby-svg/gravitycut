---
name: gravitycut-hyperframes
description: >-
  HyperFrames motion-graphics bridge for GravityCut
  (https://github.com/heygen-com/hyperframes). Use when adding animated HTML/GSAP
  overlays, lower thirds, callout cards, title sequences, or visual explainer
  beats built with HyperFrames onto GravityCut's V2 B-Roll track at exact
  transcript timestamps—including 1080p and 4K 60 fps exports.
---

# GravityCut × HyperFrames Skill

Upstream project: https://github.com/heygen-com/hyperframes

Load `gravitycut-contract` first. When authoring the HTML/GSAP composition itself, also load your installed `hyperframes`, `hyperframes-cli`, `gsap`, or `hyperframes-video-beats` skills.

## Why Pair HyperFrames with GravityCut?

- **GravityCut** owns your talking-head timeline, word-level transcript, ripple cuts, silence tightening, proposals, `16:9` / `9:16` reframing, and final 4K 60 fps FFmpeg master export.
- **HyperFrames** renders code-driven HTML/CSS/GSAP motion graphics (lower thirds, stat callouts, glassmorphic cards, kinetic intros, full-screen explainer beats) to crisp video files.
- GravityCut's `V2 B-Roll` track (`trk_v2`) preserves alpha channels (`rgba` → `overlay:format=auto`) during FFmpeg export, so **transparent HyperFrames overlays composite cleanly directly over your talking-head `V1` footage**!

## End-to-End Overlay Workflow

1. **Find Exact Beat Timestamps in GravityCut:**
   - Call `project_get_state` to get the active `sequenceId`, dimensions (`1920×1080` or `3840×2160` / `2160×3840`), and `fps` (`30` or `60`).
   - Call `transcript_get({ sequenceId, includeWords: true })` to find the exact `timelineStartMs` and `timelineEndMs` of the spoken phrase you want to punctuate.
2. **Author & Render the HyperFrames Beat:**
   - Match the HyperFrames composition's canvas width, height, and fps (`30` or `60`) to the target GravityCut sequence (or `3840×2160` / `2160×3840` when exporting 4K!).
   - For floating lower thirds / callout overlays over the speaker, render with a transparent background (`webm` VP9 alpha or `mov` ProRes 4444).
   - For full-screen takeover B-roll cards, render standard H.264 MP4.
   - Render via `npx hyperframes render` into the project's `media/` folder.
3. **Import & Place onto `trk_v2` (V2 B-Roll):**
   - Call `project_import_media({ filePath: "<rendered_overlay_path>", addToTimeline: false })` → receive `overlayMediaId` and `durationMs`.
   - Call `timeline_apply_ops` with `baseRevision`:
     ```json
     {
       "type": "add_clip",
       "trackId": "trk_v2",
       "mediaId": "<overlayMediaId>",
       "timelineStartMs": 14200,
       "sourceInMs": 0,
       "sourceOutMs": 3500,
       "label": "HF: Lower Third — Key Stat"
     }
     ```
4. **Visually Verify Before Export:**
   - Call `inspect_frame({ sequenceId, timelineMs: 15500 })` (mid-overlay) to verify the graphic sits cleanly inside the frame and doesn't cover the speaker's face or 9:16 safe zones.
   - Export at 1080p or 4K 60 fps with `render_export`.
