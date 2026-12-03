"use client";
import { useEffect, useRef } from "react";
import { clock } from "../lib/format";

export interface LogLine { t: number; lv: "info" | "warn" | "err" | "dbg"; msg: string }

/** Tail of client side run events. Sticks to the bottom unless the user scrolls up. */
export function EventLog({ lines }: { lines: LogLine[] }) {
  const ref = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  useEffect(() => {
    const el = ref.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [lines]);
  return (
    <div className="log" ref={ref} onScroll={(e) => { const el = e.currentTarget; stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 20; }}>
      {lines.length === 0 && <div><span className="ts">--:--:--</span><span className="lv">idle</span><span className="msg">waiting for a run</span></div>}
      {lines.map((l, i) => (
        <div key={i}>
          <span className="ts">{clock(l.t)}</span>
          <span className={`lv ${l.lv}`}>{l.lv.toUpperCase()}</span>
          <span className="msg" title={l.msg}>{l.msg}</span>
        </div>
      ))}
    </div>
  );
}
