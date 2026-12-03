import type { RunView } from "../lib/api";

const f = (n: number | null) => (n === null ? "none" : n.toFixed(3));

function Col({ title, v }: { title: string; v: RunView | null }) {
  const s = v?.score ?? null;
  return (
    <div className="col">
      <h3>{title}</h3>
      {!s ? (
        <p className="muted">{v ? "Score appears when every question is done." : "No run yet."}</p>
      ) : (
        <table>
          <tbody>
            <tr><td>Brier, all ({s.n_all} questions)</td><td>{f(s.brier_agent_all)}</td></tr>
            <tr><td>Brier, agent on market subset ({s.n_market})</td><td>{f(s.brier_agent_market_subset)}</td></tr>
            <tr><td>Brier, market ({s.n_market})</td><td>{f(s.brier_market)}</td></tr>
            <tr><td>Beat market</td><td>{s.beat_market_count} of {s.n_market}</td></tr>
            <tr><td>Documents served</td><td>{s.docs_served}</td></tr>
            <tr className={s.docs_leaked > 0 ? "bad" : ""}>
              <td>Documents leaked</td>
              <td>{s.docs_leaked}{s.docs_leaked > 0 ? ` of ${s.docs_served} came from after the cutoff` : ""}</td>
            </tr>
            <tr><td>Credits spent</td><td>{s.credits_spent}</td></tr>
          </tbody>
        </table>
      )}
    </div>
  );
}

export function ScorePanel({ frozen, live }: { frozen: RunView | null; live: RunView | null }) {
  return (
    <section className="panel">
      <h2>Score. Lower Brier is better. 0.25 equals always 0.5.</h2>
      <div className="cols">
        <Col title="Frozen (Time Machine)" v={frozen} />
        <Col title="Control (live web)" v={live} />
      </div>
    </section>
  );
}
