/**
 * Section 10 routes for bring-your-own agents: POST /v1/frozen/search, POST /v1/frozen/fetch,
 * POST /v1/runs/{id}/forecasts. Each billable call goes through the section 9 meter (meteredCall) with a
 * run-scoped idempotency key {run_id}:{question_id}:{tool_use_id}. The server takes as_of from the run only.
 */
import { createHash } from "node:crypto";
import { rejectCallerAsOf, capRationale } from "./frozen-input";
import { ID_RE, isBlockedUrl, unsafeFetchUrl } from "./guard";
import { BYO_QUESTION_ID } from "./db";
import { creditsFor } from "./meter";
import {
  CONTROL_FETCH_MAX_AGE_HOURS,
  DEFAULT_MAX_RESULTS,
  FETCH_MAX_CHARS,
  LEASE_MS,
  SEARCH_SNIPPET_MAX_LENGTH,
  looksLikeUrl,
  type FetchedPage,
  type RunnerDeps,
  type ServedRow,
} from "./runner";
import type { Forecast, Run, ToolCallKind } from "./types";

export interface ByoDeps {
  runner: RunnerDeps;
  /** Section 10 auth. Null means 401. */
  authenticate(req: Request): Promise<{ id: string } | null>;
}

/** question_id used for tool calls that name no question. No question row has it, so a 402 pauses nothing. */
export { BYO_QUESTION_ID };

/** Longest search query. A longer one gets 400 before the meter, so nothing is billed. */
export const MAX_QUERY_CHARS = 500;
const KEY_RE = /^[A-Za-z0-9_-]{1,64}$/;

function bad(code: string, message?: string): Response {
  return Response.json({ error: "bad_request", code, ...(message ? { message } : {}) }, { status: 400 });
}
const notFound = () => Response.json({ error: "not_found" }, { status: 404 });
const unauthorized = () => Response.json({ error: "unauthorized", code: "bad_api_key" }, { status: 401 });

async function readBody(req: Request): Promise<{ body: Record<string, unknown> } | { error: Response }> {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return { error: bad("invalid_json") };
  }
  const asOf = rejectCallerAsOf(body);
  if (asOf) return { error: asOf };
  return { body: body as Record<string, unknown> };
}

/** Loads the run of the caller. The run is the only source of as_of. */
async function ownedRun(deps: ByoDeps, accountId: string, runId: unknown): Promise<Run | null> {
  if (typeof runId !== "string" || !ID_RE.test(runId)) return null;
  const run = await deps.runner.db.getRun(runId);
  return run && run.account_id === accountId ? run : null;
}

/**
 * Run-scoped tool_use_id. The caller may send an Idempotency-Key header. Without one, the key is a hash of
 * the request, so the same request in the same run bills once and returns the stored result.
 */
function toolUseId(req: Request, kind: ToolCallKind, requestHash: string): string | Response {
  const header = req.headers.get("idempotency-key");
  if (header !== null) {
    if (!KEY_RE.test(header)) return bad("invalid_idempotency_key", "Use 1 to 64 characters: letters, digits, _ and -.");
    return `byo_${kind}_${header}`;
  }
  return `byo_${kind}_h${requestHash}`;
}

/** sha256 of the request fields that change the result. Stored with the result, so a reused key is checked. */
function hashRequest(canonical: unknown): string {
  return createHash("sha256").update(JSON.stringify(canonical), "utf8").digest("hex").slice(0, 32);
}

type Prepared = { run: Run; questionId: string; toolUseId: string; requestHash: string };

async function prepare(
  req: Request,
  deps: ByoDeps,
  accountId: string,
  body: Record<string, unknown>,
  kind: ToolCallKind,
  canonical: Record<string, unknown>,
): Promise<Prepared | Response> {
  const run = await ownedRun(deps, accountId, body.run_id);
  if (!run) return notFound();
  // Before any meter call: the frozen routes serve frozen runs only.
  if (run.mode !== "frozen") return Response.json({ error: "run_not_frozen" }, { status: 409 });
  let questionId = BYO_QUESTION_ID;
  if (body.question_id !== undefined) {
    if (typeof body.question_id !== "string" || !ID_RE.test(body.question_id)) return bad("invalid_question_id");
    const rq = await deps.runner.db.getRunQuestion(run.id, body.question_id);
    if (!rq) return notFound();
    // A done question has its forecast. Reject before the meter, so nothing is billed.
    if (rq.status === "done") return Response.json({ error: "conflict", code: "question_done" }, { status: 409 });
    questionId = body.question_id;
  }
  const requestHash = hashRequest({ ...canonical, kind, question_id: questionId });
  const id = toolUseId(req, kind, requestHash);
  if (id instanceof Response) return id;
  return { run, questionId, toolUseId: id, requestHash };
}

