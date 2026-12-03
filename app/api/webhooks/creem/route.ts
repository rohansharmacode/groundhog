import { CreemClient } from "../../../../lib/creem";
import { pgStore } from "../../../../lib/db";
import { hydrateEnvFromSettings } from "../../../../lib/settings";
import { defaultCreditsForProduct, handleCreemWebhook } from "../../../../lib/webhook";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Section 9: verify the raw body, dedupe, grant once, return in under 15 s. */
export async function POST(req: Request) {
  const raw = await req.text();
  await hydrateEnvFromSettings();
  const r = await handleCreemWebhook(
    { store: pgStore, creem: new CreemClient(), secret: process.env.CREEM_WEBHOOK_SECRET, creditsForProduct: defaultCreditsForProduct },
    raw,
    req.headers.get("creem-signature"),
  );
  return Response.json(r.body, { status: r.status });
}
