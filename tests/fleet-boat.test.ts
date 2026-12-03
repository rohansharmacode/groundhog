import { describe, expect, it } from "vitest";
import { backoffMs, BoatClient, BoatError, redact, StartPacer } from "../fleet/boat";

type Call = { url: string; init: RequestInit };

function mockFetch(responses: Array<{ status: number; body?: unknown; headers?: Record<string, string> }>) {
  const calls: Call[] = [];
  let i = 0;
  const f = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    const r = responses[Math.min(i++, responses.length - 1)];
    return new Response(r.body === undefined ? "" : JSON.stringify(r.body), { status: r.status, headers: r.headers });
  }) as unknown as typeof fetch;
  return { f, calls };
}

const KEY = "boat_TESTKEY123abc";
const noSleep = async () => {};
const hdr = (c: Call, k: string) => (c.init.headers as Record<string, string>)[k];

describe("fleet boat client", () => {
  it("sends the bearer key and an Idempotency-Key on create", async () => {
    const { f, calls } = mockFetch([{ status: 202, body: { ok: true, sandbox: { id: "bx_aaaaaaaa", state: "provisioning" } } }]);
    const c = new BoatClient({ apiKey: KEY, fetch: f, sleep: noSleep });
    const out = await c.create({ ttlSeconds: 60, from: "snap" }, "idem-1");
    expect(out).toEqual([{ id: "bx_aaaaaaaa", state: "provisioning" }]);
    expect(calls[0].url).toBe("https://boat.dev/api/v1/sandboxes");
    expect(hdr(calls[0], "Authorization")).toBe(`Bearer ${KEY}`);
    expect(hdr(calls[0], "Idempotency-Key")).toBe("idem-1");
    expect(JSON.parse(calls[0].init.body as string)).toEqual({ ttlSeconds: 60, from: "snap" });
  });

  it("returns every sandbox of a count batch", async () => {
    const list = [{ id: "bx_a", state: "provisioning" }, { id: "bx_b", state: "provisioning" }];
    const { f } = mockFetch([{ status: 202, body: { sandbox: list[0], sandboxes: list } }]);
    const c = new BoatClient({ apiKey: KEY, fetch: f, sleep: noSleep });
    expect((await c.create({ from: "s", count: 2 })).map((s) => s.id)).toEqual(["bx_a", "bx_b"]);
  });

  it("waits Retry-After on 429 and uses a new key; keeps the key on 5xx", async () => {
    const waits: number[] = [];
    const { f, calls } = mockFetch([
      { status: 429, body: { code: "rate_limited", message: "starts" }, headers: { "Retry-After": "7" } },
      { status: 500, body: { code: "http_500", message: "x" } },
      { status: 202, body: { sandbox: { id: "bx_c", state: "provisioning" } } },
    ]);
    const c = new BoatClient({ apiKey: KEY, fetch: f, sleep: async (ms) => void waits.push(ms) });
    await c.create({}, "k1");
    expect(calls).toHaveLength(3);
    expect(waits[0]).toBe(7250);
    const k = calls.map((x) => hdr(x, "Idempotency-Key"));
    expect(k[0]).toBe("k1");
    expect(k[1]).not.toBe("k1");
    expect(k[2]).toBe(k[1]);
  });

  it("does not retry a command that may have run", async () => {
    const { f, calls } = mockFetch([{ status: 502, body: { code: "sandbox_direct_failed", message: "boom", error: { details: { retryable: false } } } }]);
    const c = new BoatClient({ apiKey: KEY, fetch: f, sleep: noSleep });
    await expect(c.exec("bx_a", { command: "echo" })).rejects.toBeInstanceOf(BoatError);
    expect(calls).toHaveLength(1);
  });

  it("retries a command that did not start (sandbox_restoring)", async () => {
    const { f, calls } = mockFetch([
      { status: 502, body: { code: "sandbox_direct_failed", message: "sandbox_restoring", error: { details: { retryable: true, message: "sandbox_restoring" } } } },
      { status: 200, body: { success: true, exitCode: 0, stdout: "hi\n", stderr: "", timedOut: false } },
    ]);
    const c = new BoatClient({ apiKey: KEY, fetch: f, sleep: noSleep });
    const r = await c.exec("bx_a", { command: "echo hi", env: { SECRET: "s" } });
    expect(r.stdout).toBe("hi\n");
    expect(calls).toHaveLength(2);
    expect(JSON.parse(calls[1].init.body as string).env).toEqual({ SECRET: "s" });
  });

  it("starts detached commands and polls until exit", async () => {
    const { f, calls } = mockFetch([
      { status: 200, body: { processId: 42 } },
      { status: 200, body: { processId: 42, status: "running", running: true, exitCode: null, stdout: "", stderr: "" } },
      { status: 200, body: { processId: 42, status: "exited", running: false, exitCode: 0, stdout: "done", stderr: "" } },
    ]);
    const c = new BoatClient({ apiKey: KEY, fetch: f, sleep: noSleep });
    const pid = await c.execDetached("bx_a", { command: "sleep 1" });
    expect(JSON.parse(calls[0].init.body as string).detached).toBe(true);
    const st = await c.waitCommand("bx_a", pid, { pollMs: 1 });
    expect(st.exitCode).toBe(0);
    expect(calls[2].url).toContain("/sandboxes/bx_a/commands/42");
  });

  it("deletes with the confirm header and treats 404 as done", async () => {
    const { f, calls } = mockFetch([{ status: 404, body: { code: "not_found", message: "gone" } }]);
    const c = new BoatClient({ apiKey: KEY, fetch: f, sleep: noSleep });
    await c.delete("bx_zzzzzzzz");
    expect(calls[0].init.method).toBe("DELETE");
    expect(hdr(calls[0], "X-Ascii-Confirm-Delete")).toBe("bx_zzzzzzzz");
  });

  it("writes a Buffer as base64 and reads utf8", async () => {
    const { f, calls } = mockFetch([{ status: 200, body: { ok: true } }, { status: 200, body: { content: "abc", encoding: "utf8" } }]);
    const c = new BoatClient({ apiKey: KEY, fetch: f, sleep: noSleep });
    await c.writeFile("bx_a", "/tmp/x", Buffer.from("hello"));
    expect(JSON.parse(calls[0].init.body as string)).toEqual({ path: "/tmp/x", content: "aGVsbG8=", encoding: "base64" });
    expect(await c.readFile("bx_a", "groundhog/out.json")).toBe("abc");
    expect(calls[1].url).toContain("path=groundhog%2Fout.json");
  });

  it("saves a snapshot and polls until ready", async () => {
    const { f } = mockFetch([
      { status: 202, body: { status: "saving", snapshot: { name: "s", status: "saving" } } },
      { status: 200, body: { snapshot: { name: "s", status: "saving" } } },
      { status: 200, body: { snapshot: { name: "s", status: "ready", sizeBytes: 9 } } },
    ]);
    const c = new BoatClient({ apiKey: KEY, fetch: f, sleep: noSleep });
    expect((await c.saveSnapshot("bx_a", "s", 10_000, 1)).status).toBe("ready");
  });

  it("waitReady fails on error state", async () => {
    const { f } = mockFetch([{ status: 200, body: { sandbox: { id: "bx_a", state: "error" } } }]);
    const c = new BoatClient({ apiKey: KEY, fetch: f, sleep: noSleep });
    await expect(c.waitReady("bx_a")).rejects.toThrow(/error/);
  });

  it("redacts keys in errors", async () => {
    const { f } = mockFetch([{ status: 401, body: { code: "unauthorized", message: `bad key ${KEY}` } }]);
    const c = new BoatClient({ apiKey: KEY, fetch: f, sleep: noSleep });
    const e = (await c.limits().catch((x: unknown) => x)) as Error;
    expect(String(e.message)).not.toContain("TESTKEY");
    expect(redact(`x ${KEY} y`)).toBe("x boat_[redacted] y");
  });

  it("backoff honors Retry-After and caps", () => {
    expect(backoffMs(1, 3)).toBe(3250);
    expect(backoffMs(10, null)).toBeLessThanOrEqual(30_000);
  });
});

describe("start pacer", () => {
  it("never books more than perMinute starts in 60 s", async () => {
    let now = 0;
    const p = new StartPacer(3, () => now, async (ms) => void (now += ms));
    await p.take(3);
    expect(now).toBe(0);
    await p.take(2);
    expect(now).toBeGreaterThanOrEqual(60_000);
    expect(p.free()).toBe(1);
  });
});
