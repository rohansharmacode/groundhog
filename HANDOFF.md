# Groundhog handoff

Read this file first in every session, person or agent. Then read STATUS.md.

## Start of session
1. `git pull` on `main`.
2. Read STATUS.md (live state and queue) and the last 3 entries of the handoff log below.
3. Take the top unclaimed item of your workstream from the STATUS.md queue. Put your name on it and push that change before you start.

## Team
| Name | GitHub | Workstream | Owns these paths |
|---|---|---|---|
| Rohan Sharma | @rohansharmacode | Lead: gates, types, integration, merges | lib/types.ts, STATUS.md, GATES.md, docs/, README.md |
| | | A frozen web | lib/keenable.ts, lib/audit.ts |
| | | B money | lib/creem.ts, lib/meter.ts, app/api/webhooks/ |
| | | C questions and scores | lib/questions.ts, lib/score.ts, lib/guard.ts, data/ |
| | | D runner and UI | lib/runner.ts, app/ (not webhooks) |

Tudor Craciun (@tizzy1): workstream [FILL].

One person can hold more than one row. Change a path that you do not own only after its owner agrees in the chat channel.

## Rules
- Branch per workstream: `ws/a-frozen-web`, `ws/b-money`, `ws/c-questions`, `ws/d-runner-ui`. Short-lived. Rebase on `main` before you ask for a merge.
- Only the lead merges to `main`. `main` always builds and deploys.
- Small commits, plain messages, no secrets. Keys live in `.env.local` and `~/.creem/sandbox.json` only. Share keys in person or in a password manager, never in the repo or the chat channel.
- The specification is docs/CONTEXT.md. The ten rules in its section C apply to everyone.
- A fact about an API goes in GATES.md with the request and the result. Do not keep it in your head.
- Chat channel: [FILL].

## How to hand off
When you stop, switch task or finish a merge, add one entry at the top of the log. At most 8 lines. Then push.

### <Helsinki time> <name> (<workstream>)
- Done: <what, with commit hash>
- In progress: <what, branch, state of the tests>
- Blocked: <what is needed, from whom>
- Decisions: <any choice the team must know>
- Next action for whoever continues: <one step>

## Handoff log
(newest first)

## Decisions log
| Time | Decision | Why | Who |
|---|---|---|---|
| 2026-12-03 02:44 | Host: Vercel project groundhog (team rohan-4ab5) plus Neon Postgres from the Vercel Marketplace | Azure connector has no public port; Supabase free slots are full | Rohan |
| 2026-12-03 01:02 | Use Keenable query_time fallback until Time Machine is enabled; Time Machine is a drop-in in lib/keenable.ts | Access requested by email and Discord, no answer yet | Rohan |
| 2026-12-03 00:42 | Deploy target for G10: Azure VM, within Rohan's Azure budget (cap 20 USD per hour) | Long runs need more than a serverless time limit | Rohan |
| 2026-12-03 00:42 | CODEOWNERS lead: @rohansharmacode | Lead owns lib/types.ts and docs/CONTEXT.md | Rohan |
