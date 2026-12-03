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
