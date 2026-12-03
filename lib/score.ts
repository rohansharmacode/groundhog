import type { Decimal, Forecast, Question, ScoreCard } from "./types";

export interface AuditCounts {
  docs_served: number;
  docs_leaked: number;
  credits_spent: number;
  keenable_cost_usd: Decimal;
}

type Pair = { p: number; outcome: 0 | 1 };

/** Brier = mean of (probability - outcome)^2 (section 10). Empty input gives 0. */
export function brier(pairs: Pair[]): number {
  if (pairs.length === 0) return 0;
  return pairs.reduce((s, x) => s + (x.p - x.outcome) ** 2, 0) / pairs.length;
}

/** Score card (section 10). Questions without a forecast are skipped. */
export function scoreRun(questions: Question[], forecasts: Forecast[], audit: AuditCounts): ScoreCard {
  const byId = new Map(forecasts.map((f) => [f.question_id, f]));
  const all: Pair[] = [];
  const agentM: Pair[] = [];
  const market: Pair[] = [];
  let beat = 0;
  for (const q of questions) {
    const f = byId.get(q.id);
    if (!f) continue;
    all.push({ p: f.probability, outcome: q.outcome });
    if (q.market_prob_at_as_of !== null) {
      agentM.push({ p: f.probability, outcome: q.outcome });
      market.push({ p: q.market_prob_at_as_of, outcome: q.outcome });
      if ((f.probability - q.outcome) ** 2 < (q.market_prob_at_as_of - q.outcome) ** 2) beat++;
    }
  }
  return {
    n_all: all.length,
    brier_agent_all: brier(all),
    n_market: market.length,
    brier_agent_market_subset: market.length ? brier(agentM) : null,
    brier_market: market.length ? brier(market) : null,
    beat_market_count: beat,
    docs_served: audit.docs_served,
    docs_leaked: audit.docs_leaked,
    credits_spent: audit.credits_spent,
    keenable_cost_usd: audit.keenable_cost_usd,
  };
}
