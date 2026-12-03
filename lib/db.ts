/**
 * Postgres access (section 7). DATABASE_URL, pg package.
 * MoneyStore holds every SQL statement of the money path (section 9), so that tests can use a fake store.
 */
import { Pool, type PoolClient } from "pg";
import type { AccountRow, RunQuestionStatus, ToolCall, ToolCallState } from "./types";

let pool: Pool | null = null;

export function getPool(): Pool {
  if (!pool) {
    const url = process.env.DATABASE_URL;
    if (!url) throw new Error("DATABASE_URL is not set");
    pool = new Pool({ connectionString: url, max: 10 });
  }
  return pool;
}

/** Thin query helper. Always use $1 parameters, never string concatenation. */
export async function query<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<{ rows: T[]; rowCount: number }> {
  const res = await getPool().query(sql, params);
  return { rows: res.rows as T[], rowCount: res.rowCount ?? 0 };
}

/** Run fn in one transaction. */
export async function tx<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    const out = await fn(client);
    await client.query("COMMIT");
    return out;
  } catch (e) {
    await client.query("ROLLBACK");
    throw e;
  } finally {
    client.release();
  }
}

/** Storage that the money path needs. Credits are integers. */
export interface MoneyStore {
  getAccount(accountId: string): Promise<AccountRow | null>;
  getAccountByKeyHash(apiKeyHash: string): Promise<AccountRow | null>;
  /** Section 9 step 2: one atomic statement. False means insufficient balance. */
  reserveBalance(accountId: string, credits: number): Promise<boolean>;
  addBalance(accountId: string, credits: number): Promise<void>;
  setBalance(accountId: string, credits: number): Promise<void>;
  getToolCall(id: string): Promise<ToolCall | null>;
  /** False when a row with this id exists. */
  insertToolCall(row: ToolCall): Promise<boolean>;
  updateToolCall(id: string, patch: { state: ToolCallState; result?: unknown; keenable_cost_usd?: string | null }): Promise<void>;
  deleteToolCall(id: string): Promise<void>;
  /** Rows in state reserved or debited for runs of this account. */
  listOpenToolCalls(accountId: string): Promise<ToolCall[]>;
  setQuestionStatus(runId: string, questionId: string, status: RunQuestionStatus): Promise<void>;
  isEventProcessed(eventId: string): Promise<boolean>;
  upsertEvent(eventId: string, orderId: string | null): Promise<void>;
  markEventProcessed(eventId: string): Promise<void>;
  /** Insert or read the grant row of an order. Returns granted_at. */
  claimGrant(orderId: string, credits: number): Promise<{ granted_at: string | null }>;
  markGranted(orderId: string): Promise<void>;
}

const TOOL_CALL_COLS = "id, run_id, question_id, kind, credits, keenable_cost_usd::text AS keenable_cost_usd, state, result";

export const pgStore: MoneyStore = {
  async getAccount(id) {
    const r = await query<AccountRow>("SELECT * FROM accounts WHERE id = $1", [id]);
    return r.rows[0] ?? null;
  },
  async getAccountByKeyHash(h) {
    const r = await query<AccountRow>("SELECT * FROM accounts WHERE api_key_hash = $1", [h]);
    return r.rows[0] ?? null;
  },
  async reserveBalance(id, n) {
    const r = await query("UPDATE accounts SET balance_cached = balance_cached - $2 WHERE id = $1 AND balance_cached >= $2", [id, n]);
    return r.rowCount === 1;
  },
  async addBalance(id, n) {
    await query("UPDATE accounts SET balance_cached = balance_cached + $2 WHERE id = $1", [id, n]);
  },
  async setBalance(id, n) {
    await query("UPDATE accounts SET balance_cached = $2 WHERE id = $1", [id, n]);
  },
  async getToolCall(id) {
    const r = await query<ToolCall>(`SELECT ${TOOL_CALL_COLS} FROM tool_calls WHERE id = $1`, [id]);
    return r.rows[0] ?? null;
  },
  async insertToolCall(t) {
    const r = await query(
      `INSERT INTO tool_calls (id, run_id, question_id, kind, credits, keenable_cost_usd, state, result)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8) ON CONFLICT (id) DO NOTHING`,
      [t.id, t.run_id, t.question_id, t.kind, t.credits, t.keenable_cost_usd, t.state, JSON.stringify(t.result)],
    );
    return r.rowCount === 1;
  },
  async updateToolCall(id, p) {
    const sets = ["state = $2"];
    const params: unknown[] = [id, p.state];
    if (p.result !== undefined) {
      params.push(JSON.stringify(p.result));
      sets.push(`result = $${params.length}`);
    }
    if (p.keenable_cost_usd !== undefined) {
      params.push(p.keenable_cost_usd);
      sets.push(`keenable_cost_usd = $${params.length}`);
    }
    await query(`UPDATE tool_calls SET ${sets.join(", ")} WHERE id = $1`, params);
  },
  async deleteToolCall(id) {
    await query("DELETE FROM tool_calls WHERE id = $1", [id]);
  },
  async listOpenToolCalls(accountId) {
    const r = await query<ToolCall>(
      `SELECT t.id, t.run_id, t.question_id, t.kind, t.credits, t.keenable_cost_usd::text AS keenable_cost_usd, t.state, t.result
       FROM tool_calls t JOIN runs r ON r.id = t.run_id
       WHERE r.account_id = $1 AND t.state IN ('reserved', 'debited')`,
      [accountId],
    );
    return r.rows;
  },
  async setQuestionStatus(runId, qid, status) {
    await query("UPDATE run_questions SET status = $3 WHERE run_id = $1 AND question_id = $2", [runId, qid, status]);
  },
  async isEventProcessed(eventId) {
    const r = await query("SELECT 1 FROM webhook_events WHERE event_id = $1 AND processed_at IS NOT NULL", [eventId]);
    return r.rowCount > 0;
  },
  async upsertEvent(eventId, orderId) {
    await query(
      `INSERT INTO webhook_events (event_id, order_id, processed_at) VALUES ($1, $2, NULL)
       ON CONFLICT (event_id) DO UPDATE SET order_id = EXCLUDED.order_id`,
      [eventId, orderId],
    );
  },
  async markEventProcessed(eventId) {
    await query("UPDATE webhook_events SET processed_at = now() WHERE event_id = $1", [eventId]);
  },
  async claimGrant(orderId, credits) {
    await query("INSERT INTO credit_grants (order_id, credits) VALUES ($1, $2) ON CONFLICT (order_id) DO NOTHING", [orderId, credits]);
    const r = await query<{ granted_at: string | null }>("SELECT granted_at FROM credit_grants WHERE order_id = $1", [orderId]);
    return { granted_at: r.rows[0]?.granted_at ?? null };
  },
  async markGranted(orderId) {
    await query("UPDATE credit_grants SET granted_at = now() WHERE order_id = $1", [orderId]);
  },
};
