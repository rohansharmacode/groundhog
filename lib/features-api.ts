/**
 * API v2 (docs/api-v2.md): model allow-list, leaderboard, leak detector, public keys, shareable report.
 * Handlers take their ports as deps, so that tests need no database, no CREEM and no network.
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { DEFAULT_RUNNER_MODEL, STUB_MODEL_ID } from "./anthropic-model";
import { hashApiKey } from "./auth";
import { parseCredits } from "./creem";
import { isValidId } from "./guard";
import type { RunData } from "./runner-db";
import { buildRunView } from "./run-view";
import { scoreRun } from "./score";
import type { AccountRow, Forecast, Question, Run } from "./types";

/* ---------- A. Model allow-list ---------- */

export const ALLOWED_MODELS = ["claude-haiku-5-5", "claude-sonnet-5-5", "claude-opus-5-5"] as const;

export function isAllowedModel(m: unknown): m is (typeof ALLOWED_MODELS)[number] {
  return typeof m === "string" && (ALLOWED_MODELS as readonly string[]).includes(m);
}

/** Model of a POST /v1/runs body. Absent: the default. Not in the allow-list: null. */
export function parseModel(v: unknown): string | null {
  if (v === undefined) return DEFAULT_RUNNER_MODEL;
  return isAllowedModel(v) ? v : null;
}

export function invalidModel(): Response {
  return Response.json({ error: "bad_request", code: "invalid_model", allowed: ALLOWED_MODELS }, { status: 400 });
}

/* ---------- Ports ---------- */

export type DoneRun = Run & { created_at: string };

/** One served_documents row with its tool call. */
export interface SourceRow {
  question_id: string;
  tool_call_id: string;
  kind: "search" | "fetch";
  url: string;
  acquired_at: string | null;
  published_at: string | null;
  leaked: boolean;
  /** tool_calls.result: {results:[...]} for search, {pages:[...]} for fetch. */
  result: unknown;
}

export interface FeatureDeps {
  authenticate(req: Request): Promise<{ id: string } | null>;
  getRun(runId: string): Promise<Run | null>;
  questionSet(setId: string): Promise<Question[]>;
  loadRunData(runId: string): Promise<RunData>;
  /** Runs on the set where every question is done (and at least one exists), model not stub. Newest first. */
  doneRuns(setId: string): Promise<DoneRun[]>;
  forecasts(runIds: string[]): Promise<Forecast[]>;
  sourceRows(runId: string): Promise<SourceRow[]>;
  /** question_id to transcript, for every question of the run. */
  transcripts(runId: string): Promise<Map<string, unknown[]>>;
}

const notFound = () => Response.json({ error: "not_found" }, { status: 404 });
const bad = (code: string) => Response.json({ error: "bad_request", code }, { status: 400 });
const unauthorized = () => Response.json({ error: "unauthorized", code: "bad_api_key" }, { status: 401 });

async function loadSet(deps: FeatureDeps, setId: string | null): Promise<Question[] | Response> {
  if (!setId) return bad("missing_set");
  if (!isValidId(setId)) return bad("unknown_set");
  try {
    const qs = await deps.questionSet(setId);
    return qs.length ? qs : bad("unknown_set");
  } catch {
    return bad("unknown_set");
  }
}

/* ---------- A. Leaderboard ---------- */

export interface BoardEntry {
  run_id: string;
  brier: number;
  n: number;
  n_market: number;
  beat_market_count: number;
  brier_agent_market_subset: number | null;
  brier_market: number | null;
  finished_at: string;
}

