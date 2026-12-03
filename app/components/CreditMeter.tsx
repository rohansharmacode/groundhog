import { Num } from "../lib/useTween";

/** Hue for a fill ratio: 140 (green) when full, 40 (amber) near a quarter, 0 (red) when empty. */
export function creditHue(ratio: number): number {
  const r = Number.isFinite(ratio) ? Math.max(0, Math.min(1, ratio)) : 0;
  return Math.round(r * 140);
}

/** One live credit indicator. The number counts down and the colour moves from green to red as it nears 0. */
export function CreditMeter({ value, full, size = "sm" }: { value: number; full: number; size?: "sm" | "lg" }) {
  const ok = Number.isFinite(value);
  const ratio = ok && full > 0 ? value / full : 0;
  // Red only for an empty balance, amber for a low one. A healthy balance stays green however high the peak was.
  const color = !ok || value <= 0 ? "var(--bad)" : value < 20 ? "var(--warn)" : "var(--good)";
  const segs = size === "lg" ? 40 : 16;
  const lit = Math.ceil(Math.max(0, Math.min(1, ratio)) * segs);
  return (
    <span className={`meter ${size}`} style={{ ["--meter" as string]: color, ["--fill" as string]: `${Math.round(Math.max(0, Math.min(1, ratio)) * 100)}%` }} title={ok ? `${value.toLocaleString()} of ${full.toLocaleString()} credits left` : "Balance unknown"}>
      <span className="meter-n num">{ok ? <Num value={value} /> : "–"}</span>
      <span className="meter-u">credits</span>
      <span className="meter-bar" aria-hidden>
        {Array.from({ length: segs }, (_, i) => <i key={i} className={i < lit ? "on" : ""} />)}
      </span>
    </span>
  );
}
