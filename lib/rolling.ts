/**
 * Rolling backtest (docs/rolling.md). One frozen run per cutoff set, scored together.
 * Handlers take their ports as deps, so that tests need no database, no CREEM and no network.
 */
import { randomUUID } from "node:crypto";
import { isValidId } from "./guard";
import { invalidModel, parseModel } from "./models";
import { scoreRun } from "./score";
import type { Forecast, Question, Run } from "./types";

export const MAX_ROLLING_SETS = 10;

export interface RollingGroup {
  id: string;
  account_id: string;
  model: string;
  created_at: string;
  /** In request order. */
  runs: Array<{ run_id: string; set_id: string }>;
}

export interface RunProgress {
  run: Run;
  n_done: number;
  n_total: number;
}

export interface RollingDeps {
  authenticate(req: Request): Promise<{ id: string } | null>;
  questionSet(setId: string): Promise<Question[]>;
  /** One frozen run per call, via createRunFromSet. */
  createRun(accountId: string, setId: string, model: string): Promise<Run>;
  /** Inserts the group row with no runs. Called before any run is created. */
  createGroup(group: { id: string; account_id: string; model: string; created_at: string }): Promise<void>;
  /** Attaches one created run to the group. */
  addRun(rollingId: string, runId: string, setId: string, position: number): Promise<void>;
  getGroup(id: string): Promise<RollingGroup | null>;
  progress(runIds: string[]): Promise<RunProgress[]>;
  forecasts(runIds: string[]): Promise<Forecast[]>;
  listSets(): Promise<Array<{ set_id: string; as_of: string; count: number }>>;
}

const notFound = () => Response.json({ error: "not_found" }, { status: 404 });
const bad = (code: string) => Response.json({ error: "bad_request", code }, { status: 400 });
const unauthorized = () => Response.json({ error: "unauthorized", code: "bad_api_key" }, { status: 401 });

export async function postRolling(req: Request, deps: RollingDeps): Promise<Response> {
  const account = await deps.authenticate(req);
  if (!account) return unauthorized();
  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return bad("invalid_json");
  }
  if (!body || typeof body !== "object") return bad("invalid_json");
  if ("as_of" in body) return bad("as_of_not_allowed");
  const model = parseModel(body.model);
  if (model === null) return invalidModel();
  const sets = body.sets;
  if (!Array.isArray(sets) || sets.length === 0 || sets.length > MAX_ROLLING_SETS) return bad("invalid_sets");
  if (!sets.every((s) => typeof s === "string" && isValidId(s))) return bad("invalid_sets");
  const setIds = sets as string[];
  if (new Set(setIds).size !== setIds.length) return bad("duplicate_set");
  // Check every set before any run is created, so that a bad id leaves no partial group.
  for (const s of setIds) {
    let qs: Question[];
    try {
      qs = await deps.questionSet(s);
    } catch {
      return bad("unknown_set");
    }
    if (qs.length === 0) return bad("empty_set");
    if (qs.some((q) => q.as_of !== qs[0].as_of)) return Response.json({ error: "set_mixed_as_of" }, { status: 500 });
  }
  // Group row first, then each run is attached as it is created. A failure leaves a group that lists every run made so far.
  const id = `roll_${randomUUID()}`;
  await deps.createGroup({ id, account_id: account.id, model, created_at: new Date().toISOString() });
  const runIds: string[] = [];
  for (const [i, s] of setIds.entries()) {
    const run = await deps.createRun(account.id, s, model);
    await deps.addRun(id, run.id, s, i);
    runIds.push(run.id);
  }
  return Response.json({ rolling_id: id, run_ids: runIds }, { status: 201 });
}

export interface CutoffResult {
  set_id: string;
  run_id: string;
  as_of: string;
  status: "done" | "pending";
  n_done: number;
  n_total: number;
  contaminated: boolean;
  /** Null until every question of the run is done. */
  brier: number | null;
  brier_market: number | null;
  brier_agent_market_subset: number | null;
  n_market: number | null;
}

const mean = (xs: number[]): number | null => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);

/** Scores only runs with every question done. A pending run shows no score. */
export function buildRolling(group: RollingGroup, progress: RunProgress[], questionsBySet: Map<string, Question[]>, forecasts: Forecast[]) {
  const byRun = new Map(progress.map((p) => [p.run.id, p]));
  const cutoffs: CutoffResult[] = [];
  for (const { run_id, set_id } of group.runs) {
    const p = byRun.get(run_id);
    if (!p) continue;
    const done = p.n_total > 0 && p.n_done === p.n_total;
    const base = { set_id, run_id, as_of: p.run.as_of, n_done: p.n_done, n_total: p.n_total, contaminated: p.run.contaminated };
    if (!done) {
      cutoffs.push({ ...base, status: "pending", brier: null, brier_market: null, brier_agent_market_subset: null, n_market: null });
      continue;
    }
    const s = scoreRun(questionsBySet.get(set_id) ?? [], forecasts.filter((f) => f.run_id === run_id), {
      docs_served: 0, docs_leaked: 0, credits_spent: 0, keenable_cost_usd: "0",
    });
    cutoffs.push({
      ...base, status: "done", brier: s.brier_agent_all, brier_market: s.brier_market,
      brier_agent_market_subset: s.brier_agent_market_subset, n_market: s.n_market,
    });
  }
  const doneCuts = cutoffs.filter((c) => c.status === "done");
  // Contaminated cutoffs stay listed and flagged, but never enter the mean.
  const meanCuts = doneCuts.filter((c) => !c.contaminated);
  return {
    rolling_id: group.id,
    model: group.model,
    n_cutoffs: cutoffs.length,
    n_cutoffs_done: doneCuts.length,
    complete: cutoffs.length > 0 && doneCuts.length === cutoffs.length,
    contaminated: cutoffs.some((c) => c.contaminated),
    cutoffs,
    mean_excludes: doneCuts.length - meanCuts.length,
    mean: {
      brier: mean(meanCuts.map((c) => c.brier as number)),
      brier_market: mean(meanCuts.filter((c) => c.brier_market !== null).map((c) => c.brier_market as number)),
      brier_agent_market_subset: mean(meanCuts.filter((c) => c.brier_agent_market_subset !== null).map((c) => c.brier_agent_market_subset as number)),
    },
  };
}

export async function getRolling(req: Request, id: string, deps: RollingDeps): Promise<Response> {
  if (!isValidId(id)) return notFound();
  const account = await deps.authenticate(req);
  if (!account) return unauthorized();
  const group = await deps.getGroup(id);
  if (!group || group.account_id !== account.id) return notFound();
  const progress = await deps.progress(group.runs.map((r) => r.run_id));
  const doneIds = progress.filter((p) => p.n_total > 0 && p.n_done === p.n_total).map((p) => p.run.id);
  const forecasts = doneIds.length ? await deps.forecasts(doneIds) : [];
  const questionsBySet = new Map<string, Question[]>();
  for (const { set_id } of group.runs) {
    if (!questionsBySet.has(set_id)) questionsBySet.set(set_id, await deps.questionSet(set_id));
  }
  return Response.json(buildRolling(group, progress, questionsBySet, forecasts));
}

export async function getSets(deps: RollingDeps): Promise<Response> {
  const sets = await deps.listSets();
  sets.sort((a, b) => a.as_of.localeCompare(b.as_of) || a.set_id.localeCompare(b.set_id));
  return Response.json({ sets });
}
