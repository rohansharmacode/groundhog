/**
 * Fleet worker. Runs inside one boat sandbox (or locally) with tsx:
 *   tsx fleet/worker.ts --slice slice.json --concurrency 8 --out out.json
 *   tsx fleet/worker.ts --sets 2026-06-01-mixed --limit-per-set 3 --models claude-haiku-5-5
 * It runs lib/runner.ts executeQuestion for each item with an in-memory db, a pass-through meter
 * (outside CREEM billing), the real Keenable adapter in frozen mode, and the real model
 * (or the stub when GROUNDHOG_MODEL_STUB=1). It writes one JSON result per item.
 * Secrets come only from the process env. This file never writes them to disk.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { dirname } from "node:path";
import { anthropicModel, stubModel } from "../lib/anthropic-model";
import { BLOCKED_HOSTS } from "../lib/guard";
import { keenableFromEnv, type Keenable } from "../lib/keenable";
import { loadQuestionSet } from "../lib/questions";
import Anthropic from "@anthropic-ai/sdk";
import { executeQuestion, modelCostUsd, type RunnerDeps, type RunnerModel } from "../lib/runner";
import { keenableAdapter } from "../lib/runner-deps";
import type { Question, Run } from "../lib/types";
import { MemoryRunnerDb, PassThroughMeter } from "./memory-db";
import { buildWorkload, DEFAULT_MODELS, DEFAULT_SETS, pool, sumUsd, type ItemResult, type WorkItem, type WorkerOutput } from "./plan";

/** Runner attempts per item. A "retry" outcome (for example a model 429) resumes the saved transcript. */
const MAX_ATTEMPTS = 5;
/** SDK retries per model call. The Anthropic SDK backs off and honors retry-after on 429 and 529. */
const MODEL_MAX_RETRIES = 6;

/** Wait before runner attempt n+1: 5 s, 10 s, 20 s, 40 s, capped at 60 s, plus jitter. Spreads a fleet-wide 429 burst. */
export function retryDelayMs(attempt: number): number {
  return Math.min(60_000, 5000 * 2 ** (attempt - 1)) + Math.random() * 2000;
}

function arg(argv: string[], name: string): string | undefined {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : undefined;
}

export function runId(it: WorkItem): string {
  return `fleet_${it.set_id}_${it.model}_${it.question_id}`;
}

/** Build the runner ports. Exported for tests: a fake keenable and model can be passed in. */
export function workerDeps(opts: { stub: boolean; keenable?: RunnerDeps["keenable"]; model?: RunnerModel }) {
  const db = new MemoryRunnerDb();
  const meter = new PassThroughMeter();
  let k: Keenable | null = null;
  const keenable =
    opts.keenable ??
    keenableAdapter(
      () => (k ??= keenableFromEnv({ blockedHosts: BLOCKED_HOSTS })),
      async () => {
        /* no replay rows in the bench */
      },
    );
  const model = opts.model ?? (opts.stub ? stubModel() : anthropicModel(new Anthropic({ timeout: 60_000, maxRetries: MODEL_MAX_RETRIES })));
  const deps: RunnerDeps = { db, meter, keenable, model };
  return { db, meter, deps };
}

