import { describe, expect, it, vi } from "vitest";
import { ALLOWED_MODELS, MODEL_INFO, VERDA_MODELS, isAllowedModel, isVerdaModel, parseModel } from "../lib/models";
import { modelCostUsd, modelOptions } from "../lib/runner";
import { routedModel } from "../lib/runner-deps";
import { isContaminated, modelCutoff } from "../lib/guard";
import { verdaModel } from "../lib/anthropic-model";
import type { RunnerModel } from "../lib/runner";

const fake = () => ({ createMessage: vi.fn(async () => ({ content: [] }) as never) }) as unknown as RunnerModel & { createMessage: ReturnType<typeof vi.fn> };
const params = (model: string) => ({ model, max_tokens: 1, messages: [] }) as never;

describe("verda models", () => {
  it("allows the three ids and keeps haiku first", () => {
    for (const m of VERDA_MODELS) {
      expect(isAllowedModel(m)).toBe(true);
      expect(isVerdaModel(m)).toBe(true);
      expect(parseModel(m)).toBe(m);
      expect(MODEL_INFO[m].openWeight).toBe(true);
    }
    expect(isVerdaModel("claude-opus-5-5")).toBe(false);
    expect(parseModel("nope")).toBeNull();
    expect(ALLOWED_MODELS[0]).toBe("claude-haiku-5-5");
  });

  it("routes per call by model id and creates each client once", async () => {
    const a = fake();
    const v = fake();
    const makeA = vi.fn(() => a);
    const makeV = vi.fn(() => v);
    const port = routedModel(makeA, makeV);
    await port.createMessage(params("glm-5-4"));
    await port.createMessage(params("kimi-k3-1-pro"));
    await port.createMessage(params("claude-haiku-5-5"));
    await port.createMessage(params("claude-opus-5-5"));
    expect(v.createMessage).toHaveBeenCalledTimes(2);
    expect(a.createMessage).toHaveBeenCalledTimes(2);
    expect(makeA).toHaveBeenCalledTimes(1);
    expect(makeV).toHaveBeenCalledTimes(1);
  });

  it("verdaModel needs a key", () => {
    expect(() => verdaModel("")).toThrow(/VERDA_API_KEY/);
  });

  it("verdaModel streams and returns the final message", async () => {
    const msg = { id: "m1", content: [] };
    const finalMessage = vi.fn(async () => msg);
    const stream = vi.fn(() => ({ finalMessage }));
    const port = verdaModel("k", { messages: { stream } } as never);
    const out = await port.createMessage({ model: "glm-5-4", max_tokens: 1, messages: [], stream: false } as never);
    expect(out).toBe(msg);
    expect(stream).toHaveBeenCalledWith({ model: "glm-5-4", max_tokens: 1, messages: [] });
  });

  it("modelOptions", () => {
    expect(modelOptions("glm-5-4")).toEqual({ forcedToolChoice: false, maxTokens: 8192 });
    expect(modelOptions("kimi-k3-1-pro")).toEqual({ forcedToolChoice: false, thinking: { type: "enabled", budget_tokens: 2048 }, maxTokens: 8192 });
    expect(modelOptions("deepseek-4-1-flash-1017")).toEqual({ forcedToolChoice: false, thinking: { type: "disabled" }, maxTokens: 8192 });
    expect(modelOptions("claude-haiku-5-5").maxTokens).toBe(4096);
  });

  it("modelCostUsd for a Verda id", () => {
    expect(modelCostUsd("glm-5-4", 1_000_000, 1_000_000)).toBe("4.060000");
  });

  it("guard cutoffs", () => {
    expect(isContaminated("2026-09-01T00:00:00Z", "glm-5-4")).toBe(false);
    expect(isContaminated("2026-10-01T00:00:00Z", "kimi-k3-1-pro")).toBe(true);
    expect(isContaminated("2026-10-01T00:00:00Z", "deepseek-4-1-flash-1017")).toBe(true);
    expect(modelCutoff("claude-haiku-5-5")).toBe("2026-06-30T23:59:59Z");
    expect(modelCutoff("glm-5-4-x")).toBeNull();
  });
});
