/**
 * Owns section 9: reserve, debit, call, settle or reverse.
 * Credits are integers. Amounts sent to CREEM are strings. Money from Keenable is a decimal string.
 */
import { appUrl } from "./app-url";
import { CreemClient, CreemError, PACKS, createCheckout, parseCredits, type CreemLedger } from "./creem";
import { pgStore, type MoneyStore, type OpenToolCall } from "./db";
import type { CreditPack, Decimal, PaymentRequired, ToolCall, ToolCallKind } from "./types";

export interface MeterDeps {
  store: MoneyStore;
  creem: CreemLedger;
  /** URL for the 402 body. */
  checkoutUrl(accountId: string, runId: string): Promise<string>;
}

export interface MeterRequest {
  accountId: string;
  runId: string;
  questionId: string;
  toolUseId: string;
  kind: ToolCallKind;
  /** Integer credits, from creditsFor(). */
  credits: number;
  /**
   * The question lease of the runner (run_questions.claim_token). The row is inserted only while the lease
   * holds, and every later change of the row needs the same token. So a request that lost its lease
   * cannot settle or add back a row that a new lease holder recovered.
   */
  claimToken?: string | null;
}

export interface ErrorBody {
  error: string;
  code: string;
  retryable: boolean;
}

export type MeterOutcome<T> =
  | { ok: true; status: 200; result: T; credits_charged: number; tool_call_id: string; replayed: boolean }
  | { ok: false; status: 402; body: PaymentRequired }
  | { ok: false; status: 409 | 502 | 503; body: ErrorBody };

/**
 * The billable call. Throw when it fails as a whole. cost_usd is usage.cost.amount_decimal.
 * credits_used: the integer credits that the result is worth, 0 to req.credits. Default req.credits.
 * A fetch sets it to the pages it served, so a page we could not serve costs nothing.
 */
export type BillableCall<T> = () => Promise<{ result: T; cost_usd: Decimal | null; credits_used?: number }>;

/** Most attempts per tool call: key, key:r2 ... key:r5. */
export const MAX_ATTEMPTS = 5;

/** Billable unit: 1 credit per search, 1 credit per page requested in a fetch. */
export function creditsFor(kind: ToolCallKind, urlCount = 0): number {
  if (kind === "search") return 1;
  if (!Number.isInteger(urlCount) || urlCount < 1) throw new Error("fetch needs at least one URL");
  return urlCount;
}

/** Section 9 step 1. */
export function idempotencyKey(runId: string, questionId: string, toolUseId: string): string {
  return `${runId}:${questionId}:${toolUseId}`;
}

function attemptKey(base: string, attempt: number): string {
  return attempt === 1 ? base : `${base}:r${attempt}`;
}

function fail(status: 409 | 502 | 503, code: string, retryable = true): MeterOutcome<never> {
  return { ok: false, status, body: { error: status === 409 ? "conflict" : "retryable_error", code, retryable } };
}

const PUBLIC_PACKS: CreditPack[] = PACKS.map(({ id, credits, price_usd }) => ({ id, credits, price_usd }));

async function paymentRequired(deps: MeterDeps, req: MeterRequest, balance?: number): Promise<MeterOutcome<never>> {
  await deps.store.setQuestionStatus(req.runId, req.questionId, "paused_payment");
  const bal = balance ?? (await deps.store.getAccount(req.accountId))?.balance_cached ?? 0;
  let checkout_url: string;
  try {
    checkout_url = await deps.checkoutUrl(req.accountId, req.runId);
  } catch {
    checkout_url = `${appUrl()}/`;
  }
  return {
    ok: false,
    status: 402,
    body: { error: "payment_required", code: "insufficient_credits", balance: String(Math.max(0, bal)), required: String(req.credits), checkout_url, packs: PUBLIC_PACKS },
  };
}

function replay<T>(row: ToolCall): MeterOutcome<T> {
  return { ok: true, status: 200, result: row.result as T, credits_charged: 0, tool_call_id: row.id, replayed: true };
}

