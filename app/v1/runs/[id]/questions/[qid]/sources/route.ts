import { getSources } from "../../../../../../../lib/features-api";
import { pgFeatureDeps } from "../../../../../../../lib/features-db";
import { hydrateEnvFromSettings } from "../../../../../../../lib/settings";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** docs/api-v2.md B: GET /v1/runs/{id}/questions/{qid}/sources. Run owner only. */
export async function GET(req: Request, ctx: { params: Promise<{ id: string; qid: string }> }): Promise<Response> {
  const { id, qid } = await ctx.params;
  await hydrateEnvFromSettings();
  try {
    return await getSources(req, id, qid, pgFeatureDeps);
  } catch {
    return Response.json({ error: "internal" }, { status: 500 });
  }
}
