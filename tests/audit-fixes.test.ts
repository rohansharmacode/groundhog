import { createHmac } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import type Anthropic from "@anthropic-ai/sdk";
import { frozenSearch, type ByoDeps } from "../lib/byo-api";
import { meteredCall, recoverAccount, recoverQuestion, type BillableCall, type MeterDeps, type MeterRequest } from "../lib/meter";
import { executeQuestion, type RunnerDeps, type RunnerRunQuestion } from "../lib/runner";
import type { Forecast, Question, Run } from "../lib/types";
import { handleCreemWebhook } from "../lib/webhook";
import { FakeCreem, FakeStore } from "./fakes";

// Mocks for runSetup (F7). Only lib/setup.ts uses these modules in this file.
const mocked = vi.hoisted(() => ({
  settings: new Map<string, string>(),
  creditKeys: [] as string[],
  balance: "10",
}));
vi.mock("../lib/settings", () => ({
  getSetting: async (k: string) => mocked.settings.get(k) ?? null,
  setSetting: async (k: string, v: string) => void mocked.settings.set(k, v),
}));
vi.mock("../lib/db", async (orig) => ({
  ...(await orig<typeof import("../lib/db")>()),
  getPool: () => ({ query: async () => ({ rows: [], rowCount: 1 }) }),
}));
vi.mock("../lib/creem", async (orig) => {
  const real = await orig<typeof import("../lib/creem")>();
  class CreemClient {
    async balance() { return mocked.balance; }
    async credit(_a: string, _amt: string, _ref: string, key: string) { mocked.creditKeys.push(key); return { id: "tx" }; }
  }
  return { ...real, CreemClient };
});
const { runSetup } = await import("../lib/setup");

const ACC = "acc_1", CA = "ca_1", SECRET = "whsec_fake";
const RUN: Run = {
  id: "run_1", account_id: ACC, set_id: "set_1", as_of: "2026-09-01T00:00:00Z",
  mode: "frozen", model: "claude-haiku-5-5", status: "running", contaminated: false,
};
const Q: Question = {
  id: "q_1", set_id: "set_1", as_of: "2026-09-01T00:00:00Z", text: "Will X happen?",
  resolution_criteria: "YES if X.", resolved_at: "2026-10-01T00:00:00Z", outcome: 1,
  market_prob_at_as_of: 0.4, source: "curated", source_url: "https://example.com", category: "test",
};

function money(balance: number) {
  const store = new FakeStore();
  const creem = new FakeCreem();
  store.accounts.set(ACC, { id: ACC, creem_customer_id: "c", creem_credit_account_id: CA, balance_cached: balance, api_key_hash: "h" });
  store.runAccount.set(RUN.id, ACC);
  creem.balances.set(CA, balance);
  const deps: MeterDeps = { store, creem, checkoutUrl: async () => "https://checkout.test/x" };
  return { store, creem, deps };
}
const sign = (raw: string) => createHmac("sha256", SECRET).update(raw, "utf8").digest("hex");

