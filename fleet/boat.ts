import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/**
 * Minimal typed client for the boat REST API (https://boat.dev/api/v1).
 * Only the calls the backtest fleet needs. fetch() only, no SDK, no CLI.
 * The API key is never logged: every error text goes through redact().
 */

export const BOAT_API = "https://boat.dev/api/v1";

/** Hide boat keys in any text before it goes to a log or an error. */
export function redact(s: string): string {
  return s.replace(/boat_[A-Za-z0-9]+/g, "boat_[redacted]").replace(/box_[A-Za-z0-9]{16,}/g, "box_[redacted]");
}

/** Key from env BOAT_API_KEY, else from ~/.config/groundhog/boat_key. */
export function loadBoatKey(env: NodeJS.ProcessEnv = process.env): string {
  const k = env.BOAT_API_KEY?.trim();
  if (k) return k;
  try {
    const f = readFileSync(join(homedir(), ".config", "groundhog", "boat_key"), "utf8").trim();
    if (f) return f;
  } catch {
    /* fall through */
  }
  throw new Error("boat key missing: set BOAT_API_KEY or write ~/.config/groundhog/boat_key");
}

export class BoatError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly retryAfterSec: number | null = null,
    readonly details: Record<string, unknown> | null = null,
  ) {
    super(redact(`boat ${status} ${code}: ${message}`));
    this.name = "BoatError";
  }
}

export type SandboxState =
  | "provisioning" | "provisioned" | "cloning" | "ready" | "idle" | "running"
  | "archiving" | "archived" | "error" | string;

export interface Sandbox {
  id: string;
  name?: string;
  state: SandboxState;
  type?: string;
  createdAt?: string;
}

export interface CreateRequest {
  ttlSeconds?: number | null;
  type?: string;
  name?: string;
  /** Saved snapshot name. */
  from?: string;
  /** With from: create this many in one request. */
  count?: number;
  labels?: Record<string, string>;
  noEnv?: boolean;
}

export interface CommandRequest {
  command: string;
  cwd?: string;
  /** Not saved in the boat command history. Use it for secrets. */
  env?: Record<string, string>;
  stdin?: string;
  timeoutSeconds?: number;
}

export interface CommandResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  success: boolean;
}

export interface CommandStatus {
  processId: number;
  status: "running" | "exited" | "lost";
  running: boolean;
  exitCode: number | null;
  stdout: string;
  stderr: string;
}

export interface SavedSnapshot {
  name: string;
  status: "saving" | "ready" | "failed";
  error?: string;
  snapshotId?: string;
  sizeBytes?: number;
}

export interface Limits {
  canStart: boolean;
  activeSandboxes: number;
  starts: { minute: { limit: number; used: number; remaining: number }; hour: { remaining: number }; day: { remaining: number } };
}

export interface BoatClientOptions {
  apiKey: string;
  baseUrl?: string;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  /** Most tries for a retryable failure (429, 503, 5xx, network). */
  maxTries?: number;
  log?: (msg: string) => void;
}

const READY: SandboxState[] = ["ready", "idle", "running"];
const sleepReal = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

interface Req {
  method: "GET" | "POST" | "PUT" | "DELETE" | "PATCH";
  path: string;
  body?: unknown;
  headers?: Record<string, string>;
  /** Retry 429/503/5xx and network errors. False for calls that must not run twice (commands). */
  retry: boolean;
}

export class BoatClient {
  private readonly key: string;
  private readonly base: string;
  private readonly f: typeof fetch;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly maxTries: number;
  private readonly log: (msg: string) => void;
  /** Count of HTTP calls, for the report. */
  calls = 0;

  constructor(o: BoatClientOptions) {
    this.key = o.apiKey;
    this.base = o.baseUrl ?? BOAT_API;
    this.f = o.fetch ?? fetch;
    this.sleep = o.sleep ?? sleepReal;
    this.maxTries = o.maxTries ?? 6;
    this.log = o.log ?? (() => {});
  }

