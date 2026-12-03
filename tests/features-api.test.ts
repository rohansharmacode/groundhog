/** API v2 (docs/api-v2.md): allow-list, leaderboard, sources, leaks, public keys, shareable report. No network, no database. */
import { describe, expect, it, vi } from "vitest";
import {
  ALLOWED_MODELS, FREE_CREDITS, getLeaderboard, getLeaks, getPublicReport, getSources, isBeforeCutoff, postKeys, postShare,
  type DoneRun, type FeatureDeps, type KeyCreem, type KeyDeps, type SourceRow,
} from "../lib/features-api";
import { hashApiKey } from "../lib/auth";
import type { RunData } from "../lib/runner-db";
import type { AccountRow, Forecast, Question } from "../lib/types";

const mocked = vi.hoisted(() => ({ inserted: [] as unknown[] }));
vi.mock("../lib/settings", () => ({ hydrateEnvFromSettings: async () => {} }));
vi.mock("../lib/db", async (orig) => ({
  ...(await orig<typeof import("../lib/db")>()),
  pgStore: { getAccountByKeyHash: async (h: string) => (h === hashApiKey("gh_good") ? { id: "acc_1" } : null) },
}));
vi.mock("../lib/meter", async (orig) => ({ ...(await orig<typeof import("../lib/meter")>()), recoverAccount: async () => {} }));
vi.mock("../lib/runner-db", () => ({
  questionSet: async (id: string) => {
    if (id !== "set_1") throw new Error("unknown set");
    return [{ id: "q1", as_of: "2026-09-01T00:00:00Z" }];
  },
  insertRun: async (run: unknown) => void mocked.inserted.push(run),
}));
const { POST: postRuns } = await import("../app/v1/runs/route");
const { createRunFromSet, CreateRunError } = await import("../lib/run-create");

const SET = "set_1";
const AS_OF = "2026-09-01T00:00:00Z";
const Q = (id: string, outcome: 0 | 1, market: number | null): Question =>
  ({ id, set_id: SET, text: `Question ${id}?`, as_of: AS_OF, outcome, market_prob_at_as_of: market }) as unknown as Question;
const QUESTIONS = [Q("q1", 1, 0.6), Q("q2", 0, 0.3)];
const uuid = (n: number) => `run_0000000${n}-0000-4000-8000-000000000000`;
const run = (n: number, p: Partial<DoneRun> = {}): DoneRun => ({
  id: uuid(n), account_id: "acc_1", set_id: SET, as_of: AS_OF, mode: "frozen", model: "claude-haiku-5-5",
  status: "created", contaminated: false, created_at: `2026-12-0${n}T00:00:00Z`, share_id: null, ...p,
});
const fc = (runId: string, qid: string, p: number): Forecast => ({ run_id: runId, question_id: qid, probability: p, rationale: "", model_cost_usd: "0" });

function deps(runs: DoneRun[], forecasts: Forecast[] = [], over: Partial<FeatureDeps> = {}): FeatureDeps {
  return {
    authenticate: async (req) => (req.headers.get("authorization") === "Bearer gh_good" ? { id: "acc_1" } : null),
    getRun: async (id) => runs.find((r) => r.id === id) ?? null,
    getRunByShareId: async (sid) => runs.find((r) => r.share_id === sid) ?? null,
    async shareRun(id, accountId, newId) {
      const r = runs.find((x) => x.id === id && x.account_id === accountId);
      if (!r) return null;
      r.share_id ??= newId;
      return r.share_id;
    },
    questionSet: async (id) => {
      if (id !== SET) throw new Error("no set");
      return QUESTIONS;
    },
    loadRunData: async () => ({ questions: [], forecasts: [], served: [], credits_spent: 0, keenable_cost_usd: "0" }),
    // Newest first, as the SQL port returns them.
    doneRuns: async () => [...runs].sort((a, b) => b.created_at.localeCompare(a.created_at)),
    forecasts: async (ids) => forecasts.filter((f) => ids.includes(f.run_id)),
    creditsByRun: async (ids) => new Map(ids.map((i) => [i, 10])),
    sourceRows: async () => [],
    transcripts: async () => new Map([["q1", []], ["q2", []]]),
    ...over,
  };
}
const get = (path: string, auth?: string) => new Request(`http://localhost${path}`, auth ? { headers: { authorization: `Bearer ${auth}` } } : {});

