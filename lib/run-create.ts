/** Shared run creation for POST /v1/runs and the MCP create_run tool. as_of comes from the set only. */
import { randomUUID } from "node:crypto";
import { isContaminated } from "./guard";
import { parseModel, runModel } from "./models";
import { defaultMeterDeps, recoverAccount } from "./meter";
import { insertRun, questionSet } from "./runner-db";
import type { Question, Run } from "./types";

export type CreateRunErrorCode = "unknown_set" | "empty_set" | "set_mixed_as_of" | "invalid_model";
export class CreateRunError extends Error {
  constructor(public code: CreateRunErrorCode) {
    super(code);
  }
}

export async function createRunFromSet(
  accountId: string,
  setId: string,
  mode: Run["mode"],
  requestedModel: unknown,
): Promise<{ run: Run; questions: Question[] }> {
  // docs/api-v2.md A: model from the allow-list only, checked before any DB call.
  const allowed = parseModel(requestedModel);
  if (allowed === null) throw new CreateRunError("invalid_model");
  const model = runModel(allowed);
  let questions: Question[];
  try {
    questions = await questionSet(setId);
  } catch {
    throw new CreateRunError("unknown_set");
  }
  if (questions.length === 0) throw new CreateRunError("empty_set");
  const asOf = questions[0].as_of;
  if (questions.some((q) => q.as_of !== asOf)) throw new CreateRunError("set_mixed_as_of");
  const run: Run = {
    id: `run_${randomUUID()}`,
    account_id: accountId,
    set_id: setId,
    as_of: asOf,
    mode,
    model,
    status: "created",
    contaminated: isContaminated(asOf, model),
  };
  // Section 9 step 8 at run start. A CREEM outage must not block the run: the runner also sweeps per question.
  try {
    await recoverAccount(defaultMeterDeps(), accountId);
  } catch (e) {
    console.error("run start recovery failed:", e instanceof Error ? e.message : "error");
  }
  await insertRun(run, questions.map((q) => q.id));
  return { run, questions };
}
