import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import {
  ExportQuality,
  ExportResolution,
  ProjectDocument,
  RESOLUTION_DIMENSIONS,
  SilenceSpan,
  computeClipLayout,
  getClipTimelineEndMs,
  getPrimaryVideoTrack,
  getSequenceDurationMs,
  getTrackClipsSorted,
  mapTimelineToSource,
} from "@gravitycut/core";

export interface ProbeResult {
  kind: "video" | "audio" | "image";
  durationMs: number;
  width?: number;
  height?: number;
  fps?: number;
  hasAudio: boolean;
  hasVideo: boolean;
}

function runExec(cmd: string, args: string[]): Promise<{ stdout: string; stderr: string; code: number }> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { windowsHide: true });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d.toString()));
    child.stderr.on("data", (d) => (stderr += d.toString()));
    child.on("error", reject);
    child.on("close", (code) => resolve({ stdout, stderr, code: code ?? 1 }));
  });
}

function parseFraction(frac?: string): number | undefined {
  if (!frac || !frac.includes("/")) return undefined;
  const [n, d] = frac.split("/").map(Number);
  if (!Number.isFinite(n) || !Number.isFinite(d) || d === 0) return undefined;
  const val = n / d;
  return val > 0 && val < 240 ? Math.round(val * 1000) / 1000 : undefined;
}

export async function probeMedia(filePath: string): Promise<ProbeResult> {
  const res = await runExec("ffprobe", [
    "-v",
    "quiet",
    "-print_format",
    "json",
    "-show_format",
    "-show_streams",
    filePath,
  ]);
  if (res.code !== 0) {
    throw new Error(`ffprobe failed on ${filePath}: ${res.stderr.slice(0, 400)}`);
  }
  const data = JSON.parse(res.stdout);
  const streams: Array<Record<string, unknown>> = data.streams || [];
  const videoStream = streams.find((s) => s.codec_type === "video" && (s.disposition as Record<string, number> | undefined)?.attached_pic !== 1);
  const audioStream = streams.find((s) => s.codec_type === "audio");

  const durationSec = Number(data.format?.duration ?? videoStream?.duration ?? audioStream?.duration ?? 0);
  const hasVideo = Boolean(videoStream);
  const hasAudio = Boolean(audioStream);

  const ext = path.extname(filePath).toLowerCase();
  const isImage = [".png", ".jpg", ".jpeg", ".webp", ".bmp"].includes(ext);

  const kind: "video" | "audio" | "image" = isImage
    ? "image"
    : hasVideo
      ? "video"
      : "audio";

  return {
    kind,
    durationMs: isImage ? 5000 : Math.max(100, Math.round(durationSec * 1000)),
    width: videoStream ? Number(videoStream.width) : undefined,
    height: videoStream ? Number(videoStream.height) : undefined,
    fps: videoStream ? (parseFraction(String(videoStream.avg_frame_rate || "")) ?? parseFraction(String(videoStream.r_frame_rate || "")) ?? 30) : undefined,
    hasAudio,
    hasVideo,
  };
}

export async function generateProxy(
  sourcePath: string,
  proxyPath: string,
  durationMs: number,
  onProgress?: (pct: number) => void
): Promise<void> {
  fs.mkdirSync(path.dirname(proxyPath), { recursive: true });
  const tmpPath = `${proxyPath}.tmp.mp4`;

  return new Promise((resolve, reject) => {
    const args = [
      "-y",
      "-hide_banner",
      "-i",
      sourcePath,
      "-vf",
      "scale=-2:'min(720,ih)'",
      "-c:v",
      "libx264",
      "-preset",
      "ultrafast",
      "-crf",
      "24",
      "-g",
      "15",
      "-keyint_min",
      "15",
      "-pix_fmt",
      "yuv420p",
      "-c:a",
      "aac",
      "-b:a",
      "128k",
      "-movflags",
      "+faststart",
      "-progress",
      "pipe:1",
      "-nostats",
      tmpPath,
    ];
    const child = spawn("ffmpeg", args, { windowsHide: true });
    let stderr = "";
    child.stderr.on("data", (d) => (stderr += d.toString()));
    child.stdout.on("data", (d) => {
      const txt = d.toString();
      const m = txt.match(/out_time_us=(\d+)/);
      if (m && durationMs > 0 && onProgress) {
        const curMs = Number(m[1]) / 1000;
        onProgress(Math.min(99, Math.max(1, Math.round((curMs / durationMs) * 100))));
      }
    });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code !== 0) {
        try { fs.unlinkSync(tmpPath); } catch {}
        reject(new Error(`Proxy generation failed: ${stderr.slice(-500)}`));
        return;
      }
      fs.renameSync(tmpPath, proxyPath);
      onProgress?.(100);
      resolve();
    });
  });
}