describe("A. POST /v1/runs model allow-list", () => {
  const post = (body: unknown, key = "gh_good") =>
    postRuns(new Request("http://localhost/v1/runs", { method: "POST", headers: { authorization: `Bearer ${key}` }, body: JSON.stringify(body) }));

  it("rejects a bad key with 401", async () => {
    expect((await post({ set_id: SET, mode: "frozen" }, "gh_bad")).status).toBe(401);
  });
  it("rejects a model outside the allow-list with 400 invalid_model", async () => {
    for (const model of ["claude-haiku-4-5", "gpt-5", null, 3, "stub"]) {
      const r = await post({ set_id: SET, mode: "frozen", model });
      expect(r.status).toBe(400);
      expect(await r.json()).toMatchObject({ code: "invalid_model", allowed: [...ALLOWED_MODELS] });
    }
  });
  it("accepts each allowed model and defaults to claude-haiku-5-5", async () => {
    for (const model of ALLOWED_MODELS) {
      const r = await post({ set_id: SET, mode: "frozen", model });
      expect(r.status).toBe(201);
      expect((await r.json()).model).toBe(model);
    }
    const r = await post({ set_id: SET, mode: "live" });
    expect((await r.json()).model).toBe("claude-haiku-5-5");
  });
  it("applies the same allow-list in the shared path that MCP create_run uses", async () => {
    await expect(createRunFromSet("acc_1", SET, "frozen", "gpt-5")).rejects.toThrow(CreateRunError);
    await expect(createRunFromSet("acc_1", SET, "frozen", "gpt-5")).rejects.toThrow("invalid_model");
    expect((await createRunFromSet("acc_1", SET, "frozen", "claude-opus-5-5")).run.model).toBe("claude-opus-5-5");
  });
});

describe("A. GET /v1/leaderboard", () => {
  it("needs no key, and gives best and latest Brier per model from real done frozen runs only", async () => {
    const runs = [
      run(1, { share_id: "shr_" + "a".repeat(32) }), run(2), // haiku: run 2 is latest; run 1 is shared
      run(3, { model: "claude-opus-5-5" }),
      run(4, { mode: "live" }), // live: excluded
      run(5, { model: "stub" }), // stub: excluded
      run(6, { contaminated: true }), // contaminated: excluded
      run(7, { set_id: "other" }),
    ];
    const fs = [
      fc(uuid(1), "q1", 0.9), fc(uuid(1), "q2", 0.1), // Brier (0.01 + 0.01) / 2 = 0.01
      fc(uuid(2), "q1", 0.5), fc(uuid(2), "q2", 0.5), // 0.25
      fc(uuid(3), "q1", 0.7), fc(uuid(3), "q2", 0.3), // 0.09
      ...[4, 5, 6, 7].flatMap((n) => [fc(uuid(n), "q1", 1), fc(uuid(n), "q2", 0)]),
    ];
    const r = await getLeaderboard(get(`/v1/leaderboard?set=${SET}`), deps(runs, fs));
    expect(r.status).toBe(200);
    const body = await r.json();
    expect(body.models.map((m: { model: string }) => m.model)).toEqual(["claude-haiku-5-5", "claude-opus-5-5"]);
    const haiku = body.models[0];
    expect(haiku.runs).toBe(2);
    expect(haiku.best).toMatchObject({ share_id: "shr_" + "a".repeat(32), n: 2, n_market: 2, beat_market_count: 2 });
    expect(haiku.best.brier).toBeCloseTo(0.01, 10);
    // Market Brier: ((0.6 - 1)^2 + (0.3 - 0)^2) / 2 = 0.125
    expect(haiku.best.brier_market).toBeCloseTo(0.125, 10);
    expect(haiku.latest.share_id).toBeNull();
    expect(haiku.latest.brier).toBeCloseTo(0.25, 10);
    expect(JSON.stringify(body)).not.toContain("acc_1");
    // No run id is published, so the leaderboard gives no way into a private run.
    expect(JSON.stringify(body)).not.toContain("run_");
    expect(haiku.best).not.toHaveProperty("run_id");
  });
  it("gives 400 for a missing or unknown set", async () => {
    expect((await getLeaderboard(get("/v1/leaderboard"), deps([]))).status).toBe(400);
    expect((await getLeaderboard(get("/v1/leaderboard?set=nope"), deps([]))).status).toBe(400);
  });
});

