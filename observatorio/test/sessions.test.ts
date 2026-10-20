// F5d: coleta de sessões ativas. Todo acesso a arquivos, /proc, /sys, systemctl e git é injetado
// (sistema de arquivos em memória); nenhum teste toca `~/.claude`, `/proc`, `/sys` reais.
import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { createClaudeCollector } from "../src/sessions/claude.ts";
import { createSessionHub } from "../src/sessions/hub.ts";
import { usdDe } from "../src/sessions/precos.ts";
import type { SessionDeps, SessionFs, SessionsResponse } from "../src/sessions/types.ts";
import { createServer } from "../src/server.ts";
import type { Config } from "../src/config.ts";

const FIX = join(import.meta.dir, "fixtures", "sessoes");
const AUTO = readFileSync(join(FIX, "claude-auto.jsonl"), "utf8");
const LLM19 = readFileSync(join(FIX, "claude-llm19.jsonl"), "utf8");
const CG = (name: string): string => readFileSync(join(FIX, "cgroup-exemplo", name), "utf8");

const AUTO_ID = "47437637-5261-4018-b716-db5d9a5f6bda";
const LLM19_ID = "e2d6f874-b636-491a-885c-02003aeaa111";
const AUTO_CWD = "/home/robertof1lho/Documents/hrnx/hx/.claude/worktrees/auto";
const LLM19_CWD = "/home/robertof1lho/Documents/hrnx/hx/.claude/worktrees/llm19";
const AUTO_LAST = Date.parse("2026-10-05T20:44:50.318Z");
const LLM19_LAST = Date.parse("2026-10-05T20:45:02.089Z");
const enc = new TextEncoder();

// ---------- sistema de arquivos em memória ----------
class MemFs implements SessionFs {
  files = new Map<string, string>();
  mtimes = new Map<string, number>();
  links = new Map<string, string>();
  bytesRead = 0;
  readFromCalls = 0;

