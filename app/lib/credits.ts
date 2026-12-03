/** Decimal string to micro units as BigInt. No float math. Null when invalid. */
function micro(s: string): bigint | null {
  const m = /^(\d+)(?:\.(\d+))?$/.exec(s.trim());
  if (!m) return null;
  return BigInt(m[1]!) * 1_000_000n + BigInt((m[2] ?? "").padEnd(6, "0").slice(0, 6));
}

/** True when balance covers need. Both are decimal strings. Invalid input counts as not enough. */
export function creditsAtLeast(balance: string, need: string): boolean {
  const b = micro(balance);
  const n = micro(need);
  return b !== null && n !== null && b >= n;
}
