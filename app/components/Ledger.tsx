"use client";
import type { HistoryEntry, LedgerRow } from "../lib/derive";
import { clock, f3 } from "../lib/format";
import { Glyph } from "./Glyph";

/** Balance changes seen by the dashboard, newest first. Debits close together merge into one row. */
export function CreditLedger({ rows }: { rows: LedgerRow[] }) {
  if (!rows.length) return <div className="empty">Balance changes appear here as the run spends credits.</div>;
  return (
    <div className="grid-list ledger" role="table">
      <div className="gl-h" role="row"><span>Time</span><span>Change</span><span className="r">Credits</span><span className="r">Balance</span></div>
      {rows.slice(-8).reverse().map((r) => (
        <div className="gl-r" role="row" key={r.t}>
          <span className="num dim">{clock(r.t)}</span>
          <span>{r.delta > 0 ? "Top up" : "Searches and page reads"}</span>
          <span className={`r num ${r.delta > 0 ? "pos" : "neg"}`}>{r.delta > 0 ? "+" : ""}{r.delta}</span>
          <span className="r num">{r.balance}</span>
        </div>
      ))}
    </div>
  );
}

/** Runs started or loaded in this browser. Click one to load it again. */
export function RunHistory({ list, current, onLoad, onClear }: { list: HistoryEntry[]; current: string[]; onLoad: (e: HistoryEntry) => void; onClear: () => void }) {
  if (!list.length) return <div className="empty">Runs you start or replay are kept here, in this browser.</div>;
  return (
    <div className="grid-list history" role="table">
      <div className="gl-h" role="row"><span>Run</span><span className="r">Answered</span><span className="r">Brier</span><span className="r">Market</span><span className="r">After cutoff</span><span className="r">Started</span></div>
      {list.map((e) => {
        const leak = e.leaked > 0;
        return (
          <button key={e.id} role="row" className={`gl-r ${current.includes(e.id) ? "on" : ""}`} onClick={() => onLoad(e)} title="Load this run">
            <span className="gl-run">
              <Glyph kind={e.status === "done" ? "done" : e.status === "error" ? "error" : "running"} />
              <span className="num">{e.id}</span>
              <span className={`tag ${e.mode === "frozen" ? "accent" : "plain"}`}>{e.mode === "frozen" ? "Frozen" : "Live"}</span>
              {e.replay && <span className="tag plain">Replay</span>}
              {e.contaminated && <span className="tag bad" title="Contaminated: read pages after the cutoff">Leaked</span>}
            </span>
            <span className="r num">{e.done}/{e.n}</span>
            <span className={`r num ${e.brier !== null && e.market !== null ? (leak ? "warn" : e.brier <= e.market ? "pos" : "neg") : ""}`}>{f3(e.brier)}</span>
            <span className="r num dim">{f3(e.market)}</span>
            <span className={`r num ${leak ? "neg" : "pos"}`}>{e.leaked}/{e.served}</span>
            <span className="r num dim">{clock(e.t)}</span>
          </button>
        );
      })}
      <div className="gl-foot"><button className="link" onClick={onClear}>Clear history</button></div>
    </div>
  );
}