export async function extractAudioPeaks(
  sourcePath: string,
  peaksPath: string,
  peaksPerSec = 40
): Promise<{ peaksPerSec: number; peaks: number[] }> {
  fs.mkdirSync(path.dirname(peaksPath), { recursive: true });
  const sampleRate = 8000;
  const samplesPerBucket = Math.max(1, Math.floor(sampleRate / peaksPerSec));

  return new Promise((resolve, reject) => {
    const child = spawn(
      "ffmpeg",
      ["-hide_banner", "-v", "error", "-i", sourcePath, "-vn", "-ac", "1", "-ar", String(sampleRate), "-f", "f32le", "pipe:1"],
      { windowsHide: true }
    );
    const peaks: number[] = [];
    let bucketMax = 0;
    let bucketCount = 0;
    let leftover: Buffer = Buffer.alloc(0);

    child.stdout.on("data", (chunk: Buffer) => {
      const buf = leftover.length > 0 ? Buffer.concat([leftover, chunk]) : chunk;
      const alignedLen = buf.length - (buf.length % 4);
      leftover = buf.subarray(alignedLen);

      for (let i = 0; i < alignedLen; i += 4) {
        const val = Math.abs(buf.readFloatLE(i));
        if (val > bucketMax) bucketMax = val;
        bucketCount++;
        if (bucketCount >= samplesPerBucket) {
          peaks.push(Math.min(1, Math.round(bucketMax * 1000) / 1000));
          bucketMax = 0;
          bucketCount = 0;
        }
      }
    });

    let stderr = "";
    child.stderr.on("data", (d) => (stderr += d.toString()));
    child.on("error", reject);
    child.on("close", (code) => {
      if (bucketCount > 0) {
        peaks.push(Math.min(1, Math.round(bucketMax * 1000) / 1000));
      }
      if (code !== 0 && peaks.length === 0) {
        reject(new Error(`extractAudioPeaks failed: ${stderr.slice(-300)}`));
        return;
      }
      const out = { peaksPerSec, peaks };
      fs.writeFileSync(peaksPath, JSON.stringify(out), "utf-8");
      resolve(out);
    });
  });
}

export async function detectSilences(
  sourcePath: string,
  durationMs: number,
  options: { noiseDb?: number; minDurationSec?: number } = {}
): Promise<SilenceSpan[]> {
  const noiseDb = options.noiseDb ?? -35;
  const minDur = options.minDurationSec ?? 0.4;
  const res = await runExec("ffmpeg", [
    "-hide_banner",
    "-i",
    sourcePath,
    "-vn",
    "-af",
    `silencedetect=noise=${noiseDb}dB:d=${minDur}`,
    "-f",
    "null",
    "-",
  ]);

  const silences: SilenceSpan[] = [];
  let curStart: number | null = null;
  for (const line of res.stderr.split(/\r?\n/)) {
    const startMatch = line.match(/silence_start:\s*([0-9.]+)/);
    if (startMatch) {
      curStart = Math.max(0, Math.round(Number(startMatch[1]) * 1000));
      continue;
    }
    const endMatch = line.match(/silence_end:\s*([0-9.]+)/);
    if (endMatch && curStart !== null) {
      const endMs = Math.min(durationMs, Math.round(Number(endMatch[1]) * 1000));
      if (endMs > curStart) {
        silences.push({ startMs: curStart, endMs, avgDb: noiseDb });
      }
      curStart = null;
    }
  }
  if (curStart !== null && durationMs > curStart) {
    silences.push({ startMs: curStart, endMs: durationMs, avgDb: noiseDb });
  }
  return silences;
}

