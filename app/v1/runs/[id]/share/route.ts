import { postShare } from "../../../../../lib/features-api";
import { pgFeatureDeps } from "../../../../../lib/features-db";
import { hydrateEnvFromSettings } from "../../../../../lib/settings";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** docs/api-v2.md D: POST /v1/runs/{id}/share. Owner key only. Idempotent. */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
  const { id } = await ctx.params;
  await hydrateEnvFromSettings();
  try {
    return await postShare(req, id, pgFeatureDeps);
  } catch {
    return Response.json({ error: "internal" }, { status: 500 });
  }
}
