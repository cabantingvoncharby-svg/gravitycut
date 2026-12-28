#!/usr/bin/env python3
"""
GravityCut Librosa Audio Analyzer Worker (https://github.com/librosa/librosa).
Decodes audio reliably via FFmpeg to 22050 Hz mono float32 PCM, then computes:
  - BPM / tempo & beat timestamps (ms) for beat-synced cuts / B-roll
  - Onset spike timestamps (ms)
  - High-energy vocal emphasis timestamps (ms) for punch-in zooms / hooks
  - RMS loudness statistics
"""

import argparse
import json
import os
import subprocess
import sys
import numpy as np


def decode_audio_ffmpeg(input_path: str, sr: int = 22050) -> np.ndarray:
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
        str(sr),
        "-f",
        "f32le",
        "pipe:1",
    ]
    proc = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    if proc.returncode != 0 or not proc.stdout:
        err = proc.stderr.decode("utf-8", errors="replace")
        raise RuntimeError(f"FFmpeg decode failed: {err[-400:]}")
    return np.frombuffer(proc.stdout, dtype=np.float32)


def analyze_audio(input_path: str, min_emphasis_gap_sec: float = 2.0, top_k_emphasis: int = 12) -> dict:
    import librosa

    sr = 22050
    y = decode_audio_ffmpeg(input_path, sr=sr)
    duration_ms = int(round((len(y) / sr) * 1000))

    # Beat tracking (great for music beds & rhythmic Reels/Shorts)
    tempo, beat_frames = librosa.beat.beat_track(y=y, sr=sr)
    bpm = float(np.asarray(tempo).reshape(-1)[0]) if np.asarray(tempo).size > 0 else 0.0
    beat_times = librosa.frames_to_time(beat_frames, sr=sr)
    beats_ms = [int(round(float(t) * 1000)) for t in beat_times]

    # Onset detection (sharp transients, SFX hits, speech bursts)
    onset_frames = librosa.onset.onset_detect(y=y, sr=sr, backtrack=True)
    onset_times = librosa.frames_to_time(onset_frames, sr=sr)
    onsets_ms = [int(round(float(t) * 1000)) for t in onset_times]

    # RMS energy curve for vocal emphasis peaks
    hop_length = 512
    rms = librosa.feature.rms(y=y, hop_length=hop_length)[0]
    rms_times = librosa.frames_to_time(np.arange(len(rms)), sr=sr, hop_length=hop_length)
    mean_rms = float(np.mean(rms)) if len(rms) > 0 else 0.0
    std_rms = float(np.std(rms)) if len(rms) > 0 else 0.0
    max_rms = float(np.max(rms)) if len(rms) > 0 else 0.0

    # Greedy peak selection spaced by min_emphasis_gap_sec
    threshold = mean_rms + 0.65 * std_rms
    order = np.argsort(rms)[::-1]
    emphasis_peaks = []
    for idx in order:
        val = float(rms[idx])
        if val < threshold:
            break
        t_sec = float(rms_times[idx])
        if all(abs(t_sec - p["timeSec"]) >= min_emphasis_gap_sec for p in emphasis_peaks):
            emphasis_peaks.append({
                "timeMs": int(round(t_sec * 1000)),
                "timeSec": round(t_sec, 3),
                "energy": round(val / max(1e-6, max_rms), 3),
            })
            if len(emphasis_peaks) >= top_k_emphasis:
                break

    emphasis_peaks.sort(key=lambda p: p["timeMs"])

    return {
        "engine": "librosa",
        "sampleRate": sr,
        "durationMs": duration_ms,
        "bpm": round(bpm, 2),
        "beatCount": len(beats_ms),
        "beatsMs": beats_ms,
        "onsetCount": len(onsets_ms),
        "onsetsMs": onsets_ms[:300],
        "emphasisMoments": [
            {"timeMs": p["timeMs"], "energy": p["energy"]} for p in emphasis_peaks
        ],
        "rms": {
            "mean": round(mean_rms, 5),
            "std": round(std_rms, 5),
            "max": round(max_rms, 5),
        },
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="GravityCut Librosa Audio Analyzer")
    parser.add_argument("--input", required=True)
    parser.add_argument("--output", required=True)
    parser.add_argument("--min-emphasis-gap", type=float, default=2.0)
    parser.add_argument("--top-k-emphasis", type=int, default=12)
    args = parser.parse_args()

    try:
        result = analyze_audio(args.input, args.min_emphasis_gap, args.top_k_emphasis)
        os.makedirs(os.path.dirname(os.path.abspath(args.output)), exist_ok=True)
        with open(args.output, "w", encoding="utf-8") as f:
            json.dump(result, f, indent=2)
        return 0
    except Exception as exc:
        print(f"LIBROSA_ERROR: {exc}", file=sys.stderr, flush=True)
        return 1


if __name__ == "__main__":
    sys.exit(main())
