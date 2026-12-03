import type { Decimal, Forecast, Question, ScoreCard } from "./types";

export interface AuditCounts {
  docs_served: number;
  docs_leaked: number;
  credits_spent: number;
  keenable_cost_usd: Decimal;
}

/** Brier = mean of (probability - outcome)^2 (section 10). */
export function scoreRun(_questions: Question[], _forecasts: Forecast[], _audit: AuditCounts): ScoreCard {
  throw new Error("not implemented");
}
