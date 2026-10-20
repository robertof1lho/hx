// Gerador das fixtures `tui/testdata/painel-*.json` (painel btop da TUI, F5b).
//
// Os JSON saem do SERVIDOR REAL: `createServer` (src/server.ts) com dependências injetadas
// (ssh, fetch, journal, relógio e sistema de arquivos em memória) servindo as fixtures de
// `test/fixtures/` — exatamente como `test/vms.test.ts`, `test/proxy.test.ts` e
// `test/sessions.test.ts` montam o servidor. Nada é editado à mão; nenhuma rede, ssh,
// journalctl ou /proc reais são tocados.
//
// Como regenerar (o relógio é injetado, a saída é determinística):
//   bun tui/testdata/gen/gen-painel.ts
// ou, onde só `bun test` é permitido:
//   PAINEL_UPDATE=1 bun test tui/testdata/gen/gen-painel.test.ts   (ou apague os painel-*.json e rode o teste)
// Sem isso, esse teste apenas confere que os arquivos versionados batem com o que o servidor gera.
//
// Variações (a partir das MESMAS fixtures):
//  - VMs: `planner` (ok), `vm-degradada` (sonda HTTP 500), `vm-inacessivel` (Connection refused) e
//    `vm-auth` (Permission denied) — só muda o que o ssh injetado responde por host.
//  - Séries de VM: 12 coletas com relógio injetado (+11 s); entre elas os contadores brutos de CPU,
//    rede e MemAvailable do probe da fixture avançam por uma regra fixa (como `advanced` em vms.test.ts).
//  - Proxies: `local` (com chave injetada, gerência = auth-files/usage-queue das fixtures) e `planner`
//    (proxy de VM: sem chave por contrato → estado "sem chave").
//  - Sessões: sessões Claude das fixtures + 1 run hx com cgroup (fixtures cgroup-exemplo), em um
//    sistema de arquivos em memória; 12 coletas com relógio injetado (+10 s), contadores de /proc e
//    cgroup avançando por regra fixa.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Config } from "../../../src/config.ts";
import { createServer, type Handler } from "../../../src/server.ts";
import type { SessionDeps, SessionFs } from "../../../src/sessions/types.ts";
import type { JournalReader } from "../../../src/proxy/hub.ts";
import type { SshRunner } from "../../../src/vms/types.ts";

const ROOT = join(import.meta.dir, "..", "..", "..");
const FIX = join(ROOT, "test", "fixtures");
const read = (...p: string[]): string => readFileSync(join(FIX, ...p), "utf8");

// ---------- VMs ----------
const PROBE = read("vm", "planner-probe.txt");
const PS = read("vm", "docker-ps-langfuse.jsonl");
const STATS = read("vm", "docker-stats-langfuse.jsonl");
const JOURNAL = read("proxy", "cliproxy-local-journal.txt");
const AUTH = read("proxy", "auth-files.json");
const QUEUE = read("proxy", "usage-queue.json");

const VM_PROJECTS = [
  { name: "os-study-planner", service: "os-study-planner", dir: "~/os-study-planner", health: "http://127.0.0.1:3001/" },
  { name: "cliproxy", service: "cliproxy", dir: "~/cliproxy" },
];
const VM_NAMES = ["planner", "vm-degradada", "vm-inacessivel", "vm-auth"] as const;
const AMOSTRAS = 12;

const withHealth = (probe: string, code: string): string => `${probe}### health os-study-planner\n${code}\n`;

// Probe da fixture (com contêineres langfuse) no n-ésimo instante: contadores brutos avançam.
function probeN(n: number): string {
  return PROBE.replace("### containers\n", `### containers\n${PS}\n### container-stats\n${STATS}\n`)
    .replace("cpu  43596 5922 23016 21838021 16631 0 462 85544 0 0", `cpu  ${43596 + n * 700 * (1 + (n % 4))} 5922 23016 ${21838021 + n * 9000} 16631 0 462 85544 0 0`)
    .replace("602422008  334549", `${602422008 + n * 8_000_000 + n * n * 150_000}  334549`)
    .replace("315886904  448606", `${315886904 + n * 3_000_000 + n * n * 60_000}  448606`)
    .replace("MemAvailable:     493844 kB", `MemAvailable:     ${493844 + ((n * 7) % 5) * 2000 - n * 500} kB`);
}

