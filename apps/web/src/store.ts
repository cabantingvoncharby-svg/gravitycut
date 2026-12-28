import { create } from "zustand";
import {
  JobInfo,
  ProjectDocument,
  Sequence,
  SnapshotMeta,
  TimelineOperation,
  getSequenceDurationMs,
} from "@gravitycut/core";
import { UndoInfo, api } from "./api";

export interface PreviewSkipRange {
  startMs: number;
  endMs: number;
  stopAtMs: number;
  mode: "cut" | "original";
}

interface EditorState {
  doc: ProjectDocument | null;
  undo: UndoInfo;
  projectDir: string;
  jobs: JobInfo[];
  snapshots: SnapshotMeta[];
  wsConnected: boolean;
  lastActivity: { actor: string; label: string; at: number } | null;
  errorBanner: string | null;

  // Player & UI state
  currentTimeMs: number;
  isPlaying: boolean;
  playbackRate: number;
  selectedClipId: string | null;
  selectedProposalId: string | null;
  pxPerSec: number;
  showSafeZones: boolean;
  rippleMode: boolean;
  previewSkip: PreviewSkipRange | null;
  peaksCache: Record<string, { peaksPerSec: number; peaks: number[] }>;

  // Actions
  init: () => void;
  setError: (err: string | null) => void;
  setCurrentTimeMs: (ms: number) => void;
  setIsPlaying: (playing: boolean) => void;
  setPlaybackRate: (rate: number) => void;
  setSelectedClipId: (id: string | null) => void;
  setSelectedProposalId: (id: string | null) => void;
  setPxPerSec: (px: number) => void;
  setShowSafeZones: (show: boolean) => void;
  setRippleMode: (ripple: boolean) => void;
  startProposalPreview: (startMs: number, endMs: number, mode: "cut" | "original") => void;
  clearProposalPreview: () => void;
  ensurePeaks: (mediaId: string) => Promise<void>;
  applyOps: (ops: TimelineOperation[], label: string) => Promise<void>;
  resolveProposals: (ids: string[], decision: "accepted" | "rejected") => Promise<void>;
  performUndo: () => Promise<void>;
  performRedo: () => Promise<void>;
}

let wsInstance: WebSocket | null = null;
let reconnectTimer: number | null = null;

export function getActiveSequence(doc: ProjectDocument | null): Sequence | null {
  if (!doc) return null;
  return doc.sequences.find((s) => s.id === doc.project.activeSequenceId) ?? doc.sequences[0] ?? null;
}

