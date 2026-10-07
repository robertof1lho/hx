import type { Config } from "../config/index.ts";
import type { EventSubscriber } from "../kernel/events.ts";
import { Orchestrator } from "../orchestrator/machine.ts";
import type { WorkflowSummary } from "../workflows/types.ts";
import { CONTROL_TOOLS, CONTROL_TOOL_NAMES, callControlTool } from "./control-tools.ts";
import { RunControl } from "./control.ts";

const PROTOCOL_VERSION = "2025-03-26";

interface JsonRpcRequest {
  jsonrpc?: unknown;
  id?: string | number | null;
  method?: unknown;
  params?: unknown;
}

type JsonRpcId = string | number | null;
type WriteMessage = (message: Record<string, unknown>) => void;

type WorkflowRunner = {
  runWorkflow(name: string, input: Record<string, unknown>): Promise<WorkflowSummary>;
  spend: { toJSON(): Record<string, unknown> };
  runId: string;
  runDir: string;
};

type SessionSpend = {
  usd: number;
  tokens: number;
  workflowCalls: number;
};

function rpcError(id: JsonRpcId, code: number, message: string): Record<string, unknown> {
  return { jsonrpc: "2.0", id, error: { code, message } };
}

function toolResult(value: Record<string, unknown>, isError = false): Record<string, unknown> {
  return {
    content: [{ type: "text", text: JSON.stringify(value) }],
    structuredContent: value,
    ...(isError ? { isError: true } : {}),
  };
}