function vmSsh(counter: { n: number }): SshRunner {
  return async (host, script) => {
    if (script.includes("### proxy-journal")) {
      // Proxy de VM: journal calmo (2 gerações 200, como em test/proxy.test.ts) → só "sem chave" no estado.
      const calm = [1, 2]
        .map((i) => `2026-10-05T16:52:0${i}-03:00 h p[1]: [x] [id] [info ] [gin_logger.go:103] 200 |  1s | 127.0.0.1 | POST    "/v1/messages"`)
        .join("\n");
      return { code: 0, stdout: `### proxy-journal cliproxy\n${calm}\n`, stderr: "" };
    }
    switch (host) {
      case "planner":
        return { code: 0, stdout: withHealth(probeN(counter.n), "200"), stderr: "" };
      case "vm-degradada":
        return { code: 0, stdout: withHealth(probeN(counter.n), "500"), stderr: "" };
      case "vm-auth":
        return { code: 255, stdout: "", stderr: "ubuntu@x: Permission denied (publickey)." };
      default:
        return { code: 255, stdout: "", stderr: "ssh: connect to host x port 22: Connection refused" };
    }
  };
}

async function get(app: Handler, path: string): Promise<string> {
  const res = await app.fetch(new Request(`http://localhost${path}`));
  if (res.status !== 200) throw new Error(`${path}: status ${res.status}`);
  const text = await res.text();
  return `${JSON.stringify(JSON.parse(text) as unknown, null, 2)}\n`;
}

type Saida = Record<string, string>;

async function gerarVms(out: Saida): Promise<void> {
  const counter = { n: 0 };
  let clock = Date.parse("2026-10-05T20:00:00Z");
  const config: Config = {
    port: 0,
    projects: [],
    vms: VM_NAMES.map((name) => ({ name, ssh: name, projects: VM_PROJECTS })),
  };
  const app = createServer(config, undefined, { ssh: vmSsh(counter), now: () => clock });
  for (let n = 0; n < AMOSTRAS; n++) {
    counter.n = n;
    clock = Date.parse("2026-10-05T20:00:00Z") + n * 11_000;
    if (n < AMOSTRAS - 1) await get(app, "/api/vms");
  }
  // Última coleta: lista, detalhe e séries compartilham o cache de 10 s.
  out["painel-vms.json"] = await get(app, "/api/vms");
  for (const name of VM_NAMES) {
    out[`painel-vm-${name}.json`] = await get(app, `/api/vms/${name}`);
    out[`painel-vm-${name}-series.json`] = await get(app, `/api/vms/${name}/series`);
  }
}

// ---------- Proxies ----------
const KEY = "chave-de-teste-painel";
const NOW_PROXY = Date.parse("2026-10-05T16:53:00-03:00");

async function gerarProxies(out: Saida): Promise<void> {
  const stateDir = mkdtempSync(join(tmpdir(), "obs-painel-proxy-"));
  try {
    const json = (body: string): Response => new Response(body, { status: 200, headers: { "content-type": "application/json" } });
    const fetchFake = async (input: string): Promise<Response> => {
      if (input.includes("/auth-files")) return json(AUTH);
      if (input.includes("/usage-queue")) return json(QUEUE);
      return json('{"data":[]}');
    };
    const journal: JournalReader = async () => JOURNAL;
    const config: Config = {
      port: 0,
      projects: [],
      vms: [{ name: "planner", ssh: "planner", projects: [] }],
      proxies: [
        { name: "local", url: "http://127.0.0.1:8317", journal: { scope: "user", unit: "cliproxy" }, keyEnv: "CLIPROXY_MANAGEMENT_KEY", usageQueue: true },
        { name: "planner", vm: "planner", journal: { scope: "system", unit: "cliproxy" }, usageQueue: false },
      ],
    };
    const app = createServer(config, undefined, {
      fetch: fetchFake,
      env: { CLIPROXY_MANAGEMENT_KEY: KEY },
      stateDir,
      journal,
      ssh: vmSsh({ n: 0 }),
      now: () => NOW_PROXY,
    });
    out["painel-proxies.json"] = await get(app, "/api/proxies");
    for (const name of ["local", "planner"]) {
      out[`painel-proxy-${name}.json`] = await get(app, `/api/proxies/${name}`);
      out[`painel-proxy-${name}-series.json`] = await get(app, `/api/proxies/${name}/series`);
    }
  } finally {
    rmSync(stateDir, { recursive: true, force: true });
  }
}

