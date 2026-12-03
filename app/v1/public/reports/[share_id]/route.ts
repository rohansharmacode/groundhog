import { getPublicReport } from "../../../../../lib/features-api";
import { pgFeatureDeps } from "../../../../../lib/features-db";
import { hydrateEnvFromSettings } from "../../../../../lib/settings";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** docs/api-v2.md D: GET /v1/public/reports/{share_id}. No key. Only runs the owner shared. Never takes a run id. */
export async function GET(_req: Request, ctx: { params: Promise<{ share_id: string }> }): Promise<Response> {
  const { share_id } = await ctx.params;
  await hydrateEnvFromSettings();
  try {
    return await getPublicReport(share_id, pgFeatureDeps);
  } catch {
    return Response.json({ error: "internal" }, { status: 500 });
  }
}
