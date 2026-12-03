import { describe, expect, it } from "vitest";
import { gate, historyEntry, ledger, toCsv, upsertHistory } from "../app/lib/derive";
import type { RunView } from "../app/lib/api";

const view = (status: "running" | "done"): RunView => ({
  run: { id: "r1", account_id: "a", set_id: "s", as_of: "2026-09-01T00:00:00Z", mode: "frozen", model: "m", status, contaminated: false },
  questions: [
    { question_id: "q1", text: 'Will "X", happen?', status: "done", queries: ["a", "b"], hosts: ["h1", "h2"], probability: 0.7, market_prob_at_as_of: 0.5, outcome: 1, docs_served: 6, docs_leaked: 1 },
    { question_id: "q2", text: "Y", status: "queued", queries: [], hosts: [], probability: null, market_prob_at_as_of: null, outcome: 0, docs_served: 0, docs_leaked: 0 },
  ],
  score: null, degraded: false, replay: false,
});

describe("ui derive", () => {
  it("hides outcomes until the run is done", () => {
    expect(gate(view("running")).map((q) => q.outcome)).toEqual([null, null]);
    expect(gate(view("done")).map((q) => q.outcome)).toEqual([1, 0]);
    expect(gate(null)).toEqual([]);
  });

  it("merges close debits and keeps top-ups separate", () => {
    const rows = ledger([{ t: 0, v: 30 }, { t: 1000, v: 20 }, { t: 2000, v: 10 }, { t: 3000, v: 10 }, { t: 9000, v: 110 }, { t: 20000, v: 100 }]);
    expect(rows.map((r) => [r.delta, r.balance])).toEqual([[-20, 10], [100, 110], [-10, 100]]);
  });

  it("writes CSV with quoting and no outcome before done", () => {
    const csv = toCsv(view("running")).split("\n");
    expect(csv[0]).toMatch(/^run_id,mode,question_id/);
    expect(csv[1]).toContain('"Will ""X"", happen?"');
    expect(csv[1]).toContain("0.7,0.5,,");
    expect(toCsv(view("done")).split("\n")[1]).toContain("0.7,0.5,1,0.0900");
  });

  it("upserts history newest first and keeps first-seen time", () => {
    const a = historyEntry(view("running"), 100);
    let h = upsertHistory([], a);
    h = upsertHistory(h, { ...historyEntry(view("done"), 500) });
    expect(h).toHaveLength(1);
    expect(h[0]).toMatchObject({ id: "r1", t: 100, status: "done", done: 1, leaked: 1, served: 6 });
  });
});
