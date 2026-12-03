/** Mock data for the v2 pages in NEXT_PUBLIC_MOCK=1. Every page shows a "Mock data" tag in this mode. Never used in production. */
import { MOCK_SET, mockApi } from "./mock";
import { ApiError, type Analytics, type Bin, type Leaderboard, type Leaks, type PublicApi, type PublicReport, type Rolling, type SetInfo } from "./public";

const SETS: SetInfo[] = [
  { set_id: "2026-06-01-mixed", as_of: "2026-06-01T00:00:00Z", count: 20 },
  { set_id: "2026-09-01-mixed", as_of: "2026-09-01T00:00:00Z", count: 20 },
  { set_id: "2026-10-01-mixed", as_of: "2026-10-01T00:00:00Z", count: 20 },
];
// Mock runs are on the demo set, so the share and leak pages list it too.
const ALL_SETS: SetInfo[] = [...SETS, { set_id: MOCK_SET.id, as_of: MOCK_SET.as_of, count: 8 }];

/** Small seeded noise, so each set looks a little different. */
function rnd(seed: string, i: number): number {
  let h = 2166136261;
  for (const c of `${seed}:${i}`) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return ((h >>> 0) % 1000) / 1000;
}

function lb(set: string): Leaderboard {
  const base: [string, number, number][] = [["claude-opus-5-5", 0.142, 3], ["claude-sonnet-5-5", 0.168, 2], ["claude-haiku-5-5", 0.203, 4]];
  const models = base.map(([model, b, runs], i) => {
    const best = +(b + (rnd(set, i) - 0.5) * 0.02).toFixed(3);
    const entry = (brier: number, share: string | null, hour: number) => ({
      share_id: share, brier, n: 20, n_market: 17, beat_market_count: Math.round(17 * (0.75 - brier * 1.6)),
      brier_agent_market_subset: +(brier - 0.004).toFixed(3), brier_market: 0.171, finished_at: `2026-12-03T0${hour}:1${i}:00Z`,
    });
    return { model, runs, best: entry(best, i === 0 ? "shr_mock" : null, 2 + i), latest: entry(+(best + 0.011 * (i + 1)).toFixed(3), null, 3 + i) };
  });
  return { set_id: set, models: models.sort((a, b) => a.best.brier - b.best.brier) };
}

function bins(seed: string, bias: number, spread: number): Bin[] {
  return Array.from({ length: 10 }, (_, i) => {
    const count = Math.round(2 + rnd(seed, i) * 9 + (i === 0 || i === 9 ? 6 : 0));
    const mf = (i + 0.3 + rnd(seed, i + 20) * 0.4) / 10;
    const of = Math.min(1, Math.max(0, mf + bias * (mf - 0.5) + (rnd(seed, i + 40) - 0.5) * spread));
    return { bin: i, lo: i / 10, hi: (i + 1) / 10, count, mean_forecast: +mf.toFixed(3), observed_frequency: +of.toFixed(3) };
  });
}

function analytics(set: string): Analytics {
  return {
    set_id: set,
    calibration: {
      models: [
        { model: "claude-opus-5-5", bins: bins(set + "o", 0.05, 0.12) },
        { model: "claude-sonnet-5-5", bins: bins(set + "s", -0.15, 0.16) },
        { model: "claude-haiku-5-5", bins: bins(set + "h", -0.35, 0.22) },
      ],
      market: bins(set + "m", 0.1, 0.1),
    },
    frontier: [
      { model: "claude-haiku-5-5", runs: 4, questions: 80, mean_brier: 0.203, mean_credits_per_run: 118, mean_credits_per_question: 5.9, pareto: true },
      { model: "claude-sonnet-5-5", runs: 2, questions: 40, mean_brier: 0.168, mean_credits_per_run: 164, mean_credits_per_question: 8.2, pareto: true },
      { model: "claude-opus-5-5", runs: 3, questions: 60, mean_brier: 0.142, mean_credits_per_run: 241, mean_credits_per_question: 12.1, pareto: true },
    ],
  };
}

async function report(share_id: string): Promise<PublicReport> {
  const runId = shares().find(([, s]) => s === share_id)?.[0] ?? (share_id === "shr_mock" ? "replay_frozen" : null);
  if (!runId) throw new ApiError(404, "not_found");
  const v = await mockApi.getRun(runId);
  return {
    run: { share_id, set_id: v.run.set_id, as_of: v.run.as_of, mode: v.run.mode, model: v.run.model, status: v.run.status, contaminated: v.run.contaminated },
    questions: v.questions.map(({ queries: _q, ...rest }) => rest),
    score: v.score, degraded: v.degraded, replay: v.replay,
  };
}

const SKEY = "groundhog.mock.shares";
function shares(): [string, string][] {
  try { return JSON.parse(sessionStorage.getItem(SKEY) ?? "[]") as [string, string][]; } catch { return []; }
}

const RKEY = "groundhog.mock.rolling";
function rollingStore(): Record<string, { model: string; sets: string[]; t0: number }> {
  try { return JSON.parse(sessionStorage.getItem(RKEY) ?? "{}"); } catch { return {}; }
}

