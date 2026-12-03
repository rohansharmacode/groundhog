import Anthropic from "@anthropic-ai/sdk";
import type { RunnerModel } from "./runner";

/** Section 4.7: default runner model, the current Haiku-class model. */
export const DEFAULT_RUNNER_MODEL = "claude-haiku-5-5";

/** Real model port. The SDK reads ANTHROPIC_API_KEY from the environment. Never log the key. */
/** One model call ends well inside the runner lease (LEASE_MS, 5 minutes): 60 s per try, one retry. */
export function anthropicModel(client: Anthropic = new Anthropic({ timeout: 60_000, maxRetries: 1 })): RunnerModel {
  return {
    createMessage: (params) => client.messages.create(params),
  };
}

/**
 * Verda Inference API speaks the Anthropic Messages API. Base URL has no /v1: the SDK adds /v1/messages.
 * Verda cuts non-streamed requests at 60 s, and GLM always reasons, so it is slow. Verda allows streamed
 * responses up to 20 minutes. So we stream and wait for the final Message. Client timeout is 150 s, which
 * fits the execute route (maxDuration 300 s) with no retry. The result has the same shape as messages.create.
 */
export function verdaModel(
  apiKey: string | undefined = process.env.VERDA_API_KEY,
  client?: Pick<Anthropic, "messages">,
): RunnerModel {
  if (!apiKey) throw new Error("VERDA_API_KEY is not set");
  const c = client ?? new Anthropic({ baseURL: "https://inference.verda.com", apiKey, timeout: 150_000, maxRetries: 0 });
  return {
    createMessage: (params) => {
      const { stream: _stream, ...rest } = params as typeof params & { stream?: unknown };
      return c.messages.stream(rest).finalMessage();
    },
  };
}

/** Model id stored on runs made with the stub. Never shown as a real model. */
export const STUB_MODEL_ID = "stub";

/**
 * Test stub, selected by GROUNDHOG_MODEL_STUB=1. No API key needed.
 * Turn 1: one web_search from the question text. Next turn: a fixed forecast.
 */
export function stubModel(): RunnerModel {
  let n = 0;
  return {
    async createMessage(params) {
      const first = JSON.stringify(params.messages[0]?.content ?? "");
      const text = (/Question: (.*?)(\\n|\\\\n|")/.exec(first)?.[1] ?? "news").slice(0, 120);
      const hasResult = JSON.stringify(params.messages).includes('"tool_result"');
      const id = `toolu_stub_${Date.now()}_${n++}`;
      const content = hasResult
        ? [{ type: "tool_use", id, name: "submit_forecast", input: { probability: 0.4, rationale: "Stub forecast. Not a real model." } }]
        : [{ type: "tool_use", id, name: "web_search", input: { query: text, max_results: 3 } }];
      return {
        id: `msg_stub_${n}`,
        type: "message",
        role: "assistant",
        model: STUB_MODEL_ID,
        content,
        stop_reason: "tool_use",
        stop_sequence: null,
        usage: { input_tokens: 0, output_tokens: 0 },
      } as unknown as Awaited<ReturnType<RunnerModel["createMessage"]>>;
    },
  };
}