// ---------- Sessões ----------
const SESS = (f: string): string => read("sessoes", f);
const CG = (f: string): string => read("sessoes", "cgroup-exemplo", f);
const enc = new TextEncoder();

// Sistema de arquivos em memória (mesma forma do MemFs de test/sessions.test.ts).
class MemFs implements SessionFs {
  files = new Map<string, string>();
  mtimes = new Map<string, number>();
  links = new Map<string, string>();
  set(path: string, content: string, mtimeMs = 0): void {
    this.files.set(path, content);
    this.mtimes.set(path, mtimeMs);
  }
  readText(path: string): string | null {
    return this.files.get(path) ?? null;
  }
  readFrom(path: string, offset: number): Uint8Array | null {
    const c = this.files.get(path);
    return c === undefined ? null : enc.encode(c).subarray(offset);
  }
  readLink(path: string): string | null {
    return this.links.get(path) ?? null;
  }
  listDir(path: string): string[] | null {
    const prefix = `${path.replace(/\/$/, "")}/`;
    const names = new Set<string>();
    for (const k of [...this.files.keys(), ...this.links.keys()]) {
      if (k.startsWith(prefix)) names.add(k.slice(prefix.length).split("/")[0] ?? "");
    }
    return names.size === 0 ? null : [...names];
  }
  stat(path: string): { size: number; mtimeMs: number; isDir: boolean } | null {
    const c = this.files.get(path);
    if (c !== undefined) return { size: enc.encode(c).length, mtimeMs: this.mtimes.get(path) ?? 0, isDir: false };
    return this.listDir(path) === null ? null : { size: 0, mtimeMs: 0, isDir: true };
  }
}

interface ProcSpec {
  pid: number;
  comm: string;
  cmdline: string;
  cwd: string;
  rssKb: number;
  u: number;
  s: number;
  children?: number[];
}

function addProc(fs: MemFs, o: ProcSpec): void {
  fs.set(`/proc/${o.pid}/comm`, `${o.comm}\n`);
  fs.set(`/proc/${o.pid}/cmdline`, o.cmdline);
  fs.links.set(`/proc/${o.pid}/cwd`, o.cwd);
  fs.set(`/proc/${o.pid}/status`, `Name:\t${o.comm}\nVmHWM:\t${o.rssKb + 1000} kB\nVmRSS:\t${o.rssKb} kB\n`);
  fs.set(`/proc/${o.pid}/stat`, `${o.pid} (${o.comm}) S 1 1 1 0 -1 0 0 0 0 0 ${o.u} ${o.s} 0 0 20 0 1 0 0`);
  fs.set(`/proc/${o.pid}/task/${o.pid}/children`, (o.children ?? []).map((c) => `${c} `).join(""));
}

