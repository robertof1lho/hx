// Servidor HTTP do observatório (só leitura). `bun src/server.ts` abre a porta configurada.
import { existsSync, readFileSync, statSync } from "node:fs";
import { extname, join, resolve, sep } from "node:path";
import { DEFAULT_USD_DIA, loadConfig, resolveHx, resolveSessions, type Config } from "./config.ts";
import { baselineDetail, compareBaselines, findBaseline, listBaselines, readBaselines } from "./sources/evals.ts";
import { computeAggregates, computeAlerts, createAggCache, listRunStats, type AlertConta } from "./aggregates/index.ts";
import { createSessionHub } from "./sessions/hub.ts";
import type { SessionDeps } from "./sessions/types.ts";
import { readEventPayload, type PayloadResult } from "./sources/payload.ts";
import { findRunDir, listRuns, readRun, realGit, toIso, withWorktree } from "./sources/runs.ts";
import { readTimeline } from "./sources/timeline.ts";
import { realSsh } from "./vms/collect.ts";
import { createProxyHub, defaultStateDir, realJournal, type JournalReader } from "./proxy/hub.ts";
import type { FetchFn } from "./proxy/mgmt.ts";
import { createVmHub } from "./vms/hub.ts";
import type { SshRunner } from "./vms/types.ts";

const DEFAULT_DIAS = 7;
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

// Rotas de listagem/detalhe respondem síncronas; a de payload de evento lê o arquivo e devolve Promise.
export interface Handler {
  fetch(req: Request): Response | Promise<Response>;
}

// `event.ts` sai como ISO (mesmo contrato da linha do tempo); sem data válida vira null.
async function eventResponse(file: string, seq: number, full: boolean): Promise<Response> {
  let result: PayloadResult | null;
  try {
    result = await readEventPayload(file, seq, { full });
  } catch {
    result = null;
  }
  if (result === null) return fail(404, `evento não encontrado: ${seq}`);
  const event = { ...result.event, ts: toIso(result.event.ts) };
  return json({ ...result, event });
}

const DEFAULT_PUBLIC_DIR = join(import.meta.dir, "..", "public");

const CONTENT_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
};

// Serve um arquivo de `publicDir`; qualquer caminho que escape dele (`..`, `%2e%2e`, absoluto) é 404.
function serveStatic(rawPath: string, publicDir: string): Response {
  const notFound = fail(404, "arquivo não encontrado");
  let decoded: string;
  try {
    decoded = decodeURIComponent(rawPath);
  } catch {
    return notFound;
  }
  if (decoded.includes("\0") || decoded.includes("\\")) return notFound;
  const rel = decoded === "/" ? "index.html" : decoded.slice(1);
  const segments = rel.split("/");
  if (segments.some((s) => s === "" || s === "." || s === "..")) return notFound;
  const base = resolve(publicDir);
  const file = resolve(base, ...segments);
  if (!file.startsWith(base + sep)) return notFound;
  try {
    if (!statSync(file).isFile()) return notFound;
    const type = CONTENT_TYPES[extname(file).toLowerCase()] ?? "application/octet-stream";
    return new Response(readFileSync(file), { headers: { "content-type": type } });
  } catch {
    return notFound;
  }
}

export interface ServerDeps {
  /** Leitores injetáveis (fs/proc/cgroup, systemctl, git) da coleta de sessões e da varredura de worktrees. */
  sessions?: SessionDeps;
  ssh?: SshRunner;
  now?: () => number;
  // CLIProxy: tudo injetável para os testes (nenhum teste usa rede ou journalctl reais).
  fetch?: FetchFn;
  env?: Record<string, string | undefined>;
  stateDir?: string;
  journal?: JournalReader;
}

// Resposta 200 de status conhecido de forma síncrona; o corpo resolve a coleta assíncrona.
// Falhas de coleta viram estado no corpo, nunca exceção.
function deferredJson(produce: () => Promise<unknown>): Response {
  const enc = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        controller.enqueue(enc.encode(JSON.stringify(await produce())));
      } catch {
        controller.enqueue(enc.encode(JSON.stringify({ error: "falha ao coletar" })));
      }
      controller.close();
    },
  });
  return new Response(body, { status: 200, headers: { "content-type": "application/json; charset=utf-8" } });
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null;
}

