/** POST /v1/checkout/confirm: grant fallback, no double grant with the webhook, appUrl, webhook URL change. Fake db, fake CREEM, no network. */
import { createHmac } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import { appUrl } from "../lib/app-url";
import type { CreemCheckout } from "../lib/creem";
import { ensureWebhook } from "../lib/setup";
import { confirmCheckout, handleCreemWebhook, type ConfirmDeps } from "../lib/webhook";
import { FakeCreem, FakeStore, fixture } from "./fakes";

const ACC = "acc_demo";
const OTHER = "acc_other";
const CCA = fixture<{ id: string }>("creem-acct.json").id;
const PRODUCT = fixture<{ id: string }>("creem-prod.json").id;
const SECRET = "whsec_test_fake";
const CH = "ch_test_1";
const ORD = "ord_1";

let store: FakeStore;
let creem: FakeCreem;
let checkouts: Map<string, CreemCheckout>;
let deps: ConfirmDeps;

const checkout = (o: Partial<CreemCheckout> = {}): CreemCheckout => ({
  id: CH,
  status: "completed",
  metadata: { account_id: ACC, pack_id: "pack_1k" },
  product: PRODUCT,
  order: { id: ORD, status: "paid", product: PRODUCT },
  ...o,
});

beforeEach(() => {
  store = new FakeStore();
  creem = new FakeCreem();
  store.accounts.set(ACC, { id: ACC, creem_customer_id: "cust_x", creem_credit_account_id: CCA, balance_cached: 5, api_key_hash: "h" });
  store.accounts.set(OTHER, { id: OTHER, creem_customer_id: "cust_y", creem_credit_account_id: "cca_other", balance_cached: 0, api_key_hash: "h2" });
  creem.balances.set(CCA, 5);
  checkouts = new Map([[CH, checkout()]]);
  deps = {
    store,
    creem,
    creditsForProduct: (p) => (p === PRODUCT ? 1000 : null),
    getCheckout: async (id) => {
      const c = checkouts.get(id);
      if (!c) throw new Error("not found");
      return structuredClone(c);
    },
  };
});

const event = (id: string) =>
  JSON.stringify({ id, eventType: "checkout.completed", created_at: 1764716000000, object: { ...checkout(), product: { id: PRODUCT } } });
const sign = (raw: string) => createHmac("sha256", SECRET).update(raw).digest("hex");
const webhook = (id: string) => {
  const raw = event(id);
  return handleCreemWebhook({ ...deps, secret: SECRET }, raw, sign(raw));
};

