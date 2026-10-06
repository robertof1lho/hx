// Servidor HTTP do observatório (só leitura). `bun src/server.ts` abre a porta configurada.
import { existsSync, statSync } from "node:fs";
import { join } from "node:path";
import { loadConfig, type Config } from "./config.ts";
import { listRuns, readRun } from "./sources/runs.ts";
import { readTimeline } from "./sources/timeline.ts";

const RUN_ID_RE = /^[A-Za-z0-9._-]+$/;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}

function fail(status: number, error: string): Response {
  return json({ error }, status);
}

function isDir(path: string): boolean {
  try {
    return existsSync(path) && statSync(path).isDirectory();
  } catch {
    return false;
  }
}

export interface Handler {
  fetch(req: Request): Response;
}

export function createServer(config: Config): Handler {
  const roots = new Map(config.projects.map((p) => [p.name, p.root]));

  function handle(req: Request): Response {
    if (req.method !== "GET") return fail(405, "método não permitido");
    // Caminho cru: `new URL` normalizaria `.`/`..`/`%2E%2E` e esconderia o runId inválido.
    const rawPath = req.url.replace(/^[a-z][a-z0-9+.-]*:\/\/[^/?#]*/i, "").split(/[?#]/)[0] ?? "";
    const segments = rawPath.split("/").filter((s) => s.length > 0);
    // O `Bun.serve` já reduz `/runs/.` a `/runs/` e `/runs/..` a `/<projeto>/` antes do handler.
    // Barra final dentro de um projeto = segmento vazio ou de ponto: tratado como runId inválido.
    if (rawPath.endsWith("/") && segments.length > 2 && segments[0] === "api" && segments[1] === "projects") {
      return fail(400, "runId inválido");
    }
    let parts: string[];
    try {
      parts = segments.map((s) => decodeURIComponent(s));
    } catch {
      return fail(400, "caminho inválido");
    }
    const [api, projects, name, runsSeg, runId, ...rest] = parts;
    if (api !== "api" || projects !== "projects" || rest.length > 0) return fail(404, "rota não encontrada");

    if (name === undefined) {
      return json(config.projects.map((p) => ({ name: p.name, runs: listRuns(p.root).length })));
    }
    const root = roots.get(name);
    if (root === undefined) return fail(404, `projeto não encontrado: ${name}`);
    if (runsSeg === undefined) return fail(404, "rota não encontrada");
    if (runsSeg !== "runs") return fail(404, "rota não encontrada");
    if (runId === undefined) return json(listRuns(root));

    if (runId === "." || runId === ".." || !RUN_ID_RE.test(runId)) return fail(400, "runId inválido");
    const runDir = join(root, ".ai", "runs", runId);
    if (!isDir(runDir)) return fail(404, `run não encontrado: ${runId}`);
    return json({ summary: readRun(runDir), timeline: readTimeline(runDir) });
  }

  return { fetch: handle };
}

export function startServer(config: Config): Bun.Server<undefined> {
  const handler = createServer(config);
  return Bun.serve({ port: config.port, fetch: (req) => handler.fetch(req) });
}

if (import.meta.main) {
  const config = loadConfig(process.argv[2] ?? "observatorio.toml");
  for (const w of config.warnings ?? []) console.warn(`aviso: ${w}`);
  const server = startServer(config);
  console.log(`observatório em http://localhost:${server.port}`);
}
