import Anthropic from "@anthropic-ai/sdk";
import type { RunnerModel } from "./runner";

/** Section 4.7: default runner model, the current Haiku-class model. */
export const DEFAULT_RUNNER_MODEL = "claude-haiku-5-5";

/** Real model port. The SDK reads ANTHROPIC_API_KEY from the environment. Never log the key. */
export function anthropicModel(client: Anthropic = new Anthropic()): RunnerModel {
  return {
    createMessage: (params) => client.messages.create(params),
  };
}