describe("checkout confirm", () => {
  it("grants once and returns the new balance as a string", async () => {
    const r = await confirmCheckout(deps, ACC, CH);
    expect(r).toEqual({ status: 200, body: { balance: "1005", code: "granted", order_id: ORD } });
    expect(creem.creditCalls).toEqual([`order:${ORD}`]);
  });

  it("webhook then confirm grants once", async () => {
    expect((await webhook("evt_1")).status).toBe(200);
    const r = await confirmCheckout(deps, ACC, CH);
    expect(r).toEqual({ status: 200, body: { balance: "1005", code: "already_granted", order_id: ORD } });
    expect(creem.creditCalls).toEqual([`order:${ORD}`]);
    expect(creem.balances.get(CCA)).toBe(1005);
  });

  it("confirm then webhook grants once", async () => {
    expect((await confirmCheckout(deps, ACC, CH)).status).toBe(200);
    expect(await webhook("evt_1")).toEqual({ status: 200, body: { ok: true, code: "processed" } });
    expect((await confirmCheckout(deps, ACC, CH)).body).toMatchObject({ code: "already_granted", balance: "1005" });
    expect(creem.creditCalls).toEqual([`order:${ORD}`]);
    expect(creem.balances.get(CCA)).toBe(1005);
    expect(store.accounts.get(ACC)!.balance_cached).toBe(1005);
  });

  it("confirm and webhook at the same time credit CREEM once", async () => {
    await Promise.all([confirmCheckout(deps, ACC, CH), webhook("evt_1"), confirmCheckout(deps, ACC, CH)]);
    expect(creem.balances.get(CCA)).toBe(1005);
    expect(store.accounts.get(ACC)!.balance_cached).toBe(1005);
  });

  it("returns 403 for a checkout of another account and grants nothing", async () => {
    const r = await confirmCheckout(deps, OTHER, CH);
    expect(r).toEqual({ status: 403, body: { error: "forbidden", code: "account_mismatch" } });
    checkouts.set(CH, checkout({ metadata: {} }));
    expect((await confirmCheckout(deps, ACC, CH)).status).toBe(403);
    expect(creem.creditCalls).toHaveLength(0);
  });

  it("returns 409 when the checkout is not completed and grants nothing", async () => {
    checkouts.set(CH, checkout({ status: "pending", order: null }));
    expect(await confirmCheckout(deps, ACC, CH)).toEqual({ status: 409, body: { error: "conflict", code: "checkout_not_completed", checkout_status: "pending" } });
    checkouts.set(CH, checkout({ order: { id: ORD, status: "pending", product: PRODUCT } }));
    expect((await confirmCheckout(deps, ACC, CH)).status).toBe(409);
    expect(creem.creditCalls).toHaveLength(0);
    expect(store.grants.size).toBe(0);
  });

  it("rejects a bad checkout id with 400 and maps a CREEM failure to 503", async () => {
    expect((await confirmCheckout(deps, ACC, "../x")).status).toBe(400);
    expect((await confirmCheckout(deps, ACC, 42)).status).toBe(400);
    expect((await confirmCheckout(deps, ACC, "ch_missing")).status).toBe(503);
    creem.failNextCredit = true;
    expect((await confirmCheckout(deps, ACC, CH)).status).toBe(503);
    expect((await confirmCheckout(deps, ACC, CH)).body).toMatchObject({ code: "granted", balance: "1005" });
  });
});

describe("appUrl", () => {
  it("uses APP_URL, else the Vercel production host, else localhost", () => {
    expect(appUrl({ APP_URL: "https://gh.example/", VERCEL_PROJECT_PRODUCTION_URL: "x.vercel.app" })).toBe("https://gh.example");
    expect(appUrl({ VERCEL_PROJECT_PRODUCTION_URL: "x.vercel.app" })).toBe("https://x.vercel.app");
    expect(appUrl({})).toBe("http://localhost:3000");
  });
});

describe("ensureWebhook", () => {
  const URL_NEW = "https://x.vercel.app/api/webhooks/creem";
  function kvOf(init: Record<string, string>) {
    const m = new Map(Object.entries(init));
    return { m, kv: { get: async (k: string) => m.get(k) ?? null, set: async (k: string, v: string) => void m.set(k, v) } };
  }
  const fakeCreem = () => {
    const made: string[] = [];
    return { made, api: { createWebhook: async (url: string) => (made.push(url), { id: `wh_${made.length}`, secret: "whsec_new" }), webhookSecret: async () => null } };
  };

  it("makes a new webhook when the stored one points to another URL, and logs no secret", async () => {
    const { m, kv } = kvOf({ webhook_id: "wh_old", webhook_url: "http://localhost:3000/api/webhooks/creem", CREEM_WEBHOOK_SECRET: "whsec_old" });
    const c = fakeCreem();
    const lines: string[] = [];
    const r = await ensureWebhook(c.api, kv, URL_NEW, (l) => lines.push(l));
    expect(r).toEqual({ id: "wh_1", url: URL_NEW, created: true });
    expect(c.made).toEqual([URL_NEW]);
    expect(m.get("webhook_id")).toBe("wh_1");
    expect(m.get("webhook_url")).toBe(URL_NEW);
    expect(m.get("CREEM_WEBHOOK_SECRET")).toBe("whsec_new");
    expect(lines.join("\n")).toContain("wh_1");
    expect(lines.join("\n")).not.toContain("whsec");
  });

  it("keeps the stored webhook when the URL is the same", async () => {
    const { kv } = kvOf({ webhook_id: "wh_old", webhook_url: URL_NEW, CREEM_WEBHOOK_SECRET: "whsec_old" });
    const c = fakeCreem();
    expect(await ensureWebhook(c.api, kv, URL_NEW, () => {})).toEqual({ id: "wh_old", url: URL_NEW, created: false });
    expect(c.made).toHaveLength(0);
  });
});
