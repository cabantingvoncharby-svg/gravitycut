import fs from "node:fs";
import path from "node:path";
import {
  AspectRatio,
  ProjectDocument,
  ProjectDocumentSchema,
  SnapshotMeta,
  createEmptyProject,
  makeId,
} from "@gravitycut/core";

export interface HistoryEntry {
  id: string;
  label: string;
  actor: string;
  timestamp: string;
  before: ProjectDocument;
  after: ProjectDocument;
}

export class RevisionConflictError extends Error {
  public readonly expectedRevision: number;
  public readonly currentRevision: number;
  constructor(expected: number, current: number) {
    super(`Revision conflict: expected ${expected}, current is ${current}. Re-read project state before retrying.`);
    this.name = "RevisionConflictError";
    this.expectedRevision = expected;
    this.currentRevision = current;
  }
}

export class ProjectStore {
  private projectDir: string;
  private doc: ProjectDocument;
  private undoStack: HistoryEntry[] = [];
  private redoStack: HistoryEntry[] = [];
  private listeners = new Set<(event: { type: string; payload: unknown }) => void>();
  private readonly maxUndo = 100;

  constructor(initialDir: string) {
    this.projectDir = path.resolve(initialDir);
    this.doc = this.loadOrInit(this.projectDir, "Default Project", "16:9");
  }

