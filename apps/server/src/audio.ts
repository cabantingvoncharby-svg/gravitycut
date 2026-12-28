import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ANALYZE_WORKER_PATH = path.resolve(__dirname, "../../../workers/audio/analyze.py");

export interface LibrosaAnalysisResult {
  engine: "librosa";
  sampleRate: number;
  durationMs: number;
  bpm: number;
  beatCount: number;
  beatsMs: number[];
  onsetCount: number;
  onsetsMs: number[];
  emphasisMoments: Array<{ timeMs: number; energy: number }>;
  rms: { mean: number; std: number; max: number };
}

export async function runLibrosaAnalyzer(options: {
  inputPath: string;
  outputPath: string;
  minEmphasisGapSec?: number;
  topKEmphasis?: number;
}): Promise<LibrosaAnalysisResult> {
  if (!fs.existsSync(ANALYZE_WORKER_PATH)) {
    throw new Error(`Librosa worker not found at ${ANALYZE_WORKER_PATH}`);
  }
  fs.mkdirSync(path.dirname(options.outputPath), { recursive: true });

  const args = [
    ANALYZE_WORKER_PATH,
    "--input",
    options.inputPath,
    "--output",
    options.outputPath,
    "--min-emphasis-gap",
    String(options.minEmphasisGapSec ?? 2.0),
    "--top-k-emphasis",
    String(options.topKEmphasis ?? 12),
  ];

  return new Promise((resolve, reject) => {
    const child = spawn("python", args, {
      windowsHide: true,
      env: { ...process.env, PYTHONIOENCODING: "utf-8" },
    });
    let stderr = "";
    child.stderr.on("data", (d) => (stderr += d.toString("utf-8")));
    child.on("error", reject);
    child.on("close", (code) => {
      if (code !== 0) {
        reject(new Error(`Librosa analysis failed (code ${code}): ${stderr.slice(-600)}`));
        return;
      }
      try {
        resolve(JSON.parse(fs.readFileSync(options.outputPath, "utf-8")) as LibrosaAnalysisResult);
      } catch (err) {
        reject(new Error(`Invalid Librosa JSON output: ${String(err)}`));
      }
    });
  });
}
