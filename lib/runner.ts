import type Anthropic from "@anthropic-ai/sdk";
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

/** Database port (section 7 tables the runner reads and writes). */
export interface RunnerDb {
  getRun(runId: string): Promise<Run | null>;
  getQuestion(questionId: string): Promise<Question | null>;
  getRunQuestion(runId: string, questionId: string): Promise<RunQuestion | null>;
  /**
   * Atomic: set status to 'running' only if it is 'queued' or 'paused_payment'.
   * Returns the row after the change, or null when no row changed.
   */
  claimRunQuestion(runId: string, questionId: string): Promise<RunQuestion | null>;
  /** Write status, transcript and pending_tool_use of one row. */
  saveRunQuestion(row: RunQuestion): Promise<void>;
  saveForecast(forecast: Forecast): Promise<void>;
  getForecast(runId: string, questionId: string): Promise<Forecast | null>;
}

/** Result of meter.begin (section 9 steps 1 to 4, and step 7). */
export type MeterBegin =
  | { status: "debited" }
  | { status: "settled"; result: unknown }
  | { status: "payment_required"; body: PaymentRequired };

/** Meter port (section 9). Integer credits only. */
export interface RunnerMeter {
  /**
   * Steps 2 to 4: reserve n credits and debit CREEM with the key.
   * A key that is already settled returns the stored result and bills nothing (step 7).
   * Throws RetryableBillingError when the debit fails or times out (the 503 case).
   */
  begin(key: string, runId: string, questionId: string, kind: ToolCallKind, credits: number): Promise<MeterBegin>;
  /** Step 6. */
  settle(key: string, keenableCostUsd: Decimal, result: unknown): Promise<void>;
  /** Step 5: reverse in CREEM, add the credits back, mark reversed. */
  reverse(key: string): Promise<void>;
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

/**
 * Keenable port. mode "frozen" uses Time Machine at asOf. mode "live" is the control run:
 * /v1/search with mode "pro" and the blocked hosts, /v1/fetch with max_age_hours 24.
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
  }): Promise<{ results: unknown[]; costUsd: Decimal }>;
  fetch(input: {
    runId: string;
    questionId: string;
    toolCallId: string;
    mode: RunMode;
    asOf: string;
    urls: string[];
    maxChars: number;
    maxAgeHours: number;
  }): Promise<{ pages: FetchedPage[]; costUsd: Decimal }>;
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
}

/** Thrown by the meter when the CREEM debit fails or times out. The route returns 503. */
export class RetryableBillingError extends Error {
  constructor(message = "billing temporarily unavailable") {
    super(message);
    this.name = "RetryableBillingError";
  }
}

// ---------------------------------------------------------------- outcome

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
const REJECTED = "[rejected] ";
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
} {
  if (model === "claude-haiku-5-5") return { forcedToolChoice: true, thinking: { type: "disabled" } };
  if (model === "claude-haiku-4-5") return { forcedToolChoice: true };
  return { forcedToolChoice: false };
}

/** Model prices in micro-USD per million tokens (cached skill table, 2026-11-03). */
const MODEL_PRICES: Record<string, { input: bigint; output: bigint }> = {
  "claude-haiku-5-5": { input: 100_000n, output: 500_000n },
  "claude-sonnet-5-5": { input: 2_000_000n, output: 10_000_000n },
  "claude-opus-5-5": { input: 4_000_000n, output: 20_000_000n },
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
  return r.is_error === true && typeof r.content === "string" && r.content.startsWith(REJECTED);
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
  tu: Anthropic.ToolUseBlock,
  used: { searches: number; pages: number },
): Promise<ToolStep> {
  const input = (tu.input ?? {}) as Record<string, unknown>;
  let kind: ToolCallKind;
  let credits: number;
  let call: () => Promise<{ raw: unknown; costUsd: Decimal }>;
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
      return { raw: { results: r.results }, costUsd: r.costUsd };
    };
  } else if (tu.name === "read_pages") {
    const urls = urlsOf(input);
    if (urls.length < 1 || urls.length > 3) return { kind: "result", block: rejected(tu.id, "urls must hold 1 to 3 URLs.") };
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
      return { raw: { pages: r.pages }, costUsd: r.costUsd };
    };
  } else {
    return { kind: "result", block: rejected(tu.id, `Unknown tool ${tu.name}.`) };
  }

  let begun: MeterBegin;
  try {
    begun = await deps.meter.begin(key, run.id, questionId, kind, credits);
  } catch (e) {
    if (e instanceof RetryableBillingError) return { kind: "retry", message: e.message };
    throw e;
  }
  if (begun.status === "payment_required") return { kind: "payment_required", body: begun.body };
  if (begun.status === "settled") {
    return { kind: "result", block: { type: "tool_result", tool_use_id: tu.id, content: formatResult(kind, begun.result) } };
  }

  let out: { raw: unknown; costUsd: Decimal };
  try {
    out = await call();
  } catch {
    await deps.meter.reverse(key);
    return { kind: "result", block: { type: "tool_result", tool_use_id: tu.id, is_error: true, content: "The tool failed. You were not charged." } };
  }
  await deps.meter.settle(key, out.costUsd, out.raw);
  return { kind: "result", block: { type: "tool_result", tool_use_id: tu.id, content: formatResult(kind, out.raw) } };
}

