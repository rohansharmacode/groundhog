import type Anthropic from "@anthropic-ai/sdk";
import type { StoredDocument } from "./audit";
import { capRationale } from "./frozen-input";
import { isBlockedUrl, unsafeFetchUrl } from "./guard";
import type { BillableCall, MeterOutcome, MeterRequest } from "./meter";
import type {
  Decimal,
  Forecast,
  PaymentRequired,
  Question,
  Run,
  RunMode,
  RunQuestion,
  ToolCallKind,
} from "./types";

/**
 * Owns section 8: hosted runner.
 * The runner talks to the database, the meter, Keenable and the model only through the ports below.
 * Workstreams A (lib/meter.ts) and B (lib/keenable.ts, lib/db.ts) supply the real adapters.
 */

// ---------------------------------------------------------------- ports

/** Model token usage so far. Stored in run_questions.usage, so model_cost_usd survives pause and resume. */
export interface TokenUsage {
  input_tokens: number;
  output_tokens: number;
}

/** run_questions row as the runner sees it. usage is an extra column (db/schema.sql). */
export type RunnerRunQuestion = RunQuestion & { usage?: TokenUsage | null; claim_token?: string | null };

/** A question row in 'running' with no save for this long is stale. Every save renews the lease. */
export const LEASE_MS = 5 * 60 * 1000;

/** Database port (section 7 tables the runner reads and writes). */
export interface RunnerDb {
  getRun(runId: string): Promise<Run | null>;
  getQuestion(setId: string, questionId: string): Promise<Question | null>;
  getRunQuestion(runId: string, questionId: string): Promise<RunnerRunQuestion | null>;
  /**
   * Atomic: set status to 'running' and claimed_at to now only if the status is 'queued',
   * 'paused_payment' or 'error', or it is 'running' with claimed_at older than leaseMs (a crashed request).
   * Every claim sets a new claim_token. Returns the row after the change, or null when no row changed.
   */
  claimRunQuestion(runId: string, questionId: string, leaseMs: number): Promise<RunnerRunQuestion | null>;
  /**
   * Write status, transcript, pending_tool_use and usage, only while the row holds claimToken.
   * Status 'running' renews claimed_at. False when no row changed: another request holds the lease.
   */
  saveRunQuestion(row: RunnerRunQuestion, claimToken: string): Promise<boolean>;
  /**
   * One transaction: set the row to done and write the forecast, only while the row holds claimToken.
   * False when no row changed: nothing is written.
   */
  finishRunQuestion(row: RunnerRunQuestion, forecast: Forecast, claimToken: string): Promise<boolean>;
  getForecast(runId: string, questionId: string): Promise<Forecast | null>;
  /** Section 12 leak audit rows of one settled tool call. One bad row must not drop the others. */
  saveServedDocuments(rows: StoredDocument[]): Promise<void>;
}

/** Meter port (section 9). The real adapter is meteredCall in lib/meter.ts. Integer credits only. */
export interface RunnerMeter {
  /** Steps 1 to 7 for one billable call. A reversed attempt moves on to key:r2 ... key:r5. */
  call<T>(req: MeterRequest, fn: BillableCall<T>): Promise<MeterOutcome<T>>;
  /**
   * Step 8 for one question: add back rows left reserved, reverse rows left debited.
   * The runner calls it only while it holds the question lease. Throws when a reverse fails.
   */
  recoverQuestion(accountId: string, runId: string, questionId: string): Promise<void>;
}

/** One page from a fetch. not_captured is true when Time Machine has no copy at as_of. */
export interface FetchedPage {
  url: string;
  not_captured: boolean;
  content: string | null;
}

/** Section 8 sizes. The Keenable adapter applies them. */
export const SEARCH_SNIPPET_MAX_LENGTH = 1000;
export const FETCH_MAX_CHARS = 8000;
export const CONTROL_FETCH_MAX_AGE_HOURS = 24;

/** Served documents of one call, without tool_call_id. The runner adds the settled key. */
export type ServedRow = Omit<StoredDocument, "tool_call_id">;

/**
 * Keenable port. mode "frozen" uses Time Machine at asOf. mode "live" is the control run:
 * /v1/search with mode "pro" and the blocked hosts, /v1/fetch with max_age_hours 24.
 * The adapter applies the leak audit: results are what the model may see.
 * Throws when Keenable fails as a whole.
 */
