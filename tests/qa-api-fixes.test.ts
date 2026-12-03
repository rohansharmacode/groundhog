/** API QA findings 1 to 7. Fake db, fake CREEM, fake Keenable. No network, no database. */
import { describe, expect, it, vi } from "vitest";
import { frozenFetch, frozenSearch, MAX_QUERY_CHARS, type ByoDeps } from "../lib/byo-api";
import { postCheckout, type CheckoutDeps } from "../lib/checkout-api";
import { CreemError } from "../lib/creem";
import { isValidId, unsafeFetchUrl } from "../lib/guard";
import { meteredCall, type MeterDeps } from "../lib/meter";
import type { RunnerDb, RunnerDeps, RunnerKeenable } from "../lib/runner";
import { ensureCreditAccount, tryEnsureWebhook, type SettingsKv } from "../lib/setup";
import type { Run } from "../lib/types";
import { GET as getRun } from "../app/v1/runs/[id]/route";
import { POST as execute } from "../app/v1/runs/[id]/questions/[qid]/execute/route";
import { FakeCreem, FakeStore } from "./fakes";

const RUN: Run = {
  id: "run_1", account_id: "acc_1", set_id: "set_1", as_of: "2026-09-01T00:00:00Z",
  mode: "frozen", model: "claude-haiku-5-5", status: "running", contaminated: false,
};
const CA = "ca_1";

function setup(balance: number, creemBalance = balance) {
  const store = new FakeStore();
  const creem = new FakeCreem();
  store.accounts.set(RUN.account_id, {
    id: RUN.account_id, creem_customer_id: "cust_1", creem_credit_account_id: CA, balance_cached: balance, api_key_hash: "h",
  });
  store.runAccount.set(RUN.id, RUN.account_id);
  creem.balances.set(CA, creemBalance);
  const mdeps: MeterDeps = { store, creem, checkoutUrl: async () => "https://checkout.test/x" };
  const db = { getRun: async (id: string) => (id === RUN.id ? RUN : null), saveServedDocuments: async () => {} } as unknown as RunnerDb;
  const fetched: string[][] = [];
  const searched: string[] = [];
  let notCaptured = new Set<string>();
  const keenable: RunnerKeenable = {
    async search(i) {
      searched.push(i.query);
      return { results: [], costUsd: "0.001" };
    },
    async fetch(i) {
      fetched.push(i.urls);
      return { pages: i.urls.map((url) => ({ url, not_captured: notCaptured.has(url), content: notCaptured.has(url) ? null : "page" })), costUsd: "0.002" };
    },
  };
  const meter: RunnerDeps["meter"] = { call: (req, fn) => meteredCall(mdeps, req, fn), recoverQuestion: async () => {} };
  const runner = { db, keenable, meter } as unknown as RunnerDeps;
  const deps: ByoDeps = { runner, authenticate: async () => ({ id: RUN.account_id }) };
  return {
    deps, store, creem, fetched, searched,
    setNotCaptured: (urls: string[]) => (notCaptured = new Set(urls)),
    balance: () => store.accounts.get(RUN.account_id)!.balance_cached,
    creemBalance: () => creem.balances.get(CA),
  };
}