export function buildLeaderboard(setId: string, questions: Question[], runs: DoneRun[], forecasts: Forecast[]) {
  const real = runs.filter((r) => r.set_id === setId && r.mode === "frozen" && isAllowedModel(r.model) && !r.contaminated);
  const byModel = new Map<string, BoardEntry[]>();
  for (const r of real) {
    const s = scoreRun(questions, forecasts.filter((f) => f.run_id === r.id), {
      docs_served: 0, docs_leaked: 0, credits_spent: 0, keenable_cost_usd: "0",
    });
    if (s.n_all === 0) continue;
    const e: BoardEntry = {
      run_id: r.id, brier: s.brier_agent_all, n: s.n_all, n_market: s.n_market, beat_market_count: s.beat_market_count,
      brier_agent_market_subset: s.brier_agent_market_subset, brier_market: s.brier_market, finished_at: r.created_at,
    };
    byModel.set(r.model, [...(byModel.get(r.model) ?? []), e]);
  }
  const models = [...byModel.entries()].map(([model, es]) => ({
    model,
    runs: es.length,
    best: es.reduce((a, b) => (b.brier < a.brier ? b : a)),
    // runs come newest first.
    latest: es[0],
  }));
  models.sort((a, b) => a.best.brier - b.best.brier || a.model.localeCompare(b.model));
  return { set_id: setId, models };
}

export async function getLeaderboard(req: Request, deps: FeatureDeps): Promise<Response> {
  const setId = new URL(req.url).searchParams.get("set");
  const qs = await loadSet(deps, setId);
  if (qs instanceof Response) return qs;
  const runs = await deps.doneRuns(setId!);
  const ids = runs.filter((r) => r.mode === "frozen" && isAllowedModel(r.model) && !r.contaminated).map((r) => r.id);
  const fs = ids.length ? await deps.forecasts(ids) : [];
  return Response.json(buildLeaderboard(setId!, qs, runs, fs));
}

/* ---------- B. Sources and leaks ---------- */

export interface SourceDoc {
  url: string;
  title: string | null;
  host: string | null;
  published_at: string | null;
  acquired_at: string | null;
  before_cutoff: boolean;
  leaked: boolean;
  dropped: boolean;
  kind: "search" | "fetch";
  query: string | null;
}

function hostOf(url: string): string | null {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return null;
  }
}

/** Date of a document: published_at, else acquired_at. True only when that date is at or before as_of. */
export function isBeforeCutoff(asOf: string, publishedAt: string | null, acquiredAt: string | null): boolean {
  const cut = Date.parse(asOf);
  let t = publishedAt ? Date.parse(publishedAt) : Number.NaN;
  if (Number.isNaN(t) && acquiredAt) t = Date.parse(acquiredAt);
  return !Number.isNaN(t) && !Number.isNaN(cut) && t <= cut;
}

function titleOf(result: unknown, kind: SourceRow["kind"], url: string): string | null {
  const r = result as { results?: Array<{ url?: string; title?: unknown }>; pages?: Array<{ url?: string; title?: unknown }> } | null;
  const list = (kind === "search" ? r?.results : r?.pages) ?? [];
  const hit = Array.isArray(list) ? list.find((x) => x?.url === url) : undefined;
  return typeof hit?.title === "string" && hit.title ? hit.title : null;
}

/** web_search query of the tool_use that made this tool call. Key: {run_id}:{question_id}:{tool_use_id}[:rN]. */
function queryOf(runId: string, row: SourceRow, transcript: unknown[] | undefined): string | null {
  if (row.kind !== "search" || !transcript) return null;
  const prefix = `${runId}:${row.question_id}:`;
  if (!row.tool_call_id.startsWith(prefix)) return null;
  const toolUseId = row.tool_call_id.slice(prefix.length).replace(/:r\d+$/, "");
  for (const m of transcript as Array<{ role?: string; content?: unknown }>) {
    if (m?.role !== "assistant" || !Array.isArray(m.content)) continue;
    for (const b of m.content as Array<{ type?: string; id?: string; name?: string; input?: { query?: unknown } }>) {
      if (b?.type === "tool_use" && b.id === toolUseId && b.name === "web_search" && typeof b.input?.query === "string") return b.input.query;
    }
  }
  return null;
}

export function buildSources(run: Pick<Run, "id" | "as_of" | "mode">, rows: SourceRow[], transcripts: Map<string, unknown[]>): Array<SourceDoc & { question_id: string }> {
  return rows.map((r) => ({
    question_id: r.question_id,
    url: r.url,
    title: titleOf(r.result, r.kind, r.url),
    host: hostOf(r.url),
    published_at: r.published_at,
    acquired_at: r.acquired_at,
    before_cutoff: isBeforeCutoff(run.as_of, r.published_at, r.acquired_at),
    leaked: r.leaked,
    dropped: run.mode === "frozen" && r.leaked,
    kind: r.kind,
    query: queryOf(run.id, r, transcripts.get(r.question_id)),
  }));
}

