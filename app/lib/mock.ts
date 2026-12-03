import data from "../../fixtures/ui-mock.json";
import type { Run, ScoreCard } from "../../lib/types";
import type { Api, QuestionView, RunView } from "./api";
import { PaymentRequiredError } from "./errors";

/** In memory backend for NEXT_PUBLIC_MOCK=1. One question completes per execute call. */
let balance = 30;
const COST = 10;
const runs = new Map<string, { run: Run; done: number }>();
const N = data.questions.length;
for (const mode of ["frozen", "live"] as const) {
  const id = `replay_${mode}`;
  runs.set(id, {
    done: N,
    run: { id, account_id: "demo", set_id: data.set.id, as_of: data.set.as_of, mode, model: "mock", status: "done", contaminated: mode === "live" },
  });
}

// Keep mock state across a reload in this tab, so reload behaviour can be tested like the real server.
const KEY = "groundhog.mock";
function load() {
  try {
    const raw = typeof sessionStorage !== "undefined" ? sessionStorage.getItem(KEY) : null;
    if (!raw) return;
    const st = JSON.parse(raw) as { balance: number; runs: [string, { run: Run; done: number }][] };
    balance = st.balance;
    for (const [id, r] of st.runs) runs.set(id, r);
  } catch { /* ignore */ }
}
function save() {
  try { if (typeof sessionStorage !== "undefined") sessionStorage.setItem(KEY, JSON.stringify({ balance, runs: [...runs] })); } catch { /* ignore */ }
}
load();

type Q = (typeof data.questions)[number];

function score(mode: "frozen" | "live", n: number): ScoreCard {
  const pick = (q: Q) => (mode === "frozen" ? q.p_frozen : q.p_live);
  const qs = data.questions.slice(0, n);
  const mk = qs.filter((q) => q.market !== null);
  const brier = (f: (q: Q) => number, list: Q[]) =>
    list.reduce((s, q) => s + (f(q) - q.outcome) ** 2, 0) / Math.max(1, list.length);
  return {
    n_all: n,
    brier_agent_all: brier(pick, qs),
    n_market: mk.length,
    brier_agent_market_subset: brier(pick, mk),
    brier_market: brier((q) => q.market as number, mk),
    beat_market_count: mk.filter((q) => (pick(q) - q.outcome) ** 2 < ((q.market as number) - q.outcome) ** 2).length,
    docs_served: n * 6,
    docs_leaked: mode === "frozen" ? 0 : data.leaked_per_question.slice(0, n).reduce((a, b) => a + b, 0),
    credits_spent: n * COST,
    keenable_cost_usd: (n * 0.0045).toFixed(6),
  };
}

export const mockApi: Api = {
  async account() {
    return { balance: String(balance), credit_account_id: "mock" };
  },
  async createRun(set_id, mode, model) {
    const id = `run_${runs.size - 1}`;
    const run: Run = {
      id, account_id: "demo", set_id, as_of: data.set.as_of, mode, model,
      status: "running", contaminated: mode === "live",
    };
    runs.set(id, { run, done: 0 });
    save();
    return run;
  },
  async execute(run_id) {
    const r = runs.get(run_id);
    if (!r) throw new Error("no run");
    if (balance < COST) {
      throw new PaymentRequiredError({
        error: "payment_required", code: "insufficient_credits",
        balance: String(balance), required: String(COST),
        checkout_url: "https://example.invalid/mock-checkout",
        packs: [
          { id: "pack_1k", credits: 1000, price_usd: "10.00" },
        ],
      });
    }
    await new Promise((res) => setTimeout(res, 600 + Math.random() * 700));
    balance -= COST;
    r.done += 1;
    if (r.done === data.questions.length) r.run.status = "done";
    save();
  },
  async getRun(run_id): Promise<RunView> {
    const r = runs.get(run_id);
    if (!r) throw new Error("no run");
    const all = r.done === data.questions.length;
    const questions: QuestionView[] = data.questions.map((q, i) => ({
      question_id: q.id,
      text: q.text,
      status: i < r.done ? "done" : i === r.done ? "running" : "queued",
      queries: i <= r.done ? q.queries : [],
      hosts: i <= r.done ? q.hosts : [],
      probability: i < r.done ? (r.run.mode === "frozen" ? q.p_frozen : q.p_live) : null,
      market_prob_at_as_of: q.market,
      outcome: all ? (q.outcome as 0 | 1) : null,
      docs_served: i < r.done ? 6 : 0,
      docs_leaked: i < r.done && r.run.mode === "live" ? data.leaked_per_question[i] : 0,
    }));
    return {
      run: r.run, questions, replay: run_id.startsWith("replay_"), degraded: false,
      score: all ? score(r.run.mode, r.done) : null,
    };
  },
  async checkout(pack_id) {
    // Mock payment completes by itself after 4 s. Same single pack as lib/creem.ts.
    if (pack_id !== "pack_1k") throw new Error(`HTTP 400 on /checkout: unknown pack ${pack_id}`);
    setTimeout(() => { balance += 1000; save(); }, 4000);
    return { checkout_url: "https://example.invalid/mock-checkout" };
  },
  async confirmCheckout(checkout_id) {
    if (!checkout_id.startsWith("ch_")) throw new Error("HTTP 400 on /checkout/confirm");
    return { balance: String(balance) };
  },
};

export const MOCK_SET = data.set;
