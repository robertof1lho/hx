// Receptor OTLP/HTTP-JSON local do Claude Code (ADR-0040 do hx, emenda de 2026-10-09): sem
// dependências, só `POST /v1/metrics` e `POST /v1/logs`, só do próprio computador, corpo ≤ 1 MB.
// Grava só contadores agregados (store.ts). Responde ao exportador com o corpo vazio padrão `{}`.
import { gunzipSync } from "node:zlib";
import { parseApiRequests, parseMetrics } from "./parse.ts";
import { applyOtel } from "./store.ts";

export const MAX_BODY = 1_048_576;

const LOOPBACK = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);

export interface ReceiverDeps {
  /** `$HX_HOME`. */
  home: string;
  now?: () => Date;
}

function reply(status: number, body: unknown = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

async function readCapped(req: Request): Promise<Uint8Array | null> {
  const declared = Number(req.headers.get("content-length") ?? "0");
  if (Number.isFinite(declared) && declared > MAX_BODY) return null;
  if (req.body === null) return new Uint8Array();
  const chunks: Uint8Array[] = [];
  let total = 0;
  const reader = req.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_BODY) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.byteLength;
  }
  return out;
}

/** `peer`: o IP do cliente (`server.requestIP`); qualquer coisa fora do loopback é recusada. */
export function createReceiver(deps: ReceiverDeps): (req: Request, peer: string | null) => Promise<Response> {
  return async (req, peer) => {
    if (peer === null || !LOOPBACK.has(peer)) return reply(403, { error: "só o próprio computador" });
    const path = new URL(req.url).pathname.replace(/\/$/, "");
    if (path !== "/v1/metrics" && path !== "/v1/logs") return reply(404, { error: "rota não encontrada" });
    if (req.method !== "POST") return reply(405, { error: "método não permitido" });
    const ctype = req.headers.get("content-type") ?? "";
    if (!ctype.includes("json")) return reply(415, { error: "só OTLP/HTTP JSON (OTEL_EXPORTER_OTLP_PROTOCOL=http/json)" });
    let bytes = await readCapped(req);
    if (bytes === null) return reply(413, { error: "corpo maior que 1 MB" });
    if ((req.headers.get("content-encoding") ?? "").includes("gzip")) {
      try {
        bytes = new Uint8Array(gunzipSync(bytes, { maxOutputLength: MAX_BODY }));
      } catch {
        return reply(413, { error: "corpo inválido ou maior que 1 MB" });
      }
    }
    let body: unknown;
    try {
      body = JSON.parse(new TextDecoder().decode(bytes));
    } catch {
      return reply(400, { error: "JSON inválido" });
    }
    try {
      if (path === "/v1/metrics") applyOtel(deps.home, parseMetrics(body), [], deps.now?.());
      else applyOtel(deps.home, [], parseApiRequests(body), deps.now?.());
    } catch {
      return reply(500, { error: "falha ao gravar" });
    }
    return reply(200);
  };
}

export function startReceiver(port: number, deps: ReceiverDeps): Bun.Server<undefined> {
  const handle = createReceiver(deps);
  return Bun.serve({
    hostname: "127.0.0.1",
    port,
    maxRequestBodySize: MAX_BODY + 1024,
    fetch: (req, server) => handle(req, server.requestIP(req)?.address ?? null),
  });
}
