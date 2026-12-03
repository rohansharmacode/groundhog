import { getLeaderboard } from "../../../lib/features-api";
import { pgFeatureDeps } from "../../../lib/features-db";
import { hydrateEnvFromSettings } from "../../../lib/settings";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** docs/api-v2.md A: GET /v1/leaderboard?set=<id>. Public read. */
export async function GET(req: Request): Promise<Response> {
  await hydrateEnvFromSettings();
  try {
    return await getLeaderboard(req, pgFeatureDeps);
  } catch {
    return Response.json({ error: "internal" }, { status: 500 });
  }
}
