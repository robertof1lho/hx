// Servidor LSP falso (stdio, enquadramento `Content-Length`) para os testes do cliente LSP
// (SPEC-0017). Respostas fixas: definição em `src/def.ts:10:5`, duas referências, hover com a
// assinatura de `soma`; diagnósticos publicados após `didOpen`/`didChange` (uma linha com `ERRO`
// vira erro, uma com `TODO` vira aviso; texto com `SILENT` não publica nada). Com
// FAKE_LSP_SPAWNLOG, acrescenta o próprio pid numa linha a cada partida; com FAKE_LSP_PIDFILE,
// grava o pid. Pede `workspace/configuration` ao cliente depois do `initialized` (como servidores
// reais fazem) e só responde ao resto depois da resposta.
import { appendFileSync, writeFileSync } from "node:fs";

if (process.env.FAKE_LSP_SPAWNLOG)
  appendFileSync(process.env.FAKE_LSP_SPAWNLOG, `${process.pid}\n`);
if (process.env.FAKE_LSP_PIDFILE) writeFileSync(process.env.FAKE_LSP_PIDFILE, String(process.pid));

let rootUri = "file:///";
const encoder = new TextEncoder();

function send(message: Record<string, unknown>): void {
  const body = encoder.encode(JSON.stringify({ jsonrpc: "2.0", ...message }));
  // Cabeçalho e corpo em escritas separadas: o cliente precisa juntar pedaços.
  process.stdout.write(`Content-Length: ${body.length}\r\n\r\n`);
  process.stdout.write(body);
}

function at(path: string, line: number, character: number): Record<string, unknown> {
  const pos = { line, character };
  return { uri: `${rootUri.replace(/\/$/, "")}/${path}`, range: { start: pos, end: pos } };
}

function publish(uri: string, text: string): void {
  if (text.includes("SILENT")) return;
  const diagnostics: Record<string, unknown>[] = [];
  text.split("\n").forEach((line, i) => {
    const erro = line.indexOf("ERRO");
    if (erro >= 0) {
      diagnostics.push({
        range: { start: { line: i, character: erro }, end: { line: i, character: erro + 4 } },
        severity: 1,
        source: "fake",
        message: "fake error here",
      });
    }
    const todo = line.indexOf("TODO");
    if (todo >= 0) {
      diagnostics.push({
        range: { start: { line: i, character: todo }, end: { line: i, character: todo + 4 } },
        severity: 2,
        message: "pending work",
      });
    }
  });
  setTimeout(
    () => send({ method: "textDocument/publishDiagnostics", params: { uri, diagnostics } }),
    20,
  );
}

function handle(msg: Record<string, unknown>): void {
  const id = msg.id;
  const params = (msg.params ?? {}) as Record<string, unknown>;
  const doc = (params.textDocument ?? {}) as Record<string, unknown>;
  switch (msg.method) {
    case "initialize":
      rootUri = String(params.rootUri ?? rootUri);
      send({
        id,
        result: {
          capabilities: {
            textDocumentSync: 1,
            definitionProvider: true,
            referencesProvider: true,
            hoverProvider: true,
          },
          serverInfo: { name: "fake-lsp", version: "1" },
        },
      });
      return;
    case "initialized":
      send({ id: "srv-1", method: "workspace/configuration", params: { items: [{}] } });
      return;
    case "textDocument/didOpen":
      publish(String(doc.uri), String(doc.text ?? ""));
      return;
    case "textDocument/didChange": {
      const changes = (params.contentChanges ?? []) as Array<Record<string, unknown>>;
      publish(String(doc.uri), String(changes.at(-1)?.text ?? ""));
      return;
    }
    case "textDocument/definition":
      send({ id, result: [at("src/def.ts", 9, 4)] });
      return;
    case "textDocument/references": {
      const pos = (params.position ?? {}) as { line: number; character: number };
      const ctx = (params.context ?? {}) as Record<string, unknown>;
      const uses = [
        { uri: String(doc.uri), range: { start: pos, end: pos } },
        at("src/b.ts", 2, 0),
      ];
      send({ id, result: ctx.includeDeclaration ? [at("src/def.ts", 9, 4), ...uses] : uses });
      return;
    }
    case "textDocument/hover":
      send({
        id,
        result: {
          contents: {
            kind: "markdown",
            value: "```ts\nfunction soma(a: number, b: number): number\n```\nAdds two numbers.",
          },
        },
      });
      return;
    case "shutdown":
      send({ id, result: null });
      return;
    case "exit":
      process.exit(0);
      return;
    default:
      if (id !== undefined && msg.method !== undefined) {
        send({ id, error: { code: -32601, message: `unsupported ${String(msg.method)}` } });
      }
  }
}

let buffer = new Uint8Array(0);
const decoder = new TextDecoder();
for await (const chunk of Bun.stdin.stream()) {
  const merged = new Uint8Array(buffer.length + chunk.length);
  merged.set(buffer);
  merged.set(chunk, buffer.length);
  buffer = merged;
  for (;;) {
    const head = decoder.decode(buffer.slice(0, Math.min(buffer.length, 256)));
    const end = head.indexOf("\r\n\r\n");
    if (end < 0) break;
    const length = Number(/Content-Length:\s*(\d+)/i.exec(head.slice(0, end))?.[1] ?? "0");
    const start = end + 4;
    if (buffer.length < start + length) break;
    const body = decoder.decode(buffer.slice(start, start + length));
    buffer = buffer.slice(start + length);
    handle(JSON.parse(body) as Record<string, unknown>);
  }
}
