"use client";
import { useEffect, useState } from "react";
import { PageHead, SiteNav } from "../components/SiteNav";
import { errText, pub, type NewKey } from "../lib/public";
import { DEFAULT_SET } from "../lib/useSets";
import "../globals.css";

function Code({ title, text }: { title: string; text: string }) {
  const [ok, setOk] = useState(false);
  const copy = async () => {
    try { await navigator.clipboard.writeText(text); setOk(true); setTimeout(() => setOk(false), 1400); } catch { /* clipboard blocked */ }
  };
  return (
    <div className="code">
      <div className="code-h"><span>{title}</span><button className="lnk" onClick={() => void copy()}>{ok ? "Copied" : "Copy"}</button></div>
      <pre><code>{text}</code></pre>
    </div>
  );
}

const ROUTES: [string, string, string][] = [
  ["POST", "/v1/keys", "Test key with 20 free credits. No key needed."],
  ["POST", "/v1/runs", "Start a run: set_id, mode (frozen or live), model."],
  ["GET", "/v1/runs/{id}", "Run, questions and score. Outcomes stay hidden until every question is done."],
  ["POST", "/v1/frozen/search", "Search the web as of the run cutoff. 1 credit."],
  ["POST", "/v1/frozen/fetch", "Read 1 to 3 pages as of the cutoff. 1 credit per page."],
  ["POST", "/v1/runs/{id}/forecasts", "Submit a probability for a question. Free."],
  ["POST", "/v1/runs/{id}/share", "Make a run public. Returns a share id."],
  ["POST", "/v1/rolling", "One model on several cutoff dates."],
  ["GET", "/v1/sets", "Question sets and their cutoff dates. Public."],
  ["GET", "/v1/leaderboard?set=", "Models ranked by Brier. Public."],
  ["GET", "/v1/leaks?set=", "Pages after the cutoff, frozen against live. Public."],
  ["GET", "/v1/analytics?set=", "Calibration bins and the cost frontier. Public."],
];

export default function DocsPage() {
  const [origin, setOrigin] = useState("https://groundhog-green.vercel.app");
  const [key, setKey] = useState<NewKey | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => setOrigin(window.location.origin), []);

  const k = key?.api_key ?? "gh_YOUR_KEY";
  const getKey = async () => {
    setBusy(true); setErr(null);
    try { setKey(await pub.createKey()); } catch (e) { setErr(errText(e)); } finally { setBusy(false); }
  };

  const curl = `export GROUNDHOG_API_KEY=${k}
curl -s ${origin}/v1/runs \\
  -H "Authorization: Bearer $GROUNDHOG_API_KEY" -H "content-type: application/json" \\
  -d '{"set_id":"${DEFAULT_SET}","mode":"frozen","model":"claude-haiku-5-5"}'`;

  const py = `import json, os, urllib.request

BASE = "${origin}"
KEY = os.environ["GROUNDHOG_API_KEY"]

def call(path, body=None):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(BASE + path, data=data,
        headers={"Authorization": f"Bearer {KEY}", "content-type": "application/json"})
    return json.load(urllib.request.urlopen(req))

run = call("/v1/runs", {"set_id": "${DEFAULT_SET}", "mode": "frozen", "model": "claude-haiku-5-5"})
q = call(f"/v1/runs/{run['id']}")["questions"][0]
hits = call("/v1/frozen/search", {"run_id": run["id"], "query": q["text"], "max_results": 5})
call(f"/v1/runs/{run['id']}/forecasts", {"question_id": q["question_id"], "probability": 0.6})`;

  const mcp = `claude mcp add --transport http groundhog ${origin}/api/mcp \\
  --header "Authorization: Bearer ${k}"`;

  return (
    <div className="app sub">
      <SiteNav here="/docs" />
      <PageHead title="API" sub="Backtest your own agent on the frozen web. Every search and page read costs 1 test credit. Forecasts are free." />
      <main className="page">
        <section className="card">
          <div className="card-h"><span className="card-t">1. Get a test key</span><span className="card-d">20 free CREEM test credits. Test mode only, no card.</span></div>
          <div className="card-c">
            {!key && <button className="go" onClick={() => void getKey()} disabled={busy}>{busy ? "Making a key…" : "Get a test key"}</button>}
            {err && <div className="err">{err}</div>}
            {key && (
              <div className="keybox">
                <div className="keyline"><code>{key.api_key}</code><button className="btn sm" onClick={() => void navigator.clipboard.writeText(key.api_key).catch(() => {})}>Copy</button></div>
                <p className="warn-t">Copy it now. It is shown once and the server keeps only a hash.</p>
                <p className="dim">Balance {key.balance} credits{key.seeded === false ? ". The free credits did not arrive yet; they show at your first run." : "."} The snippets below now use this key.</p>
              </div>
            )}
          </div>
        </section>
        <div className="cols">
          <section className="card">
            <div className="card-h"><span className="card-t">2. Start a run</span></div>
            <div className="card-c"><Code title="curl" text={curl} /><Code title="Python 3, standard library" text={py} /></div>
          </section>
          <section className="card">
            <div className="card-h"><span className="card-t">Use it from an agent (MCP)</span></div>
            <div className="card-c">
              <Code title="Claude Code" text={mcp} />
              <p className="dim small">Tools: create_run, frozen_search, frozen_fetch, submit_forecast, get_run, get_balance. When credits run out, a tool returns a checkout link.</p>
            </div>
          </section>
        </div>
        <section className="card">
          <div className="card-h"><span className="card-t">Routes</span><span className="card-d">Bearer key on every route that is not marked public.</span></div>
          <div className="card-c">
            <table className="tbl routes">
              <tbody>{ROUTES.map(([m, p, d]) => <tr key={m + p}><td className="num dim">{m}</td><td><code>{p}</code></td><td>{d}</td></tr>)}</tbody>
            </table>
          </div>
        </section>
      </main>
    </div>
  );
}