  /** One API call with backoff. Honors Retry-After and retryAfterSeconds. */
  private async req<T>(r: Req): Promise<T> {
    let lastErr: unknown;
    for (let attempt = 1; attempt <= this.maxTries; attempt++) {
      let res: Response;
      try {
        this.calls++;
        res = await this.f(this.base + r.path, {
          method: r.method,
          headers: {
            Authorization: `Bearer ${this.key}`,
            ...(r.body !== undefined ? { "Content-Type": "application/json" } : {}),
            ...r.headers,
          },
          body: r.body !== undefined ? JSON.stringify(r.body) : undefined,
        });
      } catch (e) {
        lastErr = new BoatError(0, "network", e instanceof Error ? e.message : String(e));
        if (!r.retry || attempt === this.maxTries) throw lastErr;
        await this.sleep(backoffMs(attempt, null));
        continue;
      }
      const text = await res.text();
      let json: Record<string, unknown> = {};
      try {
        json = text ? (JSON.parse(text) as Record<string, unknown>) : {};
      } catch {
        json = { message: text.slice(0, 300) };
      }
      if (res.ok) return json as T;
      const err = toError(res, json);
      lastErr = err;
      if (!r.retry || !retryable(err) || attempt === this.maxTries) throw err;
      const wait = backoffMs(attempt, err.retryAfterSec);
      this.log(`boat ${r.method} ${r.path.split("?")[0]} -> ${err.status} ${err.code}, retry in ${Math.round(wait / 1000)} s`);
      await this.sleep(wait);
    }
    throw lastErr;
  }

  // ------------------------------------------------------------ account

  limits(): Promise<Limits> {
    return this.req({ method: "GET", path: "/limits", retry: true });
  }

  async listSandboxes(namePrefix?: string): Promise<Sandbox[]> {
    const out: Sandbox[] = [];
    let cursor: string | null = null;
    for (;;) {
      const q = new URLSearchParams({ limit: "200" });
      if (namePrefix) q.set("namePrefix", namePrefix);
      if (cursor) q.set("cursor", cursor);
      const j: { sandboxes: Sandbox[]; pageInfo?: { hasMore: boolean; nextCursor: string | null } } = await this.req({
        method: "GET", path: `/sandboxes?${q}`, retry: true,
      });
      out.push(...j.sandboxes);
      if (!j.pageInfo?.hasMore || !j.pageInfo.nextCursor) return out;
      cursor = j.pageInfo.nextCursor;
    }
  }

  // ------------------------------------------------------------ sandboxes

  /**
   * POST /sandboxes with an Idempotency-Key, so a retry after a lost answer never makes a second sandbox.
   * Returns every sandbox made (count > 1 gives many).
   */
  async create(body: CreateRequest, idempotencyKey: string = randomUUID()): Promise<Sandbox[]> {
    let key = idempotencyKey;
    for (let attempt = 1; ; attempt++) {
      try {
        const j: { sandbox: Sandbox; sandboxes?: Sandbox[] } = await this.req({
          method: "POST", path: "/sandboxes", body, headers: { "Idempotency-Key": key }, retry: false,
        });
        return j.sandboxes && j.sandboxes.length > 0 ? j.sandboxes : [j.sandbox];
      } catch (e) {
        const err = e instanceof BoatError ? e : null;
        const again = err && (err.status === 0 || retryable(err));
        if (!again || attempt >= this.maxTries) throw e;
        // A 429 is refused before boat makes anything, so a new key is safe and avoids a key held by the refusal.
        // Any other failure can follow a create that happened: keep the same key so the retry returns that sandbox.
        if (err.status === 429) key = randomUUID();
        const wait = backoffMs(attempt, err.retryAfterSec);
        this.log(`boat POST /sandboxes -> ${err.status} ${err.code}, retry in ${Math.round(wait / 1000)} s`);
        await this.sleep(wait);
      }
    }
  }

  async get(id: string): Promise<Sandbox> {
    const j: { sandbox: Sandbox } = await this.req({ method: "GET", path: `/sandboxes/${enc(id)}`, retry: true });
    return j.sandbox;
  }

  /** Poll until ready, idle or running. Throws on error, archived, or timeout. */
  async waitReady(id: string, timeoutMs = 180_000, pollMs = 500): Promise<Sandbox> {
    const t0 = Date.now();
    for (;;) {
      const s = await this.get(id);
      if (READY.includes(s.state)) return s;
      if (s.state === "error" || s.state === "archived") throw new BoatError(409, "sandbox_not_ready", `${id} is ${s.state}`);
      if (Date.now() - t0 > timeoutMs) throw new BoatError(408, "wait_timeout", `${id} still ${s.state}`);
      await this.sleep(pollMs);
    }
  }

