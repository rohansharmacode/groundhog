import { accountFromRequest, unauthorized } from "../../../../../../../lib/auth";
import { pgStore } from "../../../../../../../lib/db";
import { executeQuestion } from "../../../../../../../lib/runner";
import { getRunnerDeps, RunnerNotWiredError } from "../../../../../../../lib/runner-deps";
import { isValidId } from "../../../../../../../lib/guard";
import { hydrateEnvFromSettings } from "../../../../../../../lib/settings";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

/** Section 10: POST /v1/runs/{id}/questions/{qid}/execute. 200 with the forecast, 402, or 503 to retry. */
export async function POST(req: Request, ctx: { params: Promise<{ id: string; qid: string }> }): Promise<Response> {
  const { id, qid } = await ctx.params;
  // Before any DB call: an id with a NUL or other odd byte is not a run or a question.
  if (!isValidId(id) || !isValidId(qid)) return Response.json({ error: "not_found" }, { status: 404 });
  await hydrateEnvFromSettings();
  try {
    const account = await accountFromRequest(req, pgStore);
    if (!account) return unauthorized();
    const deps = getRunnerDeps();
    const run = await deps.db.getRun(id);
    if (!run || run.account_id !== account.id) return Response.json({ error: "not_found" }, { status: 404 });

    const out = await executeQuestion(deps, id, qid);
    switch (out.kind) {
      case "forecast":
        return Response.json(out.forecast, { status: 200 });
      case "payment_required":
        return Response.json(out.body, { status: 402 });
      case "retry":
        console.error(`execute retry run=${id} qid=${qid} message=${out.message}`);
        return Response.json({ error: "retry", retryable: true }, { status: 503, headers: { "retry-after": "2" } });
      case "busy":
        return Response.json({ error: "busy" }, { status: 409 });
      case "not_found":
        return Response.json({ error: "not_found" }, { status: 404 });
      case "error":
        console.error(`execute error run=${id} qid=${qid} message=${out.message}`);
        return Response.json({ error: "runner_error" }, { status: 500 });
    }
  } catch (e) {
    if (e instanceof RunnerNotWiredError) return Response.json({ error: "not_wired" }, { status: 501 });
    console.error(`execute exception run=${id} qid=${qid} message=${e instanceof Error ? e.message : String(e)}`);
    return Response.json({ error: "internal" }, { status: 500 });
  }
}
