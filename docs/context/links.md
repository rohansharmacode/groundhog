# Groundhog: links

All links were open and read on 2 December 2026. "MUST" = read before any code. "REF" = open when the task needs it.
Most doc pages have a plain-text version: the same URL ending in `.md`.

## Keenable

| Priority | Page | URL |
|---|---|---|
| MUST | Time Machine API reference | https://docs.keenable.ai/api-reference/time-machine.md |
| MUST | Guide: research the web as of a past date | https://docs.keenable.ai/guides/historical-research.md |
| MUST | Search API reference (control run, `query_time` fallback) | https://docs.keenable.ai/api-reference/search.md |
| MUST | Fetch (POST) API reference | https://docs.keenable.ai/api-reference/fetch-post.md |
| MUST | Rate limits | https://docs.keenable.ai/rate-limits.md |
| MUST | Errors | https://docs.keenable.ai/errors.md |
| REF | Pricing | https://docs.keenable.ai/pricing.md |
| REF | Balance and usage | https://docs.keenable.ai/credits.md |
| REF | Tool calling with the Anthropic API | https://docs.keenable.ai/tool-calling/anthropic.md |
| REF | High-volume research within rate limits | https://docs.keenable.ai/guides/high-volume-research.md |
| REF | RL training without the live web (leak notes) | https://docs.keenable.ai/guides/rl-training.md |
| REF | SELECT (P1 only) | https://docs.keenable.ai/select.md |
| REF | API keys | https://docs.keenable.ai/api-keys.md |
| REF | Full docs index | https://docs.keenable.ai/llms.txt |
| REF | Product site | https://keenable.ai/ |

Access request for Time Machine: support@keenable.ai, with the `X-Request-Id` header value of the 403 response.

## CREEM

| Priority | Page | URL |
|---|---|---|
| MUST | Agent skill file (endpoints, CLI, rules) | https://www.creem.io/SKILL.md |
| MUST | Start without an account (sandbox store) | https://docs.creem.io/ai/for-agents/sandbox.md |
| MUST | Webhooks | https://docs.creem.io/code/webhooks.md |
| MUST | Customer credits: introduction | https://docs.creem.io/features/customer-credits/introduction.md |
| MUST | Customer credits: transactions | https://docs.creem.io/features/customer-credits/transactions.md |
| MUST | Test mode and test cards | https://docs.creem.io/getting-started/test-mode.md |
| REF | Customer credits: accounts | https://docs.creem.io/features/customer-credits/accounts.md |
| REF | Customer credits: auto-refill | https://docs.creem.io/features/customer-credits/auto-refill.md |
| REF | Customer credits: recipes | https://docs.creem.io/guides/customer-credits-recipes.md |
| REF | API reference: create credits account | https://docs.creem.io/api-reference/endpoint/create-credits-account.md |
| REF | API reference: introduction | https://docs.creem.io/api-reference/introduction.md |
| REF | API error codes | https://docs.creem.io/api-reference/error-codes.md |
| REF | TypeScript SDK | https://docs.creem.io/code/sdks/typescript.md |
| REF | Next.js adapter | https://docs.creem.io/code/sdks/nextjs.md |
| REF | CLI | https://docs.creem.io/code/cli.md |
| REF | One-time payments | https://docs.creem.io/features/one-time-payment.md |
| REF | Sell to AI agents (invitation only, context for the pitch) | https://docs.creem.io/features/agentic-marketplace.md |
| REF | Account reviews (prohibited categories) | https://docs.creem.io/merchant-of-record/account-reviews/account-reviews.md |
| REF | SDK source | https://github.com/armitage-labs/creem/tree/main/packages/sdk |
| REF | Full docs index | https://docs.creem.io/llms.txt |

Store claim page (a person does this, not the agent): https://creem.io/claim

## Polymarket (read-only market data)

| Priority | Page | URL |
|---|---|---|
| MUST | Discover markets (list, closed filter, pagination) | https://docs.polymarket.com/market-data/discover-markets.md |
| REF | Market details | https://docs.polymarket.com/market-data/market-details.md |
| REF | Resolution | https://docs.polymarket.com/concepts/resolution.md |
| REF | Prices and order books | https://docs.polymarket.com/market-data/prices-order-books.md |
| REF | Gamma OpenAPI spec | https://docs.polymarket.com/api-spec/gamma-openapi.yaml |
| REF | CLOB OpenAPI spec (large: search it, do not load it whole) | https://docs.polymarket.com/api-spec/clob-openapi.yaml |
| REF | Docs index | https://docs.polymarket.com/llms.txt |

API hosts: `https://gamma-api.polymarket.com` (markets), `https://clob.polymarket.com` (price history).

## Anthropic

| Priority | Page | URL |
|---|---|---|
| MUST | Models overview (model ids, prices, training data cutoffs) | https://platform.claude.com/docs/en/about-claude/models/overview |
| REF | Training cutoff list per model | https://support.claude.com/en/articles/8114494 |
| REF | Claude Code memory and CLAUDE.md | https://code.claude.com/docs/en/memory |

## Evidence for the README and the pitch

| Page | URL |
|---|---|
| Temporal leakage in date-filtered search (ACL 2026 short paper) | https://arxiv.org/abs/2602.00758 |
| Bench to the Future: a pastcasting benchmark | https://arxiv.org/abs/2506.21558 |
| BTF-3 on Epoch | https://epoch.ai/benchmarks/btf-3 |
| FutureSearch on pastcasting | https://futuresearch.ai/blog/iterating-on-a-forecaster |

## Event

| Page | URL |
|---|---|
| NS27 Arctic Express | https://arctic.ns27hack.com/ |
| Rules, judging and submission | The Hackiterate platform page (add the URL here) |

## Add when available

- Keenable's idea list on the rules page (was "Coming soon").
- The submission form URL and its deadline.
- Our public repo URL and the deployed URL.
