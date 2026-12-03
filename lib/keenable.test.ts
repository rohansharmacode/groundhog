import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { applyAudit, auditDocuments } from "./audit";
import { createKeenable, hostBlocked, KeenablePaymentError, usageCost } from "./keenable";
import { createReplayWriter, memoryReplayStore, scrub } from "./replay";
import type { ServedDocument } from "./types";

const fx = (n: string) => JSON.parse(readFileSync(new URL(`../fixtures/${n}.json`, import.meta.url), "utf8"));
const AS_OF = "2026-09-01T00:00:00Z";

type Step = { status: number; body?: unknown; headers?: Record<string, string> };
function fake(steps: Step[]) {
  const calls: { url: string; body: any; key: string | null }[] = [];
  const impl = (async (url: string, init: any) => {
    calls.push({ url, body: JSON.parse(init.body), key: init.headers["X-API-Key"] });
    const s = steps[Math.min(calls.length - 1, steps.length - 1)]!;
    return new Response(JSON.stringify(s.body ?? {}), { status: s.status, headers: s.headers });
  }) as unknown as typeof fetch;
  return { impl, calls };
}
const waits: number[] = [];
const client = (impl: typeof fetch, extra = {}) =>
  createKeenable({ apiKey: "test-key", fetchImpl: impl, sleep: async (ms) => void waits.push(ms), minIntervalMs: 0, ...extra });

describe("keenable", () => {
  it("falls back to query_time on 403 time_machine_not_enabled", async () => {
    const f = fake([{ status: 403, body: fx("keenable-time-machine-search-403") }, { status: 200, body: fx("keenable-search-query-time-fallback") }]);
    const out = await client(f.impl).searchFrozen({ query: "fed", asOf: AS_OF });
    expect(f.calls[0]!.url).toContain("/v1/time-machine/search");
    expect(f.calls[1]!.url).toContain("/v1/search");
    expect(f.calls[1]!.body.query_time).toBe(AS_OF);
    expect(out.source).toBe("query_time");
    expect(out.results.length).toBe(5);
    expect(out.costUsd).toBe("0.004");
  });

  it("skips Time Machine after a 403 and tries it again after the retry window", async () => {
    let t = 0;
    const f = fake([{ status: 403, body: fx("keenable-time-machine-fetch-403") }, { status: 200, body: { results: [] } }]);
    const c = client(f.impl, { now: () => t, timeMachineRetryMs: 1000 });
    await c.searchFrozen({ query: "a", asOf: AS_OF });
    await c.searchFrozen({ query: "b", asOf: AS_OF });
    expect(f.calls.map((x) => x.url.split("/v1")[1])).toEqual(["/time-machine/search", "/search", "/search"]);
    t = 2000;
    await c.searchFrozen({ query: "c", asOf: AS_OF });
    expect(f.calls[3]!.url).toContain("/time-machine/search");
  });

  it("uses Time Machine when enabled", async () => {
    const body = { results: [{ title: "t", url: "https://a.com/x", snippet: "s", acquired_at: "2026-08-01T00:00:00Z" }], usage: { total: { amount_decimal: "0.0040" } } };
    const f = fake([{ status: 200, body }]);
    const out = await client(f.impl).searchFrozen({ query: "q", asOf: AS_OF, snippetMaxLength: 1000 });
    expect(out.source).toBe("time_machine");
    expect(out.costUsd).toBe("0.0040");
    expect(f.calls[0]!.body).toMatchObject({ as_of: AS_OF, snippet_max_length: 1000 });
  });

  it("reads cost from usage.cost first, then usage.total", () => {
    expect(usageCost({ cost: { amount_decimal: "0.004" }, total: { amount_decimal: "9" } })).toBe("0.004");
    expect(usageCost({ total: { amount_decimal: "0.008" } })).toBe("0.008");
    expect(usageCost({})).toBeNull();
  });

  it("filters blocked hosts and sends exclude_domains in live search", async () => {
    const body = { results: [
      { title: "a", url: "https://polymarket.com/e/x", snippet: "", acquired_at: "2026-08-01T00:00:00Z" },
      { title: "b", url: "https://sub.polymarket.com/y", snippet: "", acquired_at: "2026-08-01T00:00:00Z" },
      { title: "c", url: "https://notpolymarket.com/z", snippet: "", acquired_at: "2026-08-01T00:00:00Z" },
    ] };
    const f = fake([{ status: 200, body }]);
    const out = await client(f.impl, { blockedHosts: ["polymarket.com"] }).searchLive({ query: "q" });
    expect(out.results.map((r) => r.url)).toEqual(["https://notpolymarket.com/z"]);
    expect(out.filtered).toBe(2);
    expect(f.calls[0]!.body.exclude_domains).toEqual(["polymarket.com"]);
    expect(f.calls[0]!.body.query_time).toBeUndefined();
    expect(hostBlocked("not a url", [])).toBe(true);
  });

  it("waits Retry-After on 429, then retries", async () => {
    waits.length = 0;
    const f = fake([{ status: 429, headers: { "Retry-After": "2" } }, { status: 200, body: { results: [] } }]);
    await client(f.impl).searchLive({ query: "q" });
    expect(f.calls.length).toBe(2);
    expect(waits).toContain(2000);
  });

  it("does not retry 5xx on paid POSTs", async () => {
    const f = fake([{ status: 503 }]);
    await expect(client(f.impl).searchLive({ query: "q" })).rejects.toMatchObject({ status: 503 });
    expect(f.calls.length).toBe(1);
  });

  it("does not retry 402", async () => {
    const f = fake([{ status: 402, body: { error: "Insufficient credits" } }]);
    await expect(client(f.impl).searchLive({ query: "q" })).rejects.toBeInstanceOf(KeenablePaymentError);
    expect(f.calls.length).toBe(1);
  });

  it("fetch fallback uses stored copy and published_at proxy; live fetch uses max_age 24", async () => {
    const body = { results: [{ url: "https://a.com/1", content: "x", published_at: "2026-08-10T00:00:00Z" }], usage: { cost: { amount_decimal: "0.004" } } };
    const f = fake([{ status: 403, body: { code: "time_machine_not_enabled" } }, { status: 200, body }, { status: 200, body }]);
    const c = client(f.impl);
    const out = await c.fetchFrozen({ urls: ["https://a.com/1"], asOf: AS_OF });
    expect(f.calls[1]!.body.retrieval).toEqual({ max_age_hours: -1 });
    expect(out.source).toBe("query_time");
    expect(out.pages[0]).toMatchObject({ acquired_at: "2026-08-10T00:00:00Z", acquired_at_is_proxy: true });
    const live = await c.fetchLive({ urls: ["https://a.com/1"] });
    expect(f.calls[2]!.body.retrieval).toEqual({ max_age_hours: 24 });
    expect(live.pages[0]!.acquired_at).toBeNull();
  });

  it("never sends the key in recorded requests", async () => {
    const store = memoryReplayStore();
    const w = createReplayWriter(store, "r1");
    const f = fake([{ status: 200, body: fx("keenable-search-query-time-fallback") }]);
    await client(f.impl, { record: w.keenable }).searchLive({ query: "q" });
    expect(store.rows.length).toBe(1);
    expect(JSON.stringify(store.rows)).not.toContain("test-key");
    expect(f.calls[0]!.key).toBe("test-key");
  });
});

