import { anthropicModel, stubModel, verdaModel } from "./anthropic-model";
import { isVerdaModel } from "./models";
import { applyAudit, type AuditContext } from "./audit";
import { BLOCKED_HOSTS } from "./guard";
import { keenableFromEnv, type Keenable } from "./keenable";
import { defaultMeterDeps, meteredCall, recoverQuestion } from "./meter";
import { createReplayWriter } from "./replay";
import { pgReplayStore, pgRunnerDb } from "./runner-db";
import type { FetchedPage, RunnerDeps, RunnerKeenable, RunnerMeter, RunnerModel, ServedRow } from "./runner";
import type { ServedDocument } from "./types";

/**
 * Wiring point for the runner ports. getRunnerDeps builds the real adapters on first use:
 * lib/meter.ts meteredCall, lib/keenable.ts with the replay writer and the leak audit, lib/db.ts Postgres,
 * lib/anthropic-model.ts. Tests call setRunnerDeps with fakes.
 */
let deps: RunnerDeps | null = null;

export class RunnerNotWiredError extends Error {
  constructor(what: string) {
    super(`runner ports are not wired: ${what}`);
    this.name = "RunnerNotWiredError";
  }
}

export function setRunnerDeps(d: RunnerDeps | null): void {
  deps = d;
}

export function getRunnerDeps(): RunnerDeps {
  if (!deps) setRunnerDeps(realRunnerDeps());
  return deps!;
}

// ---------------------------------------------------------------- replay writers, one per run

const writers = new Map<string, ReturnType<typeof createReplayWriter>>();
function writerFor(runId: string) {
  let w = writers.get(runId);
  if (!w) {
    w = createReplayWriter(pgReplayStore, runId);
    writers.set(runId, w);
  }
  return w;
}

function stripKey(rows: ServedDocument[]): ServedRow[] {
  return rows.map(({ tool_call_id: _k, ...rest }) => rest);
}

/** Keenable adapter: frozen or live call, leak audit (frozen drops leaks, live flags them), replay row. */
export function keenableAdapter(client: () => Keenable, record: (runId: string, request: unknown, response: unknown) => Promise<void>): RunnerKeenable {
  return {
    async search(i) {
      const ctx: AuditContext = { runId: i.runId, questionId: i.questionId, toolCallId: i.toolCallId, asOf: i.asOf, mode: i.mode };
      const request = { kind: "search", mode: i.mode, as_of: i.mode === "frozen" ? i.asOf : null, query: i.query, max_results: i.maxResults };
      const out =
        i.mode === "frozen"
          ? await client().searchFrozen({ query: i.query, asOf: i.asOf, maxResults: i.maxResults, snippetMaxLength: i.snippetMaxLength })
          : await client().searchLive({ query: i.query, maxResults: i.maxResults, snippetMaxLength: i.snippetMaxLength });
      await record(i.runId, request, out);
      const audit = applyAudit(ctx, out.results);
      const results = audit.visible.map((h) => ({ title: h.title, url: h.url, snippet: h.snippet, published_at: h.published_at }));
      return { results, costUsd: out.costUsd, served: stripKey(audit.rows) };
    },
    async fetch(i) {
      const ctx: AuditContext = { runId: i.runId, questionId: i.questionId, toolCallId: i.toolCallId, asOf: i.asOf, mode: i.mode };
      const request = { kind: "fetch", mode: i.mode, as_of: i.mode === "frozen" ? i.asOf : null, urls: i.urls };
      const out =
        i.mode === "frozen"
          ? await client().fetchFrozen({ urls: i.urls, asOf: i.asOf, maxChars: i.maxChars })
          : await client().fetchLive({ urls: i.urls, maxChars: i.maxChars, maxAgeHours: i.maxAgeHours });
      await record(i.runId, request, out);
      const audit = applyAudit(ctx, out.pages);
      const visible = new Set(audit.visible);
      // A dropped leak or a page without content reads as "no copy at that date".
      const pages: FetchedPage[] = out.pages.map((p) => {
        const ok = p.status === "ok" && visible.has(p);
        return { url: p.url, not_captured: !ok, content: ok ? p.content : null };
      });
      return { pages, costUsd: out.costUsd, served: stripKey(audit.rows) };
    },
  };
}

/** Real ports. Clients are built on first call, so a missing env var fails the request, not the build. */
export function realRunnerDeps(): RunnerDeps {
  const meterDeps = () => {
    try {
      return defaultMeterDeps();
    } catch {
      throw new RunnerNotWiredError("CREEM client");
    }
  };
  const meter: RunnerMeter = {
    call: (req, fn) => meteredCall(meterDeps(), req, fn),
    recoverQuestion: (accountId, runId, questionId) => recoverQuestion(meterDeps(), accountId, runId, questionId),
  };

  let k: Keenable | null = null;
  const client = () => {
    if (!k) {
      try {
        k = keenableFromEnv({ blockedHosts: BLOCKED_HOSTS });
      } catch {
        throw new RunnerNotWiredError("KEENABLE_API_KEY");
      }
    }
    return k;
  };
  const keenable = keenableAdapter(client, (runId, request, response) => writerFor(runId).keenable({ request, response }));

  const model = routedModel(
    () => (process.env.GROUNDHOG_MODEL_STUB === "1" ? stubModel() : anthropicModel()),
    verdaModel,
  );

  return {
    db: pgRunnerDb,
    meter,
    keenable,
    model,
    recordModel: (runId, request, response) => writerFor(runId).model(request, response),
  };
}

/** Model port that picks a client per call from params.model. Each client is created once, on first use. */
export function routedModel(makeAnthropic: () => RunnerModel, makeVerda: () => RunnerModel): RunnerModel {
  let a: RunnerModel | null = null;
  let v: RunnerModel | null = null;
  return {
    createMessage(params) {
      if (process.env.GROUNDHOG_MODEL_STUB !== "1" && isVerdaModel(params.model)) {
        if (!v) {
          try {
            v = makeVerda();
          } catch {
            throw new RunnerNotWiredError("VERDA_API_KEY");
          }
        }
        return v.createMessage(params);
      }
      if (!a) {
        try {
          a = makeAnthropic();
        } catch {
          throw new RunnerNotWiredError("ANTHROPIC_API_KEY");
        }
      }
      return a.createMessage(params);
    },
  };
}
