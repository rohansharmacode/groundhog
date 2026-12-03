"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import type { PaymentRequired, RunMode } from "../lib/types";
import { MOCK_SET } from "./lib/mock";
import { api, MOCK, PaymentRequiredError, RetryableError, type RunView } from "./lib/api";
import { creditsAtLeast } from "./lib/credits";
import { asOfLabel, dur, pct, STUB_MODEL_ID } from "./lib/format";
import { PaymentDialog } from "./components/PaymentDialog";
import { QuestionTable } from "./components/QuestionTable";
import { ScorePanel } from "./components/ScorePanel";
import { BurnChart, ForecastChart, Sparkline, type BurnMark, type BurnPoint } from "./components/Charts";
import { EventLog, type LogLine } from "./components/EventLog";
import { CommandPalette, type Command } from "./components/CommandPalette";
import { Timeline, type Span } from "./components/Timeline";
import { Toasts, type Toast } from "./components/Toasts";
import { Num } from "./lib/useTween";
import "./globals.css";

const SET_ID = MOCK ? MOCK_SET.id : (process.env.NEXT_PUBLIC_SET_ID ?? "2026-09-01-mixed");
const MODEL = process.env.NEXT_PUBLIC_MODEL ?? "claude-haiku-5-5";
const REPLAY_IDS: Record<RunMode, string> = MOCK
  ? { frozen: "replay_frozen", live: "replay_live" }
  : {
      frozen: process.env.NEXT_PUBLIC_REPLAY_FROZEN_RUN ?? "",
      live: process.env.NEXT_PUBLIC_REPLAY_LIVE_RUN ?? "",
    };
const MODE_LABEL: Record<RunMode, string> = { frozen: "Frozen", live: "Control" };