export async function getSources(req: Request, runId: string, qid: string, deps: FeatureDeps): Promise<Response> {
  if (!isValidId(runId) || !isValidId(qid)) return notFound();
  const account = await deps.authenticate(req);
  if (!account) return unauthorized();
  const run = await deps.getRun(runId);
  if (!run || run.account_id !== account.id) return notFound();
  const [rows, transcripts] = await Promise.all([deps.sourceRows(runId), deps.transcripts(runId)]);
  if (!transcripts.has(qid)) return notFound();
  const sources = buildSources(run, rows.filter((r) => r.question_id === qid), transcripts).map(({ question_id: _q, ...d }) => d);
  return Response.json({ run_id: run.id, question_id: qid, as_of: run.as_of, mode: run.mode, sources });
}

/** The pair of the most recent done live run with the latest done frozen run of the same model. */
export function pickLeakPair(runs: DoneRun[], setId: string, model: string | null): { frozen: DoneRun; live: DoneRun } | null {
  const real = runs.filter((r) => r.set_id === setId && r.model !== STUB_MODEL_ID && isAllowedModel(r.model) && (!model || r.model === model));
  for (const live of real.filter((r) => r.mode === "live")) {
    const frozen = real.find((r) => r.mode === "frozen" && r.model === live.model);
    if (frozen) return { frozen, live };
  }
  return null;
}

export async function getLeaks(req: Request, deps: FeatureDeps): Promise<Response> {
  const sp = new URL(req.url).searchParams;
  const setId = sp.get("set");
  const model = sp.get("model");
  if (model !== null && !isAllowedModel(model)) return invalidModel();
  const qs = await loadSet(deps, setId);
  if (qs instanceof Response) return qs;
  const pair = pickLeakPair(await deps.doneRuns(setId!), setId!, model);
  if (!pair) return Response.json({ set_id: setId, ready: false, questions: [] });

  const [fRows, lRows, fT, lT] = await Promise.all([
    deps.sourceRows(pair.frozen.id), deps.sourceRows(pair.live.id), deps.transcripts(pair.frozen.id), deps.transcripts(pair.live.id),
  ]);
  const frozen = buildSources(pair.frozen, fRows, fT);
  const live = buildSources(pair.live, lRows, lT);
  const totals = { frozen_docs: 0, frozen_post_cutoff: 0, live_docs: 0, live_post_cutoff: 0 };
  const questions = qs
    .filter((q) => fT.has(q.id) && lT.has(q.id))
    .map((q) => {
      const f = frozen.filter((d) => d.question_id === q.id);
      const l = live.filter((d) => d.question_id === q.id);
      const leaks = new Map<string, { doc: SourceDoc; times_served: number }>();
      for (const d of l.filter((x) => !x.before_cutoff)) {
        const e = leaks.get(d.url);
        if (e) e.times_served++;
        else leaks.set(d.url, { doc: d, times_served: 1 });
      }
      const dateOf = (d: SourceDoc) => Date.parse(d.published_at ?? d.acquired_at ?? "") || 0;
      const top = [...leaks.values()]
        .sort((a, b) => b.times_served - a.times_served || dateOf(b.doc) - dateOf(a.doc) || a.doc.url.localeCompare(b.doc.url))
        .slice(0, 3)
        .map(({ doc, times_served }) => ({
          url: doc.url, title: doc.title, host: doc.host, published_at: doc.published_at, acquired_at: doc.acquired_at, times_served,
        }));
      const row = {
        question_id: q.id,
        text: q.text,
        frozen_docs: f.length,
        frozen_post_cutoff: f.filter((d) => !d.before_cutoff).length,
        live_docs: l.length,
        live_post_cutoff: l.filter((d) => !d.before_cutoff).length,
        top_live_leaks: top,
      };
      totals.frozen_docs += row.frozen_docs;
      totals.frozen_post_cutoff += row.frozen_post_cutoff;
      totals.live_docs += row.live_docs;
      totals.live_post_cutoff += row.live_post_cutoff;
      return row;
    });
  return Response.json({
    set_id: setId, ready: true, model: pair.live.model, frozen_run_id: pair.frozen.id, live_run_id: pair.live.id,
    as_of: pair.frozen.as_of, questions, totals,
  });
}

