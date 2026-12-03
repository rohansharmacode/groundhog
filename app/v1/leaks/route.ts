import { getLeaks } from "../../../lib/features-api";
import { pgFeatureDeps } from "../../../lib/features-db";
import { hydrateEnvFromSettings } from "../../../lib/settings";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** docs/api-v2.md B: GET /v1/leaks?set=<id>[&model=<model>]. Public read. */
export async function GET(req: Request): Promise<Response> {
  await hydrateEnvFromSettings();
  try {
    return await getLeaks(req, pgFeatureDeps);
  } catch {
    return Response.json({ error: "internal" }, { status: 500 });
  }
}
