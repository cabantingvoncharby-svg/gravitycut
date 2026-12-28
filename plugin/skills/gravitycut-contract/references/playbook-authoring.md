# Authoring Creator Style & Pacing Playbook Skills

Any Antigravity skill (`SKILL.md`) can control GravityCut simply by stating your creative rules in plain English and instructing the agent to load `gravitycut-contract`.

## Recommended Playbook Structure

```markdown
---
name: my-channel-playbook
description: >-
  Edits my talking-head videos in [Channel Name]'s signature pacing and structure
  using GravityCut. Use when the user asks to edit in [Channel Name] style.
---

# [Channel Name] Editing Playbook

Load `gravitycut-contract` first.

## 1. Pacing & Silence Rules
- Target pause ceiling: e.g., `320ms` max pause, `65ms` breath padding (`-35dB` threshold).
- Auto-apply silence tightening after creating a checkpoint snapshot.

## 2. Mistake & Retake Policy
- Always stage spoken cuts via `proposals_create` (never delete spoken words silently).
- Flag: repeated sentence starts, stutters, filler restarts ("um wait let me redo that"), and off-topic tangents.
- When multiple takes exist, keep the cleanest/most energetic final take and quote it in `reason`.

## 3. Structure & Markers
- Mark top 2 hook candidates (`kind: "hook"`) in the opening 60s.
- Mark major section changes (`kind: "chapter"`).

## 4. 9:16 Vertical Shorts Rules
- When asked for a Short, identify the strongest 25-55s self-contained story beat.
- Spin off a `9:16` sequence with `sequence_create`.
- Inspect 2 frames via `inspect_frame` and adjust `transform.x` / `transform.scale` so eyes sit in the upper third and centered horizontally.
```

Drop your custom playbook folder in `~/.gemini/config/skills/<your-playbook-name>/SKILL.md` and Antigravity will automatically discover it on the next turn.
