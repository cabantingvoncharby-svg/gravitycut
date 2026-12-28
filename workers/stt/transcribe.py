#!/usr/bin/env python3
"""
GravityCut Pluggable STT Worker.
Supports:
  - faster-whisper (default, CPU int8 with word timestamps + VAD)
  - srt (imports .srt and distributes word timestamps)
  - json (imports Whisper / GravityCut word-level JSON)
  - gemini (optional cloud fallback using GEMINI_API_KEY)
"""

import argparse
import json
import os
import re
import sys
import urllib.request
from datetime import datetime, timezone


def emit_progress(pct: int, msg: str) -> None:
    print(json.dumps({"progress": max(0, min(100, pct)), "message": msg}), file=sys.stderr, flush=True)


def parse_srt_time(ts: str) -> int:
    ts = ts.strip().replace(",", ".")
    parts = ts.split(":")
    h = int(parts[0])
    m = int(parts[1])
    s = float(parts[2])
    return int(round((h * 3600 + m * 60 + s) * 1000))


def transcribe_srt(input_path: str, media_id: str) -> dict:
    emit_progress(20, "Parsing SRT subtitle file...")
    with open(input_path, "r", encoding="utf-8-sig") as f:
        raw = f.read()

    blocks = re.split(r"\r?\n\r?\n", raw.strip())
    words = []
    idx = 0
    for block in blocks:
        lines = [ln.strip() for ln in block.splitlines() if ln.strip()]
        if len(lines) < 2:
            continue
        time_line = lines[1] if "-->" in lines[1] else (lines[0] if "-->" in lines[0] else None)
        if not time_line:
            continue
        start_str, end_str = [p.strip() for p in time_line.split("-->")[:2]]
        start_ms = parse_srt_time(start_str)
        end_ms = max(start_ms + 50, parse_srt_time(end_str))
        text_lines = lines[lines.index(time_line) + 1 :]
        clean_text = re.sub(r"<[^>]+>", "", " ".join(text_lines)).strip()
        tokens = [t for t in clean_text.split() if t]
        if not tokens:
            continue
        step = (end_ms - start_ms) / len(tokens)
        for i, tok in enumerate(tokens):
            w_start = int(round(start_ms + i * step))
            w_end = int(round(start_ms + (i + 1) * step))
            idx += 1
            words.append({
                "id": f"w_{idx:05d}",
                "text": tok,
                "startMs": w_start,
                "endMs": max(w_start + 10, w_end),
                "confidence": 1.0,
            })

    emit_progress(100, f"Imported {len(words)} words from SRT")
    return {
        "mediaId": media_id,
        "provider": "srt",
        "model": "imported-srt",
        "language": "unknown",
        "createdAt": datetime.now(timezone.utc).isoformat(),
        "words": words,
        "silences": [],
    }


def transcribe_json(input_path: str, media_id: str) -> dict:
    emit_progress(20, "Parsing JSON transcript...")
    with open(input_path, "r", encoding="utf-8-sig") as f:
        data = json.load(f)

    raw_words = []
    if isinstance(data, dict) and isinstance(data.get("words"), list):
        raw_words = data["words"]
    elif isinstance(data, dict) and isinstance(data.get("segments"), list):
        for seg in data["segments"]:
            for w in seg.get("words", []):
                raw_words.append(w)
    elif isinstance(data, list):
        raw_words = data

    words = []
    for i, w in enumerate(raw_words, start=1):
        text = str(w.get("text") or w.get("word") or "").strip()
        if not text:
            continue
        if "startMs" in w:
            s_ms = int(round(float(w["startMs"])))
            e_ms = int(round(float(w.get("endMs", s_ms + 100))))
        else:
            s_ms = int(round(float(w.get("start", 0)) * 1000))
            e_ms = int(round(float(w.get("end", s_ms / 1000 + 0.1)) * 1000))
        conf = w.get("confidence", w.get("probability"))
        item = {
            "id": str(w.get("id") or f"w_{i:05d}"),
            "text": text,
            "startMs": max(0, s_ms),
            "endMs": max(s_ms + 10, e_ms),
        }
        if conf is not None:
            item["confidence"] = max(0.0, min(1.0, float(conf)))
        words.append(item)

    emit_progress(100, f"Imported {len(words)} words from JSON")
    return {
        "mediaId": media_id,
        "provider": "json",
        "model": "imported-json",
        "language": data.get("language", "unknown") if isinstance(data, dict) else "unknown",
        "createdAt": datetime.now(timezone.utc).isoformat(),
        "words": words,
        "silences": data.get("silences", []) if isinstance(data, dict) else [],
    }


