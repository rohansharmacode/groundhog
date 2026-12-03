/** docs/api-v2.md A: runner models a caller may choose. Shared by POST /v1/runs and the MCP create_run tool. */
import { DEFAULT_RUNNER_MODEL, STUB_MODEL_ID } from "./anthropic-model";

export const ALLOWED_MODELS = ["claude-haiku-5-5", "claude-sonnet-5-5", "claude-opus-5-5"] as const;

export function isAllowedModel(m: unknown): m is (typeof ALLOWED_MODELS)[number] {
  return typeof m === "string" && (ALLOWED_MODELS as readonly string[]).includes(m);
}

/** Model of a request. Absent: the default. Not in the allow-list: null. */
export function parseModel(v: unknown): string | null {
  if (v === undefined) return DEFAULT_RUNNER_MODEL;
  return isAllowedModel(v) ? v : null;
}

/** Model id stored on the run. The stub (GROUNDHOG_MODEL_STUB=1) is always stored as "stub", never as a real model. */
export function runModel(requested: string): string {
  return process.env.GROUNDHOG_MODEL_STUB === "1" ? STUB_MODEL_ID : requested;
}

export function invalidModel(): Response {
  return Response.json({ error: "bad_request", code: "invalid_model", allowed: ALLOWED_MODELS }, { status: 400 });
}
