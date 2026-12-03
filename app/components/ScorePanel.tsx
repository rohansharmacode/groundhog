"use client";
import { useState } from "react";
import type { RunView } from "../lib/api";
import { f3 } from "../lib/format";
import { BrierBars } from "./Charts";

function isStub(v: RunView | null) { return v?.run.model === "stub"; }

/** Frozen against control against market. Lower Brier is better. 0.25 equals always 0.5. */
export function ScorePanel({ frozen, live }: { frozen: RunView | null; live: RunView | null }) {
  const [more, setMore] = useState(false);
  const a = frozen?.score ?? null, b = live?.score ?? null;
  const stub = isStub(frozen) || isStub(live);
  const best = (x: number | null | undefined, y: number | null | undefined) => (x != null && y != null && x < y ? "best" : "");

  return (
    <div className="score">
      <BrierBars
        rows={[
          { label: "frozen", v: a?.brier_agent_all ?? null, n: a?.n_all ?? 0, accent: true },
          { label: "live", v: b?.brier_agent_all ?? null, n: b?.n_all ?? 0 },
          { label: "market", v: a?.brier_market ?? b?.brier_market ?? null, n: a?.n_market ?? b?.n_market ?? 0 },
        ]}
      />
      <div className="score-foot">
        {frozen?.run.contaminated && <span className="flag bad" title="Model trained after this cutoff: it may already know the answers.">Frozen run contaminated</span>}
        {live?.run.contaminated && <span className="flag bad" title="Model trained after this cutoff: it may already know the answers.">Live run contaminated</span>}
        {stub && <span className="flag bad">Stub model, not a real result</span>}
        {a && <span className={a.docs_leaked > 0 ? "leak" : "clean"}><b>{a.docs_leaked}/{a.docs_served}</b> frozen pages after the cutoff</span>}
        {b && <span className={b.docs_leaked > 0 ? "leak" : "clean"}><b>{b.docs_leaked}/{b.docs_served}</b> live-web pages {b.docs_leaked > 0 ? "from " : ""}after the cutoff</span>}
        {!a && !b && <span className="dim">Brier score, lower is better. 0.25 is a coin flip.</span>}
        {(frozen || live) && (
          <span className="contam">Contaminated: frozen <b className={frozen?.run.contaminated ? "bad" : ""}>{frozen ? (frozen.run.contaminated ? "yes" : "no") : "–"}</b>, live <b className={live?.run.contaminated ? "bad" : ""}>{live ? (live.run.contaminated ? "yes" : "no") : "–"}</b></span>
        )}
        {(a || b) && <button className="link" onClick={() => setMore((m) => !m)}>{more ? "Hide details" : "Details"}</button>}
      </div>
      {more && (a || b) && (
        <table className="cmp">
          <thead><tr><th /><th>frozen</th><th>live</th></tr></thead>
          <tbody>
            <tr><td>brier, all</td><td className={best(a?.brier_agent_all, b?.brier_agent_all)}>{a ? `${f3(a.brier_agent_all)} n${a.n_all}` : "–"}</td><td className={best(b?.brier_agent_all, a?.brier_agent_all)}>{b ? `${f3(b.brier_agent_all)} n${b.n_all}` : "–"}</td></tr>
            <tr><td>brier, market subset</td><td>{a ? `${f3(a.brier_agent_market_subset)} n${a.n_market}` : "–"}</td><td>{b ? `${f3(b.brier_agent_market_subset)} n${b.n_market}` : "–"}</td></tr>
            <tr><td>market</td><td className="dim">{a ? f3(a.brier_market) : "–"}</td><td className="dim">{b ? f3(b.brier_market) : "–"}</td></tr>
            <tr><td>beat market</td><td>{a ? `${a.beat_market_count}/${a.n_market}` : "–"}</td><td>{b ? `${b.beat_market_count}/${b.n_market}` : "–"}</td></tr>
            <tr><td>docs leaked</td><td className={a && a.docs_leaked > 0 ? "bad" : ""}>{a ? `${a.docs_leaked}/${a.docs_served}` : "–"}</td><td className={b && b.docs_leaked > 0 ? "bad" : ""}>{b ? `${b.docs_leaked}/${b.docs_served}` : "–"}</td></tr>
            <tr><td>contaminated</td><td className={frozen?.run.contaminated ? "bad" : ""}>{frozen ? (frozen.run.contaminated ? "yes" : "no") : "–"}</td><td className={live?.run.contaminated ? "bad" : ""}>{live ? (live.run.contaminated ? "yes" : "no") : "–"}</td></tr>
            <tr><td>credits</td><td>{a?.credits_spent ?? "–"}</td><td>{b?.credits_spent ?? "–"}</td></tr>
            <tr><td>keenable usd</td><td className="dim">{a ? a.keenable_cost_usd : "–"}</td><td className="dim">{b ? b.keenable_cost_usd : "–"}</td></tr>
          </tbody>
        </table>
      )}
    </div>
  );
}
