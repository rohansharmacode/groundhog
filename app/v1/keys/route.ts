import { postKeys } from "../../../lib/features-api";
import { pgKeyDeps } from "../../../lib/features-db";
import { hydrateEnvFromSettings } from "../../../lib/settings";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** docs/api-v2.md C: POST /v1/keys. No auth. 5 per IP per hour. 20 free test credits in CREEM test mode. */
export async function POST(req: Request): Promise<Response> {
  await hydrateEnvFromSettings();
  try {
    return await postKeys(req, pgKeyDeps);
  } catch {
    return Response.json({ error: "internal" }, { status: 500 });
  }
}