const row = (qid: string, url: string, p: Partial<SourceRow> = {}): SourceRow => ({
  question_id: qid, tool_call_id: `x:${qid}:toolu_1`, kind: "search", url, acquired_at: "2026-08-01T00:00:00Z",
  published_at: "2026-08-01T00:00:00Z", leaked: false, result: { results: [{ url, title: `T ${url}` }] }, ...p,
});

describe("B. GET /v1/runs/{id}/questions/{qid}/sources", () => {
  const r1 = run(1);
  const transcript = [{ role: "assistant", content: [{ type: "tool_use", id: "toolu_1", name: "web_search", input: { query: "fed rate" } }] }];
  const d = deps([r1], [], {
    sourceRows: async () => [
      row("q1", "https://www.a.com/x", { tool_call_id: `${r1.id}:q1:toolu_1` }),
      row("q1", "https://b.com/y", { tool_call_id: `${r1.id}:q1:toolu_2:r2`, kind: "fetch", published_at: null, acquired_at: "2026-10-01T00:00:00Z", leaked: true, result: { pages: [{ url: "https://b.com/y", title: "B" }] } }),
      row("q2", "https://c.com/z"),
    ],
    transcripts: async () => new Map([["q1", transcript], ["q2", []]]),
  });
  const path = `/v1/runs/${r1.id}/questions/q1/sources`;

  it("needs the owner key", async () => {
    expect((await getSources(get(path), r1.id, "q1", d)).status).toBe(401);
    const other = { ...d, authenticate: async () => ({ id: "acc_2" }) };
    expect((await getSources(get(path, "gh_good"), r1.id, "q1", other)).status).toBe(404);
    expect((await getSources(get(path, "gh_good"), "run\u0000x", "q1", d)).status).toBe(404);
    expect((await getSources(get(path, "gh_good"), r1.id, "q9", d)).status).toBe(404);
  });
  it("returns served docs with title, host, dates, before_cutoff and query", async () => {
    const body = await (await getSources(get(path, "gh_good"), r1.id, "q1", d)).json();
    expect(body.sources).toEqual([
      { url: "https://www.a.com/x", title: "T https://www.a.com/x", host: "a.com", published_at: "2026-08-01T00:00:00Z", acquired_at: "2026-08-01T00:00:00Z", before_cutoff: true, leaked: false, dropped: false, kind: "search", query: "fed rate" },
      { url: "https://b.com/y", title: "B", host: "b.com", published_at: null, acquired_at: "2026-10-01T00:00:00Z", before_cutoff: false, leaked: true, dropped: true, kind: "fetch", query: null },
    ]);
  });
  it("before_cutoff uses published_at, then acquired_at, and unknown counts as after", () => {
    expect(isBeforeCutoff(AS_OF, "2026-09-01T00:00:00Z", "2026-12-01T00:00:00Z")).toBe(true);
    expect(isBeforeCutoff(AS_OF, "2026-09-02T00:00:00Z", null)).toBe(false);
    expect(isBeforeCutoff(AS_OF, null, "2026-08-01T00:00:00Z")).toBe(true);
    expect(isBeforeCutoff(AS_OF, null, null)).toBe(false);
  });
});

