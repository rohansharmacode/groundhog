/** docs/api-v2.md A: runner models a caller may choose. Shared by POST /v1/runs and the MCP create_run tool. */
import { DEFAULT_RUNNER_MODEL, STUB_MODEL_ID } from "./anthropic-model";

/** Open-weight models served on the Verda Inference API (Anthropic Messages format). */
export const VERDA_MODELS = ["glm-5-4", "kimi-k3-1-pro", "deepseek-4-1-flash-1017"] as const;

export const ALLOWED_MODELS = ["claude-haiku-5-5", "claude-sonnet-5-5", "claude-opus-5-5", ...VERDA_MODELS] as const;

export function isVerdaModel(m: unknown): m is (typeof VERDA_MODELS)[number] {
  return typeof m === "string" && (VERDA_MODELS as readonly string[]).includes(m);
}

/** Display data for the UI. */
export const MODEL_INFO: Record<(typeof ALLOWED_MODELS)[number], { label: string; provider: string; openWeight: boolean }> = {
  "claude-haiku-5-5": { label: "Claude Haiku 5.5", provider: "Anthropic", openWeight: false },
  "claude-sonnet-5-5": { label: "Claude Sonnet 5.5", provider: "Anthropic", openWeight: false },
  "claude-opus-5-5": { label: "Claude Opus 5.5", provider: "Anthropic", openWeight: false },
  "glm-5-4": { label: "GLM 5.4", provider: "Z.ai via Verda", openWeight: true },
  "kimi-k3-1-pro": { label: "Kimi K3.1 Pro", provider: "Moonshot via Verda", openWeight: true },
  "deepseek-4-1-flash-1017": { label: "DeepSeek V4.1 Flash", provider: "DeepSeek via Verda", openWeight: true },
};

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
