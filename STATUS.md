# Status
Phase: 2 P0   Updated: 2026-12-03 (Helsinki)
Deployed URL: none
## Queue (top first)
- [ ] P0 item 1: routes POST /v1/frozen/search and /v1/frozen/fetch and POST /v1/runs/{id}/forecasts are missing; they call meteredCall, so money owner builds them with rejectCallerAsOf
- [ ] P0 item 7: webhook grants and paused-question resume need the test-card run on the deployed URL (money and runner owners)
- [ ] P0 item 2 and 8: check UI shows leak count for control run and "contaminated" label (UI owner)
- [ ] Email support@keenable.ai to enable Time Machine, give X-Request-Ids from GATES.md G1 and G2 (Rohan)
- [ ] G7: pay test checkout with card 4242/4111 and run creem listen (person)
- [ ] G9 needs rerun, key now in env; start a fresh session to see it (builder)
- [ ] Tudor workstream and chat channel [FILL] (Rohan)
- [ ] Invite tizzy1 with Write and protect main in GitHub web UI (Rohan; proxy blocks these API paths)
- [ ] G10 on an Azure VM within Rohan's Azure budget (builder, launch only with approval)
## In progress
- A frozen web: builder, ws/a-frozen-web
- B money and lib/db.ts: core-builder, ws/b-money
- C questions and scores: builder, ws/c-questions
- D runner: core-builder, ws/d-runner
- D UI: builder, ws/d-ui
- Host and DB choice: waiting on Rohan (Vercel plus Neon recommended)
## Done
- 2026-12-03 Phase 1 deployed thin slice: PASS (see GATES.md)
- 2026-12-03 Phase 2 P0 audit: all section 12 tests exist (60 tests pass). Added as_of 400 check and 60 word rationale cap (lib/frozen-input.ts)
- 2026-12-03 02:35 Scaffold, shared types and schema merged; types reviewed and fixed
- 2026-12-03 01:05 Phase 0 gates run: G4 G5 G6 G8 pass, G1 G2 fail 403, G3 partial, G7 G9 not run, G10 pass on Azure VM (local request) (see GATES.md)
- 2026-12-03 00:40 Set up repo, context and handoff files (first commit)
## Blocked
- G1 G2: Keenable Time Machine 403 time_machine_not_enabled
- G9: needs rerun in a fresh session, key now in env
## Fallbacks in use
- Keenable query_time date filter until Time Machine is enabled
## Cuts made
- none