export async function captureFrame(
  doc: ProjectDocument,
  sequenceId: string,
  timelineMs: number,
  outputPngPath: string
): Promise<{ outputPath: string; clipId?: string; sourceMs?: number; width: number; height: number }> {
  const seq = doc.sequences.find((s) => s.id === sequenceId);
  if (!seq) throw new Error(`Sequence ${sequenceId} not found`);

  fs.mkdirSync(path.dirname(outputPngPath), { recursive: true });
  const brollHit = mapTimelineToSource(seq, timelineMs, "broll");
  const mainHit = mapTimelineToSource(seq, timelineMs, "video");
  const hit = brollHit ?? mainHit;

  if (!hit) {
    // Render a black frame at sequence dimensions
    const res = await runExec("ffmpeg", [
      "-y",
      "-hide_banner",
      "-f",
      "lavfi",
      "-i",
      `color=c=black:s=${seq.width}x${seq.height}:d=0.1`,
      "-frames:v",
      "1",
      outputPngPath,
    ]);
    if (res.code !== 0) throw new Error(`captureFrame black frame failed: ${res.stderr}`);
    return { outputPath: outputPngPath, width: seq.width, height: seq.height };
  }

  const media = doc.media.find((m) => m.id === hit.clip.mediaId);
  if (!media) throw new Error(`Media ${hit.clip.mediaId} not found`);

  const srcW = media.width ?? seq.width;
  const srcH = media.height ?? seq.height;
  const rect = computeClipLayout(srcW, srcH, seq.width, seq.height, hit.clip.transform);

  const filter =
    `color=c=black:s=${seq.width}x${seq.height}:r=30:d=1[bg];` +
    `[0:v]setpts=PTS-STARTPTS,scale=${rect.drawWidth}:${rect.drawHeight}:flags=lanczos[fg];` +
    `[bg][fg]overlay=x=${rect.offsetX}:y=${rect.offsetY}:shortest=1[out]`;

  const seekSec = Math.max(0, hit.sourceMs / 1000).toFixed(3);
  const res = await runExec("ffmpeg", [
    "-y",
    "-hide_banner",
    "-ss",
    seekSec,
    "-i",
    media.sourcePath,
    "-filter_complex",
    filter,
    "-map",
    "[out]",
    "-frames:v",
    "1",
    outputPngPath,
  ]);
  if (res.code !== 0) {
    throw new Error(`captureFrame failed: ${res.stderr.slice(-500)}`);
  }

  return {
    outputPath: outputPngPath,
    clipId: hit.clip.id,
    sourceMs: hit.sourceMs,
    width: seq.width,
    height: seq.height,
  };
}

function buildAtempoChain(speed: number): string {
  if (Math.abs(speed - 1) < 0.001) return "";
  const parts: string[] = [];
  let s = speed;
  while (s > 2.0) {
    parts.push("atempo=2.0");
    s /= 2.0;
  }
  while (s < 0.5) {
    parts.push("atempo=0.5");
    s /= 0.5;
  }
  parts.push(`atempo=${s.toFixed(4)}`);
  return "," + parts.join(",");
}