/** Run every item. Never throws for one item: the error goes into its result. */
export async function runItems(
  items: WorkItem[],
  questions: Map<string, Question>,
  concurrency: number,
  w: ReturnType<typeof workerDeps>,
  stub: boolean,
  log: (s: string) => void = () => {},
): Promise<ItemResult[]> {
  for (const it of items) {
    const q = questions.get(`${it.set_id}/${it.question_id}`);
    if (!q) continue;
    const run: Run = {
      id: runId(it), account_id: "fleet-bench", set_id: it.set_id, as_of: q.as_of,
      mode: "frozen", model: it.model, status: "running", contaminated: false,
    };
    w.db.addRun(run, [q]);
  }
  let done = 0;
  return pool(items, concurrency, async (it) => {
    const q = questions.get(`${it.set_id}/${it.question_id}`);
    const start = Date.now();
    const base = {
      ...it, stub, probability: null, outcome: q?.outcome ?? null, brier: null, input_tokens: 0, output_tokens: 0,
      model_cost_usd: "0.000000", keenable_cost_usd: "0.000000", tool_calls: 0, start_ms: start, end_ms: start, attempts: 0,
    };
    if (!q) return { ...base, error: "question not found" } satisfies ItemResult;
    const id = runId(it);
    let error: string | null = null;
    let probability: number | null = null;
    let attempts = 0;
    for (; attempts < MAX_ATTEMPTS; ) {
      attempts++;
      let out;
      try {
        out = await executeQuestion(w.deps, id, it.question_id);
      } catch (e) {
        out = { kind: "error" as const, message: e instanceof Error ? e.message : String(e) };
      }
      if (out.kind === "forecast") {
        probability = out.forecast.probability;
        error = null;
        break;
      }
      error = "message" in out ? `${out.kind}: ${out.message}` : out.kind;
      if (out.kind !== "retry") break;
      if (attempts < MAX_ATTEMPTS) await new Promise((r) => setTimeout(r, retryDelayMs(attempts)));
    }
    const row = await w.db.getRunQuestion(id, it.question_id);
    const inTok = row?.usage?.input_tokens ?? 0;
    const outTok = row?.usage?.output_tokens ?? 0;
    const end = Date.now();
    done++;
    log(`[${done}/${items.length}] ${it.set_id} ${it.question_id} ${it.model} ${probability ?? "-"} ${error ?? ""} ${end - start} ms`);
    return {
      ...base,
      probability,
      brier: probability !== null ? (probability - q.outcome) ** 2 : null,
      input_tokens: inTok,
      output_tokens: outTok,
      // From token usage, so a failed item still shows what its model turns cost.
      model_cost_usd: modelCostUsd(it.model, inTok, outTok),
      keenable_cost_usd: sumUsd(w.meter.costs.get(id) ?? []),
      tool_calls: w.meter.calls.get(id) ?? 0,
      end_ms: end,
      attempts,
      error: error ? error.slice(0, 300) : null,
    } satisfies ItemResult;
  });
}

async function main() {
  const argv = process.argv.slice(2);
  const stub = process.env.GROUNDHOG_MODEL_STUB === "1";
  const concurrency = Math.max(1, Number(arg(argv, "concurrency") ?? 1));
  const outPath = arg(argv, "out");
  const slicePath = arg(argv, "slice");

  if (!process.env.KEENABLE_API_KEY) throw new Error("KEENABLE_API_KEY is not set");
  if (!stub && !process.env.ANTHROPIC_API_KEY) throw new Error("ANTHROPIC_API_KEY is not set (or set GROUNDHOG_MODEL_STUB=1)");

  let items: WorkItem[];
  const sets = new Set<string>();
  if (slicePath) {
    items = JSON.parse(readFileSync(slicePath, "utf8")) as WorkItem[];
    items.forEach((i) => sets.add(i.set_id));
  } else {
    const wanted = (arg(argv, "sets") ?? DEFAULT_SETS.join(",")).split(",").filter(Boolean);
    wanted.forEach((s) => sets.add(s));
    const ids: Record<string, string[]> = {};
    for (const s of wanted) ids[s] = (await loadQuestionSet(s)).map((q) => q.id);
    const limit = arg(argv, "limit-per-set");
    items = buildWorkload(ids, wanted, (arg(argv, "models") ?? DEFAULT_MODELS.join(",")).split(","), limit ? Number(limit) : undefined);
  }
  const questions = new Map<string, Question>();
  for (const s of sets) for (const q of await loadQuestionSet(s)) questions.set(`${s}/${q.id}`, q);

  const started = Date.now();
  const w = workerDeps({ stub });
  const results = await runItems(items, questions, concurrency, w, stub, (s) => process.stderr.write(s + "\n"));
  const out: WorkerOutput = { host: hostname(), stub, concurrency, started_ms: started, finished_ms: Date.now(), items: results };
  const json = JSON.stringify(out);
  if (outPath) {
    mkdirSync(dirname(outPath), { recursive: true });
    writeFileSync(outPath, json);
  } else {
    process.stdout.write(json + "\n");
  }
  const errs = results.filter((r) => r.error).length;
  process.stderr.write(`worker done: ${results.length} items, ${errs} errors, ${out.finished_ms - started} ms, stub=${stub}\n`);
}

if (process.argv[1] && /fleet[\\/]worker\.ts$/.test(process.argv[1])) {
  main().catch((e) => {
    process.stderr.write(`worker failed: ${e instanceof Error ? e.message : String(e)}\n`);
    process.exit(1);
  });
}