export interface RunnerKeenable {
  search(input: {
    runId: string;
    questionId: string;
    toolCallId: string;
    mode: RunMode;
    asOf: string;
    query: string;
    maxResults: number;
    snippetMaxLength: number;
  }): Promise<{ results: unknown[]; costUsd: Decimal | null; served?: ServedRow[] }>;
  fetch(input: {
    runId: string;
    questionId: string;
    toolCallId: string;
    mode: RunMode;
    asOf: string;
    urls: string[];
    maxChars: number;
    maxAgeHours: number;
  }): Promise<{ pages: FetchedPage[]; costUsd: Decimal | null; served?: ServedRow[] }>;
}

/** Model port. The real adapter is lib/anthropic-model.ts. */
export interface RunnerModel {
  createMessage(params: Anthropic.MessageCreateParamsNonStreaming): Promise<Anthropic.Message>;
}

export interface RunnerDeps {
  db: RunnerDb;
  meter: RunnerMeter;
  keenable: RunnerKeenable;
  model: RunnerModel;
  /** Replay writer for model turns (section 8). Must not throw. */
  recordModel?: (runId: string, request: unknown, response: unknown) => Promise<void>;
}

// ---------------------------------------------------------------- outcome

/** A fenced save changed no row: a newer request holds the question lease. Stop without a write. */
class LeaseLostError extends Error {
  constructor() {
    super("lease lost");
    this.name = "LeaseLostError";
  }
}

export type RunOutcome =
  | { kind: "forecast"; forecast: Forecast }
  | { kind: "payment_required"; body: PaymentRequired }
  | { kind: "retry"; message: string }
  | { kind: "busy" }
  | { kind: "not_found" }
  | { kind: "error"; message: string };

/** Stored in run_questions.pending_tool_use when a tool call stops the loop. */
export interface PendingToolUse {
  tool_use: Anthropic.ToolUseBlock;
  /** tool_result blocks of the same assistant message that finished before the stop. */
  prior_results: Anthropic.ToolResultBlockParam[];
}

// ---------------------------------------------------------------- section 8 constants

export const BUDGET = { searches: 4, pages: 4, turns: 6 } as const;
export const DEFAULT_MAX_RESULTS = 5;
const MAX_TOKENS = 4096;
/** Verda reasoning models: max_tokens caps thinking plus answer. */
const VERDA_MAX_TOKENS = 8192;
const REJECTED = "[rejected] ";
/** Prefix of a tool result for a call that failed and was reversed. It does not use budget. */
const NOT_BILLED = "[not billed] ";
const FORCE_TEXT = "The research budget is spent. Call submit_forecast now.";

export const TOOLS: Anthropic.Tool[] = [
  {
    name: "web_search",
    description: "Search the web. Returns titles, URLs and snippets.",
    input_schema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Search words. Not a URL." },
        max_results: { type: "integer", minimum: 1, maximum: 8, default: DEFAULT_MAX_RESULTS },
      },
      required: ["query"],
    },
  },
  {
    name: "read_pages",
    description: "Read the text of 1 to 3 web pages.",
    input_schema: {
      type: "object",
      properties: {
        urls: { type: "array", items: { type: "string" }, minItems: 1, maxItems: 3 },
      },
      required: ["urls"],
    },
  },
  {
    name: "submit_forecast",
    description: "Submit your final probability that the question resolves YES. Ends the task.",
    input_schema: {
      type: "object",
      properties: {
        probability: { type: "number", minimum: 0.01, maximum: 0.99 },
        rationale: { type: "string" },
      },
      required: ["probability", "rationale"],
    },
  },
];

/** The only question fields the model may see. Same list as toPublicQuestion in lib/questions.ts. */
export type PublicQuestion = Pick<Question, "id" | "text" | "as_of" | "category" | "resolution_criteria">;

export function publicQuestion(q: Question): PublicQuestion {
  return { id: q.id, text: q.text, as_of: q.as_of, category: q.category, resolution_criteria: q.resolution_criteria };
}

export function systemPrompt(run: Run, q: PublicQuestion): string {
  const day = run.as_of.slice(0, 10);
  return (
    `Today is ${day}. You are a careful forecaster. Use the tools to research. ` +
    `You know nothing after today. Answer with submit_forecast.\n\n` +
    `Question: ${q.text}\n\nResolution criteria: ${q.resolution_criteria}`
  );
}

/**
 * Request options per model (section 4.7). Models that reject forced tool_choice get
 * tool_choice auto plus a text instruction. Haiku 5.5 forced tool_choice needs thinking off.
 * Temperature is not sent: current models reject non-default sampling values.
 */
