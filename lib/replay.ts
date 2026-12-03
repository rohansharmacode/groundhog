import type { ReplayStoreRow } from "./types";

/** Small persistence interface. Workstream B implements it in lib/db.ts. */
export interface ReplayStore {
  append(row: ReplayStoreRow): Promise<void>;
  list(runId: string): Promise<ReplayStoreRow[]>;
}

const SECRET_KEYS = /^(x-api-key|api[-_]?key|authorization|secret|token|password)$/i;

/** Remove secret fields from a request or response before storage. */
export function scrub(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(scrub);
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (!SECRET_KEYS.test(k)) out[k] = scrub(v);
    }
    return out;
  }
  return value;
}

/** Writes every Keenable and model response of one run, in order. */
export function createReplayWriter(store: ReplayStore, runId: string) {
  let seq: number | null = null;
  let chain: Promise<unknown> = Promise.resolve();

  function write(source: ReplayStoreRow["source"], request: unknown, response: unknown): Promise<void> {
    // Serialize so seq stays unique and ordered under concurrent calls.
    // A store failure must not reject after a paid call. Log and keep the result.
    const job = chain.then(async () => {
      try {
        if (seq === null) {
          const rows = await store.list(runId);
          seq = rows.reduce((m, r) => Math.max(m, r.seq), 0);
        }
        seq += 1;
        await store.append({ run_id: runId, seq, source, request: scrub(request), response: scrub(response) });
      } catch (e) {
        console.error(`replay store write failed (run ${runId}, ${source}):`, e instanceof Error ? e.message : "error");
      }
    });
    chain = job;
    return job;
  }

  return {
    keenable: (rec: { request: unknown; response: unknown }) => write("keenable", rec.request, rec.response),
    model: (request: unknown, response: unknown) => write("model", request, response),
  };
}

/** In-memory store for tests and local runs. */
export function memoryReplayStore(): ReplayStore & { rows: ReplayStoreRow[] } {
  const rows: ReplayStoreRow[] = [];
  return {
    rows,
    async append(row) {
      rows.push(row);
    },
    async list(runId) {
      return rows.filter((r) => r.run_id === runId);
    },
  };
}
