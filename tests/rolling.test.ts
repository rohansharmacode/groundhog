/** Rolling backtest (docs/rolling.md). Fake store, no database, no network. */
import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseQuestions } from "../lib/questions";
import { getRolling, getSets, postRolling, type RollingDeps, type RollingGroup, type RunProgress } from "../lib/rolling";
import type { Forecast, Question, Run } from "../lib/types";

const Q = (set: string, asOf: string, id: string, outcome: 0 | 1, market: number | null): Question =>
  ({ id, set_id: set, text: id, as_of: asOf, outcome, market_prob_at_as_of: market }) as unknown as Question;
const SETS: Record<string, Question[]> = {
  s1: [Q("s1", "2026-06-01T00:00:00Z", "a", 1, 0.6), Q("s1", "2026-06-01T00:00:00Z", "b", 0, 0.3)],
  s2: [Q("s2", "2026-09-01T00:00:00Z", "c", 1, 0.5)],
};
const fc = (run_id: string, question_id: string, probability: number): Forecast => ({ run_id, question_id, probability, rationale: "", model_cost_usd: "0" });

function fake(over: Partial<RollingDeps> = {}) {
  const groups = new Map<string, RollingGroup>();
  const progress = new Map<string, RunProgress>();
  let n = 0;
  const deps: RollingDeps = {
    authenticate: async (req) => {
      const a = req.headers.get("authorization");
      return a === "Bearer k1" ? { id: "acc_1" } : a === "Bearer k2" ? { id: "acc_2" } : null;
    },
    questionSet: async (id) => {
      if (!SETS[id]) throw new Error("no set");
      return SETS[id];
    },
    createRun: async (accountId, setId, model) => {
      const run = { id: `run_${++n}`, account_id: accountId, set_id: setId, as_of: SETS[setId][0].as_of, mode: "frozen", model, status: "created", contaminated: false } as Run;
      progress.set(run.id, { run, n_done: 0, n_total: SETS[setId].length });
      return run;
    },
    createGroup: async (g) => void groups.set(g.id, { ...g, runs: [] }),
    addRun: async (id, run_id, set_id) => void groups.get(id)!.runs.push({ run_id, set_id }),
    getGroup: async (id) => groups.get(id) ?? null,
    progress: async (ids) => ids.map((i) => progress.get(i)!),
    forecasts: async () => [],
    listSets: async () => Object.entries(SETS).reverse().map(([set_id, qs]) => ({ set_id, as_of: qs[0].as_of, count: qs.length })),
    ...over,
  };
  return { deps, groups, progress };
}
const post = (body: unknown, key = "k1") =>
  new Request("http://x/v1/rolling", { method: "POST", headers: { authorization: `Bearer ${key}` }, body: JSON.stringify(body) });
const get = (key?: string) => new Request("http://x/v1/rolling/r", key ? { headers: { authorization: `Bearer ${key}` } } : {});

describe("POST /v1/rolling", () => {
  it("creates one frozen run per set and returns ids", async () => {
    const { deps, groups } = fake();
    const r = await postRolling(post({ sets: ["s1", "s2"], model: "claude-haiku-5-5" }), deps);
    expect(r.status).toBe(201);
    const b = await r.json();
    expect(b.run_ids).toEqual(["run_1", "run_2"]);
    expect(groups.get(b.rolling_id)?.runs.map((x) => x.set_id)).toEqual(["s1", "s2"]);
  });
  it("rejects bad input and creates no run", async () => {
    const { deps, progress } = fake();
    expect((await postRolling(post({ sets: ["s1"] }, "bad"), deps)).status).toBe(401);
    expect((await postRolling(post({ sets: ["s1"], model: "gpt-5" }), deps)).status).toBe(400);
    for (const sets of [[], "s1", ["s1", "s1"], ["s1", "nope"], ["../x"]]) {
      expect((await postRolling(post({ sets, model: "claude-haiku-5-5" }), deps)).status).toBe(400);
    }
    expect((await postRolling(post({ sets: ["s1"], model: "claude-haiku-5-5", as_of: "2020-01-01" }), deps)).status).toBe(400);
    expect(progress.size).toBe(0);
  });
});

describe("group first", () => {
  it("creates the group before any run and keeps attached runs when a later run fails", async () => {
    const order: string[] = [];
    const base = fake();
    const deps: RollingDeps = {
      ...base.deps,
      createGroup: async (g) => { order.push("group"); await base.deps.createGroup(g); },
      createRun: async (a, s, m) => {
        order.push("run");
        if (s === "s2") throw new Error("boom");
        return base.deps.createRun(a, s, m);
      },
    };
    await expect(postRolling(post({ sets: ["s1", "s2"], model: "claude-haiku-5-5" }), deps)).rejects.toThrow("boom");
    expect(order).toEqual(["group", "run", "run"]);
    const [g] = [...base.groups.values()];
    expect(g.runs).toEqual([{ run_id: "run_1", set_id: "s1" }]);
  });
});