/** Meter call, leak audit rows, and the HTTP mapping of the outcome. */
async function metered<T extends object>(
  deps: ByoDeps,
  p: Prepared,
  kind: ToolCallKind,
  credits: number,
  call: () => Promise<{ result: T; costUsd: string | null; served?: ServedRow[]; creditsUsed?: number }>,
): Promise<Response> {
  let served: ServedRow[] | undefined;
  const out = await deps.runner.meter.call<T & { request_hash?: string }>(
    { accountId: p.run.account_id, runId: p.run.id, questionId: p.questionId, toolUseId: p.toolUseId, kind, credits, claimToken: null },
    async () => {
      const r = await call();
      served = r.served;
      return { result: { ...r.result, request_hash: p.requestHash }, cost_usd: r.costUsd, credits_used: r.creditsUsed };
    },
  );
  if (out.ok) {
    const { request_hash: storedHash, ...result } = out.result as Record<string, unknown>;
    // A replay bills nothing. A key reused with a different body gets no stored result.
    if (out.replayed && storedHash !== undefined && storedHash !== p.requestHash) {
      return Response.json({ error: "idempotency_key_mismatch" }, { status: 409 });
    }
    if (!out.replayed && served && served.length > 0) {
      try {
        await deps.runner.db.saveServedDocuments(served.map((d) => ({ ...d, tool_call_id: out.tool_call_id })));
      } catch (e) {
        console.error(`served_documents write failed (${out.tool_call_id}):`, e instanceof Error ? e.message : "error");
      }
    }
    return Response.json(
      { ...result, credits_charged: out.credits_charged, tool_call_id: out.tool_call_id, replayed: out.replayed },
      { status: 200 },
    );
  }
  if (out.status === 503) return Response.json(out.body, { status: 503, headers: { "retry-after": "2" } });
  return Response.json(out.body, { status: out.status });
}

/** POST /v1/frozen/search {run_id, query, max_results, question_id?}. */
export async function frozenSearch(req: Request, deps: ByoDeps): Promise<Response> {
  const account = await deps.authenticate(req);
  if (!account) return unauthorized();
  const r = await readBody(req);
  if ("error" in r) return r.error;
  const { body } = r;
  const query = typeof body.query === "string" ? body.query.trim() : "";
  if (!query) return bad("invalid_query", "query is required.");
  if (query.length > MAX_QUERY_CHARS) return bad("query_too_long", `query has at most ${MAX_QUERY_CHARS} characters.`);
  if (looksLikeUrl(query)) return bad("query_is_url", "A URL is not a search query. Use /v1/frozen/fetch.");
  let maxResults = DEFAULT_MAX_RESULTS;
  if (body.max_results !== undefined) {
    if (typeof body.max_results !== "number" || !Number.isInteger(body.max_results) || body.max_results < 1 || body.max_results > 8) {
      return bad("invalid_max_results", "max_results is an integer from 1 to 8.");
    }
    maxResults = body.max_results;
  }
  const p = await prepare(req, deps, account.id, body, "search", { query, max_results: maxResults });
  if (p instanceof Response) return p;
  return metered(deps, p, "search", creditsFor("search"), async () => {
    const out = await deps.runner.keenable.search({
      runId: p.run.id, questionId: p.questionId, toolCallId: keyOf(p), mode: p.run.mode, asOf: p.run.as_of,
      query, maxResults, snippetMaxLength: SEARCH_SNIPPET_MAX_LENGTH,
    });
    return { result: { results: out.results }, costUsd: out.costUsd, served: out.served };
  });
}