export async function renderSequence(
  doc: ProjectDocument,
  sequenceId: string,
  outputPath: string,
  options: {
    startMs?: number;
    endMs?: number;
    quality?: ExportQuality;
    resolution?: ExportResolution;
    fps?: number;
    onProgress?: (pct: number, msg: string) => void;
  } = {}
): Promise<{ outputPath: string; durationMs: number; width: number; height: number; fps: number }> {
  const seq = doc.sequences.find((s) => s.id === sequenceId);
  if (!seq) throw new Error(`Sequence ${sequenceId} not found`);

  const primaryTrack = getPrimaryVideoTrack(seq);
  const allV1Clips = getTrackClipsSorted(seq, primaryTrack.id).filter((c) => c.enabled);
  const totalSeqDur = getSequenceDurationMs(seq);

  if (allV1Clips.length === 0 || totalSeqDur <= 0) {
    throw new Error("Sequence has no enabled clips to export");
  }

  const winStart = Math.max(0, Math.round(options.startMs ?? 0));
  const winEnd = Math.min(totalSeqDur, Math.round(options.endMs ?? totalSeqDur));
  if (winEnd <= winStart) {
    throw new Error("Invalid render range");
  }
  const renderDurationMs = winEnd - winStart;

  fs.mkdirSync(path.dirname(outputPath), { recursive: true });

  // Collect unique media inputs
  const mediaIndexMap = new Map<string, number>();
  const inputPaths: string[] = [];
  const ensureInput = (mediaId: string): number => {
    const existing = mediaIndexMap.get(mediaId);
    if (existing !== undefined) return existing;
    const media = doc.media.find((m) => m.id === mediaId);
    if (!media) throw new Error(`Missing media asset ${mediaId}`);
    const idx = inputPaths.length;
    inputPaths.push(media.sourcePath);
    mediaIndexMap.set(mediaId, idx);
    return idx;
  };

  const resChoice = options.resolution ?? "sequence";
  const targetDims =
    resChoice === "4k"
      ? RESOLUTION_DIMENSIONS["4k"][seq.aspectRatio]
      : resChoice === "1080p"
        ? RESOLUTION_DIMENSIONS["1080p"][seq.aspectRatio]
        : { width: seq.width, height: seq.height };
  const W = targetDims.width;
  const H = targetDims.height;
  const FPS = options.fps && options.fps > 0 ? options.fps : seq.fps || 30;
  const filterLines: string[] = [];
  const concatInputs: string[] = [];
  let segIdx = 0;
  let cursorMs = winStart;

  const pushGapSegment = (gapMs: number) => {
    const durSec = (gapMs / 1000).toFixed(4);
    const vLbl = `vseg_${segIdx}`;
    const aLbl = `aseg_${segIdx}`;
    filterLines.push(
      `color=c=black:s=${W}x${H}:r=${FPS}:d=${durSec},format=yuv420p[${vLbl}]`,
      `anullsrc=r=48000:cl=stereo:d=${durSec}[${aLbl}]`
    );
    concatInputs.push(`[${vLbl}][${aLbl}]`);
    segIdx++;
  };

  // 1. Primary V1 storyline (contiguous segments + black/silent slugs for any gaps)
  for (const clip of allV1Clips) {
    const cStart = clip.timelineStartMs;
    const cEnd = getClipTimelineEndMs(clip);
    const ovStart = Math.max(cStart, winStart);
    const ovEnd = Math.min(cEnd, winEnd);
    if (ovEnd - ovStart < 20) continue;

    if (ovStart > cursorMs + 20) {
      pushGapSegment(ovStart - cursorMs);
    }

    const media = doc.media.find((m) => m.id === clip.mediaId)!;
    const inIdx = ensureInput(clip.mediaId);
    const speed = clip.speed > 0 ? clip.speed : 1;
    const srcStartSec = ((clip.sourceInMs + (ovStart - cStart) * speed) / 1000).toFixed(4);
    const srcEndSec = ((clip.sourceInMs + (ovEnd - cStart) * speed) / 1000).toFixed(4);
    const outDurSec = ((ovEnd - ovStart) / 1000).toFixed(4);

    const srcW = media.width ?? W;
    const srcH = media.height ?? H;
    const rect = computeClipLayout(srcW, srcH, W, H, clip.transform);

    const vBg = `vbg_${segIdx}`;
    const vFg = `vfg_${segIdx}`;
    const vLbl = `vseg_${segIdx}`;
    const aLbl = `aseg_${segIdx}`;

    if (media.hasVideo) {
      filterLines.push(
        `color=c=black:s=${W}x${H}:r=${FPS}:d=${outDurSec},format=yuv420p[${vBg}]`,
        `[${inIdx}:v]trim=start=${srcStartSec}:end=${srcEndSec},setpts=(PTS-STARTPTS)/${speed.toFixed(4)},scale=${rect.drawWidth}:${rect.drawHeight}:flags=lanczos,fps=${FPS},format=yuv420p[${vFg}]`,
        `[${vBg}][${vFg}]overlay=x=${rect.offsetX}:y=${rect.offsetY}:shortest=1,format=yuv420p[${vLbl}]`
      );
    } else {
      filterLines.push(`color=c=black:s=${W}x${H}:r=${FPS}:d=${outDurSec},format=yuv420p[${vLbl}]`);
    }

    const totalGainDb = (clip.volumeDb ?? 0) + (primaryTrack.volumeDb ?? 0);
    if (media.hasAudio && !primaryTrack.muted) {
      filterLines.push(
        `[${inIdx}:a]atrim=start=${srcStartSec}:end=${srcEndSec},asetpts=PTS-STARTPTS${buildAtempoChain(speed)},volume=${totalGainDb}dB,aresample=48000,aformat=channel_layouts=stereo[${aLbl}]`
      );
    } else {
      filterLines.push(`anullsrc=r=48000:cl=stereo:d=${outDurSec}[${aLbl}]`);
    }

    concatInputs.push(`[${vLbl}][${aLbl}]`);
    cursorMs = ovEnd;
    segIdx++;
  }

  if (cursorMs < winEnd - 20) {
    pushGapSegment(winEnd - cursorMs);
  }

  if (segIdx === 0) {
    throw new Error("No clips overlap the requested render range");
  }

  if (segIdx === 1) {
    filterLines.push(`[vseg_0]null[v_base]`, `[aseg_0]anull[a_base]`);
  } else {
    filterLines.push(`${concatInputs.join("")}concat=n=${segIdx}:v=1:a=1[v_base][a_base]`);
  }

  // 2. B-Roll Track Overlays (V2)
  let currentV = "v_base";
  const brollTracks = seq.tracks.filter((t) => t.kind === "broll" && !t.muted);
  let brollIdx = 0;
  for (const track of brollTracks) {
    for (const clip of getTrackClipsSorted(seq, track.id).filter((c) => c.enabled)) {
      const cStart = clip.timelineStartMs;
      const cEnd = getClipTimelineEndMs(clip);
      const ovStart = Math.max(cStart, winStart);
      const ovEnd = Math.min(cEnd, winEnd);
      if (ovEnd - ovStart < 20) continue;

      const media = doc.media.find((m) => m.id === clip.mediaId)!;
      if (!media.hasVideo) continue;
      const inIdx = ensureInput(clip.mediaId);
      const speed = clip.speed > 0 ? clip.speed : 1;
      const srcStartSec = ((clip.sourceInMs + (ovStart - cStart) * speed) / 1000).toFixed(4);
      const srcEndSec = ((clip.sourceInMs + (ovEnd - cStart) * speed) / 1000).toFixed(4);
      const relStartSec = ((ovStart - winStart) / 1000).toFixed(4);
      const relEndSec = ((ovEnd - winStart) / 1000).toFixed(4);
      const rect = computeClipLayout(media.width ?? W, media.height ?? H, W, H, clip.transform);

      const bFg = `br_fg_${brollIdx}`;
      const bOut = `v_br_${brollIdx}`;
      // Preserve alpha channel (rgba) so transparent HyperFrames/PNG overlays composite cleanly over V1
      filterLines.push(
        `[${inIdx}:v]trim=start=${srcStartSec}:end=${srcEndSec},setpts=(PTS-STARTPTS)/${speed.toFixed(4)}+${relStartSec}/TB,scale=${rect.drawWidth}:${rect.drawHeight}:flags=lanczos,fps=${FPS},format=rgba[${bFg}]`,
        `[${currentV}][${bFg}]overlay=x=${rect.offsetX}:y=${rect.offsetY}:enable='between(t,${relStartSec},${relEndSec})':eof_action=pass:format=auto,format=yuv420p[${bOut}]`
      );
      currentV = bOut;
      brollIdx++;
    }
  }

  // 3. Additional Audio Tracks (A1/A2 standalone audio clips)
  const audioTracks = seq.tracks.filter((t) => t.kind === "audio" && !t.muted);
  const extraAudioLabels: string[] = [];
  let extraAIdx = 0;
  for (const track of audioTracks) {
    for (const clip of getTrackClipsSorted(seq, track.id).filter((c) => c.enabled)) {
      const cStart = clip.timelineStartMs;
      const cEnd = getClipTimelineEndMs(clip);
      const ovStart = Math.max(cStart, winStart);
      const ovEnd = Math.min(cEnd, winEnd);
      if (ovEnd - ovStart < 20) continue;

      const media = doc.media.find((m) => m.id === clip.mediaId)!;
      if (!media.hasAudio) continue;
      const inIdx = ensureInput(clip.mediaId);
      const speed = clip.speed > 0 ? clip.speed : 1;
      const srcStartSec = ((clip.sourceInMs + (ovStart - cStart) * speed) / 1000).toFixed(4);
      const srcEndSec = ((clip.sourceInMs + (ovEnd - cStart) * speed) / 1000).toFixed(4);
      const delayMs = Math.max(0, ovStart - winStart);
      const totalGainDb = (clip.volumeDb ?? 0) + (track.volumeDb ?? 0);
      const lbl = `a_extra_${extraAIdx++}`;
      filterLines.push(
        `[${inIdx}:a]atrim=start=${srcStartSec}:end=${srcEndSec},asetpts=PTS-STARTPTS${buildAtempoChain(speed)},volume=${totalGainDb}dB,aresample=48000,aformat=channel_layouts=stereo,adelay=${delayMs}|${delayMs}[${lbl}]`
      );
      extraAudioLabels.push(`[${lbl}]`);
    }
  }

  let finalAudio = "a_base";
  if (extraAudioLabels.length > 0) {
    filterLines.push(
      `[a_base]${extraAudioLabels.join("")}amix=inputs=${1 + extraAudioLabels.length}:duration=first:dropout_transition=0:normalize=0[a_mix]`
    );
    finalAudio = "a_mix";
  }

  // Write filter_complex script to temp file (avoids Windows CLI length limits on 300+ cut videos!)
  const scriptPath = path.join(os.tmpdir(), `gravitycut_fc_${Date.now()}_${Math.random().toString(16).slice(2)}.txt`);
  fs.writeFileSync(scriptPath, filterLines.join(";\n"), "utf-8");

  const quality = options.quality ?? "high";
  const isPreview = quality === "preview";
  const isMaster = quality === "master";
  const is4kOr60 = W >= 3840 || H >= 3840 || FPS >= 50;

  const args: string[] = ["-y", "-hide_banner"];
  for (const p of inputPaths) {
    args.push("-i", p);
  }
  args.push(
    "-/filter_complex",
    scriptPath,
    "-map",
    `[${currentV}]`,
    "-map",
    `[${finalAudio}]`,
    "-c:v",
    "libx264",
    "-preset",
    isPreview ? "ultrafast" : isMaster ? "medium" : "veryfast",
    "-crf",
    isPreview ? "25" : isMaster ? "15" : "18",
    ...(is4kOr60 || isMaster ? ["-profile:v", "high", "-level:v", "5.2"] : []),
    "-pix_fmt",
    "yuv420p",
    "-r",
    String(FPS),
    "-c:a",
    "aac",
    "-b:a",
    isPreview ? "128k" : isMaster ? "320k" : "192k",
    "-movflags",
    "+faststart",
    "-progress",
    "pipe:1",
    "-nostats",
    outputPath
  );

  return new Promise((resolve, reject) => {
    const child = spawn("ffmpeg", args, { windowsHide: true });
    let stderr = "";
    child.stderr.on("data", (d) => (stderr += d.toString()));
    child.stdout.on("data", (d) => {
      const txt = d.toString();
      const m = txt.match(/out_time_us=(\d+)/);
      if (m && renderDurationMs > 0) {
        const curMs = Number(m[1]) / 1000;
        const pct = Math.min(99, Math.max(1, Math.round((curMs / renderDurationMs) * 100)));
        options.onProgress?.(
          pct,
          `Rendering ${W}×${H} ${FPS}fps (${Math.round(curMs / 1000)}s / ${Math.round(renderDurationMs / 1000)}s)`
        );
      }
    });
    child.on("error", (err) => {
      try { fs.unlinkSync(scriptPath); } catch {}
      reject(err);
    });
    child.on("close", (code) => {
      try { fs.unlinkSync(scriptPath); } catch {}
      if (code !== 0) {
        reject(new Error(`FFmpeg render failed (code ${code}): ${stderr.slice(-800)}`));
        return;
      }
      options.onProgress?.(100, `Export complete (${W}×${H} @ ${FPS}fps)`);
      resolve({ outputPath, durationMs: renderDurationMs, width: W, height: H, fps: FPS });
    });
  });
}