async function gerarSessoes(out: Saida): Promise<void> {
  const AUTO = SESS("claude-auto.jsonl");
  const LLM19 = SESS("claude-llm19.jsonl");
  const AUTO_LAST = Date.parse("2026-10-05T20:44:50.318Z");
  const LLM19_LAST = Date.parse("2026-10-05T20:45:02.089Z");
  // cwd das fixtures: só casa o processo com a sessão; não sai na API.
  const cwdDe = (jsonl: string): string => {
    for (const l of jsonl.split("\n")) {
      if (l.trim() === "") continue;
      const cwd = (JSON.parse(l) as { cwd?: string }).cwd;
      if (typeof cwd === "string") return cwd;
    }
    throw new Error("fixture sem cwd");
  };
  const AUTO_CWD = cwdDe(AUTO);
  const LLM19_CWD = cwdDe(LLM19);
  const AUTO_ID = "47437637-5261-4018-b716-db5d9a5f6bda";
  const LLM19_ID = "e2d6f874-b636-491a-885c-02003aeaa111";

  const t0 = LLM19_LAST + 20_000;
  const PROJ = "/mem/obs";
  const UNIT = "hx-run-379931-18bef20f.scope";
  const CGPATH = `/user.slice/user-1000.slice/user@1000.service/app.slice/${UNIT}`;
  const hxEvents = [
    { ts: t0 / 1000 - 700, kind: "agentic_run_start", task: "# Painel btop\n\ncorpo" },
    { ts: t0 / 1000 - 699, kind: "resources_admitted", unit: UNIT, cgroup: true },
    { ts: t0 / 1000 - 698, kind: "run_named", name: "painel btop curto", source: "model" },
    { ts: t0 / 1000 - 600, kind: "llm_call", model: "claude-opus-5-5", inTokens: 2000, outTokens: 200, usd: 0.25 },
    // trilho I✓V✗C✓ e etapa ▶ validate (validator) na caixa de sessões
    { ts: t0 / 1000 - 500, kind: "phase_done", phase: "implement", ok: true, next: "validate" },
    { ts: t0 / 1000 - 400, kind: "phase_done", phase: "validate", ok: false, next: "correct" },
    { ts: t0 / 1000 - 300, kind: "phase_done", phase: "correct", ok: true, next: "validate" },
    { ts: t0 / 1000 - 200, kind: "agent_start", agent: "validator" },
    { ts: t0 / 1000 - 60, kind: "llm_call", agent: "validator", model: "claude-sonnet-5", inTokens: 1000, outTokens: 100, usd: 0.5 },
  ]
    .map((e) => JSON.stringify(e))
    .join("\n");

  const fs = new MemFs();
  const deps: SessionDeps = { fs, exec: () => `${CGPATH}\n`, git: () => null };
  let clock = t0;
  const config: Config = { port: 0, projects: [{ name: "obs", root: PROJ }], sessions: { claude_projects_dir: "/claude" } };
  const app = createServer(config, undefined, { now: () => clock, sessions: deps });

  const estado = (n: number): void => {
    clock = t0 + n * 10_000;
    fs.set(`/claude/auto/${AUTO_ID}.jsonl`, AUTO, AUTO_LAST);
    fs.set(`/claude/llm19/${LLM19_ID}.jsonl`, LLM19, LLM19_LAST);
    fs.set(`${PROJ}/.ai/runs/R1/events.jsonl`, `${hxEvents}\n`, clock);
    fs.set("/proc/stat", `cpu  ${1000 + n * 300} 0 0 ${8000 + n * 700} 0 0 0 0 0 0\ncpu0 1 0 0 1 0 0 0 0 0 0\ncpu1 1 0 0 1 0 0 0 0 0 0\nintr 1\n`);
    fs.set("/proc/meminfo", `MemTotal:       16000000 kB\nMemFree: 100 kB\nMemAvailable:    ${4_000_000 - n * 20_000} kB\n`);
    fs.set("/proc/loadavg", `${(0.5 + n * 0.02).toFixed(2)} 0.40 0.30 1/500 12345\n`);
    addProc(fs, { pid: 100, comm: "claude", cmdline: "claude\0--resume\0", cwd: AUTO_CWD, rssKb: 100_000 + n * 500, u: 1000 + n * 400, s: 500 + n * 100, children: [200] });
    addProc(fs, { pid: 200, comm: "bash", cmdline: "bash\0", cwd: AUTO_CWD, rssKb: 50_000, u: 100 + n * 60, s: 50 + n * 20 });
    addProc(fs, { pid: 110, comm: "claude", cmdline: "claude\0--resume\0", cwd: LLM19_CWD, rssKb: 120_000 + n * 300, u: 800 + n * 250, s: 300 + n * 80 });
    const dir = `/sys/fs/cgroup${CGPATH}`;
    fs.set(`${dir}/memory.current`, CG("memory.current"));
    fs.set(`${dir}/memory.peak`, CG("memory.peak"));
    fs.set(`${dir}/memory.max`, CG("memory.max"));
    fs.set(`${dir}/pids.current`, CG("pids.current"));
    fs.set(`${dir}/cpu.stat`, CG("cpu.stat").replace("usage_usec 505807613", `usage_usec ${505_807_613 + n * 3_000_000}`));
  };

  for (let n = 0; n < AMOSTRAS - 1; n++) {
    estado(n);
    await get(app, "/api/sessions");
  }
  estado(AMOSTRAS - 1);
  out["painel-sessions.json"] = await get(app, "/api/sessions");
  out["painel-sessions-series.json"] = await get(app, "/api/sessions/series");
}