  stop(id: string): Promise<unknown> {
    return this.req({ method: "POST", path: `/sandboxes/${enc(id)}/stop`, retry: true });
  }

  /** Permanent delete. 404 counts as done. */
  async delete(id: string): Promise<void> {
    try {
      await this.req({ method: "DELETE", path: `/sandboxes/${enc(id)}`, headers: { "X-Ascii-Confirm-Delete": id }, retry: true });
    } catch (e) {
      if (e instanceof BoatError && e.status === 404) return;
      throw e;
    }
  }

  // ------------------------------------------------------------ commands

  /**
   * Synchronous command. Not retried: a command can run twice otherwise.
   * One exception: 409 sandbox_starting and 502 with message sandbox_restoring did not run, so they retry.
   */
  async exec(id: string, c: CommandRequest): Promise<CommandResult> {
    for (let attempt = 1; ; attempt++) {
      try {
        const j: CommandResult = await this.req({
          method: "POST", path: `/sandboxes/${enc(id)}/commands`, body: { timeoutSeconds: 600, ...c }, retry: false,
        });
        return { exitCode: j.exitCode, stdout: j.stdout ?? "", stderr: j.stderr ?? "", timedOut: !!j.timedOut, success: !!j.success };
      } catch (e) {
        if (attempt < this.maxTries && notStarted(e)) {
          await this.sleep(backoffMs(attempt, null));
          continue;
        }
        throw e;
      }
    }
  }

  /** Detached command. Returns the process id to poll. */
  async execDetached(id: string, c: CommandRequest): Promise<number> {
    for (let attempt = 1; ; attempt++) {
      try {
        const j: { processId: number } = await this.req({
          method: "POST", path: `/sandboxes/${enc(id)}/commands`, body: { ...c, detached: true }, retry: false,
        });
        return j.processId;
      } catch (e) {
        if (attempt < this.maxTries && notStarted(e)) {
          await this.sleep(backoffMs(attempt, null));
          continue;
        }
        throw e;
      }
    }
  }

  async commandStatus(id: string, processId: number): Promise<CommandStatus> {
    const j: CommandStatus = await this.req({
      method: "GET", path: `/sandboxes/${enc(id)}/commands/${processId}?tailBytes=65536`, retry: true,
    });
    return j;
  }

  /** Poll a detached command until it exits. */
  async waitCommand(id: string, processId: number, opts: { pollMs?: number; timeoutMs?: number } = {}): Promise<CommandStatus> {
    const t0 = Date.now();
    const pollMs = opts.pollMs ?? 2000;
    for (;;) {
      const s = await this.commandStatus(id, processId);
      if (!s.running || s.status !== "running") return s;
      if (opts.timeoutMs && Date.now() - t0 > opts.timeoutMs) throw new BoatError(408, "command_timeout", `${id} process ${processId}`);
      await this.sleep(pollMs);
    }
  }

  // ------------------------------------------------------------ files

  /** Write one file, at most 5 MiB after decode. Paths must be under /home/user or /tmp. */
  writeFile(id: string, path: string, content: string | Buffer): Promise<unknown> {
    const body =
      typeof content === "string" ? { path, content, encoding: "utf8" } : { path, content: content.toString("base64"), encoding: "base64" };
    return this.req({ method: "PUT", path: `/sandboxes/${enc(id)}/files`, body, retry: true });
  }

  async readFile(id: string, path: string): Promise<string> {
    const j: { content: string; encoding: string } = await this.req({
      method: "GET", path: `/sandboxes/${enc(id)}/files?${new URLSearchParams({ path, encoding: "utf8" })}`, retry: true,
    });
    return j.content;
  }

  // ------------------------------------------------------------ saved snapshots

  /** Save, then poll until ready. Throws when the save fails. */
  async saveSnapshot(sandboxId: string, name: string, timeoutMs = 900_000, pollMs = 3000): Promise<SavedSnapshot> {
    await this.req({ method: "POST", path: "/saved-snapshots", body: { sandboxId, name }, retry: true });
    const t0 = Date.now();
    for (;;) {
      const s = await this.getSnapshot(name);
      if (s.status === "ready") return s;
      if (s.status === "failed") throw new BoatError(500, "snapshot_failed", s.error ?? name);
      if (Date.now() - t0 > timeoutMs) throw new BoatError(408, "snapshot_timeout", name);
      await this.sleep(pollMs);
    }
  }

