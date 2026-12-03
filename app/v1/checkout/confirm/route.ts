import { accountFromRequest, unauthorized } from "../../../../lib/auth";
import { CreemClient } from "../../../../lib/creem";
import { pgStore } from "../../../../lib/db";
import { hydrateEnvFromSettings } from "../../../../lib/settings";
import { confirmCheckout, defaultCreditsForProduct } from "../../../../lib/webhook";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /v1/checkout/confirm {checkout_id}. Grant fallback when the CREEM webhook does not arrive.
 * 200 {balance, code, order_id}. 400 bad id, 403 other account, 404 unknown checkout, 409 not completed, 503 retry.
 */
export async function POST(req: Request) {
  await hydrateEnvFromSettings();
  const account = await accountFromRequest(req, pgStore);
  if (!account) return unauthorized();
  const body = (await req.json().catch(() => null)) as { checkout_id?: unknown } | null;
  let creem: CreemClient;
  try {
    creem = new CreemClient();
  } catch {
    return Response.json({ error: "server_not_configured", code: "no_creem_key" }, { status: 500 });
  }
  const r = await confirmCheckout(
    { store: pgStore, creem, creditsForProduct: defaultCreditsForProduct, getCheckout: (id) => creem.getCheckout(id) },
    account.id,
    body?.checkout_id,
  );
  return Response.json(r.body, { status: r.status });
}
