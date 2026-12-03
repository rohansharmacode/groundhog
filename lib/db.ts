/**
 * Postgres access (section 7). DATABASE_URL, pg package.
 * MoneyStore holds every SQL statement of the money path (section 9), so that tests can use a fake store.
 */
import { Pool, type PoolClient } from "pg";
import { CREEM_TIMEOUT_MS } from "./creem";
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
  /**
   * Set balance_cached from the CREEM balance. Never below zero.
   * Subtract only rows still reserved and older than DEBIT_TIMEOUT_MS. Such a row is not debited in CREEM,
   * and recovery adds its credits back later, so the CREEM balance counts them once too many.
   * A younger reserved row can have a debit in flight that CREEM already applied. It is not subtracted:
   * a balance a little too high is safe, because the CREEM debit refuses an overdraw (section 9 step 4).
   */
  setBalance(accountId: string, credits: number): Promise<void>;
  getToolCall(id: string): Promise<ToolCall | null>;
  /**
   * False when a row with this id exists. claimToken is the question lease of the request. When it is set,
   * the row is inserted only while run_questions holds the same claim_token, and the row keeps the token.
   */
  insertToolCall(row: ToolCall, claimToken?: string | null): Promise<boolean>;
  /**
   * Change the row only when it is in state from. When claimToken is not undefined, the row must also hold
   * that token. False when no row changed: another request owns or recovered the row.
   */
  updateToolCall(
    id: string,
    from: ToolCallState,
    patch: { state: ToolCallState; result?: unknown; keenable_cost_usd?: string | null },
    claimToken?: string | null,
  ): Promise<boolean>;
  /**
   * One transaction: a reserved row is deleted or a debited row becomes reversed, and its credits go back to
   * the account. Only when the row is in state from (and holds claimToken when it is not undefined).
   * False when no row changed, and then nothing is added back. So two recoveries never both add credits back.
   */
  refundToolCall(id: string, accountId: string, from: "reserved" | "debited", claimToken?: string | null): Promise<boolean>;
  /**
   * One transaction: a debited row becomes settled with credits = patch.credits (not more than the row holds),
   * and the difference goes back to the account. Only when the row is debited (and holds claimToken when it is
   * not undefined). False when no row changed, and then nothing is added back.
   */
  settleToolCall(
    id: string,
    accountId: string,
    patch: { result: unknown; keenable_cost_usd: string | null; credits: number },
    claimToken?: string | null,
  ): Promise<boolean>;
  /**
   * Rows in state reserved or debited for runs of this account.
   * Skips rows of questions still in flight: status running with claimed_at inside the lease.
   */
  listOpenToolCalls(accountId: string): Promise<OpenToolCall[]>;
  /** Rows in state reserved or debited of one question, in flight or not. */
  listOpenToolCallsOfQuestion(runId: string, questionId: string): Promise<OpenToolCall[]>;
  /** True when a row in state reversed holds this CREEM transaction id. */
  isReversedTransaction(transactionId: string): Promise<boolean>;
  /** Never changes a question in status running: the runner that holds the lease sets its own status. */
  setQuestionStatus(runId: string, questionId: string, status: RunQuestionStatus): Promise<void>;
  isEventProcessed(eventId: string): Promise<boolean>;
  upsertEvent(eventId: string, orderId: string | null): Promise<void>;
  markEventProcessed(eventId: string): Promise<void>;
  /** Insert or read the grant row of an order. Returns granted_at. */
  claimGrant(orderId: string, credits: number): Promise<{ granted_at: string | null }>;
  markGranted(orderId: string): Promise<void>;
}

/** Same value as LEASE_MS in lib/runner.ts. */
const LEASE_MS = 5 * 60 * 1000;

/** A reserved row older than this has no CREEM debit in flight. See setBalance. */
export const DEBIT_TIMEOUT_MS = CREEM_TIMEOUT_MS;

/** question_id of a bring-your-own tool call that names no question (lib/byo-api.ts). */
export const BYO_QUESTION_ID = "_byo";
/** Every bring-your-own tool_use_id starts with byo_, so the key {run_id}:{question_id}:byo_... holds this. */
export const BYO_KEY_MARK = ":byo_";

/**
 * A bring-your-own call has no question lease. Recovery at run start must not touch it while it can still be
 * in flight, so a BYO row younger than LEASE_MS is skipped. Same rule as the SQL in listOpenToolCalls.
 */
export function isFreshByoCall(id: string, questionId: string, createdAtMs: number, nowMs: number): boolean {
  const byo = questionId === BYO_QUESTION_ID || id.includes(BYO_KEY_MARK);
  return byo && nowMs - createdAtMs < LEASE_MS;
}

/** An open row with its lease token, so that recovery changes the row only while it holds the same token. */
export type OpenToolCall = ToolCall & { claim_token: string | null };

