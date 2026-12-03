/** Postgres ports of lib/features-api.ts (docs/api-v2.md). Always $1 parameters. */
import { accountFromRequest } from "./auth";
import { CreemClient } from "./creem";
import { pgStore, query, tx } from "./db";
import type { DoneRun, FeatureDeps, KeyDeps, SourceRow } from "./features-api";
import { getRunRow, loadRunData, questionSet } from "./runner-db";
import type { Forecast } from "./types";

const UTC = (col: string) => `to_char(${col} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')`;

export const pgFeatureDeps: FeatureDeps = {
  authenticate: (req) => accountFromRequest(req, pgStore),
  getRun: getRunRow,
  async getRunByShareId(shareId) {
    const r = await query<{ id: string }>("SELECT id FROM runs WHERE share_id = $1", [shareId]);
    return r.rows[0] ? getRunRow(r.rows[0].id) : null;
  },
  async shareRun(runId, accountId, newShareId) {
    // Idempotent: COALESCE keeps an existing share_id. The account check is in the same statement.
    const r = await query<{ share_id: string }>(
      "UPDATE runs SET share_id = COALESCE(share_id, $3) WHERE id = $1 AND account_id = $2 RETURNING share_id",
      [runId, accountId, newShareId],
    );
    return r.rows[0]?.share_id ?? null;
  },
  questionSet,
  loadRunData,
  async doneRuns(setId) {
    const r = await query<DoneRun>(
      `SELECT id, account_id, set_id, ${UTC("as_of")} AS as_of, mode, model, status, contaminated, ${UTC("created_at")} AS created_at, share_id
       FROM runs r
       WHERE set_id = $1 AND model <> 'stub'
         AND EXISTS (SELECT 1 FROM run_questions q WHERE q.run_id = r.id)
         AND NOT EXISTS (SELECT 1 FROM run_questions q WHERE q.run_id = r.id AND q.status <> 'done')
       ORDER BY r.created_at DESC, r.id`,
      [setId],
    );
    return r.rows;
  },
  async forecasts(runIds) {
    const r = await query<Forecast>(
      "SELECT run_id, question_id, probability, rationale, model_cost_usd::text AS model_cost_usd FROM forecasts WHERE run_id = ANY($1::text[])",
      [runIds],
    );
    return r.rows;
  },
  async creditsByRun(runIds) {
    const r = await query<{ run_id: string; credits: string }>(
      "SELECT run_id, COALESCE(SUM(credits), 0)::text AS credits FROM tool_calls WHERE run_id = ANY($1::text[]) AND state = 'settled' GROUP BY run_id",
      [runIds],
    );
    return new Map(r.rows.map((x) => [x.run_id, Number.parseInt(x.credits, 10)]));
  },
  async sourceRows(runId) {
    const r = await query<SourceRow>(
      `SELECT s.question_id, s.tool_call_id, t.kind, s.url, ${UTC("s.acquired_at")} AS acquired_at,
              ${UTC("s.published_at")} AS published_at, s.leaked, t.result
       FROM served_documents s JOIN tool_calls t ON t.id = s.tool_call_id
       WHERE s.run_id = $1
       ORDER BY t.created_at, s.tool_call_id, s.url`,
      [runId],
    );
    return r.rows;
  },
  async transcripts(runId) {
    const r = await query<{ question_id: string; transcript: unknown[] }>("SELECT question_id, transcript FROM run_questions WHERE run_id = $1", [runId]);
    return new Map(r.rows.map((x) => [x.question_id, x.transcript ?? []]));
  },
};

export const pgKeyDeps: KeyDeps = {
  rateLimit(ipHash, limit, windowMs) {
    return tx(async (c) => {
      // One lock per IP hash: two parallel requests cannot both pass at limit - 1.
      await c.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`keys:${ipHash}`]);
      const n = await c.query<{ n: number }>(
        "SELECT count(*)::int AS n FROM key_requests WHERE ip_hash = $1 AND created_at > now() - $2::int * interval '1 millisecond'",
        [ipHash, windowMs],
      );
      if ((n.rows[0]?.n ?? 0) >= limit) return false;
      await c.query("INSERT INTO key_requests (ip_hash) VALUES ($1)", [ipHash]);
      return true;
    });
  },
  creem: () => new CreemClient(),
  async setBalance(accountId, credits) {
    await query("UPDATE accounts SET balance_cached = $2 WHERE id = $1", [accountId, credits]);
  },
  async insertAccount(a) {
    await query(
      "INSERT INTO accounts (id, creem_customer_id, creem_credit_account_id, balance_cached, api_key_hash) VALUES ($1, $2, $3, $4, $5)",
      [a.id, a.creem_customer_id, a.creem_credit_account_id, a.balance_cached, a.api_key_hash],
    );
  },
};