describe("leak audit", () => {
  const doc = (url: string, acquired_at: string): ServedDocument => ({
    run_id: "r", question_id: "q", tool_call_id: "t", url, acquired_at, published_at: null, leaked: false,
  });

  it("drops documents with acquired_at after as_of and counts them", () => {
    const docs = [doc("a", "2026-08-31T23:59:59Z"), doc("b", "2026-09-01T00:00:01Z"), doc("c", "2026-09-01T00:00:00Z"), doc("d", "")];
    const { kept, dropped } = auditDocuments(AS_OF, docs);
    expect(kept.map((d) => d.url)).toEqual(["a", "c"]);
    expect(dropped).toBe(2);
  });

  it("compares instants across offsets", () => {
    const { dropped } = auditDocuments("2026-09-01T03:00:00+03:00", [doc("a", "2026-09-01T00:00:01Z")]);
    expect(dropped).toBe(1);
  });

  const hits = [
    { title: "", url: "https://a.com", snippet: "", published_at: null, acquired_at: "2026-08-01T00:00:00Z" },
    { title: "", url: "https://b.com", snippet: "", published_at: null, acquired_at: "2026-10-01T00:00:00Z" },
  ];
  const ctx = { runId: "r", questionId: "q", toolCallId: "t", asOf: AS_OF };

  it("frozen: leaked hit is hidden from the model, stored and counted", () => {
    const r = applyAudit({ ...ctx, mode: "frozen" }, hits);
    expect(r.visible.map((h) => h.url)).toEqual(["https://a.com"]);
    expect(r.served).toBe(2);
    expect(r.leaked).toBe(1);
    expect(r.dropped).toBe(1);
    expect(r.rows.find((d) => d.url === "https://b.com")!.leaked).toBe(true);
  });

  it("live: nothing dropped, leaks counted", () => {
    const r = applyAudit({ ...ctx, mode: "live" }, hits);
    expect(r.visible.length).toBe(2);
    expect(r.leaked).toBe(1);
    expect(r.dropped).toBe(0);
  });

  it("fixture served in frozen mode has 0 leaks", () => {
    const out = fx("keenable-search-query-time-fallback");
    const r = applyAudit({ ...ctx, mode: "frozen" }, out.results);
    expect(r.leaked).toBe(0);
    expect(r.served).toBe(5);
  });
});

describe("replay writer", () => {
  it("numbers rows in order under concurrent writes and scrubs secrets", async () => {
    const store = memoryReplayStore();
    const w = createReplayWriter(store, "r1");
    await Promise.all([w.keenable({ request: { "X-API-Key": "k", q: 1 }, response: 1 }), w.model({ a: 1 }, { authorization: "x", b: 2 }), w.keenable({ request: 3, response: 4 })]);
    expect(store.rows.map((r) => [r.seq, r.source])).toEqual([[1, "keenable"], [2, "model"], [3, "keenable"]]);
    expect(store.rows[0]!.request).toEqual({ q: 1 });
    expect(store.rows[1]!.response).toEqual({ b: 2 });
    expect(scrub([{ token: "x", n: 1 }])).toEqual([{ n: 1 }]);
  });
});