describe("B. GET /v1/leaks", () => {
  const frozen = run(1);
  const live = run(2, { mode: "live" });
  const rowsFor = (id: string): SourceRow[] =>
    id === frozen.id
      ? [row("q1", "https://f.com/1"), row("q1", "https://f.com/late", { published_at: "2026-10-01T00:00:00Z" })]
      : [
          row("q1", "https://l.com/old"),
          row("q1", "https://l.com/a", { published_at: "2026-10-01T00:00:00Z" }),
          row("q1", "https://l.com/a", { published_at: "2026-10-01T00:00:00Z" }),
          row("q1", "https://l.com/b", { published_at: "2026-11-01T00:00:00Z" }),
          row("q1", "https://l.com/c", { published_at: "2026-09-15T00:00:00Z" }),
          row("q1", "https://l.com/d", { published_at: null, acquired_at: null }),
          row("q2", "https://l.com/e", { published_at: "2026-10-01T00:00:00Z" }),
        ];

  it("is not ready until a done frozen run and a done live run of the same model exist", async () => {
    let body = await (await getLeaks(get(`/v1/leaks?set=${SET}`), deps([frozen]))).json();
    expect(body).toEqual({ set_id: SET, ready: false, questions: [] });
    body = await (await getLeaks(get(`/v1/leaks?set=${SET}`), deps([frozen, run(3, { mode: "live", model: "claude-opus-5-5" })]))).json();
    expect(body.ready).toBe(false);
    body = await (await getLeaks(get(`/v1/leaks?set=${SET}`), deps([run(4, { model: "stub" }), run(5, { mode: "live", model: "stub" })]))).json();
    expect(body.ready).toBe(false);
  });
  it("counts post-cutoff docs on each run and lists the top 3 live leaks", async () => {
    const r = await getLeaks(get(`/v1/leaks?set=${SET}`), deps([frozen, live], [], { sourceRows: async (id) => rowsFor(id) }));
    const body = await r.json();
    expect(body).toMatchObject({ ready: true, model: "claude-haiku-5-5", frozen_share_id: null, live_share_id: null });
    expect(body.frozen_run_id).toBe(frozen.id);
    expect(body.live_run_id).toBe(live.id);
    expect(body.frozen_run_id).toBe(frozen.id);
    expect(body.live_run_id).toBe(live.id);
    const q1 = body.questions[0];
    expect(q1).toMatchObject({ question_id: "q1", frozen_docs: 2, frozen_post_cutoff: 1, live_docs: 6, live_post_cutoff: 5 });
    expect(q1.top_live_leaks.map((d: { url: string }) => d.url)).toEqual(["https://l.com/a", "https://l.com/b", "https://l.com/c"]);
    expect(q1.top_live_leaks[0].times_served).toBe(2);
    expect(q1.top_live_leaks[0]).not.toHaveProperty("query");
    expect(body.totals).toEqual({ frozen_docs: 2, frozen_post_cutoff: 1, live_docs: 7, live_post_cutoff: 6 });
  });
  it("returns Brier scores and per question forecasts for the pair", async () => {
    const fcs = [fc(frozen.id, "q1", 0.5), fc(frozen.id, "q2", 0.5), fc(live.id, "q1", 0.9), fc(live.id, "q2", 0.1)];
    const body = await (await getLeaks(get(`/v1/leaks?set=${SET}`), deps([frozen, live], fcs, { sourceRows: async (id) => rowsFor(id) }))).json();
    expect(body.frozen_brier).toBeCloseTo(0.25);
    expect(body.live_brier).toBeCloseTo(0.01);
    expect(body.market_brier).toBeCloseTo((0.16 + 0.09) / 2);
    expect(body.n_scored).toBe(2);
    expect(body.questions[0]).toMatchObject({ outcome: 1, market_prob: 0.6, frozen_prob: 0.5, live_prob: 0.9 });
  });
  it("rejects a model outside the allow-list and a missing set", async () => {
    expect((await getLeaks(get(`/v1/leaks?set=${SET}&model=gpt`), deps([]))).status).toBe(400);
    expect((await getLeaks(get("/v1/leaks"), deps([]))).status).toBe(400);
  });
});

