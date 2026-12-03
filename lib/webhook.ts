/** Section 9, webhook handler for POST /api/webhooks/creem. */
import { packForProduct, parseCredits, verifyWebhook, type CreemLedger } from "./creem";
import type { MoneyStore } from "./db";

export interface WebhookDeps {
  store: MoneyStore;
  creem: CreemLedger;
  secret: string | undefined;
  /** Product id to credits. Null when the product is not a pack. */
  creditsForProduct(productId: string): number | null;
}

export interface WebhookResult {
  status: 200 | 400 | 401 | 500;
  body: { ok: boolean; code: string };
}

type Ref = string | { id?: string } | null | undefined;
interface CheckoutObject {
  status?: string;
  metadata?: Record<string, unknown> | null;
  product?: Ref;
  order?: { id?: string; status?: string; product?: Ref } | null;
}
interface Envelope {
  id?: string;
  eventType?: string;
  object?: CheckoutObject;
}

function refId(r: Ref): string | null {
  if (typeof r === "string") return r;
  return r?.id ?? null;
}

export function defaultCreditsForProduct(productId: string): number | null {
  return packForProduct(productId)?.credits ?? null;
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
  const { store, creem } = deps;
  const obj = ev.object ?? {};
  const orderId = ev.eventType === "checkout.completed" ? (obj.order?.id ?? null) : null;

  try {
    // Step 2.
    if (await store.isEventProcessed(ev.id)) return res(200, "duplicate_event");
    await store.upsertEvent(ev.id, orderId);

    // Step 3. A resend gets a new event id, so the grant dedupes on order id.
    if (ev.eventType === "checkout.completed" && orderId && obj.order?.status === "paid") {
      const accountId = typeof obj.metadata?.account_id === "string" ? obj.metadata.account_id : null;
      const productId = refId(obj.product) ?? refId(obj.order?.product);
      const credits = productId ? deps.creditsForProduct(productId) : null;
      if (!accountId || !credits) return res(500, "unmapped_order");
      const account = await store.getAccount(accountId);
      if (!account?.creem_credit_account_id) return res(500, "no_credit_account");
      const grant = await store.claimGrant(orderId, credits);
      if (!grant.granted_at) {
        await creem.credit(account.creem_credit_account_id, String(credits), `order:${orderId}`, `order:${orderId}`);
        await store.markGranted(orderId);
      }
      // Refresh after the grant block, so a retry after a failed balance read still refreshes.
      await store.setBalance(accountId, parseCredits(await creem.balance(account.creem_credit_account_id)));
    }
    // Step 4: processed only after step 3 succeeds.
    await store.markEventProcessed(ev.id);
    return res(200, "processed");
  } catch {
    return res(500, "processing_failed");
  }
}