  public onEvent(fn: (event: { type: string; payload: unknown }) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  public emit(type: string, payload: unknown): void {
    for (const fn of this.listeners) {
      try {
        fn({ type, payload });
      } catch {
        // ignore listener failure
      }
    }
  }

  public getProjectDir(): string {
    return this.projectDir;
  }

  public getInternalDir(): string {
    const dir = path.join(this.projectDir, ".gravitycut");
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  }

  public getSubdir(sub: "proxies" | "peaks" | "snapshots" | "frames" | "exports" | "transcripts" | "media"): string {
    const dir = sub === "media" || sub === "exports"
      ? path.join(this.projectDir, sub)
      : path.join(this.getInternalDir(), sub);
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  }

  public getDoc(): ProjectDocument {
    return this.doc;
  }

  public getUndoInfo(): { canUndo: boolean; canRedo: boolean; undoLabel?: string; redoLabel?: string; undoCount: number; redoCount: number } {
    return {
      canUndo: this.undoStack.length > 0,
      canRedo: this.redoStack.length > 0,
      undoLabel: this.undoStack[this.undoStack.length - 1]?.label,
      redoLabel: this.redoStack[this.redoStack.length - 1]?.label,
      undoCount: this.undoStack.length,
      redoCount: this.redoStack.length,
    };
  }

  private getProjectJsonPath(dir: string): string {
    return path.join(dir, "project.json");
  }

  private loadOrInit(dir: string, name: string, aspectRatio: AspectRatio): ProjectDocument {
    fs.mkdirSync(dir, { recursive: true });
    const file = this.getProjectJsonPath(dir);
    if (fs.existsSync(file)) {
      const raw = JSON.parse(fs.readFileSync(file, "utf-8"));
      return ProjectDocumentSchema.parse(raw);
    }
    const fresh = createEmptyProject(name, aspectRatio);
    this.writeAtomic(dir, fresh);
    return fresh;
  }

  private writeAtomic(dir: string, doc: ProjectDocument): void {
    fs.mkdirSync(dir, { recursive: true });
    const target = this.getProjectJsonPath(dir);
    const tmp = `${target}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(doc, null, 2), "utf-8");
    fs.renameSync(tmp, target);
  }

  public openOrCreate(dirPath: string, name?: string, aspectRatio: AspectRatio = "16:9"): ProjectDocument {
    this.projectDir = path.resolve(dirPath);
    this.doc = this.loadOrInit(this.projectDir, name || path.basename(this.projectDir), aspectRatio);
    this.undoStack = [];
    this.redoStack = [];
    this.emit("state_updated", {
      revision: this.doc.revision,
      actor: "system",
      label: `Opened project ${this.doc.project.name}`,
      doc: this.doc,
      undo: this.getUndoInfo(),
      projectDir: this.projectDir,
    });
    return this.doc;
  }

  public commit(
    nextDoc: ProjectDocument,
    options: {
      actor: string;
      label: string;
      expectedRevision?: number;
      recordUndo?: boolean;
    }
  ): ProjectDocument {
    if (
      options.expectedRevision !== undefined &&
      options.expectedRevision !== this.doc.revision
    ) {
      throw new RevisionConflictError(options.expectedRevision, this.doc.revision);
    }

    const validated = ProjectDocumentSchema.parse(nextDoc);
    const before = this.doc;
    this.doc = validated;
    this.writeAtomic(this.projectDir, this.doc);

    if (options.recordUndo !== false) {
      this.undoStack.push({
        id: makeId("hist"),
        label: options.label,
        actor: options.actor,
        timestamp: new Date().toISOString(),
        before,
        after: validated,
      });
      if (this.undoStack.length > this.maxUndo) {
        this.undoStack.shift();
      }
      this.redoStack = [];
    }

    this.emit("state_updated", {
      revision: this.doc.revision,
      actor: options.actor,
      label: options.label,
      doc: this.doc,
      undo: this.getUndoInfo(),
      projectDir: this.projectDir,
    });
    return this.doc;
  }

  /** Updates non-undoable background metadata (e.g. proxy ready, peaks ready) without clearing undo history */
  public patchMetadata(mutator: (draft: ProjectDocument) => void, label: string): ProjectDocument {
    const next = structuredClone(this.doc);
    mutator(next);
    next.revision += 1;
    next.project.updatedAt = new Date().toISOString();
    const validated = ProjectDocumentSchema.parse(next);
    this.doc = validated;
    this.writeAtomic(this.projectDir, this.doc);
    this.emit("state_updated", {
      revision: this.doc.revision,
      actor: "system",
      label,
      doc: this.doc,
      undo: this.getUndoInfo(),
      projectDir: this.projectDir,
    });
    return this.doc;
  }

  public undo(actor = "user"): { undone: boolean; label?: string; doc: ProjectDocument } {
    const entry = this.undoStack.pop();
    if (!entry) return { undone: false, doc: this.doc };
    this.redoStack.push(entry);
    const restored = structuredClone(entry.before);
    restored.revision = this.doc.revision + 1;
    restored.project.updatedAt = new Date().toISOString();
    this.doc = restored;
    this.writeAtomic(this.projectDir, this.doc);
    this.emit("state_updated", {
      revision: this.doc.revision,
      actor,
      label: `Undo: ${entry.label}`,
      doc: this.doc,
      undo: this.getUndoInfo(),
      projectDir: this.projectDir,
    });
    return { undone: true, label: entry.label, doc: this.doc };
  }

  public redo(actor = "user"): { redone: boolean; label?: string; doc: ProjectDocument } {
    const entry = this.redoStack.pop();
    if (!entry) return { redone: false, doc: this.doc };
    this.undoStack.push(entry);
    const restored = structuredClone(entry.after);
    restored.revision = this.doc.revision + 1;
    restored.project.updatedAt = new Date().toISOString();
    this.doc = restored;
    this.writeAtomic(this.projectDir, this.doc);
    this.emit("state_updated", {
      revision: this.doc.revision,
      actor,
      label: `Redo: ${entry.label}`,
      doc: this.doc,
      undo: this.getUndoInfo(),
      projectDir: this.projectDir,
    });
    return { redone: true, label: entry.label, doc: this.doc };
  }

  public listSnapshots(): SnapshotMeta[] {
    const dir = this.getSubdir("snapshots");
    const indexPath = path.join(dir, "index.json");
    if (!fs.existsSync(indexPath)) return [];
    try {
      return JSON.parse(fs.readFileSync(indexPath, "utf-8")) as SnapshotMeta[];
    } catch {
      return [];
    }
  }

  public createSnapshot(label: string, actor = "user"): SnapshotMeta {
    const dir = this.getSubdir("snapshots");
    const meta: SnapshotMeta = {
      id: makeId("snap"),
      label,
      revision: this.doc.revision,
      createdAt: new Date().toISOString(),
      actor,
    };
    fs.writeFileSync(path.join(dir, `${meta.id}.json`), JSON.stringify(this.doc, null, 2), "utf-8");
    const list = [meta, ...this.listSnapshots()];
    fs.writeFileSync(path.join(dir, "index.json"), JSON.stringify(list, null, 2), "utf-8");
    return meta;
  }

  public restoreSnapshot(snapId: string, actor = "user"): ProjectDocument {
    const dir = this.getSubdir("snapshots");
    const file = path.join(dir, `${snapId}.json`);
    if (!fs.existsSync(file)) {
      throw new Error(`Snapshot ${snapId} not found`);
    }
    const raw = JSON.parse(fs.readFileSync(file, "utf-8"));
    const restored = ProjectDocumentSchema.parse(raw);
    restored.revision = this.doc.revision + 1;
    restored.project.updatedAt = new Date().toISOString();
    return this.commit(restored, {
      actor,
      label: `Restored snapshot ${snapId}`,
      recordUndo: true,
    });
  }
}
