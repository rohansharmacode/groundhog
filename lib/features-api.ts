/**
 * API v2 (docs/api-v2.md): leaderboard, sources, leak detector, public keys, opt-in shared reports.
 * Handlers take their ports as deps, so that tests need no database, no CREEM and no network.
 * Public routes never return a run id, an account id, a key or a search query.
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { QuestionView, RunView } from "../app/lib/api";
import { STUB_MODEL_ID } from "./anthropic-model";
import { hashApiKey } from "./auth";
import { parseCredits } from "./creem";
import { isValidId } from "./guard";
import { invalidModel, isAllowedModel } from "./models";
import type { RunData } from "./runner-db";
import { buildRunView } from "./run-view";
import { brier, scoreRun } from "./score";
import type { AccountRow, Forecast, Question, Run } from "./types";

export { ALLOWED_MODELS, invalidModel, isAllowedModel, parseModel } from "./models";

/* ---------- Ports ---------- */

/** A run with every question done. share_id is null until the owner shares the run. */
export type DoneRun = Run & { created_at: string; share_id: string | null };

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
  /** The run shared under this share_id. Null when no run has it. */
  getRunByShareId(shareId: string): Promise<Run | null>;
  /**
   * Set runs.share_id to newShareId only when it is null, and only for a run of accountId.
   * Returns the stored share_id (the old one when the run was already shared), or null when the run is not the account's.
   */
  shareRun(runId: string, accountId: string, newShareId: string): Promise<string | null>;
  questionSet(setId: string): Promise<Question[]>;
  loadRunData(runId: string): Promise<RunData>;
  /** Runs on the set where every question is done (and at least one exists), model not stub. Newest first. */
  doneRuns(setId: string): Promise<DoneRun[]>;
  forecasts(runIds: string[]): Promise<Forecast[]>;
  /** Settled credits per run id (sum of tool_calls.credits). A run with no calls may be missing. */
  creditsByRun(runIds: string[]): Promise<Map<string, number>>;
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
  /** Null unless the owner shared the run. Never a run id. */
  share_id: string | null;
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
      share_id: r.share_id ?? null, brier: s.brier_agent_all, n: s.n_all, n_market: s.n_market, beat_market_count: s.beat_market_count,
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

/* ---------- A2. Analytics: calibration and cost-vs-accuracy frontier ---------- */

export const CALIBRATION_BINS = 10;

export interface CalibrationBin {
  /** 0 to 9. Bin i holds probabilities from i/10 up to (i+1)/10. The last bin includes 1. */
  bin: number;
  lo: number;
  hi: number;
  count: number;
  /** Null when count is 0. */
  mean_forecast: number | null;
  /** Share of outcomes that were 1. Null when count is 0. */
  observed_frequency: number | null;
}

export interface FrontierEntry {
  model: string;
  runs: number;
  questions: number;
  mean_brier: number;
  mean_credits_per_run: number;
  mean_credits_per_question: number;
  pareto: boolean;
}

/** Ten bins of (probability, outcome) pairs. Empty bins stay in the list with null means. */
export function calibrationBins(pairs: { p: number; outcome: 0 | 1 }[]): CalibrationBin[] {
  const acc = Array.from({ length: CALIBRATION_BINS }, () => ({ n: 0, sumP: 0, sumO: 0 }));
  for (const x of pairs) {
    const i = Math.min(CALIBRATION_BINS - 1, Math.max(0, Math.floor(x.p * CALIBRATION_BINS)));
    acc[i].n++;
    acc[i].sumP += x.p;
    acc[i].sumO += x.outcome;
  }
  return acc.map((a, i) => ({
    bin: i,
    lo: i / CALIBRATION_BINS,
    hi: (i + 1) / CALIBRATION_BINS,
    count: a.n,
    mean_forecast: a.n ? a.sumP / a.n : null,
    observed_frequency: a.n ? a.sumO / a.n : null,
  }));
}

/** A model is on the frontier when no other model is at least as good on both axes and better on one. */
export function markPareto<T extends { mean_brier: number; mean_credits_per_run: number }>(rows: T[]): (T & { pareto: boolean })[] {
  return rows.map((a) => ({
    ...a,
    pareto: !rows.some(
      (b) =>
        b !== a &&
        b.mean_brier <= a.mean_brier &&
        b.mean_credits_per_run <= a.mean_credits_per_run &&
        (b.mean_brier < a.mean_brier || b.mean_credits_per_run < a.mean_credits_per_run),
    ),
  }));
}

