// Gravar e reproduzir respostas do proxy (SPEC-0013 Q13). A fita é JSONL: um par
// request/response por chamada, redigido (Q09). Testa orquestração, não prompt:
// o replay compara só o corpo do request e devolve a resposta gravada.
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { redactDeep } from "./redact.ts";

/** Seam de transporte do `LLMClient` — mesma forma de `fetch`. */
export type Transport = (url: string, init: RequestInit) => Promise<Response>;

/** Fita divergente ou esgotada: falha determinística, não transitória. */
export class TapeMismatch extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TapeMismatch";
  }
}

interface TapeEntry {
  request: { body: unknown };
  response: { status: number; contentType: string; body: string };
}

function parseBody(init: RequestInit): unknown {
  const raw = typeof init.body === "string" ? init.body : "";
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return raw;
  }
}

/** Grava cada par em `path` (sem headers: a chave nunca chega à fita). */
export function recordingTransport(path: string, inner: Transport = fetch): Transport {
  mkdirSync(dirname(path), { recursive: true });
  return async (url, init) => {
    const resp = await inner(url, init);
    const body = await resp.text();
    const entry: TapeEntry = redactDeep({
      request: { body: parseBody(init) },
      response: {
        status: resp.status,
        contentType: resp.headers.get("content-type") ?? "application/json",
        body,
      },
    });
    appendFileSync(path, `${JSON.stringify(entry)}\n`);
    // o corpo já veio decodificado: tamanho/encoding originais não valem mais
    const headers = new Headers(resp.headers);
    headers.delete("content-encoding");
    headers.delete("content-length");
    return new Response(body, { status: resp.status, headers });
  };
}

/** Diff linha a linha do JSON indentado: `-` fita, `+` atual, com contexto. */
export function jsonDiff(expected: unknown, actual: unknown, context = 2): string {
  const a = JSON.stringify(expected, null, 2).split("\n");
  const b = JSON.stringify(actual, null, 2).split("\n");
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length - 1;
  let endB = b.length - 1;
  while (endA >= start && endB >= start && a[endA] === b[endB]) {
    endA--;
    endB--;
  }
  const out: string[] = [];
  for (let i = Math.max(0, start - context); i < start; i++) out.push(`  ${a[i]}`);
  for (let i = start; i <= endA; i++) out.push(`- ${a[i]}`);
  for (let i = start; i <= endB; i++) out.push(`+ ${b[i]}`);
  for (let i = endA + 1; i < Math.min(a.length, endA + 1 + context); i++) out.push(`  ${a[i]}`);
  return out.join("\n");
}

/** Reproduz a fita em ordem; nunca chama a rede. */
export function replayTransport(path: string): Transport {
  let entries: TapeEntry[] | null = null;
  let next = 0;
  return async (_url, init) => {
    if (entries === null) {
      const text = existsSync(path) ? readFileSync(path, "utf8") : "";
      entries = text
        .split("\n")
        .filter((l) => l.trim() !== "")
        .map((l) => JSON.parse(l) as TapeEntry);
    }
    const entry = entries[next];
    if (!entry) {
      throw new TapeMismatch(`fita esgotada em ${path}: chamada ${next + 1} não foi gravada`);
    }
    const actual = redactDeep(parseBody(init));
    if (JSON.stringify(actual) !== JSON.stringify(entry.request.body)) {
      throw new TapeMismatch(
        `fita diverge na chamada ${next + 1} (${path}):\n${jsonDiff(entry.request.body, actual)}`,
      );
    }
    next += 1;
    return new Response(entry.response.body, {
      status: entry.response.status,
      headers: { "content-type": entry.response.contentType },
    });
  };
}

/** `HX_REPLAY=<fita>` vence `HX_RECORD=<fita>`; nenhum dos dois → `undefined`. */
export function transportFromEnv(
  env: Record<string, string | undefined> = process.env,
): Transport | undefined {
  if (env.HX_REPLAY) return replayTransport(env.HX_REPLAY);
  if (env.HX_RECORD) return recordingTransport(env.HX_RECORD);
  return undefined;
}
