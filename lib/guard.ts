/** Training data cutoffs (docs/CONTEXT.md 4.7, checked 2 December 2026). First match wins. */
const CUTOFFS: Array<{ pattern: RegExp; cutoff: string }> = [
  { pattern: /(haiku|sonnet|opus|fable)[-\s]?5[-.\s]?[15]/i, cutoff: "2026-06-30T23:59:59Z" },
  { pattern: /opus[-\s]?5(?![-.\d])/i, cutoff: "2026-05-31T23:59:59Z" },
  { pattern: /sonnet[-\s]?5(?![-.\d])/i, cutoff: "2026-01-31T23:59:59Z" },
  { pattern: /haiku[-\s]?4[-.\s]?5/i, cutoff: "2025-07-31T23:59:59Z" },
  // Verda open-weight models. Anchored to the exact ids.
  // Source: Verda model page, knowledge cutoff April 2026.
  { pattern: /^glm-5-4$/, cutoff: "2026-04-30T23:59:59Z" },
  // No published cutoff. Release date 23 Oct 2026 used as a conservative upper bound.
  { pattern: /^kimi-k3-1-pro$/, cutoff: "2026-10-23T00:00:00Z" },
  // No published cutoff. Release date 17 Oct 2026 used as an upper bound.
  { pattern: /^deepseek-4-1-flash-1017$/, cutoff: "2026-10-17T00:00:00Z" },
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

/** Run and question ids. Checked before any DB call: a NUL byte or other odd byte gets 404, not a Postgres error. */
export const ID_RE = /^[A-Za-z0-9_.-]{1,128}$/;

export function isValidId(id: unknown): id is string {
  return typeof id === "string" && ID_RE.test(id);
}

/** Host names that point to the local machine or to a cloud metadata service. */
const LOCAL_HOSTS = ["localhost", "metadata.google.internal", "metadata", "instance-data"];

function ipv4Bytes(host: string): number[] | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!m) return null;
  const b = m.slice(1).map(Number);
  return b.every((n) => n <= 255) ? b : null;
}

/** IPv4 in 0/8, 10/8, 100.64/10, 127/8, 169.254/16 (metadata 169.254.169.254 too), 172.16/12, 192.168/16, 198.18/15, 224/3. */
function isPrivateIpv4(b: number[]): boolean {
  const [a, c] = b;
  return (
    a === 0 || a === 10 || a === 127 || a >= 224 ||
    (a === 100 && c >= 64 && c <= 127) ||
    (a === 169 && c === 254) ||
    (a === 172 && c >= 16 && c <= 31) ||
    (a === 192 && c === 168) ||
    (a === 198 && (c === 18 || c === 19))
  );
}

/** Expands an IPv6 literal (no brackets) to 8 groups. Null when it is not a valid IPv6 literal. */
function ipv6Groups(host: string): number[] | null {
  let h = host;
  const v4 = /(\d+\.\d+\.\d+\.\d+)$/.exec(h);
  if (v4) {
    const b = ipv4Bytes(v4[1]);
    if (!b) return null;
    h = h.slice(0, -v4[1].length) + `${((b[0] << 8) | b[1]).toString(16)}:${((b[2] << 8) | b[3]).toString(16)}`;
  }
  const parts = h.split("::");
  if (parts.length > 2) return null;
  const hs = parts[0] ? parts[0].split(":") : [];
  const ts = parts.length === 2 && parts[1] ? parts[1].split(":") : [];
  const fill = parts.length === 2 ? 8 - hs.length - ts.length : 0;
  if (fill < 0) return null;
  const all = [...hs, ...Array<string>(fill).fill("0"), ...ts];
  if (all.length !== 8 || !all.every((g) => /^[0-9a-f]{1,4}$/i.test(g))) return null;
  return all.map((g) => parseInt(g, 16));
}

function isPrivateIpv6(g: number[]): boolean {
  const v4 = [g[6] >> 8, g[6] & 255, g[7] >> 8, g[7] & 255];
  if (g.slice(0, 7).every((x) => x === 0) && g[7] <= 1) return true; // :: and ::1
  if ((g[0] & 0xfe00) === 0xfc00) return true; // fc00::/7 unique local, metadata fd00:ec2::254 too
  if ((g[0] & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
  if ((g[0] & 0xff00) === 0xff00) return true; // multicast
  // IPv4-mapped ::ffff:a.b.c.d and IPv4-compatible ::a.b.c.d: check the IPv4 part.
  if (g.slice(0, 5).every((x) => x === 0) && (g[5] === 0xffff || g[5] === 0)) return isPrivateIpv4(v4);
  // NAT64 64:ff9b::/96 with an IPv4 part.
  if (g[0] === 0x64 && g[1] === 0xff9b && g.slice(2, 6).every((x) => x === 0)) return isPrivateIpv4(v4);
  return false;
}

/**
 * Fetch guard, before the meter. Null when the URL may go to the fetch provider. Else the reason:
 * "invalid_url": not a URL, not http or https, or has user info.
 * "private_address": an IP literal in a private, loopback, link-local or metadata range, or a local host name.
 * The URL parser turns forms like 2130706433 or 0x7f.1 into dotted IPv4 first, so those are caught too.
 */
export function unsafeFetchUrl(url: unknown): "invalid_url" | "private_address" | null {
  if (typeof url !== "string" || url.length > 2048) return "invalid_url";
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return "invalid_url";
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return "invalid_url";
  if (u.username || u.password) return "invalid_url";
  const host = u.hostname.toLowerCase().replace(/\.$/, "");
  if (!host) return "invalid_url";
  if (LOCAL_HOSTS.some((h) => host === h || host.endsWith("." + h)) || host.endsWith(".internal") || host.endsWith(".local")) {
    return "private_address";
  }
  if (host.startsWith("[")) {
    const g = ipv6Groups(host.slice(1, -1));
    return !g || isPrivateIpv6(g) ? "private_address" : null;
  }
  const v4 = ipv4Bytes(host);
  if (v4) return isPrivateIpv4(v4) ? "private_address" : null;
  return null;
}
