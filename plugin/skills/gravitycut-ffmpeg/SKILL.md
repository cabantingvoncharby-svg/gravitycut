---
name: gravitycut-ffmpeg
description: >-
  FFmpeg power-user skill for GravityCut (https://github.com/FFmpeg/FFmpeg).
  Use for 4K UHD (3840x2160 / 2160x3840) and 60 fps mastering exports, EBU R128
  loudness normalization, voice cleanup (highpass + denoise), custom FFmpeg
  video/audio filter chains, and importing processed clips back into GravityCut.
---

# GravityCut × FFmpeg Skill

Upstream project: https://github.com/FFmpeg/FFmpeg

Load `gravitycut-contract` first for timeline coordinates and revision safety.

## 1. 4K UHD & 60 fps Master Export

GravityCut's `render_export` compiles your entire multi-track sequence (`V1` A-Roll, alpha-preserving `V2` B-Roll/overlays, `A1`/`A2` audio) into an FFmpeg filtergraph using `-/filter_complex` (FFmpeg 8/9+ safe, zero CLI length limit).

- **4K 60 fps YouTube Master (16:9 — 3840×2160):**
  ```json
  render_export({
    "sequenceId": "seq_main",
    "resolution": "4k",
    "fps": 60,
    "quality": "master",
    "fileName": "episode_4k60.mp4"
  })
  ```
- **4K 60 fps Vertical Short / Reel (9:16 — 2160×3840):**
  ```json
  render_export({
    "sequenceId": "seq_short",
    "resolution": "4k",
    "fps": 60,
    "quality": "master",
    "fileName": "short_4k60.mp4"
  })
  ```
- Quality tiers:
  - `preview`: `libx264 -preset ultrafast -crf 25`, AAC `128k` (fast QA slices).
  - `high`: `libx264 -preset veryfast -crf 18`, AAC `192k` (balanced daily driver).
  - `master`: `libx264 -preset medium -crf 15 -profile:v high -level:v 5.2`, AAC `320k` (archival 4K 60 fps upload master).

## 2. Audio Mastering & Custom Filter Passes (`media_ffmpeg_process`)

Use `media_ffmpeg_process` to pre-process a raw talking-head or music file and automatically import the clean result back into GravityCut:

- **Broadcast Loudness (`preset: "loudnorm"`):** Applies `loudnorm=I=-14:TP=-1.5:LRA=11` (YouTube / Reels target `-14 LUFS`).
- **Talking-Head Voice Cleanup (`preset: "voice_clean"`):** Applies `highpass=f=80,afftdn=nf=-25,loudnorm=I=-14:TP=-1.5:LRA=11` to strip rumble/hiss and level dialogue.
- **4K Lanczos Upscale (`preset: "upscale_4k"`):** Upscales 1080p footage sharply to `3840×2160` using Lanczos scaling.
- **Custom Filtergraphs (`preset: "custom"`):** Supply any FFmpeg `-vf` and/or `-af` string (e.g. subtle contrast/saturation grade `eq=contrast=1.06:saturation=1.12`, sharpening `unsharp=5:5:0.6:5:5:0.0`, or compressor/EQ chains).

## 3. Direct CLI Tips (FFmpeg 8/9+ on Windows)

- Use `-/filter_complex <script.txt>` (not the removed `-filter_complex_script`) when running complex filtergraphs directly via shell.
- Always encode intermediate overlays with `-pix_fmt yuva420p` (VP9 WebM) or `prores_ks -profile:v 4444` (MOV) if alpha transparency is required over GravityCut's `V1` track.