/** Inputs are done runs. This filters again: frozen, allowed model, not contaminated, not stub. Output has no run id. */
export function buildAnalytics(
  setId: string, questions: Question[], runs: DoneRun[], forecasts: Forecast[], credits: Map<string, number>,
) {
  const real = runs.filter(
    (r) => r.set_id === setId && r.status !== "error" && r.mode === "frozen" && r.model !== STUB_MODEL_ID && isAllowedModel(r.model) && !r.contaminated,
  );
  const qById = new Map(questions.map((q) => [q.id, q]));
  const pairsByModel = new Map<string, { p: number; outcome: 0 | 1 }[]>();
  const statsByModel = new Map<string, { runs: number; questions: number; brierSum: number; credits: number }>();
  const marketSeen = new Map<string, { p: number; outcome: 0 | 1 }>();
  for (const r of real) {
    const pairs: { p: number; outcome: 0 | 1 }[] = [];
    for (const f of forecasts) {
      if (f.run_id !== r.id) continue;
      const q = qById.get(f.question_id);
      if (!q) continue;
      pairs.push({ p: f.probability, outcome: q.outcome });
      if (q.market_prob_at_as_of !== null) marketSeen.set(q.id, { p: q.market_prob_at_as_of, outcome: q.outcome });
    }
    if (pairs.length === 0) continue;
    pairsByModel.set(r.model, [...(pairsByModel.get(r.model) ?? []), ...pairs]);
    const st = statsByModel.get(r.model) ?? { runs: 0, questions: 0, brierSum: 0, credits: 0 };
    st.runs++;
    st.questions += pairs.length;
    st.brierSum += brier(pairs);
    st.credits += credits.get(r.id) ?? 0;
    statsByModel.set(r.model, st);
  }
  const models = [...pairsByModel.keys()].sort();
  const calibration = {
    models: models.map((model) => ({ model, bins: calibrationBins(pairsByModel.get(model)!) })),
    market: marketSeen.size ? calibrationBins([...marketSeen.values()]) : [],
  };
  const frontier = markPareto(
    models.map((model) => {
      const st = statsByModel.get(model)!;
      return {
        model,
        runs: st.runs,
        questions: st.questions,
        mean_brier: st.brierSum / st.runs,
        mean_credits_per_run: st.credits / st.runs,
        mean_credits_per_question: st.questions ? st.credits / st.questions : 0,
      };
    }),
  ).sort((a, b) => a.mean_credits_per_run - b.mean_credits_per_run || a.mean_brier - b.mean_brier || a.model.localeCompare(b.model));
  return { set_id: setId, calibration, frontier };
}