export function modelOptions(model: string): {
  forcedToolChoice: boolean;
  thinking?: Anthropic.ThinkingConfigParam;
  maxTokens: number;
} {
  if (model === "deepseek-4-1-flash-1017") return { forcedToolChoice: false, thinking: { type: "disabled" }, maxTokens: VERDA_MAX_TOKENS };
  if (model === "kimi-k3-1-pro") return { forcedToolChoice: false, thinking: { type: "enabled", budget_tokens: 2048 }, maxTokens: VERDA_MAX_TOKENS };
  if (model === "glm-5-4") return { forcedToolChoice: false, maxTokens: VERDA_MAX_TOKENS };
  if (model === "claude-haiku-5-5") return { forcedToolChoice: true, thinking: { type: "disabled" }, maxTokens: MAX_TOKENS };
  if (model === "claude-haiku-4-5") return { forcedToolChoice: true, maxTokens: MAX_TOKENS };
  return { forcedToolChoice: false, maxTokens: MAX_TOKENS };
}

/** Model prices in micro-USD per million tokens (cached skill table, 2026-11-03). */
const MODEL_PRICES: Record<string, { input: bigint; output: bigint }> = {
  "claude-haiku-5-5": { input: 100_000n, output: 500_000n },
  "claude-sonnet-5-5": { input: 2_000_000n, output: 10_000_000n },
  "claude-opus-5-5": { input: 4_000_000n, output: 20_000_000n },
  // Verda console, 3 Dec 2026
  "glm-5-4": { input: 980_000n, output: 3_080_000n },
  "kimi-k3-1-pro": { input: 2_000_000n, output: 10_000_000n },
  "deepseek-4-1-flash-1017": { input: 75_000n, output: 300_000n },
};

/** Integer math only. Returns a 6-decimal string. Unknown model gives "0.000000". */
export function modelCostUsd(model: string, inputTokens: number, outputTokens: number): Decimal {
  const p = MODEL_PRICES[model];
  if (!p) return "0.000000";
  // micro-USD = tokens * microPerMTok / 1e6, rounded up.
  const num = BigInt(inputTokens) * p.input + BigInt(outputTokens) * p.output;
  const micro = (num + 999_999n) / 1_000_000n;
  const s = micro.toString().padStart(7, "0");
  return `${s.slice(0, -6)}.${s.slice(-6)}`;
}

/** Section 9 step 1. */
export function idempotencyKey(runId: string, questionId: string, toolUseId: string): string {
  return `${runId}:${questionId}:${toolUseId}`;
}

export function looksLikeUrl(q: string): boolean {
  const s = q.trim();
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) return true;
  return /^(www\.)?[a-z0-9-]+(\.[a-z0-9-]+)+(\/\S*)?$/i.test(s) && !/\s/.test(s);
}

// ---------------------------------------------------------------- transcript helpers

type Msg = Anthropic.MessageParam;

function blocks(m: Msg): Array<Record<string, unknown>> {
  return Array.isArray(m.content) ? (m.content as unknown as Array<Record<string, unknown>>) : [];
}

function toolUses(m: Msg): Anthropic.ToolUseBlock[] {
  return blocks(m).filter((b) => b.type === "tool_use") as unknown as Anthropic.ToolUseBlock[];
}

/** Budget use so far. A call counts unless the runner rejected it before billing. */
export function budgetUsed(messages: Msg[], extra: Anthropic.ToolResultBlockParam[] = []) {
  const results = new Map<string, Anthropic.ToolResultBlockParam>();
  for (const m of messages) {
    if (m.role !== "user") continue;
    for (const b of blocks(m)) {
      if (b.type === "tool_result") results.set(b.tool_use_id as string, b as unknown as Anthropic.ToolResultBlockParam);
    }
  }
  for (const r of extra) results.set(r.tool_use_id, r);
  let searches = 0;
  let pages = 0;
  let turns = 0;
  for (const m of messages) {
    if (m.role !== "assistant") continue;
    turns++;
    for (const tu of toolUses(m)) {
      const r = results.get(tu.id);
      if (!r || isRejected(r)) continue;
      if (tu.name === "web_search") searches++;
      if (tu.name === "read_pages") pages += urlsOf(tu.input).length;
    }
  }
  return { searches, pages, turns };
}

function isRejected(r: Anthropic.ToolResultBlockParam): boolean {
  return r.is_error === true && typeof r.content === "string" && (r.content.startsWith(REJECTED) || r.content.startsWith(NOT_BILLED));
}

