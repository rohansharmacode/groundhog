/**
 * Only module that calls CREEM (section 13). Section 4.5 and GATES.md.
 * Test mode only: the base URL is fixed to test-api.creem.io. Amounts are strings.
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { appUrl } from "./app-url";
import type { CreditPack } from "./types";

export const CREEM_BASE = "https://test-api.creem.io";

/** Timeout of one CREEM request, so also the longest time a debit stays in flight. */
export const CREEM_TIMEOUT_MS = 10_000;

/** Packs offered in the 402 body and in POST /v1/checkout. Price in cents for CREEM. */
export const PACKS: (CreditPack & { price_cents: number; external_id: string })[] = [
  { id: "pack_1k", credits: 1000, price_usd: "10.00", price_cents: 1000, external_id: "groundhog_pack_1k" },
];

export function findPack(packId: string) {
  return PACKS.find((p) => p.id === packId) ?? null;
}

/** CREEM error body: {"error":{"type","code","message","param","request_id"}} (GATES.md). */
export class CreemError extends Error {
  constructor(
    public status: number,
    public code: string | null,
    message: string,
  ) {
    super(message);
    this.name = "CreemError";
  }
  get insufficientBalance(): boolean {
    return this.status === 422 && this.code === "insufficient_balance";
  }
}

export type CreemRef = string | { id?: string } | null | undefined;

/** Checkout object: the body of GET /v1/checkouts and the object of checkout.completed. */
export interface CreemCheckout {
  id?: string;
  status?: string;
  metadata?: Record<string, unknown> | null;
  product?: CreemRef;
  order?: { id?: string; status?: string; product?: CreemRef } | null;
}

export interface CreemTransaction {
  id: string;
  idempotency_key?: string;
  reversal_of?: string | null;
  entries?: { side: string; amount: string }[];
}

/** The calls that the money path makes. Tests give a fake. */
export interface CreemLedger {
  credit(accountId: string, amount: string, reference: string, idempotencyKey: string): Promise<CreemTransaction>;
  debit(accountId: string, amount: string, reference: string, idempotencyKey: string): Promise<CreemTransaction>;
  reverse(accountId: string, transactionId: string, idempotencyKey: string): Promise<CreemTransaction>;
  balance(accountId: string): Promise<string>;
}

/** Key from CREEM_API_KEY (hydrateEnvFromSettings copies the settings value to env), else from ~/.creem/sandbox.json. Never print it. */
export function loadApiKey(): string {
  let key = process.env.CREEM_API_KEY;
  if (!key) {
    try {
      key = JSON.parse(readFileSync(join(homedir(), ".creem", "sandbox.json"), "utf8")).apiKey;
    } catch {
      key = undefined;
    }
  }
  if (!key) throw new Error("CREEM key not found");
  if (!key.startsWith("creem_test_")) throw new Error("CREEM key is not a test key");
  return key;
}

