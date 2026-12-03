import { randomUUID } from "node:crypto";
import { DEFAULT_RUNNER_MODEL } from "../../../lib/anthropic-model";
import { accountFromRequest } from "../../../lib/auth";
import { createCheckout, PACKS } from "../../../lib/creem";
import { pgStore } from "../../../lib/db";
import { isContaminated, isValidId } from "../../../lib/guard";
import { handleMcp, type McpDeps } from "../../../lib/mcp-server";
import { defaultMeterDeps, recoverAccount } from "../../../lib/meter";
import { buildRunView } from "../../../lib/run-view";
import { getRunRow, insertRun, loadRunData, questionSet } from "../../../lib/runner-db";
import { getRunnerDeps, RunnerNotWiredError } from "../../../lib/runner-deps";
import { hydrateEnvFromSettings } from "../../../lib/settings";
import type { Run } from "../../../lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function liveDeps(): McpDeps {
  return {
    byo: { runner: getRunnerDeps() },
    authenticate: (r) => accountFromRequest(r, pgStore),
    async createRun(accountId, setId) {
      const questions = await questionSet(setId).catch(() => {
        throw new Error("unknown_set");
      });
      if (questions.length === 0) throw new Error("unknown_set");
      const asOf = questions[0].as_of;
      const model = process.env.GROUNDHOG_MODEL_STUB === "1" ? "stub" : DEFAULT_RUNNER_MODEL;
      const run: Run = {
        id: `run_${randomUUID()}`, account_id: accountId, set_id: setId, as_of: asOf,
        mode: "frozen", model, status: "created", contaminated: isContaminated(asOf, model),
      };
      try {
        await recoverAccount(defaultMeterDeps(), accountId);
      } catch {
        // A CREEM outage must not block the run.
      }
      await insertRun(run, questions.map((q) => q.id));
      return { run, questions };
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
    checkoutUrl: async (accountId) => (await createCheckout(PACKS[0].id, null, accountId)).checkout_url,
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
