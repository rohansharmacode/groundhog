import { postRolling } from "../../../lib/rolling";
import { pgRollingDeps } from "../../../lib/rolling-db";
import { CreateRunError } from "../../../lib/run-create";
import { hydrateEnvFromSettings } from "../../../lib/settings";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** docs/rolling.md: POST /v1/rolling {sets, model}. Owner only. */
export async function POST(req: Request): Promise<Response> {
  await hydrateEnvFromSettings();
  try {
    return await postRolling(req, pgRollingDeps);
  } catch (e) {
    if (e instanceof CreateRunError) return Response.json({ error: "bad_request", code: e.code }, { status: 400 });
    return Response.json({ error: "internal" }, { status: 500 });
  }
}
