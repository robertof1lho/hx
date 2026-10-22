import { Database } from "bun:sqlite";
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig, resolveLocal } from "../src/config.ts";
import { createServer } from "../src/server.ts";
import {
  DEFAULT_LOCAL_UNITS,
  type LocalExec,
  type LocalFetch,
  createLocalHub,
} from "../src/vms/local.ts";
import {
  CONTAGEM_MS,
  type MemoriaSaude,
  VOLUME_MS,
  avaliar,
  createMemoriaReader,
  memoriaDataDir,
} from "../src/vms/memoria.ts";

const tmp = mkdtempSync(join(tmpdir(), "obs-local-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const bloco = (id: string, load: string, active: string, sub: string, extra = ""): string =>
  `Id=${id}\nLoadState=${load}\nActiveState=${active}\nSubState=${sub}\nActiveEnterTimestamp=Mon 2026-10-19 16:54:12 UTC\nMainPID=${active === "active" ? 42 : 0}\nNRestarts=0\n${extra}`;

// Saída real do `systemctl --user show` (forma vista na máquina do operador em 2026-10-19).
function show(opts: { hxShim: boolean; cpu?: number; shimParado?: boolean }): string {
  return [
    bloco(
      "cliproxy.service",
      "loaded",
      "active",
      "running",
      `MemoryCurrent=70254592\nCPUUsageNSec=${opts.cpu ?? 3_000_000_000}\n`,
    ),
    opts.hxShim
      ? bloco(
          "hx-shim.service",
          "loaded",
          "active",
          "running",
          "MemoryCurrent=1000000\nCPUUsageNSec=1\n",
        )
      : bloco(
          "hx-shim.service",
          "not-found",
          "inactive",
          "dead",
          "MemoryCurrent=[not set]\nCPUUsageNSec=[not set]\n",
        ),
    opts.shimParado
      ? bloco(
          "shim.service",
          "loaded",
          "inactive",
          "dead",
          "MemoryCurrent=[not set]\nCPUUsageNSec=[not set]\n",
        )
      : bloco(
          "shim.service",
          "loaded",
          "active",
          "running",
          "MemoryCurrent=7135232\nCPUUsageNSec=5286480000\n",
        ),
    bloco(
      "ai-memory.service",
      "loaded",
      "active",
      "running",
      "MemoryCurrent=192585728\nCPUUsageNSec=62164700000\n",
    ),
    "Id=hx-memoria.timer\nLoadState=not-found\nActiveState=inactive\nSubState=dead\nActiveEnterTimestamp=\n",
  ].join("\n");
}

interface Fakes {
  exec: LocalExec;
  fetch: LocalFetch;
  calls: string[][];
  urls: string[];
}

function fakes(
  opts: {
    hxShim?: boolean;
    shimParado?: boolean;
    status?: Record<string, number>;
    showCode?: number;
    cpu?: () => number;
  } = {},
): Fakes {
  const calls: string[][] = [];
  const urls: string[] = [];
  return {
    calls,
    urls,
    exec: async (argv) => {
      calls.push(argv);
      if (argv[0] === "systemctl") {
        if (opts.showCode !== undefined) return { code: opts.showCode, stdout: "" };
        return {
          code: 0,
          stdout: show({
            hxShim: opts.hxShim ?? false,
            shimParado: opts.shimParado ?? false,
            cpu: opts.cpu?.(),
          }),
        };
      }
      const unit = argv[argv.indexOf("-u") + 1];
      return {
        code: 0,
        stdout: `-- Logs begin --\n2026-10-19T16:54:12-03:00 host ${unit}[42]: ok Bearer abc.def\n`,
      };
    },
    fetch: async (url) => {
      urls.push(url);
      const s = Object.entries(opts.status ?? {}).find(([k]) => url.includes(k))?.[1];
      if (s === 0) throw new Error("connection refused");
      return new Response("", { status: s ?? 401 });
    },
  };
}

const semMemoria = (): MemoriaSaude | null => null;

describe("config [local]", () => {
  test("sem a tabela valem as unidades e sondas padrão", () => {
    const local = resolveLocal(loadConfig(join(tmp, "nao-existe.toml")));
    expect(local.units.map((u) => u.unit)).toEqual(DEFAULT_LOCAL_UNITS);
    expect(local.units.find((u) => u.unit === "cliproxy.service")?.health).toBe(
      "http://127.0.0.1:8317/v1/models",
    );
    expect(local.units.find((u) => u.unit === "hx-memoria.timer")?.health).toBeUndefined();
  });

  test('units, health ("" desliga) e ai_memory_dir; inválidas viram aviso', () => {
    const file = join(tmp, "local.toml");
    writeFileSync(
      file,
      '[local]\nunits = ["cliproxy.service", "x y", "foo.timer"]\nai_memory_dir = "mem"\n[local.health]\n"cliproxy.service" = ""\n"foo.timer" = "http://127.0.0.1:1/"\n',
    );
    const cfg = loadConfig(file);
    expect(cfg.local).toEqual({
      units: [{ unit: "cliproxy.service" }, { unit: "foo.timer", health: "http://127.0.0.1:1/" }],
      aiMemoryDir: join(tmp, "mem"),
    });
    expect(cfg.warnings).toEqual(["local.units: unidade inválida ignorada: x y"]);
  });

  test("pasta do ai-memory: $AI_MEMORY_DATA_DIR ou ~/.local/share/ai-memory", () => {
    expect(memoriaDataDir({ AI_MEMORY_DATA_DIR: "/m" }, "/h")).toBe("/m");
    expect(memoriaDataDir({}, "/h")).toBe("/h/.local/share/ai-memory");
  });
});

describe("coleta local", () => {
  const cfg = resolveLocal({ port: 0, projects: [] });

  test("unidades com estado e saúde; ausentes = não instalado, sem sonda nem journal", async () => {
    const f = fakes();
    const hub = createLocalHub(cfg, {
      exec: f.exec,
      fetch: f.fetch,
      now: () => 1_000,
      memoria: semMemoria,
    });
    const s = await hub.snapshot();
    expect(s.erro).toBeNull();
    const by = Object.fromEntries(s.units.map((u) => [u.name, u]));
    expect(by["cliproxy.service"]).toMatchObject({
      instalado: true,
      estado: "ok",
      health: 401,
      legado: null,
    });
    expect(by["cliproxy.service"]?.service?.memoryBytes).toBe(70254592);
    expect(by["hx-shim.service"]).toMatchObject({
      instalado: false,
      estado: "não instalado",
      health: null,
      service: null,
      log: [],
    });
    expect(by["hx-memoria.timer"]).toMatchObject({ instalado: false, estado: "não instalado" });
    // shim antigo sozinho não é legado
    expect(by["shim.service"]).toMatchObject({ estado: "ok", legado: null });
    expect(f.urls.some((u) => u.includes("8788"))).toBe(true);
    const journals = f.calls
      .filter((c) => c[0] === "journalctl")
      .map((c) => c[c.indexOf("-u") + 1]);
    expect(journals).not.toContain("hx-shim.service");
    expect(journals).not.toContain("hx-memoria.timer");
    // log redigido, sem a linha `-- Logs begin --`
    expect(by["cliproxy.service"]?.log).toEqual([
      "2026-10-19T16:54:12-03:00 host cliproxy.service[42]: ok Bearer <redigido>",
    ]);
  });

  test("shim.service ativo junto do hx-shim vira legado (⚠)", async () => {
    const f = fakes({ hxShim: true });
    const hub = createLocalHub(cfg, {
      exec: f.exec,
      fetch: f.fetch,
      now: () => 1_000,
      memoria: semMemoria,
    });
    const by = Object.fromEntries((await hub.snapshot()).units.map((u) => [u.name, u]));
    expect(by["shim.service"]).toMatchObject({ legado: "hx-shim.service", estado: "degradada" });
    expect(by["shim.service"]?.motivo).toContain("legado");
    expect(by["hx-shim.service"]).toMatchObject({ legado: null, estado: "ok" });
  });

  test("shim.service parado com o hx-shim ativo some da lista (migração feita); sem o hx-shim continua", async () => {
    const migrado = fakes({ hxShim: true, shimParado: true });
    const hub = createLocalHub(cfg, {
      exec: migrado.exec,
      fetch: migrado.fetch,
      now: () => 1_000,
      memoria: semMemoria,
    });
    const nomes = (await hub.snapshot()).units.map((u) => u.name);
    expect(nomes).not.toContain("shim.service");
    expect(nomes).toContain("hx-shim.service");
    const sozinho = fakes({ hxShim: false, shimParado: true });
    const hub2 = createLocalHub(cfg, {
      exec: sozinho.exec,
      fetch: sozinho.fetch,
      now: () => 1_000,
      memoria: semMemoria,
    });
    expect((await hub2.snapshot()).units.map((u) => u.name)).toContain("shim.service");
  });

  test("sonda sem resposta ou 5xx degrada; CPU% sai do delta entre coletas; cache de 10 s", async () => {
    let t = 0;
    let cpu = 1_000_000_000;
    const f = fakes({ status: { "49374": 0, "8317": 503 }, cpu: () => cpu });
    const hub = createLocalHub(cfg, {
      exec: f.exec,
      fetch: f.fetch,
      now: () => t,
      memoria: semMemoria,
    });
    const a = await hub.snapshot();
    const by = Object.fromEntries(a.units.map((u) => [u.name, u]));
    expect(by["ai-memory.service"]).toMatchObject({
      health: 0,
      estado: "degradada",
      motivo: "sonda sem resposta",
    });
    expect(by["cliproxy.service"]).toMatchObject({
      health: 503,
      estado: "degradada",
      motivo: "sonda HTTP 503",
    });
    expect(by["cliproxy.service"]?.cpuPct).toBeNull();
    t = 5_000;
    cpu = 2_000_000_000;
    expect(await hub.snapshot()).toBe(a);
    t = 10_000;
    const b = await hub.snapshot();
    expect(b.units.find((u) => u.name === "cliproxy.service")?.cpuPct).toBeCloseTo(10, 5);
  });

  test("systemctl indisponível: unidades desconhecidas, sem lançar", async () => {
    const f = fakes({ showCode: 1 });
    const hub = createLocalHub(cfg, {
      exec: f.exec,
      fetch: f.fetch,
      now: () => 0,
      memoria: semMemoria,
    });
    const s = await hub.snapshot();
    expect(s.erro).toContain("código 1");
    expect(s.units.every((u) => u.estado === "desconhecido")).toBe(true);
    const lanca: LocalExec = async () => {
      throw new Error("sem systemd");
    };
    const s2 = await createLocalHub(cfg, {
      exec: lanca,
      fetch: f.fetch,
      now: () => 0,
      memoria: semMemoria,
    }).snapshot();
    expect(s2.erro).toContain("sem systemd");
  });

  test("GET /api/local serve a coleta com deps injetadas", async () => {
    const f = fakes();
    const memoria = (): MemoriaSaude => avaliar(100, 60 * 1024 * 1024, 10, 90);
    const app = createServer({ port: 0, projects: [] }, undefined, {
      fetch: f.fetch,
      local: { exec: f.exec, memoria },
      now: () => 0,
    });
    const res = await app.fetch(new Request("http://x/api/local"));
    expect(res.status).toBe(200);
    const body = (await res.json()) as { units: unknown[]; memoria: MemoriaSaude };
    expect(body.units.length).toBe(5);
    expect(body.memoria.alerta).toBe(true);
    expect(body.memoria.motivos).toEqual([
      "WAL acima de 50 MB",
      "post-tool-use acima de 50% do volume",
    ]);
    expect((await app.fetch(new Request("http://x/api/local/x"))).status).toBe(404);
  });
});

describe("saúde do banco do ai-memory", () => {
  const SEGREDO = "conteudo-secreto-da-linha";

  function novoBanco(): {
    dir: string;
    path: string;
    add: (kind: string, body: string, n?: number) => void;
  } {
    const dir = mkdtempSync(join(tmp, "mem-"));
    mkdirSync(join(dir, "db"));
    const path = join(dir, "db", "memory.sqlite");
    const db = new Database(path);
    db.run(
      "create table observations (id integer primary key, kind text, body text, created_at integer)",
    );
    db.close();
    const add = (kind: string, body: string, n = 1): void => {
      const w = new Database(path);
      const q = w.query("insert into observations (kind, body, created_at) values (?, ?, 0)");
      for (let i = 0; i < n; i++) q.run(kind, body);
      w.close();
    };
    return { dir, path, add };
  }

  test("lê só contagens em modo somente leitura; o banco não muda e nenhum conteúdo sai", () => {
    const b = novoBanco();
    b.add("post-tool-use", `${SEGREDO}${"x".repeat(875)}`, 9);
    b.add("pre-tool-use", "y".repeat(100), 10);
    const antes = readFileSync(b.path);
    const mtime = statSync(b.path).mtimeMs;
    const m = createMemoriaReader(b.dir, () => 0)();
    expect(m).not.toBeNull();
    expect(m?.observacoes).toBe(19);
    expect(m?.postToolUsePct).toBeCloseTo((9 * 900 * 100) / (9 * 900 + 1000), 5);
    expect(m?.alerta).toBe(true);
    expect(m?.motivos).toEqual(["post-tool-use acima de 50% do volume"]);
    expect(m?.dbBytes).toBe(antes.length);
    expect(JSON.stringify(m)).not.toContain(SEGREDO);
    expect(readFileSync(b.path).equals(antes)).toBe(true);
    expect(statSync(b.path).mtimeMs).toBe(mtime);
  });

  test("cache: contagens por 60 s, volume por 10 min", () => {
    const b = novoBanco();
    b.add("pre-tool-use", "a", 2);
    let t = 0;
    const ler = createMemoriaReader(b.dir, () => t);
    expect(ler()?.observacoes).toBe(2);
    expect(ler()?.postToolUsePct).toBe(0);
    b.add("post-tool-use", "b".repeat(100), 3);
    t = CONTAGEM_MS - 1;
    expect(ler()?.observacoes).toBe(2);
    t = CONTAGEM_MS;
    expect(ler()?.observacoes).toBe(5);
    expect(ler()?.postToolUsePct).toBe(0); // volume ainda em cache
    t = VOLUME_MS;
    expect(ler()?.postToolUsePct).toBeGreaterThan(90);
  });

  test("banco ausente = null; WAL acima de 50 MB alerta", () => {
    expect(createMemoriaReader(join(tmp, "nada"), () => 0)()).toBeNull();
    expect(avaliar(1, 51 * 1024 * 1024, 0, null)).toMatchObject({
      alerta: true,
      motivos: ["WAL acima de 50 MB"],
    });
    expect(avaliar(1, 1, 0, 50)).toMatchObject({ alerta: false, motivos: [] });
  });
});