def decode_audio_ffmpeg_16k(input_path: str):
    import subprocess
    import numpy as np

    cmd = [
        "ffmpeg",
        "-hide_banner",
        "-v",
        "error",
        "-i",
        input_path,
        "-vn",
        "-ac",
        "1",
        "-ar",
        "16000",
        "-f",
        "f32le",
        "pipe:1",
    ]
    proc = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    if proc.returncode != 0 or not proc.stdout:
        err = proc.stderr.decode("utf-8", errors="replace")
        raise RuntimeError(f"FFmpeg audio decode failed: {err[-400:]}")
    return np.frombuffer(proc.stdout, dtype=np.float32)


def transcribe_faster_whisper(input_path: str, media_id: str, model_name: str, language: str) -> dict:
    emit_progress(5, f"Loading faster-whisper model '{model_name}' (CPU int8)...")
    from faster_whisper import WhisperModel

    model = WhisperModel(model_name, device="cpu", compute_type="int8")
    emit_progress(12, "Decoding 16kHz mono audio via FFmpeg...")
    audio = decode_audio_ffmpeg_16k(input_path)
    emit_progress(18, "Running speech recognition with word timestamps...")

    lang_arg = None if (not language or language == "auto") else language
    segments, info = model.transcribe(
        audio,
        language=lang_arg,
        word_timestamps=True,
        vad_filter=True,
        vad_parameters={"min_silence_duration_ms": 350},
    )

    total_dur = max(1.0, float(getattr(info, "duration", 0) or 1.0))
    words = []
    idx = 0
    for seg in segments:
        seg_words = getattr(seg, "words", None) or []
        if seg_words:
            for w in seg_words:
                txt = (w.word or "").strip()
                if not txt:
                    continue
                s_ms = max(0, int(round(float(w.start) * 1000)))
                e_ms = max(s_ms + 10, int(round(float(w.end) * 1000)))
                idx += 1
                words.append({
                    "id": f"w_{idx:05d}",
                    "text": txt,
                    "startMs": s_ms,
                    "endMs": e_ms,
                    "confidence": round(max(0.0, min(1.0, float(getattr(w, "probability", 0.95) or 0.95))), 3),
                })
        else:
            tokens = [t for t in (seg.text or "").strip().split() if t]
            if tokens:
                seg_start = int(round(float(seg.start) * 1000))
                seg_end = max(seg_start + 50, int(round(float(seg.end) * 1000)))
                step = (seg_end - seg_start) / len(tokens)
                for i, tok in enumerate(tokens):
                    idx += 1
                    ws = int(round(seg_start + i * step))
                    we = max(ws + 10, int(round(seg_start + (i + 1) * step)))
                    words.append({
                        "id": f"w_{idx:05d}",
                        "text": tok,
                        "startMs": ws,
                        "endMs": we,
                        "confidence": 0.9,
                    })

        pct = 15 + int(min(82, (float(seg.end) / total_dur) * 82))
        emit_progress(pct, f"Transcribed {seg.end:.1f}s / {total_dur:.1f}s ({len(words)} words)")

    emit_progress(100, f"Done — {len(words)} words ({info.language})")
    return {
        "mediaId": media_id,
        "provider": "faster-whisper",
        "model": model_name,
        "language": getattr(info, "language", "unknown") or "unknown",
        "createdAt": datetime.now(timezone.utc).isoformat(),
        "words": words,
        "silences": [],
    }


