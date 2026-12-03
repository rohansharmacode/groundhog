/** Client for the v2 routes (docs/api-v2.md, docs/rolling.md, docs/analytics.md).
 * Public routes go straight to /v1 on the same origin, so POST /v1/keys counts the caller's own IP.
 * Owner routes (share, rolling) go through the /api/ui proxy, which adds the demo key on the server. */
import type { RunMode, ScoreCard } from "../../lib/types";
import { MOCK, type QuestionView } from "./api";
import { mockPublic } from "./mock-public";

export const MODELS = ["claude-haiku-5-5", "claude-sonnet-5-5", "claude-opus-5-5", "glm-5-4", "kimi-k3-1-pro", "deepseek-4-1-flash-1017"] as const;
export type Model = (typeof MODELS)[number];
export const MODEL_LABEL: Record<string, string> = {
  "claude-haiku-5-5": "Haiku 5.5",
  "claude-sonnet-5-5": "Sonnet 5.5",
  "claude-opus-5-5": "Opus 5.5",
  "glm-5-4": "GLM 5.4 (Verda)",
  "kimi-k3-1-pro": "Kimi K3.1 Pro (Verda)",
  "deepseek-4-1-flash-1017": "DeepSeek V4.1 Flash (Verda)",
};
export const modelLabel = (m: string) => MODEL_LABEL[m] ?? m;

export interface SetInfo { set_id: string; as_of: string; count: number }

export interface LbEntry {
  share_id: string | null; brier: number; n: number; n_market: number; beat_market_count: number;
  brier_agent_market_subset: number | null; brier_market: number | null; finished_at: string;
}
export interface LbModel { model: string; runs: number; best: LbEntry; latest: LbEntry }
export interface Leaderboard { set_id: string; models: LbModel[] }

export interface LeakDoc { url: string; title: string | null; host: string; published_at: string | null; acquired_at: string | null; times_served: number }
export interface LeakQuestion {
  question_id: string; text: string;
  /** Resolved outcome, market price at the cutoff, and each run's forecast. Null when missing. */
  outcome?: 0 | 1 | null; market_prob?: number | null; frozen_prob?: number | null; live_prob?: number | null;
  frozen_docs: number; frozen_post_cutoff: number; live_docs: number; live_post_cutoff: number;
  top_live_leaks: LeakDoc[];
}
export interface Leaks {
  set_id: string; ready: boolean; model?: string; frozen_share_id?: string | null; live_share_id?: string | null; as_of?: string;
  frozen_run_id?: string; live_run_id?: string;
  frozen_brier?: number | null; live_brier?: number | null; market_brier?: number | null; n_scored?: number;
  questions: LeakQuestion[];
  totals?: { frozen_docs: number; frozen_post_cutoff: number; live_docs: number; live_post_cutoff: number };
}

export interface Bin { bin: number; lo: number; hi: number; count: number; mean_forecast: number | null; observed_frequency: number | null }
export interface FrontierRow { model: string; runs: number; questions: number; mean_brier: number; mean_credits_per_run: number; mean_credits_per_question: number; pareto: boolean }
export interface Analytics { set_id: string; calibration: { models: { model: string; bins: Bin[] }[]; market: Bin[] }; frontier: FrontierRow[] }

export interface NewKey { api_key: string; account_id: string; credit_account_id: string; balance: string; seeded?: boolean }

export interface PublicReport {
  run: { share_id: string; set_id: string; as_of: string; mode: RunMode; model: string; status: string; contaminated: boolean };
  questions: Omit<QuestionView, "queries">[];
  score: ScoreCard | null;
  degraded: boolean;
  replay: boolean;
}

export interface RollingCutoff {
  set_id: string; run_id: string; as_of: string; status: "done" | "pending"; n_done: number; n_total: number; contaminated: boolean;
  brier: number | null; brier_market: number | null; brier_agent_market_subset: number | null; n_market: number | null;
}
export interface Rolling {
  rolling_id: string; model: string; n_cutoffs: number; n_cutoffs_done: number; mean_excludes: number; complete: boolean; contaminated: boolean;
  cutoffs: RollingCutoff[];
  mean: { brier: number; brier_market: number | null; brier_agent_market_subset: number | null } | null;
}

/** An API error with the contract's code, for plain messages in the UI. */
export class ApiError extends Error {
  constructor(public status: number, public code: string, public retryAfter?: number) {
    super(`HTTP ${status}${code ? ` ${code}` : ""}`);
  }
}

async function get<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, { cache: "no-store", ...init, headers: { "content-type": "application/json", ...(init?.headers ?? {}) } });
  if (!res.ok) {
    let code = "";
    try { code = ((await res.json()) as { code?: string; error?: string }).code ?? ""; } catch { /* not json */ }
    const ra = Number(res.headers.get("retry-after"));
    throw new ApiError(res.status, code, Number.isFinite(ra) && ra > 0 ? ra : undefined);
  }
  return (await res.json()) as T;
}

const q = (s: string) => encodeURIComponent(s);

export interface PublicApi {
  sets(): Promise<SetInfo[]>;
  leaderboard(set: string): Promise<Leaderboard>;
  leaks(set: string, model?: string): Promise<Leaks>;
  analytics(set: string): Promise<Analytics>;
  createKey(): Promise<NewKey>;
  report(share_id: string): Promise<PublicReport>;
  /** Owner route through the proxy. Idempotent. */
  share(run_id: string): Promise<{ share_id: string; path: string }>;
  startRolling(sets: string[], model: string): Promise<{ rolling_id: string; run_ids: string[] }>;
  rolling(id: string): Promise<Rolling>;
}

const real: PublicApi = {
  sets: async () => (await get<{ sets: SetInfo[] }>("/v1/sets")).sets,
  leaderboard: (set) => get(`/v1/leaderboard?set=${q(set)}`),
  leaks: (set, model) => get(`/v1/leaks?set=${q(set)}${model ? `&model=${q(model)}` : ""}`),
  analytics: (set) => get(`/v1/analytics?set=${q(set)}`),
  createKey: () => get("/v1/keys", { method: "POST" }),
  report: (id) => get(`/v1/public/reports/${q(id)}`),
  share: (id) => get(`/api/ui/runs/${q(id)}/share`, { method: "POST" }),
  startRolling: (sets, model) => get("/api/ui/rolling", { method: "POST", body: JSON.stringify({ sets, model }) }),
  rolling: (id) => get(`/api/ui/rolling/${q(id)}`),
};

export const pub: PublicApi = MOCK ? mockPublic : real;

/** Plain message for an API error code from the contracts. */
export function errText(e: unknown): string {
  if (e instanceof ApiError) {
    const m: Record<string, string> = {
      too_many_keys: "Key limit reached: 5 keys per hour from one network. Try again later.",
      creem_unavailable: "The credit service did not answer. No key was made. Try again in a minute.",
      unknown_set: "This question set does not exist.",
      missing_set: "Pick a question set.",
      invalid_model: "This model is not on the allow-list.",
      not_found: "Not found. The link is wrong, or the run was not shared.",
    };
    return m[e.code] ?? (e.status === 404 ? m.not_found! : e.message);
  }
  return e instanceof Error ? e.message : String(e);
}

/** "2026-09-01-mixed" to "1 Sep 2026". Falls back to the id. */
export function setLabel(s: SetInfo | string): string {
  const id = typeof s === "string" ? s : s.set_id;
  const d = new Date(typeof s === "string" ? id.slice(0, 10) : s.as_of);
  if (Number.isNaN(d.getTime())) return id;
  return d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
}
