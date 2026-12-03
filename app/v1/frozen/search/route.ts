import { accountFromRequest } from "../../../../lib/auth";
import { frozenSearch } from "../../../../lib/byo-api";
import { pgStore } from "../../../../lib/db";
import { getRunnerDeps, RunnerNotWiredError } from "../../../../lib/runner-deps";
import { hydrateEnvFromSettings } from "../../../../lib/settings";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Section 10: POST /v1/frozen/search for bring-your-own agents. 200 with credits_charged, 400, 402 or 503. */
export async function POST(req: Request): Promise<Response> {
  await hydrateEnvFromSettings();
  try {
    return await frozenSearch(req, { runner: getRunnerDeps(), authenticate: (r) => accountFromRequest(r, pgStore) });
  } catch (e) {
    if (e instanceof RunnerNotWiredError) return Response.json({ error: "not_wired" }, { status: 501 });
    console.error(`frozen search exception message=${e instanceof Error ? e.message : String(e)}`);
    return Response.json({ error: "internal" }, { status: 500 });
  }
}
