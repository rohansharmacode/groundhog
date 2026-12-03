import type { RunnerDeps } from "./runner";

/**
 * Wiring point for the runner ports. Workstreams A (meter) and B (keenable, db) call
 * setRunnerDeps and setApiKeyResolver at start-up when they merge.
 * Until then the execute route returns 501.
 */
let deps: RunnerDeps | null = null;

/** Section 10 auth: maps a Bearer gh_ key to an account id. Workstream B supplies it. */
export type ApiKeyResolver = (apiKey: string) => Promise<string | null>;
let resolver: ApiKeyResolver | null = null;

export class RunnerNotWiredError extends Error {
  constructor() {
    super("runner ports are not wired: waiting on lib/meter.ts, lib/keenable.ts and lib/db.ts");
    this.name = "RunnerNotWiredError";
  }
}

export function setRunnerDeps(d: RunnerDeps | null): void {
  deps = d;
}

export function getRunnerDeps(): RunnerDeps {
  if (!deps) throw new RunnerNotWiredError();
  return deps;
}

export function setApiKeyResolver(r: ApiKeyResolver | null): void {
  resolver = r;
}

export function getApiKeyResolver(): ApiKeyResolver {
  if (!resolver) throw new RunnerNotWiredError();
  return resolver;
}