/** Section 9 steps 1 to 7 for one billable call. */
export async function meteredCall<T>(deps: MeterDeps, req: MeterRequest, call: BillableCall<T>): Promise<MeterOutcome<T>> {
  const { store, creem } = deps;
  if (!Number.isInteger(req.credits) || req.credits < 1) throw new Error("credits must be a positive integer");
  const base = idempotencyKey(req.runId, req.questionId, req.toolUseId);

  // Step 7 and the retry chain: a reversed attempt moves on to key:r2, key:r3.
  let key: string | null = null;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    const k = attemptKey(base, attempt);
    const row = await store.getToolCall(k);
    if (!row) {
      key = k;
      break;
    }
    if (row.state === "settled") return replay(row);
    if (row.state !== "reversed") return fail(409, "in_progress");
  }
  if (!key) return fail(409, "too_many_attempts", false);

  const account = await store.getAccount(req.accountId);
  if (!account?.creem_credit_account_id) return fail(503, "no_credit_account", false);
  const creemAccount = account.creem_credit_account_id;
  const token = req.claimToken ?? null;

  // Step 2: reserve, one atomic statement. On a miss, read the CREEM balance once: credits added outside the
  // webhook or the confirm route are then seen. Then try the reserve once more.
  if (!(await store.reserveBalance(req.accountId, req.credits))) {
    let refreshed = false;
    try {
      const bal = parseCredits(await creem.balance(creemAccount));
      // Only raise the cache. A CREEM balance at or below it has nothing new, and an in-flight debit can make it low.
      if (bal > account.balance_cached && bal >= req.credits) {
        await store.setBalance(req.accountId, bal);
        refreshed = true;
      }
    } catch {
      /* answer from the cache */
    }
    if (!refreshed || !(await store.reserveBalance(req.accountId, req.credits))) return paymentRequired(deps, req);
  }

  // Step 4: insert the row as reserved. A conflict means the same key is in flight.
  const inserted = await store.insertToolCall({
    id: key,
    run_id: req.runId,
    question_id: req.questionId,
    kind: req.kind,
    credits: req.credits,
    keenable_cost_usd: null,
    state: "reserved",
    result: null,
  }, token);
  if (!inserted) {
    await store.addBalance(req.accountId, req.credits);
    const row = await store.getToolCall(key);
    if (row?.state === "settled") return replay(row);
    return fail(409, "in_progress");
  }

  let transactionId: string;
  try {
    const tx = await creem.debit(creemAccount, String(req.credits), key, key);
    transactionId = tx.id;
  } catch (e) {
    // False means a recovery already deleted the row and added the credits back.
    await store.refundToolCall(key, req.accountId, "reserved", token);
    if (e instanceof CreemError && e.insufficientBalance) {
      try {
        const bal = parseCredits(await creem.balance(creemAccount));
        await store.setBalance(req.accountId, bal);
        return paymentRequired(deps, req, bal);
      } catch {
        return paymentRequired(deps, req);
      }
    }
    return fail(503, "debit_failed");
  }
  // Second guard. CREEM replays a used key with 201 and the first transaction, also when that transaction
  // is reversed (GATES.md G11). A transaction that we reversed charged nothing: close this key, use the next.
  if (await store.isReversedTransaction(transactionId)) {
    await store.refundToolCall(key, req.accountId, "reserved", token);
    await store.insertToolCall({ ...tombstone(req, key, transactionId), state: "reversed" });
    return meteredCall(deps, req, call);
  }
  if (!(await store.updateToolCall(key, "reserved", { state: "debited", result: { creem_transaction_id: transactionId } }, token))) {
    // Lease lost: a recovery deleted the reserved row and added the credits back. First claim the key with a
    // tombstone row (0 credits, so a later sweep adds nothing back), then undo the debit in CREEM. The next
    // attempt then sees the key reversed and uses key:rN, because CREEM would replay the reversed debit.
    // When the insert fails, a new lease holder already made a row with this key. It owns the same CREEM
    // transaction, so leave the debit in place.
    if (await store.insertToolCall(tombstone(req, key, transactionId))) {
      try {
        await creem.reverse(creemAccount, transactionId, `rev:${key}`);
        await store.updateToolCall(key, "debited", { state: "reversed" });
      } catch (e) {
        if (isAlreadyReversed(e)) await store.updateToolCall(key, "debited", { state: "reversed" });
        // Else the row stays debited with the transaction id. Step 8 reverses it.
        else console.error(`reverse after lost lease failed (${key})`);
      }
    }
    return fail(409, "lease_lost", false);
  }

  // Step 5: call Keenable.
  let out: { result: T; cost_usd: Decimal | null; credits_used?: number };
  try {
    out = await call();
  } catch {
    try {
      await creem.reverse(creemAccount, transactionId, `rev:${key}`);
    } catch (e) {
      // Row stays debited. Step 8 reverses it: at run start, or when the runner retries this question.
      if (!isAlreadyReversed(e)) return fail(502, "upstream_failed_reverse_pending");
    }
    // False means a recovery already reversed the row and added the credits back.
    await store.refundToolCall(key, req.accountId, "debited", token);
    return fail(502, "upstream_failed");
  }

  const used = usedCredits(out.credits_used, req.credits);
  if (used < req.credits) return settleUnused(deps, req, key, creemAccount, transactionId, out, used);

  // Step 6: settle.
  if (!(await store.updateToolCall(key, "debited", { state: "settled", result: out.result, keenable_cost_usd: out.cost_usd }, token))) {
    // Lease lost: a recovery reversed this call. Do not return a result that nobody paid for.
    return fail(409, "lease_lost", false);
  }
  return { ok: true, status: 200, result: out.result, credits_charged: req.credits, tool_call_id: key, replayed: false };
}

