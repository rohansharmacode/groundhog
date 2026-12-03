/** Only module that calls Keenable (section 13). Sections 4.1, 4.2, 4.3. */

export type Decimal = string;
/** Where a result came from. "query_time" is the degraded fallback (gate G1). */
export type KeenableSource = "time_machine" | "query_time" | "live";

export interface KeenableHit {
  title: string;
  url: string;
  snippet: string;
  published_at: string | null;
  acquired_at: string | null;
}

export interface SearchOutcome {
  source: KeenableSource;
  results: KeenableHit[];
  /** usage.cost.amount_decimal, else usage.total.amount_decimal, else null. */
  costUsd: Decimal | null;
  warning?: string;
  /** Hits removed by host filtering. */
  filtered: number;
}

export interface FetchedPage {
  url: string;
  status: "ok" | "not_captured" | "no_content" | "failed";
  title: string | null;
  content: string | null;
  published_at: string | null;
  /** Null when the API gave none and no proxy exists. */
  acquired_at: string | null;
  /** True when acquired_at is copied from published_at (fallback fetch). */
  acquired_at_is_proxy: boolean;
  error?: { code?: string; message?: string; retryable?: boolean };
}

export interface FetchOutcome {
  source: KeenableSource;
  pages: FetchedPage[];
  costUsd: Decimal | null;
  filtered: number;
}

/** Thrown on 402. Never retried. A person must top up. */
export class KeenablePaymentError extends Error {
  constructor(public requestId: string | null) {
    super("Keenable balance is empty (402)");
  }
}

export class KeenableHttpError extends Error {
  constructor(
    public status: number,
    public code: string | null,
    public requestId: string | null,
    message: string,
  ) {
    super(message);
  }
}

export interface KeenableRecord {
  request: unknown;
  response: unknown;
}

export interface KeenableOptions {
  apiKey: string;
  baseUrl?: string;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  /** Minimum gap between requests. Default 125 ms (8 per second, section 4.3). */
  minIntervalMs?: number;
  /** Upper bound for one 429 wait. Default 30 s. */
  maxRetryAfterMs?: number;
  /** Timeout of one HTTP request. Default 20 s, well under the runner lease (LEASE_MS, 5 minutes). */
  requestTimeoutMs?: number;
  /** No new 429 retry after this much time in one call. Default 120 s, so that one call ends inside the lease. */
  maxCallMs?: number;
  /** How long to skip Time Machine after a 403 not enabled. Default 5 minutes. */
  timeMachineRetryMs?: number;
  /** Hosts never returned, for example the question source. Matches host and subdomains. */
  blockedHosts?: string[];
  /** Called after each successful call, for the replay_store writer. */
  record?: (rec: KeenableRecord) => void | Promise<void>;
}

export interface FrozenSearchInput {
  query: string;
  /** RFC 3339 with offset. The server sets it from the run. */
  asOf: string;
  maxResults?: number;
  snippetMaxLength?: number;
}

export interface FrozenFetchInput {
  urls: string[];
  asOf: string;
  maxChars?: number;
}

export interface LiveSearchInput {
  query: string;
  maxResults?: number;
  snippetMaxLength?: number;
}

export interface LiveFetchInput {
  urls: string[];
  maxChars?: number;
  /** Default 24 (section 8). */
  maxAgeHours?: number;
}

const DEFAULT_BASE = "https://api.keenable.ai";

export function hostBlocked(url: string, blocked: string[]): boolean {
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return true;
  }
  return blocked.some((b) => {
    const h = b.toLowerCase().replace(/^\*?\./, "");
    return host === h || host.endsWith("." + h);
  });
}

/** usage.cost.amount_decimal, fall back to usage.total.amount_decimal. */
export function usageCost(usage: unknown): Decimal | null {
  const u = usage as { cost?: { amount_decimal?: unknown }; total?: { amount_decimal?: unknown } } | null | undefined;
  const c = u?.cost?.amount_decimal ?? u?.total?.amount_decimal;
  return typeof c === "string" ? c : typeof c === "number" ? String(c) : null;
}

function hit(r: Record<string, unknown>): KeenableHit {
  return {
    title: String(r.title ?? ""),
    url: String(r.url ?? ""),
    snippet: String(r.snippet ?? ""),
    published_at: typeof r.published_at === "string" ? r.published_at : null,
    acquired_at: typeof r.acquired_at === "string" ? r.acquired_at : null,
  };
}

type Raw = { status: number; json: any; requestId: string | null };