def transcribe_gemini(input_path: str, media_id: str, model_name: str) -> dict:
    api_key = os.environ.get("GEMINI_API_KEY")
    if not api_key:
        raise RuntimeError("GEMINI_API_KEY environment variable is required for provider='gemini'")

    import base64
    emit_progress(15, "Uploading audio bytes to Gemini API...")
    with open(input_path, "rb") as f:
        b64 = base64.b64encode(f.read()).decode("ascii")

    ext = os.path.splitext(input_path)[1].lower()
    mime = "audio/wav" if ext == ".wav" else ("audio/mpeg" if ext == ".mp3" else "video/mp4")
    gem_model = model_name if model_name and model_name != "small" else "gemini-2.5-flash"

    prompt = (
        "Transcribe the speech accurately with word-level timestamps in milliseconds. "
        "Return ONLY valid JSON: {\"language\": \"en\", \"words\": [{\"text\": \"word\", \"startMs\": 120, \"endMs\": 450}]}."
    )
    payload = {
        "contents": [{
            "parts": [
                {"inline_data": {"mime_type": mime, "data": b64}},
                {"text": prompt},
            ]
        }],
        "generationConfig": {"response_mime_type": "application/json"},
    }
    url = f"https://generativelanguage.googleapis.com/v1beta/models/{gem_model}:generateContent?key={api_key}"
    req = urllib.request.Request(
        url,
        data=json.dumps(payload).encode("utf-8"),
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    emit_progress(45, f"Waiting for {gem_model} transcription...")
    with urllib.request.urlopen(req, timeout=180) as resp:
        body = json.loads(resp.read().decode("utf-8"))

    text_out = body["candidates"][0]["content"]["parts"][0]["text"]
    parsed = json.loads(text_out)
    words = []
    for i, w in enumerate(parsed.get("words", []), start=1):
        txt = str(w.get("text", "")).strip()
        if not txt:
            continue
        s_ms = max(0, int(round(float(w.get("startMs", 0)))))
        e_ms = max(s_ms + 10, int(round(float(w.get("endMs", s_ms + 100)))))
        words.append({"id": f"w_{i:05d}", "text": txt, "startMs": s_ms, "endMs": e_ms, "confidence": 0.95})

    emit_progress(100, f"Gemini returned {len(words)} words")
    return {
        "mediaId": media_id,
        "provider": "gemini",
        "model": gem_model,
        "language": parsed.get("language", "unknown"),
        "createdAt": datetime.now(timezone.utc).isoformat(),
        "words": words,
        "silences": [],
    }


def transcribe_openai_whisper(input_path: str, media_id: str, model_name: str, language: str) -> dict:
    """Supports upstream https://github.com/openai/whisper if installed; falls back cleanly to faster-whisper."""
    try:
        import whisper as openai_whisper
    except ImportError:
        emit_progress(8, "openai-whisper not installed; using faster-whisper with OpenAI Whisper weights...")
        return transcribe_faster_whisper(input_path, media_id, model_name, language)

    emit_progress(10, f"Loading OpenAI Whisper model '{model_name}'...")
    model = openai_whisper.load_model(model_name)
    emit_progress(25, "Decoding 16kHz audio and running OpenAI Whisper...")
    audio = decode_audio_ffmpeg_16k(input_path)
    lang_arg = None if (not language or language == "auto") else language
    res = model.transcribe(audio, language=lang_arg, word_timestamps=True)
    words = []
    idx = 0
    for seg in res.get("segments", []):
        for w in seg.get("words", []):
            txt = str(w.get("word", "")).strip()
            if not txt:
                continue
            s_ms = max(0, int(round(float(w.get("start", 0)) * 1000)))
            e_ms = max(s_ms + 10, int(round(float(w.get("end", s_ms / 1000 + 0.1)) * 1000)))
            idx += 1
            words.append({
                "id": f"w_{idx:05d}",
                "text": txt,
                "startMs": s_ms,
                "endMs": e_ms,
                "confidence": round(float(w.get("probability", 0.95)), 3),
            })
    emit_progress(100, f"OpenAI Whisper done — {len(words)} words")
    return {
        "mediaId": media_id,
        "provider": "openai-whisper",
        "model": model_name,
        "language": res.get("language", "unknown"),
        "createdAt": datetime.now(timezone.utc).isoformat(),
        "words": words,
        "silences": [],
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="GravityCut STT Worker")
    parser.add_argument("--input", required=True, help="Input media/SRT/JSON file")
    parser.add_argument("--output", required=True, help="Output transcript JSON file")
    parser.add_argument("--media-id", required=True, help="GravityCut media ID")
    parser.add_argument("--provider", default="faster-whisper", choices=["faster-whisper", "openai-whisper", "srt", "json", "gemini"])
    parser.add_argument("--model", default="small", help="Whisper model size or Gemini model name")
    parser.add_argument("--language", default="auto", help="ISO language code or 'auto'")
    args = parser.parse_args()

    try:
        if args.provider == "faster-whisper":
            result = transcribe_faster_whisper(args.input, args.media_id, args.model, args.language)
        elif args.provider == "openai-whisper":
            result = transcribe_openai_whisper(args.input, args.media_id, args.model, args.language)
        elif args.provider == "srt":
            result = transcribe_srt(args.input, args.media_id)
        elif args.provider == "json":
            result = transcribe_json(args.input, args.media_id)
        elif args.provider == "gemini":
            result = transcribe_gemini(args.input, args.media_id, args.model)
        else:
            raise ValueError(f"Unsupported provider: {args.provider}")

        os.makedirs(os.path.dirname(os.path.abspath(args.output)), exist_ok=True)
        with open(args.output, "w", encoding="utf-8") as out:
            json.dump(result, out, indent=2, ensure_ascii=False)
        return 0
    except Exception as exc:
        print(f"STT_ERROR: {exc}", file=sys.stderr, flush=True)
        return 1


if __name__ == "__main__":
    sys.exit(main())
