import type { QuestionView, RunView } from "./api";

/** Outcomes show only once the run is done. The server hides them too; this is a second gate. */
export function gate(v: RunView | null): QuestionView[] {
  if (!v) return [];
  const revealed = v.run.status === "done";
  return v.questions.map((q) => (revealed || q.outcome === null ? q : { ...q, outcome: null }));
}

export interface LedgerRow { t: number; delta: number; balance: number }

/** Balance changes between polls. Consecutive debits within `mergeMs` merge into one row. */
export function ledger(pts: { t: number; v: number }[], mergeMs = 4000): LedgerRow[] {
  const rows: LedgerRow[] = [];
  for (let i = 1; i < pts.length; i++) {
    const d = pts[i]!.v - pts[i - 1]!.v;
    if (d === 0) continue;
    const last = rows[rows.length - 1];
    if (last && Math.sign(last.delta) === Math.sign(d) && d < 0 && pts[i]!.t - last.t <= mergeMs) {
      last.delta += d; last.balance = pts[i]!.v; last.t = pts[i]!.t;
    } else rows.push({ t: pts[i]!.t, delta: d, balance: pts[i]!.v });
  }
  return rows;
}

const cell = (v: unknown) => {
  const s = v === null || v === undefined ? "" : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/** Per question CSV for one run. Outcome is blank until the run is done. */
export function toCsv(v: RunView): string {
  const head = ["run_id", "mode", "question_id", "status", "probability", "market", "outcome", "brier", "queries", "hosts", "docs_served", "docs_leaked", "text"];
  const lines = gate(v).map((q) => [
    v.run.id, v.run.mode, q.question_id, q.status, q.probability, q.market_prob_at_as_of, q.outcome,
    q.outcome !== null && q.probability !== null ? ((q.probability - q.outcome) ** 2).toFixed(4) : "",
    q.queries.length, q.hosts.join(" "), q.docs_served, q.docs_leaked, q.text,
  ].map(cell).join(","));
  return [head.join(","), ...lines].join("\n");
}

export interface HistoryEntry {
  id: string; mode: "frozen" | "live"; model: string; t: number; status: string;
  n: number; done: number; brier: number | null; market: number | null; leaked: number; served: number; credits: number | null;
  replay: boolean; contaminated: boolean;
  /** Absent on entries saved before this field existed. */
  set_id?: string;
}

export function historyEntry(v: RunView, t: number): HistoryEntry {
  const done = v.questions.filter((q) => q.status === "done").length;
  return {
    id: v.run.id, set_id: v.run.set_id, mode: v.run.mode, model: v.run.model, t, status: v.run.status,
    n: v.questions.length, done,
    brier: v.score?.brier_agent_all ?? null, market: v.score?.brier_market ?? null,
    leaked: v.questions.reduce((s, q) => s + q.docs_leaked, 0),
    served: v.questions.reduce((s, q) => s + q.docs_served, 0),
    credits: v.score?.credits_spent ?? null, replay: v.replay, contaminated: v.run.contaminated,
  };
}

/** Insert or update by run id, newest first, capped. Keeps the first-seen time. */
export function upsertHistory(list: HistoryEntry[], e: HistoryEntry, cap = 30): HistoryEntry[] {
  const old = list.find((x) => x.id === e.id);
  const next = [{ ...e, t: old?.t ?? e.t }, ...list.filter((x) => x.id !== e.id)];
  return next.slice(0, cap);
}
