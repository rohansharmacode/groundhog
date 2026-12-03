import { describe, expect, it } from "vitest";
import type Anthropic from "@anthropic-ai/sdk";
import {
  BUDGET,
  executeQuestion,
  modelCostUsd,
  type MeterBegin,
  type PendingToolUse,
  type RunnerDeps,
} from "../lib/runner";
import type { Forecast, PaymentRequired, Question, Run, RunQuestion, ToolCall, ToolCallKind } from "../lib/types";

// ---------------------------------------------------------------- mocks

const RUN: Run = {
  id: "run_1", account_id: "acc_1", set_id: "set_1", as_of: "2026-09-01T00:00:00Z",
  mode: "frozen", model: "claude-haiku-5-5", status: "running", contaminated: false,
};
const Q: Question = {
  id: "q_1", set_id: "set_1", as_of: "2026-09-01T00:00:00Z", text: "Will X happen?",
  resolution_criteria: "YES if X.", resolved_at: "2026-10-01T00:00:00Z", outcome: 1,
  market_prob_at_as_of: 0.4, source: "curated", source_url: "https://example.com", category: "test",
};

/** Section 9 semantics in memory. Integer credits. */
class FakeMeter {
  balance: number;
  rows = new Map<string, ToolCall>();
  debits: string[] = [];
  reversals: string[] = [];
  beginCalls: string[] = [];
  constructor(balance: number) {
    this.balance = balance;
  }
  credit(n: number) {
    this.balance += n;
  }
  async begin(key: string, runId: string, questionId: string, kind: ToolCallKind, credits: number): Promise<MeterBegin> {
    this.beginCalls.push(key);
    const row = this.rows.get(key);
    if (row?.state === "settled") return { status: "settled", result: row.result };
    if (this.balance < credits) {
      const body: PaymentRequired = {
        error: "payment_required", code: "insufficient_credits", balance: String(this.balance),
        required: String(credits), checkout_url: "https://checkout.test/x",
        packs: [{ id: "pack_1k", credits: 1000, price_usd: "10.00" }],
      };
      return { status: "payment_required", body };
    }
    this.balance -= credits;
    this.debits.push(key);
    this.rows.set(key, { id: key, run_id: runId, question_id: questionId, kind, credits, keenable_cost_usd: null, state: "debited", result: null });
    return { status: "debited" };
  }
  async settle(key: string, cost: string, result: unknown) {
    const row = this.rows.get(key)!;
    row.state = "settled";
    row.keenable_cost_usd = cost;
    row.result = result;
  }
  async reverse(key: string) {
    const row = this.rows.get(key)!;
    this.balance += row.credits;
    row.state = "reversed";
    this.reversals.push(key);
  }
}

class FakeDb {
  rq: RunQuestion = { run_id: RUN.id, question_id: Q.id, status: "queued", transcript: [], pending_tool_use: null };
  forecast: Forecast | null = null;
  run = RUN;
  async getRun(id: string) { return id === this.run.id ? this.run : null; }
  async getQuestion(id: string) { return id === Q.id ? Q : null; }
  async getRunQuestion() { return structuredClone(this.rq); }
  async claimRunQuestion() {
    if (this.rq.status !== "queued" && this.rq.status !== "paused_payment") return null;
    this.rq.status = "running";
    return structuredClone(this.rq);
  }
  async saveRunQuestion(row: RunQuestion) { this.rq = structuredClone(row); }
  async saveForecast(f: Forecast) { this.forecast = f; }
  async getForecast() { return this.forecast; }
}

class FakeKeenable {
  searches: string[] = [];
  fetches: string[][] = [];
  failNext = false;
  async search(i: { query: string }) {
    if (this.failNext) { this.failNext = false; throw new Error("keenable down"); }
    this.searches.push(i.query);
    return { results: [{ url: `https://news.test/${this.searches.length}`, title: i.query }], costUsd: "0.004500" };
  }
  async fetch(i: { urls: string[] }) {
    this.fetches.push(i.urls);
    return { pages: i.urls.map((u) => ({ url: u, not_captured: false, content: `text of ${u}` })), costUsd: "0.001000" };
  }
}

type Turn = Array<{ id: string; name: string; input: unknown }>;
class ScriptedModel {
  calls: Anthropic.MessageCreateParamsNonStreaming[] = [];
  constructor(private script: (n: number) => Turn) {}
  async createMessage(params: Anthropic.MessageCreateParamsNonStreaming): Promise<Anthropic.Message> {
    this.calls.push(structuredClone(params));
    const turn = this.script(this.calls.length);
    return {
      id: `msg_${this.calls.length}`, type: "message", role: "assistant", model: params.model,
      content: turn.map((t) => ({ type: "tool_use", id: t.id, name: t.name, input: t.input })),
      stop_reason: "tool_use", stop_sequence: null,
      usage: { input_tokens: 1000, output_tokens: 100 },
    } as unknown as Anthropic.Message;
  }
}

