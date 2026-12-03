import type { RunView } from "../lib/api";
import { f3 } from "../lib/format";
import { BrierBars } from "./Charts";

function isStub(v: RunView | null) { return v?.run.model === "stub"; }

/** Frozen against control. Lower Brier is better. 0.25 equals always 0.5. */
export function ScorePanel({ frozen, live }: { frozen: RunView | null; live: RunView | null }) {
  const a = frozen?.score ?? null, b = live?.score ?? null;
  const cell = (v: string | number, cls = "") => <td className={cls}>{v}</td>;
  const best = (x: number | null | undefined, y: number | null | undefined) => (x != null && y != null && x < y ? "best" : "");
  const stub = isStub(frozen) || isStub(live);

  return (
    <section className="panel">
      <div className="panel-h">
        <h2>Eval: frozen vs control</h2>
        <span className="hint">Brier, lower is better</span>
        <span className="spacer" />
        {frozen?.run.contaminated && <span className="tag bad">FROZEN · CONTAMINATED</span>}
        {live?.run.contaminated && <span className="tag bad">CONTROL · CONTAMINATED</span>}
        {stub && <span className="tag bad">STUB MODEL · NOT A REAL RESULT</span>}
      </div>
      <div className="panel-b">
        {!a && !b ? (
          <div className="empty">Scores appear when every question of a run is done. Outcomes stay hidden until then.</div>
        ) : (
          <>
            <BrierBars
              rows={[
                { label: "Agent · frozen", v: a?.brier_agent_all ?? null, n: a?.n_all ?? 0, accent: true },
                { label: "Agent · control", v: b?.brier_agent_all ?? null, n: b?.n_all ?? 0 },
                { label: "Market at as_of", v: a?.brier_market ?? b?.brier_market ?? null, n: a?.n_market ?? b?.n_market ?? 0 },
              ]}
            />
            <table className="cmp" style={{ marginTop: 10 }}>
              <thead><tr><th>Metric</th><th>Frozen</th><th>Control</th></tr></thead>
              <tbody>
                <tr><td>Brier, all questions</td>{cell(a ? `${f3(a.brier_agent_all)} (n=${a.n_all})` : "–", best(a?.brier_agent_all, b?.brier_agent_all))}{cell(b ? `${f3(b.brier_agent_all)} (n=${b.n_all})` : "–", best(b?.brier_agent_all, a?.brier_agent_all))}</tr>
                <tr><td>Brier, agent on market subset</td>{cell(a ? `${f3(a.brier_agent_market_subset)} (n=${a.n_market})` : "–")}{cell(b ? `${f3(b.brier_agent_market_subset)} (n=${b.n_market})` : "–")}</tr>
                <tr><td>Brier, market</td>{cell(a ? f3(a.brier_market) : "–", "dim")}{cell(b ? f3(b.brier_market) : "–", "dim")}</tr>
                <tr><td>Beat market</td>{cell(a ? `${a.beat_market_count} / ${a.n_market}` : "–")}{cell(b ? `${b.beat_market_count} / ${b.n_market}` : "–")}</tr>
                <tr><td>Documents served</td>{cell(a?.docs_served ?? "–")}{cell(b?.docs_served ?? "–")}</tr>
                <tr><td>Documents leaked</td>{cell(a?.docs_leaked ?? "–", a && a.docs_leaked > 0 ? "bad" : "")}{cell(b?.docs_leaked ?? "–", b && b.docs_leaked > 0 ? "bad" : "")}</tr>
                <tr><td>Contaminated</td>{cell(frozen ? (frozen.run.contaminated ? "yes" : "no") : "–", frozen?.run.contaminated ? "bad" : "")}{cell(live ? (live.run.contaminated ? "yes" : "no") : "–", live?.run.contaminated ? "bad" : "")}</tr>
                <tr><td>Credits spent</td>{cell(a?.credits_spent ?? "–")}{cell(b?.credits_spent ?? "–")}</tr>
                <tr><td>Keenable cost (USD)</td>{cell(a ? a.keenable_cost_usd : "–", "dim")}{cell(b ? b.keenable_cost_usd : "–", "dim")}</tr>
              </tbody>
            </table>
            {a && a.docs_leaked === 0 && <div className="callout ok">Frozen run: {a.docs_served} documents served, 0 after the cutoff.</div>}
            {b && b.docs_leaked === 0 && <div className="callout">Control run: {b.docs_served} documents served, 0 after the cutoff.</div>}
            {b && b.docs_leaked > 0 && <div className="callout">Control run: {b.docs_leaked} of {b.docs_served} documents came from after the cutoff.</div>}
          </>
        )}
      </div>
    </section>
  );
}
