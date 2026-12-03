/**
 * One-time deploy setup, run by POST /api/admin/setup. Safe to run again.
 * 1. Upsert CREEM products (ids kept in settings). 2. Demo customer and credit account (ids in settings).
 * 3. Webhook to appUrl()/api/webhooks/creem; a new one when the stored one points to another URL. The secret goes to the settings table, never to the response.
 * 0. No secret needed in env: the CREEM key (sandbox create) and the demo key (generated) go to settings when unset. appUrl(): APP_URL, else the Vercel production host.
 * 4. Demo account row keyed to the demo key (hash only). 5. Credit the demo account up to SEED_CREDITS (default 30).
 */
import { randomBytes } from "node:crypto";
import { appUrl as appUrlOf } from "./app-url";
import { hashApiKey } from "./auth";
import { CreemClient, PACKS, createSandbox, parseCredits } from "./creem";
import { getPool } from "./db";
import { getSetting, setSetting } from "./settings";

export interface SettingsKv {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
}

/**
 * Webhook for url. Makes a new one when none is stored or the stored one points to another URL (for example localhost),
 * then stores its id, URL and secret. Logs only the id and the URL, never the secret.
 */
export async function ensureWebhook(
  creem: Pick<CreemClient, "createWebhook" | "webhookSecret">,
  kv: SettingsKv,
  url: string,
  log: (line: string) => void = (l) => console.log(l),
): Promise<{ id: string; url: string; created: boolean }> {
  let id = await kv.get("webhook_id");
  const storedUrl = await kv.get("webhook_url");
  let created = false;
  if (!id || storedUrl !== url) {
    const wh = await creem.createWebhook(url, "groundhog", ["checkout.completed"]);
    id = wh.id;
    created = true;
    const secret = wh.secret || (await creem.webhookSecret(id));
    // Store the id and URL after the secret, so a failed secret write makes the next run try again.
    if (secret) await kv.set("CREEM_WEBHOOK_SECRET", secret);
    await kv.set("webhook_id", id);
    await kv.set("webhook_url", url);
    log(`setup: CREEM webhook ${id} -> ${url}${storedUrl && storedUrl !== url ? ` (was ${storedUrl})` : ""}`);
  } else if (!(await kv.get("CREEM_WEBHOOK_SECRET"))) {
    const secret = await creem.webhookSecret(id);
    if (secret) await kv.set("CREEM_WEBHOOK_SECRET", secret);
  }
  return { id, url, created };
}

export async function runSetup(): Promise<Record<string, unknown>> {
  const appUrl = appUrlOf();
  let demoKey = process.env.GROUNDHOG_DEMO_KEY || (await getSetting("GROUNDHOG_DEMO_KEY")) || "";
  if (!demoKey) {
    demoKey = `gh_${randomBytes(24).toString("hex")}`;
    await setSetting("GROUNDHOG_DEMO_KEY", demoKey);
  }
  if (!/^gh_[A-Za-z0-9_-]+$/.test(demoKey)) throw new Error("GROUNDHOG_DEMO_KEY must start with gh_");
  if (!process.env.CREEM_API_KEY) {
    let key = await getSetting("CREEM_API_KEY");
    if (!key) {
      key = (await createSandbox()).apiKey;
      await setSetting("CREEM_API_KEY", key);
    }
    process.env.CREEM_API_KEY = key;
  }
  const creem = new CreemClient();
  const demoId = process.env.DEMO_ACCOUNT_ID ?? "acc_demo";
  const out: Record<string, unknown> = {};

  const products: Record<string, string> = {};
  for (const p of PACKS) {
    const key = `CREEM_PRODUCT_${p.id.toUpperCase()}`;
    let id = await getSetting(key);
    if (!id) {
      id = (await creem.createProduct({ name: `Groundhog ${p.credits} credits`, description: `${p.credits} credits for frozen web research`, price: p.price_cents, external_id: p.external_id })).id;
      await setSetting(key, id);
    }
    products[key] = id;
  }
  out.products = products;

  let customer = await getSetting("creem_customer_id");
  if (!customer) {
    customer = (await creem.createCustomer(process.env.DEMO_EMAIL ?? "demo@groundhog.invalid", `groundhog-${demoId}`)).id;
    await setSetting("creem_customer_id", customer);
  }
  let credit = await getSetting("creem_credit_account_id");
  if (!credit) {
    credit = (await creem.createCreditAccount(customer, "groundhog credits")).id;
    await setSetting("creem_credit_account_id", credit);
  }
  out.creem_credit_account_id = credit;

  const hook = await ensureWebhook(creem, { get: getSetting, set: setSetting }, `${appUrl}/api/webhooks/creem`);
  out.webhook_id = hook.id;
  out.webhook_url = hook.url;
  out.webhook_secret_stored = Boolean((await getSetting("CREEM_WEBHOOK_SECRET")) || process.env.CREEM_WEBHOOK_SECRET);
  if (!out.webhook_secret_stored) out.note = "set CREEM_WEBHOOK_SECRET from the CREEM dashboard";

  const target = Number.parseInt(process.env.SEED_CREDITS ?? "30", 10);
  const bal = parseCredits(await creem.balance(credit));
  if (bal < target) await creem.credit(credit, String(target - bal), "demo seed", `seed:${credit}:${bal}->${target}:${Date.now()}`);
  const now = parseCredits(await creem.balance(credit));
  await getPool().query(
    `INSERT INTO accounts (id, creem_customer_id, creem_credit_account_id, balance_cached, api_key_hash) VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (id) DO UPDATE SET creem_customer_id = $2, creem_credit_account_id = $3, balance_cached = $4, api_key_hash = $5`,
    [demoId, customer, credit, now, hashApiKey(demoKey)],
  );
  out.demo_account = demoId;
  out.balance = now;
  return out;
}
