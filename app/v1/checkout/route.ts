import { accountFromRequest, unauthorized } from "../../../lib/auth";
import { createCheckout, findPack } from "../../../lib/creem";
import { pgStore } from "../../../lib/db";
import { hydrateEnvFromSettings } from "../../../lib/settings";
import type { CheckoutResponse } from "../../../lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Section 10: POST /v1/checkout {pack_id, run_id} returns {checkout_url}. */
export async function POST(req: Request) {
  const account = await accountFromRequest(req, pgStore);
  if (!account) return unauthorized();
  const body = (await req.json().catch(() => null)) as { pack_id?: unknown; run_id?: unknown } | null;
  const packId = typeof body?.pack_id === "string" ? body.pack_id : "";
  const runId = typeof body?.run_id === "string" ? body.run_id : null;
  if (!findPack(packId)) return Response.json({ error: "bad_request", code: "unknown_pack" }, { status: 400 });
  try {
    await hydrateEnvFromSettings();
    const out: CheckoutResponse = await createCheckout(packId, runId, account.id);
    return Response.json(out);
  } catch {
    return Response.json({ error: "retryable_error", code: "checkout_failed", retryable: true }, { status: 503 });
  }
}
