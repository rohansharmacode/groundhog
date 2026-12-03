import type { ToolCall, ToolCallKind } from "./types";

/** Owns section 9: reserve, settle, reverse. */
export async function reserve(_key: string, _runId: string, _questionId: string, _kind: ToolCallKind): Promise<ToolCall> {
  throw new Error("not implemented");
}

export async function settle(_key: string, _keenableCostUsd: number, _result: unknown): Promise<ToolCall> {
  throw new Error("not implemented");
}

export async function reverse(_key: string): Promise<ToolCall> {
  throw new Error("not implemented");
}
