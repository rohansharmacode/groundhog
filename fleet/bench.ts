/**
 * Backtest fleet on boat. Orchestrator: runs here or on a laptop with `pnpm fleet:bench`.
 *
 * 1. prepare: one source sandbox gets `git archive HEAD` and `pnpm install --frozen-lockfile`,
 *    then boat saves it as a saved snapshot.
 * 2. baseline A: one sandbox from the snapshot, whole workload, concurrency 1 (the hosted app today).
 * 3. baseline B: one sandbox from the snapshot, whole workload, concurrency C (async on one VM).
 * 4. fleet: F sandboxes from the snapshot, workload split evenly, concurrency C on each.
 * Every number in fleet/results comes from this run. A stub-model run is labeled stub everywhere.
 * Secrets go only into per-command env (boat does not keep it). They are never written to a sandbox disk.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { loadQuestionSet } from "../lib/questions";
import { BoatClient, loadBoatKey, redact, StartPacer, type Sandbox } from "./boat";
import {
  BOAT_USD_PER_HOUR, brierTable, buildWorkload, DEFAULT_MODELS, DEFAULT_SETS, splitEven, sumUsd, vmCostUsd,
  type BrierRow, type ItemResult, type WorkerOutput, type WorkItem,
} from "./plan";

// ---------------------------------------------------------------- flags

interface Flags {
  models: string[];
  sets: string[];
  limitPerSet?: number;
  fleetSize: number;
  concurrency: number;
  skipBaseline: boolean;
  only?: "prepare" | "baseline" | "fleet";
  stubModel: boolean;
  keep: boolean;
  type: string;
  startsPerMinute: number;
  snapshot?: string;
  ttlSeconds: number;
}

function parseFlags(argv: string[]): Flags {
  const get = (n: string) => {
    const i = argv.indexOf(`--${n}`);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const has = (n: string) => argv.includes(`--${n}`);
  const only = get("only");
  if (only && !["prepare", "baseline", "fleet"].includes(only)) throw new Error("--only takes prepare, baseline or fleet");
  const stub = has("stub-model");
  const f: Flags = {
    models: stub ? ["stub"] : (get("models") ?? DEFAULT_MODELS.join(",")).split(",").filter(Boolean),
    sets: (get("sets") ?? DEFAULT_SETS.join(",")).split(",").filter(Boolean),
    limitPerSet: get("limit-per-set") ? Number(get("limit-per-set")) : undefined,
    fleetSize: Number(get("fleet-size") ?? 30),
    concurrency: Number(get("concurrency") ?? 8),
    skipBaseline: has("skip-baseline"),
    only: only as Flags["only"],
    stubModel: stub,
    keep: has("keep") || only === "prepare",
    type: get("type") ?? "default",
    startsPerMinute: Number(get("starts-per-minute") ?? 25),
    snapshot: get("snapshot"),
    ttlSeconds: Number(get("ttl-seconds") ?? 7200),
  };
  if (stub && get("models")) throw new Error("--stub-model and --models do not go together");
  if (!(f.fleetSize >= 1 && f.concurrency >= 1 && f.startsPerMinute >= 1)) throw new Error("bad numeric flag");
  if (!(f.type in BOAT_USD_PER_HOUR)) throw new Error(`--type must be one of ${Object.keys(BOAT_USD_PER_HOUR).join(", ")}`);
  return f;
}

// ---------------------------------------------------------------- logging

const T0 = Date.now();
function log(s: string) {
  process.stdout.write(`[${((Date.now() - T0) / 1000).toFixed(1).padStart(7)} s] ${redact(s)}\n`);
}
const sec = (ms: number) => Math.round(ms / 100) / 10;

// ---------------------------------------------------------------- state for cleanup

const REPO_DIR = "groundhog";
interface Life {
  id: string;
  requested_ms: number;
  ready_ms: number | null;
  deleted_ms: number | null;
}
const lives = new Map<string, Life>();
let client: BoatClient;
let snapshotName: string | null = null;
let ownSnapshot = false;
let flags: Flags;

/** Delete calls in flight, by sandbox id. Cleanup waits for them. */
const deleting = new Map<string, Promise<void>>();