// Item de `hub.list()` (VM ou proxy) reduzido ao que as regras de alerta leem.
function isStatusItem(v: unknown): v is { name: string; estado: string; motivo: string; contas?: unknown } {
  return isRecord(v) && typeof v.name === "string" && typeof v.estado === "string" && typeof v.motivo === "string";
}

function toContas(v: unknown): AlertConta[] {
  if (!Array.isArray(v)) return [];
  const out: AlertConta[] = [];
  for (const c of v as unknown[]) {
    if (!isRecord(c) || typeof c.conta !== "string") continue;
    out.push({
      conta: c.conta,
      status: typeof c.status === "string" ? c.status : "",
      mensagem: typeof c.mensagem === "string" ? c.mensagem : "",
      indisponivel: c.indisponivel === true,
    });
  }
  return out;
}

export function createServer(
  config: Config,
  publicDir: string = DEFAULT_PUBLIC_DIR,
  deps: ServerDeps = {},
): Handler {
  const aggCache = createAggCache();
  const roots = new Map(config.projects.map((p) => [p.name, p.root]));
  const now = deps.now ?? Date.now;
  const hub = createVmHub(config.vms ?? [], deps.ssh ?? realSsh, now);
  const git = deps.sessions?.git ?? realGit;
  const sessionHub = createSessionHub(config.projects, resolveSessions(config), { ...deps.sessions, git }, now);
  const proxyHub = createProxyHub(config.proxies ?? [], config.vms ?? [], {
    ssh: deps.ssh ?? realSsh,
    fetch: deps.fetch ?? ((input, init) => fetch(input, init)),
    env: deps.env ?? process.env,
    stateDir: deps.stateDir ?? defaultStateDir(),
    journal: deps.journal ?? realJournal,
    now,
  });

  function handle(req: Request): Response | Promise<Response> {
    if (req.method !== "GET") return fail(405, "método não permitido");
    // Caminho cru: `new URL` normalizaria `.`/`..`/`%2E%2E` e esconderia o runId inválido.
    const rawPath = req.url.replace(/^[a-z][a-z0-9+.-]*:\/\/[^/?#]*/i, "").split(/[?#]/)[0] ?? "";
    const segments = rawPath.split("/").filter((s) => s.length > 0);
    if (segments[0] !== "api") return serveStatic(rawPath, publicDir);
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
    if (parts[0] === "api" && parts[1] === "aggregates" && parts.length === 2) {
      const raw = new URL(req.url).searchParams.get("dias");
      const n = raw !== null && /^[0-9]+$/.test(raw) ? Number(raw) : DEFAULT_DIAS;
      const dias = n >= 1 && n <= 90 ? n : DEFAULT_DIAS;
      return json(computeAggregates(config.projects, { dias, now: now(), git, cache: aggCache }));
    }
    if (parts[0] === "api" && parts[1] === "alerts" && parts.length === 2) {
      return deferredJson(async () => {
        const t = now();
        const safe = async <T>(p: () => Promise<T[]>): Promise<T[]> => {
          try {
            return await p();
          } catch {
            return [];
          }
        };
        const [rawVms, rawProxies] = await Promise.all([safe(() => hub.list()), safe(() => proxyHub.list())]);
        const vms = rawVms.filter(isStatusItem);
        // `list()` é um resumo sem contas; elas vêm de `detail(name)` (falha → sem contas).
        const proxies = await Promise.all(
          rawProxies.filter(isStatusItem).map(async (p) => {
            const d = await proxyHub.detail(p.name).catch((): null => null);
            return { ...p, contas: toContas(isRecord(d) ? d.contas : undefined) };
          }),
        );
        const runs = listRunStats(config.projects, { git, cache: aggCache });
        const hoje = computeAggregates(config.projects, { dias: 1, now: t, git, cache: aggCache }).porDia.at(-1);
        return computeAlerts({
          runs,
          vms,
          proxies,
          usdHoje: hoje?.usd ?? 0,
          usdDia: config.alertas?.usdDia ?? DEFAULT_USD_DIA,
          now: t,
        });
      });
    }
    if (parts[0] === "api" && parts[1] === "vms") {
      const [, , vmName, sub, ...more] = parts;
      if (more.length > 0 || (sub !== undefined && sub !== "series")) return fail(404, "rota não encontrada");
      if (vmName === undefined) return deferredJson(() => hub.list());
      if (!hub.has(vmName)) return fail(404, `vm não encontrada: ${vmName}`);
      return sub === "series" ? deferredJson(() => hub.series(vmName)) : deferredJson(() => hub.detail(vmName));
    }
    if (parts[0] === "api" && parts[1] === "proxies") {
      const [, , proxyName, sub, ...more] = parts;
      if (more.length > 0 || (sub !== undefined && sub !== "series")) return fail(404, "rota não encontrada");
      if (proxyName === undefined) return deferredJson(() => proxyHub.list());
      if (!proxyHub.has(proxyName)) return fail(404, `proxy não encontrado: ${proxyName}`);
      return sub === "series" ? deferredJson(() => proxyHub.series(proxyName)) : deferredJson(() => proxyHub.detail(proxyName));
    }
    if (parts[0] === "api" && parts[1] === "evals") {
      const [, , sub, ...more] = parts;
      if (more.length > 0) return fail(404, "rota não encontrada");
      const evalsDir = resolveHx(config).evalsDir;
      if (sub === undefined) return json(listBaselines(evalsDir));
      // `compare` precisa vir antes de `:id`.
      if (sub === "compare") {
        const q = new URL(req.url).searchParams;
        const aId = q.get("a");
        const bId = q.get("b");
        if (aId === null || aId === "" || bId === null || bId === "") return fail(400, "parâmetros a e b obrigatórios");
        if (aId === bId) return fail(400, "a e b devem ser baselines diferentes");
        const all = readBaselines(evalsDir);
        const a = all.find((x) => x.id === aId);
        if (a === undefined) return fail(404, `baseline não encontrado: ${aId}`);
        const b = all.find((x) => x.id === bId);
        if (b === undefined) return fail(404, `baseline não encontrado: ${bId}`);
        return json(compareBaselines(a, b));
      }
      const found = findBaseline(evalsDir, sub);
      if (found === null) return fail(404, `baseline não encontrado: ${sub}`);
      return json(baselineDetail(found));
    }
    if (parts[0] === "api" && parts[1] === "sessions") {
      const [, , sub, ...more] = parts;
      if (more.length > 0 || (sub !== undefined && sub !== "series")) return fail(404, "rota não encontrada");
      return sub === "series" ? deferredJson(() => sessionHub.series()) : deferredJson(() => sessionHub.current());
    }
    const [api, projects, name, runsSeg, runId, eventsSeg, seqSeg, ...rest] = parts;
    if (api !== "api" || projects !== "projects" || rest.length > 0) return fail(404, "rota não encontrada");
    if (eventsSeg !== undefined && (eventsSeg !== "events" || seqSeg === undefined)) return fail(404, "rota não encontrada");
    if (seqSeg !== undefined && runsSeg !== "runs") return fail(404, "rota não encontrada");

    if (name === undefined) {
      return json(config.projects.map((p) => ({ name: p.name, runs: listRuns(p.root, git).length })));
    }
    const root = roots.get(name);
    if (root === undefined) return fail(404, `projeto não encontrado: ${name}`);
    if (runsSeg === undefined) return fail(404, "rota não encontrada");
    if (runsSeg !== "runs") return fail(404, "rota não encontrada");
    if (runId === undefined) return json(listRuns(root, git));

    if (runId === "." || runId === ".." || !RUN_ID_RE.test(runId)) return fail(400, "runId inválido");
    // O run pode estar na raiz ou em qualquer worktree do projeto.
    const found = findRunDir(root, runId, git);
    if (found === null || !isDir(found.runDir)) return fail(404, `run não encontrado: ${runId}`);
    const runDir = found.runDir;
    if (seqSeg !== undefined) {
      if (!/^[0-9]+$/.test(seqSeg)) return fail(404, `evento não encontrado: ${seqSeg}`);
      const full = new URL(req.url).searchParams.get("full") === "1";
      return eventResponse(join(runDir, "events.jsonl"), Number(seqSeg), full);
    }
    return json({ summary: withWorktree(readRun(runDir), found.worktree, found.branch), timeline: readTimeline(runDir) });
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