/** Keyless sandbox create (section 4.5). Test host only. The caller must store apiKey and never log it. */
export async function createSandbox(): Promise<{ apiKey: string }> {
  const res = await fetch(new URL("/v1/sandboxes", CREEM_BASE), {
    method: "POST",
    headers: { "content-type": "application/json", "user-agent": "groundhog/0.1 (forecast benchmark)" },
    body: "{}",
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new CreemError(res.status, null, `CREEM POST /v1/sandboxes: ${res.status}`);
  const j = (await res.json()) as { apiKey?: string };
  if (!j.apiKey?.startsWith("creem_test_")) throw new Error("CREEM sandbox gave no test key");
  return { apiKey: j.apiKey };
}

export class CreemClient implements CreemLedger {
  constructor(
    private apiKey: string = loadApiKey(),
    private timeoutMs = CREEM_TIMEOUT_MS,
  ) {}

  async request<T>(method: "GET" | "POST", path: string, body?: unknown): Promise<T> {
    const url = new URL(path, CREEM_BASE);
    if (url.origin !== CREEM_BASE) throw new Error("CREEM: only test-api.creem.io is allowed");
    const res = await fetch(url, {
      method,
      headers: { "x-api-key": this.apiKey, "content-type": "application/json", "user-agent": "groundhog/0.1 (forecast benchmark)" },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    const text = await res.text();
    let json: unknown = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    if (!res.ok) {
      const err = (json as { error?: { code?: string; message?: string } } | null)?.error;
      throw new CreemError(res.status, err?.code ?? null, `CREEM ${method} ${url.pathname}: ${res.status} ${err?.code ?? ""}`);
    }
    return json as T;
  }

  credit(accountId: string, amount: string, reference: string, idempotencyKey: string) {
    return this.request<CreemTransaction>("POST", `/v1/customer-credits/accounts/${enc(accountId)}/credit`, { amount, reference, idempotency_key: idempotencyKey });
  }
  debit(accountId: string, amount: string, reference: string, idempotencyKey: string) {
    return this.request<CreemTransaction>("POST", `/v1/customer-credits/accounts/${enc(accountId)}/debit`, { amount, reference, idempotency_key: idempotencyKey });
  }
  /**
   * Body is transaction_id only. The live test API returns 400 when idempotency_key is sent (checked 2026-12-03).
   * CREEM makes reversals idempotent per transaction, so the "rev:" key of section 9 step 5 is kept by the caller only.
   */
  reverse(accountId: string, transactionId: string, _idempotencyKey: string) {
    return this.request<CreemTransaction>("POST", `/v1/customer-credits/accounts/${enc(accountId)}/reverse`, { transaction_id: transactionId });
  }
  async balance(accountId: string) {
    const r = await this.request<{ balance: string }>("GET", `/v1/customer-credits/accounts/${enc(accountId)}/balance`);
    return r.balance;
  }
  createProduct(p: { name: string; description: string; price: number; external_id: string }) {
    return this.request<{ id: string }>("POST", "/v1/products", { ...p, currency: "USD", billing_type: "onetime", tax_category: "saas" });
  }
  createCustomer(email: string, externalId: string) {
    return this.request<{ id: string }>("POST", "/v1/customers", { email, external_id: externalId });
  }
  createCreditAccount(customerId: string, name: string) {
    return this.request<{ id: string; status: string }>("POST", "/v1/customer-credits/accounts", { customer_id: customerId, name, unit_label: "credit" });
  }
  createCheckoutSession(b: { product_id: string; success_url: string; metadata: Record<string, string>; customer_email?: string }) {
    const body: Record<string, unknown> = { product_id: b.product_id, success_url: b.success_url, metadata: b.metadata };
    if (b.customer_email) body.customer = { email: b.customer_email };
    return this.request<{ id: string; checkout_url: string }>("POST", "/v1/checkouts", body);
  }
  /** GET /v1/checkouts?checkout_id=... (docs.creem.io operation retrieveCheckout). */
  getCheckout(checkoutId: string) {
    return this.request<CreemCheckout>("GET", `/v1/checkouts?checkout_id=${enc(checkoutId)}`);
  }
  createWebhook(url: string, name: string, events: string[]) {
    return this.request<{ id: string; secret?: string }>("POST", "/v1/webhooks", { url, name, events });
  }
  /** GET /v1/webhooks/{id}/secret. For when create returns no secret. Never log the result. */
  async webhookSecret(id: string): Promise<string | null> {
    const r = await this.request<{ secret?: string }>("GET", `/v1/webhooks/${enc(id)}/secret`);
    return typeof r.secret === "string" && r.secret ? r.secret : null;
  }
}

function enc(s: string) {
  return encodeURIComponent(s);
}

/** Product id of a pack: env CREEM_PRODUCT_<PACK_ID>, for example CREEM_PRODUCT_PACK_1K. */
export function productIdForPack(packId: string): string | null {
  return process.env[`CREEM_PRODUCT_${packId.toUpperCase()}`] ?? null;
}

export function packForProduct(productId: string) {
  return PACKS.find((p) => productIdForPack(p.id) === productId) ?? null;
}

/** POST /v1/checkouts for a pack. metadata.account_id comes back in checkout.completed. */
export async function createCheckout(
  packId: string,
  runId: string | null,
  accountId: string,
  client: Pick<CreemClient, "createCheckoutSession"> = new CreemClient(),
): Promise<{ checkout_url: string }> {
  const pack = findPack(packId);
  if (!pack) throw new Error(`unknown pack ${packId}`);
  const productId = productIdForPack(packId);
  if (!productId) throw new Error(`no CREEM product for ${packId}`);
  const base = appUrl();
  const metadata: Record<string, string> = { account_id: accountId, pack_id: packId };
  if (runId) metadata.run_id = runId;
  const r = await client.createCheckoutSession({ product_id: productId, success_url: runId ? `${base}/?run=${encodeURIComponent(runId)}` : `${base}/`, metadata });
  return { checkout_url: r.checkout_url };
}

/** creem-signature = HMAC-SHA256 hex of the raw body. Timing-safe compare. */
export function verifyWebhook(rawBody: string, signature: string | null, secret: string | undefined = process.env.CREEM_WEBHOOK_SECRET): boolean {
  if (!secret || !signature) return false;
  const expected = createHmac("sha256", secret).update(rawBody, "utf8").digest();
  let given: Buffer;
  try {
    given = Buffer.from(signature.trim(), "hex");
  } catch {
    return false;
  }
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/** CREEM balance string to integer credits. Rejects fractions and junk. */
export function parseCredits(s: string): number {
  const m = /^(-?\d+)(?:\.0+)?$/.exec(s.trim());
  if (!m) throw new Error(`not an integer credit amount: ${s}`);
  const n = Number(m[1]);
  if (!Number.isSafeInteger(n)) throw new Error(`credit amount out of range: ${s}`);
  return n;
}
