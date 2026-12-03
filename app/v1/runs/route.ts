import { randomUUID } from "node:crypto";
import { STUB_MODEL_ID } from "../../../lib/anthropic-model";
import { invalidModel, parseModel } from "../../../lib/features-api";
import { accountFromRequest, unauthorized } from "../../../lib/auth";
import { pgStore } from "../../../lib/db";
import { isContaminated } from "../../../lib/guard";
import { defaultMeterDeps, recoverAccount } from "../../../lib/meter";
import { insertRun, questionSet } from "../../../lib/runner-db";
import type { Question, Run } from "../../../lib/types";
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
    // docs/api-v2.md A: model from the allow-list only. A stub run is always labelled "stub", never a real model run.
    const requested = parseModel(body.model);
    if (requested === null) return invalidModel();
    const model = process.env.GROUNDHOG_MODEL_STUB === "1" ? STUB_MODEL_ID : requested;

    let questions: Question[];
    try {
      questions = await questionSet(setId);
    } catch {
      return bad("unknown_set");
    }
    if (questions.length === 0) return bad("empty_set");
    const asOf = questions[0].as_of;
    if (questions.some((q) => q.as_of !== asOf)) return Response.json({ error: "set_mixed_as_of" }, { status: 500 });

    const run: Run = {
      id: `run_${randomUUID()}`,
      account_id: account.id,
      set_id: setId,
      as_of: asOf,
      mode,
      model,
      status: "created",
      contaminated: isContaminated(asOf, model),
    };

    // Section 9 step 8 at run start. A CREEM outage must not block the run: the runner also sweeps per question.
    try {
      await recoverAccount(defaultMeterDeps(), account.id);
    } catch (e) {
      console.error("run start recovery failed:", e instanceof Error ? e.message : "error");
    }

    await insertRun(run, questions.map((q) => q.id));
    return Response.json(run, { status: 201 });
  } catch {
    return Response.json({ error: "internal" }, { status: 500 });
  }
}
