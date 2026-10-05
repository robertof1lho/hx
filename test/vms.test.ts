import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig, type Config } from "../src/config.ts";
import { createServer } from "../src/server.ts";
import { collectVm } from "../src/vms/collect.ts";
import { parseProbe } from "../src/vms/parse.ts";
import { redact } from "../src/vms/redact.ts";
import { buildScript } from "../src/vms/script.ts";
import type { SshResult, SshRunner, VmConfig } from "../src/vms/types.ts";

// As rotas /api/vms são síncronas; desde a F3d-3 o `fetch` do servidor também pode devolver Promise.
function fx(app: { fetch: (r: Request) => Response | Promise<Response> }, req: Request): Response {
  const res = app.fetch(req);
  if (!(res instanceof Response)) throw new Error("rota /api/vms deveria responder sem Promise");
  return res;
}

const FIX = join(import.meta.dir, "fixtures", "vm");
const read = (f: string): string => readFileSync(join(FIX, f), "utf8");
const PROBE = read("planner-probe.txt");
const PS = read("docker-ps-langfuse.jsonl");
const STATS = read("docker-stats-langfuse.jsonl");

const VM: VmConfig = {
  name: "planner",
  ssh: "planner",
  projects: [
    { name: "os-study-planner", service: "os-study-planner", dir: "~/os-study-planner", health: "http://127.0.0.1:3001/" },
    { name: "cliproxy", service: "cliproxy", dir: "~/cliproxy" },
  ],
};

const ok = (stdout: string): SshResult => ({ code: 0, stdout, stderr: "" });
const withHealth = (probe: string, code: string): string => `${probe}### health os-study-planner\n${code}\n`;