/** Minimal runner deps: one question, scripted model turns, the real meter. */
function runner(balance: number, turns: Array<Array<{ id: string; name: string; input: unknown }>>) {
  const m = money(balance);
  let rq: RunnerRunQuestion = { run_id: RUN.id, question_id: Q.id, status: "queued", transcript: [], pending_tool_use: null, usage: null };
  let forecast: Forecast | null = null;
  const fetches: string[][] = [];
  const calls: Anthropic.MessageCreateParamsNonStreaming[] = [];
  const meterCalls: MeterRequest[] = [];
  m.store.leaseHolds = (_r, _q, token) => rq.claim_token === token;
  const deps = {
    db: {
      getRun: async (id: string) => (id === RUN.id ? RUN : null),
      getQuestion: async () => Q,
      getRunQuestion: async () => structuredClone(rq),
      claimRunQuestion: async () => (rq.status === "running" || rq.status === "done" ? null : (rq = { ...rq, status: "running", claim_token: "t1" })),
      saveRunQuestion: async (row: RunnerRunQuestion, token: string) => (token === rq.claim_token ? ((rq = { ...structuredClone(row), claim_token: token }), true) : false),
      finishRunQuestion: async (row: RunnerRunQuestion, f: Forecast, token: string) => {
        if (token !== rq.claim_token) return false;
        rq = { ...row };
        forecast = f;
        return true;
      },
      getForecast: async () => forecast,
      saveServedDocuments: async () => {},
    },
    keenable: {
      search: async () => ({ results: [], costUsd: "0" }),
      fetch: async (i: { urls: string[] }) => {
        fetches.push(i.urls);
        return { pages: i.urls.map((url) => ({ url, not_captured: false, content: "page" })), costUsd: "0.001000" };
      },
    },
    meter: {
      call: <T>(req: MeterRequest, fn: BillableCall<T>) => (meterCalls.push(req), meteredCall(m.deps, req, fn)),
      recoverQuestion: async () => {},
    },
    model: {
      async createMessage(params: Anthropic.MessageCreateParamsNonStreaming) {
        calls.push(structuredClone(params));
        const turn = turns[Math.min(calls.length, turns.length) - 1];
        return {
          id: `msg_${calls.length}`, type: "message", role: "assistant", model: params.model,
          content: turn.map((t) => ({ type: "tool_use", id: t.id, name: t.name, input: t.input })),
          stop_reason: "tool_use", stop_sequence: null, usage: { input_tokens: 10, output_tokens: 1 },
        } as unknown as Anthropic.Message;
      },
    },
  } as unknown as RunnerDeps;
  return { ...m, deps, fetches, calls, meterCalls };
}
const submit = [{ id: "tu_s", name: "submit_forecast", input: { probability: 0.6, rationale: "r" } }];
function toolResults(params: Anthropic.MessageCreateParamsNonStreaming) {
  return params.messages.flatMap((m) => (Array.isArray(m.content) ? m.content : []))
    .filter((b) => b.type === "tool_result") as Anthropic.ToolResultBlockParam[];
}