/** POST /v1/frozen/fetch {run_id, urls, question_id?}. 1 credit per URL. */
export async function frozenFetch(req: Request, deps: ByoDeps): Promise<Response> {
  const account = await deps.authenticate(req);
  if (!account) return unauthorized();
  const r = await readBody(req);
  if ("error" in r) return r.error;
  const { body } = r;
  const urls = body.urls;
  if (!Array.isArray(urls) || urls.length < 1 || urls.length > 3 || !urls.every(isHttpUrl)) {
    return bad("invalid_urls", "urls holds 1 to 3 http or https URLs.");
  }
  if (urls.some((u) => unsafeFetchUrl(u) === "private_address")) {
    return bad("private_address", "A private, loopback, link-local or metadata address is blocked.");
  }
  if (urls.some((u) => isBlockedUrl(u))) return bad("blocked_host", "A prediction market host is blocked.");
  const p = await prepare(req, deps, account.id, body, "fetch", { urls });
  if (p instanceof Response) return p;
  return metered(deps, p, "fetch", creditsFor("fetch", urls.length), async () => {
    const out = await deps.runner.keenable.fetch({
      runId: p.run.id, questionId: p.questionId, toolCallId: keyOf(p), mode: p.run.mode, asOf: p.run.as_of,
      urls, maxChars: FETCH_MAX_CHARS, maxAgeHours: CONTROL_FETCH_MAX_AGE_HOURS,
    });
    const pages: FetchedPage[] = out.pages;
    // A page we could not serve costs nothing: bill only the pages with content.
    return { result: { pages }, costUsd: out.costUsd, served: out.served, creditsUsed: servedPageCount(pages, urls.length) };
  });
}

/** POST /v1/runs/{id}/forecasts {question_id, probability, rationale?}. Not billable. */
export async function submitForecast(req: Request, deps: ByoDeps, runId: string): Promise<Response> {
  const account = await deps.authenticate(req);
  if (!account) return unauthorized();
  const r = await readBody(req);
  if ("error" in r) return r.error;
  const { body } = r;
  const run = await ownedRun(deps, account.id, runId);
  if (!run) return notFound();
  const qid = body.question_id;
  if (typeof qid !== "string" || !ID_RE.test(qid)) return bad("invalid_question_id");
  const p = body.probability;
  if (typeof p !== "number" || !Number.isFinite(p) || p < 0.01 || p > 0.99) {
    return bad("invalid_probability", "probability is a number from 0.01 to 0.99.");
  }
  if (body.rationale !== undefined && typeof body.rationale !== "string") return bad("invalid_rationale");

  const { db } = deps.runner;
  const question = await db.getQuestion(run.set_id, qid);
  const existing = await db.getRunQuestion(run.id, qid);
  if (!question || !existing) return notFound();
  if (existing.status === "done") {
    const f = await db.getForecast(run.id, qid);
    if (f && f.probability === p) return Response.json(f, { status: 200 });
    return Response.json({ error: "conflict", code: "already_forecast" }, { status: 409 });
  }
  const row = await db.claimRunQuestion(run.id, qid, LEASE_MS);
  if (!row?.claim_token) return Response.json({ error: "busy" }, { status: 409 });
  const forecast: Forecast = {
    run_id: run.id,
    question_id: qid,
    probability: p,
    rationale: capRationale(typeof body.rationale === "string" ? body.rationale : ""),
    model_cost_usd: "0",
  };
  const ok = await db.finishRunQuestion({ ...row, status: "done", pending_tool_use: null }, forecast, row.claim_token);
  if (!ok) return Response.json({ error: "busy" }, { status: 409 });
  return Response.json(forecast, { status: 200 });
}

function keyOf(p: Prepared): string {
  return `${p.run.id}:${p.questionId}:${p.toolUseId}`;
}

function isHttpUrl(u: unknown): u is string {
  return typeof u === "string" && unsafeFetchUrl(u) !== "invalid_url";
}

/** Pages with content, at most the billed count. Section 9: 1 credit per page that we serve. */
export function servedPageCount(pages: FetchedPage[], billed: number): number {
  return Math.min(billed, pages.filter((p) => !p.not_captured).length);
}
