/**
 * Postgres adapters for the runner (sections 7, 8 and 10): RunnerDb, the replay store and the run queries of the API.
 * Questions come from data/questions/{set_id}.jsonl, not from the database.
 */
import { randomUUID } from "node:crypto";
import { query, tx } from "./db";
import { loadQuestionSet } from "./questions";
import type { ReplayStore } from "./replay";
import type { StoredDocument } from "./audit";
import type { RunnerDb, RunnerRunQuestion } from "./runner";
import type { Forecast, Question, ReplayStoreRow, Run, ServedDocument } from "./types";

const RUN_COLS = `id, account_id, set_id, to_char(as_of AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS as_of, mode, model, status, contaminated`;
const RQ_COLS = "run_id, question_id, status, transcript, pending_tool_use, usage, claim_token";
const FORECAST_COLS = "run_id, question_id, probability, rationale, model_cost_usd::text AS model_cost_usd";

/**
 * Insert each served_documents row on its own. A row that fails is counted and logged once per call,
 * and the other rows are still stored, so one bad document never drops the docs_served count of a call.
 */
export async function saveEach(rows: StoredDocument[], insert: (d: StoredDocument) => Promise<unknown>): Promise<{ saved: number; failed: number }> {
  let saved = 0;
  let failed = 0;
  let first = "";
  for (const d of rows) {
    try {
      await insert(d);
      saved++;
    } catch (e) {
      failed++;
      if (!first) first = e instanceof Error ? e.message : "error";
    }
  }
  if (failed > 0) {
    console.error(`served_documents write: ${failed} of ${rows.length} rows failed (${rows[0]!.tool_call_id}): ${first}`);
  }
  return { saved, failed };
}

const sets = new Map<string, Promise<Question[]>>();

/** Question set from disk, kept in memory. A failed load is not kept. */
export function questionSet(setId: string): Promise<Question[]> {
  let p = sets.get(setId);
  if (!p) {
    p = loadQuestionSet(setId);
    sets.set(setId, p);
    p.catch(() => sets.delete(setId));
  }
  return p;
}

export async function getRunRow(runId: string): Promise<Run | null> {
  const r = await query<Run>(`SELECT ${RUN_COLS} FROM runs WHERE id = $1`, [runId]);
  return r.rows[0] ?? null;
}

function rqParams(row: RunnerRunQuestion, token: string): unknown[] {
  return [
    row.run_id,
    row.question_id,
    row.status,
    JSON.stringify(row.transcript),
    row.pending_tool_use === null ? null : JSON.stringify(row.pending_tool_use),
    JSON.stringify(row.usage ?? { input_tokens: 0, output_tokens: 0 }),
    token,
  ];
}

