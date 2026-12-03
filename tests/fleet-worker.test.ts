import { describe, expect, it } from "vitest";
import type Anthropic from "@anthropic-ai/sdk";
import { MemoryRunnerDb, PassThroughMeter } from "../fleet/memory-db";
import { brierTable, buildWorkload, pool, splitEven, sumUsd, type ItemResult } from "../fleet/plan";
import { runItems, workerDeps } from "../fleet/worker";
import type { RunnerKeenable, RunnerModel } from "../lib/runner";
import type { Question, Run } from "../lib/types";

const Q = (id: string, outcome: 0 | 1): Question => ({
  id, set_id: "s1", as_of: "2026-09-01T00:00:00Z", text: `Will ${id}?`, resolution_criteria: "YES if so.",
  resolved_at: "2026-10-01T00:00:00Z", outcome, market_prob_at_as_of: null, source: "curated", source_url: "https://x", category: "t",
});
const RUN: Run = { id: "r1", account_id: "a", set_id: "s1", as_of: "2026-09-01T00:00:00Z", mode: "frozen", model: "m", status: "running", contaminated: false };

describe("fleet plan", () => {
  it("builds questions x models with a per-set limit", () => {
    const w = buildWorkload({ a: ["q1", "q2", "q3"], b: ["q1"] }, ["a", "b"], ["m1", "m2"], 2);
    expect(w).toHaveLength(6);
    expect(w[0]).toEqual({ set_id: "a", question_id: "q1", model: "m1" });
    expect(() => buildWorkload({}, ["x"], ["m"])).toThrow(/unknown set/);
  });

  it("splits evenly and never makes empty slices", () => {
    const s = splitEven([1, 2, 3, 4, 5, 6, 7], 3);
    expect(s.map((x) => x.length)).toEqual([3, 2, 2]);
    expect(splitEven([1, 2], 30)).toHaveLength(2);
  });

  it("pool keeps order and the concurrency cap", async () => {
    let live = 0;
    let peak = 0;
    const out = await pool([1, 2, 3, 4, 5], 2, async (x) => {
      live++;
      peak = Math.max(peak, live);
      await new Promise((r) => setTimeout(r, 5));
      live--;
      return x * 10;
    });
    expect(out).toEqual([10, 20, 30, 40, 50]);
    expect(peak).toBe(2);
  });

  it("sums USD strings exactly", () => {
    expect(sumUsd(["0.004000", "0.000001", null, "1.5"])).toBe("1.504001");
    expect(sumUsd([])).toBe("0.000000");
  });

  it("Brier per model per set", () => {
    const base = { stub: false, input_tokens: 0, output_tokens: 0, model_cost_usd: "0", keenable_cost_usd: "0", tool_calls: 0, start_ms: 0, end_ms: 0, attempts: 1, brier: null };
    const items: ItemResult[] = [
      { ...base, set_id: "s1", question_id: "q1", model: "m", probability: 0.8, outcome: 1, error: null },
      { ...base, set_id: "s1", question_id: "q2", model: "m", probability: 0.4, outcome: 0, error: null },
      { ...base, set_id: "s1", question_id: "q3", model: "m", probability: null, outcome: 1, error: "retry: x" },
    ];
    const t = brierTable(items);
    expect(t).toHaveLength(1);
    expect(t[0].n).toBe(2);
    expect(t[0].brier).toBeCloseTo((0.04 + 0.16) / 2);
    expect(t[0].errors).toBe(1);
  });
});