/* ---------- C. Public API keys ---------- */

export const FREE_CREDITS = 20;
export const KEY_LIMIT_PER_HOUR = 5;
const HOUR_MS = 3_600_000;

export interface KeyCreem {
  createCustomer(email: string, externalId: string): Promise<{ id: string }>;
  createCreditAccount(customerId: string, name: string): Promise<{ id: string }>;
  credit(accountId: string, amount: string, description: string, idempotencyKey: string): Promise<unknown>;
  balance(accountId: string): Promise<string>;
}

export interface KeyDeps {
  /** Records one attempt for ipHash. False when limit attempts already exist in the window. Atomic per ipHash. */
  rateLimit(ipHash: string, limit: number, windowMs: number): Promise<boolean>;
  /** Throws when CREEM is not configured. */
  creem(): KeyCreem;
  insertAccount(row: AccountRow): Promise<void>;
}

/** Client IP: first x-forwarded-for entry (set by the platform proxy), else x-real-ip. */
export function clientIp(req: Request): string {
  const xff = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  return xff || req.headers.get("x-real-ip")?.trim() || "unknown";
}

export function ipHash(ip: string): string {
  return createHash("sha256").update(`groundhog-keys:${ip}`, "utf8").digest("hex");
}

export async function postKeys(req: Request, deps: KeyDeps): Promise<Response> {
  if (!(await deps.rateLimit(ipHash(clientIp(req)), KEY_LIMIT_PER_HOUR, HOUR_MS))) {
    return Response.json(
      { error: "rate_limited", code: "too_many_keys", retry_after_s: HOUR_MS / 1000 },
      { status: 429, headers: { "retry-after": String(HOUR_MS / 1000) } },
    );
  }
  const accountId = `acc_${randomUUID()}`;
  const apiKey = `gh_${randomBytes(24).toString("hex")}`;
  let row: AccountRow;
  try {
    const creem = deps.creem();
    const customer = await creem.createCustomer(`${accountId}@groundhog.invalid`, accountId);
    const ca = await creem.createCreditAccount(customer.id, `groundhog ${accountId}`);
    await creem.credit(ca.id, String(FREE_CREDITS), "free test credits", `seed:${accountId}`);
    const balance = parseCredits(await creem.balance(ca.id));
    row = { id: accountId, creem_customer_id: customer.id, creem_credit_account_id: ca.id, balance_cached: balance, api_key_hash: hashApiKey(apiKey) };
  } catch (e) {
    console.error("POST /v1/keys: CREEM failed:", e instanceof Error ? e.name : "error");
    return Response.json({ error: "unavailable", code: "creem_unavailable" }, { status: 503 });
  }
  await deps.insertAccount(row);
  return Response.json(
    { api_key: apiKey, account_id: accountId, credit_account_id: row.creem_credit_account_id, balance: String(row.balance_cached) },
    { status: 201, headers: { "cache-control": "no-store" } },
  );
}

/* ---------- D. Shareable report ---------- */

export const PUBLIC_RUN_ID_RE = /^run_[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export async function getPublicRun(runId: string, deps: FeatureDeps): Promise<Response> {
  if (!isValidId(runId) || !PUBLIC_RUN_ID_RE.test(runId)) return notFound();
  const run = await deps.getRun(runId);
  if (!run) return notFound();
  const [questions, data] = await Promise.all([deps.questionSet(run.set_id), deps.loadRunData(runId)]);
  const view = buildRunView(run, questions, data);
  const { account_id: _a, ...publicRun } = view.run;
  return Response.json({ ...view, run: publicRun }, { headers: { "cache-control": "no-store" } });
}
