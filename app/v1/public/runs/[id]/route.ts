import { getPublicRun } from "../../../../../lib/features-api";
import { pgFeatureDeps } from "../../../../../lib/features-db";
import { hydrateEnvFromSettings } from "../../../../../lib/settings";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** docs/api-v2.md D: GET /v1/public/runs/{id}. No auth: the run UUID is the capability. No account data. */
export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
  const { id } = await ctx.params;
  await hydrateEnvFromSettings();
  try {
    return await getPublicRun(id, pgFeatureDeps);
  } catch {
    return Response.json({ error: "internal" }, { status: 500 });
  }
}