function usedCredits(v: number | undefined, credits: number): number {
  if (v === undefined) return credits;
  if (!Number.isInteger(v)) throw new Error("credits_used must be an integer");
  return Math.min(credits, Math.max(0, v));
}

/**
 * Step 6 when the result is worth fewer credits than the debit, for example a fetch with a page not captured.
 * Like a failed call, the unused part is not billed: reverse the whole debit in CREEM, then debit only the used
 * credits with key "{key}:u". Then settle the row with the used credits and add the rest back, in one transaction.
 * The key and its settled row stay, so a replay returns the stored result and bills nothing (step 7).
 * Reverse fails: the row stays debited and step 8 reverses it, like step 5. The used debit fails: settle at
 * 0 credits, so we never bill more than the pages we served.
 */
async function settleUnused<T>(
  deps: MeterDeps,
  req: MeterRequest,
  key: string,
  creemAccount: string,
  transactionId: string,
  out: { result: T; cost_usd: Decimal | null },
  used: number,
): Promise<MeterOutcome<T>> {
  const { store, creem } = deps;
  const token = req.claimToken ?? null;
  try {
    await creem.reverse(creemAccount, transactionId, `rev:${key}`);
  } catch (e) {
    if (!isAlreadyReversed(e)) return fail(502, "upstream_failed_reverse_pending");
  }
  let charged = 0;
  let usedTx: string | null = null;
  if (used > 0) {
    try {
      usedTx = (await creem.debit(creemAccount, String(used), `${key}:u`, `${key}:u`)).id;
      charged = used;
    } catch {
      console.error(`partial debit failed (${key}): settled at 0 credits`);
    }
  }
  const ok = await store.settleToolCall(key, req.accountId, { result: out.result, keenable_cost_usd: out.cost_usd, credits: charged }, token);
  if (!ok) {
    // Lease lost: a recovery reversed this call and added the credits back. Undo the used debit too.
    if (usedTx) {
      try {
        await creem.reverse(creemAccount, usedTx, `rev:${key}:u`);
      } catch (e) {
        if (!isAlreadyReversed(e)) console.error(`reverse of partial debit failed (${key}:u)`);
      }
    }
    return fail(409, "lease_lost", false);
  }
  return { ok: true, status: 200, result: out.result, credits_charged: charged, tool_call_id: key, replayed: false };
}