describe("fleet memory db", () => {
  it("claims once, fences saves on the token, and finishes", async () => {
    let now = 1000;
    const db = new MemoryRunnerDb(() => now);
    db.addRun(RUN, [Q("q1", 1)]);
    const row = await db.claimRunQuestion("r1", "q1", 5000);
    expect(row?.status).toBe("running");
    expect(await db.claimRunQuestion("r1", "q1", 5000)).toBeNull();
    const token = row!.claim_token!;
    expect(await db.saveRunQuestion({ ...row!, status: "running" }, "wrong")).toBe(false);
    expect(await db.saveRunQuestion({ ...row!, status: "queued", usage: { input_tokens: 5, output_tokens: 1 } }, token)).toBe(true);
    const again = await db.claimRunQuestion("r1", "q1", 5000);
    expect(again?.claim_token).not.toBe(token);
    expect(await db.saveRunQuestion({ ...row!, status: "running" }, token)).toBe(false);
    now += 10_000;
    const stale = await db.claimRunQuestion("r1", "q1", 5000);
    expect(stale).not.toBeNull();
    const f = { run_id: "r1", question_id: "q1", probability: 0.7, rationale: "", model_cost_usd: "0.000000" };
    expect(await db.finishRunQuestion({ ...stale!, status: "done" }, f, stale!.claim_token!)).toBe(true);
    expect((await db.getRunQuestion("r1", "q1"))?.status).toBe("done");
    expect(await db.getForecast("r1", "q1")).toEqual(f);
  });

  it("pass-through meter maps a throw to upstream_failed", async () => {
    const m = new PassThroughMeter();
    const req = { accountId: "a", runId: "r", questionId: "q", toolUseId: "t", kind: "search" as const, credits: 1 };
    const ok = await m.call(req, async () => ({ result: 1, cost_usd: "0.004000" }));
    expect(ok.ok).toBe(true);
    const bad = await m.call(req, async () => {
      throw new Error("down");
    });
    expect(bad.ok === false && bad.status === 502 && bad.body.code === "upstream_failed").toBe(true);
    expect(m.costs.get("r")).toEqual(["0.004000"]);
    expect(m.calls.get("r")).toBe(2);
  });
});

describe("fleet worker", () => {
  it("runs executeQuestion per item and reports forecast, Brier, tokens and costs", async () => {
    const keenable: RunnerKeenable = {
      search: async () => ({ results: [{ title: "t", url: "https://a.example", snippet: "s" }], costUsd: "0.004000", served: [] }),
      fetch: async () => ({ pages: [], costUsd: null, served: [] }),
    };
    let n = 0;
    const model: RunnerModel = {
      async createMessage(params) {
        const first = !JSON.stringify(params.messages).includes("tool_result");
        const content = first
          ? [{ type: "tool_use", id: `tu_${n++}`, name: "web_search", input: { query: "news" } }]
          : [{ type: "tool_use", id: `tu_${n++}`, name: "submit_forecast", input: { probability: 0.9, rationale: "r" } }];
        return { id: "m", type: "message", role: "assistant", model: "claude-haiku-5-5", content, stop_reason: "tool_use", stop_sequence: null,
          usage: { input_tokens: 1000, output_tokens: 100 } } as unknown as Anthropic.Message;
      },
    };
    const w = workerDeps({ stub: false, keenable, model });
    const qs = new Map([["s1/q1", Q("q1", 1)], ["s1/q2", Q("q2", 0)]]);
    const items = [
      { set_id: "s1", question_id: "q1", model: "claude-haiku-5-5" },
      { set_id: "s1", question_id: "q2", model: "claude-haiku-5-5" },
      { set_id: "s1", question_id: "missing", model: "claude-haiku-5-5" },
    ];
    const out = await runItems(items, qs, 2, w, false);
    expect(out[0].probability).toBe(0.9);
    expect(out[0].brier).toBeCloseTo(0.01);
    expect(out[1].brier).toBeCloseTo(0.81);
    expect(out[0].input_tokens).toBe(2000);
    expect(out[0].output_tokens).toBe(200);
    expect(out[0].model_cost_usd).toBe("0.000300");
    expect(out[0].keenable_cost_usd).toBe("0.004000");
    expect(out[0].tool_calls).toBe(1);
    expect(out[0].error).toBeNull();
    expect(out[2].error).toBe("question not found");
  });

  it("reports model cost from tokens for a failed item too", async () => {
    const keenable: RunnerKeenable = {
      search: async () => ({ results: [], costUsd: "0.004000", served: [] }),
      fetch: async () => ({ pages: [], costUsd: null, served: [] }),
    };
    let n = 0;
    // Never submits: the runner stops at the turn budget with an error.
    const model: RunnerModel = {
      async createMessage() {
        return { id: "m", type: "message", role: "assistant", model: "claude-haiku-5-5", stop_reason: "tool_use", stop_sequence: null,
          content: [{ type: "tool_use", id: `tu_${n++}`, name: "web_search", input: { query: `q${n}` } }],
          usage: { input_tokens: 1000, output_tokens: 100 } } as unknown as Anthropic.Message;
      },
    };
    const w = workerDeps({ stub: false, keenable, model });
    const [r] = await runItems([{ set_id: "s1", question_id: "q1", model: "claude-haiku-5-5" }], new Map([["s1/q1", Q("q1", 1)]]), 1, w, false);
    expect(r.probability).toBeNull();
    expect(r.error).toMatch(/turn budget/);
    expect(r.input_tokens).toBeGreaterThan(0);
    expect(r.model_cost_usd).not.toBe("0.000000");
  });
});
