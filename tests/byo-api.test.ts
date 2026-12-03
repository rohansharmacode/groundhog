import { describe, expect, it } from "vitest";
import { frozenFetch, frozenSearch, submitForecast, type ByoDeps } from "../lib/byo-api";
import { isFreshByoCall } from "../lib/db";
import { meteredCall, recoverAccount, type MeterDeps } from "../lib/meter";
import { LEASE_MS } from "../lib/runner";
import type { RunnerDb, RunnerDeps, RunnerKeenable, RunnerRunQuestion } from "../lib/runner";
import type { Forecast, Question, Run } from "../lib/types";
import { FakeCreem, FakeStore } from "./fakes";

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

function setup(balance: number) {
  const store = new FakeStore();
  const creem = new FakeCreem();
  store.accounts.set(RUN.account_id, {
    id: RUN.account_id, creem_customer_id: "cust_1", creem_credit_account_id: CREEM_ACC, balance_cached: balance, api_key_hash: "h",
  });
  store.runAccount.set(RUN.id, RUN.account_id);
  creem.balances.set(CREEM_ACC, balance);
  const mdeps: MeterDeps = { store, creem, checkoutUrl: async () => "https://checkout.test/x" };

  let rq: RunnerRunQuestion = { run_id: RUN.id, question_id: Q.id, status: "queued", transcript: [], pending_tool_use: null, usage: null };
  let forecast: Forecast | null = null;
  const db: RunnerDb = {
    getRun: async (id) => (id === RUN.id ? RUN : null),
    getQuestion: async (s, id) => (s === Q.set_id && id === Q.id ? Q : null),
    getRunQuestion: async (r, q) => (r === RUN.id && q === Q.id ? rq : null),
    claimRunQuestion: async () => (rq.status === "running" ? null : (rq = { ...rq, status: "running", claim_token: "t1" })),
    saveRunQuestion: async () => true,
    finishRunQuestion: async (row, f, token) => {
      if (token !== rq.claim_token) return false;
      rq = { ...row };
      forecast = f;
      return true;
    },
    getForecast: async () => forecast,
    saveServedDocuments: async () => {},
  };
  const calls: Array<{ asOf: string }> = [];
  const keenable: RunnerKeenable = {
    async search(i) {
      calls.push({ asOf: i.asOf });
      return { results: [{ title: "A", url: "https://a.test/", snippet: "s", published_at: null }], costUsd: "0.001" };
    },
    async fetch(i) {
      calls.push({ asOf: i.asOf });
      return { pages: i.urls.map((url) => ({ url, not_captured: false, content: "page" })), costUsd: "0.002" };
    },
  };
  const runner = {
    db,
    keenable,
    meter: { call: (req, fn) => meteredCall(mdeps, req, fn), recoverQuestion: async () => {} },
    model: { createMessage: async () => { throw new Error("no model"); } },
  } as RunnerDeps;
  const deps: ByoDeps = { runner, authenticate: async (r) => (r.headers.get("authorization") === "Bearer gh_test" ? { id: RUN.account_id } : null) };
  return { deps, mdeps, store, creem, calls, balance: () => store.accounts.get(RUN.account_id)!.balance_cached };
}

