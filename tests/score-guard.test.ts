import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { isBlockedUrl, isContaminated, filterBlockedResults } from "../lib/guard";
import { scoreRun } from "../lib/score";
import {
  binaryOutcome, parseClosedTime, parseQuestions, passesRules, priceAtOrBefore, yesTokenId, type GammaMarket,
} from "../lib/questions";
import type { Forecast, Question } from "../lib/types";

const q = (id: string, outcome: 0 | 1, mp: number | null): Question => ({
  id, set_id: "s", as_of: "2026-09-01T00:00:00Z", text: "t", resolution_criteria: "r",
  resolved_at: "2026-10-01T00:00:00Z", outcome, market_prob_at_as_of: mp, source: mp === null ? "curated" : "polymarket",
  source_url: "https://x.example", category: "c",
});
const f = (id: string, p: number): Forecast => ({ run_id: "r", question_id: id, probability: p, rationale: "", model_cost_usd: "0" });
const audit = { docs_served: 5, docs_leaked: 1, credits_spent: 9, keenable_cost_usd: "0.010000" };

describe("scoreRun", () => {
  it("always 0.5 gives 0.25", () => {
    const s = scoreRun([q("a", 1, 0.9), q("b", 0, null)], [f("a", 0.5), f("b", 0.5)], audit);
    expect(s.brier_agent_all).toBeCloseTo(0.25);
    expect(s.n_all).toBe(2);
  });
  it("market subset uses only questions with a price", () => {
    const s = scoreRun([q("a", 1, 0.9), q("b", 0, null)], [f("a", 1), f("b", 1)], audit);
    expect(s.n_market).toBe(1);
    expect(s.brier_agent_market_subset).toBe(0);
    expect(s.brier_market).toBeCloseTo(0.01);
    expect(s.beat_market_count).toBe(1);
    expect(s.brier_agent_all).toBeCloseTo(0.5);
    expect(s.docs_leaked).toBe(1);
  });
  it("no market questions gives null", () => {
    const s = scoreRun([q("b", 0, null)], [f("b", 0.2)], audit);
    expect(s.brier_market).toBeNull();
    expect(s.brier_agent_market_subset).toBeNull();
  });
});

describe("guard", () => {
  it("labels contamination by cutoff", () => {
    expect(isContaminated("2026-09-01T00:00:00Z", "claude-sonnet-5-5")).toBe(false);
    expect(isContaminated("2026-03-01T00:00:00Z", "claude-sonnet-5-5")).toBe(true);
    expect(isContaminated("2026-03-01T00:00:00Z", "claude-sonnet-5")).toBe(false);
    expect(isContaminated("2026-03-01T00:00:00Z", "claude-haiku-4-5")).toBe(false);
    expect(isContaminated("2025-03-01T00:00:00Z", "claude-haiku-4-5")).toBe(true);
    expect(isContaminated("2030-01-01T00:00:00Z", "unknown-model")).toBe(true);
  });
  it("blocks hosts by suffix", () => {
    expect(isBlockedUrl("https://polymarket.com/event/x")).toBe(true);
    expect(isBlockedUrl("https://www.kalshi.com/a")).toBe(true);
    expect(isBlockedUrl("https://notpolymarket.com/")).toBe(false);
    expect(isBlockedUrl("https://example.com/polymarket.com")).toBe(false);
    expect(filterBlockedResults([{ url: "https://manifold.markets/x" }, { url: "https://bbc.com/x" }])).toHaveLength(1);
  });
});

describe("polymarket fixtures", () => {
  const markets = JSON.parse(readFileSync("fixtures/polymarket-gamma-markets-closed.json", "utf8")) as GammaMarket[];
  const hist = JSON.parse(readFileSync("fixtures/polymarket-prices-history.json", "utf8")).history as Array<{ t: number; p: number }>;
  const rules = { asOf: "2026-09-01T00:00:00Z", today: "2026-12-03T00:00:00Z", minVolume: 1 };
  it("parses closedTime and outcomes", () => {
    expect(parseClosedTime("2026-03-04 19:25:55+00")).toBe("2026-03-04T19:25:55Z");
    expect(parseClosedTime("bad")).toBeNull();
    expect(binaryOutcome(markets[0])).toBe(0);
    expect(binaryOutcome(markets[2])).toBe(1);
    expect(yesTokenId(markets[0])).toMatch(/^\d+$/);
  });
  it("drops markets closed before as_of", () => {
    expect(passesRules(markets[0], rules)).toBeNull();
    expect(passesRules(markets[1], rules)).toBe("2026-10-26T03:17:16Z");
  });
  it("takes the last price at or before as_of", () => {
    const asOf = 1788307300;
    expect(priceAtOrBefore(hist, asOf)).toBe(0.405);
    expect(priceAtOrBefore(hist, 0)).toBeNull();
  });
});

describe("question set file", () => {
  it("has 20 valid questions with mixed outcomes", () => {
    const qs = parseQuestions(readFileSync("data/questions/2026-09-01-mixed.jsonl", "utf8"));
    expect(qs).toHaveLength(20);
    const yes = qs.filter((x) => x.outcome === 1).length;
    expect(yes).toBeGreaterThanOrEqual(8);
    expect(yes).toBeLessThanOrEqual(12);
    for (const x of qs) expect(x.source_url).toMatch(/^https?:\/\//);
    for (const x of qs) expect(Date.parse(x.resolved_at)).toBeGreaterThan(Date.parse(x.as_of) + 14 * 86400e3);
  });
});

import { toPublicQuestion } from "../lib/questions";
import { creditsAtLeast } from "../app/lib/credits";

describe("toPublicQuestion", () => {
  it("drops outcome, resolved_at, source_url, market_prob_at_as_of", () => {
    const q = {
      id: "q1", set_id: "s", text: "t", as_of: "2026-01-01T00:00:00Z", category: "world",
      resolution_criteria: "rc", outcome: 1, resolved_at: "2026-02-01T00:00:00Z",
      source_url: "https://x.com", market_prob_at_as_of: 0.4,
    } as unknown as Question;
    expect(Object.keys(toPublicQuestion(q)).sort()).toEqual(["as_of", "category", "id", "resolution_criteria", "text"]);
  });
});

describe("creditsAtLeast", () => {
  it("compares decimal strings exactly", () => {
    expect(creditsAtLeast("10", "10.000000")).toBe(true);
    expect(creditsAtLeast("9.999999", "10")).toBe(false);
    expect(creditsAtLeast("x", "1")).toBe(false);
  });
});

import { capRationale, rejectCallerAsOf } from "../lib/frozen-input";

describe("frozen input", () => {
  it("returns 400 when the caller sends as_of", () => {
    expect(rejectCallerAsOf({ run_id: "r", query: "x", as_of: "2020-01-01T00:00:00Z" })?.status).toBe(400);
    expect(rejectCallerAsOf({ run_id: "r", query: "x" })).toBeNull();
    expect(rejectCallerAsOf(null)?.status).toBe(400);
  });
  it("caps a rationale under 60 words", () => {
    const long = Array.from({ length: 100 }, (_, i) => `w${i}`).join(" ");
    expect(capRationale(long).split(" ")).toHaveLength(59);
    expect(capRationale("short one")).toBe("short one");
  });
});
