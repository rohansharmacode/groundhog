/**
 * Section 9, webhook handler for POST /api/webhooks/creem, and the confirm fallback for POST /v1/checkout/confirm.
 * Both grant through grantOrder: one credit_grants row per order id and the CREEM key "order:{order.id}".
 * So webhook plus confirm, in any order, grant one time.
 */
import { CreemError, packForProduct, parseCredits, verifyWebhook, type CreemCheckout, type CreemLedger, type CreemRef } from "./creem";
import type { MoneyStore } from "./db";

export interface GrantDeps {
  store: MoneyStore;
  creem: CreemLedger;
  /** Product id to credits. Null when the product is not a pack. */
  creditsForProduct(productId: string): number | null;
}

export interface WebhookDeps extends GrantDeps {
  secret: string | undefined;
}

export interface WebhookResult {
  status: 200 | 400 | 401 | 500;
  body: { ok: boolean; code: string };
}

interface Envelope {
  id?: string;
  eventType?: string;
  object?: CreemCheckout;
}

function refId(r: CreemRef): string | null {
  if (typeof r === "string") return r;
  return r?.id ?? null;
}

export function defaultCreditsForProduct(productId: string): number | null {
  return packForProduct(productId)?.credits ?? null;
}

export class GrantError extends Error {
  constructor(public code: "unmapped_order" | "no_credit_account") {
    super(code);
    this.name = "GrantError";
  }
}

/**
 * Section 9 webhook step 3, shared by the webhook and confirm. The credits come from the product id, never from the client.
 * Returns the cached balance after the refresh from CREEM.
 */
export async function grantOrder(
  deps: GrantDeps,
  g: { orderId: string; accountId: string | null; productId: string | null },
): Promise<{ newlyGranted: boolean; balance: number }> {
  const { store, creem } = deps;
  const credits = g.productId ? deps.creditsForProduct(g.productId) : null;
  if (!g.accountId || !credits) throw new GrantError("unmapped_order");
  const account = await store.getAccount(g.accountId);
  if (!account?.creem_credit_account_id) throw new GrantError("no_credit_account");
  const grant = await store.claimGrant(g.orderId, credits);
  let newlyGranted = false;
  if (!grant.granted_at) {
    // Two callers at the same time both reach this line. CREEM dedupes on the idempotency key.
    await creem.credit(account.creem_credit_account_id, String(credits), `order:${g.orderId}`, `order:${g.orderId}`);
    await store.markGranted(g.orderId);
    newlyGranted = true;
  }
  // Refresh after the grant block, so a retry after a failed balance read still refreshes.
  await store.setBalance(g.accountId, parseCredits(await creem.balance(account.creem_credit_account_id)));
  const after = await store.getAccount(g.accountId);
  return { newlyGranted, balance: after?.balance_cached ?? 0 };
}

function metadataAccount(obj: CreemCheckout): string | null {
  return typeof obj.metadata?.account_id === "string" ? obj.metadata.account_id : null;
}

function productOf(obj: CreemCheckout): string | null {
  return refId(obj.product) ?? refId(obj.order?.product);
}

const res = (status: WebhookResult["status"], code: string): WebhookResult => ({ status, body: { ok: status === 200, code } });

export async function handleCreemWebhook(deps: WebhookDeps, rawBody: string, signature: string | null): Promise<WebhookResult> {
  // Step 1.
  if (!verifyWebhook(rawBody, signature, deps.secret)) return res(401, "bad_signature");
  let ev: Envelope;
  try {
    ev = JSON.parse(rawBody) as Envelope;
  } catch {
    return res(400, "bad_json");
  }
  if (!ev.id) return res(400, "no_event_id");
  const { store } = deps;
  const obj = ev.object ?? {};
  const orderId = ev.eventType === "checkout.completed" ? (obj.order?.id ?? null) : null;

  try {
    // Step 2.
    if (await store.isEventProcessed(ev.id)) return res(200, "duplicate_event");
    await store.upsertEvent(ev.id, orderId);

    // Step 3. A resend gets a new event id, so the grant dedupes on order id.
    if (ev.eventType === "checkout.completed" && orderId && obj.order?.status === "paid") {
      await grantOrder(deps, { orderId, accountId: metadataAccount(obj), productId: productOf(obj) });
    }
    // Step 4: processed only after step 3 succeeds.
    await store.markEventProcessed(ev.id);
    return res(200, "processed");
  } catch (e) {
    if (e instanceof GrantError) return res(500, e.code);
    return res(500, "processing_failed");
  }
}

export interface ConfirmDeps extends GrantDeps {
  /** GET /v1/checkouts?checkout_id=... on the CREEM test API. */
  getCheckout(checkoutId: string): Promise<CreemCheckout>;
}

export type ConfirmResult =
  | { status: 200; body: { balance: string; code: "granted" | "already_granted"; order_id: string } }
  | { status: 400 | 403 | 404 | 409 | 500 | 503; body: { error: string; code: string; retryable?: boolean; checkout_status?: string } };

const CHECKOUT_ID = /^[A-Za-z0-9_-]{1,128}$/;

/**
 * POST /v1/checkout/confirm {checkout_id}: grant fallback when the webhook does not arrive.
 * Reads the checkout from CREEM. Only checkout_id comes from the client.
 */
export async function confirmCheckout(deps: ConfirmDeps, callerAccountId: string, checkoutId: unknown): Promise<ConfirmResult> {
  if (typeof checkoutId !== "string" || !CHECKOUT_ID.test(checkoutId)) {
    return { status: 400, body: { error: "bad_request", code: "bad_checkout_id" } };
  }
  let co: CreemCheckout;
  try {
    co = await deps.getCheckout(checkoutId);
  } catch (e) {
    if (e instanceof CreemError && (e.status === 404 || e.status === 400)) return { status: 404, body: { error: "not_found", code: "checkout_not_found" } };
    return { status: 503, body: { error: "retryable_error", code: "creem_unavailable", retryable: true } };
  }
  if (!co || (co.id && co.id !== checkoutId)) return { status: 404, body: { error: "not_found", code: "checkout_not_found" } };
  // Account check first, so a caller learns nothing about the checkout of another account.
  if (metadataAccount(co) !== callerAccountId) return { status: 403, body: { error: "forbidden", code: "account_mismatch" } };
  const orderId = co.order?.id;
  if (co.status !== "completed" || !orderId || co.order?.status !== "paid") {
    return { status: 409, body: { error: "conflict", code: "checkout_not_completed", checkout_status: String(co.status ?? "unknown") } };
  }
  try {
    const g = await grantOrder(deps, { orderId, accountId: callerAccountId, productId: productOf(co) });
    return { status: 200, body: { balance: String(Math.max(0, g.balance)), code: g.newlyGranted ? "granted" : "already_granted", order_id: orderId } };
  } catch (e) {
    if (e instanceof GrantError) return { status: 500, body: { error: "internal_error", code: e.code } };
    return { status: 503, body: { error: "retryable_error", code: "grant_failed", retryable: true } };
  }
}