export const useEditorStore = create<EditorState>((set, get) => ({
  doc: null,
  undo: { canUndo: false, canRedo: false, undoCount: 0, redoCount: 0 },
  projectDir: "",
  jobs: [],
  snapshots: [],
  wsConnected: false,
  lastActivity: null,
  errorBanner: null,

  currentTimeMs: 0,
  isPlaying: false,
  playbackRate: 1,
  selectedClipId: null,
  selectedProposalId: null,
  pxPerSec: 60,
  showSafeZones: true,
  rippleMode: true,
  previewSkip: null,
  peaksCache: {},

  init: () => {
    const connect = () => {
      if (wsInstance && (wsInstance.readyState === WebSocket.OPEN || wsInstance.readyState === WebSocket.CONNECTING)) {
        return;
      }
      const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
      const wsUrl = `${proto}//${window.location.host}/ws`;
      const ws = new WebSocket(wsUrl);
      wsInstance = ws;

      ws.onopen = () => set({ wsConnected: true, errorBanner: null });
      ws.onclose = () => {
        set({ wsConnected: false });
        if (reconnectTimer) window.clearTimeout(reconnectTimer);
        reconnectTimer = window.setTimeout(connect, 1500);
      };
      ws.onerror = () => ws.close();

      ws.onmessage = (ev) => {
        try {
          const msg = JSON.parse(ev.data) as { type: string; payload: any };
          if (msg.type === "hello") {
            set({
              doc: msg.payload.doc,
              undo: msg.payload.undo,
              projectDir: msg.payload.projectDir,
              jobs: msg.payload.jobs ?? [],
              snapshots: msg.payload.snapshots ?? [],
            });
            for (const m of msg.payload.doc?.media ?? []) {
              if (m.peaksPath) get().ensurePeaks(m.id);
            }
          } else if (msg.type === "state_updated") {
            const nextDoc = msg.payload.doc as ProjectDocument;
            const activeSeq = getActiveSequence(nextDoc);
            const maxDur = activeSeq ? getSequenceDurationMs(activeSeq) : 0;
            set((s) => ({
              doc: nextDoc,
              undo: msg.payload.undo ?? s.undo,
              projectDir: msg.payload.projectDir ?? s.projectDir,
              currentTimeMs: Math.min(s.currentTimeMs, Math.max(0, maxDur)),
              lastActivity: {
                actor: msg.payload.actor ?? "system",
                label: msg.payload.label ?? "Updated",
                at: Date.now(),
              },
            }));
            for (const m of nextDoc.media) {
              if (m.peaksPath && !get().peaksCache[m.id]) {
                get().ensurePeaks(m.id);
              }
            }
          } else if (msg.type === "job_updated") {
            const job = msg.payload as JobInfo;
            set((s) => {
              const idx = s.jobs.findIndex((j) => j.id === job.id);
              const nextJobs = [...s.jobs];
              if (idx >= 0) nextJobs[idx] = job;
              else nextJobs.push(job);
              return { jobs: nextJobs.slice(-30) };
            });
          } else if (msg.type === "snapshots_updated") {
            set({ snapshots: msg.payload as SnapshotMeta[] });
          } else if (msg.type === "player_seek") {
            const { sequenceId, timeMs, play } = msg.payload as {
              sequenceId: string;
              timeMs: number;
              play?: boolean;
            };
            const curDoc = get().doc;
            if (curDoc && sequenceId && curDoc.project.activeSequenceId !== sequenceId) {
              api.activateSequence(sequenceId).catch(() => {});
            }
            set({
              currentTimeMs: Math.max(0, timeMs),
              isPlaying: Boolean(play),
              previewSkip: null,
            });
          }
        } catch {
          // ignore malformed event
        }
      };
    };

    // Initial REST fetch + WS connect
    api
      .getState()
      .then((st) => {
        set({
          doc: st.doc,
          undo: st.undo,
          projectDir: st.projectDir,
          jobs: st.jobs,
          snapshots: st.snapshots,
        });
        for (const m of st.doc.media) {
          if (m.peaksPath) get().ensurePeaks(m.id);
        }
      })
      .catch((e) => set({ errorBanner: String(e) }));

    connect();
  },

  setError: (errorBanner) => set({ errorBanner }),
  setCurrentTimeMs: (ms) => set({ currentTimeMs: Math.max(0, Math.round(ms)) }),
  setIsPlaying: (isPlaying) => set((s) => ({ isPlaying, previewSkip: isPlaying ? s.previewSkip : null })),
  setPlaybackRate: (playbackRate) => set({ playbackRate }),
  setSelectedClipId: (selectedClipId) => set({ selectedClipId }),
  setSelectedProposalId: (selectedProposalId) => set({ selectedProposalId }),
  setPxPerSec: (pxPerSec) => set({ pxPerSec: Math.max(8, Math.min(300, pxPerSec)) }),
  setShowSafeZones: (showSafeZones) => set({ showSafeZones }),
  setRippleMode: (rippleMode) => set({ rippleMode }),

  startProposalPreview: (startMs, endMs, mode) => {
    const preRoll = Math.max(0, startMs - 1800);
    const stopAtMs = endMs + 1800;
    set({
      currentTimeMs: preRoll,
      isPlaying: true,
      previewSkip: { startMs, endMs, stopAtMs, mode },
    });
  },

  clearProposalPreview: () => set({ previewSkip: null }),

  ensurePeaks: async (mediaId) => {
    if (get().peaksCache[mediaId]) return;
    try {
      const data = await api.getPeaks(mediaId);
      if (data.peaks.length > 0) {
        set((s) => ({ peaksCache: { ...s.peaksCache, [mediaId]: data } }));
      }
    } catch {
      // peaks optional
    }
  },

  applyOps: async (ops, label) => {
    const doc = get().doc;
    const seq = getActiveSequence(doc);
    if (!doc || !seq) return;
    try {
      await api.applyOps(seq.id, ops, label, doc.revision);
    } catch (e) {
      set({ errorBanner: String(e) });
    }
  },

  resolveProposals: async (ids, decision) => {
    const seq = getActiveSequence(get().doc);
    if (!seq || ids.length === 0) return;
    try {
      await api.resolveProposals(seq.id, ids, decision);
    } catch (e) {
      set({ errorBanner: String(e) });
    }
  },

  performUndo: async () => {
    try {
      await api.undo();
    } catch (e) {
      set({ errorBanner: String(e) });
    }
  },

  performRedo: async () => {
    try {
      await api.redo();
    } catch (e) {
      set({ errorBanner: String(e) });
    }
  },
}));
