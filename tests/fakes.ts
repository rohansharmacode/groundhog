/** Fake db and fake CREEM for the money tests. No network. Shapes come from fixtures/creem-*.json. */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { CreemError, type CreemLedger, type CreemTransaction } from "../lib/creem";
import { DEBIT_TIMEOUT_MS, isFreshByoCall, type MoneyStore } from "../lib/db";
import type { AccountRow, RunQuestionStatus, ToolCall } from "../lib/types";

export function fixture<T = unknown>(name: string): T {
  return JSON.parse(readFileSync(join(__dirname, "..", "fixtures", name), "utf8")) as T;
}

const tick = () => new Promise<void>((r) => setTimeout(r, 0));

export class FakeStore implements MoneyStore {
  accounts = new Map<string, AccountRow>();
  toolCalls = new Map<string, ToolCall>();
  questionStatus = new Map<string, RunQuestionStatus>();
  events = new Map<string, { order_id: string | null; processed_at: string | null }>();
  grants = new Map<string, { credits: number; granted_at: string | null }>();
  runAccount = new Map<string, string>();

  async getAccount(id: string) {
    await tick();
    const a = this.accounts.get(id);
    return a ? { ...a } : null;
  }
  async getAccountByKeyHash(h: string) {
    return [...this.accounts.values()].find((a) => a.api_key_hash === h) ?? null;
  }
  /** Same effect as the single UPDATE ... WHERE balance_cached >= n: check and write with no await between. */
  async reserveBalance(id: string, n: number) {
    await tick();
    const a = this.accounts.get(id);
    if (!a || a.balance_cached < n) return false;
    a.balance_cached -= n;
    return true;
  }
  async addBalance(id: string, n: number) {
    await tick();
    this.accounts.get(id)!.balance_cached += n;
  }
  /** Insert time of rows made by insertToolCall. A row set directly in a test counts as old. */
  createdAt = new Map<string, number>();
  /** Token of the row (tool_calls.claim_token). */
  tokens = new Map<string, string | null>();
  /** The lease check of insertToolCall: does run_questions hold this token? Default: yes. */
  leaseHolds: (runId: string, questionId: string, token: string) => boolean = () => true;
  async setBalance(id: string, n: number) {
    const old = (t: ToolCall) => Date.now() - (this.createdAt.get(t.id) ?? 0) > DEBIT_TIMEOUT_MS;
    const reserved = [...this.toolCalls.values()]
      .filter((t) => this.runAccount.get(t.run_id) === id && t.state === "reserved" && old(t))
      .reduce((a, t) => a + t.credits, 0);
    this.accounts.get(id)!.balance_cached = Math.max(0, n - reserved);
  }
  async getToolCall(id: string) {
    await tick();
    const t = this.toolCalls.get(id);
    return t ? { ...t } : null;
  }
  async insertToolCall(row: ToolCall, token?: string | null) {
    await tick();
    if (this.toolCalls.has(row.id)) return false;
    if (token && !this.leaseHolds(row.run_id, row.question_id, token)) return false;
    this.toolCalls.set(row.id, { ...row });
    this.createdAt.set(row.id, Date.now());
    this.tokens.set(row.id, token ?? null);
    return true;
  }
  /** Same effect as UPDATE ... WHERE id AND state = from AND claim_token: check and write with no await between. */
  private owns(id: string, from: ToolCall["state"], token: string | null | undefined): ToolCall | null {
    const t = this.toolCalls.get(id);
    if (!t || t.state !== from) return null;
    if (token !== undefined && (this.tokens.get(id) ?? null) !== token) return null;
    return t;
  }
  async updateToolCall(
    id: string,
    from: ToolCall["state"],
    p: { state: ToolCall["state"]; result?: unknown; keenable_cost_usd?: string | null },
    token?: string | null,
  ) {
    await tick();
    const t = this.owns(id, from, token);
    if (!t) return false;
    t.state = p.state;
    if (p.result !== undefined) t.result = p.result;
    if (p.keenable_cost_usd !== undefined) t.keenable_cost_usd = p.keenable_cost_usd;
    return true;
  }
  /** One transaction in SQL: the row change and the add back happen with no await between. */
  async refundToolCall(id: string, accountId: string, from: "reserved" | "debited", token?: string | null) {
    await tick();
    const t = this.owns(id, from, token);
    if (!t) return false;
    if (from === "reserved") this.toolCalls.delete(id);
    else t.state = "reversed";
    this.accounts.get(accountId)!.balance_cached += t.credits;
    return true;
  }
  /** One transaction in SQL: settle with fewer credits and add the difference back, with no await between. */
  async settleToolCall(
    id: string,
    accountId: string,
    p: { result: unknown; keenable_cost_usd: string | null; credits: number },
    token?: string | null,
  ) {
    await tick();
    const t = this.owns(id, "debited", token);
    if (!t || p.credits > t.credits) return false;
    this.accounts.get(accountId)!.balance_cached += t.credits - p.credits;
    Object.assign(t, { state: "settled", result: p.result, keenable_cost_usd: p.keenable_cost_usd, credits: p.credits });
    return true;
  }
  /** Questions in flight (running with a live lease). Their rows are skipped. */
  inFlight = new Set<string>();
  private withToken(t: ToolCall) {
    return { ...t, claim_token: this.tokens.get(t.id) ?? null };
  }
  async listOpenToolCalls(accountId: string) {
    return [...this.toolCalls.values()].filter(
      (t) => this.runAccount.get(t.run_id) === accountId && (t.state === "reserved" || t.state === "debited") && !this.inFlight.has(`${t.run_id}:${t.question_id}`) &&
        !isFreshByoCall(t.id, t.question_id, this.createdAt.get(t.id) ?? 0, Date.now()),
    ).map((t) => this.withToken(t));
  }
  async listOpenToolCallsOfQuestion(runId: string, questionId: string) {
    return [...this.toolCalls.values()]
      .filter((t) => t.run_id === runId && t.question_id === questionId && (t.state === "reserved" || t.state === "debited"))
      .map((t) => this.withToken(t));
  }
  async isReversedTransaction(transactionId: string) {
    return [...this.toolCalls.values()].some(
      (t) => t.state === "reversed" && (t.result as { creem_transaction_id?: string } | null)?.creem_transaction_id === transactionId,
    );
  }
  async setQuestionStatus(runId: string, qid: string, status: RunQuestionStatus) {
    const cur = this.questionStatus.get(`${runId}:${qid}`);
    if (cur === "running" || cur === "done") return;
    this.questionStatus.set(`${runId}:${qid}`, status);
  }
  async isEventProcessed(id: string) {
    return !!this.events.get(id)?.processed_at;
  }
  async upsertEvent(id: string, orderId: string | null) {
    const e = this.events.get(id);
    this.events.set(id, { order_id: orderId, processed_at: e?.processed_at ?? null });
  }
  async markEventProcessed(id: string) {
    this.events.get(id)!.processed_at = new Date().toISOString();
  }
  async claimGrant(orderId: string, credits: number) {
    if (!this.grants.has(orderId)) this.grants.set(orderId, { credits, granted_at: null });
    return { granted_at: this.grants.get(orderId)!.granted_at };
  }
  async markGranted(orderId: string) {
    this.grants.get(orderId)!.granted_at = new Date().toISOString();
  }
}