export async function processMediaFfmpeg(
  inputPath: string,
  outputPath: string,
  options: {
    preset?: "loudnorm" | "voice_clean" | "upscale_4k" | "custom";
    videoFilter?: string;
    audioFilter?: string;
    fps?: number;
  }
): Promise<{ outputPath: string }> {
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  const preset = options.preset ?? "loudnorm";
  let vf = options.videoFilter;
  let af = options.audioFilter;

  if (preset === "loudnorm" && !af) {
    af = "loudnorm=I=-14:TP=-1.5:LRA=11";
  } else if (preset === "voice_clean" && !af) {
    af = "highpass=f=80,afftdn=nf=-25,loudnorm=I=-14:TP=-1.5:LRA=11";
  } else if (preset === "upscale_4k" && !vf) {
    vf = "scale=3840:2160:flags=lanczos:force_original_aspect_ratio=decrease,pad=3840:2160:(ow-iw)/2:(oh-ih)/2";
  }

  const args = ["-y", "-hide_banner", "-i", inputPath];
  if (vf) {
    args.push("-vf", vf, "-c:v", "libx264", "-preset", "veryfast", "-crf", "17", "-pix_fmt", "yuv420p");
    if (options.fps) args.push("-r", String(options.fps));
  } else {
    args.push("-c:v", "copy");
  }
  if (af) {
    args.push("-af", af, "-c:a", "aac", "-b:a", "256k");
  } else {
    args.push("-c:a", "copy");
  }
  args.push("-movflags", "+faststart", outputPath);

  const res = await runExec("ffmpeg", args);
  if (res.code !== 0) {
    throw new Error(`FFmpeg processing failed: ${res.stderr.slice(-600)}`);
  }
  return { outputPath };
}
