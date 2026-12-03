import { accountFromRequest } from "../../../lib/auth";
import { postCheckout } from "../../../lib/checkout-api";
import { createCheckout } from "../../../lib/creem";
import { pgStore } from "../../../lib/db";
import { getRunRow } from "../../../lib/runner-db";
import { hydrateEnvFromSettings } from "../../../lib/settings";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Section 10: POST /v1/checkout {pack_id, run_id?} returns {checkout_url}. A run_id of another account or no run: 404. */
export async function POST(req: Request) {
  try {
    await hydrateEnvFromSettings();
    return await postCheckout(req, {
      authenticate: (r) => accountFromRequest(r, pgStore),
      getRun: getRunRow,
      createCheckout: (packId, runId, accountId) => createCheckout(packId, runId, accountId),
    });
  } catch {
    return Response.json({ error: "internal" }, { status: 500 });
  }
}
