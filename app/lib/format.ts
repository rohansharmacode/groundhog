/** Display helpers. No business logic. */
export const pct = (p: number | null | undefined) => (p == null ? "–" : `${(p * 100).toFixed(0)}%`);
export const f3 = (n: number | null | undefined) => (n == null ? "–" : n.toFixed(3));
export const clock = (t: number) => new Date(t).toTimeString().slice(0, 8);
export function dur(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(s / 60);
  return `${String(m).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
}
/** "2026-09-01T00:00:00+00:00" to "2026-09-01 00:00 UTC". Falls back to the input. */
export function asOfLabel(s: string): string {
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) return s;
  return `${d.toISOString().slice(0, 16).replace("T", " ")} UTC`;
}
export const brier = (p: number, o: number) => (p - o) ** 2;
export const STUB_MODEL_ID = "stub";

/** Decimal USD string to integer micro-USD. Null when invalid. No float math. */
function microUsd(s: string): bigint | null {
  const m = /^(\d+)(?:\.(\d+))?$/.exec(s.trim());
  if (!m) return null;
  return BigInt(m[1]!) * 1_000_000n + BigInt((m[2] ?? "").padEnd(6, "0").slice(0, 6));
}
/** Price per credit as "0.0100", computed in integer micro-USD and truncated to 4 places. */
export function perCredit(priceUsd: string, credits: number): string {
  const u = microUsd(priceUsd);
  if (u === null || !Number.isInteger(credits) || credits <= 0) return "–";
  const per = u / BigInt(credits);
  const whole = per / 1_000_000n;
  const frac = (per % 1_000_000n).toString().padStart(6, "0").slice(0, 4);
  return `${whole}.${frac}`;
}
