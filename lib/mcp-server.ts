/**
 * Groundhog MCP server (remote, Streamable HTTP, stateless). Each tool calls the same logic as the /v1 routes.
 * The caller never sends as_of: the run holds it. A 402 becomes a tool error with the checkout_url.
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { z } from "zod";
import { frozenFetch, frozenSearch, submitForecast, type ByoDeps } from "./byo-api";
import { ALLOWED_MODELS } from "./models";
import { toPublicQuestion, type PublicQuestion } from "./questions";
import type { Question, Run } from "./types";

export const DEFAULT_SET_ID = "2026-09-01-mixed";

export interface McpDeps {
  byo: Omit<ByoDeps, "authenticate">;
  /** Section 10 auth. Null means 401. */
  authenticate(req: Request): Promise<{ id: string } | null>;
  /** Creates a frozen run from a set. as_of comes from the set. Throws Error("unknown_set") for a bad set. */
  createRun(accountId: string, setId: string, model?: string): Promise<{ run: Run; questions: Question[] }>;
  /** Run view of an owned run, or null. Outcomes stay hidden until the run is done (buildRunView). */
  getRunView(accountId: string, runId: string): Promise<unknown | null>;
  getBalance(accountId: string): Promise<{ balance: string }>;
}

type ToolResult = { content: Array<{ type: "text"; text: string }>; isError?: boolean };
const ok = (data: unknown): ToolResult => ({ content: [{ type: "text", text: JSON.stringify(data) }] });
const fail = (data: unknown): ToolResult => ({ content: [{ type: "text", text: JSON.stringify(data) }], isError: true });

/** Maps the Response of a /v1 handler to a tool result. 402 keeps the checkout_url. */
async function toResult(res: Response): Promise<ToolResult> {
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (res.ok) return ok(body);
  if (res.status === 402) {
    return fail({
      error: "payment_required",
      message: "Not enough credits. Open checkout_url to top up, then call the tool again.",
      checkout_url: body.checkout_url,
      balance: body.balance,
      required: body.required,
    });
  }
  return fail({ status: res.status, ...body });
}

function internalReq(path: string, body: unknown, authorization: string): Request {
  return new Request(`http://internal${path}`, {
    method: "POST",
    headers: { authorization, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

export function buildMcpServer(deps: McpDeps, account: { id: string }, authorization: string): McpServer {
  const server = new McpServer({ name: "groundhog", version: "1.0.0" });
  const byo: ByoDeps = { ...deps.byo, authenticate: async () => account };
  const questionId = z.string().optional().describe("Question id of the run. Optional.");

  server.registerTool(
    "create_run",
    {
      description: "Start a frozen run on a question set. The date as_of comes from the set. Returns run_id, as_of and the public questions.",
      inputSchema: {
        set: z.string().optional().describe(`Question set id. Default ${DEFAULT_SET_ID}.`),
        model: z.string().optional().describe(`Runner model. One of ${ALLOWED_MODELS.join(", ")}. Default ${ALLOWED_MODELS[0]}.`),
      },
    },
    async ({ set, model }) => {
      try {
        const { run, questions } = await deps.createRun(account.id, set ?? DEFAULT_SET_ID, model);
        const qs: PublicQuestion[] = questions.map(toPublicQuestion);
        return ok({ run_id: run.id, as_of: run.as_of, mode: run.mode, questions: qs });
      } catch (e) {
        return fail({ error: e instanceof Error && ["unknown_set", "empty_set", "set_mixed_as_of", "invalid_model"].includes(e.message) ? e.message : "create_run_failed" });
      }
    },
  );

  server.registerTool(
    "frozen_search",
    {
      description: "Search the web as it was on the as_of date of the run. Costs 1 credit.",
      inputSchema: { run_id: z.string(), query: z.string(), question_id: questionId },
    },
    async ({ run_id, query, question_id }) =>
      toResult(await frozenSearch(internalReq("/v1/frozen/search", { run_id, query, ...(question_id ? { question_id } : {}) }, authorization), byo)),
  );

  server.registerTool(
    "frozen_fetch",
    {
      description: "Fetch 1 to 3 pages as they were on the as_of date of the run. Costs 1 credit per URL.",
      inputSchema: { run_id: z.string(), urls: z.array(z.string()).min(1).max(3), question_id: questionId },
    },
    async ({ run_id, urls, question_id }) =>
      toResult(await frozenFetch(internalReq("/v1/frozen/fetch", { run_id, urls, ...(question_id ? { question_id } : {}) }, authorization), byo)),
  );

  server.registerTool(
    "submit_forecast",
    {
      description: "Submit the probability (0.01 to 0.99) for one question of the run.",
      inputSchema: { run_id: z.string(), question_id: z.string(), probability: z.number(), rationale: z.string().optional() },
    },
    async ({ run_id, question_id, probability, rationale }) =>
      toResult(
        await submitForecast(
          internalReq(`/v1/runs/${run_id}/forecasts`, { question_id, probability, ...(rationale !== undefined ? { rationale } : {}) }, authorization),
          byo,
          run_id,
        ),
      ),
  );

  server.registerTool(
    "get_run",
    { description: "Get the status and score card of a run. Outcomes stay hidden until every question is done.", inputSchema: { run_id: z.string() } },
    async ({ run_id }) => {
      const view = await deps.getRunView(account.id, run_id);
      return view ? ok(view) : fail({ status: 404, error: "not_found" });
    },
  );

  server.registerTool(
    "get_balance",
    { description: "Get the credit balance. A checkout_url comes only with a payment_required error.", inputSchema: {} },
    async () => {
      const acc = await deps.getBalance(account.id);
      return ok({ balance: acc.balance, top_up: "No checkout is created here. When a billed tool returns payment_required, open its checkout_url to top up." });
    },
  );

  return server;
}

/** One request, one server, no session. Auth first: a bad key gets 401 before any MCP work. */
export async function handleMcp(req: Request, deps: McpDeps): Promise<Response> {
  const account = await deps.authenticate(req);
  if (!account) return Response.json({ error: "unauthorized", code: "bad_api_key" }, { status: 401 });
  const server = buildMcpServer(deps, account, req.headers.get("authorization") ?? "");
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  await server.connect(transport);
  return transport.handleRequest(req);
}
