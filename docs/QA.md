# Q&A sheet

Short, honest answers. Numbers come from GATES.md and the code. If we did not measure it, we say so.

1. Who pays for this, and how much?
   Builders of prediction-market and trading agents, quant research teams, and AI labs that need evals that training data cannot contaminate. Credits cost 0.010 USD each (pack of 1,000 for 10 USD). A 100-question backtest is about 3.22 USD (estimate: 3.22 credits per question on one deployed run, 29 credits / 9 questions). No customer has paid yet.

2. Why would Keenable not build this?
   Keenable sells the frozen web. We add the question sets, the scoring against a market baseline, the leak audit, the hosted runner and per-call credit billing. They could build it. We show the product shape.

3. How do you know nothing leaks?
   Every served document is dated and counted: `docs_served` and `docs_leaked`. The deployed run served 125 documents with 0 leaked. The limit: we trust Keenable timestamps, and Time Machine is not enabled for our key, so search uses the `query_time` fallback (G1, G2).

4. Does the model not already know the answers?
   The guard marks a run `contaminated` when `as_of` is not after the model training cutoff (`lib/guard.ts`). The set uses `as_of` 2026-09-01. claude-haiku-5-5 has a cutoff of 2026-06-30 in our table. A model can still know a late event. We do not claim it is impossible.

5. Is 20 questions enough?
   No. It is a demo sample. We claim the method, not a model ranking.

6. Why CREEM and not another payment tool?
   An agent created the test store with no account (G4). CREEM has a prepaid credit ledger with credit, debit and balance (G5), and a clear error for a debit over balance (G6). Checkout and webhook were set up in one day. A paid test checkout round trip (G7) is not done yet.

7. What happens when the agent runs out of credits?
   The API answers 402 `insufficient_credits` with a CREEM checkout link, and the question is marked `paused_payment`. After payment the webhook credits the account and the run resumes. The 402 is tested on the deployed URL. The paid resume on the deployed URL is not.

8. What is the margin?
   Keenable costs 0.004 USD per search (G3; page-read cost not measured). We charge 0.010 USD per credit. That is 60% before model tokens and payment fees, which we have not measured.

9. Is this gambling or trading?
   No. We read public Polymarket data, read-only, as a baseline. No trade is placed. The agent cannot read prediction-market sites (`BLOCKED_HOSTS` in `lib/guard.ts`).

10. What did you build today?
    The API, meter and ledger, runner, leak audit, scoring, question import, CREEM and Keenable clients, and the UI. The commit history in the public repo shows it.

11. Is the Time Machine really used?
    Not yet. Our key got 403 `time_machine_not_enabled` (G1, G2). The code tries Time Machine first and falls back to `/v1/search` with `query_time`. The run view shows a `degraded` flag.

12. Does the agent beat the market, and does the live web inflate the score?
    We have not measured a frozen against control gap. The slice with a stub model gave `brier_agent_all` 0.26 against `brier_market` 0.1015, and that only shows the pipeline works. We do not claim a result.

13. What happens if a CREEM or Keenable call fails after we charge?
    The debit is reversed. A second reverse of the same transaction does not change the balance twice (GATES.md, CREEM reverse twice).
