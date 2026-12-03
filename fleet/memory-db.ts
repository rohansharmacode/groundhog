import { randomUUID } from "node:crypto";
import type { Decimal, Forecast, Question, Run, ServedDocument } from "../lib/types";
import type { BillableCall, MeterOutcome, MeterRequest } from "../lib/meter";
import type { RunnerDb, RunnerMeter, RunnerRunQuestion } from "../lib/runner";

/**
 * In-memory RunnerDb for the fleet worker. One process, no Postgres.
 * Same contract as lib/runner-db.ts: claim only from queued, paused_payment, error or a stale running row;
 * every claim sets a new token; save and finish write only while the row holds the token.
 */
export class MemoryRunnerDb implements RunnerDb {
  runs = new Map<string, Run>();
  questions = new Map<string, Question>();
  rows = new Map<string, RunnerRunQuestion & { claimed_at: number | null }>();
  forecasts = new Map<string, Forecast>();
  served: ServedDocument[] = [];

  constructor(private readonly now: () => number = Date.now) {}

  private k(a: string, b: string) {
    return `${a}\u0000${b}`;
  }

  addRun(run: Run, questions: Question[]): void {
    this.runs.set(run.id, run);
    for (const q of questions) {
      this.questions.set(this.k(q.set_id, q.id), q);
      this.rows.set(this.k(run.id, q.id), {
        run_id: run.id, question_id: q.id, status: "queued", transcript: [], pending_tool_use: null, usage: null, claim_token: null, claimed_at: null,
      });
    }
  }

  async getRun(runId: string) {
    return this.runs.get(runId) ?? null;
  }
  async getQuestion(setId: string, questionId: string) {
    return this.questions.get(this.k(setId, questionId)) ?? null;
  }
  async getRunQuestion(runId: string, questionId: string) {
    const r = this.rows.get(this.k(runId, questionId));
    return r ? structuredClone(r) : null;
  }
  async claimRunQuestion(runId: string, questionId: string, leaseMs: number) {
    const r = this.rows.get(this.k(runId, questionId));
    if (!r) return null;
    const stale = r.status === "running" && (r.claimed_at === null || this.now() - r.claimed_at > leaseMs);
    if (!(r.status === "queued" || r.status === "paused_payment" || r.status === "error" || stale)) return null;
    r.status = "running";
    r.claimed_at = this.now();
    r.claim_token = randomUUID();
    return structuredClone(r);
  }
  async saveRunQuestion(row: RunnerRunQuestion, claimToken: string) {
    const r = this.rows.get(this.k(row.run_id, row.question_id));
    if (!r || r.claim_token !== claimToken) return false;
    r.status = row.status;
    r.transcript = structuredClone(row.transcript);
    r.pending_tool_use = structuredClone(row.pending_tool_use);
    r.usage = row.usage ? { ...row.usage } : null;
    if (row.status === "running") r.claimed_at = this.now();
    return true;
  }
  async finishRunQuestion(row: RunnerRunQuestion, forecast: Forecast, claimToken: string) {
    const r = this.rows.get(this.k(row.run_id, row.question_id));
    if (!r || r.claim_token !== claimToken) return false;
    r.status = "done";
    r.transcript = structuredClone(row.transcript);
    r.pending_tool_use = null;
    r.usage = row.usage ? { ...row.usage } : null;
    this.forecasts.set(this.k(row.run_id, row.question_id), { ...forecast });
    return true;
  }
  async getForecast(runId: string, questionId: string) {
    return this.forecasts.get(this.k(runId, questionId)) ?? null;
  }
  async saveServedDocuments(rows: ServedDocument[]) {
    this.served.push(...rows);
  }
}

/**
 * Pass-through meter. This bench is outside CREEM billing: no reserve, no debit, no credits.
 * It calls fn once and returns the outcome shape that the runner expects.
 * A throw maps to 502 upstream_failed, the same code the real meter gives after a reverse,
 * so the runner tells the model "not billed" and goes on.
 * It also records the Keenable cost of each call per run, for the report.
 */
export class PassThroughMeter implements RunnerMeter {
  costs = new Map<string, Array<Decimal | null>>();
  calls = new Map<string, number>();
  private seq = 0;

  async call<T>(req: MeterRequest, fn: BillableCall<T>): Promise<MeterOutcome<T>> {
    const key = `${req.runId}:${req.questionId}:${req.toolUseId}`;
    this.calls.set(req.runId, (this.calls.get(req.runId) ?? 0) + 1);
    try {
      const r = await fn();
      this.costs.set(req.runId, [...(this.costs.get(req.runId) ?? []), r.cost_usd]);
      return { ok: true, status: 200, result: r.result, credits_charged: 0, tool_call_id: `${key}#${++this.seq}`, replayed: false };
    } catch (e) {
      const msg = e instanceof Error ? e.message : "call failed";
      return { ok: false, status: 502, body: { error: msg.slice(0, 200), code: "upstream_failed", retryable: true } };
    }
  }

  async recoverQuestion(): Promise<void> {
    /* nothing is ever reserved or debited */
  }
}
