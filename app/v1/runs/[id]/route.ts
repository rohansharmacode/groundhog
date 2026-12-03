import { accountFromRequest, unauthorized } from "../../../../lib/auth";
import { pgStore } from "../../../../lib/db";
import { getRunRow, loadRunData, questionSet } from "../../../../lib/runner-db";
import { buildRunView } from "../../../../lib/run-view";
import { isValidId } from "../../../../lib/guard";
import { hydrateEnvFromSettings } from "../../../../lib/settings";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Section 10: GET /v1/runs/{id}. Status per question, score card, audit counts. Outcomes hidden until every question is done. */
export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
  const { id } = await ctx.params;
  // Before any DB call: an id with a NUL or other odd byte is not a run.
  if (!isValidId(id)) return Response.json({ error: "not_found" }, { status: 404 });
  await hydrateEnvFromSettings();
  try {
    const account = await accountFromRequest(req, pgStore);
    if (!account) return unauthorized();
    const run = await getRunRow(id);
    if (!run || run.account_id !== account.id) return Response.json({ error: "not_found" }, { status: 404 });
    const [questions, data] = await Promise.all([questionSet(run.set_id), loadRunData(id)]);
    return Response.json(buildRunView(run, questions, data));
  } catch {
    return Response.json({ error: "internal" }, { status: 500 });
  }
}
