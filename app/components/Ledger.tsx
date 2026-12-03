"use client";
import type { HistoryEntry, LedgerRow } from "../lib/derive";
import { clock, f3 } from "../lib/format";

/** Balance changes seen by the dashboard, newest first. Debits close together merge into one row. */
export function CreditLedger({ rows }: { rows: LedgerRow[] }) {
  if (!rows.length) return <div className="empty">Balance changes appear here as the run spends credits.</div>;
  return (
    <table className="tbl ledger">
      <thead><tr><th>time</th><th>change</th><th className="r">credits</th><th className="r">balance</th></tr></thead>
      <tbody>
        {rows.slice(-14).reverse().map((r) => (
          <tr key={r.t}>
            <td className="num dim">{clock(r.t)}</td>
            <td>{r.delta > 0 ? "Top up" : "Searches and page reads"}</td>
            <td className={`r num ${r.delta > 0 ? "pos" : "neg"}`}>{r.delta > 0 ? "+" : ""}{r.delta}</td>
            <td className="r num">{r.balance}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** Runs started or loaded in this browser. Click one to load it again. */
export function RunHistory({ list, current, onLoad, onClear }: { list: HistoryEntry[]; current: string[]; onLoad: (e: HistoryEntry) => void; onClear: () => void }) {
  if (!list.length) return <div className="empty">Runs you start or replay are kept here, in this browser.</div>;
  return (
    <div>
      <table className="tbl history">
        <thead><tr><th>run</th><th>web</th><th className="r">answered</th><th className="r">brier</th><th className="r">market</th><th className="r">leaked</th><th className="r">credits</th><th>started</th></tr></thead>
        <tbody>
          {list.map((e) => (
            <tr key={e.id} className={`q ${current.includes(e.id) ? "open" : ""}`} onClick={() => onLoad(e)} title="Load this run">
              <td className="num">{e.id}{e.replay && <span className="dim"> replay</span>}{e.contaminated && <span className="lk"> contaminated</span>}</td>
              <td>{e.mode === "frozen" ? "Frozen" : "Live"}</td>
              <td className="r num">{e.done}/{e.n}</td>
              <td className="r num">{f3(e.brier)}</td>
              <td className="r num dim">{f3(e.market)}</td>
              <td className={`r num ${e.leaked > 0 ? "lk" : ""}`}>{e.leaked}/{e.served}</td>
              <td className="r num">{e.credits ?? "–"}</td>
              <td className="num dim">{clock(e.t)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <button className="link" style={{ marginTop: 10 }} onClick={onClear}>Clear history</button>
    </div>
  );
}
