"use client";
import { useEffect, useRef, useState } from "react";

/** Smoothly animates a number toward its target. Returns the shown value. */
export function useTween(target: number, ms = 450): number {
  const [v, setV] = useState(target);
  const from = useRef(target);
  const cur = useRef(target);
  useEffect(() => {
    if (!Number.isFinite(target)) return;
    from.current = cur.current;
    const t0 = performance.now();
    let raf = 0;
    const step = (t: number) => {
      const k = Math.min(1, (t - t0) / ms);
      const e = 1 - Math.pow(1 - k, 3);
      cur.current = from.current + (target - from.current) * e;
      setV(cur.current);
      if (k < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [target, ms]);
  return v;
}

/** Animated number. Integers by default. */
export function Num({ value, digits = 0, ms }: { value: number; digits?: number; ms?: number }) {
  const v = useTween(value, ms);
  return <>{v.toFixed(digits)}</>;
}
