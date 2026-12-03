import { describe, expect, it } from "vitest";
import { buildRunView } from "../lib/run-view";
import { handleMcp, type McpDeps } from "../lib/mcp-server";
import { meteredCall, type MeterDeps } from "../lib/meter";
import type { RunnerDb, RunnerDeps, RunnerKeenable } from "../lib/runner";
import type { Question, Run } from "../lib/types";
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

function setup(balance: number, qStatus: "queued" | "done" = "queued") {
  const store = new FakeStore();
  const creem = new FakeCreem();
  store.accounts.set(RUN.account_id, {
    id: RUN.account_id, creem_customer_id: "c", creem_credit_account_id: "ca_1", balance_cached: balance, api_key_hash: "h",
  });
  store.runAccount.set(RUN.id, RUN.account_id);
  creem.balances.set("ca_1", balance);
  const mdeps: MeterDeps = { store, creem, checkoutUrl: async () => "https://checkout.test/x" };
  const db = {
    getRun: async (id: string) => (id === RUN.id ? RUN : null),
    getQuestion: async () => Q,
    getRunQuestion: async () => null,
    saveServedDocuments: async () => {},
  } as unknown as RunnerDb;
  const calls: string[] = [];
  const keenable: RunnerKeenable = {
    async search(i) {
      calls.push(i.asOf);
      return { results: [{ title: "A", url: "https://a.test/", snippet: "s", published_at: null }], costUsd: "0.001" };
    },
    async fetch() {
      throw new Error("unused");
    },
  };
  const runner = {
    db, keenable,
    meter: { call: (req: never, fn: never) => meteredCall(mdeps, req, fn), recoverQuestion: async () => {} },
  } as unknown as RunnerDeps;
  const deps: McpDeps = {
    byo: { runner },
    authenticate: async (r) => (r.headers.get("authorization") === "Bearer gh_test" ? { id: RUN.account_id } : r.headers.get("authorization") === "Bearer gh_other" ? { id: "acc_2" } : null),
    createRun: async () => ({ run: RUN, questions: [Q] }),
    getRunView: async (accountId, runId) =>
      accountId !== RUN.account_id || runId !== RUN.id
        ? null
        : buildRunView(RUN, [Q], {
            questions: [{ question_id: Q.id, status: qStatus, transcript: [] }],
            forecasts: qStatus === "done" ? [{ run_id: RUN.id, question_id: Q.id, probability: 0.5, rationale: "", model_cost_usd: "0" }] : [],
            served: [], credits_spent: 0, keenable_cost_usd: "0",
          }),
    getBalance: async () => ({ balance: String(store.accounts.get(RUN.account_id)!.balance_cached) }),
  };
  return { deps, calls };
}

function rpc(method: string, params: unknown, auth = "Bearer gh_test"): Request {
  return new Request("http://localhost/api/mcp", {
    method: "POST",
    headers: { authorization: auth, "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
}
const call = (name: string, args: unknown, auth?: string) => rpc("tools/call", { name, arguments: args }, auth);

describe("MCP endpoint", () => {
  it("lists the six tools", async () => {
    const res = await handleMcp(rpc("tools/list", {}), setup(5).deps);
    const names = ((await res.json()).result.tools as Array<{ name: string }>).map((t) => t.name).sort();
    expect(names).toEqual(["create_run", "frozen_fetch", "frozen_search", "get_balance", "get_run", "submit_forecast"]);
  });

  it("returns 401 without a valid key", async () => {
    const res = await handleMcp(rpc("tools/list", {}, "Bearer nope"), setup(5).deps);
    expect(res.status).toBe(401);
  });

  it("runs frozen_search through the fake store and uses the run as_of", async () => {
    const t = setup(5);
    const res = await handleMcp(call("frozen_search", { run_id: RUN.id, query: "x" }), t.deps);
    const out = (await res.json()).result;
    expect(out.isError).toBeFalsy();
    const body = JSON.parse(out.content[0].text);
    expect(body.credits_charged).toBe(1);
    expect(t.calls).toEqual([RUN.as_of]);
  });

  it("maps 402 to a tool error with the checkout_url", async () => {
    const t = setup(0);
    const res = await handleMcp(call("frozen_search", { run_id: RUN.id, query: "x" }), t.deps);
    const out = (await res.json()).result;
    expect(out.isError).toBe(true);
    const body = JSON.parse(out.content[0].text);
    expect(body).toMatchObject({ error: "payment_required", checkout_url: "https://checkout.test/x" });
    expect(t.calls).toHaveLength(0);
  });

  it("rejects a run_id of another account", async () => {
    const t = setup(5);
    const res = await handleMcp(call("frozen_search", { run_id: RUN.id, query: "x" }, "Bearer gh_other"), t.deps);
    const out = (await res.json()).result;
    expect(out.isError).toBe(true);
    expect(JSON.parse(out.content[0].text).status).toBe(404);
    expect(t.calls).toHaveLength(0);
  });

  it("ignores an extra as_of argument and uses the run as_of", async () => {
    const t = setup(5);
    const res = await handleMcp(call("frozen_search", { run_id: RUN.id, query: "x", as_of: "2030-01-01T00:00:00Z" }), t.deps);
    expect((await res.json()).result.isError).toBeFalsy();
    expect(t.calls).toEqual([RUN.as_of]);
  });

  it("create_run returns public questions only", async () => {
    const res = await handleMcp(call("create_run", {}), setup(5).deps);
    const body = JSON.parse((await res.json()).result.content[0].text);
    expect(body.run_id).toBe(RUN.id);
    expect(body.as_of).toBe(RUN.as_of);
    expect(body.questions[0].id).toBe(Q.id);
    expect(body.questions[0]).not.toHaveProperty("outcome");
  });

  it("get_run hides outcomes until the run is done", async () => {
    const open = JSON.parse((await (await handleMcp(call("get_run", { run_id: RUN.id }), setup(5).deps)).json()).result.content[0].text);
    expect(open.questions[0].outcome).toBeNull();
    const done = JSON.parse((await (await handleMcp(call("get_run", { run_id: RUN.id }), setup(5, "done").deps)).json()).result.content[0].text);
    expect(done.questions[0].outcome).toBe(1);
  });

  it("get_balance makes no checkout", async () => {
    const res = await handleMcp(call("get_balance", {}), setup(7).deps);
    const body = JSON.parse((await res.json()).result.content[0].text);
    expect(body.balance).toBe("7");
    expect(body).not.toHaveProperty("checkout_url");
  });
});
