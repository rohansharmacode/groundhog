/**
 * pnpm creem:bootstrap. Test mode only (test-api.creem.io). Safe to run again.
 * 1. Upsert one product per pack (external_id is the upsert key).
 * 2. Create the demo customer and its credit account (not of type generation).
 * 3. If DATABASE_URL is set: upsert the demo account row with a new gh_ API key.
 * 4. If APP_URL is set: create the webhook for checkout.completed.
 * Secrets (CREEM key, webhook secret, gh_ key) go to ~/.creem/bootstrap.json with chmod 600. Never to stdout.
 */
import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { hashApiKey } from "../lib/auth";
import { CreemClient, PACKS, parseCredits } from "../lib/creem";

const OUT = join(homedir(), ".creem", "bootstrap.json");
const DEMO_ACCOUNT_ID = process.env.DEMO_ACCOUNT_ID ?? "acc_demo";
const DEMO_EMAIL = process.env.DEMO_EMAIL ?? "demo@groundhog.invalid";

type State = Record<string, string>;

function load(): State {
  return existsSync(OUT) ? (JSON.parse(readFileSync(OUT, "utf8")) as State) : {};
}

function save(s: State) {
  mkdirSync(join(homedir(), ".creem"), { recursive: true, mode: 0o700 });
  writeFileSync(OUT, JSON.stringify(s, null, 2), { mode: 0o600 });
  chmodSync(OUT, 0o600);
}

async function main() {
  const creem = new CreemClient();
  const s = load();

  for (const p of PACKS) {
    const prod = await creem.createProduct({ name: `Groundhog ${p.credits} credits`, description: `${p.credits} credits for frozen web research`, price: p.price_cents, external_id: p.external_id });
    s[`CREEM_PRODUCT_${p.id.toUpperCase()}`] = prod.id;
  }
  if (!s.creem_customer_id) s.creem_customer_id = (await creem.createCustomer(DEMO_EMAIL, `groundhog-${DEMO_ACCOUNT_ID}`)).id;
  if (!s.creem_credit_account_id) s.creem_credit_account_id = (await creem.createCreditAccount(s.creem_customer_id, "groundhog credits")).id;
  save(s);

  if (process.env.DATABASE_URL) {
    const { getPool } = await import("../lib/db");
    const pool = getPool();
    if (!s.GROUNDHOG_API_KEY) s.GROUNDHOG_API_KEY = `gh_${randomBytes(24).toString("hex")}`;
    const balance = parseCredits(await creem.balance(s.creem_credit_account_id));
    await pool.query(
      `INSERT INTO accounts (id, creem_customer_id, creem_credit_account_id, balance_cached, api_key_hash) VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (id) DO UPDATE SET creem_customer_id = $2, creem_credit_account_id = $3, balance_cached = $4, api_key_hash = $5`,
      [DEMO_ACCOUNT_ID, s.creem_customer_id, s.creem_credit_account_id, balance, hashApiKey(s.GROUNDHOG_API_KEY)],
    );
    await pool.end();
    save(s);
  }

  if (process.env.APP_URL && !s.webhook_id) {
    const wh = await creem.createWebhook(`${process.env.APP_URL}/api/webhooks/creem`, "groundhog", ["checkout.completed"]);
    s.webhook_id = wh.id;
    if (wh.secret) s.CREEM_WEBHOOK_SECRET = wh.secret;
    save(s);
  }
  // Create may return no secret. Read it from GET /v1/webhooks/{id}/secret.
  if (s.webhook_id && !s.CREEM_WEBHOOK_SECRET) {
    const secret = await creem.webhookSecret(s.webhook_id);
    if (secret) {
      s.CREEM_WEBHOOK_SECRET = secret;
      save(s);
    } else {
      console.error("creem:bootstrap: webhook has no secret: copy it from the CREEM dashboard");
    }
  }

  // Ids only. Not secret.
  for (const k of Object.keys(s).filter((k) => k.startsWith("CREEM_PRODUCT_"))) console.log(`${k}=${s[k]}`);
  console.log(`creem_credit_account_id=${s.creem_credit_account_id}`);
  console.log(`webhook_id=${s.webhook_id ?? "(not created: APP_URL not set)"}`);
  console.log(`secrets saved to ${OUT} (chmod 600): copy CREEM_WEBHOOK_SECRET and GROUNDHOG_API_KEY into .env.local`);
}

main().catch((e: Error) => {
  console.error(`creem:bootstrap: failed: ${e.message}`);
  process.exit(1);
});
