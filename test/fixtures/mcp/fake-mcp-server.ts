// Servidor MCP falso (stdio, JSON-RPC por linha) para os testes do cliente (SPEC-0015 M1).
// Modos por argv: `--crash` sai antes do handshake; `--hang` nunca responde. Com
// FAKE_MCP_PIDFILE, grava o próprio pid (o teste confere que o fim do run o mata).
import { writeFileSync } from "node:fs";

const mode = process.argv[2] ?? "";
if (process.env.FAKE_MCP_PIDFILE) writeFileSync(process.env.FAKE_MCP_PIDFILE, String(process.pid));
if (mode === "--crash") {
  process.stderr.write("fake: falhou ao subir\n");
  process.exit(3);
}

const TOOLS = [
  {
    name: "echo",
    description: "Echo the text back.",
    inputSchema: {
      type: "object",
      properties: { text: { type: "string" } },
      required: ["text"],
    },
    annotations: { readOnlyHint: true },
  },
  { name: "fail", description: "Always fails.", inputSchema: { type: "object", properties: {} } },
  { name: "env", description: "Reports FAKE_SECRET.", inputSchema: { type: "object" } },
];

function send(message: Record<string, unknown>): void {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

function handle(msg: Record<string, unknown>): void {
  if (mode === "--hang") return;
  const id = msg.id;
  if (id === undefined) return; // notificação
  const params = (msg.params ?? {}) as Record<string, unknown>;
  switch (msg.method) {
    case "initialize":
      send({
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: "2025-03-26",
          capabilities: { tools: {} },
          serverInfo: { name: "fake", version: "1" },
        },
      });
      return;
    case "tools/list":
      send({ jsonrpc: "2.0", id, result: { tools: TOOLS } });
      return;
    case "tools/call": {
      const args = (params.arguments ?? {}) as Record<string, unknown>;
      if (params.name === "echo") {
        send({
          jsonrpc: "2.0",
          id,
          result: { content: [{ type: "text", text: `echo: ${String(args.text)}` }] },
        });
      } else if (params.name === "fail") {
        send({
          jsonrpc: "2.0",
          id,
          result: { content: [{ type: "text", text: "boom" }], isError: true },
        });
      } else if (params.name === "env") {
        const text = `FAKE_SECRET=${process.env.FAKE_SECRET ?? ""} HX_PROXY_KEY=${process.env.HX_PROXY_KEY ?? ""}`;
        send({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text }] } });
      } else {
        send({ jsonrpc: "2.0", id, error: { code: -32602, message: "unknown tool" } });
      }
      return;
    }
    default:
      send({ jsonrpc: "2.0", id, error: { code: -32601, message: "method not found" } });
  }
}

let buffer = "";
const decoder = new TextDecoder();
for await (const chunk of Bun.stdin.stream()) {
  buffer += decoder.decode(chunk, { stream: true });
  let nl = buffer.indexOf("\n");
  while (nl >= 0) {
    const line = buffer.slice(0, nl).trim();
    buffer = buffer.slice(nl + 1);
    if (line) handle(JSON.parse(line) as Record<string, unknown>);
    nl = buffer.indexOf("\n");
  }
}
