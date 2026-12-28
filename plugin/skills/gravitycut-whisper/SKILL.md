---
name: gravitycut-whisper
description: >-
  OpenAI Whisper word-level transcription and speech-alignment skill for
  GravityCut (https://github.com/openai/whisper). Use when choosing Whisper
  models, forcing language, aligning word timestamps for text-based cutting and
  retake proposals, or importing existing Whisper SRT/JSON transcripts.
---

# GravityCut × Whisper Skill

Upstream project: https://github.com/openai/whisper

Load `gravitycut-contract` first.

## How GravityCut Runs Whisper Locally

GravityCut decodes any media file's audio cleanly to `16 kHz` mono float32 PCM via FFmpeg and runs OpenAI Whisper weights locally through `media_transcribe`:

- **`provider: "faster-whisper"` (Default — Recommended on CPU):** Runs CTranslate2 INT8 quantization of official OpenAI Whisper models with Silero VAD filtering and word-level timestamps — ~4× faster on Ryzen/CPU with zero CUDA requirement.
- **`provider: "openai-whisper"`:** Uses the upstream `openai-whisper` Python package directly when installed (falls back transparently to `faster-whisper` weights if `torch` / `whisper` isn't installed).
- **`provider: "srt"` / `"json"`:** Imports existing Whisper CLI `.srt` or `.json` word-timestamp outputs via `inputPath`.
- **`provider: "gemini"`:** Optional cloud transcription fallback when `GEMINI_API_KEY` is configured.

## Model Selection Guide (Local CPU)

| Model | Speed (CPU INT8) | Best Use |
| :--- | :--- | :--- |
| `base` | Very fast (~8–12× realtime) | Quick rough cuts, English talking-head drafts |
| `small` *(default)* | Fast (~4–6× realtime) | Daily English / multilingual creator videos |
| `medium` | Moderate (~1.5–2× realtime) | Heavy accents, Taglish / mixed-language speech |
| `large-v3-turbo` | Slower on CPU | Highest accuracy on difficult technical vocabulary |

## Best Practices for Speech-Driven Editing

1. **Force Language When Known:** Pass `language: "en"` (or `"tl"`, `"es"`, etc.) when you know the primary language to reduce hallucinated word splits.
2. **Use `transcript_get({ includeWords: true })` for Precision Cuts:** Every word carries immutable `sourceStartMs` and `sourceEndMs` alongside live `timelineStartMs`.
3. **Add Safety Padding on Spoken Cuts:** When staging retake/mistake cuts via `proposals_create`, pad `sourceStartMs` by `-30ms` and `sourceEndMs` by `+40ms` (clamped inside adjacent word boundaries) so consonants aren't clipped.
4. **Combine with `media_detect_silences`:** Whisper VAD finds speech boundaries while FFmpeg `silencedetect` measures exact dB floor — run `media_detect_silences` first to remove dead air, then read the cleaned `transcript_get` to spot stutters and retakes cleanly.
