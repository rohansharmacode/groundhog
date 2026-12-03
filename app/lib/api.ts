import type { AccountResponse, CheckoutResponse, PaymentRequired, Run, RunMode, ScoreCard } from "../../lib/types";
import { PaymentRequiredError } from "./errors";
import { mockApi } from "./mock";

export { PaymentRequiredError };

export const MOCK = process.env.NEXT_PUBLIC_MOCK === "1";
const BASE = "/api/ui";

/** Per question view in GET /v1/runs/{id}. */
export interface QuestionView {
  question_id: string;
  text: string;
  status: "queued" | "running" | "paused_payment" | "done" | "error";
  queries: string[];
  hosts: string[];
  probability: number | null;
  market_prob_at_as_of: number | null;
  /** Hidden until every question is done. */
  outcome: 0 | 1 | null;
  docs_served: number;
  docs_leaked: number;
}

export interface RunView {
  run: Run;
  questions: QuestionView[];
  score: ScoreCard | null;
  /** G1 fallback: date filter only. */
  degraded: boolean;
  /** Served from the replay store. */
  replay: boolean;
}

export interface Api {
  account(): Promise<AccountResponse>;
  createRun(set_id: string, mode: RunMode, model: string): Promise<Run>;
  execute(run_id: string, question_id: string): Promise<void>;
  getRun(run_id: string): Promise<RunView>;
  checkout(pack_id: string, run_id: string): Promise<CheckoutResponse>;
  /** After the CREEM redirect. Grants the credits if CREEM says the checkout is paid. Returns the new balance. */
  confirmCheckout(checkout_id: string): Promise<{ balance: string }>;
}

export class RetryableError extends Error {
  constructor(public retryAfter: number, path: string) {
    super(`HTTP 503 on ${path}`);
  }
}

async function http<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(BASE + path, {
    ...init,
    headers: { "content-type": "application/json" },
  });
  if (res.status === 402) throw new PaymentRequiredError((await res.json()) as PaymentRequired);
  if (res.status === 503) {
    const ra = Number(res.headers.get("retry-after"));
    throw new RetryableError(Number.isFinite(ra) && ra > 0 ? ra : 2, path);
  }
  if (!res.ok) throw new Error(`HTTP ${res.status} on ${path}`);
  return (await res.json()) as T;
}

// The proxy at app/api/ui/[...path] maps /api/ui/<sub> to /v1/<sub>, so paths here carry no /v1 prefix.
const real: Api = {
  account: () => http("/account"),
  createRun: (set_id, mode, model) =>
    http("/runs", { method: "POST", body: JSON.stringify({ set_id, mode, model }) }),
  execute: async (run_id, qid) => {
    await http(`/runs/${run_id}/questions/${qid}/execute`, { method: "POST" });
  },
  getRun: (id) => http(`/runs/${id}`),
  checkout: (pack_id, run_id) =>
    http("/checkout", { method: "POST", body: JSON.stringify({ pack_id, run_id }) }),
  confirmCheckout: (checkout_id) =>
    http("/checkout/confirm", { method: "POST", body: JSON.stringify({ checkout_id }) }),
};

export const api: Api = MOCK ? mockApi : real;

export type { ScoreCard };