/** Delete one sandbox. deleted_ms is set only after boat accepts the delete. */
function deleteSandbox(id: string): Promise<void> {
  const l = lives.get(id);
  if (!l || l.deleted_ms !== null) return Promise.resolve();
  const running = deleting.get(id);
  if (running) return running;
  const asked = Date.now();
  const p = (async () => {
    try {
      await client.delete(id);
      l.deleted_ms = asked;
    } catch (e) {
      log(`delete ${id} failed: ${e instanceof Error ? e.message : e}`);
    } finally {
      deleting.delete(id);
    }
  })();
  deleting.set(id, p);
  return p;
}

let cleaning: Promise<void> | null = null;
/** True once cleanup starts: a create that answers later is deleted at once. */
let stopping = false;
/** Creates in flight. Cleanup waits for them, so a sandbox made during Ctrl-C is not missed. */
const inflight = new Set<Promise<unknown>>();

function cleanup(): Promise<void> {
  stopping = true;
  cleaning ??= (async () => {
    await Promise.allSettled([...inflight]);
    await Promise.allSettled([...deleting.values()]);
    // Two passes: the second retries any delete that failed in the first.
    for (let pass = 1; pass <= 2; pass++) {
      const left = [...lives.values()].filter((l) => l.deleted_ms === null).map((l) => l.id);
      if (!left.length) break;
      log(`cleanup pass ${pass}: delete ${left.length} sandbox(es)`);
      await Promise.all(left.map(deleteSandbox));
    }
    if (snapshotName && ownSnapshot && !flags.keep) {
      // A save in progress can refuse the delete for a short time: try again.
      for (let i = 1; i <= 5; i++) {
        try {
          await client.deleteSnapshot(snapshotName);
          log(`cleanup: deleted saved snapshot ${snapshotName}`);
          break;
        } catch (e) {
          log(`cleanup: delete snapshot ${snapshotName} failed (try ${i}): ${e instanceof Error ? e.message : e}`);
          await new Promise((r) => setTimeout(r, 5000));
        }
      }
    } else if (snapshotName && flags.keep) {
      log(`kept saved snapshot ${snapshotName} (rerun with --snapshot ${snapshotName})`);
    }
  })();
  return cleaning;
}

// ---------------------------------------------------------------- prepare

interface PrepareResult {
  snapshot: string;
  sandbox_ready_s: number;
  upload_s: number;
  archive_bytes: number;
  install_s: number;
  snapshot_s: number;
  total_s: number;
  vm_seconds: number;
}

/** Files the sandbox needs. docs/ holds large screenshots and is left out. */
const ARCHIVE_PATHS = [".", ":(exclude)docs"];
const CHUNK = 3 * 1024 * 1024;

