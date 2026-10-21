// Servidor HTTP do observatório. Leitura, mais ações que passam pelo CLI do hx (argv explícito,
// nunca shell): sobre um run (`hx pause|continue|runs rm`) POST …/runs/<id>/pause,
// POST …/runs/<id>/continue e DELETE …/runs/<id>[?force=1]; sobre um projeto (`hx projects rm|show`)
// DELETE /api/projects/<nome>[?runs=1&force=1] e POST /api/projects/<nome>/show. Os ocultos saem
// em GET /api/projects?hidden=1. `bun src/server.ts` abre a porta.
import { existsSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { type BuildId, checkoutBuild, HX_ROOT_FROM_SOURCE } from "./build-id.ts";
import { startReceiver } from "./otel/receiver.ts";
import { DEFAULT_OTEL_PORT, DEFAULT_USD_DIA, loadConfig, resolveHx, resolveLocal, resolveSessions, type Config, type ProjectConfig } from "./config.ts";
import { discoverProjects, hiddenListPath, hxRunsIndexPath, parseHidden, type ProjectsView } from "./sources/hx-index.ts";
import { baselineDetail, compareBaselines, findBaseline, listBaselines, readBaselines } from "./sources/evals.ts";
import { computeAggregates, computeAlerts, createAggCache, listRunStats, type AlertConta } from "./aggregates/index.ts";
import { createSessionHub } from "./sessions/hub.ts";
import type { SessionDeps } from "./sessions/types.ts";
import { readEventPayload, type PayloadResult } from "./sources/payload.ts";
import { type Conversation, readConversation } from "./sources/conversation.ts";
import { countRuns, findRunDir, listRuns, realGit, toIso, withWorktree } from "./sources/runs.ts";
import { createMergedCache } from "./sources/branches.ts";
import { createRunCache } from "./sources/run-cache.ts";
import { liveRuns } from "./sources/live.ts";
import { createStepBaselineCache } from "./sources/step-baseline.ts";
import { inFlightOf } from "./sources/timeline.ts";
import { gastosReport, isPeriodo, isSinceRef, saveVisitas, type Periodo, type SinceRef, PERIODOS } from "./gastos/report.ts";
import { gerarResumo, memoriaDe, readHistorico, resumosDe, type ResumoResult } from "./gastos/resumo.ts";
import { resolveGastosLlm, resolveResumoConfig } from "./gastos/llm-config.ts";
import { ccSessionDetail, hxHome, listCcSessions, readCcSessionBlock } from "./sources/cc-sessions.ts";
import { realSsh } from "./vms/collect.ts";
import { createProxyHub, defaultStateDir, realJournal, realListDir, type DirLister, type JournalReader } from "./proxy/hub.ts";
import type { FetchFn } from "./proxy/mgmt.ts";
import { createVmHub } from "./vms/hub.ts";
import { createLocalHub, type LocalExec, realLocalExec } from "./vms/local.ts";
import { createMemoriaReader, type MemoriaReader, memoriaDataDir } from "./vms/memoria.ts";
import type { SshRunner } from "./vms/types.ts";

// Janela padrão de /api/aggregates: era 7; alinhada aos 10 dias das métricas de ferramentas,
// skills, erros, revisão, custo, bloqueios e portões (uma janela só para a tela inteira).
const DEFAULT_DIAS = 10;
/** Cabeçalho exigido nas rotas de ação (POST/DELETE); ver `handle`. */
export const ACTION_HEADER = "x-observatorio-acao";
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

// Run sem events.jsonl legível: conversa vazia sem payload (a TUI mostra o estado explícito).
async function conversationResponse(file: string): Promise<Response> {
  try {
    return json(await readConversation(file));
  } catch {
    return json({ payload: false, llmCalls: 0, withoutPayload: 0, agents: [], turns: [] } satisfies Conversation);
  }
}

/** Resultado de uma chamada ao CLI do hx. */
export interface HxCliResult {
  code: number;
  stdout: string;
  stderr: string;
}

/** Roda o hx com estes argumentos (sem o executável); injetável nos testes. */
export type HxCli = (args: string[]) => Promise<HxCliResult>;

/**
 * Executável do hx: o binário que subiu a API (`HX_EXE`, posto por `hx observatorio serve`) vence;
 * sem ele, do checkout, `bun <raiz>/src/cli.ts`; senão o `hx` do PATH. A ordem importa: na API
 * subida pelo binário compilado, `process.execPath` é o próprio hx, não o bun, e o checkout
 * configurado existir não quer dizer que dá para rodá-lo com esse executável.
 */
export function hxCommand(
  hxRoot: string,
  exists: (p: string) => boolean = existsSync,
  env: Record<string, string | undefined> = process.env,
): string[] {
  if (env.HX_EXE) return [env.HX_EXE];
  const cli = join(hxRoot, "src", "cli.ts");
  if (exists(cli)) return [process.execPath, cli];
  return ["hx"];
}

export function realHxCli(hxRoot: string): HxCli {
  return async (args) => {
    try {
      const proc = Bun.spawn([...hxCommand(hxRoot), ...args], { stdin: "ignore", stdout: "pipe", stderr: "pipe" });
      const [stdout, stderr, code] = await Promise.all([
        new Response(proc.stdout).text(),
        new Response(proc.stderr).text(),
        proc.exited,
      ]);
      return { code, stdout, stderr };
    } catch (e) {
      return { code: -1, stdout: "", stderr: `não consegui rodar o hx: ${String(e)}` };
    }
  };
}

export interface ServerDeps {
  /** CLI do hx para pausar/continuar/apagar runs; padrão: o da raiz `[hx] root`. */
  hxCli?: HxCli;
  /** Leitores injetáveis (fs/proc/cgroup, systemctl, git) da coleta de sessões e da varredura de worktrees. */
  sessions?: SessionDeps;
  ssh?: SshRunner;
  now?: () => number;
  // CLIProxy: tudo injetável para os testes (nenhum teste usa rede ou journalctl reais).
  fetch?: FetchFn;
  env?: Record<string, string | undefined>;
  stateDir?: string;
  journal?: JournalReader;
  /** auth-dir do CLIProxy: lista os nomes dos arquivos (padrão `readdirSync`) e a home que expande `~`. */
  listDir?: DirLister;
  home?: string;
  /** Build que serve a API (`GET /api/version`); padrão: o do checkout deste fonte. */
  build?: BuildId;
  /** Serviços locais (`/api/local`): systemctl/journalctl e o leitor do banco do ai-memory. */
  local?: { exec?: LocalExec; memoria?: MemoriaReader };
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
  // Slot sem efeito: existe por compatibilidade com chamadores que passam `undefined` aqui.
  _semUso?: undefined,
  deps: ServerDeps = {},
): Handler {
  const aggCache = createAggCache();
  // Resumos e linhas do tempo por pasta de run: sem mudança no arquivo, nada é relido; run em
  // andamento é lido só no que cresceu. Sem isto cada consulta da TUI (~2 s) reparseava todos os
  // events.jsonl e a API travava em projetos com centenas de MB de runs.
  const runCache = createRunCache();
  const runSummary = (runDir: string) => runCache.summary(runDir);
  // Projetos do observatorio.toml mais os que o registro central do hx revela (runs headless em
  // qualquer pasta). Recalculado por requisição, com cache pela mtime do índice.
  const env = deps.env ?? process.env;
  // Esquecidos (`project_forgotten`) e ocultos (`ocultos.json`) ficam de fora (ADR-0039 do hx).
  const indexPath = hxRunsIndexPath(env, homedir());
  const hiddenPath = hiddenListPath(env, homedir());
  const stamp = (p: string): string => {
    try {
      const st = statSync(p);
      return `${st.mtimeMs}:${st.size}`;
    } catch {
      return "-";
    }
  };
  const readOr = (p: string): string => {
    try {
      return readFileSync(p, "utf8");
    } catch {
      return "";
    }
  };
  let viewCache: { key: string; view: ProjectsView } | null = null;
  const projectsView = (): ProjectsView => {
    const key = `${stamp(indexPath)}|${stamp(hiddenPath)}`;
    if (viewCache?.key !== key) {
      const view = discoverProjects(readOr(indexPath), config.projects, existsSync, parseHidden(readOr(hiddenPath)));
      viewCache = { key, view };
    }
    return viewCache.view;
  };
  const allProjects = (): ProjectConfig[] => projectsView().visible;
  const ccHome = hxHome(env, homedir());
  const readIndexText = (): string => {
    try {
      return readFileSync(indexPath, "utf8");
    } catch {
      return "";
    }
  };
  const ccSources = () => ({ home: ccHome, indexText: readIndexText(), projects: allProjects(), runSummary });
  const now = deps.now ?? Date.now;
  const hub = createVmHub(config.vms ?? [], deps.ssh ?? realSsh, now);
  const git = deps.sessions?.git ?? realGit;
  // Branch integrada ou não na do checkout principal, por par de shas (a resposta nunca muda).
  const mergedCheck = createMergedCache(git);
  // Mediana de cada etapa nos runs terminados recentes do projeto (o card marca o que fugiu dela).
  const baselineCache = createStepBaselineCache({ git, summary: runSummary });
  // Configurados + descobertos pelo registro central (o mesmo `allProjects` da API): um projeto
  // que só aparece no índice também tem sessões ativas.
  const sessionHub = createSessionHub(allProjects, resolveSessions(config), { ...deps.sessions, git }, now);
  const proxyHub = createProxyHub(config.proxies ?? [], config.vms ?? [], {
    ssh: deps.ssh ?? realSsh,
    fetch: deps.fetch ?? ((input, init) => fetch(input, init)),
    env: deps.env ?? process.env,
    stateDir: deps.stateDir ?? defaultStateDir(),
    journal: deps.journal ?? realJournal,
    now,
    listDir: deps.listDir ?? realListDir,
    home: deps.home ?? homedir(),
  });

  const localCfg = resolveLocal(config);
  const localHub = createLocalHub(localCfg, {
    exec: deps.local?.exec ?? realLocalExec,
    fetch: deps.fetch ?? ((input, init) => fetch(input, init)),
    now,
    memoria: deps.local?.memoria ?? createMemoriaReader(localCfg.aiMemoryDir ?? memoriaDataDir(env), now),
  });

  const hxCli = deps.hxCli ?? realHxCli(resolveHx(config).root);
  // Sem `deps.build` (testes que não a passam), calculada na primeira consulta.
  let build: BuildId | undefined = deps.build;
  const buildOf = (): BuildId => {
    build ??= checkoutBuild(HX_ROOT_FROM_SOURCE);
    return build;
  };

  // --- Gastos (ADR-0040 do hx) ---
  const fetchFn = deps.fetch ?? ((input: string, init?: RequestInit) => fetch(input, init));
  const readText = (p: string): string | null => {
    try {
      return readFileSync(p, "utf8");
    } catch {
      return null;
    }
  };
  /** Falha recente do resumo automático: o GET não repete a chamada ao modelo antes disto. */
  const AUTO_BACKOFF_MS = 5 * 60_000;
  const autoFalhou = new Map<Periodo, number>();
  const periodoDe = (req: Request): Periodo | null => {
    const p = new URL(req.url).searchParams.get("period") ?? "today";
    return isPeriodo(p) ? p : null;
  };
  const sinceDe = (req: Request): SinceRef | null => {
    const v = new URL(req.url).searchParams.get("since") ?? "change";
    return isSinceRef(v) ? v : null;
  };
  const relatorio = (periodo: Periodo, since: SinceRef = "change") =>
    gastosReport({ periodo, since, now: now(), home: ccHome, projects: allProjects(), git, cache: aggCache });
  async function resumoResponse(periodo: Periodo, modo: "auto" | "pedido" | "forcado", since: SinceRef = "change"): Promise<Response> {
    const dados = relatorio(periodo, since);
    const llm = resolveGastosLlm(config.gastos, resolveHx(config).root, env, readText);
    const resDeps = { home: ccHome, fetch: fetchFn, llm, config: resolveResumoConfig(config.gastos), now };
    let r: ResumoResult;
    const falhou = autoFalhou.get(periodo);
    if (modo === "auto" && falhou !== undefined && now() - falhou < AUTO_BACKOFF_MS) {
      const hist = readHistorico(ccHome);
      const ultimo = resumosDe(hist, periodo).at(-1) ?? null;
      r = { resumo: ultimo, motivo: "o último resumo automático falhou; aperte r para tentar de novo", cache: true, memoria: memoriaDe(hist, periodo) };
    } else {
      r = await gerarResumo(dados, resDeps, { auto: modo === "auto", force: modo === "forcado" });
      if (r.motivo !== null) autoFalhou.set(periodo, now());
      else autoFalhou.delete(periodo);
    }
    return json({ dados, modelo: llm.modelos[0] ?? null, ...r });
  }

  /**
   * Ação sobre um run: `pause`/`continue` (POST) ou apagar (DELETE). O hx decide e responde em
   * texto; código 0 → 200, 1 (recusado: não está rodando, vivo sem force…) → 409, uso → 400.
   */
  async function runAction(projectName: string, runId: string, action: "pause" | "continue" | "delete", force: boolean): Promise<Response> {
    const root = allProjects().find((p) => p.name === projectName)?.root;
    if (root === undefined) return fail(404, `projeto não encontrado: ${projectName}`);
    const found = findRunDir(root, runId, git);
    if (found === null || !isDir(found.runDir)) return fail(404, `run não encontrado: ${runId}`);
    // A raiz é o worktree do run (`<wt>/.ai/runs/<id>`): o hx acha a pasta sem ambiguidade.
    const wt = dirname(dirname(dirname(found.runDir)));
    const args =
      action === "delete"
        ? ["runs", "rm", runId, "--root", wt, ...(force ? ["--force"] : [])]
        : [action, runId, "--root", wt];
    const r = await hxCli(args);
    const message = (r.code === 0 ? r.stdout : r.stderr || r.stdout).trim().replace(/^hx: /, "");
    const status = r.code === 0 ? 200 : r.code === 1 ? 409 : r.code === 2 ? 400 : 500;
    return json({ ok: r.code === 0, message }, status);
  }

  /**
   * Ação sobre um projeto: esquecer (DELETE, `hx projects rm <raiz> [--runs] [--force]`) ou mostrar
   * de novo (POST …/show, `hx projects show <raiz>`). O nome vira a raiz aqui: o hx recebe caminho.
   */
  async function projectAction(projectName: string, action: "rm" | "show", runs: boolean, force: boolean): Promise<Response> {
    const { visible, hidden } = projectsView();
    const pool = action === "show" ? [...hidden, ...visible] : [...visible, ...hidden];
    const root = pool.find((p) => p.name === projectName)?.root;
    if (root === undefined) return fail(404, `projeto não encontrado: ${projectName}`);
    const args = action === "show" ? ["projects", "show", root] : ["projects", "rm", root, ...(runs ? ["--runs", ...(force ? ["--force"] : [])] : [])];
    const r = await hxCli(args);
    const message = (r.code === 0 ? r.stdout : r.stderr || r.stdout).trim().replace(/^hx: /, "");
    const status = r.code === 0 ? 200 : r.code === 1 ? 409 : r.code === 2 ? 400 : 500;
    return json({ ok: r.code === 0, message }, status);
  }

  function handle(req: Request): Response | Promise<Response> {
    if (req.method === "POST" || req.method === "DELETE") {
      // Cabeçalho próprio obrigatório: um site aberto no navegador não manda um POST "simples"
      // (sem preflight) que pause ou apague um run; a TUI sempre manda.
      if (req.headers.get(ACTION_HEADER) !== "1") return fail(403, `ação sem o cabeçalho ${ACTION_HEADER}: 1`);
      const pathOnly = req.url.replace(/^[a-z][a-z0-9+.-]*:\/\/[^/?#]*/i, "").split(/[?#]/)[0] ?? "";
      if (req.method === "POST" && pathOnly.replace(/\/$/, "") === "/api/gastos/resumo") {
        const periodo = periodoDe(req);
        if (periodo === null) return fail(400, "period deve ser today, 24h, 7d ou all");
        const since = sinceDe(req);
        if (since === null) return fail(400, "since deve ser change, period, yesterday ou visit");
        return resumoResponse(periodo, new URL(req.url).searchParams.get("force") === "1" ? "forcado" : "pedido", since);
      }
      if (req.method === "POST" && pathOnly.replace(/\/$/, "") === "/api/gastos/visita") {
        // A TUI manda o total de cada período ao sair: é a "última vez que abri" da próxima.
        return req.text().then((txt) => {
          let body: unknown;
          try {
            body = JSON.parse(txt);
          } catch {
            return fail(400, "JSON inválido");
          }
          const totais: Partial<Record<Periodo, number>> = {};
          const src = isRecord(body) && isRecord(body.totais) ? body.totais : {};
          for (const p of PERIODOS) {
            const t = src[p];
            if (typeof t === "number") totais[p] = t;
          }
          saveVisitas(ccHome, totais, now());
          return json({ ok: true });
        });
      }
      const raw = req.url.replace(/^[a-z][a-z0-9+.-]*:\/\/[^/?#]*/i, "").split(/[?#]/)[0] ?? "";
      let p: string[];
      try {
        p = raw.split("/").filter((x) => x.length > 0).map((x) => decodeURIComponent(x));
      } catch {
        return fail(400, "caminho inválido");
      }
      const [api, projects, name, runsSeg, runId, verb, ...more] = p;
      if (api === "api" && projects === "projects" && name !== undefined && runId === undefined) {
        const q = new URL(req.url).searchParams;
        if (req.method === "DELETE" && runsSeg === undefined) return projectAction(name, "rm", q.get("runs") === "1", q.get("force") === "1");
        if (req.method === "POST" && runsSeg === "show") return projectAction(name, "show", false, false);
        if (runsSeg === undefined || runsSeg === "show") return fail(405, "método não permitido");
      }
      if (api !== "api" || projects !== "projects" || runsSeg !== "runs" || name === undefined || runId === undefined || more.length > 0) {
        return fail(404, "rota não encontrada");
      }
      if (runId === "." || runId === ".." || !RUN_ID_RE.test(runId)) return fail(400, "runId inválido");
      if (req.method === "DELETE" && verb === undefined) {
        return runAction(name, runId, "delete", new URL(req.url).searchParams.get("force") === "1");
      }
      if (req.method === "POST" && (verb === "pause" || verb === "continue")) return runAction(name, runId, verb, false);
      return fail(405, "método não permitido");
    }
    if (req.method !== "GET") return fail(405, "método não permitido");
    // Caminho cru: `new URL` normalizaria `.`/`..`/`%2E%2E` e esconderia o runId inválido.
    const rawPath = req.url.replace(/^[a-z][a-z0-9+.-]*:\/\/[^/?#]*/i, "").split(/[?#]/)[0] ?? "";
    const segments = rawPath.split("/").filter((s) => s.length > 0);
    if (segments[0] !== "api") return fail(404, "rota não encontrada");
    // Identidade do build: a TUI troca uma API de outro build que achou na porta (tui/stale.go).
    if (segments[1] === "version" && segments.length === 2) return json({ ...buildOf(), pid: process.pid });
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
      // `?projeto=<nome>`: o painel de um projeto só; ausente = todos (o geral).
      const projeto = new URL(req.url).searchParams.get("projeto");
      const escopo = projeto ? allProjects().filter((p) => p.name === projeto) : allProjects();
      if (projeto && escopo.length === 0) return fail(404, `projeto não encontrado: ${projeto}`);
      return json(computeAggregates(escopo, { dias, now: now(), git, cache: aggCache }));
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
        const runs = listRunStats(allProjects(), { git, cache: aggCache });
        const hoje = computeAggregates(allProjects(), { dias: 1, now: t, git, cache: aggCache }).porDia.at(-1);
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
    if (parts[0] === "api" && parts[1] === "local" && parts.length === 2) {
      // Serviços desta máquina (systemd --user) e a saúde do banco do ai-memory.
      return deferredJson(() => localHub.snapshot());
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
    if (parts[0] === "api" && parts[1] === "gastos") {
      const [, , sub, ...more] = parts;
      if (more.length > 0) return fail(404, "rota não encontrada");
      const periodo = periodoDe(req);
      if (periodo === null) return fail(400, "period deve ser today, 24h, 7d ou all");
      const since = sinceDe(req);
      if (since === null) return fail(400, "since deve ser change, period, yesterday ou visit");
      if (sub === undefined) return json(relatorio(periodo, since));
      if (sub === "resumo") return resumoResponse(periodo, "auto", since);
      if (sub === "resumos") {
        const hist = readHistorico(ccHome);
        return json({ memoria: memoriaDe(hist, periodo), resumos: resumosDe(hist, periodo).reverse() });
      }
      return fail(404, "rota não encontrada");
    }
    if (parts[0] === "api" && parts[1] === "cc-sessions") {
      // ADR-0040 do hx: sessões do Claude Code (statusline/hooks) com os runs do hx que começaram.
      const [, , id, ...more] = parts;
      if (more.length > 0) return fail(404, "rota não encontrada");
      if (id === undefined) return json(listCcSessions(ccSources()));
      const d = ccSessionDetail(ccSources(), id);
      return d === null ? fail(404, `sessão não encontrada: ${id}`) : json(d);
    }
    if (parts[0] === "api" && parts[1] === "runs" && parts[2] === "live" && parts.length === 3) {
      // Tela "ao vivo" da TUI (`V`): os runs em andamento de todos os projetos, do cache de runs.
      const projetos = allProjects();
      const rootOf = new Map(projetos.map((p) => [p.name, p.root]));
      return json(
        liveRuns({
          projects: projetos,
          runs: (name) => listRuns(rootOf.get(name) ?? "", git, runSummary),
          timeline: (name, r) => {
            const found = findRunDir(rootOf.get(name) ?? "", r.runId, git);
            return found === null || !isDir(found.runDir) ? null : runCache.timeline(found.runDir);
          },
          now: now(),
        }),
      );
    }
    if (parts[0] === "api" && parts[1] === "sessions") {
      const [, , sub, ...more] = parts;
      if (more.length > 0 || (sub !== undefined && sub !== "series")) return fail(404, "rota não encontrada");
      return sub === "series" ? deferredJson(() => sessionHub.series()) : deferredJson(() => sessionHub.current());
    }
    const [api, projects, name, runsSeg, runId, eventsSeg, seqSeg, ...rest] = parts;
    if (api !== "api" || projects !== "projects" || rest.length > 0) return fail(404, "rota não encontrada");
    // …/runs/<id>/conversation: a aba "conversa" da TUI; …/runs/<id>/events/<seq>: o payload de um evento.
    const conversation = eventsSeg === "conversation";
    if (conversation && seqSeg !== undefined) return fail(404, "rota não encontrada");
    if (eventsSeg !== undefined && !conversation && (eventsSeg !== "events" || seqSeg === undefined)) return fail(404, "rota não encontrada");
    if (seqSeg !== undefined && runsSeg !== "runs") return fail(404, "rota não encontrada");

    if (name === undefined) {
      if (new URL(req.url).searchParams.get("hidden") === "1") {
        return json(projectsView().hidden.map((p) => ({ name: p.name, root: p.root, runs: countRuns(p.root, git) })));
      }
      return json(allProjects().map((p) => ({ name: p.name, runs: countRuns(p.root, git) })));
    }
    const root = allProjects().find((p) => p.name === name)?.root;
    if (root === undefined) return fail(404, `projeto não encontrado: ${name}`);
    if (runsSeg === undefined) return fail(404, "rota não encontrada");
    if (runsSeg !== "runs") return fail(404, "rota não encontrada");
    if (runId === undefined) return json(listRuns(root, git, runSummary, mergedCheck));

    if (runId === "." || runId === ".." || !RUN_ID_RE.test(runId)) return fail(400, "runId inválido");
    // O run pode estar na raiz ou em qualquer worktree do projeto.
    const found = findRunDir(root, runId, git);
    if (found === null || !isDir(found.runDir)) return fail(404, `run não encontrado: ${runId}`);
    const runDir = found.runDir;
    if (conversation) return conversationResponse(join(runDir, "events.jsonl"));
    if (seqSeg !== undefined) {
      if (!/^[0-9]+$/.test(seqSeg)) return fail(404, `evento não encontrado: ${seqSeg}`);
      const full = new URL(req.url).searchParams.get("full") === "1";
      return eventResponse(join(runDir, "events.jsonl"), Number(seqSeg), full);
    }
    const summary = withWorktree(runCache.summary(runDir), found.worktree, found.branch);
    const timeline = runCache.timeline(runDir);
    const baselines = baselineCache.forRun(root, runId);
    return json({
      summary,
      timeline,
      // Aba "etapas" da TUI: um card por fase (ou por delegação, num run agêntico).
      // `baseline`: a mediana da etapa nos runs terminados recentes do projeto (sem este); null sem amostra.
      steps: runCache
        .steps(runDir, {
          running: summary.outcome === "running",
          currentPhase: summary.stage?.stage ?? null,
        })
        .map((s) => ({ ...s, baseline: baselines[s.name] ?? null })),
      // Aba "critérios" da TUI: um item por critério da revisão (hx ADR-0043); null sem ledger.
      criteria: runCache.criteria(runDir),
      // Chamada ao modelo em curso (`llm_start` sem resposta): espera longa não parece travamento.
      inFlight: inFlightOf(summary, timeline),
      ccSession: readCcSessionBlock(runDir, ccHome),
    });
  }

  return { fetch: handle };
}

export function startServer(config: Config, deps: ServerDeps = {}): Bun.Server<undefined> {
  // Identidade fixada ao subir: o código carregado agora, mesmo que o HEAD do checkout ande depois.
  const handler = createServer(config, undefined, { ...deps, build: deps.build ?? checkoutBuild(HX_ROOT_FROM_SOURCE) });
  // Receptor OTLP do Claude Code (porta própria, só localhost). Porta ocupada não derruba a API.
  let receiver: Bun.Server<undefined> | null = null;
  try {
    receiver = startReceiver(config.otel?.port ?? DEFAULT_OTEL_PORT, { home: hxHome(process.env, homedir()) });
  } catch (e) {
    console.warn(`aviso: receptor OTel não subiu (${String(e)})`);
  }
  // Só na própria máquina: a API pausa e apaga runs (ações pelo CLI do hx).
  const server = Bun.serve({ hostname: "127.0.0.1", port: config.port, fetch: (req) => handler.fetch(req) });
  const stop = server.stop.bind(server);
  server.stop = async (force?: boolean) => {
    await receiver?.stop(true);
    await stop(force);
  };
  return server;
}

if (import.meta.main) {
  const config = loadConfig(process.argv[2] ?? "observatorio.toml");
  for (const w of config.warnings ?? []) console.warn(`aviso: ${w}`);
  const server = startServer(config);
  console.log(`observatório em http://localhost:${server.port}`);
}