function setup(balance: number, script: (n: number) => Turn) {
  const db = new FakeDb();
  const meter = new FakeMeter(balance);
  const keenable = new FakeKeenable();
  const model = new ScriptedModel(script);
  const deps = { db, meter, keenable, model } as unknown as RunnerDeps;
  return { db, meter, keenable, model, deps };
}

const submit = (id: string): Turn => [{ id, name: "submit_forecast", input: { probability: 0.7, rationale: "r" } }];

function toolResultIds(params: Anthropic.MessageCreateParamsNonStreaming): string[][] {
  return params.messages
    .filter((m) => m.role === "user" && Array.isArray(m.content))
    .map((m) => (m.content as Anthropic.ContentBlockParam[]).filter((b) => b.type === "tool_result").map((b) => (b as Anthropic.ToolResultBlockParam).tool_use_id));
}

// ---------------------------------------------------------------- tests

describe("runner pause and resume (sections 8 and 9)", () => {
  it("pauses at zero balance and resumes after a credit without repeating a debited tool call", async () => {
    const { db, meter, keenable, model, deps } = setup(2, (n) => {
      if (n === 1) return [{ id: "tu_1", name: "web_search", input: { query: "x news" } }];
      if (n === 2) return [
        { id: "tu_2", name: "read_pages", input: { urls: ["https://news.test/1"] } },
        { id: "tu_3", name: "web_search", input: { query: "x polls" } },
      ];
      return submit("tu_4");
    });

    const first = await executeQuestion(deps, RUN.id, Q.id);
    expect(first.kind).toBe("payment_required");
    if (first.kind === "payment_required") expect(first.body.balance).toBe("0");
    expect(db.rq.status).toBe("paused_payment");
    expect((db.rq.pending_tool_use as PendingToolUse).tool_use.id).toBe("tu_3");
    expect(meter.balance).toBe(0);
    expect(model.calls).toHaveLength(2);

    // Retry before payment: still 402, no model call, no new debit.
    const again = await executeQuestion(deps, RUN.id, Q.id);
    expect(again.kind).toBe("payment_required");
    expect(model.calls).toHaveLength(2);
    expect(meter.debits).toHaveLength(2);

    meter.credit(5);
    const second = await executeQuestion(deps, RUN.id, Q.id);
    expect(second.kind).toBe("forecast");
    if (second.kind === "forecast") expect(second.forecast.probability).toBe(0.7);

    // Every billable call debited exactly once.
    const key = (id: string) => `${RUN.id}:${Q.id}:${id}`;
    expect(meter.debits).toEqual([key("tu_1"), key("tu_2"), key("tu_3")]);
    expect(meter.beginCalls.filter((k) => k === key("tu_2"))).toHaveLength(1);
    expect(meter.balance).toBe(4);
    expect(keenable.searches).toEqual(["x news", "x polls"]);
    expect(keenable.fetches).toHaveLength(1);

    // The model was not asked to repeat turn 2. Turn 3 sees both results of turn 2 in one message.
    expect(model.calls).toHaveLength(3);
    expect(toolResultIds(model.calls[2])).toEqual([["tu_1"], ["tu_2", "tu_3"]]);
    expect(db.rq.status).toBe("done");
    expect(db.rq.pending_tool_use).toBeNull();

    // A finished question returns the stored forecast and bills nothing.
    const third = await executeQuestion(deps, RUN.id, Q.id);
    expect(third.kind).toBe("forecast");
    expect(meter.debits).toHaveLength(3);
    expect(model.calls).toHaveLength(3);
  });

  it("after a crash with no pending row, a settled call returns the stored result and bills nothing", async () => {
    const { db, meter, keenable, model, deps } = setup(5, 
      () => submit("tu_2"),
    );
    // Simulate: turn 1 ran and settled, then the process died before the results were saved.
    const tu = { type: "tool_use", id: "tu_1", name: "web_search", input: { query: "x" } };
    db.rq.transcript = [{ role: "user", content: "start" }, { role: "assistant", content: [tu] }];
    await meter.begin(`${RUN.id}:${Q.id}:tu_1`, RUN.id, Q.id, "search", 1);
    await meter.settle(`${RUN.id}:${Q.id}:tu_1`, "0.004500", { results: [{ url: "https://a.test" }] });

    const out = await executeQuestion(deps, RUN.id, Q.id);
    expect(out.kind).toBe("forecast");
    expect(meter.debits).toHaveLength(1);
    expect(keenable.searches).toHaveLength(0);
    expect(model.calls).toHaveLength(1);
  });
});