export const pgRunnerDb: RunnerDb = {
  getRun: getRunRow,
  async getQuestion(setId, questionId) {
    return (await questionSet(setId)).find((q) => q.id === questionId) ?? null;
  },
  async getRunQuestion(runId, questionId) {
    const r = await query<RunnerRunQuestion>(`SELECT ${RQ_COLS} FROM run_questions WHERE run_id = $1 AND question_id = $2`, [runId, questionId]);
    return r.rows[0] ?? null;
  },
  async claimRunQuestion(runId, questionId, leaseMs) {
    const r = await query<RunnerRunQuestion>(
      `UPDATE run_questions SET status = 'running', claimed_at = now(), claim_token = $4
       WHERE run_id = $1 AND question_id = $2
         AND (status IN ('queued', 'paused_payment', 'error')
              OR (status = 'running' AND (claimed_at IS NULL OR claimed_at < now() - $3::int * interval '1 millisecond')))
       RETURNING ${RQ_COLS}`,
      [runId, questionId, leaseMs, randomUUID()],
    );
    return r.rows[0] ?? null;
  },
  async saveRunQuestion(row, token) {
    const r = await query(
      `UPDATE run_questions SET status = $3, transcript = $4, pending_tool_use = $5, usage = $6,
         claimed_at = CASE WHEN $3 = 'running' THEN now() ELSE NULL END
       WHERE run_id = $1 AND question_id = $2 AND claim_token = $7`,
      rqParams(row, token),
    );
    return r.rowCount === 1;
  },
  async finishRunQuestion(row, f, token) {
    return tx(async (c) => {
      const r = await c.query(
        `UPDATE run_questions SET status = $3, transcript = $4, pending_tool_use = $5, usage = $6, claimed_at = NULL
         WHERE run_id = $1 AND question_id = $2 AND claim_token = $7`,
        rqParams(row, token),
      );
      if (r.rowCount !== 1) return false;
      await c.query(
        `INSERT INTO forecasts (run_id, question_id, probability, rationale, model_cost_usd) VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (run_id, question_id) DO UPDATE SET probability = $3, rationale = $4, model_cost_usd = $5`,
        [f.run_id, f.question_id, f.probability, f.rationale, f.model_cost_usd],
      );
      return true;
    });
  },
  async getForecast(runId, questionId) {
    const r = await query<Forecast>(`SELECT ${FORECAST_COLS} FROM forecasts WHERE run_id = $1 AND question_id = $2`, [runId, questionId]);
    return r.rows[0] ?? null;
  },
  async saveServedDocuments(rows) {
    await saveEach(rows, (d) =>
      query(
        `INSERT INTO served_documents (run_id, question_id, tool_call_id, url, acquired_at, published_at, leaked)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [d.run_id, d.question_id, d.tool_call_id, d.url, d.acquired_at || null, d.published_at || null, d.leaked],
      ),
    );
  },
};

/** Replay store in Postgres. seq is set in SQL, so that two server instances do not collide on the passed value. */
export const pgReplayStore: ReplayStore = {
  async append(row) {
    await query(
      `INSERT INTO replay_store (run_id, seq, source, request, response)
       VALUES ($1, (SELECT COALESCE(MAX(seq), 0) + 1 FROM replay_store WHERE run_id = $1), $2, $3, $4)`,
      [row.run_id, row.source, JSON.stringify(row.request ?? null), JSON.stringify(row.response ?? null)],
    );
  },
  async list(runId) {
    const r = await query<ReplayStoreRow>("SELECT run_id, seq, source, request, response FROM replay_store WHERE run_id = $1 ORDER BY seq", [runId]);
    return r.rows;
  },
};

/** Section 10: POST /v1/runs. One transaction: the run row and one queued row per question. */
export async function insertRun(run: Run, questionIds: string[]): Promise<void> {
  await tx(async (c) => {
    await c.query(
      `INSERT INTO runs (id, account_id, set_id, as_of, mode, model, status, contaminated) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [run.id, run.account_id, run.set_id, run.as_of, run.mode, run.model, run.status, run.contaminated],
    );
    for (const qid of questionIds) {
      await c.query(`INSERT INTO run_questions (run_id, question_id, status) VALUES ($1, $2, 'queued')`, [run.id, qid]);
    }
  });
}

export interface RunData {
  questions: Array<{ question_id: string; status: RunnerRunQuestion["status"]; transcript: unknown[] }>;
  forecasts: Forecast[];
  served: Array<Pick<ServedDocument, "question_id" | "url" | "leaked">>;
  credits_spent: number;
  keenable_cost_usd: string;
  /** True when any served document came from the query_time fallback (gate G1). */
  degraded?: boolean;
}

/** Everything GET /v1/runs/{id} needs, in four queries. */
export async function loadRunData(runId: string): Promise<RunData> {
  const [qs, fs, sd, money, deg] = await Promise.all([
    query<RunData["questions"][number]>("SELECT question_id, status, transcript FROM run_questions WHERE run_id = $1", [runId]),
    query<Forecast>(`SELECT ${FORECAST_COLS} FROM forecasts WHERE run_id = $1`, [runId]),
    query<RunData["served"][number]>("SELECT question_id, url, leaked FROM served_documents WHERE run_id = $1", [runId]),
    query<{ credits: string; cost: string }>(
      `SELECT COALESCE(SUM(credits), 0)::text AS credits, COALESCE(SUM(keenable_cost_usd), 0)::numeric(12, 6)::text AS cost
       FROM tool_calls WHERE run_id = $1 AND state = 'settled'`,
      [runId],
    ),
    query<{ n: string }>(
      "SELECT count(*)::text AS n FROM replay_store WHERE run_id = $1 AND source = 'keenable' AND response->>'source' = 'query_time'",
      [runId],
    ),
  ]);
  return {
    degraded: Number.parseInt(deg.rows[0]?.n ?? "0", 10) > 0,
    questions: qs.rows,
    forecasts: fs.rows,
    served: sd.rows,
    credits_spent: Number.parseInt(money.rows[0]?.credits ?? "0", 10),
    keenable_cost_usd: money.rows[0]?.cost ?? "0.000000",
  };
}