function post(body: unknown): Request {
  return new Request("http://localhost/v1/x", {
    method: "POST",
    headers: { authorization: "Bearer gh_test", "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("1. ids with NUL or odd bytes", () => {
  it("isValidId accepts run and question ids and refuses NUL, slash and empty", () => {
    expect(isValidId("run_0b6f1c3e-1d2a-4b4c-9a6e-1f2e3d4c5b6a")).toBe(true);
    expect(isValidId("q001")).toBe(true);
    for (const bad of ["run\u0000x", "q\u0000x", "", "a/b", "a b", "x".repeat(129), "ré"]) expect(isValidId(bad)).toBe(false);
  });

  it("GET /v1/runs/{id} and execute return 404 before any DB call", async () => {
    const saved = process.env.DATABASE_URL;
    delete process.env.DATABASE_URL; // any DB call would throw and give 500
    try {
      const auth = { headers: { authorization: "Bearer gh_x" } };
      const r1 = await getRun(new Request("http://localhost/v1/runs/run%00x", auth), { params: Promise.resolve({ id: "run\u0000x" }) });
      expect(r1.status).toBe(404);
      const r2 = await execute(new Request("http://localhost/v1/runs/run_1/questions/q%00x/execute", { method: "POST", ...auth }), {
        params: Promise.resolve({ id: "run_1", qid: "q\u0000x" }),
      });
      expect(r2.status).toBe(404);
    } finally {
      if (saved !== undefined) process.env.DATABASE_URL = saved;
    }
  });
});

describe("2. search query length", () => {
  it("returns 400 for a query over the cap, before the meter", async () => {
    const t = setup(5);
    const res = await frozenSearch(post({ run_id: RUN.id, query: "a".repeat(400_000) }), t.deps);
    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe("query_too_long");
    expect(t.searched).toHaveLength(0);
    expect(t.store.toolCalls.size).toBe(0);
    expect(t.balance()).toBe(5);
    const ok = await frozenSearch(post({ run_id: RUN.id, query: "a ".repeat(MAX_QUERY_CHARS / 2).trim() }), t.deps);
    expect(ok.status).toBe(200);
  });
});

describe("3. fetch guard", () => {
  it("refuses private, loopback, link-local and metadata IP literals and non-http schemes", () => {
    const blocked = [
      "http://169.254.169.254/latest", "http://127.0.0.1/", "http://10.1.2.3/", "http://172.16.0.1/", "http://192.168.1.1/",
      "http://0.0.0.0/", "http://2130706433/", "http://0x7f.1/", "http://[::1]/", "http://[fe80::1]/", "http://[fd00:ec2::254]/",
      "http://[::ffff:169.254.169.254]/", "http://localhost:3000/", "http://metadata.google.internal/",
    ];
    for (const u of blocked) expect(unsafeFetchUrl(u), u).toBe("private_address");
    for (const u of ["file:///etc/passwd", "ftp://example.com/", "gopher://x/", "javascript:alert(1)", "not a url"]) {
      expect(unsafeFetchUrl(u), u).toBe("invalid_url");
    }
    for (const u of ["https://example.com/a", "http://8.8.8.8/", "https://[2606:4700::1111]/", "https://172.32.0.1/"]) {
      expect(unsafeFetchUrl(u), u).toBeNull();
    }
  });

  it("BYO fetch returns 400 for a metadata URL, before the meter", async () => {
    const t = setup(5);
    const res = await frozenFetch(post({ run_id: RUN.id, urls: ["http://169.254.169.254/latest"] }), t.deps);
    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe("private_address");
    const res2 = await frozenFetch(post({ run_id: RUN.id, urls: ["file:///etc/passwd"] }), t.deps);
    expect(res2.status).toBe(400);
    expect(t.fetched).toHaveLength(0);
    expect(t.store.toolCalls.size).toBe(0);
    expect(t.balance()).toBe(5);
  });
});

describe("4. a page not captured costs nothing", () => {
  it("all pages not captured: 0 credits, CREEM and cache unchanged, replay bills nothing", async () => {
    const t = setup(5);
    t.setNotCaptured(["https://a.test/1"]);
    const body = { run_id: RUN.id, urls: ["https://a.test/1"] };
    const res = await frozenFetch(post(body), t.deps);
    expect(res.status).toBe(200);
    const out = await res.json();
    expect(out.credits_charged).toBe(0);
    expect(out.pages[0].not_captured).toBe(true);
    expect(t.balance()).toBe(5);
    expect(t.creemBalance()).toBe(5);
    expect([...t.store.toolCalls.values()]).toMatchObject([{ state: "settled", credits: 0 }]);
    const again = await (await frozenFetch(post(body), t.deps)).json();
    expect(again).toMatchObject({ replayed: true, credits_charged: 0 });
    expect(t.fetched).toHaveLength(1);
    expect(t.creemBalance()).toBe(5);
  });

  it("2 URLs, 1 not captured: 1 credit, in CREEM and in the cache", async () => {
    const t = setup(5);
    t.setNotCaptured(["https://a.test/2"]);
    const res = await frozenFetch(post({ run_id: RUN.id, urls: ["https://a.test/1", "https://a.test/2"] }), t.deps);
    expect((await res.json()).credits_charged).toBe(1);
    expect(t.balance()).toBe(4);
    expect(t.creemBalance()).toBe(4);
  });

  it("all pages served: billed as before, 1 credit per URL", async () => {
    const t = setup(5);
    const res = await frozenFetch(post({ run_id: RUN.id, urls: ["https://a.test/1", "https://a.test/2"] }), t.deps);
    expect((await res.json()).credits_charged).toBe(2);
    expect(t.balance()).toBe(3);
    expect(t.creemBalance()).toBe(3);
  });

  it("the reverse fails: the row stays debited for step 8, and no result is returned", async () => {
    const t = setup(5);
    t.setNotCaptured(["https://a.test/1"]);
    t.creem.reverse = async () => {
      throw new CreemError(500, "internal_error", "fake");
    };
    const res = await frozenFetch(post({ run_id: RUN.id, urls: ["https://a.test/1"] }), t.deps);
    expect(res.status).toBe(502);
    expect([...t.store.toolCalls.values()]).toMatchObject([{ state: "debited" }]);
  });
});

describe("5. checkout run_id", () => {
  const made: Array<string | null> = [];
  const deps = (): CheckoutDeps => ({
    authenticate: async () => ({ id: "acc_1" }),
    getRun: async (id) => (id === "run_mine" ? { account_id: "acc_1" } : id === "run_other" ? { account_id: "acc_2" } : null),
    createCheckout: async (_p, runId) => {
      made.push(runId);
      return { checkout_url: "https://checkout.test/x" };
    },
  });
  it("returns 404 for a run that does not exist or belongs to another account; run_id stays optional", async () => {
    made.length = 0;
    expect((await postCheckout(post({ pack_id: "pack_1k", run_id: "run_none" }), deps())).status).toBe(404);
    expect((await postCheckout(post({ pack_id: "pack_1k", run_id: "run_other" }), deps())).status).toBe(404);
    expect((await postCheckout(post({ pack_id: "pack_1k", run_id: "run\u0000x" }), deps())).status).toBe(404);
    expect(made).toEqual([]);
    expect((await postCheckout(post({ pack_id: "pack_1k", run_id: "run_mine" }), deps())).status).toBe(200);
    expect((await postCheckout(post({ pack_id: "pack_1k" }), deps())).status).toBe(200);
    expect(made).toEqual(["run_mine", null]);
  });
});

describe("6. 402 re-reads the CREEM balance once", () => {
  it("credits added in CREEM outside the webhook are used, not answered with 402", async () => {
    const t = setup(0, 3);
    const res = await frozenSearch(post({ run_id: RUN.id, query: "x news" }), t.deps);
    expect(res.status).toBe(200);
    expect(t.balance()).toBe(2);
    expect(t.creemBalance()).toBe(2);
  });

  it("still 402 when CREEM also has too little, with the CREEM balance read once", async () => {
    const t = setup(0, 0);
    const spy = vi.spyOn(t.creem, "balance");
    const res = await frozenSearch(post({ run_id: RUN.id, query: "x news" }), t.deps);
    expect(res.status).toBe(402);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(t.creem.debitCalls).toHaveLength(0);
  });
});

describe("7. setup", () => {
  const kv = (): SettingsKv & { m: Map<string, string> } => {
    const m = new Map<string, string>();
    return { m, get: async (k) => m.get(k) ?? null, set: async (k, v) => void m.set(k, v) };
  };

  it("409 account_name_conflict on a reused sandbox: makes the account with a unique name and stores it", async () => {
    const names: string[] = [];
    const creem = {
      createCreditAccount: async (_c: string, name: string) => {
        names.push(name);
        if (names.length === 1) throw new CreemError(409, "account_name_conflict", "CREEM POST /v1/customer-credits/accounts: 409");
        return { id: "cca_new", status: "active" };
      },
    };
    const s = kv();
    expect(await ensureCreditAccount(creem, s, "cust_1", () => {})).toBe("cca_new");
    expect(names[1]).not.toBe(names[0]);
    expect(s.m.get("creem_credit_account_id")).toBe("cca_new");
  });

  it("another CREEM error still stops setup", async () => {
    const creem = { createCreditAccount: async () => { throw new CreemError(500, "internal_error", "x"); } };
    await expect(ensureCreditAccount(creem, kv(), "cust_1", () => {})).rejects.toThrow();
  });

  it("a failed webhook create logs a warning and returns null, so setup goes on", async () => {
    const lines: string[] = [];
    const creem = {
      createWebhook: async () => { throw new CreemError(400, "bad_request", "CREEM POST /v1/webhooks: 400"); },
      webhookSecret: async () => "whsec_never",
    };
    const s = kv();
    expect(await tryEnsureWebhook(creem, s, "https://app.test/api/webhooks/creem", (l) => lines.push(l))).toBeNull();
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/warning/);
    expect(lines[0]).not.toMatch(/whsec/);
    expect(s.m.size).toBe(0);
  });
});