function post(body: unknown, headers: Record<string, string> = {}): Request {
  return new Request("http://localhost/v1/x", {
    method: "POST",
    headers: { authorization: "Bearer gh_test", "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}

describe("bring-your-own routes (section 10)", () => {
  it("returns 400 when the caller sends as_of, and bills nothing", async () => {
    const t = setup(5);
    const bad = { as_of: "2030-01-01T00:00:00Z" };
    expect((await frozenSearch(post({ run_id: RUN.id, query: "x", ...bad }), t.deps)).status).toBe(400);
    expect((await frozenFetch(post({ run_id: RUN.id, urls: ["https://a.test/"], ...bad }), t.deps)).status).toBe(400);
    expect((await submitForecast(post({ question_id: Q.id, probability: 0.5, ...bad }), t.deps, RUN.id)).status).toBe(400);
    expect(t.calls).toHaveLength(0);
    expect(t.balance()).toBe(5);
    expect(t.store.toolCalls.size).toBe(0);
  });

  it("returns 401 without a valid key", async () => {
    const t = setup(5);
    const res = await frozenSearch(post({ run_id: RUN.id, query: "x" }, { authorization: "Bearer nope" }), t.deps);
    expect(res.status).toBe(401);
  });

  it("returns 402 at zero balance, with no Keenable call", async () => {
    const t = setup(0);
    const res = await frozenSearch(post({ run_id: RUN.id, query: "x" }), t.deps);
    expect(res.status).toBe(402);
    const body = await res.json();
    expect(body).toMatchObject({ error: "payment_required", code: "insufficient_credits", balance: "0", required: "1" });
    expect(typeof body.checkout_url).toBe("string");
    const res2 = await frozenFetch(post({ run_id: RUN.id, urls: ["https://a.test/", "https://b.test/"] }), t.deps);
    expect(res2.status).toBe(402);
    expect((await res2.json()).required).toBe("2");
    expect(t.calls).toHaveLength(0);
    expect(t.balance()).toBe(0);
  });

  it("uses the run as_of and charges 1 credit per search and per URL", async () => {
    const t = setup(5);
    const s = await frozenSearch(post({ run_id: RUN.id, query: "x", max_results: 3 }), t.deps);
    expect(s.status).toBe(200);
    expect((await s.json()).credits_charged).toBe(1);
    const f = await frozenFetch(post({ run_id: RUN.id, urls: ["https://a.test/", "https://b.test/"] }), t.deps);
    expect(f.status).toBe(200);
    const fb = await f.json();
    expect(fb.credits_charged).toBe(2);
    expect(fb.pages).toHaveLength(2);
    expect(t.calls.every((c) => c.asOf === RUN.as_of)).toBe(true);
    expect(t.balance()).toBe(2);
  });

  it("replays the same request idempotently: billed once, same result", async () => {
    const t = setup(5);
    const req = () => post({ run_id: RUN.id, query: "x" }, { "idempotency-key": "call-1" });
    const a = await (await frozenSearch(req(), t.deps)).json();
    const b = await (await frozenSearch(req(), t.deps)).json();
    expect(a.credits_charged).toBe(1);
    expect(b.credits_charged).toBe(0);
    expect(b.replayed).toBe(true);
    expect(b.results).toEqual(a.results);
    expect(b.tool_call_id).toBe(a.tool_call_id);
    expect(a.tool_call_id).toBe(`${RUN.id}:_byo:byo_search_call-1`);
    expect(t.calls).toHaveLength(1);
    expect(t.balance()).toBe(4);
    expect([...t.creem.byKey.values()].filter((x) => !x.reversal_of)).toHaveLength(1);

    // Without a header, the same fetch in the same run also bills once.
    const f = () => post({ run_id: RUN.id, urls: ["https://a.test/"] });
    expect((await (await frozenFetch(f(), t.deps)).json()).credits_charged).toBe(1);
    expect((await (await frozenFetch(f(), t.deps)).json()).credits_charged).toBe(0);
    expect(t.balance()).toBe(3);
  });

  it("returns 409 run_not_frozen for a control run, before any meter call", async () => {
    const t = setup(5);
    const control: Run = { ...RUN, id: "run_c", mode: "live" };
    const getRun = t.deps.runner.db.getRun;
    t.deps.runner.db.getRun = async (id) => (id === control.id ? control : getRun(id));
    const s = await frozenSearch(post({ run_id: control.id, query: "x" }), t.deps);
    expect(s.status).toBe(409);
    expect(await s.json()).toEqual({ error: "run_not_frozen" });
    const f = await frozenFetch(post({ run_id: control.id, urls: ["https://a.test/"] }), t.deps);
    expect(f.status).toBe(409);
    expect(await f.json()).toEqual({ error: "run_not_frozen" });
    expect(t.calls).toHaveLength(0);
    expect(t.store.toolCalls.size).toBe(0);
    expect(t.balance()).toBe(5);
  });

  it("returns 409 idempotency_key_mismatch when a key is reused with a different body, and bills nothing", async () => {
    const t = setup(5);
    const a = await frozenSearch(post({ run_id: RUN.id, query: "x" }, { "idempotency-key": "k1" }), t.deps);
    expect(a.status).toBe(200);
    const ab = await a.json();
    expect(ab.credits_charged).toBe(1);
    expect(ab).not.toHaveProperty("request_hash");
    const b = await frozenSearch(post({ run_id: RUN.id, query: "y" }, { "idempotency-key": "k1" }), t.deps);
    expect(b.status).toBe(409);
    expect(await b.json()).toEqual({ error: "idempotency_key_mismatch" });
    const c = await frozenSearch(post({ run_id: RUN.id, query: "x", max_results: 2 }, { "idempotency-key": "k1" }), t.deps);
    expect(c.status).toBe(409);
    expect(t.calls).toHaveLength(1);
    expect(t.balance()).toBe(4);
    expect([...t.creem.byKey.values()].filter((x) => !x.reversal_of)).toHaveLength(1);
  });

  it("run-start recovery skips a BYO call younger than LEASE_MS and recovers it after", async () => {
    const t = setup(5);
    expect(await t.store.reserveBalance(RUN.account_id, 2)).toBe(true);
    const row = { run_id: RUN.id, kind: "search" as const, credits: 1, keenable_cost_usd: null, state: "reserved" as const, result: null };
    const byo = `${RUN.id}:_byo:byo_search_k1`;
    const byoQ = `${RUN.id}:${Q.id}:byo_search_k2`;
    await t.store.insertToolCall({ ...row, id: byo, question_id: "_byo" });
    await t.store.insertToolCall({ ...row, id: byoQ, question_id: Q.id });
    t.creem.balances.set(CREEM_ACC, 3);
    await recoverAccount(t.mdeps, RUN.account_id);
    expect(t.store.toolCalls.has(byo)).toBe(true);
    expect(t.store.toolCalls.has(byoQ)).toBe(true);

    t.store.createdAt.set(byo, Date.now() - LEASE_MS - 1);
    t.store.createdAt.set(byoQ, Date.now() - LEASE_MS - 1);
    await recoverAccount(t.mdeps, RUN.account_id);
    expect(t.store.toolCalls.has(byo)).toBe(false);
    expect(t.store.toolCalls.has(byoQ)).toBe(false);

    const now = Date.now();
    expect(isFreshByoCall("run_1:q_1:toolu_1", "q_1", now, now)).toBe(false);
    expect(isFreshByoCall("run_1:_byo:byo_fetch_h1", "_byo", now - LEASE_MS + 1000, now)).toBe(true);
    expect(isFreshByoCall("run_1:q_1:byo_fetch_h1", "q_1", now - LEASE_MS, now)).toBe(false);
  });

  it("rejects a URL as query and a blocked host", async () => {
    const t = setup(5);
    expect((await frozenSearch(post({ run_id: RUN.id, query: "https://a.test/" }), t.deps)).status).toBe(400);
    expect((await frozenFetch(post({ run_id: RUN.id, urls: ["https://polymarket.com/e"] }), t.deps)).status).toBe(400);
    expect(t.balance()).toBe(5);
  });

  it("stores a forecast once; a different second forecast is a 409", async () => {
    const t = setup(5);
    const a = await submitForecast(post({ question_id: Q.id, probability: 0.3, rationale: "r" }), t.deps, RUN.id);
    expect(a.status).toBe(200);
    expect(await a.json()).toMatchObject({ run_id: RUN.id, question_id: Q.id, probability: 0.3, model_cost_usd: "0" });
    expect((await submitForecast(post({ question_id: Q.id, probability: 0.3 }), t.deps, RUN.id)).status).toBe(200);
    expect((await submitForecast(post({ question_id: Q.id, probability: 0.7 }), t.deps, RUN.id)).status).toBe(409);
    expect((await submitForecast(post({ question_id: Q.id, probability: 1 }), t.deps, RUN.id)).status).toBe(400);
    expect((await submitForecast(post({ question_id: "nope", probability: 0.5 }), t.deps, RUN.id)).status).toBe(404);
  });
});