describe("GET /v1/rolling/{id}", () => {
  it("leaves contaminated cutoffs out of the mean but lists them", async () => {
    const { deps, progress } = fake({ forecasts: async () => [fc("run_1", "a", 0.9), fc("run_1", "b", 0.1), fc("run_2", "c", 0.0)] });
    const { rolling_id } = await (await postRolling(post({ sets: ["s1", "s2"], model: "claude-haiku-5-5" }), deps)).json();
    progress.get("run_1")!.n_done = 2;
    progress.get("run_2")!.n_done = 1;
    progress.get("run_2")!.run.contaminated = true;
    const b = await (await getRolling(get("k1"), rolling_id, deps)).json();
    expect(b.cutoffs).toHaveLength(2);
    expect(b.cutoffs[1]).toMatchObject({ status: "done", contaminated: true });
    expect(b.mean_excludes).toBe(1);
    expect(b.mean.brier).toBeCloseTo(0.01);
  });
  it("is owner only", async () => {
    const { deps } = fake();
    const { rolling_id } = await (await postRolling(post({ sets: ["s1"], model: "claude-haiku-5-5" }), deps)).json();
    expect((await getRolling(get(), rolling_id, deps)).status).toBe(401);
    expect((await getRolling(get("k2"), rolling_id, deps)).status).toBe(404);
    expect((await getRolling(get("k1"), "roll_missing", deps)).status).toBe(404);
    expect((await getRolling(get("k1"), rolling_id, deps)).status).toBe(200);
  });
  it("scores only done runs and averages over them", async () => {
    const { deps, progress } = fake({ forecasts: async () => [fc("run_1", "a", 0.9), fc("run_1", "b", 0.1), fc("run_2", "c", 0.0)] });
    const { rolling_id } = await (await postRolling(post({ sets: ["s1", "s2"], model: "claude-haiku-5-5" }), deps)).json();
    progress.get("run_1")!.n_done = 2;
    progress.get("run_2")!.n_done = 0; // pending: its forecast must not show
    let b = await (await getRolling(get("k1"), rolling_id, deps)).json();
    expect(b.n_cutoffs_done).toBe(1);
    expect(b.complete).toBe(false);
    expect(b.cutoffs[0]).toMatchObject({ status: "done", n_market: 2 });
    expect(b.cutoffs[0].brier).toBeCloseTo(0.01);
    expect(b.cutoffs[0].brier_market).toBeCloseTo((0.16 + 0.09) / 2);
    expect(b.cutoffs[1]).toMatchObject({ status: "pending", n_done: 0, n_total: 1, brier: null, brier_market: null });
    expect(b.mean.brier).toBeCloseTo(0.01);
    progress.get("run_2")!.n_done = 1;
    b = await (await getRolling(get("k1"), rolling_id, deps)).json();
    expect(b.complete).toBe(true);
    expect(b.cutoffs[1].brier).toBeCloseTo(1);
    expect(b.mean.brier).toBeCloseTo(0.505);
  });
  it("gives null mean when nothing is done and flags contamination", async () => {
    const { deps, progress } = fake();
    const { rolling_id } = await (await postRolling(post({ sets: ["s1"], model: "claude-haiku-5-5" }), deps)).json();
    progress.get("run_1")!.run.contaminated = true;
    const b = await (await getRolling(get("k1"), rolling_id, deps)).json();
    expect(b.mean.brier).toBeNull();
    expect(b.contaminated).toBe(true);
  });
});

describe("GET /v1/sets and data", () => {
  it("lists sets oldest first with as_of and count", async () => {
    const b = await (await getSets(fake().deps)).json();
    expect(b.sets).toEqual([
      { set_id: "s1", as_of: "2026-06-01T00:00:00Z", count: 2 },
      { set_id: "s2", as_of: "2026-09-01T00:00:00Z", count: 1 },
    ]);
  });
  it("every data/questions jsonl parses, has one as_of and matches its file name", () => {
    const files = readdirSync("data/questions").filter((f) => f.endsWith(".jsonl"));
    expect(files.length).toBeGreaterThanOrEqual(3);
    for (const f of files) {
      const qs = parseQuestions(readFileSync(`data/questions/${f}`, "utf8"));
      expect(qs.length).toBe(20);
      expect(new Set(qs.map((q) => q.as_of)).size).toBe(1);
      expect(new Set(qs.map((q) => q.set_id))).toEqual(new Set([f.replace(".jsonl", "")]));
    }
  });
});