async function leaks(set: string, model?: string): Promise<Leaks> {
  if (set === "2026-10-01-mixed") return { set_id: set, ready: false, questions: [] };
  const v = await mockApi.getRun("replay_live");
  const fv = await mockApi.getRun("replay_frozen");
  const qs = v.questions.map((q, i) => ({
    question_id: q.question_id, text: q.text,
    outcome: q.outcome, market_prob: q.market_prob_at_as_of,
    frozen_prob: fv.questions[i]?.probability ?? null, live_prob: q.probability,
    frozen_docs: 6, frozen_post_cutoff: 0,
    live_docs: 6 + (q.docs_leaked > 0 ? 3 : 0), live_post_cutoff: q.docs_leaked,
    top_live_leaks: q.hosts.slice(0, Math.min(3, q.docs_leaked)).map((h, k) => ({
      url: `https://${h}/2026/${9 + k}/mock-article-${i + 1}`, title: `${q.text.replace(/^Will /, "").replace(/\?$/, "")}: what happened`,
      host: h, published_at: `2026-${String(9 + k).padStart(2, "0")}-1${k}T08:00:00Z`, acquired_at: "2026-12-02T10:00:00Z", times_served: 3 - k,
    })),
  }));
  const sum = (f: (x: (typeof qs)[number]) => number) => qs.reduce((a, x) => a + f(x), 0);
  return {
    set_id: set, ready: true, model: model ?? "claude-haiku-5-5", frozen_share_id: "shr_mock", live_share_id: null, as_of: v.run.as_of,
    frozen_run_id: "replay_frozen", live_run_id: "replay_live",
    frozen_brier: fv.score?.brier_agent_all ?? null, live_brier: v.score?.brier_agent_all ?? null, market_brier: fv.score?.brier_market ?? null,
    n_scored: fv.score?.n_all,
    questions: qs,
    totals: { frozen_docs: sum((x) => x.frozen_docs), frozen_post_cutoff: 0, live_docs: sum((x) => x.live_docs), live_post_cutoff: sum((x) => x.live_post_cutoff) },
  };
}

export const mockPublic: PublicApi = {
  async sets() { return ALL_SETS; },
  async leaderboard(set) {
    if (set === MOCK_SET.id) return { set_id: set, models: [] };
    return lb(set);
  },
  leaks,
  async analytics(set) {
    if (set === MOCK_SET.id) return { set_id: set, calibration: { models: [], market: [] }, frontier: [] };
    return analytics(set);
  },
  async createKey() {
    await new Promise((r) => setTimeout(r, 500));
    return { api_key: "gh_mock_0000000000000000000000000000", account_id: "acc_mock", credit_account_id: "mock", balance: "20", seeded: true };
  },
  report,
  async share(run_id) {
    const list = shares();
    const hit = list.find(([r]) => r === run_id);
    if (hit) return { share_id: hit[1], path: `/v1/public/reports/${hit[1]}` };
    const id = `shr_${Array.from({ length: 32 }, (_, i) => "0123456789abcdef"[Math.floor(rnd(run_id + Date.now(), i) * 16)]).join("")}`;
    sessionStorage.setItem(SKEY, JSON.stringify([...list, [run_id, id]]));
    return { share_id: id, path: `/v1/public/reports/${id}` };
  },
  async startRolling(sets, model) {
    const id = `roll_mock_${Date.now().toString(36)}`;
    sessionStorage.setItem(RKEY, JSON.stringify({ ...rollingStore(), [id]: { model, sets, t0: Date.now() } }));
    return { rolling_id: id, run_ids: sets.map((_, i) => `run_mock_${i}`) };
  },
  async rolling(id): Promise<Rolling> {
    const g = rollingStore()[id];
    if (!g) throw new ApiError(404, "not_found");
    // Each cutoff takes 6 s in mock, one after the other.
    const el = (Date.now() - g.t0) / 1000;
    const cutoffs = g.sets.map((s, i) => {
      const doneQ = Math.max(0, Math.min(20, Math.floor((el - i * 6) / 0.3)));
      const done = doneQ === 20;
      const info = SETS.find((x) => x.set_id === s);
      const b = +(0.15 + rnd(s + g.model, 1) * 0.08).toFixed(3);
      return {
        set_id: s, run_id: `run_mock_${i}`, as_of: info?.as_of ?? "", status: done ? "done" as const : "pending" as const,
        n_done: doneQ, n_total: 20, contaminated: false,
        brier: done ? b : null, brier_market: done ? +(0.17 + rnd(s, 2) * 0.03).toFixed(3) : null,
        brier_agent_market_subset: done ? +(b - 0.005).toFixed(3) : null, n_market: done ? 17 : null,
      };
    });
    const d = cutoffs.filter((c) => c.status === "done");
    const mean = (f: (c: (typeof d)[number]) => number | null) => d.length ? +(d.reduce((a, c) => a + (f(c) ?? 0), 0) / d.length).toFixed(3) : null;
    return {
      rolling_id: id, model: g.model, n_cutoffs: cutoffs.length, n_cutoffs_done: d.length, mean_excludes: 0,
      complete: d.length === cutoffs.length, contaminated: false, cutoffs,
      mean: d.length ? { brier: mean((c) => c.brier)!, brier_market: mean((c) => c.brier_market), brier_agent_market_subset: mean((c) => c.brier_agent_market_subset) } : null,
    };
  },
};