async function prepare(stamp: string): Promise<PrepareResult> {
  const t0 = Date.now();
  const dirty = execFileSync("git", ["status", "--porcelain", "--", "fleet", ":(exclude)fleet/results", "lib", "data", "package.json", "pnpm-lock.yaml"], { encoding: "utf8" }).trim();
  if (dirty) log("warning: fleet/, lib/, data/ or package files have changes that are not committed. The sandbox gets HEAD only.");
  const archive = execFileSync("git", ["archive", "--format=tar.gz", "HEAD", "--", ...ARCHIVE_PATHS], { maxBuffer: 256 * 1024 * 1024 });
  const head = execFileSync("git", ["rev-parse", "--short", "HEAD"], { encoding: "utf8" }).trim();
  log(`prepare: archive of HEAD ${head} is ${(archive.length / 1e6).toFixed(2)} MB`);

  const [src] = await createPaced(1, { name: `groundhog-fleet-${stamp}-src` });
  await client.waitReady(src.id);
  const tReady = Date.now();
  lives.get(src.id)!.ready_ms = tReady;
  log(`prepare: source sandbox ${src.id} ready in ${sec(tReady - t0)} s`);

  const parts: string[] = [];
  for (let off = 0, i = 0; off < archive.length; off += CHUNK, i++) {
    const p = `/tmp/gh-src.part${String(i).padStart(3, "0")}`;
    await client.writeFile(src.id, p, archive.subarray(off, off + CHUNK));
    parts.push(p);
  }
  const x = await client.exec(src.id, {
    command: `set -e; cat ${parts.join(" ")} > /tmp/gh-src.tgz; rm -f ${parts.join(" ")}; mkdir -p ~/${REPO_DIR}; tar xzf /tmp/gh-src.tgz -C ~/${REPO_DIR}; rm /tmp/gh-src.tgz; mkdir -p ~/${REPO_DIR}/fleet/.work; node -v; pnpm -v`,
    timeoutSeconds: 120,
  });
  if (x.exitCode !== 0) throw new Error(`unpack failed: ${x.stderr.slice(-500)}`);
  const tUp = Date.now();
  log(`prepare: uploaded in ${parts.length} part(s), ${sec(tUp - tReady)} s; sandbox node ${x.stdout.trim().split("\n").join(", pnpm ")}`);

  const inst = await client.exec(src.id, { command: "pnpm install --frozen-lockfile 2>&1 | tail -5", cwd: REPO_DIR, timeoutSeconds: 600 });
  const check = await client.exec(src.id, { command: "test -x node_modules/.bin/tsx && echo ok", cwd: REPO_DIR, timeoutSeconds: 60 });
  if (inst.exitCode !== 0 || !check.stdout.includes("ok")) throw new Error(`pnpm install failed: ${(inst.stdout + inst.stderr).slice(-800)}`);
  const tInst = Date.now();
  log(`prepare: pnpm install ${sec(tInst - tUp)} s`);

  const name = `groundhog-fleet-${stamp}`;
  snapshotName = name;
  ownSnapshot = true;
  const snap = await client.saveSnapshot(src.id, name);
  const tSnap = Date.now();
  log(`prepare: saved snapshot ${name} ready in ${sec(tSnap - tInst)} s${snap.sizeBytes ? ` (${snap.sizeBytes} bytes)` : ""}`);
  await deleteSandbox(src.id);
  const l = lives.get(src.id)!;
  return {
    snapshot: name,
    sandbox_ready_s: sec(tReady - t0),
    upload_s: sec(tUp - tReady),
    archive_bytes: archive.length,
    install_s: sec(tInst - tUp),
    snapshot_s: sec(tSnap - tInst),
    total_s: sec(tSnap - t0),
    vm_seconds: sec((l.deleted_ms ?? Date.now()) - l.requested_ms),
  };
}

// ---------------------------------------------------------------- sandboxes from the snapshot

let pacer: StartPacer;

/** Create n sandboxes, in batches that fit the start pacer. Uses count for a batch. */
async function createPaced(n: number, extra: { from?: string; name: string }, onBatch?: (s: Sandbox[]) => void): Promise<Sandbox[]> {
  const out: Sandbox[] = [];
  while (out.length < n) {
    const free = Math.max(1, Math.min(pacer.free() || 1, n - out.length, pacer.perMinute));
    await pacer.take(free);
    const t = Date.now();
    if (stopping) throw new Error("stopping");
    const p = client.create({
      ttlSeconds: flags.ttlSeconds,
      type: flags.type,
      name: extra.name,
      labels: { "groundhog-fleet": extra.name },
      ...(extra.from ? { from: extra.from } : {}),
      ...(free > 1 ? { count: free } : {}),
    });
    const track = p.then(
      (made) => {
        for (const s of made) lives.set(s.id, { id: s.id, requested_ms: t, ready_ms: null, deleted_ms: null });
      },
      () => {},
    );
    inflight.add(track);
    const made = await p.finally(() => inflight.delete(track));
    await track;
    if (stopping) {
      await Promise.all(made.map((s) => deleteSandbox(s.id)));
      throw new Error("stopping");
    }
    out.push(...made);
    log(`created ${made.length} sandbox(es) (${out.length}/${n})`);
    onBatch?.(made);
  }
  return out;
}

interface PhaseResult {
  label: string;
  sandboxes: number;
  concurrency: number;
  items: number;
  errors: number;
  failed_sandboxes: Array<{ id: string; error: string }>;
  start_latency_s: { min: number; median: number; max: number };
  all_ready_s: number;
  workload_s: number;
  /** First item start to last item end, from the worker clocks: the compute without boat overhead. */
  item_span_s: number;
  end_to_end_s: number;
  vm_seconds: number;
  vm_cost_usd: number;
  model_cost_usd: string;
  keenable_cost_usd: string;
  input_tokens: number;
  output_tokens: number;
  tool_calls: number;
  brier: BrierRow[];
  results: ItemResult[];
}

function secretsEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  if (process.env.KEENABLE_API_KEY) env.KEENABLE_API_KEY = process.env.KEENABLE_API_KEY;
  // Always explicit: a stale value on the VM must never switch the model.
  env.GROUNDHOG_MODEL_STUB = flags.stubModel ? "1" : "0";
  if (!flags.stubModel && process.env.ANTHROPIC_API_KEY) env.ANTHROPIC_API_KEY = process.env.ANTHROPIC_API_KEY;
  return env;
}

/** Run one slice on one ready sandbox. Returns the worker output, or throws. */
async function runSlice(id: string, slice: WorkItem[], concurrency: number): Promise<WorkerOutput> {
  await client.writeFile(id, `${REPO_DIR}/fleet/.work/slice.json`, JSON.stringify(slice));
  const pid = await client.execDetached(id, {
    command: `./node_modules/.bin/tsx fleet/worker.ts --slice fleet/.work/slice.json --concurrency ${concurrency} --out fleet/.work/out.json`,
    cwd: REPO_DIR,
    env: secretsEnv(),
  });
  const st = await client.waitCommand(id, pid, { pollMs: 1000, timeoutMs: 4 * 3600_000 });
  if (st.exitCode !== 0) throw new Error(`worker exit ${st.exitCode}: ${st.stderr.slice(-400)}`);
  const out = JSON.parse(await client.readFile(id, `${REPO_DIR}/fleet/.work/out.json`)) as WorkerOutput;
  if (out.stub !== flags.stubModel || out.items.some((i) => i.stub !== flags.stubModel)) {
    throw new Error(`stub mismatch: bench stub=${flags.stubModel}, worker stub=${out.stub}`);
  }
  return out;
}

async function runPhase(label: string, snapshot: string, slices: WorkItem[][], concurrency: number, stamp: string): Promise<PhaseResult> {
  log(`${label}: ${slices.length} sandbox(es), ${slices.reduce((a, s) => a + s.length, 0)} items, concurrency ${concurrency} per VM`);
  const t0 = Date.now();
  const readyAt: number[] = [];
  const latencies: number[] = [];
  let firstDispatch = Infinity;
  let lastDone = 0;
  const results: ItemResult[] = [];
  const failed: Array<{ id: string; error: string }> = [];
  const ids: string[] = [];
  const jobs: Promise<void>[] = [];
  let next = 0;

  const startOne = (s: Sandbox) => {
    const slice = slices[next++];
    ids.push(s.id);
    jobs.push(
      (async () => {
        try {
          await client.waitReady(s.id);
          const l = lives.get(s.id)!;
          l.ready_ms = Date.now();
          readyAt.push(l.ready_ms);
          latencies.push(l.ready_ms - l.requested_ms);
          firstDispatch = Math.min(firstDispatch, Date.now());
          const out = await runSlice(s.id, slice, concurrency);
          results.push(...out.items);
          lastDone = Math.max(lastDone, Date.now());
        } catch (e) {
          const msg = e instanceof Error ? e.message : String(e);
          failed.push({ id: s.id, error: redact(msg).slice(0, 400) });
          log(`${label}: sandbox ${s.id} failed: ${msg}`);
          lastDone = Math.max(lastDone, Date.now());
        } finally {
          await deleteSandbox(s.id);
        }
      })(),
    );
  };

  await createPaced(slices.length, { from: snapshot, name: `groundhog-fleet-${stamp}-${label}` }, (batch) => batch.forEach(startOne));
  await Promise.all(jobs);

  const vmSeconds = ids.reduce((a, id) => {
    const l = lives.get(id)!;
    return a + ((l.deleted_ms ?? Date.now()) - l.requested_ms) / 1000;
  }, 0);
  const sorted = [...latencies].sort((a, b) => a - b);
  const errors = results.filter((r) => r.error).length + failed.reduce((a, f) => a + (slices[ids.indexOf(f.id)]?.length ?? 0), 0);
  const r: PhaseResult = {
    label,
    sandboxes: slices.length,
    concurrency,
    items: slices.reduce((a, s) => a + s.length, 0),
    errors,
    failed_sandboxes: failed,
    start_latency_s: sorted.length
      ? { min: sec(sorted[0]), median: sec(sorted[Math.floor(sorted.length / 2)]), max: sec(sorted[sorted.length - 1]) }
      : { min: 0, median: 0, max: 0 },
    all_ready_s: readyAt.length ? sec(Math.max(...readyAt) - t0) : 0,
    workload_s: Number.isFinite(firstDispatch) ? sec(lastDone - firstDispatch) : 0,
    item_span_s: results.length ? sec(Math.max(...results.map((x) => x.end_ms)) - Math.min(...results.map((x) => x.start_ms))) : 0,
    end_to_end_s: sec(lastDone - t0),
    vm_seconds: Math.round(vmSeconds),
    vm_cost_usd: vmCostUsd(vmSeconds, BOAT_USD_PER_HOUR[flags.type]),
    model_cost_usd: sumUsd(results.map((x) => x.model_cost_usd)),
    keenable_cost_usd: sumUsd(results.map((x) => x.keenable_cost_usd)),
    input_tokens: results.reduce((a, x) => a + x.input_tokens, 0),
    output_tokens: results.reduce((a, x) => a + x.output_tokens, 0),
    tool_calls: results.reduce((a, x) => a + x.tool_calls, 0),
    brier: brierTable(results),
    results,
  };
  log(`${label}: end-to-end ${r.end_to_end_s} s, workload ${r.workload_s} s, item span ${r.item_span_s} s, all ready ${r.all_ready_s} s, ${r.errors} errors, ${r.vm_seconds} VM-s`);
  return r;
}