// ---------- Serviços locais ----------
// `systemctl --user show` na forma real; o shim antigo ativo junto do hx-shim (⚠ legado), o
// timer de manutenção ausente (não instalado) e o ai-memory com a sonda sem resposta.
function localShow(n: number): string {
  const bloco = (id: string, extra: string): string =>
    `Id=${id}\nLoadState=loaded\nActiveState=active\nSubState=running\nActiveEnterTimestamp=Mon 2026-10-19 16:54:12 UTC\nMainPID=42\nNRestarts=0\n${extra}`;
  return [
    bloco("cliproxy.service", `MemoryCurrent=70254592\nCPUUsageNSec=${3_000_000_000 + n * 500_000_000}\n`),
    bloco("hx-shim.service", `MemoryCurrent=31457280\nCPUUsageNSec=${1_000_000_000 + n * 200_000_000}\n`),
    bloco("shim.service", "MemoryCurrent=7135232\nCPUUsageNSec=5286480000\n"),
    bloco("ai-memory.service", `MemoryCurrent=192585728\nCPUUsageNSec=${62_000_000_000 + n * 1_000_000_000}\n`),
    "Id=hx-memoria.timer\nLoadState=not-found\nActiveState=inactive\nSubState=dead\nActiveEnterTimestamp=\n",
  ].join("\n");
}

async function gerarLocal(out: Saida): Promise<void> {
  let n = 0;
  let clock = Date.parse("2026-10-19T20:00:00Z");
  const app = createServer({ port: 0, projects: [] }, undefined, {
    now: () => clock,
    fetch: async (url: string) => {
      if (url.includes("49374")) throw new Error("connection refused");
      return new Response("", { status: 401 });
    },
    local: {
      exec: async (argv) => {
        if (argv[0] === "systemctl") return { code: 0, stdout: localShow(n) };
        const unit = argv[argv.indexOf("-u") + 1] ?? "";
        return { code: 0, stdout: `2026-10-19T16:54:12-03:00 notebook ${unit}[42]: iniciado\n2026-10-19T16:55:00-03:00 notebook ${unit}[42]: ok\n` };
      },
      // Saúde do banco fixa (a leitura real tem teste próprio em test/local.test.ts).
      memoria: () => ({
        dbBytes: 187_695_104,
        walBytes: 74_448_896,
        observacoes: 111_928,
        postToolUsePct: 90.2,
        alerta: true,
        motivos: ["WAL acima de 50 MB", "post-tool-use acima de 50% do volume"],
      }),
    },
  });
  await get(app, "/api/local");
  n = 1;
  clock += 10_000;
  out["painel-local.json"] = await get(app, "/api/local");
}

/** Gera todos os arquivos `painel-*.json` (nome → conteúdo) sem gravar nada. */
export async function gerarPainel(): Promise<Saida> {
  const out: Saida = {};
  await gerarVms(out);
  await gerarProxies(out);
  await gerarSessoes(out);
  await gerarLocal(out);
  return out;
}

export const TESTDATA = join(dirname(import.meta.path), "..");

if (import.meta.main) {
  const out = await gerarPainel();
  mkdirSync(TESTDATA, { recursive: true });
  for (const [nome, conteudo] of Object.entries(out)) writeFileSync(join(TESTDATA, nome), conteudo);
  console.log(`${Object.keys(out).length} arquivos gravados em tui/testdata/`);
}
