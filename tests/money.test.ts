/** Section 12: reserve, idempotency, reverse, webhook. Fake db, fake CREEM, no network. */
import { createHmac } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import { parseCredits, verifyWebhook } from "../lib/creem";
import { meteredCall, recoverAccount, type MeterDeps } from "../lib/meter";
import { handleCreemWebhook, type WebhookDeps } from "../lib/webhook";
import { FakeCreem, FakeStore, fixture } from "./fakes";

const ACC = "acc_demo";
const CCA = fixture<{ id: string }>("creem-acct.json").id;
const RUN = "run_1";

let store: FakeStore;
let creem: FakeCreem;
let deps: MeterDeps;

function setup(balance: number) {
  store = new FakeStore();
  creem = new FakeCreem();
  store.accounts.set(ACC, { id: ACC, creem_customer_id: "cust_x", creem_credit_account_id: CCA, balance_cached: balance, api_key_hash: "h" });
  store.runAccount.set(RUN, ACC);
  creem.balances.set(CCA, balance);
  deps = { store, creem, checkoutUrl: async () => "https://creem.io/test/checkout/fake" };
}

const req = (toolUseId: string, qid = "q1") => ({ accountId: ACC, runId: RUN, questionId: qid, toolUseId, kind: "search" as const, credits: 1 });

describe("reserve", () => {
  beforeEach(() => setup(5));

  it("20 concurrent calls against a balance of 5 give 5 successes and 15 responses with 402", async () => {
    let calls = 0;
    const outs = await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        meteredCall(deps, req(`tu_${i}`, `q${i}`), async () => {
          calls++;
          return { result: { i }, cost_usd: "0.004500" };
        }),
      ),
    );
    expect(outs.filter((o) => o.status === 200)).toHaveLength(5);
    const paid = outs.filter((o) => o.status === 402);
    expect(paid).toHaveLength(15);
    expect(calls).toBe(5);
    expect(store.accounts.get(ACC)!.balance_cached).toBe(0);
    expect(creem.balances.get(CCA)).toBe(0);
    const body = paid[0].ok ? null : paid[0].body;
    expect(body).toMatchObject({ error: "payment_required", code: "insufficient_credits", balance: "0", required: "1" });
    expect(store.questionStatus.size).toBe(15);
    expect([...store.questionStatus.values()].every((s) => s === "paused_payment")).toBe(true);
  });

  it("CREEM 422 insufficient_balance refreshes the balance and returns 402", async () => {
    creem.balances.set(CCA, 0);
    const out = await meteredCall(deps, req("tu_a"), async () => ({ result: 1, cost_usd: null }));
    expect(out.status).toBe(402);
    expect(store.accounts.get(ACC)!.balance_cached).toBe(0);
    expect(store.toolCalls.size).toBe(0);
  });

  it("debit timeout adds the credits back, deletes the row and returns 503", async () => {
    creem.failNextDebit = "timeout";
    const out = await meteredCall(deps, req("tu_a"), async () => ({ result: 1, cost_usd: null }));
    expect(out.status).toBe(503);
    expect(store.accounts.get(ACC)!.balance_cached).toBe(5);
    expect(store.toolCalls.size).toBe(0);
  });
});

describe("idempotency", () => {
  beforeEach(() => setup(5));

  it("the same key twice bills once and returns the same result", async () => {
    let calls = 0;
    const call = async () => ({ result: { n: ++calls }, cost_usd: "0.004500" });
    const a = await meteredCall(deps, req("tu_same"), call);
    const b = await meteredCall(deps, req("tu_same"), call);
    expect(a.ok && b.ok).toBe(true);
    if (!a.ok || !b.ok) return;
    expect(b.result).toEqual(a.result);
    expect(a.credits_charged).toBe(1);
    expect(b.credits_charged).toBe(0);
    expect(b.replayed).toBe(true);
    expect(calls).toBe(1);
    expect(creem.debitCalls).toEqual([`${RUN}:q1:tu_same`]);
    expect(store.accounts.get(ACC)!.balance_cached).toBe(4);
    expect(store.toolCalls.get(`${RUN}:q1:tu_same`)).toMatchObject({ state: "settled", keenable_cost_usd: "0.004500" });
  });

  it("the same key twice at the same time bills once", async () => {
    const call = async () => ({ result: "r", cost_usd: null });
    const outs = await Promise.all([meteredCall(deps, req("tu_c"), call), meteredCall(deps, req("tu_c"), call)]);
    // The second request either replays the settled result or gets 409 in_progress. It never bills.
    expect(outs.reduce((s, o) => s + (o.ok ? o.credits_charged : 0), 0)).toBe(1);
    expect(outs.every((o) => o.status === 200 || o.status === 409)).toBe(true);
    expect(creem.debitCalls).toHaveLength(1);
    expect(store.accounts.get(ACC)!.balance_cached).toBe(4);
    expect(creem.balances.get(CCA)).toBe(4);
  });
});

