import { accountFromRequest } from "../../../../../lib/auth";
import { submitForecast } from "../../../../../lib/byo-api";
import { pgStore } from "../../../../../lib/db";
import { getRunnerDeps, RunnerNotWiredError } from "../../../../../lib/runner-deps";
import { isValidId } from "../../../../../lib/guard";
import { hydrateEnvFromSettings } from "../../../../../lib/settings";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Section 10: POST /v1/runs/{id}/forecasts {question_id, probability} for bring-your-own agents. */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
  const { id } = await ctx.params;
  if (!isValidId(id)) return Response.json({ error: "not_found" }, { status: 404 });
  await hydrateEnvFromSettings();
  try {
    return await submitForecast(req, { runner: getRunnerDeps(), authenticate: (r) => accountFromRequest(r, pgStore) }, id);
  } catch (e) {
    if (e instanceof RunnerNotWiredError) return Response.json({ error: "not_wired" }, { status: 501 });
    console.error(`forecasts exception run=${id} message=${e instanceof Error ? e.message : String(e)}`);
    return Response.json({ error: "internal" }, { status: 500 });
  }
}
