import { DEFAULT_RUNNER_MODEL } from "../../../lib/anthropic-model";
import { accountFromRequest, unauthorized } from "../../../lib/auth";
import { pgStore } from "../../../lib/db";
import { CreateRunError, createRunFromSet } from "../../../lib/run-create";
import type { Run } from "../../../lib/types";
import { hydrateEnvFromSettings } from "../../../lib/settings";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const bad = (code: string) => Response.json({ error: "bad_request", code }, { status: 400 });

/** Section 10: POST /v1/runs {set_id, mode, model}. The server takes as_of from the set, never from the caller. */
export async function POST(req: Request): Promise<Response> {
  await hydrateEnvFromSettings();
  try {
    const account = await accountFromRequest(req, pgStore);
    if (!account) return unauthorized();
    let body: Record<string, unknown>;
    try {
      body = (await req.json()) as Record<string, unknown>;
    } catch {
      return bad("invalid_json");
    }
    if (!body || typeof body !== "object") return bad("invalid_json");
    if ("as_of" in body) return bad("as_of_not_allowed");
    const setId = typeof body.set_id === "string" ? body.set_id : "";
    const mode = body.mode;
    if (mode !== "frozen" && mode !== "live") return bad("invalid_mode");
    // A stub run is always labelled "stub", so it is never shown as a real model run.
    const model = process.env.GROUNDHOG_MODEL_STUB === "1" ? "stub" : body.model === undefined ? DEFAULT_RUNNER_MODEL : body.model;
    if (typeof model !== "string" || !/^[a-z0-9.-]{1,64}$/.test(model)) return bad("invalid_model");

    let run: Run;
    try {
      ({ run } = await createRunFromSet(account.id, setId, mode, model));
    } catch (e) {
      if (e instanceof CreateRunError) {
        if (e.code === "set_mixed_as_of") return Response.json({ error: "set_mixed_as_of" }, { status: 500 });
        return bad(e.code);
      }
      throw e;
    }
    return Response.json(run, { status: 201 });
  } catch {
    return Response.json({ error: "internal" }, { status: 500 });
  }
}