function finiteNumber(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

export class McpServer {
  private readonly session: SessionSpend = { usd: 0, tokens: 0, workflowCalls: 0 };

  constructor(
    private readonly cfg: Config,
    private readonly registry: {
      names(): string[];
      get(name: string): { describe: string; input: Record<string, unknown> };
    },
    private readonly createOrchestrator: (
      subscriber: EventSubscriber,
    ) => Promise<WorkflowRunner> = (subscriber) =>
      Orchestrator.create(cfg, { echo: false, subscribers: [subscriber] }),
    /** SPEC-0013 Q56: controle assíncrono (runs destacados); injetável nos testes. */
    private readonly control: RunControl = new RunControl(),
  ) {}

  static async create(cfg: Config): Promise<McpServer> {
    // Este orchestrator apenas descobre workflows no startup. Cada tools/call cria
    // outro, com runId, EventLog e Spend próprios.
    const discovery = await Orchestrator.create(cfg, { echo: false });
    return new McpServer(cfg, discovery.workflows);
  }

  handle(
    request: JsonRpcRequest,
    write: WriteMessage,
  ): Promise<Record<string, unknown> | undefined> {
    return this.dispatch(request, write);
  }

  private async dispatch(
    request: JsonRpcRequest,
    write: WriteMessage,
  ): Promise<Record<string, unknown> | undefined> {
    const id = request.id;
    if (request.jsonrpc !== "2.0" || typeof request.method !== "string") {
      return id === undefined ? undefined : rpcError(id, -32600, "requisição JSON-RPC inválida");
    }

    if (request.method === "notifications/initialized") return undefined;
    if (request.method === "initialize") {
      return {
        jsonrpc: "2.0",
        id: id ?? null,
        result: {
          protocolVersion: PROTOCOL_VERSION,
          capabilities: { tools: {} },
          serverInfo: { name: "hx", version: "0.1.0" },
        },
      };
    }
    if (request.method === "tools/list") {
      return {
        jsonrpc: "2.0",
        id: id ?? null,
        result: {
          tools: [
            ...CONTROL_TOOLS,
            // SPEC-0013 Q56 (A60): os `hx__<workflow>` síncronos ficam por compatibilidade; para
            // trabalho longo, `hx_start` (não prende a sessão nem morre com ela).
            ...this.registry.names().map((name) => {
              const workflow = this.registry.get(name);
              return {
                name: `hx__${name}`,
                description: `${workflow.describe} (Synchronous: blocks until the workflow ends. Prefer hx_start for long work.)`,
                inputSchema: workflow.input,
              };
            }),
          ],
        },
      };
    }
    if (request.method === "tools/call") return this.callTool(id ?? null, request.params, write);
    return id === undefined
      ? undefined
      : rpcError(id, -32601, `método não encontrado: ${request.method}`);
  }

  private exceededLimit(): string | undefined {
    const limits = this.cfg.mcp;
    if (limits.maxWorkflowCalls > 0 && this.session.workflowCalls >= limits.maxWorkflowCalls)
      return `max_workflow_calls=${limits.maxWorkflowCalls}`;
    if (limits.maxSessionUsd > 0 && this.session.usd >= limits.maxSessionUsd)
      return `max_session_usd=${limits.maxSessionUsd}`;
    if (limits.maxSessionTokens > 0 && this.session.tokens >= limits.maxSessionTokens)
      return `max_session_tokens=${limits.maxSessionTokens}`;
    return undefined;
  }

  private async callTool(
    id: JsonRpcId,
    params: unknown,
    write: WriteMessage,
  ): Promise<Record<string, unknown>> {
    if (!params || typeof params !== "object" || Array.isArray(params))
      return rpcError(id, -32602, "params de tools/call inválidos");
    const call = params as {
      name?: unknown;
      arguments?: unknown;
      _meta?: { progressToken?: unknown };
    };
    if (typeof call.name === "string" && CONTROL_TOOL_NAMES.has(call.name)) {
      const args =
        call.arguments && typeof call.arguments === "object" && !Array.isArray(call.arguments)
          ? (call.arguments as Record<string, unknown>)
          : {};
      try {
        return {
          jsonrpc: "2.0",
          id,
          result: toolResult(await callControlTool(this.control, call.name, args)),
        };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return { jsonrpc: "2.0", id, result: toolResult({ error: message }, true) };
      }
    }
    if (typeof call.name !== "string" || !call.name.startsWith("hx__"))
      return rpcError(id, -32602, "tools/call exige uma tool hx__ válida");
    const workflowName = call.name.slice("hx__".length);
    try {
      this.registry.get(workflowName);
    } catch {
      return rpcError(id, -32602, `workflow não encontrado: ${workflowName}`);
    }
    if (!call.arguments || typeof call.arguments !== "object" || Array.isArray(call.arguments))
      return rpcError(id, -32602, "arguments de tools/call deve ser objeto");

    const limit = this.exceededLimit();
    if (limit) {
      return {
        jsonrpc: "2.0",
        id,
        result: toolResult(
          { error: `limite da sessão MCP atingido: ${limit}. Ajuste [mcp] para religar.` },
          true,
        ),
      };
    }

    // Reserva antes do await para que chamadas concorrentes também respeitem o teto.
    this.session.workflowCalls += 1;
    const progressToken = call._meta?.progressToken;
    let progress = 0;
    const subscriber: EventSubscriber = (event) => {
      if (event.kind !== "phase_done" || progressToken === undefined) return;
      progress += 1;
      write({
        jsonrpc: "2.0",
        method: "notifications/progress",
        params: { progressToken, progress, message: String(event.phase ?? "fase concluída") },
      });
    };

    let orchestrator: WorkflowRunner | undefined;
    try {
      orchestrator = await this.createOrchestrator(subscriber);
      const summary = await orchestrator.runWorkflow(
        workflowName,
        call.arguments as Record<string, unknown>,
      );
      const result = this.workflowResult(summary);
      return { jsonrpc: "2.0", id, result: toolResult(result) };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return { jsonrpc: "2.0", id, result: toolResult({ error: message }, true) };
    } finally {
      if (orchestrator) {
        const spend = orchestrator.spend.toJSON();
        this.session.usd += finiteNumber(spend.usd);
        this.session.tokens += finiteNumber(spend.tokens);
      }
    }
  }

  private workflowResult(summary: WorkflowSummary): Record<string, unknown> {
    return {
      outcome: summary.outcome,
      phases: summary.phases,
      spend: summary.spend,
      runDir: summary.runDir,
      artifacts: summary.artifacts,
    };
  }
}

export async function runMcpServer(cfg: Config): Promise<void> {
  const server = await McpServer.create(cfg);
  const decoder = new TextDecoder();
  let buffer = "";
  const write: WriteMessage = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
  for await (const chunk of process.stdin) {
    buffer += decoder.decode(chunk, { stream: true });
    for (;;) {
      const newline = buffer.indexOf("\n");
      if (newline < 0) break;
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      if (!line) continue;
      let request: JsonRpcRequest;
      try {
        request = JSON.parse(line) as JsonRpcRequest;
      } catch {
        write(rpcError(null, -32700, "JSON inválido"));
        continue;
      }
      const response = await server.handle(request, write);
      if (response) write(response);
    }
  }
}