  set(path: string, content: string, mtimeMs = 0): void {
    this.files.set(path, content);
    this.mtimes.set(path, mtimeMs);
  }
  readText(path: string): string | null {
    return this.files.get(path) ?? null;
  }
  readFrom(path: string, offset: number): Uint8Array | null {
    const c = this.files.get(path);
    if (c === undefined) return null;
    const bytes = enc.encode(c).subarray(offset);
    this.readFromCalls++;
    this.bytesRead += bytes.length;
    return bytes;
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

const NO_GIT = (): null => null;

function procStat(pid: number, comm: string, utime: number, stime: number): string {
  return `${pid} (${comm}) S 1 1 1 0 -1 0 0 0 0 0 ${utime} ${stime} 0 0 20 0 1 0 0`;
}

function addProc(fs: MemFs, pid: number, o: { comm: string; cmdline: string; cwd: string; rssKb: number; u: number; s: number; children?: number[] }): void {
  fs.set(`/proc/${pid}/comm`, `${o.comm}\n`);
  fs.set(`/proc/${pid}/cmdline`, o.cmdline);
  fs.links.set(`/proc/${pid}/cwd`, o.cwd);
  fs.set(`/proc/${pid}/status`, `Name:\t${o.comm}\nVmHWM:\t${o.rssKb + 1000} kB\nVmRSS:\t${o.rssKb} kB\n`);
  fs.set(`/proc/${pid}/stat`, procStat(pid, o.comm, o.u, o.s));
  fs.set(`/proc/${pid}/task/${pid}/children`, (o.children ?? []).map((c) => `${c} `).join(""));
}

function machineFiles(fs: MemFs, busy: number, idle: number): void {
  fs.set(
    "/proc/stat",
    `cpu  ${busy} 0 0 ${idle} 0 0 0 0 0 0\ncpu0 1 0 0 1 0 0 0 0 0 0\ncpu1 1 0 0 1 0 0 0 0 0 0\nintr 1\n`,
  );
  fs.set("/proc/meminfo", "MemTotal:       16000000 kB\nMemFree: 100 kB\nMemAvailable:    4000000 kB\n");
  fs.set("/proc/loadavg", "0.52 0.40 0.30 1/500 12345\n");
}

function claudeSession(fs: MemFs, slug: string, id: string, content: string, mtime: number): string {
  const path = `/claude/${slug}/${id}.jsonl`;
  fs.set(path, content, mtime);
  return path;
}

function makeEnv(): { fs: MemFs; deps: SessionDeps } {
  const fs = new MemFs();
  return { fs, deps: { fs, exec: () => null, git: NO_GIT } };
}

const SETTINGS = { claudeProjectsDir: "/claude", activeWindowS: 300, includeClaude: true };

async function collectAt(deps: SessionDeps, nowMs: number, projects = [] as { name: string; root: string }[]): Promise<SessionsResponse> {
  return createSessionHub(projects, SETTINGS, deps, () => nowMs).current();
}

// ---------- critério 1 ----------
describe("sessões Claude das fixtures", () => {
  test("tokens por tipo, modelo, cwd, branch e usdEquivalente exatos", async () => {
    const { fs, deps } = makeEnv();
    claudeSession(fs, "auto", AUTO_ID, AUTO, AUTO_LAST);
    const res = await collectAt(deps, Date.parse("2026-10-05T20:46:00Z"));
    expect(res.sessoes.length).toBe(1);
    const s = res.sessoes[0];
    if (s === undefined || s.tipo !== "claude") throw new Error("esperava sessão claude");
    expect(s.id).toBe(AUTO_ID);
    expect(s.tokens).toEqual({ entrada: 234, saida: 161746, cacheLeitura: 16410559, cacheCriacao: 427401 });
    expect(s.modelos).toEqual(["claude-opus-5-5"]);
    expect(s.branch).toBe("feat/modo-auto-aprovacao");
    expect(s.worktree).toBe("auto");
    expect(s.titulo).toBe("auto");
    expect(s.inicio).toBe("2026-10-05T20:32:13.082Z");
    expect(s.ultimaAtividade).toBe("2026-10-05T20:44:50.318Z");
    // (234*4 + 161746*20 + 16410559*0.2 + 427401*5) / 1e6, feito à mão (preços do Opus 5.5 no hx)
    expect(s.usdEquivalente).toBeCloseTo(8.6549728, 6);
  });

  test("llm19: 108 respostas somadas", async () => {
    const { fs, deps } = makeEnv();
    claudeSession(fs, "llm19", "llm19", LLM19, LLM19_LAST);
    const res = await collectAt(deps, Date.parse("2026-10-05T20:46:00Z"));
    expect(res.sessoes[0]?.tokens).toEqual({ entrada: 216, saida: 61321, cacheLeitura: 8869109, cacheCriacao: 213277 });
  });

  test("ativa/inativa pela janela de 300 s com relógio injetável", async () => {
    const { fs, deps } = makeEnv();
    claudeSession(fs, "auto", AUTO_ID, AUTO, AUTO_LAST);
    claudeSession(fs, "llm19", LLM19_ID, LLM19, LLM19_LAST);
    // auto: última linha há 305 s (inativa); llm19: há 293 s (ativa)
    const t = AUTO_LAST + 305_000;
    const res = await collectAt(deps, t);
    expect(res.sessoes.map((s) => s.id)).toEqual([LLM19_ID]);
    // as duas ativas, mais recente primeiro (llm19 tem a última linha mais nova)
    const both = await collectAt(deps, AUTO_LAST + 10_000);
    expect(both.sessoes.map((s) => s.id)).toEqual([LLM19_ID, AUTO_ID]);
    // nenhuma ativa
    const none = await collectAt(deps, LLM19_LAST + 301_000);
    expect(none.sessoes).toEqual([]);
    expect(none.total.ativas).toBe(0);
  });

  test("tokensPorMin = tokens dos últimos 5 min ÷ 5", async () => {
    const { fs, deps } = makeEnv();
    claudeSession(fs, "auto", AUTO_ID, AUTO, AUTO_LAST);
    const now = AUTO_LAST + 30_000;
    let soma = 0;
    for (const l of AUTO.split("\n")) {
      if (l.trim() === "") continue;
      const o = JSON.parse(l) as { timestamp?: string; message?: { usage?: Record<string, number> } };
      const u = o.message?.usage;
      if (u === undefined || o.timestamp === undefined) continue;
      if (Date.parse(o.timestamp) > now - 300_000) {
        soma += (u.input_tokens ?? 0) + (u.output_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0);
      }
    }
    expect(soma).toBeGreaterThan(0);
    const res = await collectAt(deps, now);
    expect(res.sessoes[0]?.tokensPorMin).toBeCloseTo(soma / 5, 6);
  });

  test("deduplica linhas com o mesmo message.id + requestId", async () => {
    const { fs, deps } = makeEnv();
    const line = (extra: string): string =>
      JSON.stringify({
        timestamp: "2026-10-05T20:00:00.000Z",
        sessionId: "dup",
        cwd: "/w/x",
        requestId: "req1",
        message: { id: "msg1", model: "claude-sonnet-5", usage: { input_tokens: 10, output_tokens: 5 } },
        extra,
      });
    claudeSession(fs, "x", "dup", `${line("a")}\n${line("b")}\n`, Date.parse("2026-10-05T20:00:00Z"));
    const res = await collectAt(deps, Date.parse("2026-10-05T20:01:00Z"));
    expect(res.sessoes[0]?.tokens).toEqual({ entrada: 10, saida: 5, cacheLeitura: 0, cacheCriacao: 0 });
  });

  test("modelo desconhecido => usdEquivalente null; preços conhecidos", async () => {
    expect(usdDe("modelo-x", { entrada: 1, saida: 1, cacheLeitura: 1, cacheCriacao: 1 })).toBeNull();
    expect(usdDe("claude-haiku-4-5-20251001", { entrada: 1_000_000, saida: 1_000_000, cacheLeitura: 0, cacheCriacao: 0 })).toBe(6);
    expect(usdDe("claude-sonnet-4-5", { entrada: 1_000_000, saida: 0, cacheLeitura: 0, cacheCriacao: 0 })).toBe(3);
    const { fs, deps } = makeEnv();
    const l = JSON.stringify({
      timestamp: "2026-10-05T20:00:00.000Z",
      sessionId: "u",
      cwd: "/w/u",
      message: { model: "modelo-x", usage: { input_tokens: 1, output_tokens: 1 } },
    });
    claudeSession(fs, "u", "u", `${l}\n`, Date.parse("2026-10-05T20:00:00Z"));
    const res = await collectAt(deps, Date.parse("2026-10-05T20:01:00Z"));
    const s = res.sessoes[0];
    expect(s?.tipo === "claude" ? s.usdEquivalente : "x").toBeNull();
    expect(s?.tipo === "claude" ? s.modelosSemPreco : "x").toEqual(["modelo-x"]);
  });

  test("<synthetic> e modelo sem preço não anulam o total; sem preço ficam em modelosSemPreco", async () => {
    const SYNTH = readFileSync(join(FIX, "claude-auto-synthetic.jsonl"), "utf8");
    const unknown = JSON.stringify({
      timestamp: "2026-10-05T20:44:52.000Z",
      sessionId: AUTO_ID,
      message: { id: "m-x", model: "modelo-x", usage: { input_tokens: 5, output_tokens: 5 } },
      requestId: "r-x",
    });
    const { fs, deps } = makeEnv();
    claudeSession(fs, "auto", AUTO_ID, `${AUTO}${SYNTH}${unknown}\n`, AUTO_LAST);
    const res = await collectAt(deps, Date.parse("2026-10-05T20:46:00Z"));
    const s = res.sessoes[0];
    if (s === undefined || s.tipo !== "claude") throw new Error("esperava sessão claude");
    expect(s.modelos).toEqual(["<synthetic>", "claude-opus-5-5", "modelo-x"]);
    expect(s.usdEquivalente).toBeGreaterThan(0);
    expect(s.usdEquivalente).toBeCloseTo(8.6549728, 6);
    expect(s.modelosSemPreco).toEqual(["modelo-x"]);
    expect(res.total.usd).toBeCloseTo(8.6549728, 6);
  });

  test("só <synthetic> => usdEquivalente null e modelosSemPreco vazio", async () => {
    const SYNTH = readFileSync(join(FIX, "claude-auto-synthetic.jsonl"), "utf8");
    const { fs, deps } = makeEnv();
    claudeSession(fs, "auto", AUTO_ID, SYNTH, Date.parse("2026-10-05T20:44:51Z"));
    const res = await collectAt(deps, Date.parse("2026-10-05T20:46:00Z"));
    const s = res.sessoes[0];
    if (s === undefined || s.tipo !== "claude") throw new Error("esperava sessão claude");
    expect(s.usdEquivalente).toBeNull();
    expect(s.modelosSemPreco).toEqual([]);
  });

  test("duracaoS conta só o trecho ativo atual (gap > 30 min reinicia); inicioSessao = primeira linha", async () => {
    const linha = (ts: string): string =>
      `${JSON.stringify({ timestamp: ts, sessionId: "g", cwd: "/w/g", message: { id: `m${ts}`, model: "claude-opus-5-5", usage: { input_tokens: 1, output_tokens: 1 } }, requestId: `r${ts}` })}\n`;
    const content =
      linha("2026-10-01T10:00:00.000Z") +
      linha("2026-10-01T10:10:00.000Z") + // 10 min: mesmo trecho
      linha("2026-10-05T12:10:00.000Z") + // dias depois: reinicia
      linha("2026-10-05T12:20:00.000Z");
    const { fs, deps } = makeEnv();
    claudeSession(fs, "g", "g", content, Date.parse("2026-10-05T12:20:00Z"));
    const now = Date.parse("2026-10-05T12:22:00Z");
    const s = (await collectAt(deps, now)).sessoes[0];
    if (s === undefined || s.tipo !== "claude") throw new Error("esperava sessão claude");
    expect(s.inicioSessao).toBe("2026-10-01T10:00:00.000Z");
    expect(s.duracaoS).toBe(12 * 60);
    // sem gap: conta desde a primeira linha
    const { fs: fs2, deps: deps2 } = makeEnv();
    claudeSession(fs2, "g", "g", linha("2026-10-05T12:00:00.000Z") + linha("2026-10-05T12:29:00.000Z") + linha("2026-10-05T12:58:00.000Z"), Date.parse("2026-10-05T12:58:00Z"));
    const s2 = (await collectAt(deps2, Date.parse("2026-10-05T13:00:00Z"))).sessoes[0];
    expect(s2?.duracaoS).toBe(3600);
    expect(s2?.tipo === "claude" ? s2.inicioSessao : "x").toBe("2026-10-05T12:00:00.000Z");
  });

  test("include_claude = false não lê sessões", async () => {
    const { fs, deps } = makeEnv();
    claudeSession(fs, "auto", AUTO_ID, AUTO, AUTO_LAST);
    const hub = createSessionHub([], { ...SETTINGS, includeClaude: false }, deps, () => AUTO_LAST + 1000);
    expect((await hub.current()).sessoes).toEqual([]);
    expect(fs.bytesRead).toBe(0);
  });
});

// ---------- leitura incremental ----------
describe("leitura incremental", () => {
  test("a segunda coleta lê só o acrescentado; linha parcial fica para a próxima", () => {
    const fs = new MemFs();
    const l1 = JSON.stringify({ timestamp: "2026-10-05T20:00:00.000Z", sessionId: "i", cwd: "/w/i", message: { model: "claude-sonnet-5", usage: { input_tokens: 1, output_tokens: 2 } } });
    const l2 = JSON.stringify({ timestamp: "2026-10-05T20:00:10.000Z", sessionId: "i", cwd: "/w/i", message: { model: "claude-sonnet-5", usage: { input_tokens: 10, output_tokens: 20 } } });
    const l3 = JSON.stringify({ timestamp: "2026-10-05T20:00:20.000Z", sessionId: "i", cwd: "/w/i", message: { model: "claude-sonnet-5", usage: { input_tokens: 100, output_tokens: 200 } } });
    const path = "/claude/i/i.jsonl";
    const t0 = Date.parse("2026-10-05T20:00:30Z");
    fs.set(path, `${l1}\n`, t0);
    const col = createClaudeCollector(fs, "/claude", 300);
    expect(col.collect(t0)[0]?.usage.tokens.entrada).toBe(1);
    const first = fs.bytesRead;
    expect(first).toBe(enc.encode(`${l1}\n`).length);

    // acrescenta l2 completa + metade de l3
    const half = l3.slice(0, 40);
    fs.set(path, `${l1}\n${l2}\n${half}`, t0 + 1);
    const out2 = col.collect(t0 + 1);
    expect(out2[0]?.usage.tokens).toEqual({ entrada: 11, saida: 22, cacheLeitura: 0, cacheCriacao: 0 });
    expect(fs.bytesRead - first).toBe(enc.encode(`${l2}\n${half}`).length);
    const second = fs.bytesRead;

    // completa l3: relê só a parte parcial + o novo
    fs.set(path, `${l1}\n${l2}\n${l3}\n`, t0 + 2);
    const out3 = col.collect(t0 + 2);
    expect(out3[0]?.usage.tokens).toEqual({ entrada: 111, saida: 222, cacheLeitura: 0, cacheCriacao: 0 });
    expect(fs.bytesRead - second).toBe(enc.encode(`${l3}\n`).length);

    // sem mudança: nenhuma leitura
    const calls = fs.readFromCalls;
    col.collect(t0 + 3);
    expect(fs.readFromCalls).toBe(calls);

    // arquivo encolheu: relê do zero
    fs.set(path, `${l2}\n`, t0 + 4);
    expect(col.collect(t0 + 4)[0]?.usage.tokens).toEqual({ entrada: 10, saida: 20, cacheLeitura: 0, cacheCriacao: 0 });
  });

  test("arquivo parado há muito mais que a janela nem é aberto", () => {
    const fs = new MemFs();
    fs.set("/claude/o/o.jsonl", "{}\n", 1000);
    const col = createClaudeCollector(fs, "/claude", 300);
    expect(col.collect(1000 + 700_000)).toEqual([]);
    expect(fs.readFromCalls).toBe(0);
  });
});

// ---------- critério 2 ----------
describe("nenhum conteúdo de mensagem na API", () => {
  test("/api/sessions não devolve SEGREDO e só usa chaves do contrato", async () => {
    const { fs, deps } = makeEnv();
    const now = Date.parse("2026-10-05T20:00:30Z");
    const bad = JSON.stringify({
      type: "assistant",
      timestamp: "2026-10-05T20:00:00.000Z",
      sessionId: "seg",
      cwd: "/w/seg",
      gitBranch: "main",
      content: "SEGREDO",
      text: "SEGREDO",
      toolUseResult: { stdout: "SEGREDO" },
      message: {
        role: "assistant",
        model: "claude-sonnet-5",
        content: [{ type: "text", text: "SEGREDO" }],
        usage: { input_tokens: 3, output_tokens: 4, service_tier: "SEGREDO" },
      },
    });
    claudeSession(fs, "seg", "seg", `${bad}\n`, now);
    const config: Config = { port: 0, projects: [], sessions: { claude_projects_dir: "/claude" } };
    const app = createServer(config, undefined, { now: () => now, sessions: deps });
    const res = await app.fetch(new Request("http://localhost/api/sessions"));
    const text = await res.text();
    expect(text).not.toContain("SEGREDO");
    const body = JSON.parse(text) as SessionsResponse;
    expect(body.sessoes.length).toBe(1);
    expect(Object.keys(body).sort()).toEqual(["coletadoEm", "maquina", "sessoes", "total"]);
    const allowed = new Set([
      "tipo", "id", "projeto", "worktree", "branch", "titulo", "modelos", "inicio", "ultimaAtividade",
      "duracaoS", "tokens", "tokensPorMin", "usdEquivalente", "recursos", "recursosMotivo",
      "modelosSemPreco", "inicioSessao",
    ]);
    for (const k of Object.keys(body.sessoes[0] ?? {})) expect(allowed.has(k)).toBe(true);
    expect(body.sessoes[0]?.tokens).toEqual({ entrada: 3, saida: 4, cacheLeitura: 0, cacheCriacao: 0 });
  });
});

// ---------- critério 3 e run sem scope ----------
const ROOT = "/p/obs";
const RUNS = `${ROOT}/.ai/runs`;
const T0 = Date.parse("2026-10-05T20:00:00Z");
const UNIT = "hx-run-379931-18bef20f.scope";
const CGPATH = "/user.slice/user-1000.slice/user@1000.service/app.slice/" + UNIT;

function hxEvents(opts: { cgroup: boolean | null; ended?: boolean }): string {
  const ev: unknown[] = [
    { ts: T0 / 1000 - 700, kind: "agentic_run_start", task: "# Tarefa X\n\ncorpo" },
  ];
  if (opts.cgroup !== null) ev.push({ ts: T0 / 1000 - 699, kind: "resources_admitted", unit: UNIT, cgroup: opts.cgroup });
  ev.push({ ts: T0 / 1000 - 600, kind: "llm_call", model: "claude-opus-5-5", inTokens: 2000, outTokens: 200, usd: 0.25 });
  ev.push({ ts: T0 / 1000 - 60, kind: "llm_call", model: "claude-sonnet-5", inTokens: 1000, outTokens: 100, usd: 0.5 });
  if (opts.ended === true) ev.push({ ts: T0 / 1000 - 10, kind: "agentic_run_end", outcome: "success" });
  return ev.map((e) => JSON.stringify(e)).join("\n") + "\n";
}

function cgroupFiles(fs: MemFs, usageUsec: number): void {
  const dir = `/sys/fs/cgroup${CGPATH}`;
  fs.set(`${dir}/memory.current`, CG("memory.current"));
  fs.set(`${dir}/memory.peak`, CG("memory.peak"));
  fs.set(`${dir}/memory.max`, CG("memory.max"));
  fs.set(`${dir}/pids.current`, CG("pids.current"));
  fs.set(`${dir}/cpu.stat`, CG("cpu.stat").replace("usage_usec 505807613", `usage_usec ${usageUsec}`));
}

describe("recursos de run hx (cgroup)", () => {
  test("memória/pids do cgroup-exemplo; CPU% pela diferença de usage_usec entre duas coletas", async () => {
    const fs = new MemFs();
    const calls: string[][] = [];
    const deps: SessionDeps = {
      fs,
      git: NO_GIT,
      exec: (cmd) => {
        calls.push(cmd);
        return `${CGPATH}\n`;
      },
    };
    fs.set(`${RUNS}/R1/events.jsonl`, hxEvents({ cgroup: true }), T0);
    cgroupFiles(fs, 505807613);
    const hub = createSessionHub([{ name: "obs", root: ROOT }], SETTINGS, deps, () => clock);
    let clock = T0;

    const r1 = await hub.current();
    expect(calls[0]).toEqual(["systemctl", "--user", "show", UNIT, "-p", "ControlGroup", "--value"]);
    expect(r1.sessoes.length).toBe(1);
    const s1 = r1.sessoes[0];
    if (s1 === undefined || s1.tipo !== "hx") throw new Error("esperava sessão hx");
    expect(s1.tarefa).toBe("Tarefa X");
    expect(s1.projeto).toBe("obs");
    expect(s1.worktree).toBe("obs");
    expect(s1.tokens).toEqual({ entrada: 3000, saida: 300, cacheLeitura: 0, cacheCriacao: 0 });
    expect(s1.usd).toBeCloseTo(0.75, 9);
    expect(s1.modelos).toEqual(["claude-opus-5-5", "claude-sonnet-5"]);
    expect(s1.tokensPorMin).toBeCloseTo(1100 / 5, 9);
    expect(s1.duracaoS).toBe(700);
    expect(s1.recursos).toEqual({
      cpuPct: null,
      memMb: 154800128 / 1048576,
      memPicoMb: 242675712 / 1048576,
      memMaxMb: null,
      processos: 34,
      fonte: "cgroup",
    });
    expect(s1.recursosMotivo).toBeUndefined();

    // +10 s de relógio, +5 s de CPU => 50 %
    clock = T0 + 10_000;
    cgroupFiles(fs, 505807613 + 5_000_000);
    const r2 = await hub.current();
    expect(r2.sessoes[0]?.recursos?.cpuPct).toBeCloseTo(50, 6);
    // o caminho do cgroup é consultado uma vez só
    expect(calls.length).toBe(1);
    // totais refletem o único recurso
    expect(r2.total.cpuPct).toBeCloseTo(50, 6);
    expect(r2.total.memMb).toBeCloseTo(154800128 / 1048576, 6);
    expect(r2.total.processos).toBe(34);
  });

  test("run encerrado (agentic_run_end) não é sessão ativa", async () => {
    const { fs, deps } = makeEnv();
    fs.set(`${RUNS}/R1/events.jsonl`, hxEvents({ cgroup: true, ended: true }), T0);
    const res = await collectAt(deps, T0, [{ name: "obs", root: ROOT }]);
    expect(res.sessoes).toEqual([]);
  });

  test("cgroup:false => recursos null com motivo, sem exceção", async () => {
    const { fs, deps } = makeEnv();
    fs.set(`${RUNS}/R1/events.jsonl`, hxEvents({ cgroup: false }), T0);
    const res = await collectAt(deps, T0, [{ name: "obs", root: ROOT }]);
    const s = res.sessoes[0];
    expect(s?.recursos).toBeNull();
    expect(typeof s?.recursosMotivo).toBe("string");
    expect(s?.recursosMotivo?.length).toBeGreaterThan(0);
    expect(s?.tokens.entrada).toBe(3000);
  });

  test("sem evento resources_admitted, systemctl vazio ou arquivos ausentes => null + motivo", async () => {
    const semEvento = makeEnv();
    semEvento.fs.set(`${RUNS}/R1/events.jsonl`, hxEvents({ cgroup: null }), T0);
    const a = await collectAt(semEvento.deps, T0, [{ name: "obs", root: ROOT }]);
    expect(a.sessoes[0]?.recursos).toBeNull();
    expect(a.sessoes[0]?.recursosMotivo).toBeTruthy();

    const semScope = makeEnv();
    semScope.fs.set(`${RUNS}/R1/events.jsonl`, hxEvents({ cgroup: true }), T0);
    semScope.deps.exec = () => "";
    const b = await collectAt(semScope.deps, T0, [{ name: "obs", root: ROOT }]);
    expect(b.sessoes[0]?.recursos).toBeNull();
    expect(b.sessoes[0]?.recursosMotivo).toBeTruthy();

    const semArquivos = makeEnv();
    semArquivos.fs.set(`${RUNS}/R1/events.jsonl`, hxEvents({ cgroup: true }), T0);
    semArquivos.deps.exec = () => `${CGPATH}\n`;
    const c = await collectAt(semArquivos.deps, T0, [{ name: "obs", root: ROOT }]);
    expect(c.sessoes[0]?.recursos).toBeNull();
    expect(c.sessoes[0]?.recursosMotivo).toBeTruthy();

    const explode = makeEnv();
    explode.fs.set(`${RUNS}/R1/events.jsonl`, hxEvents({ cgroup: true }), T0);
    explode.deps.exec = () => {
      throw new Error("boom");
    };
    const d = await collectAt(explode.deps, T0, [{ name: "obs", root: ROOT }]);
    expect(d.sessoes[0]?.recursos).toBeNull();
  });

  test("runs de worktrees do projeto são sessões, com worktree e branch", async () => {
    const { fs, deps } = makeEnv();
    fs.set(`/p/obs-f5a/.ai/runs/R2/events.jsonl`, hxEvents({ cgroup: false }), T0);
    deps.git = () =>
      `worktree ${ROOT}\nHEAD a\nbranch refs/heads/main\n\nworktree /p/obs-f5a\nHEAD b\nbranch refs/heads/feat/f5a\n`;
    fs.set(`${ROOT}/.git`, "x");
    const res = await collectAt(deps, T0, [{ name: "obs", root: ROOT }]);
    expect(res.sessoes.length).toBe(1);
    expect(res.sessoes[0]?.worktree).toBe("obs-f5a");
    expect(res.sessoes[0]?.branch).toBe("feat/f5a");
    expect(res.sessoes[0]?.projeto).toBe("obs");
  });

  test("etapa e mini-trilho: phase_done com ok/next, agente da última llm_call; pausado sem etapa", async () => {
    const { fs, deps } = makeEnv();
    const ev = [
      { ts: T0 / 1000 - 700, kind: "run_start", task: "# Tarefa Y\n\ncorpo" },
      { ts: T0 / 1000 - 650, kind: "phase_done", phase: "implement", ok: true, next: "validate" },
      { ts: T0 / 1000 - 600, kind: "phase_done", phase: "validate", ok: false, next: "fix" },
      { ts: T0 / 1000 - 500, kind: "agent_start", agent: "fixer" },
      { ts: T0 / 1000 - 60, kind: "llm_call", agent: "fixer", model: "claude-sonnet-5", inTokens: 10, outTokens: 1, usd: 0.01 },
    ];
    fs.set(`${RUNS}/R3/events.jsonl`, `${ev.map((e) => JSON.stringify(e)).join("\n")}\n`, T0);
    const hub = createSessionHub([{ name: "obs", root: ROOT }], SETTINGS, deps, () => clock);
    let clock = T0;
    const a = (await hub.current()).sessoes[0];
    if (a === undefined || a.tipo !== "hx") throw new Error("esperava sessão hx");
    expect(a.phases).toEqual(["implement", "validate"]);
    expect(a.phaseOk).toEqual([true, false]);
    expect(a.stage).toEqual({ stage: "fix", agent: "fixer" });
    expect(a.name).toBe("Tarefa Y"); // sem run_named: derivado da tarefa
    expect(a.paused).toBe(false);

    // pausado: a etapa some (como no RunSummary), o trilho fica
    fs.set(`${RUNS}/R3/pause.json`, JSON.stringify({ paused: true }), T0);
    clock = T0 + 11_000;
    const b = (await hub.current()).sessoes[0];
    if (b === undefined || b.tipo !== "hx") throw new Error("esperava sessão hx");
    expect(b.paused).toBe(true);
    expect(b.stage).toBeNull();
    expect(b.phases).toEqual(["implement", "validate"]);
  });

  test("nome curto: o último run_named vence o derivado da tarefa", async () => {
    const { fs, deps } = makeEnv();
    const ev = [
      { ts: T0 / 1000 - 700, kind: "run_start", task: "# Tarefa longa demais\n\ncorpo" },
      { ts: T0 / 1000 - 690, kind: "run_named", name: "primeiro", source: "text" },
      { ts: T0 / 1000 - 680, kind: "run_named", name: "nome curto", source: "model" },
      { ts: T0 / 1000 - 60, kind: "llm_call", model: "claude-sonnet-5", inTokens: 10, outTokens: 1, usd: 0.01 },
    ];
    fs.set(`${RUNS}/R4/events.jsonl`, `${ev.map((e) => JSON.stringify(e)).join("\n")}\n`, T0);
    const s = (await collectAt(deps, T0, [{ name: "obs", root: ROOT }])).sessoes[0];
    if (s === undefined || s.tipo !== "hx") throw new Error("esperava sessão hx");
    expect(s.name).toBe("nome curto");
    expect(s.tarefa).toBe("Tarefa longa demais");
  });

  test("sem phase_done a etapa vem do state.json; sem nada, do agent_start", async () => {
    const { fs, deps } = makeEnv();
    fs.set(`${RUNS}/R1/events.jsonl`, hxEvents({ cgroup: false }), T0);
    fs.set(`${RUNS}/R1/state.json`, JSON.stringify({ phase: "plan" }), T0);
    const s = (await collectAt(deps, T0, [{ name: "obs", root: ROOT }])).sessoes[0];
    if (s === undefined || s.tipo !== "hx") throw new Error("esperava sessão hx");
    expect(s.stage).toEqual({ stage: "plan", agent: null });
    expect(s.phases).toEqual([]);
    expect(s.phaseOk).toEqual([]);
  });
});

// ---------- critério 4 ----------
describe("recursos de sessão Claude via /proc", () => {
  function setup(): { fs: MemFs; deps: SessionDeps } {
    const { fs, deps } = makeEnv();
    claudeSession(fs, "auto", AUTO_ID, AUTO, AUTO_LAST);
    machineFiles(fs, 100, 800);
    // claude da sessão (pid 100) com um filho (200, comm com parênteses/espaços) e um neto (201)
    addProc(fs, 100, { comm: "claude", cmdline: "claude\0--resume\0", cwd: AUTO_CWD, rssKb: 100000, u: 1000, s: 500, children: [200] });
    addProc(fs, 200, { comm: "my (weird) bash", cmdline: "bash\0", cwd: AUTO_CWD, rssKb: 50000, u: 100, s: 50, children: [201] });
    addProc(fs, 201, { comm: "node", cmdline: "node\0", cwd: AUTO_CWD, rssKb: 10000, u: 10, s: 5 });
    // infraestrutura: nunca é sessão nem contribui para a sessão
    addProc(fs, 300, { comm: "claude", cmdline: "claude\0bg-pty-host\0", cwd: "/tmp/cc-daemon-abc", rssKb: 777000, u: 9999, s: 9999 });
    addProc(fs, 301, { comm: "claude", cmdline: "claude\0bg-spare\0", cwd: AUTO_CWD, rssKb: 555000, u: 9999, s: 9999 });
    // processo qualquer
    addProc(fs, 400, { comm: "firefox", cmdline: "firefox\0", cwd: "/home/u", rssKb: 1, u: 1, s: 1 });
    return { fs, deps };
  }

  test("RSS e CPU somam os descendentes; bg-pty-host/bg-spare ficam fora", async () => {
    const { fs, deps } = setup();
    let clock = AUTO_LAST + 5_000;
    const hub = createSessionHub([], SETTINGS, deps, () => clock);
    const r1 = await hub.current();
    expect(r1.sessoes.length).toBe(1);
    expect(r1.sessoes.map((s) => s.id)).toEqual([AUTO_ID]);
    const rec1 = r1.sessoes[0]?.recursos;
    expect(rec1?.fonte).toBe("proc");
    expect(rec1?.cpuPct).toBeNull();
    // (100000 + 50000 + 10000) kB
    expect(rec1?.memMb).toBeCloseTo((160000 * 1024) / 1048576, 6);
    expect(rec1?.processos).toBe(3);
    expect(rec1?.memMaxMb).toBeNull();

    // +10 s; ticks: claude +600, filho +200, neto +0 = 800 ticks = 8 s => 80 %
    clock += 10_000;
    addProc(fs, 100, { comm: "claude", cmdline: "claude\0--resume\0", cwd: AUTO_CWD, rssKb: 100000, u: 1500, s: 600, children: [200] });
    addProc(fs, 200, { comm: "my (weird) bash", cmdline: "bash\0", cwd: AUTO_CWD, rssKb: 50000, u: 200, s: 150, children: [201] });
    const r2 = await hub.current();
    expect(r2.sessoes[0]?.recursos?.cpuPct).toBeCloseTo(80, 6);
  });

  test("máquina: núcleos, CPU% pela diferença, memória usada = total − disponível, load1", async () => {
    const { fs, deps } = setup();
    let clock = AUTO_LAST + 5_000;
    const hub = createSessionHub([], SETTINGS, deps, () => clock);
    const r1 = await hub.current();
    expect(r1.maquina.nucleos).toBe(2);
    expect(r1.maquina.cpuPct).toBeNull();
    expect(r1.maquina.memTotalMb).toBeCloseTo((16000000 * 1024) / 1048576, 6);
    expect(r1.maquina.memUsadaMb).toBeCloseTo((12000000 * 1024) / 1048576, 6);
    expect(r1.maquina.load1).toBe(0.52);
    clock += 10_000;
    machineFiles(fs, 200, 900); // Δtotal 200, Δidle 100 => 50 %
    const r2 = await hub.current();
    expect(r2.maquina.cpuPct).toBeCloseTo(50, 6);
  });

  test("sessão sem processo claude correspondente => recursos null + motivo", async () => {
    const { fs, deps } = makeEnv();
    claudeSession(fs, "auto", AUTO_ID, AUTO, AUTO_LAST);
    const res = await collectAt(deps, AUTO_LAST + 5_000);
    expect(res.sessoes[0]?.recursos).toBeNull();
    expect(res.sessoes[0]?.recursosMotivo).toBeTruthy();
  });
});

// ---------- critério 6 ----------
describe("totais", () => {
  test("total = soma exata das sessões (hx + claude)", async () => {
    const { fs, deps } = makeEnv();
    const now = T0;
    fs.set(`${RUNS}/R1/events.jsonl`, hxEvents({ cgroup: true }), now);
    cgroupFiles(fs, 1_000_000);
    deps.exec = () => `${CGPATH}\n`;
    const c1 = Date.parse("2026-10-05T20:00:00Z") - 100_000;
    const mk = (id: string, cwd: string, tin: number): string =>
      JSON.stringify({
        timestamp: new Date(c1).toISOString(),
        sessionId: id,
        cwd,
        message: { model: "claude-sonnet-5-5", usage: { input_tokens: tin, output_tokens: 10, cache_read_input_tokens: 100, cache_creation_input_tokens: 50 } },
      }) + "\n";
    claudeSession(fs, "a", "ca", mk("ca", "/w/a", 1000), now);
    claudeSession(fs, "b", "cb", mk("cb", "/w/b", 2000), now);
    addProc(fs, 10, { comm: "claude", cmdline: "claude\0", cwd: "/w/a", rssKb: 2048, u: 1, s: 1 });
    // (sem /proc/stat: máquina null, mesmo assim não falha)
    const res = await collectAt(deps, now, [{ name: "obs", root: ROOT }]);
    expect(res.total.ativas).toBe(3);
    expect(res.total.hx).toBe(1);
    expect(res.total.claude).toBe(2);
    const sum = (f: (s: SessionsResponse["sessoes"][number]) => number): number => res.sessoes.reduce((a, s) => a + f(s), 0);
    expect(res.total.tokens.entrada).toBe(3000 + 1000 + 2000);
    expect(res.total.tokens.saida).toBe(300 + 10 + 10);
    expect(res.total.tokens.cacheLeitura).toBe(200);
    expect(res.total.tokens.cacheCriacao).toBe(100);
    expect(res.total.tokensPorMin).toBeCloseTo(sum((s) => s.tokensPorMin), 9);
    // US$: 0.75 (hx) + (1000*2 + 10*10 + 100*0.2 + 50*2.5)/1e6 + (2000*2 + ...)/1e6 — Sonnet 5 no hx
    const claudeUsd = (2000 + 100 + 20 + 125) / 1e6 + (4000 + 100 + 20 + 125) / 1e6;
    expect(res.total.usd).toBeCloseTo(0.75 + claudeUsd, 9);
    expect(res.total.usd).toBeCloseTo(
      sum((s) => (s.tipo === "hx" ? s.usd : (s.usdEquivalente ?? 0))),
      9,
    );
    // só o hx (cgroup) e a sessão /w/a (proc) têm recursos
    const recs = res.sessoes.flatMap((s) => (s.recursos === null ? [] : [s.recursos]));
    expect(recs.length).toBe(2);
    expect(res.total.memMb).toBeCloseTo(recs.reduce((a, r) => a + (r.memMb ?? 0), 0), 9);
    expect(res.total.processos).toBe(34 + 1);
    expect(res.total.cpuPct).toBeNull(); // 1ª coleta
  });

  test("sem nenhuma sessão: total zerado e cpuPct null", async () => {
    const { deps } = makeEnv();
    const res = await collectAt(deps, T0);
    expect(res.total).toEqual({
      ativas: 0,
      hx: 0,
      claude: 0,
      tokensPorMin: 0,
      tokens: { entrada: 0, saida: 0, cacheLeitura: 0, cacheCriacao: 0 },
      usd: 0,
      cpuPct: null,
      memMb: null,
      processos: 0,
    });
  });
});

// ---------- cache e série (critério 7) ----------
describe("cache e série", () => {
  test("chamadas dentro de 10 s reutilizam a coleta", async () => {
    const { deps } = makeEnv();
    let clock = T0;
    const hub = createSessionHub([], SETTINGS, deps, () => clock);
    const a = await hub.current();
    clock += 9_999;
    const b = await hub.current();
    expect(b).toBe(a);
    expect((await hub.series()).pontos.length).toBe(1);
    clock += 1;
    expect((await hub.current()).coletadoEm).not.toBe(a.coletadoEm);
    expect((await hub.series()).pontos.length).toBe(2);
  });

  test("/api/sessions/series limitada a 360 pontos", async () => {
    const { deps } = makeEnv();
    let clock = T0;
    const hub = createSessionHub([], SETTINGS, deps, () => clock);
    for (let i = 0; i < 400; i++) {
      await hub.current();
      clock += 10_000;
    }
    const { pontos } = await hub.series();
    expect(pontos.length).toBe(360);
    // 400 coletas no loop + a de `series()` (relógio já em T0 + 400 × 10 s) = 401; sobram as 360 últimas
    expect(pontos[359]?.t).toBe(T0 + 400 * 10_000);
    expect(pontos[0]?.t).toBe(T0 + 41 * 10_000);
  });

  test("série só guarda os últimos 60 min", async () => {
    const { deps } = makeEnv();
    let clock = T0;
    const hub = createSessionHub([], SETTINGS, deps, () => clock);
    for (let i = 0; i < 100; i++) {
      await hub.current();
      clock += 60_000;
    }
    const { pontos } = await hub.series();
    const ultimo = T0 + 99 * 60_000;
    expect(pontos.every((p) => ultimo - p.t <= 3_600_000)).toBe(true);
    expect(pontos.length).toBe(61);
  });

  test("pontos trazem ativas, tokensPorMin, usdPorMin, CPU, memória e porSessao", async () => {
    const { fs, deps } = makeEnv();
    fs.set(`${RUNS}/R1/events.jsonl`, hxEvents({ cgroup: false }), T0);
    const app = createServer({ port: 0, projects: [{ name: "obs", root: ROOT }] }, undefined, { now: () => T0, sessions: deps });
    const res = await app.fetch(new Request("http://localhost/api/sessions/series"));
    const body = JSON.parse(await res.text()) as { pontos: { t: number; ativas: number; tokensPorMin: number; usdPorMin: number; cpuPct: number | null; memMb: number | null; porSessao: Record<string, { tokensPorMin: number; cpuPct: number | null; memMb: number | null }> }[] };
    expect(body.pontos.length).toBe(1);
    const p = body.pontos[0];
    expect(p?.t).toBe(T0);
    expect(p?.ativas).toBe(1);
    expect(p?.tokensPorMin).toBeCloseTo(220, 9);
    expect(p?.usdPorMin).toBeCloseTo(0.5 / 5, 9);
    expect(p?.cpuPct).toBeNull();
    expect(p?.porSessao.R1).toEqual({ tokensPorMin: 220, cpuPct: null, memMb: null });
  });

  test("rota desconhecida em /api/sessions é 404", async () => {
    const { deps } = makeEnv();
    const app = createServer({ port: 0, projects: [] }, undefined, { now: () => T0, sessions: deps });
    const res = await app.fetch(new Request("http://localhost/api/sessions/outra"));
    expect(res.status).toBe(404);
  });
});

// ---------- projeto só do registro central do hx (bug: sessões ativas sumiam) ----------
describe("projeto descoberto pelo índice do hx", () => {
  test("run ativo e sessão do Claude Code de um projeto que só está no índice aparecem", async () => {
    const home = mkdtempSync(join(tmpdir(), "obs-sess-home-"));
    const proj = mkdtempSync(join(tmpdir(), "obs-sess-only-index-"));
    const nome = basename(proj);
    const { fs, deps } = makeEnv();
    const config: Config = { port: 0, projects: [], sessions: { claude_projects_dir: "/claude" } };
    const app = createServer(config, undefined, { now: () => T0, sessions: deps, env: { HX_HOME: home } });
    // O índice ganha o projeto depois de a API subir: entra sem reiniciar.
    mkdirSync(join(home, "runs"), { recursive: true });
    writeFileSync(
      join(home, "runs", "index.jsonl"),
      `${JSON.stringify({ v: 1, event: "start", runId: "R9", projectRoot: proj, runDir: `${proj}/.ai/runs/R9`, mode: "agentic", task: "t", startedAt: "2026-10-05T19:50:00Z" })}\n`,
    );
    // Run do hx_start: sem process.json, sem fim, atividade recente.
    fs.set(`${proj}/.ai/runs/R9/events.jsonl`, hxEvents({ cgroup: null }), T0);
    const cc = [
      { type: "attachment", timestamp: new Date(T0 - 30_000).toISOString(), sessionId: "cc-9", cwd: proj, gitBranch: "main" },
      {
        type: "assistant",
        timestamp: new Date(T0 - 20_000).toISOString(),
        sessionId: "cc-9",
        cwd: proj,
        message: { model: "claude-opus-4-1", usage: { input_tokens: 10, output_tokens: 5 } },
      },
    ];
    claudeSession(fs, "slug-only-index", "cc-9", `${cc.map((l) => JSON.stringify(l)).join("\n")}\n`, T0);
    const res = await app.fetch(new Request("http://localhost/api/sessions"));
    const body = JSON.parse(await res.text()) as SessionsResponse;
    expect(body.sessoes.find((s) => s.id === "R9")?.projeto).toBe(nome);
    expect(body.sessoes.find((s) => s.id === "cc-9")?.projeto).toBe(nome);
  });
});