// ---------------------------------------------------------------- report

function ratio(a?: number, b?: number): number | null {
  return a && b ? Math.round((a / b) * 100) / 100 : null;
}

/** A phase is comparable only with zero item errors and zero failed sandboxes: fast failures must not look fast. */
function clean(p?: PhaseResult): boolean {
  return !!p && p.errors === 0 && p.failed_sandboxes.length === 0;
}

/** Speedup of `to` over `from`, or null when either phase is missing or not clean. */
function speedup(from: PhaseResult | undefined, to: PhaseResult | undefined, field: "end_to_end_s" | "workload_s"): number | null {
  if (!clean(from) || !clean(to)) return null;
  return ratio(from![field], to![field]);
}

function cell(from: PhaseResult | undefined, to: PhaseResult): string {
  if (!from) return "-";
  if (!clean(from) || !clean(to)) return "not comparable";
  return String(speedup(from, to, "end_to_end_s") ?? "-");
}

function markdown(res: Record<string, unknown>, phases: PhaseResult[], prep: PrepareResult | null): string {
  const stub = flags.stubModel;
  const a = phases.find((p) => p.label === "baseline-a");
  const b = phases.find((p) => p.label === "baseline-b");
  const L: string[] = [];
  L.push(`# Backtest fleet on boat: ${res.timestamp}${stub ? " (STUB MODEL)" : ""}`);
  L.push("");
  if (stub) L.push("**STUB MODEL RUN.** The forecasts are a fixed number, not model answers. Keenable calls are real. Use these numbers only to check the plumbing and the boat start overhead.", "");
  L.push(`Models: ${stub ? "stub model (GROUNDHOG_MODEL_STUB=1)" : flags.models.join(", ")}. Sets: ${flags.sets.join(", ")}. Limit per set: ${flags.limitPerSet ?? "none"}. boat type: ${flags.type} (${BOAT_USD_PER_HOUR[flags.type]} USD/h list price). Git HEAD: ${res.git_head}.`);
  L.push("");
  if (prep) {
    L.push(`Prepare (once, not in the phase times): ${prep.total_s} s total. Sandbox ready ${prep.sandbox_ready_s} s, upload ${prep.upload_s} s (${(prep.archive_bytes / 1e6).toFixed(2)} MB), pnpm install ${prep.install_s} s, saved snapshot ${prep.snapshot_s} s.`);
    L.push("");
  }
  L.push("| Setup | VMs | Conc./VM | Items | Errors | Failed VMs | All ready s | Item span s | Workload s | End-to-end s | Speedup vs A | Speedup vs B | VM-seconds | VM cost USD | Model cost USD | Keenable USD |");
  L.push("|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|");
  for (const p of phases) {
    L.push(
      `| ${p.label}${stub ? " (stub)" : ""} | ${p.sandboxes} | ${p.concurrency} | ${p.items} | ${p.errors} | ${p.failed_sandboxes.length} | ${p.all_ready_s} | ${p.item_span_s} | ${p.workload_s} | ${p.end_to_end_s} | ${cell(a, p)} | ${cell(b, p)} | ${p.vm_seconds} | ${p.vm_cost_usd.toFixed(4)} | ${p.model_cost_usd} | ${p.keenable_cost_usd} |`,
    );
  }
  L.push("");
  L.push("End-to-end includes the sandbox starts from the saved snapshot. Workload is first dispatch to last result (slice upload, tsx start, polling, result read). Item span is first question start to last question end on the worker clocks. Speedups use end-to-end. VM cost is VM-seconds at the list price; plan-included hours can make the bill lower.");
  L.push("");
  const dirty = phases.filter((p) => !clean(p));
  if (dirty.length) {
    L.push(
      `**Speedups not comparable:** ${dirty.map((p) => `${p.label} has ${p.errors} errors and ${p.failed_sandboxes.length} failed VMs`).join("; ")}. A speedup is shown only when every compared phase has 0 errors and 0 failed VMs.`,
    );
    L.push("");
  }
  for (const p of phases) {
    L.push(`Start latency ${p.label}: min ${p.start_latency_s.min} s, median ${p.start_latency_s.median} s, max ${p.start_latency_s.max} s.`);
  }
  L.push("");
  L.push(`## Brier per model per cutoff${stub ? " (STUB: not a model score)" : ""}`);
  L.push("");
  L.push("| Phase | Model | Set | n | Brier | Errors |");
  L.push("|---|---|---|---|---|---|");
  for (const p of phases) for (const r of p.brier) L.push(`| ${p.label} | ${r.model} | ${r.set_id} | ${r.n} | ${r.brier === null ? "-" : r.brier.toFixed(4)} | ${r.errors} |`);
  L.push("");
  L.push(`Cleanup: ${JSON.stringify(res.cleanup)}`);
  L.push("");
  return L.join("\n");
}

