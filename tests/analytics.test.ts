/** GET /v1/analytics math (docs/analytics.md). Fakes only: no database, no network. */
import { describe, expect, it } from "vitest";
import { buildAnalytics, calibrationBins, getAnalytics, markPareto, type DoneRun, type FeatureDeps } from "../lib/features-api";
import type { Forecast, Question } from "../lib/types";

const SET = "set_1";
const Q = (id: string, outcome: 0 | 1, market: number | null) => ({ id, set_id: SET, outcome, market_prob_at_as_of: market }) as unknown as Question;
const QS = [Q("q1", 1, 0.6), Q("q2", 0, 0.3)];
const rid = (n: number) => `run_${n}`;
const run = (n: number, p: Partial<DoneRun> = {}): DoneRun => ({
  id: rid(n), account_id: "acc_secret", set_id: SET, as_of: "2026-09-01T00:00:00Z", mode: "frozen", model: "claude-haiku-5-5",
  status: "done", contaminated: false, created_at: "2026-12-01T00:00:00Z", share_id: null, ...p,
});
const fc = (n: number, q: string, p: number): Forecast => ({ run_id: rid(n), question_id: q, probability: p, rationale: "secret", model_cost_usd: "0" });

describe("calibrationBins", () => {
  it("makes 10 bins, puts 1.0 in the last bin and keeps empty bins null", () => {
    const bins = calibrationBins([{ p: 0.05, outcome: 0 }, { p: 0.09, outcome: 1 }, { p: 1, outcome: 1 }, { p: 0.5, outcome: 1 }]);
    expect(bins).toHaveLength(10);
    expect(bins[0]).toMatchObject({ count: 2, observed_frequency: 0.5 });
    expect(bins[0].mean_forecast).toBeCloseTo(0.07, 10);
    expect(bins[5].count).toBe(1);
    expect(bins[9]).toMatchObject({ count: 1, mean_forecast: 1, observed_frequency: 1 });
    expect(bins[3]).toMatchObject({ count: 0, mean_forecast: null, observed_frequency: null });
  });
});

describe("markPareto", () => {
  it("drops a model that another model beats on cost and Brier", () => {
    const r = markPareto([
      { m: "cheap", mean_brier: 0.2, mean_credits_per_run: 5 },
      { m: "good", mean_brier: 0.1, mean_credits_per_run: 20 },
      { m: "bad", mean_brier: 0.25, mean_credits_per_run: 30 },
      { m: "tie", mean_brier: 0.2, mean_credits_per_run: 5 },
    ]);
    expect(Object.fromEntries(r.map((x) => [x.m, x.pareto]))).toEqual({ cheap: true, good: true, bad: false, tie: true });
  });
});

describe("buildAnalytics", () => {
  const runs = [
    run(1), run(2, { model: "claude-opus-5-5" }),
    run(3, { mode: "live" }), run(4, { model: "stub" }), run(5, { contaminated: true }), run(6, { set_id: "other" }),
  ];
  const fs = [
    fc(1, "q1", 0.9), fc(1, "q2", 0.1), fc(2, "q1", 0.7), fc(2, "q2", 0.3),
    ...[3, 4, 5, 6].flatMap((n) => [fc(n, "q1", 0), fc(n, "q2", 1)]),
  ];
  const credits = new Map([[rid(1), 10], [rid(2), 40], [rid(3), 999]]);
  const out = buildAnalytics(SET, QS, runs, fs, credits);

  it("counts only done, frozen, clean, non-stub runs", () => {
    expect(out.calibration.models.map((m) => m.model)).toEqual(["claude-haiku-5-5", "claude-opus-5-5"]);
    const haiku = out.calibration.models[0].bins;
    expect(haiku.reduce((s, b) => s + b.count, 0)).toBe(2);
    expect(haiku[9]).toMatchObject({ count: 1, observed_frequency: 1 });
  });
  it("gives the market baseline once per question", () => {
    expect(out.calibration.market.reduce((s, b) => s + b.count, 0)).toBe(2);
    expect(out.calibration.market[6]).toMatchObject({ count: 1, mean_forecast: 0.6, observed_frequency: 1 });
  });
  it("gives mean Brier, credits and the frontier", () => {
    const [haiku, opus] = out.frontier;
    expect(haiku).toMatchObject({ model: "claude-haiku-5-5", runs: 1, questions: 2, mean_credits_per_run: 10, mean_credits_per_question: 5, pareto: true });
    expect(haiku.mean_brier).toBeCloseTo(0.01, 10);
    expect(opus).toMatchObject({ model: "claude-opus-5-5", mean_credits_per_run: 40, pareto: false });
    expect(opus.mean_brier).toBeCloseTo(0.09, 10);
  });
  it("exposes no run id, account id or rationale", () => {
    const s = JSON.stringify(out);
    for (const bad of ["run_", "acc_secret", "secret", "share_id"]) expect(s).not.toContain(bad);
  });
  it("returns empty arrays when there are no runs", () => {
    const e = buildAnalytics(SET, QS, [], [], new Map());
    expect(e).toEqual({ set_id: SET, calibration: { models: [], market: [] }, frontier: [] });
  });
});

describe("GET /v1/analytics", () => {
  const deps = (runList: DoneRun[]): FeatureDeps =>
    ({
      questionSet: async (id: string) => {
        if (id !== SET) throw new Error("no set");
        return QS;
      },
      doneRuns: async () => runList,
      forecasts: async () => [],
      creditsByRun: async () => new Map(),
    }) as unknown as FeatureDeps;
  const get = (q: string) => new Request(`http://localhost/v1/analytics${q}`);
  it("needs no key and gives empty arrays for a set with no runs", async () => {
    const r = await getAnalytics(get(`?set=${SET}`), deps([]));
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ set_id: SET, calibration: { models: [], market: [] }, frontier: [] });
  });
  it("gives 400 for a missing or unknown set", async () => {
    expect((await getAnalytics(get(""), deps([]))).status).toBe(400);
    expect((await getAnalytics(get("?set=nope"), deps([]))).status).toBe(400);
  });
});
