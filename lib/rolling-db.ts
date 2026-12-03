/** Postgres and disk ports of lib/rolling.ts (docs/rolling.md). Always $1 parameters. */
import { readdir } from "node:fs/promises";
import path from "node:path";
import { accountFromRequest } from "./auth";
import { pgStore, query, tx } from "./db";
import { createRunFromSet } from "./run-create";
import type { RollingDeps, RunProgress } from "./rolling";
import { getRunRow, questionSet } from "./runner-db";
import type { Forecast } from "./types";

export const pgRollingDeps: RollingDeps = {
  authenticate: (req) => accountFromRequest(req, pgStore),
  questionSet,
  async createRun(accountId, setId, model) {
    return (await createRunFromSet(accountId, setId, "frozen", model)).run;
  },
  async saveGroup(g) {
    await tx(async (c) => {
      await c.query("INSERT INTO rolling_groups (id, account_id, model, created_at) VALUES ($1, $2, $3, $4)", [g.id, g.account_id, g.model, g.created_at]);
      for (const [i, r] of g.runs.entries()) {
        await c.query("INSERT INTO rolling_runs (rolling_id, run_id, set_id, position) VALUES ($1, $2, $3, $4)", [g.id, r.run_id, r.set_id, i]);
      }
    });
  },
  async getGroup(id) {
    const g = await query<{ id: string; account_id: string; model: string; created_at: string }>(
      `SELECT id, account_id, model, to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS created_at FROM rolling_groups WHERE id = $1`,
      [id],
    );
    if (!g.rows[0]) return null;
    const r = await query<{ run_id: string; set_id: string }>("SELECT run_id, set_id FROM rolling_runs WHERE rolling_id = $1 ORDER BY position", [id]);
    return { ...g.rows[0], runs: r.rows };
  },
  async progress(runIds) {
    const out: RunProgress[] = [];
    for (const id of runIds) {
      const run = await getRunRow(id);
      if (!run) continue;
      const c = await query<{ n_done: string; n_total: string }>(
        "SELECT count(*) FILTER (WHERE status = 'done') AS n_done, count(*) AS n_total FROM run_questions WHERE run_id = $1",
        [id],
      );
      out.push({ run, n_done: Number(c.rows[0].n_done), n_total: Number(c.rows[0].n_total) });
    }
    return out;
  },
  async forecasts(runIds) {
    const r = await query<Forecast>(
      "SELECT run_id, question_id, probability, rationale, model_cost_usd::text AS model_cost_usd FROM forecasts WHERE run_id = ANY($1::text[])",
      [runIds],
    );
    return r.rows;
  },
  async listSets() {
    const files = (await readdir(path.join(process.cwd(), "data/questions"))).filter((f) => f.endsWith(".jsonl"));
    const out: Array<{ set_id: string; as_of: string; count: number }> = [];
    for (const f of files) {
      const setId = f.slice(0, -".jsonl".length);
      const qs = await questionSet(setId);
      if (qs.length) out.push({ set_id: setId, as_of: qs[0].as_of, count: qs.length });
    }
    return out;
  },
};