describe("reverse", () => {
  beforeEach(() => setup(5));

  it("a failed Keenable call restores the balance, and the retry uses the :r2 key", async () => {
    const out = await meteredCall(deps, req("tu_r"), async () => {
      throw new Error("keenable 500");
    });
    expect(out.status).toBe(502);
    expect(store.accounts.get(ACC)!.balance_cached).toBe(5);
    expect(creem.balances.get(CCA)).toBe(5);
    expect(store.toolCalls.get(`${RUN}:q1:tu_r`)!.state).toBe("reversed");
    expect(creem.reverseCalls).toEqual([`rev:${RUN}:q1:tu_r`]);

    const retry = await meteredCall(deps, req("tu_r"), async () => ({ result: "ok", cost_usd: "0.001" }));
    expect(retry.status).toBe(200);
    expect(creem.debitCalls).toEqual([`${RUN}:q1:tu_r`, `${RUN}:q1:tu_r:r2`]);
    expect(store.accounts.get(ACC)!.balance_cached).toBe(4);
    expect(creem.balances.get(CCA)).toBe(4);
  });

  it("run start recovery releases reserved rows, reverses debited rows and syncs the balance", async () => {
    store.accounts.get(ACC)!.balance_cached = 3;
    store.toolCalls.set("k_res", { id: "k_res", run_id: RUN, question_id: "q1", kind: "search", credits: 1, keenable_cost_usd: null, state: "reserved", result: null });
    const tx = await creem.debit(CCA, "1", "k_deb", "k_deb");
    store.toolCalls.set("k_deb", { id: "k_deb", run_id: RUN, question_id: "q2", kind: "search", credits: 1, keenable_cost_usd: null, state: "debited", result: { creem_transaction_id: tx.id } });
    const bal = await recoverAccount(deps, ACC);
    expect(bal).toBe(5);
    expect(store.accounts.get(ACC)!.balance_cached).toBe(5);
    expect(store.toolCalls.has("k_res")).toBe(false);
    expect(store.toolCalls.get("k_deb")!.state).toBe("reversed");
  });
});

describe("webhook", () => {
  const SECRET = "whsec_test_fake";
  const PRODUCT = fixture<{ id: string }>("creem-prod.json").id;
  let wdeps: WebhookDeps;

  beforeEach(() => {
    setup(0);
    wdeps = { store, creem, secret: SECRET, creditsForProduct: (p) => (p === PRODUCT ? 1000 : null) };
  });

  const event = (id: string, orderId: string) =>
    JSON.stringify({
      id,
      eventType: "checkout.completed",
      created_at: 1764716000000,
      object: {
        id: "ch_1",
        status: "completed",
        metadata: { account_id: ACC, pack_id: "pack_1k" },
        order: { id: orderId, status: "paid", amount: 1000, currency: "USD", product: PRODUCT, customer: "cust_x" },
        product: { id: PRODUCT },
        customer: { id: "cust_x" },
      },
    });
  const sign = (raw: string) => createHmac("sha256", SECRET).update(raw).digest("hex");

  it("rejects a bad signature with 401", async () => {
    const raw = event("evt_1", "ord_1");
    expect((await handleCreemWebhook(wdeps, raw, "00".repeat(32))).status).toBe(401);
    expect((await handleCreemWebhook(wdeps, raw, null)).status).toBe(401);
    expect((await handleCreemWebhook(wdeps, raw + " ", sign(raw))).status).toBe(401);
    expect(creem.creditCalls).toHaveLength(0);
    expect(verifyWebhook(raw, sign(raw), SECRET)).toBe(true);
  });

  it("ignores a duplicate event and credits a duplicate order once", async () => {
    const raw = event("evt_1", "ord_1");
    expect(await handleCreemWebhook(wdeps, raw, sign(raw))).toEqual({ status: 200, body: { ok: true, code: "processed" } });
    expect((await handleCreemWebhook(wdeps, raw, sign(raw))).body.code).toBe("duplicate_event");
    const resend = event("evt_2", "ord_1");
    expect((await handleCreemWebhook(wdeps, resend, sign(resend))).status).toBe(200);
    expect(creem.creditCalls).toEqual(["order:ord_1"]);
    expect(creem.balances.get(CCA)).toBe(1000);
    expect(store.accounts.get(ACC)!.balance_cached).toBe(1000);
  });

  it("returns 500 and leaves the event unprocessed when the credit fails, then the retry grants once", async () => {
    const raw = event("evt_3", "ord_3");
    creem.failNextCredit = true;
    expect((await handleCreemWebhook(wdeps, raw, sign(raw))).status).toBe(500);
    expect(store.events.get("evt_3")!.processed_at).toBeNull();
    expect((await handleCreemWebhook(wdeps, raw, sign(raw))).status).toBe(200);
    expect(creem.balances.get(CCA)).toBe(1000);
    expect(store.grants.get("ord_3")!.granted_at).not.toBeNull();
  });
});

describe("parseCredits", () => {
  it("reads integer strings and rejects fractions", () => {
    expect(parseCredits(fixture<{ balance: string }>("creem-bal.json").balance)).toBe(7);
    expect(parseCredits("10.00")).toBe(10);
    expect(() => parseCredits("1.5")).toThrow();
  });
});