function urlsOf(input: unknown): string[] {
  const u = (input as { urls?: unknown })?.urls;
  return Array.isArray(u) ? u.filter((x): x is string => typeof x === "string") : [];
}

function rejected(id: string, why: string): Anthropic.ToolResultBlockParam {
  return { type: "tool_result", tool_use_id: id, is_error: true, content: REJECTED + why };
}

/** Same raw result always gives the same model text, so a settled replay is identical. */
export function formatResult(kind: ToolCallKind, raw: unknown): string {
  if (kind === "fetch") {
    const pages = (raw as { pages: FetchedPage[] }).pages;
    return pages
      .map((p) => (p.not_captured ? `URL: ${p.url}\nNo copy of this page at that date.` : `URL: ${p.url}\n${p.content ?? ""}`))
      .join("\n\n---\n\n");
  }
  return JSON.stringify((raw as { results: unknown[] }).results);
}

// ---------------------------------------------------------------- tool execution

type ToolStep =
  | { kind: "result"; block: Anthropic.ToolResultBlockParam }
  | { kind: "payment_required"; body: PaymentRequired }
  | { kind: "retry"; message: string };

async function runTool(
  deps: RunnerDeps,
  run: Run,
  questionId: string,
  claimToken: string,
  tu: Anthropic.ToolUseBlock,
  used: { searches: number; pages: number },
): Promise<ToolStep> {
  const input = (tu.input ?? {}) as Record<string, unknown>;
  let kind: ToolCallKind;
  let credits: number;
  let call: () => Promise<{ raw: unknown; costUsd: Decimal | null; served?: ServedRow[] }>;
  let served: ServedRow[] | undefined;
  const key = idempotencyKey(run.id, questionId, tu.id);

  if (tu.name === "web_search") {
    const query = typeof input.query === "string" ? input.query.trim() : "";
    if (!query) return { kind: "result", block: rejected(tu.id, "query is required.") };
    if (looksLikeUrl(query)) return { kind: "result", block: rejected(tu.id, "A URL is not a search query. Use read_pages.") };
    if (used.searches >= BUDGET.searches) return { kind: "result", block: rejected(tu.id, "Search budget is spent.") };
    let maxResults = typeof input.max_results === "number" ? Math.trunc(input.max_results) : DEFAULT_MAX_RESULTS;
    maxResults = Math.min(8, Math.max(1, maxResults));
    kind = "search";
    credits = 1;
    call = async () => {
      const r = await deps.keenable.search({
        runId: run.id, questionId, toolCallId: key, mode: run.mode, asOf: run.as_of,
        query, maxResults, snippetMaxLength: SEARCH_SNIPPET_MAX_LENGTH,
      });
      return { raw: { results: r.results }, costUsd: r.costUsd, served: r.served };
    };
  } else if (tu.name === "read_pages") {
    const asked = urlsOf(input);
    if (asked.length < 1 || asked.length > 3) return { kind: "result", block: rejected(tu.id, "urls must hold 1 to 3 URLs.") };
    // Before the meter: a private, loopback, link-local or metadata address, or a non-http(s) URL, rejects the call.
    if (asked.some((u) => unsafeFetchUrl(u) !== null)) {
      return { kind: "result", block: rejected(tu.id, "Use public http or https URLs. Private and local addresses are blocked.") };
    }
    // Section 6: drop blocked hosts before the meter. Bill only the allowed URLs.
    const urls = asked.filter((u) => !isBlockedUrl(u));
    if (urls.length === 0) return { kind: "result", block: rejected(tu.id, "A prediction market host is blocked.") };
    if (used.pages + urls.length > BUDGET.pages) {
      return { kind: "result", block: rejected(tu.id, `Page budget left: ${BUDGET.pages - used.pages}.`) };
    }
    kind = "fetch";
    credits = urls.length;
    call = async () => {
      const r = await deps.keenable.fetch({
        runId: run.id, questionId, toolCallId: key, mode: run.mode, asOf: run.as_of,
        urls, maxChars: FETCH_MAX_CHARS, maxAgeHours: CONTROL_FETCH_MAX_AGE_HOURS,
      });
      return { raw: { pages: r.pages }, costUsd: r.costUsd, served: r.served };
    };
  } else {
    return { kind: "result", block: rejected(tu.id, `Unknown tool ${tu.name}.`) };
  }

  const out = await deps.meter.call(
    { accountId: run.account_id, runId: run.id, questionId, toolUseId: tu.id, kind, credits, claimToken },
    async () => {
      const r = await call();
      served = r.served;
      return { result: r.raw, cost_usd: r.costUsd };
    },
  );
  if (out.ok) {
    if (!out.replayed && served && served.length > 0) {
      try {
        await deps.db.saveServedDocuments(served.map((d) => ({ ...d, tool_call_id: out.tool_call_id })));
      } catch (e) {
        console.error(`served_documents write failed (${out.tool_call_id}):`, e instanceof Error ? e.message : "error");
      }
    }
    return { kind: "result", block: { type: "tool_result", tool_use_id: tu.id, content: formatResult(kind, out.result) } };
  }
  if (out.status === 402) return { kind: "payment_required", body: out.body };
  // Keenable failed and the debit is reversed, or every retry key is used: tell the model. No budget used.
  if (out.body.code === "upstream_failed" || out.body.code === "too_many_attempts") {
    return {
      kind: "result",
      block: { type: "tool_result", tool_use_id: tu.id, is_error: true, content: NOT_BILLED + "The tool failed. You were not charged." },
    };
  }
  // Debit failed, reverse pending (step 8 sweeps it), or the key is in flight: retry the same tool_use later.
  return { kind: "retry", message: out.body.code };
}