/** Row that holds a key whose debit is undone or being undone. 0 credits: the credits were already added back. */
function tombstone(req: MeterRequest, key: string, transactionId: string): ToolCall {
  return {
    id: key, run_id: req.runId, question_id: req.questionId, kind: req.kind, credits: 0,
    keenable_cost_usd: null, state: "debited", result: { creem_transaction_id: transactionId },
  };
}

/**
 * True when CREEM refuses a reverse because the transaction is already reversed.
 * Step 8 treats that as success: the credits are back in CREEM.
 */
export function isAlreadyReversed(e: unknown): boolean {
  if (!(e instanceof CreemError)) return false;
  if (e.code && /already_reversed|already reversed/i.test(e.code)) return true;
  return e.status >= 400 && e.status < 500 && /already\s+(been\s+)?reversed/i.test(e.message);
}

/**
 * Step 8 for one open row. Reserved: add back and delete. Debited: reverse in CREEM, add back, mark reversed.
 * refundToolCall changes the row only when it is still in the state read here, and adds the credits back in
 * the same transaction. So recoverAccount and recoverQuestion on the same row add the credits back once.
 */
async function recoverRow(deps: MeterDeps, accountId: string, creemAccount: string, row: OpenToolCall): Promise<void> {
  const { store, creem } = deps;
  // The token read with the row: a row that a new lease holder made again with the same key is not touched.
  const token = row.claim_token;
  if (row.state === "reserved") {
    await store.refundToolCall(row.id, accountId, "reserved", token);
  } else if (row.state === "debited") {
    const txId = (row.result as { creem_transaction_id?: string } | null)?.creem_transaction_id;
    if (txId) {
      try {
        await creem.reverse(creemAccount, txId, `rev:${row.id}`);
      } catch (e) {
        if (!isAlreadyReversed(e)) throw e;
      }
    }
    // The row stays as a reversed tombstone, so the next attempt uses key:rN.
    await store.refundToolCall(row.id, accountId, "debited", token);
  }
}

async function creemAccountOf(deps: MeterDeps, accountId: string): Promise<string> {
  const account = await deps.store.getAccount(accountId);
  if (!account?.creem_credit_account_id) throw new Error("account has no CREEM credit account");
  return account.creem_credit_account_id;
}

/**
 * Section 9 step 8, at run start. Returns the CREEM balance as integer credits.
 * listOpenToolCalls skips rows of questions that are still in flight (running with a live lease).
 */
export async function recoverAccount(deps: MeterDeps, accountId: string): Promise<number> {
  const { store, creem } = deps;
  const creemAccount = await creemAccountOf(deps, accountId);
  // One failed row must not stop recovery of the other rows. The row stays open for the next sweep.
  for (const row of await store.listOpenToolCalls(accountId)) {
    try {
      await recoverRow(deps, accountId, creemAccount, row);
    } catch (e) {
      console.error(`recovery failed (${row.id}):`, e instanceof Error ? e.message : "error");
    }
  }
  const bal = parseCredits(await creem.balance(creemAccount));
  await store.setBalance(accountId, bal);
  return bal;
}

/**
 * Section 9 step 8 for one question. Call it only while holding the question lease,
 * so that no other request has a call of this question in flight. Throws when a reverse fails.
 */
export async function recoverQuestion(deps: MeterDeps, accountId: string, runId: string, questionId: string): Promise<void> {
  const rows = await deps.store.listOpenToolCallsOfQuestion(runId, questionId);
  if (rows.length === 0) return;
  const creemAccount = await creemAccountOf(deps, accountId);
  for (const row of rows) await recoverRow(deps, accountId, creemAccount, row);
}

let defaults: MeterDeps | null = null;

/** Production deps: Postgres and the CREEM test API. */
export function defaultMeterDeps(): MeterDeps {
  if (!defaults) {
    const client = new CreemClient();
    defaults = {
      store: pgStore,
      creem: client,
      checkoutUrl: async (accountId, runId) => (await createCheckout(PACKS[0].id, runId, accountId, client)).checkout_url,
    };
  }
  return defaults;
}
