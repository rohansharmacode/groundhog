import { CreemClient, verifyWebhook } from "../../../../lib/creem";
import { pgStore } from "../../../../lib/db";
import { getSetting, hydrateEnvFromSettings } from "../../../../lib/settings";
import { defaultCreditsForProduct, handleCreemWebhook } from "../../../../lib/webhook";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Section 9: verify the raw body, dedupe, grant once, return in under 15 s. */
export async function POST(req: Request) {
  const raw = await req.text();
  await hydrateEnvFromSettings();
  // Setup rotates the settings secret when it makes a new webhook, and a warm instance keeps the old env copy.
  // So accept the settings secret or the env secret, whichever verifies.
  const sig = req.headers.get("creem-signature");
  const secrets = [await getSetting("CREEM_WEBHOOK_SECRET"), process.env.CREEM_WEBHOOK_SECRET].filter((s): s is string => !!s);
  const secret = secrets.find((s) => verifyWebhook(raw, sig, s)) ?? secrets[0];
  const r = await handleCreemWebhook(
    { store: pgStore, creem: new CreemClient(), secret, creditsForProduct: defaultCreditsForProduct },
    raw,
    sig,
  );
  return Response.json(r.body, { status: r.status });
}
