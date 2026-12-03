import { executeQuestion } from "../../../../../../../lib/runner";
import { getApiKeyResolver, getRunnerDeps, RunnerNotWiredError } from "../../../../../../../lib/runner-deps";

/** Section 10: POST /v1/runs/{id}/questions/{qid}/execute. 200 with the forecast, or 402. */
export async function POST(req: Request, ctx: { params: Promise<{ id: string; qid: string }> }): Promise<Response> {
  const { id, qid } = await ctx.params;
  const m = /^Bearer (gh_\S+)$/.exec(req.headers.get("authorization") ?? "");
  if (!m) return Response.json({ error: "unauthorized" }, { status: 401 });

  try {
    const accountId = await getApiKeyResolver()(m[1]);
    if (!accountId) return Response.json({ error: "unauthorized" }, { status: 401 });
    const deps = getRunnerDeps();
    const run = await deps.db.getRun(id);
    if (!run || run.account_id !== accountId) return Response.json({ error: "not_found" }, { status: 404 });

    const out = await executeQuestion(deps, id, qid);
    switch (out.kind) {
      case "forecast":
        return Response.json(out.forecast, { status: 200 });
      case "payment_required":
        return Response.json(out.body, { status: 402 });
      case "retry":
        return Response.json({ error: "retry", message: out.message }, { status: 503, headers: { "retry-after": "2" } });
      case "busy":
        return Response.json({ error: "busy" }, { status: 409 });
      case "not_found":
        return Response.json({ error: "not_found" }, { status: 404 });
      case "error":
        return Response.json({ error: "runner_error" }, { status: 500 });
    }
  } catch (e) {
    if (e instanceof RunnerNotWiredError) return Response.json({ error: "not_wired" }, { status: 501 });
    return Response.json({ error: "internal" }, { status: 500 });
  }
}
