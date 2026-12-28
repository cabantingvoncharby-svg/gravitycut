import {
  ProjectDocument,
  Proposal,
  ProposalAction,
  ProposalKind,
  TimelineOperation,
  makeId,
} from "./schema.js";
import { applyOperations } from "./engine.js";
import { mapSourceRangeToTimeline } from "./transcript.js";

export interface ProposalInput {
  kind: ProposalKind;
  mediaId: string;
  sourceStartMs: number;
  sourceEndMs: number;
  reason: string;
  transcriptExcerpt?: string;
  action?: ProposalAction;
}

export function createProposals(
  doc: ProjectDocument,
  sequenceId: string,
  options: {
    batchId?: string;
    createdBy: string;
    proposals: ProposalInput[];
  }
): { doc: ProjectDocument; batchId: string; created: Proposal[] } {
  const next = structuredClone(doc);
  const seq = next.sequences.find((s) => s.id === sequenceId);
  if (!seq) throw new Error(`Sequence ${sequenceId} not found`);

  const batchId = options.batchId ?? makeId("batch");
  const now = new Date().toISOString();
  const created: Proposal[] = [];

  for (const input of options.proposals) {
    if (input.sourceEndMs <= input.sourceStartMs) continue;
    const p: Proposal = {
      id: makeId("prop"),
      batchId,
      createdBy: options.createdBy,
      createdAt: now,
      kind: input.kind,
      status: "pending",
      mediaId: input.mediaId,
      sourceStartMs: Math.round(input.sourceStartMs),
      sourceEndMs: Math.round(input.sourceEndMs),
      reason: input.reason,
      transcriptExcerpt: input.transcriptExcerpt,
      action: input.action ?? { type: "cut_source_range", ripple: true },
    };
    seq.proposals.push(p);
    created.push(p);
  }

  if (created.length > 0) {
    next.revision += 1;
    next.project.updatedAt = now;
  }

  return { doc: next, batchId, created };
}

export function resolveProposalsBatch(
  doc: ProjectDocument,
  sequenceId: string,
  proposalIds: string[],
  decision: "accepted" | "rejected"
): { doc: ProjectDocument; resolvedCount: number; skippedIds: string[] } {
  let working = structuredClone(doc);
  const seq = working.sequences.find((s) => s.id === sequenceId);
  if (!seq) throw new Error(`Sequence ${sequenceId} not found`);

  const ops: TimelineOperation[] = [];
  const skippedIds: string[] = [];
  let resolvedCount = 0;

  for (const id of proposalIds) {
    const prop = seq.proposals.find((p) => p.id === id);
    if (!prop || prop.status !== "pending") {
      skippedIds.push(id);
      continue;
    }

    prop.status = decision;
    resolvedCount++;

    if (decision === "accepted") {
      if (prop.action.type === "cut_source_range") {
        ops.push({
          type: "cut_source_range",
          mediaId: prop.mediaId,
          sourceStartMs: prop.sourceStartMs,
          sourceEndMs: prop.sourceEndMs,
          ripple: prop.action.ripple ?? true,
        });
      } else if (prop.action.type === "set_transform") {
        const spans = mapSourceRangeToTimeline(seq, prop.mediaId, prop.sourceStartMs, prop.sourceEndMs);
        for (const span of spans) {
          ops.push({
            type: "set_clip_transform",
            clipId: span.clipId,
            transform: prop.action.transform,
          });
        }
      }
    }
  }

  if (resolvedCount === 0) {
    return { doc, resolvedCount: 0, skippedIds };
  }

  if (ops.length > 0) {
    const applied = applyOperations(working, sequenceId, ops);
    working = applied.doc;
    // Ensure revision increments at least once even if cut was already manually removed
    if (!applied.changed) {
      working.revision += 1;
      working.project.updatedAt = new Date().toISOString();
    }
  } else {
    working.revision += 1;
    working.project.updatedAt = new Date().toISOString();
  }

  return { doc: working, resolvedCount, skippedIds };
}