describe("runner budget (section 12)", () => {
  it("enforces the budget, forces submit_forecast, and submit_forecast is the last call", async () => {
    let i = 0;
    const { db, meter, keenable, model, deps } = setup(100, (n) => {
      if (n >= BUDGET.turns) return submit("tu_final");
      i++;
      return [
        { id: `s${i}a`, name: "web_search", input: { query: `q${i}a` } },
        { id: `s${i}b`, name: "web_search", input: { query: `q${i}b` } },
        { id: `p${i}`, name: "read_pages", input: { urls: ["https://a.test/1", "https://a.test/2", "https://a.test/3"] } },
      ];
    });
    const out = await executeQuestion(deps, RUN.id, Q.id);
    expect(out.kind).toBe("forecast");
    expect(keenable.searches.length).toBeLessThanOrEqual(BUDGET.searches);
    expect(keenable.fetches.flat().length).toBeLessThanOrEqual(BUDGET.pages);
    expect(model.calls.length).toBeLessThanOrEqual(BUDGET.turns);
    const credits = [...meter.rows.values()].reduce((a, r) => a + r.credits, 0);
    expect(credits).toBe(keenable.searches.length + keenable.fetches.flat().length);
    // The forced turn uses tool_choice on Haiku 5.5, with thinking off.
    const lastCall = model.calls[model.calls.length - 1];
    expect(lastCall.tool_choice).toEqual({ type: "tool", name: "submit_forecast" });
    expect(lastCall.thinking).toEqual({ type: "disabled" });
    expect("temperature" in lastCall).toBe(false);
    // Only public question fields reach the model.
    const sent = JSON.stringify(model.calls);
    expect(sent).not.toContain("2026-10-01");
    expect(sent).not.toContain("https://example.com");
    expect(sent).toContain("Will X happen?");
    // submit_forecast is the last tool call in the transcript.
    const t = db.rq.transcript as Anthropic.MessageParam[];
    const lastMsg = t[t.length - 1];
    expect(lastMsg.role).toBe("assistant");
    const names = (lastMsg.content as Anthropic.ToolUseBlockParam[]).map((b) => b.name);
    expect(names[names.length - 1]).toBe("submit_forecast");
  });

  it("forces submit_forecast by text for a model without forced tool_choice", async () => {
    const { db, model, deps } = setup(100, (n) =>
      n < BUDGET.turns ? [{ id: `s${n}`, name: "web_search", input: { query: `q${n}` } }] : submit("tu_f"),
    );
    db.run = { ...RUN, model: "claude-opus-5-5" };
    const out = await executeQuestion(deps, RUN.id, Q.id);
    expect(out.kind).toBe("forecast");
    const last = model.calls[model.calls.length - 1];
    expect(last.tool_choice).toBeUndefined();
    expect(JSON.stringify(last.messages[last.messages.length - 1])).toContain("Call submit_forecast now");
  });

  it("rejects a URL as a search query without billing, and reverses a failed Keenable call", async () => {
    const { meter, keenable, model, deps } = setup(3, (n) => {
      if (n === 1) return [{ id: "u1", name: "web_search", input: { query: "https://example.com/a" } }];
      if (n === 2) return [{ id: "f1", name: "web_search", input: { query: "real query" } }];
      return submit("tu_s");
    });
    keenable.failNext = true;
    const out = await executeQuestion(deps, RUN.id, Q.id);
    expect(out.kind).toBe("forecast");
    expect(meter.beginCalls).toEqual([`${RUN.id}:${Q.id}:f1`]);
    expect(meter.reversals).toEqual([`${RUN.id}:${Q.id}:f1`]);
    expect(meter.balance).toBe(3);
    const results = model.calls[2].messages.flatMap((m) => (Array.isArray(m.content) ? m.content : []))
      .filter((b) => b.type === "tool_result") as Anthropic.ToolResultBlockParam[];
    expect(results.every((r) => r.is_error === true)).toBe(true);
  });
});

describe("modelCostUsd", () => {
  it("uses integer math and returns a decimal string", () => {
    expect(modelCostUsd("claude-haiku-5-5", 1_000_000, 1_000_000)).toBe("0.600000");
    expect(modelCostUsd("claude-haiku-5-5", 3000, 300)).toBe("0.000450");
    expect(modelCostUsd("unknown", 10, 10)).toBe("0.000000");
  });
});