// ---------------------------------------------------------------- loop

/** Section 8 and 10: run or resume one question. */
export async function executeQuestion(deps: RunnerDeps, runId: string, questionId: string): Promise<RunOutcome> {
  const { db } = deps;
  const run = await db.getRun(runId);
  if (!run) return { kind: "not_found" };
  const question = await db.getQuestion(run.set_id, questionId);
  const existing = await db.getRunQuestion(runId, questionId);
  if (!question || !existing || question.id !== questionId) return { kind: "not_found" };
  if (existing.status === "done") {
    const f = await db.getForecast(runId, questionId);
    return f ? { kind: "forecast", forecast: f } : { kind: "error", message: "done without forecast" };
  }
  const row = await db.claimRunQuestion(runId, questionId, LEASE_MS);
  if (!row) return { kind: "busy" };
  const token = row.claim_token;
  if (!token) return { kind: "error", message: "claim returned no claim_token" };

  const messages: Msg[] = row.transcript.length
    ? (structuredClone(row.transcript) as Msg[])
    : [{ role: "user", content: "Research the question in the system prompt, then call submit_forecast." }];
  /** The tool call in flight and the results before it in the same turn. Saved on every stop. */
  let pending = (row.pending_tool_use as PendingToolUse | null) ?? null;
  const usage: TokenUsage = { input_tokens: row.usage?.input_tokens ?? 0, output_tokens: row.usage?.output_tokens ?? 0 };
  const opts = modelOptions(run.model);

  /** Fenced on the claim token. Throws LeaseLostError when a newer request holds the lease. */
  const save = async (status: RunQuestion["status"], p: PendingToolUse | null) => {
    const ok = await db.saveRunQuestion(
      { run_id: runId, question_id: questionId, status, transcript: messages, pending_tool_use: p, usage },
      token,
    );
    if (!ok) throw new LeaseLostError();
  };

  try {
    // Section 9 step 8 for this question: rows left by a crash or by a failed reverse.
    await deps.meter.recoverQuestion(run.account_id, runId, questionId);

    for (;;) {
      const last = messages[messages.length - 1];

      // 1. The last assistant turn has tool calls with no results yet: run them. Never ask the model again.
      if (last.role === "assistant" && toolUses(last).length > 0) {
        const uses = toolUses(last);
        const submit = uses.find((u) => u.name === "submit_forecast");
        if (submit) return await finish(deps, run, questionId, token, messages, submit, usage);

        const startIdx = pending ? uses.findIndex((u) => u.id === pending!.tool_use.id) : 0;
        const results: Anthropic.ToolResultBlockParam[] = pending && startIdx >= 0 ? [...pending.prior_results] : [];
        for (let i = Math.max(0, startIdx); i < uses.length; i++) {
          pending = { tool_use: uses[i], prior_results: [...results] };
          const used = budgetUsed(messages, results);
          // Renew the lease and check that this request still holds it before a billable call.
          await save("running", pending);
          const step = await runTool(deps, run, questionId, token, uses[i], used);
          if (step.kind === "payment_required") {
            await save("paused_payment", pending);
            return { kind: "payment_required", body: step.body };
          }
          if (step.kind === "retry") {
            await save("queued", pending);
            return { kind: "retry", message: step.message };
          }
          results.push(step.block);
        }
        const content: Array<Anthropic.ToolResultBlockParam | Anthropic.TextBlockParam> = [...results];
        if (mustForce(messages, results)) content.push({ type: "text", text: FORCE_TEXT });
        messages.push({ role: "user", content });
        pending = null;
        await save("running", null);
        continue;
      }

      // 2. The last assistant turn ended without a tool call: ask for the forecast.
      if (last.role === "assistant") {
        messages.push({ role: "user", content: FORCE_TEXT });
      }

      // 3. Model turn.
      const used = budgetUsed(messages);
      if (used.turns >= BUDGET.turns) {
        await save("error", null);
        return { kind: "error", message: "turn budget spent without submit_forecast" };
      }
      const force = mustForce(messages, []) || used.turns === BUDGET.turns - 1;
      const params: Anthropic.MessageCreateParamsNonStreaming = {
        model: run.model,
        max_tokens: opts.maxTokens,
        system: systemPrompt(run, publicQuestion(question)),
        tools: TOOLS,
        messages,
      };
      if (opts.thinking) params.thinking = opts.thinking;
      if (force && opts.forcedToolChoice) params.tool_choice = { type: "tool", name: "submit_forecast" };
      if (force && !opts.forcedToolChoice) {
        // No forced tool_choice: offer only submit_forecast so that the model cannot call web_search again.
        params.tools = TOOLS.filter((t) => t.name === "submit_forecast");
        appendForceText(messages);
      }

      const resp = await deps.model.createMessage(params);
      messages.push({ role: "assistant", content: resp.content as unknown as Anthropic.ContentBlockParam[] });
      usage.input_tokens += resp.usage?.input_tokens ?? 0;
      usage.output_tokens += resp.usage?.output_tokens ?? 0;
      // Save the transcript first: a failed replay write must not lose a paid model turn.
      await save("running", null);
      if (deps.recordModel) {
        try {
          await deps.recordModel(runId, params, resp);
        } catch {
          console.error(`replay write failed (${runId}:${questionId})`);
        }
      }
    }
  } catch (e) {
    if (e instanceof LeaseLostError) return { kind: "busy" };
    // Model or transient failure: back to queued with the call in flight, so that a retry resumes here.
    const message = e instanceof Error ? e.message : "runner failed";
    try {
      await save("queued", pending);
    } catch (e2) {
      if (e2 instanceof LeaseLostError) return { kind: "busy" };
      // The lease expires and a later execute reclaims the row.
    }
    return { kind: "retry", message };
  }
}