// ---------------------------------------------------------------- loop

/** Section 8 and 10: run or resume one question. */
export async function executeQuestion(deps: RunnerDeps, runId: string, questionId: string): Promise<RunOutcome> {
  const { db } = deps;
  const run = await db.getRun(runId);
  const question = await db.getQuestion(questionId);
  const existing = await db.getRunQuestion(runId, questionId);
  if (!run || !question || !existing || question.id !== questionId) return { kind: "not_found" };
  if (existing.status === "done") {
    const f = await db.getForecast(runId, questionId);
    return f ? { kind: "forecast", forecast: f } : { kind: "error", message: "done without forecast" };
  }
  const row = await db.claimRunQuestion(runId, questionId);
  if (!row) return { kind: "busy" };

  const messages: Msg[] = row.transcript.length
    ? (structuredClone(row.transcript) as Msg[])
    : [{ role: "user", content: "Research the question in the system prompt, then call submit_forecast." }];
  let pending = (row.pending_tool_use as PendingToolUse | null) ?? null;
  const opts = modelOptions(run.model);

  const save = (status: RunQuestion["status"], p: PendingToolUse | null) =>
    db.saveRunQuestion({ run_id: runId, question_id: questionId, status, transcript: messages, pending_tool_use: p });

  try {
    for (;;) {
      const last = messages[messages.length - 1];

      // 1. The last assistant turn has tool calls with no results yet: run them. Never ask the model again.
      if (last.role === "assistant" && toolUses(last).length > 0) {
        const uses = toolUses(last);
        const submit = uses.find((u) => u.name === "submit_forecast");
        if (submit) return await finish(deps, run, questionId, messages, submit);

        const startIdx = pending ? uses.findIndex((u) => u.id === pending!.tool_use.id) : 0;
        const results: Anthropic.ToolResultBlockParam[] = pending && startIdx >= 0 ? [...pending.prior_results] : [];
        for (let i = Math.max(0, startIdx); i < uses.length; i++) {
          const used = budgetUsed(messages, results);
          const step = await runTool(deps, run, questionId, uses[i], used);
          if (step.kind === "payment_required") {
            await save("paused_payment", { tool_use: uses[i], prior_results: results });
            return { kind: "payment_required", body: step.body };
          }
          if (step.kind === "retry") {
            await save("queued", { tool_use: uses[i], prior_results: results });
            return { kind: "retry", message: step.message };
          }
          results.push(step.block);
        }
        pending = null;
        const content: Array<Anthropic.ToolResultBlockParam | Anthropic.TextBlockParam> = [...results];
        if (mustForce(messages, results)) content.push({ type: "text", text: FORCE_TEXT });
        messages.push({ role: "user", content });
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
        max_tokens: MAX_TOKENS,
        system: systemPrompt(run, publicQuestion(question)),
        tools: TOOLS,
        messages,
      };
      if (opts.thinking) params.thinking = opts.thinking;
      if (force && opts.forcedToolChoice) params.tool_choice = { type: "tool", name: "submit_forecast" };
      if (force && !opts.forcedToolChoice) appendForceText(messages);

      const resp = await deps.model.createMessage(params);
      messages.push({ role: "assistant", content: resp.content as unknown as Anthropic.ContentBlockParam[] });
      addUsage(messages, resp);
      await save("running", null);
    }
  } catch (e) {
    await save("error", pending);
    return { kind: "error", message: e instanceof Error ? e.message : "runner failed" };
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

/** Token usage is kept beside the transcript, keyed by message index, for the forecast cost. */
const usageByTranscript = new WeakMap<Msg[], { input: number; output: number }>();
function addUsage(messages: Msg[], resp: Anthropic.Message): void {
  const u = usageByTranscript.get(messages) ?? { input: 0, output: 0 };
  u.input += resp.usage?.input_tokens ?? 0;
  u.output += resp.usage?.output_tokens ?? 0;
  usageByTranscript.set(messages, u);
}

async function finish(
  deps: RunnerDeps,
  run: Run,
  questionId: string,
  messages: Msg[],
  submit: Anthropic.ToolUseBlock,
): Promise<RunOutcome> {
  const input = (submit.input ?? {}) as { probability?: unknown; rationale?: unknown };
  const p = typeof input.probability === "number" && Number.isFinite(input.probability) ? input.probability : 0.5;
  const probability = Math.min(0.99, Math.max(0.01, p));
  const u = usageByTranscript.get(messages) ?? { input: 0, output: 0 };
  const forecast: Forecast = {
    run_id: run.id,
    question_id: questionId,
    probability,
    rationale: typeof input.rationale === "string" ? input.rationale : "",
    model_cost_usd: modelCostUsd(run.model, u.input, u.output),
  };
  await deps.db.saveForecast(forecast);
  await deps.db.saveRunQuestion({ run_id: run.id, question_id: questionId, status: "done", transcript: messages, pending_tool_use: null });
  return { kind: "forecast", forecast };
}