const TOOL_CALL_COLS ="id, run_id, question_id, kind, credits, keenable_cost_usd::text AS keenable_cost_usd, state, result";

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
    await query(
      `UPDATE accounts SET balance_cached = GREATEST(0, $2 - COALESCE((
         SELECT SUM(t.credits) FROM tool_calls t JOIN runs r ON r.id = t.run_id
         WHERE r.account_id = $1 AND t.state = 'reserved'
           AND t.created_at < now() - $3::int * interval '1 millisecond'), 0))
       WHERE id = $1`,
      [id, n, DEBIT_TIMEOUT_MS],
    );
  },
  async getToolCall(id) {
    const r = await query<ToolCall>(`SELECT ${TOOL_CALL_COLS} FROM tool_calls WHERE id = $1`, [id]);
    return r.rows[0] ?? null;
  },
  async insertToolCall(t, token) {
    const r = await query(
      `INSERT INTO tool_calls (id, run_id, question_id, kind, credits, keenable_cost_usd, state, result, claim_token)
       SELECT $1, $2, $3, $4, $5, $6, $7, $8, $9::text
       WHERE $9::text IS NULL OR EXISTS (
         SELECT 1 FROM run_questions WHERE run_id = $2 AND question_id = $3 AND claim_token = $9::text)
       ON CONFLICT (id) DO NOTHING`,
      [t.id, t.run_id, t.question_id, t.kind, t.credits, t.keenable_cost_usd, t.state, JSON.stringify(t.result), token ?? null],
    );
    return r.rowCount === 1;
  },
  async updateToolCall(id, from, p, token) {
    const sets = ["state = $3"];
    const params: unknown[] = [id, from, p.state];
    if (p.result !== undefined) {
      params.push(JSON.stringify(p.result));
      sets.push(`result = $${params.length}`);
    }
    if (p.keenable_cost_usd !== undefined) {
      params.push(p.keenable_cost_usd);
      sets.push(`keenable_cost_usd = $${params.length}`);
    }
    let where = "id = $1 AND state = $2";
    if (token !== undefined) {
      params.push(token);
      where += ` AND claim_token IS NOT DISTINCT FROM $${params.length}::text`;
    }
    const r = await query(`UPDATE tool_calls SET ${sets.join(", ")} WHERE ${where}`, params);
    return r.rowCount === 1;
  },
  async refundToolCall(id, accountId, from, token) {
    return tx(async (c) => {
      const fence = token !== undefined ? " AND claim_token IS NOT DISTINCT FROM $2::text" : "";
      const params: unknown[] = token !== undefined ? [id, token] : [id];
      const r =
        from === "reserved"
          ? await c.query(`DELETE FROM tool_calls WHERE id = $1 AND state = 'reserved'${fence} RETURNING credits`, params)
          : await c.query(`UPDATE tool_calls SET state = 'reversed' WHERE id = $1 AND state = 'debited'${fence} RETURNING credits`, params);
      if (r.rowCount !== 1) return false;
      await c.query("UPDATE accounts SET balance_cached = balance_cached + $2 WHERE id = $1", [accountId, r.rows[0].credits]);
      return true;
    });
  },
  async settleToolCall(id, accountId, p, token) {
    return tx(async (c) => {
      const params: unknown[] = [id, JSON.stringify(p.result), p.keenable_cost_usd, p.credits];
      let fence = "";
      if (token !== undefined) {
        params.push(token);
        fence = ` AND t.claim_token IS NOT DISTINCT FROM $${params.length}::text`;
      }
      // The subquery reads the old credits under a row lock, so the add back uses the value that was replaced.
      const r = await c.query(
        `UPDATE tool_calls t SET state = 'settled', result = $2, keenable_cost_usd = $3, credits = $4
         FROM (SELECT id, credits AS old FROM tool_calls WHERE id = $1 FOR UPDATE) o
         WHERE t.id = o.id AND t.state = 'debited' AND $4 <= o.old${fence} RETURNING o.old - $4 AS back`,
        params,
      );
      if (r.rowCount !== 1) return false;
      const back = Number(r.rows[0].back);
      if (back > 0) await c.query("UPDATE accounts SET balance_cached = balance_cached + $2 WHERE id = $1", [accountId, back]);
      return true;
    });
  },
  async listOpenToolCalls(accountId) {
    const r = await query<OpenToolCall>(
      `SELECT t.id, t.run_id, t.question_id, t.kind, t.credits, t.keenable_cost_usd::text AS keenable_cost_usd, t.state, t.result, t.claim_token
       FROM tool_calls t JOIN runs r ON r.id = t.run_id
       LEFT JOIN run_questions q ON q.run_id = t.run_id AND q.question_id = t.question_id
       WHERE r.account_id = $1 AND t.state IN ('reserved', 'debited')
         AND NOT (q.status = 'running' AND q.claimed_at IS NOT NULL AND q.claimed_at > now() - $2::int * interval '1 millisecond')
         AND NOT ((t.question_id = $3 OR strpos(t.id, $4) > 0) AND t.created_at > now() - $2::int * interval '1 millisecond')`,
      [accountId, LEASE_MS, BYO_QUESTION_ID, BYO_KEY_MARK],
    );
    return r.rows;
  },
  async listOpenToolCallsOfQuestion(runId, questionId) {
    const r = await query<OpenToolCall>(
      `SELECT ${TOOL_CALL_COLS}, claim_token FROM tool_calls WHERE run_id = $1 AND question_id = $2 AND state IN ('reserved', 'debited')`,
      [runId, questionId],
    );
    return r.rows;
  },
  async isReversedTransaction(transactionId) {
    const r = await query("SELECT 1 FROM tool_calls WHERE state = 'reversed' AND result->>'creem_transaction_id' = $1 LIMIT 1", [transactionId]);
    return r.rowCount > 0;
  },
  async setQuestionStatus(runId, qid, status) {
    await query("UPDATE run_questions SET status = $3 WHERE run_id = $1 AND question_id = $2 AND status NOT IN ('running', 'done')", [runId, qid, status]);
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
