import { DEFAULT_RUNNER_MODEL } from "../../../lib/anthropic-model";
import { accountFromRequest } from "../../../lib/auth";
import { pgStore } from "../../../lib/db";
import { isValidId } from "../../../lib/guard";
import { handleMcp, type McpDeps } from "../../../lib/mcp-server";
import { buildRunView } from "../../../lib/run-view";
import { getRunRow, loadRunData, questionSet } from "../../../lib/runner-db";
import { createRunFromSet } from "../../../lib/run-create";
import { getRunnerDeps, RunnerNotWiredError } from "../../../lib/runner-deps";
import { hydrateEnvFromSettings } from "../../../lib/settings";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function liveDeps(): McpDeps {
  return {
    byo: { runner: getRunnerDeps() },
    authenticate: (r) => accountFromRequest(r, pgStore),
    async createRun(accountId, setId) {
      const model = process.env.GROUNDHOG_MODEL_STUB === "1" ? "stub" : DEFAULT_RUNNER_MODEL;
      return createRunFromSet(accountId, setId, "frozen", model);
    },
    async getRunView(accountId, runId) {
      if (!isValidId(runId)) return null;
      const run = await getRunRow(runId);
      if (!run || run.account_id !== accountId) return null;
      const [questions, data] = await Promise.all([questionSet(run.set_id), loadRunData(runId)]);
      return buildRunView(run, questions, data);
    },
    async getBalance(accountId) {
      const acc = await pgStore.getAccount(accountId);
      return { balance: String(acc?.balance_cached ?? 0) };
    },
  };
}

async function handle(req: Request): Promise<Response> {
  try {
    await hydrateEnvFromSettings();
    return await handleMcp(req, liveDeps());
  } catch (e) {
    if (e instanceof RunnerNotWiredError) return Response.json({ error: "not_wired" }, { status: 501 });
    return Response.json({ error: "internal" }, { status: 500 });
  }
}

export { handle as POST, handle as GET, handle as DELETE };