class FakeKeyCreem implements KeyCreem {
  balances = new Map<string, number>();
  creditKeys: string[] = [];
  fail = false;
  async createCustomer() {
    if (this.fail) throw new Error("down");
    return { id: "cust_1" };
  }
  async createCreditAccount() { return { id: `ca_${this.balances.size + 1}` }; }
  async credit(id: string, amount: string, _r: string, key: string) {
    this.creditKeys.push(key);
    this.balances.set(id, (this.balances.get(id) ?? 0) + Number.parseInt(amount, 10));
  }
  async balance(id: string) { return String(this.balances.get(id) ?? 0); }
}

function keyDeps(creem = new FakeKeyCreem()) {
  const hits = new Map<string, number>();
  const events: string[] = [];
  const accounts: AccountRow[] = [];
  const d: KeyDeps = {
    async rateLimit(ip, limit) {
      const n = hits.get(ip) ?? 0;
      if (n >= limit) return false;
      hits.set(ip, n + 1);
      return true;
    },
    creem: () => creem,
    insertAccount: async (a) => {
      events.push(`insert:${a.balance_cached}`);
      accounts.push(a);
    },
    setBalance: async (id, n) => {
      events.push(`balance:${n}`);
      accounts.find((a) => a.id === id)!.balance_cached = n;
    },
  };
  const origCredit = creem.credit.bind(creem);
  creem.credit = async (...a) => {
    events.push("credit");
    return origCredit(...a);
  };
  return { d, accounts, creem, events };
}
const keyReq = (ip: string) => new Request("http://localhost/v1/keys", { method: "POST", headers: { "x-forwarded-for": `${ip}, 10.0.0.1` } });

describe("C. POST /v1/keys", () => {
  it("makes an account with 20 test credits, returns the key once and stores only its hash", async () => {
    const { d, accounts, creem } = keyDeps();
    const r = await postKeys(keyReq("1.2.3.4"), d);
    expect(r.status).toBe(201);
    const body = await r.json();
    expect(body.api_key).toMatch(/^gh_[0-9a-f]{48}$/);
    expect(body.balance).toBe(String(FREE_CREDITS));
    expect(typeof body.balance).toBe("string");
    expect(accounts).toHaveLength(1);
    expect(accounts[0].api_key_hash).toBe(hashApiKey(body.api_key));
    expect(JSON.stringify(accounts)).not.toContain(body.api_key);
    expect(accounts[0].balance_cached).toBe(20);
    expect(creem.creditKeys).toEqual([`seed:${accounts[0].id}`]);
    expect(body.seeded).toBe(true);
  });
  it("inserts the local account row before the CREEM grant, so no funded account is an orphan", async () => {
    const { d, events } = keyDeps();
    await postKeys(keyReq("8.8.8.8"), d);
    expect(events).toEqual(["insert:0", "credit", "balance:20"]);
  });
  it("still returns the key when the grant fails, with balance 0 and seeded false", async () => {
    const creem = new FakeKeyCreem();
    creem.credit = async () => {
      throw new Error("timeout");
    };
    const { d, accounts } = keyDeps(creem);
    const r = await postKeys(keyReq("9.9.9.9"), d);
    expect(r.status).toBe(201);
    const body = await r.json();
    expect(body).toMatchObject({ balance: "0", seeded: false });
    expect(accounts[0].api_key_hash).toBe(hashApiKey(body.api_key));
  });
  it("limits each IP to 5 keys per hour with 429", async () => {
    const { d, accounts } = keyDeps();
    const codes: number[] = [];
    for (let i = 0; i < 7; i++) codes.push((await postKeys(keyReq("5.5.5.5"), d)).status);
    expect(codes).toEqual([201, 201, 201, 201, 201, 429, 429]);
    const r = await postKeys(keyReq("5.5.5.5"), d);
    expect(r.headers.get("retry-after")).toBe("3600");
    expect((await postKeys(keyReq("6.6.6.6"), d)).status).toBe(201);
    expect(accounts).toHaveLength(6);
  });
  it("makes no account when CREEM fails", async () => {
    const creem = new FakeKeyCreem();
    creem.fail = true;
    const { d, accounts } = keyDeps(creem);
    const r = await postKeys(keyReq("7.7.7.7"), d);
    expect(r.status).toBe(503);
    expect(accounts).toHaveLength(0);
  });
});