/** Fake CREEM ledger. Integer balances, string amounts, idempotency on keys, reversal idempotent per transaction. */
export class FakeCreem implements CreemLedger {
  balances = new Map<string, number>();
  byKey = new Map<string, CreemTransaction>();
  txs = new Map<string, { account: string; side: "credit" | "debit"; amount: number; reversed?: CreemTransaction }>();
  debitCalls: string[] = [];
  creditCalls: string[] = [];
  reverseCalls: string[] = [];
  /** "timeout": fails before the debit applies. "applied_timeout": the debit applies, then the call times out. */
  failNextDebit: "timeout" | "applied_timeout" | null = null;
  failNextCredit = false;
  private seq = 0;

  private tx(account: string, side: "credit" | "debit", amount: string, key: string, reversalOf: string | null = null): CreemTransaction {
    const shape = fixture<CreemTransaction>(side === "credit" ? "creem-credit.json" : "creem-debit.json");
    const id = `cct_fake${++this.seq}`;
    const t: CreemTransaction = { ...shape, id, idempotency_key: key, reversal_of: reversalOf, entries: [{ side, amount }] };
    this.byKey.set(key, t);
    return t;
  }

  async credit(account: string, amount: string, _ref: string, key: string) {
    await tick();
    this.creditCalls.push(key);
    if (this.failNextCredit) {
      this.failNextCredit = false;
      throw new CreemError(500, "internal_error", "fake failure");
    }
    const prev = this.byKey.get(key);
    if (prev) return prev;
    const t = this.tx(account, "credit", amount, key);
    this.balances.set(account, (this.balances.get(account) ?? 0) + Number(amount));
    this.txs.set(t.id, { account, side: "credit", amount: Number(amount) });
    return t;
  }

  async debit(account: string, amount: string, _ref: string, key: string) {
    await tick();
    this.debitCalls.push(key);
    const failMode = this.failNextDebit;
    this.failNextDebit = null;
    if (failMode === "timeout") throw new Error("timeout");
    const prev = this.byKey.get(key);
    if (prev) return prev;
    const bal = this.balances.get(account) ?? 0;
    if (bal < Number(amount)) {
      const body = fixture<{ error: { code: string; message: string } }>("creem-debit100.json");
      throw new CreemError(422, body.error.code, body.error.message);
    }
    const t = this.tx(account, "debit", amount, key);
    this.balances.set(account, bal - Number(amount));
    this.txs.set(t.id, { account, side: "debit", amount: Number(amount) });
    if (failMode === "applied_timeout") throw new Error("timeout");
    return t;
  }

  async reverse(account: string, transactionId: string, key: string) {
    await tick();
    this.reverseCalls.push(key);
    const orig = this.txs.get(transactionId);
    if (!orig) throw new CreemError(404, "not_found", "no transaction");
    if (orig.reversed) return orig.reversed;
    const t = this.tx(account, orig.side === "debit" ? "credit" : "debit", String(orig.amount), key, transactionId);
    orig.reversed = t;
    const delta = orig.side === "debit" ? orig.amount : -orig.amount;
    this.balances.set(account, (this.balances.get(account) ?? 0) + delta);
    return t;
  }

  async balance(account: string) {
    const shape = fixture<{ balance: string }>("creem-bal.json");
    return { ...shape, balance: String(this.balances.get(account) ?? 0) }.balance;
  }
}
