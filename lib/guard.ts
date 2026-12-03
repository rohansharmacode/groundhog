/** Training data cutoffs (docs/CONTEXT.md 4.7, checked 2 December 2026). First match wins. */
const CUTOFFS: Array<{ pattern: RegExp; cutoff: string }> = [
  { pattern: /(haiku|sonnet|opus|fable)[-\s]?5[-.\s]?[15]/i, cutoff: "2026-06-30T23:59:59Z" },
  { pattern: /opus[-\s]?5(?![-.\d])/i, cutoff: "2026-05-31T23:59:59Z" },
  { pattern: /sonnet[-\s]?5(?![-.\d])/i, cutoff: "2026-01-31T23:59:59Z" },
  { pattern: /haiku[-\s]?4[-.\s]?5/i, cutoff: "2025-07-31T23:59:59Z" },
];

/** Returns the cutoff for a model id, or null when the model is not in the table. */
export function modelCutoff(model: string): string | null {
  // Allow an optional -YYYYMMDD suffix, for example claude-opus-5-20260601.
  const id = model.replace(/-\d{8}$/, "");
  for (const row of CUTOFFS) if (row.pattern.test(id)) return row.cutoff;
  return null;
}

/** Labels a run contaminated when as_of is not after the model cutoff (section 12). Unknown model: contaminated. */
export function isContaminated(asOf: string, model: string): boolean {
  const cutoff = modelCutoff(model);
  if (cutoff === null) return true;
  const t = Date.parse(asOf);
  if (Number.isNaN(t)) throw new Error(`invalid as_of: ${asOf}`);
  return t <= Date.parse(cutoff);
}

/** Section 6: hosts that the agent must not read. Suffix match, so subdomains are blocked too. */
export const BLOCKED_HOSTS = ["polymarket.com", "kalshi.com", "metaculus.com", "manifold.markets", "predictit.org"];

export function isBlockedUrl(url: string): boolean {
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase().replace(/\.$/, "");
  } catch {
    return false;
  }
  return BLOCKED_HOSTS.some((b) => host === b || host.endsWith("." + b));
}

/** Removes blocked hosts from search results. */
export function filterBlockedResults<T extends { url: string }>(results: T[]): T[] {
  return results.filter((r) => !isBlockedUrl(r.url));
}
