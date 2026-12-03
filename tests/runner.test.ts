import { describe, expect, it } from "vitest";
import type Anthropic from "@anthropic-ai/sdk";
import { CreemError } from "../lib/creem";
import { buildRunView } from "../lib/run-view";
import type { RunData } from "../lib/runner-db";
import { meteredCall, recoverAccount, recoverQuestion, type BillableCall, type MeterDeps, type MeterRequest } from "../lib/meter";
import {
  BUDGET,
  executeQuestion,
  LEASE_MS,
  modelCostUsd,
  type PendingToolUse,
  type RunnerDeps,
  type RunnerRunQuestion,
} from "../lib/runner";
import type { Forecast, Question, Run, ServedDocument, ToolCall } from "../lib/types";
import { DEBIT_TIMEOUT_MS } from "../lib/db";
import { FakeCreem, FakeStore } from "./fakes";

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
const CREEM_ACC = "ca_1";

/** The real section 9 meter (meteredCall) over the fake store and the fake CREEM ledger. */
class TestMeter {
  store = new FakeStore();
  creem = new FakeCreem();
  beginCalls: string[] = [];
  mdeps: MeterDeps = { store: this.store, creem: this.creem, checkoutUrl: async () => "https://checkout.test/x" };
  constructor(balance: number) {
    this.store.accounts.set(RUN.account_id, {
      id: RUN.account_id, creem_customer_id: "cust_1", creem_credit_account_id: CREEM_ACC, balance_cached: balance, api_key_hash: "h",
    });
    this.store.runAccount.set(RUN.id, RUN.account_id);
    this.creem.balances.set(CREEM_ACC, balance);
  }
  get balance() {
    return this.store.accounts.get(RUN.account_id)!.balance_cached;
  }
  get debits() {
    return [...this.creem.byKey.values()].filter((t) => t.entries?.[0]?.side === "debit" && !t.reversal_of).map((t) => t.idempotency_key);
  }
  get reversals() {
    return [...this.store.toolCalls.values()].filter((t) => t.state === "reversed").map((t) => t.id);
  }
  get rows(): Map<string, ToolCall> {
    return this.store.toolCalls;
  }
  credit(n: number) {
    this.store.accounts.get(RUN.account_id)!.balance_cached += n;
    this.creem.balances.set(CREEM_ACC, (this.creem.balances.get(CREEM_ACC) ?? 0) + n);
  }
  call<T>(req: MeterRequest, fn: BillableCall<T>) {
    this.beginCalls.push(`${req.runId}:${req.questionId}:${req.toolUseId}`);
    return meteredCall(this.mdeps, req, fn);
  }
  recoverQuestion(accountId: string, runId: string, questionId: string) {
    return recoverQuestion(this.mdeps, accountId, runId, questionId);
  }
}

class FakeDb {
  rq: RunnerRunQuestion & { claimed_at: number | null } = {
    run_id: RUN.id, question_id: Q.id, status: "queued", transcript: [], pending_tool_use: null, usage: null, claimed_at: null,
  };
  forecast: Forecast | null = null;
  served: ServedDocument[] = [];
  run = RUN;
  now = () => Date.now();
  async getRun(id: string) { return id === this.run.id ? this.run : null; }
  async getQuestion(setId: string, id: string) { return setId === Q.set_id && id === Q.id ? Q : null; }
  async getRunQuestion() { return structuredClone(this.rq); }
  private seq = 0;
  async claimRunQuestion(_r: string, _q: string, leaseMs: number) {
    const s = this.rq.status;
    const stale = s === "running" && (this.rq.claimed_at === null || this.rq.claimed_at < this.now() - leaseMs);
    if (s !== "queued" && s !== "paused_payment" && s !== "error" && !stale) return null;
    this.rq.status = "running";
    this.rq.claimed_at = this.now();
    this.rq.claim_token = `ct_${++this.seq}`;
    return structuredClone(this.rq);
  }
  async saveRunQuestion(row: RunnerRunQuestion, token: string) {
    if (this.rq.claim_token !== token) return false;
    this.rq = { ...structuredClone(row), claim_token: token, claimed_at: row.status === "running" ? this.now() : null };
    return true;
  }
  async finishRunQuestion(row: RunnerRunQuestion, f: Forecast, token: string) {
    if (!(await this.saveRunQuestion(row, token))) return false;
    this.forecast = f;
    return true;
  }
  async getForecast() { return this.forecast; }
  async saveServedDocuments(rows: ServedDocument[]) { this.served.push(...rows); }
}

