import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Transcript, TranscriptSchema, makeId } from "@gravitycut/core";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WORKER_PATH = path.resolve(__dirname, "../../../workers/stt/transcribe.py");

export interface TranscribeOptions {
  inputPath: string;
  outputPath: string;
  mediaId: string;
  provider?: "faster-whisper" | "openai-whisper" | "srt" | "json" | "gemini";
  model?: string;
  language?: string;
  onProgress?: (pct: number, message: string) => void;
}

export async function runTranscribeWorker(options: TranscribeOptions): Promise<Transcript> {
  if (!fs.existsSync(WORKER_PATH)) {
    throw new Error(`STT worker not found at ${WORKER_PATH}`);
  }
  fs.mkdirSync(path.dirname(options.outputPath), { recursive: true });

  const args = [
    WORKER_PATH,
    "--input",
    options.inputPath,
    "--output",
    options.outputPath,
    "--media-id",
    options.mediaId,
    "--provider",
    options.provider ?? "faster-whisper",
    "--model",
    options.model ?? "small",
    "--language",
    options.language ?? "auto",
  ];

  return new Promise((resolve, reject) => {
    const child = spawn("python", args, {
      windowsHide: true,
      env: { ...process.env, PYTHONIOENCODING: "utf-8" },
    });

    let stderrBuf = "";
    let fullErr = "";

    child.stderr.on("data", (chunk: Buffer) => {
      const text = chunk.toString("utf-8");
      fullErr += text;
      stderrBuf += text;
      const lines = stderrBuf.split(/\r?\n/);
      stderrBuf = lines.pop() ?? "";
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed.startsWith("{")) continue;
        try {
          const evt = JSON.parse(trimmed) as { progress?: number; message?: string };
          if (typeof evt.progress === "number") {
            options.onProgress?.(evt.progress, evt.message ?? "Transcribing...");
          }
        } catch {
          // ignore non-json log line
        }
      }
    });

    child.on("error", reject);
    child.on("close", (code) => {
      if (code !== 0) {
        reject(new Error(`STT worker failed (code ${code}): ${fullErr.slice(-800)}`));
        return;
      }
      try {
        const raw = JSON.parse(fs.readFileSync(options.outputPath, "utf-8"));
        const parsed = TranscriptSchema.parse({
          ...raw,
          id: raw.id || makeId("tr"),
        });
        resolve(parsed);
      } catch (err) {
        reject(new Error(`Invalid transcript JSON output: ${String(err)}`));
      }
    });
  });
}
