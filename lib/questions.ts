import { readFile } from "node:fs/promises";
import path from "node:path";
import type { Question } from "./types";

const QUESTIONS_DIR = path.join(process.cwd(), "data/questions");

/** Parses a question set file. One JSON object per line. Throws on a bad line. */
export function parseQuestions(text: string): Question[] {
  const out: Question[] = [];
  text.split("\n").forEach((line, i) => {
    if (!line.trim()) return;
    let q: Question;
    try {
      q = JSON.parse(line) as Question;
    } catch {
      throw new Error(`questions line ${i + 1}: invalid JSON`);
    }
    if (!q.id || !q.set_id || !q.text || (q.outcome !== 0 && q.outcome !== 1)) {
      throw new Error(`questions line ${i + 1}: missing field`);
    }
    out.push(q);
  });
  return out;
}

export async function loadQuestionSet(setId: string): Promise<Question[]> {
  if (!/^[A-Za-z0-9_-]+$/.test(setId)) throw new Error("invalid set id");
  const file = path.join(QUESTIONS_DIR, `${setId}.jsonl`);
  return parseQuestions(await readFile(file, "utf8"));
}

/** Hides outcomes until every question is done (section 10). */
export function hideOutcomes(qs: Question[]): Array<Omit<Question, "outcome">> {
  return qs.map(({ outcome: _o, ...rest }) => rest);
}

export type PublicQuestion = Pick<Question, "id" | "text" | "as_of" | "category" | "resolution_criteria">;

/** Only the fields a client may see. Drops outcome, resolved_at, source_url, market_prob_at_as_of. */
export function toPublicQuestion(q: Question): PublicQuestion {
  return {
    id: q.id,
    text: q.text,
    as_of: q.as_of,
    category: q.category,
    resolution_criteria: q.resolution_criteria,
  };
}

// Polymarket import helpers (sections 4.6 and 6). Pure, tested with fixtures.

export interface GammaMarket {
  id: string;
  question: string;
  slug: string;
  description?: string;
  outcomes: string;
  outcomePrices: string;
  clobTokenIds?: string;
  startDate?: string;
  closedTime?: string;
  volumeNum?: number;
  events?: Array<{ id: string; slug?: string }>;
}

/** "2026-10-26 03:17:16.107395+00" to RFC 3339 UTC. Null when invalid. */
export function parseClosedTime(s: string | undefined): string | null {
  if (!s) return null;
  const m = s.match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})(?:\.\d+)?(Z|[+-]\d{2}(?::?\d{2})?)?$/);
  if (!m) return null;
  let tz = m[3] ?? "Z";
  if (/^[+-]\d{2}$/.test(tz)) tz += ":00";
  const d = new Date(`${m[1]}T${m[2]}${tz}`);
  return Number.isNaN(d.getTime()) ? null : d.toISOString().replace(".000Z", "Z");
}

function jsonArray(s: string | undefined): unknown[] | null {
  if (!s) return null;
  try {
    const v = JSON.parse(s);
    return Array.isArray(v) ? v : null;
  } catch {
    return null;
  }
}

/** Winner of a closed binary Yes/No market: 1 if Yes has price 1, 0 if No has price 1, else null. */
export function binaryOutcome(m: Pick<GammaMarket, "outcomes" | "outcomePrices">): 0 | 1 | null {
  const names = jsonArray(m.outcomes);
  const prices = jsonArray(m.outcomePrices)?.map(Number);
  if (!names || !prices || names.length !== 2 || prices.length !== 2) return null;
  const yes = names.indexOf("Yes");
  const no = names.indexOf("No");
  if (yes < 0 || no < 0) return null;
  if (prices[yes] === 1 && prices[no] === 0) return 1;
  if (prices[no] === 1 && prices[yes] === 0) return 0;
  return null;
}

export function yesTokenId(m: Pick<GammaMarket, "outcomes" | "clobTokenIds">): string | null {
  const names = jsonArray(m.outcomes);
  const ids = jsonArray(m.clobTokenIds);
  if (!names || !ids) return null;
  const i = names.indexOf("Yes");
  return i >= 0 && typeof ids[i] === "string" ? (ids[i] as string) : null;
}

const SPORTS =
  /\bvs\.?\b|\bwin on \d{4}|ballon|\bopen\b|\bLoL\b|dota|\bnba\b|\bnfl\b|world cup|olympic|super bowl|\bmatch\b|tournament|champions league|game \d|\bF1\b|formula 1|drivers.? champion/i;
const ASSET_PRICE = /\bprice\b|bitcoin|\bbtc\b|ethereum|solana|\bsol\b|\$\s?\d|\bclose (above|below)/i;

export function isExcludedTopic(question: string): boolean {
  return SPORTS.test(question) || ASSET_PRICE.test(question);
}

export function categoryOf(question: string): string {
  const q = question.toLowerCase();
  if (/\bfed\b|interest rate|inflation|gdp|recession|tariff|unemployment|bps/.test(q)) return "economy";
  if (/election|senate|house|president|party|parliament|minister|nominat|confirm|mayor|seats|ceasefire|iran|russia|hormuz|blockade/.test(q))
    return "politics";
  if (/\bai\b|openai|nvidia|jensen|tesla|apple|google|microsoft|launch|release|spacex/.test(q)) return "technology";
  return "world";
}

/** Last point at or before asOfSec (unix seconds). Null when none. */
export function priceAtOrBefore(history: Array<{ t: number; p: number }>, asOfSec: number): number | null {
  let best: { t: number; p: number } | null = null;
  for (const h of history) if (h.t <= asOfSec && (!best || h.t > best.t)) best = h;
  return best ? best.p : null;
}

export interface SelectionRules {
  asOf: string;
  today: string;
  minVolume: number;
}

/** Section 6 rules, before the price lookup. Returns resolved_at, or null when rejected. */
export function passesRules(m: GammaMarket, r: SelectionRules): string | null {
  const closed = parseClosedTime(m.closedTime);
  if (!closed) return null;
  const asOf = Date.parse(r.asOf);
  const t = Date.parse(closed);
  if (t < asOf + 14 * 86400e3) return null;
  if (t > Date.parse(r.today) - 2 * 86400e3) return null;
  if (!m.startDate || Date.parse(m.startDate) >= asOf) return null;
  if ((m.volumeNum ?? 0) < r.minVolume) return null;
  if (binaryOutcome(m) === null || !yesTokenId(m)) return null;
  if (isExcludedTopic(m.question)) return null;
  return closed;
}