export default function Home() {
  const [balance, setBalance] = useState<string>("0");
  const [mode, setMode] = useState<RunMode>("frozen");
  const [tab, setTab] = useState<RunMode>("frozen");
  const [replay, setReplay] = useState(false);
  const [views, setViews] = useState<Record<RunMode, RunView | null>>({ frozen: null, live: null });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pay, setPay] = useState<{ info: PaymentRequired; url: string | null; runId: string } | null>(null);
  const [burn, setBurn] = useState<BurnPoint[]>([]);
  const [marks, setMarks] = useState<BurnMark[]>([]);
  const [log, setLog] = useState<LogLine[]>([]);
  const [started, setStarted] = useState<Record<RunMode, number | null>>({ frozen: null, live: null });
  const [ended, setEnded] = useState<Record<RunMode, number | null>>({ frozen: null, live: null });
  const [now, setNow] = useState(() => Date.now());
  const cancelled = useRef(false);
  const prevViews = useRef<Record<RunMode, RunView | null>>({ frozen: null, live: null });
  const [spans, setSpans] = useState<Record<RunMode, Record<string, Span>>>({ frozen: {}, live: {} });
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [cmdk, setCmdk] = useState(false);
  const [focusQ, setFocusQ] = useState<string | null>(null);
  const toastId = useRef(0);

  const toast = useCallback((lv: Toast["lv"], title: string, body?: string) => {
    const id = ++toastId.current;
    setToasts((t) => [...t.slice(-3), { id, lv, title, body }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 4500);
  }, []);

  const push = useCallback((lv: LogLine["lv"], msg: string) => {
    setLog((l) => [...l.slice(-400), { t: Date.now(), lv, msg }]);
  }, []);

  const refreshBalance = useCallback(async () => {
    try {
      const b = (await api.account()).balance;
      setBalance(b);
      const v = Number(b);
      if (Number.isFinite(v)) setBurn((p) => [...p.slice(-600), { t: Date.now(), v }]);
    } catch { /* keep last value */ }
  }, []);

  useEffect(() => {
    void refreshBalance();
    const t = setInterval(refreshBalance, 1500);
    return () => clearInterval(t);
  }, [refreshBalance]);

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);

  /** Turn the difference between two polls into log lines. */
  const diffLog = useCallback((m: RunMode, v: RunView) => {
    const old = prevViews.current[m];
    const tag = m === "frozen" ? "frozen" : "control";
    const before = new Map(old?.questions.map((q) => [q.question_id, q]) ?? []);
    const t = Date.now();
    setSpans((prev) => {
      const cur = { ...prev[m] };
      for (const q of v.questions) {
        const sp = cur[q.question_id];
        if (!sp && q.status !== "queued") cur[q.question_id] = { s: t, e: q.status === "done" || q.status === "error" ? t : null };
        else if (sp && sp.e === null && (q.status === "done" || q.status === "error")) cur[q.question_id] = { ...sp, e: t };
      }
      return { ...prev, [m]: cur };
    });
    for (const q of v.questions) {
      const o = before.get(q.question_id);
      for (const s of q.queries.slice(o?.queries.length ?? 0)) push("dbg", `[${tag}] ${q.question_id} web_search "${s}"`);
      if (q.docs_served > (o?.docs_served ?? 0)) push("dbg", `[${tag}] ${q.question_id} served ${q.docs_served - (o?.docs_served ?? 0)} docs`);
      if (q.docs_leaked > (o?.docs_leaked ?? 0)) push(m === "frozen" ? "err" : "warn", `[${tag}] ${q.question_id} ${q.docs_leaked - (o?.docs_leaked ?? 0)} doc(s) after cutoff${m === "frozen" ? ", dropped" : ""}`);
      if (q.probability !== null && o?.probability == null) push("info", `[${tag}] ${q.question_id} forecast p=${q.probability.toFixed(2)} market=${pct(q.market_prob_at_as_of)}`);
      if (o && o.status !== q.status) push(q.status === "error" ? "err" : q.status === "paused_payment" ? "warn" : "dbg", `[${tag}] ${q.question_id} ${o.status} -> ${q.status}`);
    }
    if (v.score && !old?.score) toast("info", `${tag === "frozen" ? "Frozen" : "Control"} run done`, `Brier ${v.score.brier_agent_all.toFixed(3)} · leaked ${v.score.docs_leaked} of ${v.score.docs_served} docs`);
    if (v.score && !old?.score) push("info", `[${tag}] run done. brier=${v.score.brier_agent_all.toFixed(3)} n=${v.score.n_all} leaked=${v.score.docs_leaked}/${v.score.docs_served}`);
    prevViews.current[m] = v;
  }, [push, toast]);

  const refreshView = useCallback(async (m: RunMode, id: string) => {
    const v = await api.getRun(id);
    diffLog(m, v);
    setViews((p) => ({ ...p, [m]: v }));
    return v;
  }, [diffLog]);

  /** Wait until the balance covers the call, then return. */
  async function waitForPayment(need: string): Promise<boolean> {
    while (!cancelled.current) {
      await new Promise((r) => setTimeout(r, 1500));
      const a = await api.account();
      setBalance(a.balance);
      if (creditsAtLeast(a.balance, need)) return true;
    }
    return false;
  }

  async function run() {
    if (busy) return;
    setError(null);
    setBusy(true);
    cancelled.current = false;
    const m = mode;
    setTab(m);
    try {
      let id: string;
      if (replay) {
        id = REPLAY_IDS[m];
        if (!id) throw new Error("No replay run id set for this mode.");
        prevViews.current[m] = null;
        push("info", `[replay] load ${id}`);
        await refreshView(m, id);
        return;
      }
      push("info", `POST /v1/runs set=${SET_ID} mode=${m} model=${MODEL}`);
      const r = await api.createRun(SET_ID, m, MODEL);
      id = r.id;
      push("info", `run ${id} created. as_of=${r.as_of}${r.contaminated ? " CONTAMINATED" : ""}${r.model === STUB_MODEL_ID ? " model=stub (not a real result)" : ""}`);
      prevViews.current[m] = null;
      setViews((p) => ({ ...p, [m]: null }));
      setStarted((p) => ({ ...p, [m]: Date.now() }));
      setSpans((p) => ({ ...p, [m]: {} }));
      setEnded((p) => ({ ...p, [m]: null }));
      setMarks((p) => [...p, { t: Date.now(), kind: "start" }]);
      let v = await refreshView(m, id);
      for (const q of v.questions) {
        if (cancelled.current) break;
        if (v.questions.find((x) => x.question_id === q.question_id)?.status === "done") continue;
        let retries = 0;
        for (;;) {
          try {
            push("dbg", `POST execute ${q.question_id}`);
            const exec = api.execute(id, q.question_id);
            const poll = setInterval(() => void refreshView(m, id).catch(() => {}), 1000);
            try { await exec; } finally { clearInterval(poll); }
            break;
          } catch (e) {
            if (e instanceof RetryableError && retries < 3) {
              retries++;
              push("warn", `503 on ${q.question_id}. retry ${retries}/3 in ${e.retryAfter}s`);
              await new Promise((r) => setTimeout(r, e.retryAfter * 1000));
              continue;
            }
            if (!(e instanceof PaymentRequiredError)) throw e;
            push("warn", `402 payment_required on ${q.question_id}. balance=${e.body.balance} required=${e.body.required}`);
            setMarks((p) => [...p, { t: Date.now(), kind: "pause" }]);
            toast("warn", "Run paused: 402 payment required", `Balance ${e.body.balance}, next call needs ${e.body.required}`);
            setPay({ info: e.body, url: null, runId: id });
            const ok = await waitForPayment(e.body.required);
            setPay(null);
            if (!ok) { push("warn", "run cancelled by user"); return; }
            push("info", `credits granted. resume ${q.question_id}`);
            setMarks((p) => [...p, { t: Date.now(), kind: "topup" }]);
            toast("info", "Credits granted", "The run resumes.");
          }
        }
        v = await refreshView(m, id);
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      push("err", msg);
      setError(msg);
    } finally {
      setEnded((p) => ({ ...p, [m]: Date.now() }));
      setBusy(false);
    }
  }

  // Ctrl or Cmd + Enter starts a run. Ctrl or Cmd + K opens the command palette.
  const runRef = useRef(run);
  runRef.current = run;
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === "Enter") void runRef.current();
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") { e.preventDefault(); setCmdk((o) => !o); }
    };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, []);

  // A run started from the palette must use the mode chosen in the same action.
  const pendingRun = useRef(false);
  useEffect(() => { if (pendingRun.current) { pendingRun.current = false; void runRef.current(); } }, [mode]);
  function runMode(m: RunMode) { if (m === mode) void runRef.current(); else { pendingRun.current = true; setMode(m); } }

  async function topUp() {
    const target = views[tab] ?? views.frozen ?? views.live;
    if (!target) return;
    try {
      const c = await api.checkout(process.env.NEXT_PUBLIC_TOPUP_PACK ?? "pack_small", target.run.id);
      push("info", "checkout created");
      if (c.checkout_url.startsWith("https://")) window.open(c.checkout_url, "_blank", "noreferrer");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  async function pickPack(packId: string) {
    if (!pay) return;
    try {
      const c = await api.checkout(packId, pay.runId);
      push("info", `checkout created for ${packId}. waiting for webhook`);
      setPay({ ...pay, url: c.checkout_url });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  const cur = views[tab];
  // Outcomes show only once the run is done. The server hides them too; this is a second gate.
  const revealed = cur?.run.status === "done";
  const qs = (cur?.questions ?? []).map((q) => (revealed || q.outcome === null ? q : { ...q, outcome: null }));
  const asOf = cur?.run.as_of ?? views.frozen?.run.as_of ?? views.live?.run.as_of ?? (MOCK ? MOCK_SET.as_of : (process.env.NEXT_PUBLIC_SET_AS_OF ?? "2026-09-01T00:00:00Z"));
  const done = qs.filter((q) => q.status === "done").length;
  const served = qs.reduce((s, q) => s + q.docs_served, 0);
  const leaked = qs.reduce((s, q) => s + q.docs_leaked, 0);
  const calls = qs.reduce((s, q) => s + q.queries.length, 0);
  const paused = qs.some((q) => q.status === "paused_payment") || (pay !== null && pay.runId === cur?.run.id);
  const st = started[tab];
  const elapsed = st ? (ended[tab] ?? now) - st : 0;
  const stub = cur?.run.model === STUB_MODEL_ID;
  const runStatus = paused ? "paused" : cur?.run.status ?? "idle";

  // Burn rate over the last 30 s, credits per minute.
  const recent = burn.filter((p) => p.t > now - 30_000);
  const rate = recent.length > 1 ? Math.max(0, ((recent[0]!.v - recent[recent.length - 1]!.v) / (recent[recent.length - 1]!.t - recent[0]!.t)) * 60_000) : 0;
  const balNum = Number(balance);

  const labels: [string, string][] = [];
  if (replay || cur?.replay) labels.push(["REPLAY", "accent"]);
  if (MOCK) labels.push(["MOCK API", "warn"]);
  if (stub) labels.push(["STUB MODEL · NOT A REAL RESULT", "bad"]);
  if (cur?.run.contaminated) labels.push(["CONTAMINATED", "bad"]);
  if (cur?.degraded) labels.push(["DEGRADED: date filter only", "warn"]);

  const commands: Command[] = [
    { id: "run-f", group: "Run", label: "Run frozen backtest", hint: "as of the cutoff", run: () => runMode("frozen"), disabled: busy },
    { id: "run-l", group: "Run", label: "Run control backtest", hint: "live web", run: () => runMode("live"), disabled: busy },
    { id: "replay", group: "Run", label: replay ? "Turn replay off" : "Turn replay on", run: () => setReplay((r) => !r) },
    { id: "tab-f", group: "View", label: "Show frozen run", run: () => setTab("frozen") },
    { id: "tab-l", group: "View", label: "Show control run", run: () => setTab("live") },
    { id: "topup", group: "Billing", label: "Top up credits", hint: "CREEM checkout", run: () => void topUp(), disabled: !cur },
    { id: "clear", group: "View", label: "Clear event log", run: () => setLog([]) },
    ...qs.map((q) => ({ id: `q-${q.question_id}`, group: "Questions", label: q.text, hint: q.question_id, run: () => { setFocusQ(q.question_id); document.getElementById("questions")?.scrollIntoView({ behavior: "smooth" }); } })),
  ];
  const active = busy && mode === tab;

  return (
    <div className="shell">
      <div className="bg-grid" aria-hidden />
      <header className="topbar">
        <div className="brand"><span className="brand-mark" />groundhog <small>backtest console</small></div>
        <div className="crumbs">
          <span>/</span><b>{SET_ID}</b><span>/</span><b key={cur?.run.id ?? "none"} className="swap">{cur?.run.id ?? "no run"}</b>
        </div>
        <span className="spacer" />
        <button className="cmdk-btn" onClick={() => setCmdk(true)}>
          <span>Search or run a command</span><span className="kbd">Ctrl</span><span className="kbd">K</span>
        </button>
        <div className="tags">{labels.map(([t, k]) => <span key={t} className={`tag ${k} pop`}>{t}</span>)}</div>
        <div className={`meter ${rate > 0 ? "live" : ""}`} title="Prepaid CREEM credits. 1 credit = 1 search or 1 page read.">
          <span className="lbl">Credits</span>
          <Sparkline pts={burn} />
          <span className={`bal ${balNum <= 0 ? "zero" : balNum < 20 ? "low" : ""}`}>{Number.isFinite(balNum) ? <Num value={balNum} /> : balance}</span>
          <span className="rate">{rate > 0 ? `-${rate.toFixed(0)}/min` : "idle"}</span>
          <button className="btn" onClick={topUp} disabled={!cur}>Top up</button>
        </div>
      </header>

      <div className="body">
        <aside className="side">
          <div className="side-h">Experiment</div>
          <div className="field">
            <span className="label">Question set</span>
            <div className="value">{SET_ID}</div>
          </div>
          <div className="field">
            <span className="label">as_of (cutoff, from set)</span>
            <div className="value ro">{asOf ? asOfLabel(asOf) : "set by the question set"}</div>
          </div>
          <div className="field">
            <span className="label">Model</span>
            <div className="value ro">{cur?.run.model ?? MODEL}</div>
          </div>
          <div className="field">
            <span className="label">Web mode</span>
            <div className={`seg ${mode}`}>
              <span className="seg-thumb" />
              <button className={mode === "frozen" ? "on" : ""} onClick={() => setMode("frozen")}>Frozen</button>
              <button className={mode === "live" ? "on" : ""} onClick={() => setMode("live")}>Control (live)</button>
            </div>
            <span key={mode} className="fade-in" style={{ fontSize: 12, color: "var(--text-3)" }}>
              {mode === "frozen" ? "Every search and page read is served as of the cutoff." : "Same agent and tools, reading today's web."}
            </span>
          </div>
          <label className="switch">
            <span>Replay a finished run</span>
            <input type="checkbox" checked={replay} onChange={(e) => setReplay(e.target.checked)} />
            <span className="knob" />
          </label>
          <button className={`btn primary block run-btn ${busy ? "busy" : ""}`} onClick={run} disabled={busy}>
            {busy ? <><span className="dot running" />Running {MODE_LABEL[mode].toLowerCase()} run</> : <>Run {MODE_LABEL[mode].toLowerCase()} backtest <span className="kbd dark">Ctrl ↵</span></>}
          </button>

          <div className="side-h">Runs</div>
          {(["frozen", "live"] as RunMode[]).map((m) => {
            const v = views[m];
            const n = v?.questions.length ?? 0, d = v?.questions.filter((q) => q.status === "done").length ?? 0;
            return (
              <button key={m} className={`runcard ${tab === m ? "on" : ""}`} onClick={() => setTab(m)}>
                <div className="runcard-h">
                  <span className={`dot ${v ? (v.run.status === "done" ? "done" : busy && mode === m ? "running" : "queued") : "queued"}`} />
                  <span>{m === "frozen" ? "Frozen" : "Control"}</span>
                  <span className="mono dim">{v?.run.id ?? "–"}</span>
                </div>
                <div className="runcard-p"><span style={{ width: `${n ? (d / n) * 100 : 0}%` }} /></div>
                <div className="runcard-f mono">
                  <span>{d}/{n || "–"}</span>
                  <span>{v?.score ? `brier ${v.score.brier_agent_all.toFixed(3)}` : "brier hidden"}</span>
                </div>
              </button>
            );
          })}

          <div className="side-foot">
            Brier = mean of (p - outcome)². Lower is better. 0.25 equals always answering 0.5.
            Outcomes stay hidden until every question is done. 1 credit per search or page read.
          </div>
        </aside>

        <main className="main">
          {error && (
            <div className="error-bar slide-in"><span className="tag bad">ERROR</span>{error}<span className="x" onClick={() => setError(null)}>✕</span></div>
          )}

          <section className={`panel hero ${active ? "active" : ""} ${paused ? "paused" : ""}`}>
            <div className="panel-h">
              <div className="tabs">
                {(["frozen", "live"] as RunMode[]).map((m) => (
                  <button key={m} className={tab === m ? "on" : ""} onClick={() => setTab(m)}>
                    <span className={`dot ${views[m] ? (views[m]!.run.status === "done" ? "done" : busy && mode === m ? "running" : "queued") : "queued"}`} />
                    {m === "frozen" ? "Frozen run" : "Control run"}
                  </button>
                ))}
              </div>
              <span className="spacer" />
              <span className="st mono" style={{ fontSize: 12, color: paused ? "var(--warn)" : "var(--text-2)" }}>
                <span className={`dot ${paused ? "paused_payment" : runStatus === "running" ? "running" : runStatus === "done" ? "done" : "queued"}`} style={{ marginRight: 6 }} />
                {runStatus}
              </span>
            </div>
            <div className="panel-b">
              <div className="segbar">{(qs.length ? qs : Array.from({ length: 12 }, () => null)).map((q, i) => (
                <span key={i} className={`${q?.status ?? ""} ${q && focusQ === q.question_id ? "focus" : ""}`} title={q ? `${q.question_id}: ${q.status}` : ""}
                  onClick={() => q && setFocusQ(focusQ === q.question_id ? null : q.question_id)} />
              ))}</div>
            </div>
            <div className="stats">
              <div className="stat"><div className="k">Progress</div><div className="v"><Num value={done} /><small>/ {qs.length || "–"}</small></div></div>
              <div className="stat"><div className="k">Elapsed</div><div className="v">{dur(elapsed)}</div></div>
              <div className="stat"><div className="k">Searches</div><div className="v"><Num value={calls} /></div></div>
              <div className="stat"><div className="k">Docs served</div><div className="v"><Num value={served} /></div></div>
              <div className="stat"><div className="k">Docs leaked</div><div className={`v ${leaked > 0 ? "bad" : ""}`}><Num value={leaked} /><small>{served ? `${((leaked / served) * 100).toFixed(0)}%` : ""}</small></div></div>
              <div className="stat"><div className="k">Brier</div><div className="v">{cur?.score ? <Num value={cur.score.brier_agent_all} digits={3} ms={900} /> : "–"}<small>{cur?.score ? `mkt ${cur.score.brier_market?.toFixed(3) ?? "–"}` : "hidden"}</small></div></div>
            </div>
          </section>

          <div className="row2">
            <section className="panel">
              <div className="panel-h"><h2>Trace</h2><span className="hint">one lane per question, ticks are searches</span></div>
              <div className="panel-b"><Timeline qs={qs} spans={spans[tab]} start={started[tab]} now={ended[tab] ?? now} marks={marks} /></div>
            </section>
            <section className="panel">
              <div className="panel-h"><h2>Credit balance</h2><span className="hint">CREEM credits, live</span></div>
              <div className="panel-b"><BurnChart pts={burn} marks={marks} /></div>
            </section>
          </div>

          <div className="row2">
            <section className="panel">
              <div className="panel-h"><h2>Forecast vs market</h2><span className="hint">{MODE_LABEL[tab].toLowerCase()} run, probability of YES</span></div>
              <div className="panel-b">{qs.length ? <ForecastChart qs={qs} /> : <div className="empty">No forecasts yet.</div>}</div>
            </section>
            <ScorePanel frozen={views.frozen} live={views.live} />
          </div>

          <section className="panel" id="questions">
            <div className="panel-h"><h2>Questions</h2><span className="hint">sort by header, filter by chip, click a row for its trace</span></div>
            <QuestionTable qs={qs} focus={focusQ} onFocus={setFocusQ} />
          </section>

          <section className="panel">
            <div className="panel-h"><h2>Event log</h2><span className="live-dot" data-on={busy} /><span className="spacer" /><span className="hint mono">{log.length} lines</span></div>
            <EventLog lines={log} />
          </section>
        </main>
      </div>

      <CommandPalette open={cmdk} onClose={() => setCmdk(false)} commands={commands} />
      <Toasts items={toasts} onDismiss={(id) => setToasts((t) => t.filter((x) => x.id !== id))} />

      {pay && pay.info.packs.length > 0 && (
        <PaymentDialog
          info={pay.info}
          waiting={pay.url}
          onPick={pickPack}
          onClose={() => { cancelled.current = true; setPay(null); }}
        />
      )}
    </div>
  );
}
