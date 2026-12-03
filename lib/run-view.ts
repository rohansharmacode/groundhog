/** Section 10: body of GET /v1/runs/{id}. Pure, so that the outcome rule is testable. */
import type { QuestionView, RunView } from "../app/lib/api";
import type { RunData } from "./runner-db";
import { scoreRun } from "./score";
import type { Question, Run } from "./types";

function hostOf(url: string): string | null {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return null;
  }
}

/** web_search queries of a transcript, in order. */
export function queriesOf(transcript: unknown[]): string[] {
  const out: string[] = [];
  for (const m of transcript as Array<{ role?: string; content?: unknown }>) {
    if (m?.role !== "assistant" || !Array.isArray(m.content)) continue;
    for (const b of m.content as Array<{ type?: string; name?: string; input?: { query?: unknown } }>) {
      if (b?.type === "tool_use" && b.name === "web_search" && typeof b.input?.query === "string") out.push(b.input.query);
    }
  }
  return out;
}

export function buildRunView(run: Run, questions: Question[], data: RunData): RunView {
  const rows = new Map(data.questions.map((r) => [r.question_id, r]));
  const forecasts = new Map(data.forecasts.map((f) => [f.question_id, f]));
  const inRun = questions.filter((q) => rows.has(q.id));
  const allDone = inRun.length > 0 && inRun.every((q) => rows.get(q.id)!.status === "done");

  const views: QuestionView[] = inRun.map((q) => {
    const row = rows.get(q.id)!;
    const served = data.served.filter((d) => d.question_id === q.id);
    const hosts = [...new Set(served.map((d) => hostOf(d.url)).filter((h): h is string => h !== null))];
    return {
      question_id: q.id,
      text: q.text,
      status: row.status,
      queries: queriesOf(row.transcript ?? []),
      hosts,
      probability: forecasts.get(q.id)?.probability ?? null,
      market_prob_at_as_of: q.market_prob_at_as_of,
      outcome: allDone ? q.outcome : null,
      docs_served: served.length,
      docs_leaked: served.filter((d) => d.leaked).length,
    };
  });

  const started = data.questions.some((r) => r.status !== "queued");
  const status: Run["status"] = allDone ? "done" : started && run.status === "created" ? "running" : run.status;
  const score = allDone
    ? scoreRun(inRun, data.forecasts, {
        docs_served: data.served.length,
        docs_leaked: data.served.filter((d) => d.leaked).length,
        credits_spent: data.credits_spent,
        keenable_cost_usd: data.keenable_cost_usd,
      })
    : null;
  return { run: { ...run, status }, questions: views, score, degraded: data.degraded === true, replay: false };
}
