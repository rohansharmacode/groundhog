import { brier } from "../lib/score";

/**
 * Pure helpers shared by the bench (orchestrator) and the worker (inside a sandbox).
 * No I/O here, so the unit tests cover them without network.
 */

/** The three cutoff sets in data/questions. */
export const DEFAULT_SETS = ["2026-06-01-mixed", "2026-09-01-mixed", "2026-10-01-mixed"];
export const DEFAULT_MODELS = ["claude-haiku-5-5"];

/** One unit of work: one question, one model. */
export interface WorkItem {
  set_id: string;
  question_id: string;
  model: string;
}

/** What the worker writes for each item. */
export interface ItemResult extends WorkItem {
  /** Stub model run: the forecast is a fixed number, not a model answer. */
  stub: boolean;
  probability: number | null;
  outcome: 0 | 1 | null;
  brier: number | null;
  input_tokens: number;
  output_tokens: number;
  model_cost_usd: string;
  keenable_cost_usd: string;
  tool_calls: number;
  start_ms: number;
  end_ms: number;
  attempts: number;
  error: string | null;
}

export interface WorkerOutput {
  host: string;
  stub: boolean;
  concurrency: number;
  started_ms: number;
  finished_ms: number;
  items: ItemResult[];
}

/** Questions x models, in a stable order: set, then question, then model. */
export function buildWorkload(questionIdsBySet: Record<string, string[]>, sets: string[], models: string[], limitPerSet?: number): WorkItem[] {
  const out: WorkItem[] = [];
  for (const set_id of sets) {
    const ids = questionIdsBySet[set_id];
    if (!ids) throw new Error(`unknown set ${set_id}`);
    const take = limitPerSet && limitPerSet > 0 ? ids.slice(0, limitPerSet) : ids;
    for (const question_id of take) for (const model of models) out.push({ set_id, question_id, model });
  }
  return out;
}

/**
 * Split into n slices of near-equal size. Round robin, so each slice mixes sets and models.
 * Never returns an empty slice: n is capped at the item count.
 */
export function splitEven<T>(items: T[], n: number): T[][] {
  const k = Math.max(1, Math.min(n, items.length));
  const out: T[][] = Array.from({ length: k }, () => []);
  items.forEach((it, i) => out[i % k].push(it));
  return out;
}

/** Run fn over items with at most `concurrency` in flight. Keeps input order in the output. */
export async function pool<T, R>(items: T[], concurrency: number, fn: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const lanes = Array.from({ length: Math.max(1, Math.min(concurrency, items.length)) }, async () => {
    for (;;) {
      const i = next++;
      if (i >= items.length) return;
      out[i] = await fn(items[i], i);
    }
  });
  await Promise.all(lanes);
  return out;
}

/** Sum 6-decimal USD strings without float drift. */
export function sumUsd(values: Array<string | null | undefined>): string {
  let micro = 0n;
  for (const v of values) {
    if (!v) continue;
    const m = /^(-?)(\d+)(?:\.(\d{0,6})\d*)?$/.exec(v.trim());
    if (!m) continue;
    const n = BigInt(m[2]) * 1_000_000n + BigInt((m[3] ?? "").padEnd(6, "0") || "0");
    micro += m[1] === "-" ? -n : n;
  }
  const neg = micro < 0n;
  const s = (neg ? -micro : micro).toString().padStart(7, "0");
  return `${neg ? "-" : ""}${s.slice(0, -6)}.${s.slice(-6)}`;
}

export interface BrierRow {
  model: string;
  set_id: string;
  n: number;
  brier: number | null;
  errors: number;
}

/** Brier per model per cutoff set, from lib/score.ts brier(). */
export function brierTable(items: ItemResult[]): BrierRow[] {
  const groups = new Map<string, ItemResult[]>();
  for (const it of items) {
    const k = `${it.model}\u0000${it.set_id}`;
    groups.set(k, [...(groups.get(k) ?? []), it]);
  }
  return [...groups.entries()]
    .map(([k, list]) => {
      const [model, set_id] = k.split("\u0000");
      const pairs = list
        .filter((x) => x.probability !== null && x.outcome !== null)
        .map((x) => ({ p: x.probability as number, outcome: x.outcome as 0 | 1 }));
      return { model, set_id, n: pairs.length, brier: pairs.length ? brier(pairs) : null, errors: list.filter((x) => x.error).length };
    })
    .sort((a, b) => (a.model + a.set_id).localeCompare(b.model + b.set_id));
}

/** VM cost estimate at the per-hour list price. */
export function vmCostUsd(vmSeconds: number, usdPerHour: number): number {
  return (vmSeconds / 3600) * usdPerHour;
}

/** List price per hour of each boat type (boat llms.txt, 2026-12-03). */
export const BOAT_USD_PER_HOUR: Record<string, number> = { small: 0.018, default: 0.036, large: 0.072, xlarge: 0.2 };
