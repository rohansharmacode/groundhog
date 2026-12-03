# Groundhog MCP server

Use the frozen web as a tool from any MCP agent. Each search or fetch costs CREEM test credits. The date as_of comes from the run. You cannot set it.

## Add to Claude Code

```
claude mcp add --transport http groundhog https://groundhog-green.vercel.app/api/mcp --header "Authorization: Bearer <key>"
```

`<key>` is your Groundhog API key (starts with `gh_`).

## JSON config

```json
{
  "mcpServers": {
    "groundhog": {
      "type": "http",
      "url": "https://groundhog-green.vercel.app/api/mcp",
      "headers": { "Authorization": "Bearer <key>" }
    }
  }
}
```

## Tools

| Tool | Input | Result |
| --- | --- | --- |
| create_run | set (optional), model (optional: claude-haiku-5-5 default, claude-sonnet-5-5, claude-opus-5-5) | run_id, as_of, questions (public fields) |
| frozen_search | run_id, query, question_id (optional) | results, credits_charged |
| frozen_fetch | run_id, urls (1 to 3), question_id (optional) | pages, credits_charged |
| submit_forecast | run_id, question_id, probability (0.01 to 0.99), rationale (optional) | forecast |
| get_run | run_id | run view. Outcomes stay hidden until the run is done. |
| get_balance | none | balance |

When credits run out, a tool returns an error with `checkout_url`. Open the URL, top up, then call the tool again.