class FakeKeenable {
  searches: string[] = [];
  fetches: string[][] = [];
  failNext = false;
  /** When set, the next search waits for this promise first. It throws when the promise rejects. */
  gate: Promise<void> | null = null;
  async search(i: { query: string; runId: string; questionId: string }) {
    if (this.gate) { const g = this.gate; this.gate = null; await g; }
    if (this.failNext) { this.failNext = false; throw new Error("keenable down"); }
    this.searches.push(i.query);
    const url = `https://news.test/${this.searches.length}`;
    return {
      results: [{ url, title: i.query }],
      costUsd: "0.004500",
      served: [{ run_id: i.runId, question_id: i.questionId, url, acquired_at: "2026-08-01T00:00:00Z", published_at: null, leaked: false }],
    };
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
  const meter = new TestMeter(balance);
  const keenable = new FakeKeenable();
  const model = new ScriptedModel(script);
  meter.store.leaseHolds = (_r, _q, token) => db.rq.claim_token === token;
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
    await meter.call(
      { accountId: RUN.account_id, runId: RUN.id, questionId: Q.id, toolUseId: "tu_1", kind: "search", credits: 1 },
      async () => ({ result: { results: [{ url: "https://a.test" }] }, cost_usd: "0.004500" }),
    );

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

// ---------------------------------------------------------------- integration review fixes

const key = (id: string) => `${RUN.id}:${Q.id}:${id}`;
const search = (id: string, query = "x news"): Turn => [{ id, name: "web_search", input: { query } }];
const creemBalance = (m: TestMeter) => m.creem.balances.get(CREEM_ACC);

describe("runner lease and recovery", () => {
  it("reclaims a stale running row, reverses its debited call, and retries with the :r2 key", async () => {
    const { db, meter, keenable, deps } = setup(3, () => submit("tu_f"));
    db.rq.transcript = [{ role: "user", content: "start" }, { role: "assistant", content: [{ type: "tool_use", id: "tu_1", name: "web_search", input: { query: "x" } }] }];
    // A request died after the debit and before the Keenable result.
    await meter.store.reserveBalance(RUN.account_id, 1);
    const t = await meter.creem.debit(CREEM_ACC, "1", key("tu_1"), key("tu_1"));
    meter.store.toolCalls.set(key("tu_1"), {
      id: key("tu_1"), run_id: RUN.id, question_id: Q.id, kind: "search", credits: 1, keenable_cost_usd: null, state: "debited", result: { creem_transaction_id: t.id },
    });
    db.rq.status = "running";
    db.rq.claimed_at = Date.now();
    expect((await executeQuestion(deps, RUN.id, Q.id)).kind).toBe("busy");

    db.rq.claimed_at = Date.now() - LEASE_MS - 1;
    const out = await executeQuestion(deps, RUN.id, Q.id);
    expect(out.kind).toBe("forecast");
    expect(meter.rows.get(key("tu_1"))!.state).toBe("reversed");
    expect(meter.rows.get(`${key("tu_1")}:r2`)!.state).toBe("settled");
    expect(keenable.searches).toEqual(["x"]);
    expect(meter.balance).toBe(2);
    expect(creemBalance(meter)).toBe(2);
    expect(db.served.map((d) => d.tool_call_id)).toEqual([`${key("tu_1")}:r2`]);
  });

  it("maps a model error to queued and 503, then resumes without a second debit and keeps the token usage", async () => {
    let thrown = false;
    const { db, meter, model, deps } = setup(3, (n) => {
      if (n === 1) return search("tu_1");
      if (n === 2 && !thrown) {
        thrown = true;
        throw new Error("overloaded");
      }
      return submit("tu_f");
    });
    const first = await executeQuestion(deps, RUN.id, Q.id);
    expect(first.kind).toBe("retry");
    expect(db.rq.status).toBe("queued");
    expect(db.rq.usage).toEqual({ input_tokens: 1000, output_tokens: 100 });

    const second = await executeQuestion(deps, RUN.id, Q.id);
    expect(second.kind).toBe("forecast");
    if (second.kind === "forecast") expect(second.forecast.model_cost_usd).toBe(modelCostUsd(RUN.model, 2000, 200));
    expect(meter.debits).toEqual([key("tu_1")]);
    expect(model.calls[2].messages).toEqual(model.calls[1].messages);
  });

  it("keeps the row debited when the reverse fails, returns retry, then sweeps it and uses :r2", async () => {
    const { db, meter, keenable, deps } = setup(3, (n) => (n === 1 ? search("tu_1") : submit("tu_f")));
    const orig = meter.creem.reverse.bind(meter.creem);
    let failReverse = true;
    meter.creem.reverse = async (a: string, tx: string, k: string) => {
      if (failReverse) {
        failReverse = false;
        throw new Error("creem down");
      }
      return orig(a, tx, k);
    };
    keenable.failNext = true;
    const first = await executeQuestion(deps, RUN.id, Q.id);
    expect(first.kind).toBe("retry");
    expect(meter.rows.get(key("tu_1"))!.state).toBe("debited");
    expect(db.rq.status).toBe("queued");
    expect((db.rq.pending_tool_use as PendingToolUse).tool_use.id).toBe("tu_1");

    const second = await executeQuestion(deps, RUN.id, Q.id);
    expect(second.kind).toBe("forecast");
    expect(meter.debits).toEqual([key("tu_1"), `${key("tu_1")}:r2`]);
    expect(meter.balance).toBe(2);
    expect(creemBalance(meter)).toBe(2);
  });

  it("does not count a failed and reversed Keenable call against the budget", async () => {
    const { meter, keenable, model, deps } = setup(10, (n) => (n <= 5 ? search(`s${n}`, `q${n}`) : submit("tu_f")));
    keenable.failNext = true;
    const out = await executeQuestion(deps, RUN.id, Q.id);
    expect(out.kind).toBe("forecast");
    // s1 failed and was reversed. s2 to s5 are the 4 searches of the budget, all billed and run.
    expect(keenable.searches).toEqual(["q2", "q3", "q4", "q5"]);
    expect(meter.reversals).toEqual([key("s1")]);
    expect(meter.balance).toBe(6);
    expect(model.calls).toHaveLength(6);
  });
});

describe("money path review fixes", () => {
  const req: MeterRequest = { accountId: RUN.account_id, runId: RUN.id, questionId: Q.id, toolUseId: "tu_1", kind: "search", credits: 1 };
  const ok = async () => ({ result: { results: [] }, cost_usd: "0.001000" });

  it("a debit that applies and then times out is charged once after the retry", async () => {
    const m = new TestMeter(3);
    m.creem.failNextDebit = "applied_timeout";
    const first = await m.call(req, ok);
    expect(first.ok).toBe(false);
    if (!first.ok) expect(first.status).toBe(503);
    expect(m.balance).toBe(3);
    expect(m.rows.size).toBe(0);
    const second = await m.call(req, ok);
    expect(second.ok).toBe(true);
    expect(m.balance).toBe(2);
    expect(creemBalance(m)).toBe(2);
  });

  it("run start recovery skips questions in flight and the refresh subtracts reserved credits", async () => {
    const m = new TestMeter(5);
    await m.store.reserveBalance(RUN.account_id, 2);
    m.store.toolCalls.set(key("tu_1"), {
      id: key("tu_1"), run_id: RUN.id, question_id: Q.id, kind: "fetch", credits: 2, keenable_cost_usd: null, state: "reserved", result: null,
    });
    m.store.inFlight.add(`${RUN.id}:${Q.id}`);
    const bal = await recoverAccount(m.mdeps, RUN.account_id);
    expect(bal).toBe(5);
    expect(m.rows.get(key("tu_1"))!.state).toBe("reserved");
    expect(m.balance).toBe(3);
  });

  it("the refresh does not subtract a reserved row younger than the debit timeout", async () => {
    const m = new TestMeter(5);
    await m.store.reserveBalance(RUN.account_id, 2);
    await m.store.insertToolCall({
      id: key("tu_1"), run_id: RUN.id, question_id: Q.id, kind: "fetch", credits: 2, keenable_cost_usd: null, state: "reserved", result: null,
    });
    await m.store.setBalance(RUN.account_id, 5);
    expect(m.balance).toBe(5);
    m.store.createdAt.set(key("tu_1"), Date.now() - DEBIT_TIMEOUT_MS - 1);
    await m.store.setBalance(RUN.account_id, 5);
    expect(m.balance).toBe(3);
  });

  it("treats an already reversed transaction as reversed in step 8", async () => {
    const m = new TestMeter(3);
    await m.store.reserveBalance(RUN.account_id, 1);
    const t = await m.creem.debit(CREEM_ACC, "1", key("tu_1"), key("tu_1"));
    m.store.toolCalls.set(key("tu_1"), {
      id: key("tu_1"), run_id: RUN.id, question_id: Q.id, kind: "search", credits: 1, keenable_cost_usd: null, state: "debited", result: { creem_transaction_id: t.id },
    });
    await m.creem.reverse(CREEM_ACC, t.id, "rev:x");
    m.creem.reverse = async () => {
      throw new CreemError(400, "bad_request", "Transaction has already been reversed");
    };
    await recoverQuestion(m.mdeps, RUN.account_id, RUN.id, Q.id);
    expect(m.rows.get(key("tu_1"))!.state).toBe("reversed");
    expect(m.balance).toBe(3);
    expect(creemBalance(m)).toBe(3);
  });
});

describe("GET /v1/runs/{id} view", () => {
  it("hides outcomes and the score until every question is done", () => {
    const Q2: Question = { ...Q, id: "q_2", outcome: 0, market_prob_at_as_of: null };
    const f = (id: string, p: number): Forecast => ({ run_id: RUN.id, question_id: id, probability: p, rationale: "", model_cost_usd: "0.000000" });
    const data: RunData = {
      questions: [
        { question_id: "q_1", status: "done", transcript: [{ role: "assistant", content: [{ type: "tool_use", id: "a", name: "web_search", input: { query: "x news" } }] }] },
        { question_id: "q_2", status: "running", transcript: [] },
      ],
      forecasts: [f("q_1", 0.7)],
      served: [{ question_id: "q_1", url: "https://www.news.test/a", leaked: false }, { question_id: "q_1", url: "https://late.test/b", leaked: true }],
      credits_spent: 2,
      keenable_cost_usd: "0.009000",
    };
    const open = buildRunView(RUN, [Q, Q2], data);
    expect(open.questions.map((q) => q.outcome)).toEqual([null, null]);
    expect(open.score).toBeNull();
    expect(open.questions[0]).toMatchObject({ queries: ["x news"], hosts: ["news.test", "late.test"], docs_served: 2, docs_leaked: 1, probability: 0.7 });

    data.questions[1].status = "done";
    data.forecasts.push(f("q_2", 0.2));
    const done = buildRunView(RUN, [Q, Q2], data);
    expect(done.questions.map((q) => q.outcome)).toEqual([1, 0]);
    expect(done.run.status).toBe("done");
    expect(done.score).toMatchObject({ n_all: 2, n_market: 1, docs_leaked: 1, credits_spent: 2 });
  });

  it("sets degraded when a served document came from the query_time fallback", () => {
    const data: RunData = { questions: [{ question_id: "q_1", status: "queued", transcript: [] }], forecasts: [], served: [], credits_spent: 0, keenable_cost_usd: "0.000000" };
    expect(buildRunView(RUN, [Q], data).degraded).toBe(false);
    expect(buildRunView(RUN, [Q], { ...data, degraded: true }).degraded).toBe(true);
  });
});

describe("lease fencing and recovery races", () => {
  /** Request A holds the lease and waits inside its Keenable search. The lease expires, request B takes over. */
  async function race(aKeenable: "ok" | "fail") {
    const env = setup(5, (n) => (n === 1 ? search("tu_1") : submit("tu_f")));
    const { db, meter, keenable, deps } = env;
    let release!: () => void;
    let reject!: (e: Error) => void;
    keenable.gate = new Promise<void>((res, rej) => { release = res; reject = rej; });
    const a = executeQuestion(deps, RUN.id, Q.id);
    while (meter.rows.get(key("tu_1"))?.state !== "debited") await new Promise((r) => setTimeout(r, 0));
    db.rq.claimed_at = Date.now() - LEASE_MS - 1;

    const b = await executeQuestion(deps, RUN.id, Q.id);
    expect(b.kind).toBe("forecast");
    const doneTranscript = structuredClone(db.rq.transcript);

    if (aKeenable === "ok") release();
    else reject(new Error("keenable down"));
    const outA = await a;
    expect(outA.kind).toBe("busy");
    return { ...env, doneTranscript };
  }

  for (const mode of ["ok", "fail"] as const) {
    it(`two requests on one question with an expired lease: no double credit, no lost transcript (A Keenable ${mode})`, async () => {
      const { db, meter, doneTranscript } = await race(mode);
      // A's call was reversed by B once. B paid for its own call with the :r2 key.
      expect(meter.rows.get(key("tu_1"))!.state).toBe("reversed");
      expect(meter.rows.get(`${key("tu_1")}:r2`)!.state).toBe("settled");
      expect(meter.balance).toBe(4);
      expect(creemBalance(meter)).toBe(4);
      // A wrote nothing after B finished.
      expect(db.rq.status).toBe("done");
      expect(db.rq.transcript).toEqual(doneTranscript);
      expect(db.rq.pending_tool_use).toBeNull();
      expect(db.forecast?.probability).toBe(0.7);
    });
  }

  it("a stale request cannot insert a tool call after another request claimed the question", async () => {
    const { db, meter } = setup(3, () => submit("tu_f"));
    db.rq.claim_token = "ct_new";
    const out = await meter.call(
      { accountId: RUN.account_id, runId: RUN.id, questionId: Q.id, toolUseId: "tu_1", kind: "search", credits: 1, claimToken: "ct_old" },
      async () => ({ result: { results: [] }, cost_usd: null }),
    );
    expect(out.ok).toBe(false);
    expect(meter.rows.size).toBe(0);
    expect(meter.debits).toEqual([]);
    expect(meter.balance).toBe(3);
  });

  it("recoverAccount and recoverQuestion on the same rows add the credits back once", async () => {
    const m = new TestMeter(5);
    await m.store.reserveBalance(RUN.account_id, 3);
    m.store.toolCalls.set(key("tu_r"), {
      id: key("tu_r"), run_id: RUN.id, question_id: Q.id, kind: "fetch", credits: 2, keenable_cost_usd: null, state: "reserved", result: null,
    });
    const t = await m.creem.debit(CREEM_ACC, "1", key("tu_d"), key("tu_d"));
    m.store.toolCalls.set(key("tu_d"), {
      id: key("tu_d"), run_id: RUN.id, question_id: Q.id, kind: "search", credits: 1, keenable_cost_usd: null, state: "debited", result: { creem_transaction_id: t.id },
    });
    await Promise.all([
      recoverQuestion(m.mdeps, RUN.account_id, RUN.id, Q.id),
      recoverQuestion(m.mdeps, RUN.account_id, RUN.id, Q.id),
    ]);
    expect(m.balance).toBe(5);
    expect(m.rows.has(key("tu_r"))).toBe(false);
    expect(m.rows.get(key("tu_d"))!.state).toBe("reversed");

    // Same race with the run start path. The refresh at its end must agree with the local add backs.
    await m.store.reserveBalance(RUN.account_id, 1);
    const t2 = await m.creem.debit(CREEM_ACC, "1", key("tu_e"), key("tu_e"));
    m.store.toolCalls.set(key("tu_e"), {
      id: key("tu_e"), run_id: RUN.id, question_id: Q.id, kind: "search", credits: 1, keenable_cost_usd: null, state: "debited", result: { creem_transaction_id: t2.id },
    });
    await Promise.all([recoverQuestion(m.mdeps, RUN.account_id, RUN.id, Q.id), recoverAccount(m.mdeps, RUN.account_id)]);
    expect(m.rows.get(key("tu_e"))!.state).toBe("reversed");
    expect(creemBalance(m)).toBe(5);
    expect(m.balance).toBe(5);
  });
});

describe("hosted read_pages guard (QA)", () => {
  it("rejects a metadata URL and a non-http URL before the meter", async () => {
    const { meter, keenable, model, deps } = setup(3, (n) => {
      if (n === 1) return [{ id: "p1", name: "read_pages", input: { urls: ["http://169.254.169.254/latest"] } }];
      if (n === 2) return [{ id: "p2", name: "read_pages", input: { urls: ["file:///etc/passwd"] } }];
      return submit("tu_s");
    });
    const out = await executeQuestion(deps, RUN.id, Q.id);
    expect(out.kind).toBe("forecast");
    expect(meter.beginCalls).toEqual([]);
    expect(keenable.fetches).toEqual([]);
    expect(meter.balance).toBe(3);
    const results = model.calls[2].messages.flatMap((m) => (Array.isArray(m.content) ? m.content : []))
      .filter((b) => b.type === "tool_result") as Anthropic.ToolResultBlockParam[];
    expect(results.every((r) => r.is_error === true)).toBe(true);
  });
});

describe("forced turn tool list", () => {
  const names = (p: Anthropic.MessageCreateParamsNonStreaming) => (p.tools ?? []).map((t) => (t as Anthropic.Tool).name);
  async function runWith(model: string) {
    const s = setup(50, (n) => search(`tu_${n}`, `q${n}`));
    s.db.run = { ...RUN, model };
    await executeQuestion(s.deps, RUN.id, Q.id);
    return s.model.calls;
  }

  it("glm-5-4 offers only submit_forecast on the forced turn and all tools before", async () => {
    const calls = await runWith("glm-5-4");
    const last = calls[calls.length - 1];
    expect(names(last)).toEqual(["submit_forecast"]);
    expect(last.tool_choice).toBeUndefined();
    expect(names(calls[0]).length).toBeGreaterThan(1);
    expect(names(calls[0])).toContain("web_search");
  });

  it("claude-haiku-5-5 keeps the full tool list and forces tool_choice", async () => {
    const calls = await runWith("claude-haiku-5-5");
    const last = calls[calls.length - 1];
    expect(last.tool_choice).toEqual({ type: "tool", name: "submit_forecast" });
    expect(names(last).length).toBeGreaterThan(1);
  });
});