/** GET /v1/analytics?set=<id>. Public read, no key. */
export async function getAnalytics(req: Request, deps: FeatureDeps): Promise<Response> {
  const setId = new URL(req.url).searchParams.get("set");
  const qs = await loadSet(deps, setId);
  if (qs instanceof Response) return qs;
  const runs = await deps.doneRuns(setId!);
  const ids = runs.filter((r) => r.mode === "frozen" && isAllowedModel(r.model) && !r.contaminated).map((r) => r.id);
  const [fs, credits] = ids.length ? await Promise.all([deps.forecasts(ids), deps.creditsByRun(ids)]) : [[], new Map<string, number>()];
  return Response.json(buildAnalytics(setId!, qs, runs, fs, credits));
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

/** Owner only. The run must belong to the key's account; else 404. */
async function ownRun(req: Request, runId: string, deps: FeatureDeps): Promise<Run | Response> {
  if (!isValidId(runId)) return notFound();
  const account = await deps.authenticate(req);
  if (!account) return unauthorized();
  const run = await deps.getRun(runId);
  if (!run || run.account_id !== account.id) return notFound();
  return run;
}

export async function getSources(req: Request, runId: string, qid: string, deps: FeatureDeps): Promise<Response> {
  if (!isValidId(qid)) return notFound();
  const run = await ownRun(req, runId, deps);
  if (run instanceof Response) return run;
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

  const [fRows, lRows, fT, lT, fcs] = await Promise.all([
    deps.sourceRows(pair.frozen.id), deps.sourceRows(pair.live.id), deps.transcripts(pair.frozen.id), deps.transcripts(pair.live.id),
    deps.forecasts([pair.frozen.id, pair.live.id]),
  ]);
  const noAudit = { docs_served: 0, docs_leaked: 0, credits_spent: 0, keenable_cost_usd: "0" };
  const fF = fcs.filter((f) => f.run_id === pair.frozen.id);
  const lF = fcs.filter((f) => f.run_id === pair.live.id);
  const fS = scoreRun(qs, fF, noAudit);
  const lS = scoreRun(qs, lF, noAudit);
  const pOf = (fs: Forecast[], id: string) => fs.find((f) => f.question_id === id)?.probability ?? null;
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
        outcome: q.outcome,
        market_prob: q.market_prob_at_as_of,
        frozen_prob: pOf(fF, q.id),
        live_prob: pOf(lF, q.id),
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
    set_id: setId, ready: true, model: pair.live.model,
    frozen_share_id: pair.frozen.share_id ?? null, live_share_id: pair.live.share_id ?? null,
    as_of: pair.frozen.as_of, frozen_run_id: pair.frozen.id, live_run_id: pair.live.id,
    frozen_brier: fS.n_all ? fS.brier_agent_all : null,
    live_brier: lS.n_all ? lS.brier_agent_all : null,
    // Market Brier over the questions that have a market price and a frozen forecast.
    market_brier: fS.brier_market,
    n_scored: fS.n_all,
    questions, totals,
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
  setBalance(accountId: string, credits: number): Promise<void>;
}

/** Client IP: first x-forwarded-for entry (set by the platform proxy), else x-real-ip. */
export function clientIp(req: Request): string {
  const xff = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  return xff || req.headers.get("x-real-ip")?.trim() || "unknown";
}

export function ipHash(ip: string): string {
  return createHash("sha256").update(`groundhog-keys:${ip}`, "utf8").digest("hex");
}

/**
 * Order: customer and credit account (unfunded), then the local account row with balance 0, then the CREEM grant.
 * So every funded credit account has a local row and a key that the caller holds. A failed grant still returns the key
 * with seeded false; run start sets balance_cached from the CREEM balance (section 9 step 8).
 */
export async function postKeys(req: Request, deps: KeyDeps): Promise<Response> {
  if (!(await deps.rateLimit(ipHash(clientIp(req)), KEY_LIMIT_PER_HOUR, HOUR_MS))) {
    return Response.json(
      { error: "rate_limited", code: "too_many_keys", retry_after_s: HOUR_MS / 1000 },
      { status: 429, headers: { "retry-after": String(HOUR_MS / 1000) } },
    );
  }
  const accountId = `acc_${randomUUID()}`;
  const apiKey = `gh_${randomBytes(24).toString("hex")}`;
  let creem: KeyCreem;
  let row: AccountRow;
  try {
    creem = deps.creem();
    const customer = await creem.createCustomer(`${accountId}@groundhog.invalid`, accountId);
    const ca = await creem.createCreditAccount(customer.id, `groundhog ${accountId}`);
    row = { id: accountId, creem_customer_id: customer.id, creem_credit_account_id: ca.id, balance_cached: 0, api_key_hash: hashApiKey(apiKey) };
  } catch (e) {
    console.error("POST /v1/keys: CREEM failed:", e instanceof Error ? e.name : "error");
    return Response.json({ error: "unavailable", code: "creem_unavailable" }, { status: 503 });
  }
  await deps.insertAccount(row);

  let seeded = false;
  let balance = 0;
  try {
    await creem.credit(row.creem_credit_account_id!, String(FREE_CREDITS), "free test credits", `seed:${accountId}`);
    seeded = true;
    // A new account starts at 0, so after the grant the balance is FREE_CREDITS when CREEM cannot be read.
    try {
      balance = parseCredits(await creem.balance(row.creem_credit_account_id!));
    } catch {
      balance = FREE_CREDITS;
    }
    await deps.setBalance(accountId, balance);
  } catch (e) {
    console.error("POST /v1/keys: seed grant failed:", e instanceof Error ? e.name : "error");
  }
  return Response.json(
    { api_key: apiKey, account_id: accountId, credit_account_id: row.creem_credit_account_id, balance: String(balance), seeded },
    { status: 201, headers: { "cache-control": "no-store" } },
  );
}

/* ---------- D. Opt-in shared reports ---------- */

/** 128 random bits, hex. Never derived from the run id. */
export const SHARE_ID_RE = /^shr_[0-9a-f]{32}$/;

export function newShareId(): string {
  return `shr_${randomBytes(16).toString("hex")}`;
}

/** POST /v1/runs/{id}/share. Owner key only. Idempotent: a shared run keeps its share_id. */
export async function postShare(req: Request, runId: string, deps: FeatureDeps): Promise<Response> {
  const run = await ownRun(req, runId, deps);
  if (run instanceof Response) return run;
  const shareId = await deps.shareRun(run.id, run.account_id, newShareId());
  if (!shareId) return notFound();
  return Response.json({ share_id: shareId, path: `/v1/public/reports/${shareId}` });
}

export type PublicQuestionView = Omit<QuestionView, "queries">;
export type PublicRunView = Omit<RunView, "run" | "questions"> & {
  run: Omit<Run, "id" | "account_id"> & { share_id: string };
  questions: PublicQuestionView[];
};

/** buildRunView minus run id, account id and search queries. Outcome and score stay hidden until every question is done. */
export function toPublicView(view: RunView, shareId: string): PublicRunView {
  const { id: _id, account_id: _a, ...run } = view.run;
  return { ...view, run: { ...run, share_id: shareId }, questions: view.questions.map(({ queries: _q, ...q }) => q) };
}

/** GET /v1/public/reports/{share_id}. No key. Takes a share_id only, never a run id. */
export async function getPublicReport(shareId: string, deps: FeatureDeps): Promise<Response> {
  if (!SHARE_ID_RE.test(shareId)) return notFound();
  const run = await deps.getRunByShareId(shareId);
  if (!run) return notFound();
  const [questions, data] = await Promise.all([deps.questionSet(run.set_id), deps.loadRunData(run.id)]);
  return Response.json(toPublicView(buildRunView(run, questions, data), shareId), { headers: { "cache-control": "no-store" } });
}
