import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Simulate the old NOT NULL column: an insert with acquired_at null fails, other inserts pass.
const inserted: unknown[][] = [];
vi.mock("../lib/db", async (orig) => {
  const real = await orig<typeof import("../lib/db")>();
  return {
    ...real,
    query: vi.fn(async (_sql: string, params: unknown[] = []) => {
      if (params[4] === null) throw new Error('null value in column "acquired_at" violates not-null constraint');
      inserted.push(params);
      return { rows: [], rowCount: 1 };
    }),
  };
});

import { applyAudit, toServed, type AuditContext, type StoredDocument } from "../lib/audit";
import { isBeforeCutoff } from "../lib/features-api";
import type { FetchedPage } from "../lib/keenable";
import { pgRunnerDb, saveEach } from "../lib/runner-db";

const CTX: AuditContext = { runId: "run_1", questionId: "q_1", toolCallId: "tc_1", asOf: "2026-10-01T00:00:00Z", mode: "live" };
const page = (url: string, acquired_at: string | null): FetchedPage => ({
  url, status: "ok", title: null, content: "x", published_at: null, acquired_at, acquired_at_is_proxy: false,
});
const row = (url: string, acquired_at: string | null): StoredDocument => ({
  run_id: "run_1", question_id: "q_1", tool_call_id: "tc_1", url, acquired_at, published_at: null, leaked: acquired_at === null,
});

let err: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  inserted.length = 0;
  err = vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => err.mockRestore());

describe("served_documents with no acquired_at", () => {
  it("a doc with null acquired_at is stored as null with leaked = true and is counted", () => {
    const rows = toServed(CTX, [page("https://a.test/1", null), page("https://b.test/2", "2026-09-01T00:00:00Z")]);
    expect(rows[0]).toMatchObject({ url: "https://a.test/1", acquired_at: null, leaked: true });
    expect(rows[1]).toMatchObject({ acquired_at: "2026-09-01T00:00:00Z", leaked: false });

    const live = applyAudit(CTX, [page("https://a.test/1", null), page("https://b.test/2", "2026-09-01T00:00:00Z")]);
    expect({ served: live.served, leaked: live.leaked, dropped: live.dropped, visible: live.visible.length }).toEqual({ served: 2, leaked: 1, dropped: 0, visible: 2 });

    // Frozen: the model does not see it, but the row is still stored and counted.
    const frozen = applyAudit({ ...CTX, mode: "frozen" }, [page("https://a.test/1", null), page("https://b.test/2", "2026-09-01T00:00:00Z")]);
    expect({ served: frozen.served, leaked: frozen.leaked, visible: frozen.visible.length }).toEqual({ served: 2, leaked: 1, visible: 1 });
    expect(frozen.rows[0]).toMatchObject({ acquired_at: null, leaked: true });
  });

  it("an empty acquired_at string becomes null, never an empty string", () => {
    expect(toServed(CTX, [page("https://a.test/1", "")])[0]).toMatchObject({ acquired_at: null, leaked: true });
  });

  it("the source view reads a null date as after the cutoff", () => {
    expect(isBeforeCutoff(CTX.asOf, null, null)).toBe(false);
  });
});

describe("served_documents insert", () => {
  it("a batch with one bad row keeps the other rows and logs a count", async () => {
    await pgRunnerDb.saveServedDocuments([row("https://a.test/1", "2026-09-01T00:00:00Z"), row("https://b.test/2", null), row("https://c.test/3", "2026-09-02T00:00:00Z")]);
    expect(inserted.map((p) => p[3])).toEqual(["https://a.test/1", "https://c.test/3"]);
    expect(err).toHaveBeenCalledTimes(1);
    expect(String(err.mock.calls[0]![0])).toContain("1 of 3 rows failed (tc_1)");
  });

  it("saveEach returns the counts and does not throw", async () => {
    const out = await saveEach([row("u1", null), row("u2", "2026-09-01T00:00:00Z")], async (d) => {
      if (d.url === "u1") throw new Error("bad row");
    });
    expect(out).toEqual({ saved: 1, failed: 1 });
  });

  it("logs nothing when every row is stored", async () => {
    const out = await saveEach([row("u1", null)], async () => {});
    expect(out).toEqual({ saved: 1, failed: 0 });
    expect(err).not.toHaveBeenCalled();
  });
});
