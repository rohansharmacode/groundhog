import type { ServedDocument } from "./types";
import type { FetchedPage, KeenableHit } from "./keenable";

/**
 * A served_documents row as stored. acquired_at is null when Keenable gives no date (live fetch).
 * Such a row is a leak: unknown counts as after the cutoff.
 */
export type StoredDocument = Omit<ServedDocument, "acquired_at"> & { acquired_at: string | null };

/** True when acquired_at is after as_of, or cannot be read. Unknown counts as a leak. */
export function isLeak(asOf: string, acquiredAt: string | null | undefined): boolean {
  if (!acquiredAt) return true;
  const a = Date.parse(acquiredAt);
  const c = Date.parse(asOf);
  if (Number.isNaN(a) || Number.isNaN(c)) return true;
  return a > c;
}

/** Leak audit: drop documents with acquired_at after as_of and count them (section 12). */
export function auditDocuments<D extends Pick<StoredDocument, "acquired_at">>(asOf: string, docs: D[]): { kept: D[]; dropped: number } {
  const kept = docs.filter((d) => !isLeak(asOf, d.acquired_at));
  return { kept, dropped: docs.length - kept.length };
}

export interface AuditContext {
  runId: string;
  questionId: string;
  toolCallId: string;
  asOf: string;
  mode: "frozen" | "live";
}

/** Build the served_documents rows for search hits or fetched pages. Pages need status ok. */
export function toServed(ctx: AuditContext, items: Array<KeenableHit | FetchedPage>): StoredDocument[] {
  return items
    .filter((i) => !("status" in i) || i.status === "ok")
    .map((i) => ({
      run_id: ctx.runId,
      question_id: ctx.questionId,
      tool_call_id: ctx.toolCallId,
      url: i.url,
      // Never "": the column is timestamptz, and an empty string is not a date.
      acquired_at: i.acquired_at || null,
      published_at: i.published_at,
      leaked: isLeak(ctx.asOf, i.acquired_at),
    }));
}

/**
 * Apply the mode rule. Frozen: drop leaks before the model sees them. Live: keep all, flag leaks.
 * Returns the items the model may see, the rows to store, and the counts.
 */
export function applyAudit<T extends KeenableHit | FetchedPage>(ctx: AuditContext, items: T[]) {
  const rows = toServed(ctx, items);
  // toServed drops non-ok pages, so pair each row with its item by identity.
  const eligible = items.filter((i) => !("status" in i) || i.status === "ok");
  const leakedItems = new Set<T>(eligible.filter((_, idx) => rows[idx]!.leaked));
  const leaked = leakedItems.size;
  const dropped = ctx.mode === "frozen" ? leaked : 0;
  const visible = ctx.mode === "frozen" ? items.filter((i) => !leakedItems.has(i)) : items;
  return { visible, rows, served: rows.length, leaked, dropped };
}
