import type { Forecast, PaymentRequired } from "./types";

/** Owns section 8: hosted runner. */
export async function executeQuestion(_runId: string, _questionId: string): Promise<Forecast | PaymentRequired> {
  throw new Error("not implemented");
}