// ---------------------------------------------------------------- main

async function main() {
  flags = parseFlags(process.argv.slice(2));
  client = new BoatClient({ apiKey: loadBoatKey(), log });
  pacer = new StartPacer(flags.startsPerMinute);
  if (!process.env.KEENABLE_API_KEY) throw new Error("KEENABLE_API_KEY is not set");
  if (!flags.stubModel && !process.env.ANTHROPIC_API_KEY) throw new Error("ANTHROPIC_API_KEY is not set (use --stub-model for a plumbing run)");

  const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\..*$/, "").replace("T", "-").toLowerCase();
  const head = execFileSync("git", ["rev-parse", "--short", "HEAD"], { encoding: "utf8" }).trim();
  const ids: Record<string, string[]> = {};
  for (const s of flags.sets) ids[s] = (await loadQuestionSet(s)).map((q) => q.id);
  const work = buildWorkload(ids, flags.sets, flags.models, flags.limitPerSet);

  const lim = await client.limits();
  const needStarts = (flags.snapshot ? 0 : 1) + (flags.skipBaseline || flags.only === "fleet" || flags.only === "prepare" ? 0 : 2) +
    (flags.only === "baseline" || flags.only === "prepare" ? 0 : Math.min(flags.fleetSize, work.length));
  log(`workload: ${work.length} items (${flags.sets.length} sets x ${flags.models.length} model(s))${flags.stubModel ? ", STUB MODEL" : ""}`);
  log(`boat limits: canStart ${lim.canStart}, starts left minute ${lim.starts.minute.remaining}, hour ${lim.starts.hour.remaining}, day ${lim.starts.day.remaining}; this run needs ${needStarts}`);
  if (!lim.canStart || lim.starts.hour.remaining < needStarts || lim.starts.day.remaining < needStarts) {
    throw new Error("not enough boat starts left for this run");
  }

  const onSig = (sig: string) => {
    log(`${sig}: cleaning up`);
    cleanup().finally(() => process.exit(130));
  };
  process.on("SIGINT", () => onSig("SIGINT"));
  process.on("SIGTERM", () => onSig("SIGTERM"));

  const phases: PhaseResult[] = [];
  let prep: PrepareResult | null = null;
  const res: Record<string, unknown> = {
    timestamp: stamp,
    stub_model: flags.stubModel,
    git_head: head,
    flags: { ...flags },
    boat: { type: flags.type, usd_per_hour: BOAT_USD_PER_HOUR[flags.type] },
    billing_note: "Outside CREEM billing: the worker uses a pass-through meter. Keenable and model costs are real API costs.",
  };
  try {
    if (flags.snapshot) {
      snapshotName = flags.snapshot;
      const s = await client.getSnapshot(flags.snapshot);
      if (s.status !== "ready") throw new Error(`snapshot ${flags.snapshot} is ${s.status}`);
    } else {
      prep = await prepare(stamp);
    }
    res.prepare = prep;
    if (flags.only !== "prepare") {
      const snap = snapshotName!;
      if (!flags.skipBaseline && flags.only !== "fleet") {
        phases.push(await runPhase("baseline-a", snap, [work], 1, stamp));
        phases.push(await runPhase("baseline-b", snap, [work], flags.concurrency, stamp));
      }
      if (flags.only !== "baseline") {
        phases.push(await runPhase("fleet", snap, splitEven(work, flags.fleetSize), flags.concurrency, stamp));
      }
    }
  } finally {
    await cleanup();
    // Check that nothing of this run is left on boat.
    try {
      const gone = (s: Sandbox) => ["deleted", "deleting"].includes(s.state);
      let left = (await client.listSandboxes(`groundhog-fleet-${stamp}`)).filter((s) => !gone(s));
      // A create whose answer was lost is not in lives. Delete every leftover with this run's prefix.
      if (left.length) {
        log(`cleanup: ${left.length} leftover sandbox(es) with prefix groundhog-fleet-${stamp}, deleting`);
        await Promise.allSettled(left.map((s) => client.delete(s.id)));
        left = (await client.listSandboxes(`groundhog-fleet-${stamp}`)).filter((s) => !gone(s));
      }
      const snaps = (await client.listSnapshots()).filter((s) => s.name === snapshotName);
      res.cleanup = {
        sandboxes_created: lives.size,
        sandboxes_left: left.map((s) => `${s.id}:${s.state}`),
        snapshot_kept: snaps.length > 0 ? snapshotName : null,
      };
    } catch (e) {
      res.cleanup = { check_failed: e instanceof Error ? redact(e.message) : "error" };
    }
    log(`cleanup check: ${JSON.stringify(res.cleanup)}`);
  }

  const a = phases.find((p) => p.label === "baseline-a");
  const b = phases.find((p) => p.label === "baseline-b");
  const f = phases.find((p) => p.label === "fleet");
  res.speedup = {
    fleet_vs_a_end_to_end: speedup(a, f, "end_to_end_s"),
    fleet_vs_b_end_to_end: speedup(b, f, "end_to_end_s"),
    fleet_vs_a_workload: speedup(a, f, "workload_s"),
    fleet_vs_b_workload: speedup(b, f, "workload_s"),
    note: [a, b, f].some((p) => p && !clean(p))
      ? `not comparable: ${[a, b, f].filter((p): p is PhaseResult => !!p && !clean(p)).map((p) => `${p.label} ${p.errors} errors, ${p.failed_sandboxes.length} failed VMs`).join("; ")}`
      : null,
  };
  res.phases = phases;
  res.boat_http_calls = client.calls;

  const dir = join(process.cwd(), "fleet", "results");
  mkdirSync(dir, { recursive: true });
  const base = join(dir, `${stamp}${flags.stubModel ? "-stub" : ""}`);
  writeFileSync(`${base}.json`, redact(JSON.stringify(res, null, 2)) + "\n");
  writeFileSync(`${base}.md`, redact(markdown(res, phases, prep)));
  log(`wrote ${base}.json and ${base}.md`);
  log(`speedup: ${JSON.stringify(res.speedup)}`);
}

main().catch(async (e) => {
  log(`bench failed: ${e instanceof Error ? e.message : String(e)}`);
  if (client) await cleanup();
  process.exit(1);
});