const tmp = mkdtempSync(join(tmpdir(), "obs-vms-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

describe("config [[vms]]", () => {
  test("lê vms e projetos; ausente = lista vazia", () => {
    const file = join(tmp, "a.toml");
    writeFileSync(
      file,
      'port = 1\n[[vms]]\nname = "planner"\nssh = "planner"\n[[vms.projects]]\nname = "x"\nservice = "x"\ndir = "~/x"\nhealth = "http://127.0.0.1:1/"\n[[vms.projects]]\nname = "y"\nservice = "y"\n',
    );
    const cfg = loadConfig(file);
    expect(cfg.vms).toEqual([
      {
        name: "planner",
        ssh: "planner",
        projects: [
          { name: "x", service: "x", dir: "~/x", health: "http://127.0.0.1:1/" },
          { name: "y", service: "y" },
        ],
      },
    ]);
    const none = join(tmp, "b.toml");
    writeFileSync(none, "port = 2\n");
    expect(loadConfig(none).vms ?? []).toEqual([]);
    expect(loadConfig(join(tmp, "nao-existe.toml")).vms ?? []).toEqual([]);
  });

  test("entradas malformadas são ignoradas com aviso", () => {
    const file = join(tmp, "c.toml");
    writeFileSync(
      file,
      '[[vms]]\nname = "sem-ssh"\n[[vms]]\nssh = "sem-nome"\n[[vms]]\nname = "ok"\nssh = "ok"\n[[vms.projects]]\nname = "sem-service"\n[[vms.projects]]\nservice = "sem-nome"\n[[vms.projects]]\nname = "p"\nservice = "p"\n',
    );
    const cfg = loadConfig(file);
    expect(cfg.vms).toEqual([{ name: "ok", ssh: "ok", projects: [{ name: "p", service: "p" }] }]);
    expect(cfg.warnings?.length).toBe(4);
  });

  test("observatorio.toml do repositório tem a VM vitrine (ex-planner)", () => {
    const cfg = loadConfig(join(import.meta.dir, "..", "observatorio.toml"));
    const planner = cfg.vms?.find((v) => v.name === "vitrine");
    expect(planner?.projects.map((p) => p.service)).toEqual(["estante-livros", "cliproxy"]);
    expect(planner?.projects[0]?.health).toBe("http://127.0.0.1:3001/");
    expect(planner?.projects[1]?.health).toBeUndefined();
  });
});

describe("parseProbe (planner-probe.txt)", () => {
  const snap = parseProbe(PROBE, VM.projects);

  test("host, memória, load, uptime, disco", () => {
    expect(snap.host).toBe("planner");
    expect(snap.arch).toBe("x86_64");
    expect(snap.cores).toBe(2);
    expect(snap.load).toEqual({ l1: 0.04, l5: 0.01, l15: 0 });
    expect(snap.mem?.total).toBe(976904 * 1024);
    expect(Math.round((snap.mem?.total ?? 0) / 1e6)).toBe(1000);
    expect(Math.round((snap.mem?.total ?? 0) / 1024 / 1024)).toBe(954);
    expect(snap.mem?.available).toBe(493844 * 1024);
    expect(snap.swap).toEqual({ total: 2097148 * 1024, free: 2070720 * 1024 });
    expect(snap.uptimeS).toBeCloseTo(109430.51);
    expect(snap.disk).toEqual({ total: 47321268224, used: 5756731392, pct: 13 });
  });

  test("projetos: serviço ativo, porta e pid do processo principal", () => {
    const planner = snap.projects.find((p) => p.name === "os-study-planner");
    expect(planner?.unit?.active).toBe("active");
    expect(planner?.unit?.since).toBe("2026-10-05T19:24:09Z");
    expect(planner?.unit?.restarts).toBe(0);
    expect(planner?.unit?.memoryBytes).toBe(176349184);
    expect(planner?.unit?.cpuSeconds).toBeCloseTo(35.91509);
    expect(planner?.unit?.dir).toBe("/home/ubuntu/os-study-planner");
    expect(planner?.pid).toBe(30994);
    expect(planner?.ports.map((p) => p.port)).toEqual([3001]);
    expect(planner?.ports[0]).toMatchObject({ address: "127.0.0.1", process: "bun", pid: 30994 });
    const proxy = snap.projects.find((p) => p.name === "cliproxy");
    expect(proxy?.pid).toBe(7392);
    expect(proxy?.ports.map((p) => p.port)).toEqual([8317]);
    expect(proxy?.estado).toBe("ok");
  });

  test("MainPID do systemctl show tem prioridade sobre o journal", () => {
    const patched = PROBE.replace("Id=os-study-planner.service\n", "Id=os-study-planner.service\nMainPID=4242\n");
    expect(parseProbe(patched, VM.projects).projects[0]?.pid).toBe(4242);
  });

  test("portas: IPv6 entre colchetes e %lo", () => {
    expect(snap.ports.some((p) => p.address === "fd7a:115c:a1e0::bd01:24dc" && p.port === 443)).toBe(true);
    expect(snap.ports.some((p) => p.address === "127.0.0.53%lo" && p.port === 53)).toBe(true);
  });

  test("contadores brutos de cpu e rede", () => {
    expect(snap.cpu).toEqual({ total: 43596 + 5922 + 23016 + 21838021 + 16631 + 462 + 85544, idle: 21838021, iowait: 16631 });
    expect(snap.net.ens3).toEqual({ rx: 602422008, tx: 315886904 });
    expect(Object.keys(snap.net).sort()).toEqual(["ens3", "lo", "tailscale0"]);
  });

  test("serviço fora do show vira degradada; saúde HTTP fora de 200–399 também", () => {
    const missing = parseProbe(PROBE, [{ name: "x", service: "nao-existe" }]);
    expect(missing.projects[0]).toMatchObject({ estado: "degradada", unit: null });
    expect(parseProbe(withHealth(PROBE, "503"), VM.projects).projects[0]).toMatchObject({ health: 503, estado: "degradada" });
    expect(parseProbe(withHealth(PROBE, "200"), VM.projects).projects[0]).toMatchObject({ health: 200, estado: "ok" });
  });

  test("git: commit do projeto", () => {
    const withGit = `${PROBE}### git cliproxy\nabc1234\t2026-10-05T10:00:00+00:00\tfix: algo\twith tab\n`;
    expect(parseProbe(withGit, VM.projects).projects[1]?.commit).toEqual({
      hash: "abc1234",
      date: "2026-10-05T10:00:00+00:00",
      subject: "fix: algo\twith tab",
    });
    expect(snap.projects[0]?.commit).toBeNull();
  });
});

describe("contêineres (fixtures langfuse)", () => {
  const probe = PROBE.replace("### containers\n", `### containers\n${PS}\n### container-stats\n${STATS}\n`);
  const snap = parseProbe(probe, VM.projects);

  test("6 contêineres no projeto compose langfuse-local, com saúde, cpu e memória", () => {
    expect(snap.containers.length).toBe(6);
    expect(snap.containers.every((c) => c.project === "langfuse-local")).toBe(true);
    const web = snap.containers.find((c) => c.name === "langfuse-local-langfuse-web-1");
    expect(web?.health).toBe("none");
    expect(web?.cpuPct).toBeCloseTo(105.08);
    expect(web?.memBytes).toBe(Math.round(161.4 * 1024 ** 2));
    expect(web?.memPct).toBeCloseTo(1.03);
    expect(web?.rxBytes).toBe(114_000);
    expect(web?.txBytes).toBe(12_000);
    expect(web?.image).toBe("docker.langfuse.com/langfuse/langfuse:4");
    const healthy = snap.containers.filter((c) => c.health === "healthy").map((c) => c.name);
    expect(healthy.length).toBe(4);
    expect(snap.containers.filter((c) => c.health === "none").length).toBe(2);
  });

  test("sem docker: lista vazia; linha ilegível é ignorada", () => {
    expect(snap.containers.length).toBe(6);
    expect(parseProbe(PROBE, VM.projects).containers).toEqual([]);
    const broken = PROBE.replace("### containers\n", "### containers\n{não é json\n");
    expect(parseProbe(broken, VM.projects).containers).toEqual([]);
  });
});

describe("script de leitura", () => {
  const script = buildScript(VM.projects);

  test("só leitura: nenhuma palavra de escrita/controle nem redirecionamento para arquivo", () => {
    expect(script).not.toMatch(/\b(sudo|restart|stop|start|kill|rm|exec)\b/i);
    const noDevNull = script.replace(/2?>\s*\/dev\/null/g, "").replace(/2>&1/g, "");
    expect(noDevNull).not.toMatch(/>/);
  });

  test("contém as seções e comandos esperados", () => {
    for (const s of ["### host", "### loadavg", "### meminfo", "### uptime", "### df", "### services", "### show", "### ports", "### containers", "### container-stats", "### journal os-study-planner", "### journal cliproxy", "### stat", "### netdev", "### git os-study-planner", "### health os-study-planner"]) {
      expect(script).toContain(s);
    }
    expect(script).toContain("git -C \"$HOME\"/'os-study-planner' log -1 --format=%h%x09%cI%x09%s");
    expect(script).toContain("curl -s -o /dev/null -w '%{http_code}' -m 3 'http://127.0.0.1:3001/'");
    expect(script).toContain("-o short-iso --no-pager");
    expect(script).not.toContain("### health cliproxy");
    expect(script).toContain("-p MainPID");
  });

  test("nomes inválidos são descartados e aspas simples são seguras", () => {
    const evil = buildScript([
      { name: "a;b", service: "x$(id)" },
      { name: "p", service: "p", dir: "~/it's", health: "http://h/'; id; '" },
    ]);
    expect(evil).not.toContain("x$(id)");
    expect(evil).not.toContain("a;b");
    expect(evil).toContain("\"$HOME\"/'it'\\''s'");
    expect(evil).toContain("'http://h/'\\''; id; '\\'''");
  });
});

describe("redação", () => {
  test("linhas reais do journal do cliproxy com valores simulados", () => {
    const lines = [
      "2026-10-05T19:36:07+00:00 planner env[7392]: Saving credentials to /home/ubuntu/cliproxy/auth/claude-maria.silva@example.com.json",
      "2026-10-05T19:36:07+00:00 planner env[7392]: [info ] [events.go:141] auth file changed (CREATE): maria.silva@example.com, processing incrementally",
      "2026-10-05T19:36:07+00:00 planner env[7392]: Authentication successful! Token saved to /home/ubuntu/cliproxy/auth/claude-maria.silva@example.com.json",
    ].map(redact);
    expect(lines[0]).toContain("/home/ubuntu/cliproxy/auth/<redigido>");
    expect(lines[1]).toContain("<email>");
    expect(lines.join("\n")).not.toMatch(/maria|example\.com|claude-/);
  });

  test("Bearer, sk-, chaves com key/token/secret/password", () => {
    expect(redact("Authorization: Bearer abc.DEF-123_x")).toBe("Authorization: Bearer <redigido>");
    expect(redact("usando sk-ant-api03-ABCDEFG123456 agora")).not.toContain("ABCDEFG");
    expect(redact("api_key=abc123 ok")).toBe("api_key=<redigido> ok");
    expect(redact('{"token": "abc123"}')).toBe('{"token": "<redigido>"}');
    expect(redact("password: hunter2")).toBe("password: <redigido>");
    expect(redact("client_secret=zzz&x=1")).toContain("client_secret=<redigido>");
  });

  test("o coletor redige logs, rótulos e commits", async () => {
    const dirty = PROBE.replace("<email>, processing", "joao@corp.com, processing")
      .replace("### stat", "2026-10-05T19:40:00+00:00 planner env[7392]: api_key=SEGREDO Bearer tok123 /home/ubuntu/cliproxy/auth/joao@corp.com.json\n### stat")
      .replace("### containers\n", `### containers\n${JSON.stringify({ Names: "c1", Image: "i", State: "running", Labels: "owner=joao@corp.com,com.docker.compose.project=p" })}\n`);
    const res = await collectVm(VM, async () => ok(dirty), () => 1000);
    const text = JSON.stringify(res);
    expect(text).not.toMatch(/joao|corp\.com|SEGREDO|tok123/);
    expect(text).toContain("<redigido>");
  });
});

describe("redação x nomes de unidade systemd (critério 9)", () => {
  test("runningUnits preserva user@1000.service e getty@tty1.service; e-mail em log continua redigido", async () => {
    const probe = PROBE.replace(/### services\n/, "### services\nuser@1000.service\ngetty@tty1.service\n");
    const res = await collectVm(VM, async () => ok(probe), () => 1000);
    expect(res.snapshot?.runningUnits).toContain("user@1000.service");
    expect(res.snapshot?.runningUnits).toContain("getty@tty1.service");
    // a fixture já traz 3 `<email>` literais na seção de serviços (capturada redigida); nenhum a mais
    const fixtureLiterals = parseProbe(PROBE, VM.projects).runningUnits.filter((u) => u === "<email>").length;
    expect(res.snapshot?.runningUnits.filter((u) => u === "<email>").length).toBe(fixtureLiterals);
    expect(res.snapshot?.runningUnits.length).toBe(parseProbe(probe, VM.projects).runningUnits.length);
    // texto livre: e-mail de verdade segue redigido, inclusive ao lado de nome de unidade
    expect(redact("auth file changed: joao@corp.com")).toBe("auth file changed: <email>");
    expect(redact("falha em user@1000.service por joao@corp.com")).toBe("falha em user@1000.service por <email>");
    const dirty = probe.replace("### stat", "2026-10-05T19:40:00+00:00 planner env[7392]: login joao@corp.com\n### stat");
    const out = JSON.stringify((await collectVm(VM, async () => ok(dirty), () => 1000)).snapshot);
    expect(out).not.toContain("joao@corp.com");
    expect(out).toContain("<email>");
  });
});

describe("coletor: estados", () => {
  const now = (): number => 1_700_000_000_000;

  test("ok com motivo", async () => {
    const r = await collectVm(VM, async () => ok(withHealth(PROBE, "200")), now);
    expect(r).toMatchObject({ estado: "ok", name: "planner", coletadoEm: "2023-11-14T22:13:20.000Z" });
    expect(r.motivo.length).toBeGreaterThan(0);
    expect(r.snapshot?.projects.length).toBe(2);
  });

  test("o script vai como argumento único para o host configurado", async () => {
    const calls: [string, string][] = [];
    await collectVm(VM, async (h, s) => (calls.push([h, s]), ok(PROBE)), now);
    expect(calls).toEqual([["planner", buildScript(VM.projects)]]);
  });

  test("degradada: saúde HTTP 500, contêiner exited, disco > 90%, memória < 10%", async () => {
    const http = await collectVm(VM, async () => ok(withHealth(PROBE, "500")), now);
    expect(http.estado).toBe("degradada");
    expect(http.motivo).toContain("500");

    const exited = PROBE.replace("### containers\n", `### containers\n${JSON.stringify({ Names: "db", Image: "pg", State: "exited", Status: "Exited (1)" })}\n`);
    const c = await collectVm(VM, async () => ok(exited), now);
    expect(c.estado).toBe("degradada");
    expect(c.motivo).toContain("db");

    const unhealthy = PROBE.replace("### containers\n", `### containers\n${JSON.stringify({ Names: "db", Image: "pg", State: "running", HealthStatus: "unhealthy" })}\n`);
    expect((await collectVm(VM, async () => ok(unhealthy), now)).estado).toBe("degradada");

    const disk = PROBE.replace("13% /", "95% /");
    const d = await collectVm(VM, async () => ok(disk), now);
    expect(d.estado).toBe("degradada");
    expect(d.motivo).toContain("disco");

    const mem = PROBE.replace("MemAvailable:     493844 kB", "MemAvailable:      50000 kB");
    const m = await collectVm(VM, async () => ok(mem), now);
    expect(m.estado).toBe("degradada");
    expect(m.motivo).toContain("memória");
  });

  test("degradada: serviço do projeto inativo", async () => {
    const down = PROBE.replace("ActiveState=active\nSubState=running\nActiveEnterTimestamp=Sun 2026-10-04 18:12:31 UTC", "ActiveState=failed\nSubState=failed\nActiveEnterTimestamp=");
    const r = await collectVm(VM, async () => ok(down), now);
    expect(r.estado).toBe("degradada");
    expect(r.motivo).toContain("cliproxy");
  });

  test("erro de autenticação: exit 255 + Permission denied", async () => {
    const r = await collectVm(VM, async () => ({ code: 255, stdout: "", stderr: "ubuntu@x: Permission denied (publickey)." }), now);
    expect(r).toMatchObject({ estado: "erro de autenticação", snapshot: null });
    expect(r.motivo.length).toBeGreaterThan(0);
  });

  test("inacessível: timeout, exit ≠ 0 e exceção do runner (nunca lança)", async () => {
    const t = await collectVm(VM, async () => ({ code: 143, stdout: "", stderr: "", timedOut: true }), now);
    expect(t).toMatchObject({ estado: "inacessível", snapshot: null });
    expect(t.motivo).toContain("timeout");
    const refused = await collectVm(VM, async () => ({ code: 255, stdout: "", stderr: "ssh: connect to host x port 22: Connection refused" }), now);
    expect(refused.estado).toBe("inacessível");
    expect(refused.motivo).toContain("Connection refused");
    const boom = await collectVm(VM, async () => { throw new Error("spawn falhou"); }, now);
    expect(boom.estado).toBe("inacessível");
  });
});

describe("API /api/vms", () => {
  const config: Config = { port: 0, projects: [], vms: [VM] };

  function setup(stdout: () => string = () => PROBE): { get: (p: string) => Response; calls: () => number; tick: (ms: number) => void } {
    let calls = 0;
    let clock = 1_700_000_000_000;
    const ssh: SshRunner = async () => {
      calls++;
      return ok(stdout());
    };
    const app = createServer(config, join(tmp, "public"), { ssh, now: () => clock });
    return {
      get: (p) => fx(app, new Request(`http://localhost${p}`)),
      calls: () => calls,
      tick: (ms) => {
        clock += ms;
      },
    };
  }

  test("lista, detalhe, cache de 10 s e coleta nova depois", async () => {
    const s = setup();
    const res = s.get("/api/vms");
    expect(res.status).toBe(200);
    const list = (await res.json()) as Array<Record<string, unknown>>;
    expect(list.length).toBe(1);
    expect(list[0]).toMatchObject({
      name: "planner",
      estado: "ok",
      projetos: { total: 2, porEstado: { ok: 2 } },
      conteineres: { total: 0, porEstado: {} },
      recursos: { cpuPct: null, memTotal: 976904 * 1024, memDisponivel: 493844 * 1024, load1: 0.04, discoPct: 13 },
    });
    expect(typeof list[0]?.motivo).toBe("string");
    expect(typeof list[0]?.coletadoEm).toBe("string");

    s.tick(5000);
    const detail = (await s.get("/api/vms/planner").json()) as { snapshot: { projects: unknown[] } };
    expect(detail.snapshot.projects.length).toBe(2);
    expect(s.calls()).toBe(1);

    s.tick(5001);
    await s.get("/api/vms/planner").json();
    expect(s.calls()).toBe(2);
  });

  test("requisições concorrentes compartilham uma coleta", async () => {
    const s = setup();
    await Promise.all([s.get("/api/vms").json(), s.get("/api/vms/planner").json(), s.get("/api/vms/planner/series").json()]);
    expect(s.calls()).toBe(1);
  });

  test("VM desconhecida = 404, sem ssh", async () => {
    const s = setup();
    expect(s.get("/api/vms/nada").status).toBe(404);
    expect(s.get("/api/vms/nada/series").status).toBe(404);
    expect(s.get("/api/vms/planner/outra").status).toBe(404);
    expect(s.calls()).toBe(0);
  });

  test("detalhe limita logs a 20 linhas por serviço", async () => {
    const extra = Array.from({ length: 40 }, (_, i) => `2026-10-05T20:00:${String(i).padStart(2, "0")}+00:00 planner bun[30994]: linha ${i}`).join("\n");
    const big = PROBE.replace("### journal os-study-planner\n", `### journal os-study-planner\n${extra}\n`);
    const s = setup(() => big);
    const d = (await s.get("/api/vms/planner").json()) as { snapshot: { projects: { log: string[] }[] } };
    expect(parseProbe(big, VM.projects).projects[0]?.log.length).toBeGreaterThan(40);
    expect(d.snapshot.projects[0]?.log.length).toBe(20);
    expect(d.snapshot.projects[0]?.log).toEqual(parseProbe(big, VM.projects).projects[0]?.log.slice(-20));
  });

  test("VM inacessível: 200 com estado e motivo", async () => {
    const ssh: SshRunner = async () => ({ code: 255, stdout: "", stderr: "Permission denied (publickey)" });
    const app = createServer(config, join(tmp, "public"), { ssh, now: () => 5 });
    const res = fx(app, new Request("http://localhost/api/vms/planner"));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ estado: "erro de autenticação", snapshot: null });
  });

  test("sem [[vms]]: lista vazia", async () => {
    const app = createServer({ port: 0, projects: [] }, join(tmp, "public"));
    expect(await fx(app, new Request("http://localhost/api/vms")).json()).toEqual([]);
  });
});

describe("histórico e /series", () => {
  const advanced = PROBE.replace("cpu  43596 5922 23016 21838021 16631 0 462 85544 0 0", "cpu  44596 5922 23016 21847021 16631 0 462 85544 0 0")
    .replace("602422008  334549", "612422008  334549")
    .replace("315886904  448606", "320886904  448606");

  test("CPU % e rede/s a partir de duas coletas; primeira sem taxa", async () => {
    const probes = [PROBE, advanced];
    let i = 0;
    let clock = 0;
    const ssh: SshRunner = async () => ok(probes[Math.min(i++, 1)] ?? PROBE);
    const app = createServer({ port: 0, projects: [], vms: [VM] }, join(tmp, "public"), { ssh, now: () => clock });
    const series = async (): Promise<Record<string, unknown>> => (await fx(app, new Request("http://localhost/api/vms/planner/series")).json()) as Record<string, unknown>;

    const first = await series();
    expect(first.cpu).toEqual([null]);
    expect(first.rx).toEqual([null]);
    expect(first.tx).toEqual([null]);

    clock = 10_000;
    const second = await series();
    // Δtotal=10000, Δidle=9000, Δiowait=0 → 10 %.
    expect((second.cpu as number[])[1]).toBeCloseTo(10);
    // +10 MB rx e +5 MB tx em 10 s (lo e tailscale0 inalterados).
    expect((second.rx as number[])[1]).toBeCloseTo(1_000_000);
    expect((second.tx as number[])[1]).toBeCloseTo(500_000);
    expect(second.t).toEqual([0, 10_000]);
    expect((second.mem as number[])[0]).toBe((976904 - 493844) * 1024);
    expect((second.load1 as number[])[0]).toBe(0.04);
  });

  test("séries por contêiner", async () => {
    const probe = PROBE.replace("### containers\n", `### containers\n${PS}\n### container-stats\n${STATS}\n`);
    const ssh: SshRunner = async () => ok(probe);
    const app = createServer({ port: 0, projects: [], vms: [VM] }, join(tmp, "public"), { ssh, now: () => 0 });
    const s = (await fx(app, new Request("http://localhost/api/vms/planner/series")).json()) as {
      containers: Record<string, { cpu: number[]; mem: number[] }>;
    };
    expect(Object.keys(s.containers).length).toBe(6);
    expect(s.containers["langfuse-local-langfuse-web-1"]?.cpu).toEqual([105.08]);
    expect(s.containers["langfuse-local-langfuse-web-1"]?.mem?.[0]).toBe(Math.round(161.4 * 1024 ** 2));
  });

  test("/series limita a 360 coletas", async () => {
    let clock = 0;
    const ssh: SshRunner = async () => ok(PROBE);
    const app = createServer({ port: 0, projects: [], vms: [VM] }, join(tmp, "public"), { ssh, now: () => clock });
    let last: { t: number[]; cpu: unknown[]; containers: Record<string, unknown> } = { t: [], cpu: [], containers: {} };
    for (let n = 0; n < 400; n++) {
      clock = n * 11_000;
      last = (await fx(app, new Request("http://localhost/api/vms/planner/series")).json()) as typeof last;
    }
    expect(last.t.length).toBe(360);
    expect(last.cpu.length).toBe(360);
    expect(last.t[0]).toBe(40 * 11_000);
    expect(last.t[359]).toBe(399 * 11_000);
  });
});