export function createKeenable(opts: KeenableOptions) {
  const base = opts.baseUrl ?? DEFAULT_BASE;
  const doFetch = opts.fetchImpl ?? fetch;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = opts.now ?? (() => Date.now());
  const minGap = opts.minIntervalMs ?? 125;
  const maxWait = opts.maxRetryAfterMs ?? 30_000;
  const requestTimeout = opts.requestTimeoutMs ?? 20_000;
  const maxCall = opts.maxCallMs ?? 120_000;
  const tmRetry = opts.timeMachineRetryMs ?? 300_000;
  const blocked = opts.blockedHosts ?? [];
  let nextSlot = 0;
  let tmOffUntil = 0;

  async function pace(): Promise<void> {
    const t = now();
    const slot = Math.max(t, nextSlot);
    nextSlot = slot + minGap;
    if (slot > t) await sleep(slot - t);
  }

  /** POST with 429 handling. 5xx is not retried: a paid POST may already be billed. Returns status and body for other statuses. */
  async function post(path: string, body: unknown): Promise<Raw> {
    let attempt429 = 0;
    const start = now();
    for (;;) {
      await pace();
      const res = await doFetch(base + path, {
        method: "POST",
        headers: { "X-API-Key": opts.apiKey, "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(requestTimeout),
      });
      const requestId = res.headers.get("X-Request-Id");
      let json: any = null;
      try {
        json = await res.json();
      } catch {
        json = null;
      }
      if (res.status === 402) throw new KeenablePaymentError(requestId);
      if (res.status === 429 && attempt429 < 5) {
        attempt429++;
        const ra = Number(res.headers.get("Retry-After"));
        const wait = Math.min(Number.isFinite(ra) && ra > 0 ? ra * 1000 : 1000, maxWait);
        if (now() - start + wait > maxCall) return { status: res.status, json, requestId };
        await sleep(wait);
        continue;
      }
      return { status: res.status, json, requestId };
    }
  }

  function fail(r: Raw): never {
    throw new KeenableHttpError(r.status, r.json?.code ?? null, r.requestId, `Keenable ${r.status} ${r.json?.code ?? ""}`.trim());
  }

  const notEnabled = (r: Raw) =>
    r.status === 403 && (r.json?.code === "time_machine_not_enabled" || r.json?.error === "Feature not enabled");

  async function rec(request: unknown, response: unknown) {
    await opts.record?.({ request, response });
  }

  function cleanHits(raw: unknown): { hits: KeenableHit[]; filtered: number } {
    const all = (Array.isArray(raw) ? raw : []).map((r) => hit(r as Record<string, unknown>));
    const hits = all.filter((h) => !hostBlocked(h.url, blocked));
    return { hits, filtered: all.length - hits.length };
  }

  function pageFromTm(r: Record<string, any>): FetchedPage {
    const ok = r.status === "ok";
    return {
      url: String(r.url),
      status: ["ok", "not_captured", "no_content", "failed"].includes(r.status) ? r.status : "failed",
      title: ok ? (r.title ?? null) : null,
      content: ok ? (r.content ?? null) : null,
      published_at: r.published_at ?? null,
      acquired_at: r.acquired_at ?? null,
      acquired_at_is_proxy: false,
      error: r.error ? { code: r.error.code, message: r.error.message, retryable: r.error.retryable } : undefined,
    };
  }

  function pageFromLive(r: Record<string, any>, proxyAcquired: boolean): FetchedPage {
    const ok = !r.error && typeof r.content === "string";
    const pub = typeof r.published_at === "string" ? r.published_at : null;
    const own = typeof r.acquired_at === "string" ? r.acquired_at : null;
    // The stored copy has no acquired_at. In the fallback, published_at stands in for it.
    const useProxy = own === null && proxyAcquired && pub !== null;
    return {
      url: String(r.url),
      status: ok ? "ok" : "failed",
      title: ok ? (r.title ?? null) : null,
      content: ok ? r.content : null,
      published_at: pub,
      acquired_at: own ?? (useProxy ? pub : null),
      acquired_at_is_proxy: useProxy,
      error: r.error ? { code: r.error.code, message: r.error.message, retryable: r.error.retryable } : undefined,
    };
  }

  /** Time Machine first. On 403 time_machine_not_enabled, use /v1/search with query_time. */
  async function searchFrozen(i: FrozenSearchInput): Promise<SearchOutcome> {
    const max = i.maxResults ?? 5;
    if (now() >= tmOffUntil) {
      const body: Record<string, unknown> = { query: i.query, as_of: i.asOf, max_results: max };
      if (i.snippetMaxLength) body.snippet_max_length = i.snippetMaxLength;
      const r = await post("/v1/time-machine/search", body);
      if (r.status === 200) {
        const { hits, filtered } = cleanHits(r.json?.results);
        await rec({ path: "time-machine/search", body }, r.json);
        return { source: "time_machine", results: hits, costUsd: usageCost(r.json?.usage), warning: r.json?.warning, filtered };
      }
      if (!notEnabled(r)) fail(r);
      tmOffUntil = now() + tmRetry;
    }
    const body: Record<string, unknown> = { query: i.query, mode: "pro", query_time: i.asOf, max_results: max };
    if (blocked.length) body.exclude_domains = blocked;
    if (i.snippetMaxLength) body.snippet_max_length = i.snippetMaxLength;
    const r = await post("/v1/search", body);
    if (r.status !== 200) fail(r);
    const { hits, filtered } = cleanHits(r.json?.results);
    await rec({ path: "search", body }, r.json);
    return { source: "query_time", results: hits, costUsd: usageCost(r.json?.usage), warning: r.json?.warning, filtered };
  }

  async function fetchFrozen(i: FrozenFetchInput): Promise<FetchOutcome> {
    const urls = i.urls.filter((u) => !hostBlocked(u, blocked));
    const filtered = i.urls.length - urls.length;
    if (urls.length === 0) return { source: "time_machine", pages: [], costUsd: null, filtered };
    const maxChars = i.maxChars ?? 8000;
    if (now() >= tmOffUntil) {
      const body = { urls, as_of: i.asOf, content: { max_chars: maxChars } };
      const r = await post("/v1/time-machine/fetch", body);
      if (r.status === 200) {
        await rec({ path: "time-machine/fetch", body }, r.json);
        return {
          source: "time_machine",
          pages: (r.json?.results ?? []).map(pageFromTm),
          costUsd: usageCost(r.json?.usage),
          filtered,
        };
      }
      if (!notEnabled(r)) fail(r);
      tmOffUntil = now() + tmRetry;
    }
    const body = { urls, content: { max_chars: maxChars }, retrieval: { max_age_hours: -1 } };
    const r = await post("/v1/fetch", body);
    if (r.status !== 200) fail(r);
    await rec({ path: "fetch", body }, r.json);
    return {
      source: "query_time",
      pages: (r.json?.results ?? []).map((x: Record<string, any>) => pageFromLive(x, true)),
      costUsd: usageCost(r.json?.usage),
      filtered,
    };
  }

  async function searchLive(i: LiveSearchInput): Promise<SearchOutcome> {
    const body: Record<string, unknown> = { query: i.query, mode: "pro", max_results: i.maxResults ?? 5 };
    if (blocked.length) body.exclude_domains = blocked;
    if (i.snippetMaxLength) body.snippet_max_length = i.snippetMaxLength;
    const r = await post("/v1/search", body);
    if (r.status !== 200) fail(r);
    const { hits, filtered } = cleanHits(r.json?.results);
    await rec({ path: "search", body }, r.json);
    return { source: "live", results: hits, costUsd: usageCost(r.json?.usage), warning: r.json?.warning, filtered };
  }

  async function fetchLive(i: LiveFetchInput): Promise<FetchOutcome> {
    const urls = i.urls.filter((u) => !hostBlocked(u, blocked));
    const filtered = i.urls.length - urls.length;
    if (urls.length === 0) return { source: "live", pages: [], costUsd: null, filtered };
    const body = { urls, content: { max_chars: i.maxChars ?? 8000 }, retrieval: { max_age_hours: i.maxAgeHours ?? 24 } };
    const r = await post("/v1/fetch", body);
    if (r.status !== 200) fail(r);
    await rec({ path: "fetch", body }, r.json);
    return {
      source: "live",
      pages: (r.json?.results ?? []).map((x: Record<string, any>) => pageFromLive(x, false)),
      costUsd: usageCost(r.json?.usage),
      filtered,
    };
  }

  return { searchFrozen, fetchFrozen, searchLive, fetchLive };
}

export type Keenable = ReturnType<typeof createKeenable>;

/** Client from env. Throws when KEENABLE_API_KEY is missing. */
export function keenableFromEnv(extra: Partial<KeenableOptions> = {}): Keenable {
  const apiKey = process.env.KEENABLE_API_KEY;
  if (!apiKey) throw new Error("KEENABLE_API_KEY is not set");
  return createKeenable({ apiKey, ...extra });
}
