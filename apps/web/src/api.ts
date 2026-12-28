import {
  AspectRatio,
  ExportQuality,
  ExportResolution,
  JobInfo,
  ProjectDocument,
  ResolutionTier,
  SnapshotMeta,
  TimelineOperation,
} from "@gravitycut/core";

export interface UndoInfo {
  canUndo: boolean;
  canRedo: boolean;
  undoLabel?: string;
  redoLabel?: string;
  undoCount: number;
  redoCount: number;
}

export interface ServerStateResponse {
  doc: ProjectDocument;
  undo: UndoInfo;
  projectDir: string;
  jobs: JobInfo[];
  snapshots: SnapshotMeta[];
}

async function reqJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) },
    ...init,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error((data as { error?: string }).error || `Request failed (${res.status})`);
  }
  return data as T;
}

export const api = {
  getState: () => reqJson<ServerStateResponse>("/api/state"),

  openProject: (dirPath: string, name?: string, aspectRatio?: AspectRatio) =>
    reqJson<{ doc: ProjectDocument; projectDir: string }>("/api/project/open", {
      method: "POST",
      body: JSON.stringify({ dirPath, name, aspectRatio }),
    }),

  importMediaPath: (filePath: string, addToTimeline = true, trackId?: string) =>
    reqJson<{ asset: unknown; jobId: string; doc: ProjectDocument }>("/api/media/import", {
      method: "POST",
      body: JSON.stringify({ filePath, addToTimeline, trackId, actor: "user" }),
    }),

  uploadMediaFile: async (file: File) => {
    const fd = new FormData();
    fd.append("file", file);
    const res = await fetch("/api/media/upload", { method: "POST", body: fd });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || "Upload failed");
    return data as { asset: unknown; jobId: string; doc: ProjectDocument };
  },

  getPeaks: (mediaId: string) =>
    reqJson<{ peaksPerSec: number; peaks: number[] }>(`/api/media/${mediaId}/peaks`),

  transcribeMedia: (
    mediaId: string,
    opts: { provider?: "faster-whisper" | "openai-whisper" | "srt" | "json" | "gemini"; model?: string; language?: string; inputPath?: string } = {}
  ) =>
    reqJson<{ jobId: string; status: string }>(`/api/media/${mediaId}/transcribe`, {
      method: "POST",
      body: JSON.stringify({ ...opts, wait: false, actor: "user" }),
    }),

  detectSilences: (
    mediaId: string,
    opts: { noiseDb?: number; minDurationSec?: number; maxPauseMs?: number; padMs?: number; applyToSequenceId?: string } = {}
  ) =>
    reqJson<{ silenceCount: number; totalSilenceMs: number; applied?: unknown }>(`/api/media/${mediaId}/silences`, {
      method: "POST",
      body: JSON.stringify({ ...opts, actor: "user" }),
    }),

  applyOps: (sequenceId: string, operations: TimelineOperation[], label: string, baseRevision?: number) =>
    reqJson<{ changed: boolean; revision: number; doc: ProjectDocument }>(
      `/api/sequences/${sequenceId}/ops`,
      {
        method: "POST",
        body: JSON.stringify({ operations, label, baseRevision, actor: "user" }),
      }
    ),

  resolveProposals: (sequenceId: string, proposalIds: string[], decision: "accepted" | "rejected") =>
    reqJson<{ resolvedCount: number; revision: number; doc: ProjectDocument }>(
      `/api/sequences/${sequenceId}/proposals/resolve`,
      {
        method: "POST",
        body: JSON.stringify({ proposalIds, decision, actor: "user" }),
      }
    ),

  createSequence: (body: {
    name: string;
    aspectRatio: AspectRatio;
    resolution?: ResolutionTier;
    fps?: number;
    sourceSequenceId?: string;
    startMs?: number;
    endMs?: number;
    mediaId?: string;
  }) =>
    reqJson<{ sequence: { id: string }; doc: ProjectDocument }>("/api/sequences", {
      method: "POST",
      body: JSON.stringify({ ...body, switchActive: true, actor: "user" }),
    }),

  activateSequence: (seqId: string) =>
    reqJson<{ activeSequenceId: string; doc: ProjectDocument }>(`/api/sequences/${seqId}/activate`, {
      method: "POST",
    }),

  undo: () => reqJson<{ undone: boolean; doc: ProjectDocument }>("/api/undo", { method: "POST", body: JSON.stringify({ actor: "user" }) }),
  redo: () => reqJson<{ redone: boolean; doc: ProjectDocument }>("/api/redo", { method: "POST", body: JSON.stringify({ actor: "user" }) }),

  createSnapshot: (label: string) =>
    reqJson<{ snapshot: SnapshotMeta; snapshots: SnapshotMeta[] }>("/api/snapshots", {
      method: "POST",
      body: JSON.stringify({ label, actor: "user" }),
    }),

  restoreSnapshot: (snapId: string) =>
    reqJson<{ doc: ProjectDocument }>(`/api/snapshots/${snapId}/restore`, {
      method: "POST",
      body: JSON.stringify({ actor: "user" }),
    }),

  renderExport: (
    seqId: string,
    opts: {
      fileName?: string;
      quality?: ExportQuality;
      resolution?: ExportResolution;
      fps?: number;
      startMs?: number;
      endMs?: number;
    }
  ) =>
    reqJson<{ jobId: string; outputPath: string }>(`/api/sequences/${seqId}/render`, {
      method: "POST",
      body: JSON.stringify({ ...opts, wait: false }),
    }),
};
