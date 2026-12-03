/**
 * Builds data/questions/<set>.jsonl from Polymarket (read only, no auth, no trades).
 * Usage: pnpm questions:import [--as-of 2026-09-01T00:00:00Z] [--today 2026-12-03T00:00:00Z]
 *        [--min-volume 1000000] [--count 20] [--set 2026-09-01-mixed]
 */
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  type GammaMarket,
  binaryOutcome,
  categoryOf,
  passesRules,
  priceAtOrBefore,
  yesTokenId,
} from "../lib/questions";
import type { Question } from "../lib/types";

const GAMMA = "https://gamma-api.polymarket.com";
const CLOB = "https://clob.polymarket.com";

function arg(name: string, dflt: string): string {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : dflt;
}

const asOf = arg("as-of", "2026-09-01T00:00:00Z");
const today = arg("today", new Date().toISOString());
const minVolume = Number(arg("min-volume", "1000000"));
const count = Number(arg("count", "20"));
const setId = arg("set", "2026-09-01-mixed");

async function getJson(url: string): Promise<unknown> {
  const res = await fetch(url, { headers: { accept: "application/json" } });
  if (!res.ok) throw new Error(`GET ${url.split("?")[0]} ${res.status}`);
  return res.json();
}

async function fetchCandidates(): Promise<GammaMarket[]> {
  const out: GammaMarket[] = [];
  for (let offset = 0; offset < 1000; offset += 100) {
    const qs = new URLSearchParams({
      closed: "true",
      end_date_min: asOf,
      volume_num_min: String(minVolume),
      limit: "100",
      offset: String(offset),
      order: "volumeNum",
      ascending: "false",
    });
    const page = (await getJson(`${GAMMA}/markets?${qs}`)) as GammaMarket[];
    out.push(...page);
    if (page.length < 100) break;
  }
  return out;
}

/** Daily YES price at or before as_of. Window is 15 days (longer windows return 400). */
async function yesPriceAtAsOf(token: string): Promise<number | null> {
  const end = Math.floor(Date.parse(asOf) / 1000);
  const qs = new URLSearchParams({
    market: token,
    startTs: String(end - 10 * 86400),
    endTs: String(end + 3600),
    fidelity: "1440",
  });
  try {
    const body = (await getJson(`${CLOB}/prices-history?${qs}`)) as { history?: Array<{ t: number; p: number }> };
    return priceAtOrBefore(body.history ?? [], end);
  } catch {
    return null;
  }
}

async function main(): Promise<void> {
  const rules = { asOf, today, minVolume };
  const raw = await fetchCandidates();
  const seenEvents = new Set<string>();
  const cands: Array<{ m: GammaMarket; closed: string; outcome: 0 | 1 }> = [];
  for (const m of raw) {
    const closed = passesRules(m, rules);
    if (!closed) continue;
    const ev = m.events?.[0]?.id ?? m.id;
    if (seenEvents.has(ev)) continue; // one market per event, for variety
    seenEvents.add(ev);
    cands.push({ m, closed, outcome: binaryOutcome(m) as 0 | 1 });
  }
  // Take YES and NO alternately, by volume, to land near 50 percent YES.
  const yes = cands.filter((c) => c.outcome === 1);
  const no = cands.filter((c) => c.outcome === 0);
  const chosen: Question[] = [];
  let yi = 0;
  let ni = 0;
  while (chosen.length < count && (yi < yes.length || ni < no.length)) {
    const wantYes = chosen.filter((q) => q.outcome === 1).length * 2 < chosen.length + 1;
    const c = wantYes && yi < yes.length ? yes[yi++] : ni < no.length ? no[ni++] : yes[yi++];
    const token = yesTokenId(c.m) as string;
    const p = await yesPriceAtAsOf(token);
    if (p === null) continue;
    const slug = c.m.events?.[0]?.slug ?? c.m.slug;
    chosen.push({
      id: `q${String(chosen.length + 1).padStart(3, "0")}`,
      set_id: setId,
      as_of: asOf,
      text: c.m.question,
      resolution_criteria: (c.m.description ?? "").replace(/\s+/g, " ").trim().slice(0, 1200),
      resolved_at: c.closed,
      outcome: c.outcome,
      market_prob_at_as_of: Math.round(p * 1000) / 1000,
      source: "polymarket",
      source_url: `https://polymarket.com/event/${slug}`,
      category: categoryOf(c.m.question),
    });
  }
  const dir = path.join(process.cwd(), "data", "questions");
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, `${setId}.jsonl`), chosen.map((q) => JSON.stringify(q)).join("\n") + "\n");
  const nYes = chosen.filter((q) => q.outcome === 1).length;
  console.log(`candidates ${cands.length}, wrote ${chosen.length}, yes ${nYes}, min volume ${minVolume}`);
}

main().catch((e) => {
  console.error(String(e instanceof Error ? e.message : e));
  process.exit(1);
});
