import { getRolling } from "../../../../lib/rolling";
import { pgRollingDeps } from "../../../../lib/rolling-db";
import { hydrateEnvFromSettings } from "../../../../lib/settings";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** docs/rolling.md: GET /v1/rolling/{id}. Owner only. */
export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
  await hydrateEnvFromSettings();
  try {
    return await getRolling(req, (await ctx.params).id, pgRollingDeps);
  } catch {
    return Response.json({ error: "internal" }, { status: 500 });
  }
}
