import type { QuestionView } from "../lib/api";

const pct = (p: number | null) => (p === null ? "none" : `${Math.round(p * 100)}%`);

export function QuestionCard({ q }: { q: QuestionView }) {
  return (
    <div className="card">
      <div className="row">
        <span className={`status ${q.status}`}>{q.status.replace("_", " ")}</span>
        {q.docs_leaked > 0 && <span className="tag bad">{q.docs_leaked} leaked</span>}
      </div>
      <h3>{q.text}</h3>
      <div className="trace">
        {q.queries.map((s, i) => (
          <div key={i}>search: {s}</div>
        ))}
        {q.hosts.length > 0 && <div>hosts: {q.hosts.join(", ")}</div>}
      </div>
      <div className="nums">
        <div>Forecast <b>{pct(q.probability)}</b></div>
        <div>Market <b>{pct(q.market_prob_at_as_of)}</b></div>
        {q.outcome !== null && (
          <div>Outcome <b>{q.outcome === 1 ? "YES" : "NO"}</b></div>
        )}
      </div>
    </div>
  );
}