describe("audit fixes", () => {
  it("F1: a webhook retry after a failed balance read still refreshes balance_cached", async () => {
    const { store, creem } = money(0);
    const raw = JSON.stringify({ id: "evt_1", eventType: "checkout.completed", object: { order: { id: "ord_1", status: "paid" }, product: "prod_1", metadata: { account_id: ACC } } });
    const wdeps = { store, creem, secret: SECRET, creditsForProduct: () => 1000 };
    const realBalance = creem.balance.bind(creem);
    let failed = false;
    creem.balance = async (a: string) => {
      if (!failed) { failed = true; throw new Error("timeout"); }
      return realBalance(a);
    };
    const r1 = await handleCreemWebhook(wdeps, raw, sign(raw));
    const r2 = await handleCreemWebhook(wdeps, raw, sign(raw));
    expect([r1.status, r2.status]).toEqual([500, 200]);
    expect(creem.balances.get(CA)).toBe(1000);
    expect(store.accounts.get(ACC)!.balance_cached).toBe(1000);
  });

  it("F2: hosted read_pages drops blocked URLs and bills only the allowed URLs", async () => {
    const t = runner(5, [
      [{ id: "rp1", name: "read_pages", input: { urls: ["https://polymarket.com/event/x", "https://a.test/1", "https://www.kalshi.com/m"] } }],
      submit,
    ]);
    const out = await executeQuestion(t.deps, RUN.id, Q.id);
    expect(out.kind).toBe("forecast");
    expect(t.fetches).toEqual([["https://a.test/1"]]);
    expect(t.meterCalls.map((r) => r.credits)).toEqual([1]);
    expect(t.creem.balances.get(CA)).toBe(4);
    expect(t.store.accounts.get(ACC)!.balance_cached).toBe(4);
  });

  it("F2: hosted read_pages with only blocked URLs returns a tool error and bills nothing", async () => {
    const t = runner(5, [
      [{ id: "rp1", name: "read_pages", input: { urls: ["https://polymarket.com/event/x", "https://sub.metaculus.com/q"] } }],
      submit,
    ]);
    const out = await executeQuestion(t.deps, RUN.id, Q.id);
    expect(out.kind).toBe("forecast");
    expect(t.fetches).toEqual([]);
    expect(t.meterCalls).toEqual([]);
    expect(t.creem.debitCalls).toEqual([]);
    expect(t.store.accounts.get(ACC)!.balance_cached).toBe(5);
    const results = toolResults(t.calls[1]);
    expect(results.map((r) => r.is_error)).toEqual([true]);
  });

  it("F3: a 402 on a call that names a done question leaves it done", async () => {
    const { store, deps } = money(0);
    store.questionStatus.set(`${RUN.id}:q1`, "done");
    const req = { accountId: ACC, runId: RUN.id, questionId: "q1", toolUseId: "byo_search_k", kind: "search" as const, credits: 1, claimToken: null };
    const out = await meteredCall(deps, req, async () => ({ result: {}, cost_usd: null }));
    expect(out.status).toBe(402);
    expect(store.questionStatus.get(`${RUN.id}:q1`)).toBe("done");
  });

  it("F3: a BYO call that names a done question gets 409 and bills nothing", async () => {
    const t = runner(5, [submit]);
    expect((await executeQuestion(t.deps, RUN.id, Q.id)).kind).toBe("forecast");
    const byo: ByoDeps = { runner: t.deps, authenticate: async () => ({ id: ACC }) };
    const req = new Request("http://localhost/v1/frozen/search", {
      method: "POST",
      headers: { authorization: "Bearer gh_test", "content-type": "application/json" },
      body: JSON.stringify({ run_id: RUN.id, question_id: Q.id, query: "x" }),
    });
    const res = await frozenSearch(req, byo);
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: "question_done" });
    expect(t.meterCalls).toEqual([]);
    expect(t.creem.balances.get(CA)).toBe(5);
  });

  it("F4: a result delivered after a lost-lease reverse is charged in CREEM", async () => {
    const { store, creem, deps } = money(5);
    const req = { accountId: ACC, runId: RUN.id, questionId: "q1", toolUseId: "byo_search_k", kind: "search" as const, credits: 1, claimToken: null };
    const realDebit = creem.debit.bind(creem);
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let first = true;
    creem.debit = async (a: string, amt: string, ref: string, key: string) => {
      const t = await realDebit(a, amt, ref, key);
      if (first) { first = false; await gate; }
      return t;
    };
    const m1 = meteredCall(deps, req, async () => ({ result: { n: 1 }, cost_usd: null }));
    while (creem.debitCalls.length === 0) await new Promise((r) => setTimeout(r, 1));
    await recoverQuestion(deps, ACC, RUN.id, "q1"); // a hosted execute of the same question starts
    release();
    const o1 = await m1;
    const o2 = await meteredCall(deps, req, async () => ({ result: { n: 2 }, cost_usd: null }));
    const base = `${RUN.id}:q1:byo_search_k`;
    expect(o1.status).toBe(409);
    expect(o2.ok && o2.credits_charged).toBe(1);
    expect(o2.ok && o2.tool_call_id).toBe(`${base}:r2`);
    expect(store.toolCalls.get(base)!.state).toBe("reversed");
    expect(creem.balances.get(CA)).toBe(4);
    expect(store.accounts.get(ACC)!.balance_cached).toBe(4);
  });

  it("F4: a debit that returns a transaction we already reversed is not charged, and the next key is used", async () => {
    const { store, creem, deps } = money(5);
    const base = `${RUN.id}:q1:t1`;
    const old = await creem.debit(CA, "1", base, base);
    await creem.reverse(CA, old.id, `rev:${base}`);
    store.toolCalls.set("legacy", {
      id: "legacy", run_id: RUN.id, question_id: "q1", kind: "search", credits: 1, keenable_cost_usd: null, state: "reversed",
      result: { creem_transaction_id: old.id },
    });
    const out = await meteredCall(deps, { accountId: ACC, runId: RUN.id, questionId: "q1", toolUseId: "t1", kind: "search", credits: 1, claimToken: null },
      async () => ({ result: { ok: true }, cost_usd: null }));
    expect(out.ok && out.credits_charged).toBe(1);
    expect(out.ok && out.tool_call_id).toBe(`${base}:r2`);
    expect(store.toolCalls.get(base)!.state).toBe("reversed");
    expect(creem.balances.get(CA)).toBe(4);
    expect(store.accounts.get(ACC)!.balance_cached).toBe(4);
  });

  it("F4: recovery does not touch a row that a new lease holder made again with the same key", async () => {
    const { store, deps } = money(5);
    const id = `${RUN.id}:q1:t1`;
    const row = { id, run_id: RUN.id, question_id: "q1", kind: "search" as const, credits: 1, keenable_cost_usd: null, state: "reserved" as const, result: null };
    await store.insertToolCall(row, "lease_new");
    store.accounts.get(ACC)!.balance_cached = 4;
    // A stale listing of the same key under the old lease.
    store.listOpenToolCalls = async () => [{ ...row, claim_token: "lease_old" }];
    await recoverAccount(deps, ACC);
    expect(store.toolCalls.get(id)?.state).toBe("reserved");
  });

  it("F5: one row whose reverse fails does not stop recovery of the other rows, and the balance refreshes", async () => {
    const { store, creem, deps } = money(5);
    const tx = await creem.debit(CA, "1", "x", `${RUN.id}:q2:t2`);
    const base = { run_id: RUN.id, kind: "search" as const, credits: 1, keenable_cost_usd: null, state: "debited" as const };
    store.toolCalls.set(`${RUN.id}:q1:t1`, { ...base, id: `${RUN.id}:q1:t1`, question_id: "q1", result: { creem_transaction_id: "cct_gone" } });
    store.toolCalls.set(`${RUN.id}:q2:t2`, { ...base, id: `${RUN.id}:q2:t2`, question_id: "q2", result: { creem_transaction_id: tx.id } });
    store.accounts.get(ACC)!.balance_cached = 0;
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const bal = await recoverAccount(deps, ACC);
    err.mockRestore();
    expect(store.toolCalls.get(`${RUN.id}:q1:t1`)!.state).toBe("debited");
    expect(store.toolCalls.get(`${RUN.id}:q2:t2`)!.state).toBe("reversed");
    expect(bal).toBe(5);
    expect(store.accounts.get(ACC)!.balance_cached).toBe(5);
  });

  it("F7: the seed key is unique per top-up, so a second top-up from the same balance is not deduped", async () => {
    process.env.APP_URL = "https://app.test";
    process.env.CREEM_API_KEY = "creem_test_fake";
    process.env.GROUNDHOG_DEMO_KEY = "gh_test";
    for (const k of ["CREEM_PRODUCT_PACK_1K", "creem_customer_id", "creem_credit_account_id", "webhook_id", "CREEM_WEBHOOK_SECRET"]) {
      mocked.settings.set(k, `${k}_v`);
    }
    mocked.settings.set("webhook_url", "https://app.test/api/webhooks/creem");
    vi.useFakeTimers({ now: 1_000 });
    await runSetup();
    vi.setSystemTime(2_000);
    await runSetup();
    vi.useRealTimers();
    expect(mocked.creditKeys).toHaveLength(2);
    expect(mocked.creditKeys[0]).not.toBe(mocked.creditKeys[1]);
    expect(mocked.creditKeys.every((k) => k.startsWith("seed:creem_credit_account_id_v:10->30:"))).toBe(true);
  });
});
