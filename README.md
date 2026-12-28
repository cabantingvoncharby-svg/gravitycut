# GravityCut — Local AI Video Editor for Antigravity

A local-first talking-head NLE (`http://127.0.0.1:43110`) co-edited live by **you** (multi-track ripple timeline + synced word-level transcript UI) and **Antigravity** (over MCP + modular creator playbook skills), with **4K UHD (`3840×2160` / `2160×3840`) and 60 fps** export support.

## Features

- **Hybrid Multi-Track NLE + Word-Level Transcript:** Click words to seek, `Shift+Click` + `Delete` to ripple-cut video by text, click silence pills to tighten pauses, and edit clips with waveform previews and edge trim handles.
- **Live Human + AI Co-Editing:** Side-by-side Antigravity MCP server (`22` tools) synced over WebSocket (< 50 ms) with optimistic revision locks, 100-step atomic Undo/Redo, and named disk snapshots.
- **Source-Anchored AI Proposal Review Queue:** Subjective retake/mistake/tangent cuts stage as reviewable proposals with **Preview Cut vs Play Original** playback and accept/reject in any order without timestamp drift.
- **16:9 & 9:16 + 4K 60 fps Master Export:** Spin off `9:16` vertical Shorts/Reels from `16:9` masters with drag-to-reframe, safe-zone guides, `inspect_frame` visual QA, alpha-preserving `V2` overlay compositing (for HyperFrames graphics), and FFmpeg export at **1080p** or **4K UHD** (`3840×2160` / `2160×3840`) at **24 / 30 / 60 fps** (`Preview`, `High`, or `4K Master` H.264 High@L5.2 CRF 15 · AAC 320k).
- **Local AI & Audio Stack:**
  - **FFmpeg** (`github.com/FFmpeg/FFmpeg`) — proxy generation, waveform peaks, `silencedetect`, `loudnorm`/voice cleanup mastering, 4K 60 fps rendering.
  - **OpenAI Whisper / faster-whisper** (`github.com/openai/whisper`) — local word-level transcription (CPU INT8 default + optional `openai-whisper`, SRT/JSON, Gemini API).
  - **Librosa** (`github.com/librosa/librosa`) — BPM & beat tracking, transient onsets, vocal RMS emphasis peak detection, and automatic timeline beat markers.
  - **HyperFrames** (`github.com/heygen-com/hyperframes`) — workflow skill + alpha-channel `V2` compositing to layer code-animated HTML/GSAP overlays onto your timeline.

## Bundled Antigravity Plugin & Skills

Located in [`plugin/`](./plugin/) (installable into `~/.gemini/config/plugins/gravitycut/`):

- `gravitycut-contract` — Canonical MCP tool contract, coordinate conventions, and playbook authoring guide.
- `starter-talking-head-playbook` — Ready-to-clone creator style & pacing playbook.
- `gravitycut-ffmpeg` — 4K 60 fps mastering, loudness normalization, voice cleanup, and custom FFmpeg filter passes.
- `gravitycut-hyperframes` — Rendering and placing HyperFrames animated overlays onto `V2 B-Roll` synced to transcript timestamps.
- `gravitycut-whisper` — OpenAI Whisper / faster-whisper model selection, language alignment, and word-timestamp cutting.
- `gravitycut-librosa` — Beat tracking, onset detection, vocal energy emphasis markers, and beat-synced editing.

## Quick Start

### Prerequisites
- Node.js 20+ (`npm`)
- FFmpeg & ffprobe on `PATH`
- Python 3.10+ with `faster-whisper` and `librosa` (`pip install faster-whisper librosa`)

### Install, Build & Run

```powershell
npm install
npm run build
npm start
```

Open **http://127.0.0.1:43110** in your browser.
For frontend hot-reload development: `npm run dev` (UI on `http://127.0.0.1:5173`, API/WS on `43110`).

### Connect to Antigravity

Copy `plugin/` to `~/.gemini/config/plugins/gravitycut/` and update the path in `mcp_config.json` to your local `apps/mcp/dist/index.js`. The MCP bridge automatically starts the GravityCut local server in the background if it isn't already running.

## Keyboard Shortcuts

| Key | Action |
| :--- | :--- |
| `Space` | Play / Pause |
| `J` / `K` / `L` | Rewind 2s / Pause / Shuttle faster (`1x -> 1.5x -> 2x`) |
| `,` / `.` | Step backward / forward 1 frame |
| `S` | Split clip at playhead |
| `Delete` / `Backspace` | Ripple-delete selected clip or selected transcript words |
| `Shift + Click` (Transcript) | Select word range for ripple-cutting or `9:16` Short spin-off |
| `Ctrl + Z` / `Ctrl + Shift + Z` | Atomic Undo / Redo |
| `Ctrl + Scroll` (Timeline) | Zoom timeline in / out |

## Architecture

```text
gravitycut/
├── packages/core/     # Zod project.json schema, deterministic timeline/proposal engine, layout math, Vitest tests
├── apps/server/       # Express + WebSocket live sync hub, FFmpeg pipeline, Librosa & Whisper runners
├── apps/web/          # React 19 + Vite + Tailwind + Zustand 4-pane browser NLE
├── apps/mcp/          # Stdio MCP server (22 tools, auto-starts local daemon)
├── workers/
│   ├── stt/           # Pluggable Whisper / SRT / JSON / Gemini transcription worker
│   └── audio/         # Librosa BPM, beat, onset & vocal emphasis analyzer
└── plugin/            # Antigravity plugin (mcp_config.json, AGENTS.md, 6 skills)
```