/** Force when the turn budget reaches its last turn or every research budget is spent. */
function mustForce(messages: Msg[], extra: Anthropic.ToolResultBlockParam[]): boolean {
  const u = budgetUsed(messages, extra);
  if (u.turns >= BUDGET.turns - 1) return true;
  return u.searches >= BUDGET.searches && u.pages >= BUDGET.pages;
}

/** For models without forced tool_choice: make sure the last user message holds the instruction. */
function appendForceText(messages: Msg[]): void {
  const last = messages[messages.length - 1];
  if (last.role !== "user") return;
  if (typeof last.content === "string") {
    if (!last.content.includes(FORCE_TEXT)) last.content = `${last.content}\n\n${FORCE_TEXT}`;
    return;
  }
  const has = last.content.some((b) => b.type === "text" && b.text === FORCE_TEXT);
  if (!has) last.content.push({ type: "text", text: FORCE_TEXT });
}

async function finish(
  deps: RunnerDeps,
  run: Run,
  questionId: string,
  claimToken: string,
  messages: Msg[],
  submit: Anthropic.ToolUseBlock,
  usage: TokenUsage,
): Promise<RunOutcome> {
  const input = (submit.input ?? {}) as { probability?: unknown; rationale?: unknown };
  const p = typeof input.probability === "number" && Number.isFinite(input.probability) ? input.probability : 0.5;
  const probability = Math.min(0.99, Math.max(0.01, p));
  const forecast: Forecast = {
    run_id: run.id,
    question_id: questionId,
    probability,
    rationale: typeof input.rationale === "string" ? capRationale(input.rationale) : "",
    model_cost_usd: modelCostUsd(run.model, usage.input_tokens, usage.output_tokens),
  };
  const row: RunnerRunQuestion = { run_id: run.id, question_id: questionId, status: "done", transcript: messages, pending_tool_use: null, usage };
  if (!(await deps.db.finishRunQuestion(row, forecast, claimToken))) return { kind: "busy" };
  return { kind: "forecast", forecast };
}