  async getSnapshot(name: string): Promise<SavedSnapshot> {
    const j: { snapshot: SavedSnapshot } = await this.req({ method: "GET", path: `/saved-snapshots/${enc(name)}`, retry: true });
    return j.snapshot;
  }

  async listSnapshots(): Promise<SavedSnapshot[]> {
    const j: { snapshots: SavedSnapshot[] } = await this.req({ method: "GET", path: "/saved-snapshots", retry: true });
    return j.snapshots;
  }

  /** 404 counts as done. */
  async deleteSnapshot(name: string): Promise<void> {
    try {
      await this.req({ method: "DELETE", path: `/saved-snapshots/${enc(name)}`, retry: true });
    } catch (e) {
      if (e instanceof BoatError && e.status === 404) return;
      throw e;
    }
  }
}

// ---------------------------------------------------------------- helpers

function enc(s: string): string {
  return encodeURIComponent(s);
}

function toError(res: Response, j: Record<string, unknown>): BoatError {
  const err = (j.error ?? {}) as { code?: string; message?: string; details?: Record<string, unknown> };
  const code = (j.code as string) ?? err.code ?? `http_${res.status}`;
  const message = (j.message as string) ?? err.message ?? res.statusText;
  const header = res.headers.get("retry-after");
  let ra: number | null = header && Number.isFinite(Number(header)) ? Number(header) : null;
  if (ra === null && typeof j.retryAfterSeconds === "number") ra = j.retryAfterSeconds;
  if (ra === null && typeof j.retryAfter === "number") ra = j.retryAfter;
  return new BoatError(res.status, code, message, ra, err.details ?? null);
}

export function retryable(e: BoatError): boolean {
  if (e.status === 429 || e.status === 503 || e.status === 500 || e.status === 504) return true;
  if (e.status === 409 && (e.code === "idempotency_in_progress" || e.code === "sandbox_starting" || e.code === "save_in_progress")) return true;
  if (e.status === 502) return e.details?.retryable === true;
  return false;
}

/** The command did not run: safe to send again. */
function notStarted(e: unknown): boolean {
  if (!(e instanceof BoatError)) return false;
  if (e.status === 409 && (e.code === "sandbox_starting" || e.code === "boat_starting")) return true;
  if (e.status === 502 && e.details?.message === "sandbox_restoring") return true;
  return e.status === 429 || e.status === 503;
}

/** Retry-After wins. Else exponential with jitter, capped at 30 s. */
export function backoffMs(attempt: number, retryAfterSec: number | null): number {
  if (retryAfterSec !== null && retryAfterSec >= 0) return Math.min(120, retryAfterSec) * 1000 + 250;
  const base = Math.min(30_000, 500 * 2 ** (attempt - 1));
  return base / 2 + Math.random() * (base / 2);
}

/**
 * Start pacer: at most perMinute starts in any 60 s window.
 * take(n) waits until n more starts fit, then books them.
 */
export class StartPacer {
  private stamps: number[] = [];
  constructor(
    readonly perMinute: number,
    private readonly now: () => number = Date.now,
    private readonly sleep: (ms: number) => Promise<void> = sleepReal,
  ) {}

  /** Starts that fit now. */
  free(): number {
    const t = this.now();
    this.stamps = this.stamps.filter((s) => t - s < 60_000);
    return Math.max(0, this.perMinute - this.stamps.length);
  }

  async take(n: number): Promise<void> {
    if (n > this.perMinute) throw new Error(`cannot take ${n} starts with a limit of ${this.perMinute} per minute`);
    for (;;) {
      if (this.free() >= n) {
        const t = this.now();
        for (let i = 0; i < n; i++) this.stamps.push(t);
        return;
      }
      const oldest = this.stamps[this.stamps.length - (this.perMinute - n) - 1] ?? this.stamps[0];
      await this.sleep(Math.max(100, 60_000 - (this.now() - oldest) + 50));
    }
  }
}
