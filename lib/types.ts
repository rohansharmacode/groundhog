/** Shared types. Section 7 and section 10 of docs/CONTEXT.md. */

/** Section 7: runs.mode. */
export type RunMode = "frozen" | "live";
/** Section 7: run_questions.status. */
export type RunQuestionStatus = "queued" | "running" | "paused_payment" | "done" | "error";
/** Section 7: tool_calls.kind. */
export type ToolCallKind = "search" | "fetch";
/** Section 7: tool_calls.state. */
export type ToolCallState = "reserved" | "debited" | "settled" | "reversed";

/** Section 6 and 7: one forecasting question. outcome stays hidden until every question is done. */
export interface Question {
  id: string;
  set_id: string;
  text: string;
  /** RFC 3339 close date. */
  resolves_at: string;
  /** 0 or 1. Null when unknown. */
  outcome: 0 | 1 | null;
  /** Market price at as_of, 0 to 1. Null when no market price. */
  market_price: number | null;
}

/** Section 7: runs table, as used in the API (section 10). */
export interface Run {
  id: string;
  account_id: string;
  set_id: string;
  /** RFC 3339 with offset. */
  as_of: string;
  mode: RunMode;
  model: string;
  status: "created" | "running" | "done" | "error";
  /** True when as_of is before the model cutoff (section 12, guard). */
  contaminated: boolean;
}

/** Section 7: run_questions table. */
export interface RunQuestion {
  run_id: string;
  question_id: string;
  status: RunQuestionStatus;
  /** Model messages so far. */
  transcript: unknown[];
  pending_tool_use: unknown | null;
}

/** Section 7: tool_calls table. id is the idempotency key. */
export interface ToolCall {
  id: string;
  run_id: string;
  question_id: string;
  kind: ToolCallKind;
  credits: number;
  keenable_cost_usd: number | null;
  state: ToolCallState;
  result: unknown | null;
}

/** Section 7: served_documents table. leaked is true when acquired_at is after as_of. */
export interface ServedDocument {
  run_id: string;
  question_id: string;
  tool_call_id: string;
  url: string;
  acquired_at: string;
  published_at: string | null;
  leaked: boolean;
}

/** Section 7: forecasts table. */
export interface Forecast {
  run_id: string;
  question_id: string;
  /** 0 to 1. */
  probability: number;
  rationale: string;
  model_cost_usd: number;
}

/** Section 10: body of an HTTP 402 response. */
export interface PaymentRequired {
  error: "payment_required";
  balance: number;
  needed: number;
  credit_account_id: string | null;
  checkout_url?: string;
}

/** Section 10: score card. Brier: lower is better, 0.25 equals always 0.5. */
export interface ScoreCard {
  n_all: number;
  brier_agent_all: number;
  n_market: number;
  brier_agent_market_subset: number | null;
  brier_market: number | null;
  beat_market_count: number;
  docs_served: number;
  docs_leaked: number;
  credits_spent: number;
  keenable_cost_usd: number;
}

/** Section 7: accounts table row. */
export interface AccountRow {
  id: string;
  creem_customer_id: string | null;
  creem_credit_account_id: string | null;
  balance_cached: number;
  api_key_hash: string;
}

/** Section 7: runs table row. */
export type RunRow = Run;
/** Section 7: run_questions table row. */
export type RunQuestionRow = RunQuestion;
/** Section 7: tool_calls table row. */
export type ToolCallRow = ToolCall;
/** Section 7: served_documents table row. */
export type ServedDocumentRow = ServedDocument;
/** Section 7: forecasts table row. */
export type ForecastRow = Forecast;

/** Section 7: webhook_events table row. event_id is unique. */
export interface WebhookEventRow {
  event_id: string;
  order_id: string | null;
  processed_at: string;
}

/** Section 7: credit_grants table row. order_id is unique. */
export interface CreditGrantRow {
  order_id: string;
  credits: number;
  granted_at: string;
}

/** Section 7: replay_store table row. Every Keenable and model response of a finished run. */
export interface ReplayStoreRow {
  run_id: string;
  seq: number;
  source: "keenable" | "model";
  request: unknown;
  response: unknown;
}