describe("D. Opt-in shared reports", () => {
  const SHR = /^shr_[0-9a-f]{32}$/;
  const data = (statuses: Array<"done" | "running">): RunData => ({
    questions: statuses.map((s, i) => ({
      question_id: `q${i + 1}`, status: s,
      transcript: [{ role: "assistant", content: [{ type: "tool_use", id: "t1", name: "web_search", input: { query: "secret query" } }] }],
    })),
    forecasts: [fc(uuid(1), "q1", 0.8)],
    served: [],
    credits_spent: 1,
    keenable_cost_usd: "0.001000",
  });
  const share = (d: FeatureDeps, id: string, key?: string) =>
    postShare(new Request(`http://localhost/v1/runs/${id}/share`, { method: "POST", headers: key ? { authorization: `Bearer ${key}` } : {} }), id, d);

  it("an unshared run is never public, and a run id is not accepted as a share id", async () => {
    const r1 = run(1);
    const d = deps([r1], [], { loadRunData: async () => data(["done", "done"]) });
    expect((await getPublicReport(r1.id, d)).status).toBe(404);
    expect((await getPublicReport("shr_" + "0".repeat(32), d)).status).toBe(404);
    expect((await getPublicReport("run\u0000x", d)).status).toBe(404);
  });
  it("only the owner can share, and sharing is idempotent", async () => {
    const r1 = run(1);
    const d = deps([r1]);
    expect((await share(d, r1.id)).status).toBe(401);
    const other = { ...d, authenticate: async () => ({ id: "acc_2" }) };
    expect((await share(other, r1.id, "gh_other")).status).toBe(404);
    expect(r1.share_id).toBeNull();
    const a = await (await share(d, r1.id, "gh_good")).json();
    expect(a.share_id).toMatch(SHR);
    expect(a.share_id).not.toContain(r1.id.slice(4, 12));
    const b = await (await share(d, r1.id, "gh_good")).json();
    expect(b.share_id).toBe(a.share_id);
  });
  it("a leaderboard entry gives no public access to an unshared run", async () => {
    const r1 = run(1);
    const d = deps([r1], [fc(r1.id, "q1", 0.9), fc(r1.id, "q2", 0.1)]);
    const board = await (await getLeaderboard(get(`/v1/leaderboard?set=${SET}`), d)).json();
    expect(board.models[0].best.share_id).toBeNull();
    expect((await getPublicReport(r1.id, d)).status).toBe(404);
  });
  it("the shared report has no queries, no run id, no account data; outcomes hidden until done", async () => {
    const r1 = run(1, { status: "running" });
    let statuses: Array<"done" | "running"> = ["done", "running"];
    const d = deps([r1], [], { loadRunData: async () => data(statuses) });
    const { share_id } = await (await share(d, r1.id, "gh_good")).json();
    let res = await getPublicReport(share_id, d);
    expect(res.status).toBe(200);
    let body = await res.json();
    const text = JSON.stringify(body);
    for (const s of ["secret query", "acc_1", r1.id, "gh_"]) expect(text).not.toContain(s);
    expect(body.run).not.toHaveProperty("id");
    expect(body.run).not.toHaveProperty("account_id");
    expect(body.run.share_id).toBe(share_id);
    expect(body.questions[0]).not.toHaveProperty("queries");
    expect(body.questions.map((q: { outcome: unknown }) => q.outcome)).toEqual([null, null]);
    expect(body.score).toBeNull();
    statuses = ["done", "done"];
    body = await (await getPublicReport(share_id, d)).json();
    expect(body.questions.map((q: { outcome: unknown }) => q.outcome)).toEqual([1, 0]);
    expect(body.score).not.toBeNull();
  });
});
