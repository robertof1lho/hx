import { describe, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("preload aponta TMPDIR/os.tmpdir() para o diretório base único", () => {
  const base = process.env.HX_TEST_TMP_BASE ?? "";
  expect(base).toContain("hx-bun-test-");
  expect(tmpdir()).toBe(base);
  expect(mkdtempSync(join(tmpdir(), "x-")).startsWith(base)).toBe(true);
});

// ADR-0027 / SPEC-0014 W6: POSIX file modes (chmod 000) do not exist on Windows.
test.skipIf(process.platform === "win32")(
  "clean:tmp remove antigos (inclusive modo 000) e preserva recentes/alheios",
  async () => {
    const d = mkdtempSync(join(tmpdir(), "clean-"));
    const velho = join(d, "ai-jail-deny-dir.1.2.0");
    mkdirSync(join(velho, "x"), { recursive: true });
    chmodSync(velho, 0o000);
    const old = new Date(Date.now() - 3 * 3600_000);
    utimesSync(velho, old, old);
    mkdirSync(join(d, "hx-recente"));
    mkdirSync(join(d, "outro"));
    const p = Bun.spawn(["node", "scripts/clean-tmp.mjs"], {
      cwd: join(import.meta.dir, ".."),
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
      env: { ...process.env, HX_CLEAN_TMP_DIR: d },
    });
    const code = await p.exited;
    // Falha explica a si mesma (no CI só se via o timeout de 5 s).
    const saida = `${await new Response(p.stdout).text()}${await new Response(p.stderr).text()}`;
    expect({ code, removido: !existsSync(velho), saida }).toMatchObject({
      code: 0,
      removido: true,
    });
    expect(existsSync(join(d, "hx-recente"))).toBe(true);
    expect(existsSync(join(d, "outro"))).toBe(true);
  },
  30_000,
);

// ADR-0027 / SPEC-0014 W6: MSYS sh rewrites TMPDIR to a POSIX path on Windows.
test.skipIf(process.platform === "win32")("subprocesso herda TMPDIR", async () => {
  const p = Bun.spawn(["sh", "-c", "echo $TMPDIR"], { stdout: "pipe" });
  expect((await new Response(p.stdout).text()).trim()).toBe(process.env.HX_TEST_TMP_BASE ?? "");
});

test("após uma amostra de testes com mkdtemp o base é removido ao final", async () => {
  const root = join(import.meta.dir, "..");
  const real = mkdtempSync(join(tmpdir(), "real-"));
  const sample = join(real, "amostra.test.ts");
  writeFileSync(
    sample,
    `import {test,expect} from "bun:test";import {mkdtempSync,writeFileSync} from "node:fs";import {tmpdir} from "node:os";import {join} from "node:path";
test("a",()=>{const d=mkdtempSync(join(tmpdir(),"hx-lixo-"));writeFileSync(join(d,"f"),"1");console.log("BASE="+process.env.HX_TEST_TMP_BASE);expect(1).toBe(1)});`,
  );
  try {
    const p = Bun.spawn(["bun", "test", "--preload", join(root, "test/preload.ts"), sample], {
      cwd: root,
      stdout: "pipe",
      stderr: "pipe",
      env: { ...process.env, HX_TEST_REAL_TMPDIR: real },
    });
    const out = (await new Response(p.stdout).text()) + (await new Response(p.stderr).text());
    await p.exited;
    const base = /BASE=(\S+)/.exec(out)?.[1] ?? "";
    expect(base.startsWith(real)).toBe(true);
    expect(existsSync(base)).toBe(false);
  } finally {
    rmSync(real, { recursive: true, force: true });
  }
});

// S6: o afterAll global roda ao fim de CADA passada do `--rerun-each`, mas o preload roda uma
// vez só; apagar o base ali deixava as passadas seguintes sem TMPDIR (ENOENT no mkdtemp,
// inclusive no topo do módulo, que roda antes de qualquer beforeAll).
// A detecção do `--rerun-each` lê /proc (Linux) ou, sem ele, o `ps` (macOS). As duas rotas
// rodam aqui, para o caminho do macOS não depender de um runner macOS para ser exercitado.
describe.each([
  ["/proc", {}],
  ["ps (sem /proc, como no macOS)", { HX_TEST_NO_PROC: "1" }],
])("--rerun-each via %s", (_rota, extraEnv) => {
  test("o base continua utilizável em todas as passadas e termina vazio", () =>
    rerunEachScenario(extraEnv));
});

async function rerunEachScenario(extraEnv: Record<string, string>): Promise<void> {
  const root = join(import.meta.dir, "..");
  const real = mkdtempSync(join(tmpdir(), "real-"));
  const sample = join(real, "rerun.test.ts");
  writeFileSync(
    sample,
    `import {test} from "bun:test";import {mkdtempSync} from "node:fs";import {tmpdir} from "node:os";import {join} from "node:path";
const topo=mkdtempSync(join(tmpdir(),"hx-topo-"));
test("a",()=>{mkdtempSync(join(topo,"x-"));console.log("BASE="+process.env.HX_TEST_TMP_BASE)});`,
  );
  try {
    const p = Bun.spawn(
      ["bun", "test", "--preload", join(root, "test/preload.ts"), "--rerun-each", "3", sample],
      {
        cwd: root,
        stdout: "pipe",
        stderr: "pipe",
        env: { ...process.env, HX_TEST_REAL_TMPDIR: real, ...extraEnv },
      },
    );
    const out = (await new Response(p.stdout).text()) + (await new Response(p.stderr).text());
    const code = await p.exited;
    // Só o código de saída esconde a causa: este teste quebrou só no macOS (Build Portable, 8
    // merges seguidos) sem dizer por quê. Falhar com a saída do `bun test` filho.
    if (code !== 0) throw new Error(`bun test filho saiu com ${code}:\n${out}`);
    expect(out).toMatch(/\b3 pass/);
    const base = /BASE=(\S+)/.exec(out)?.[1] ?? "";
    expect(base.startsWith(real)).toBe(true);
    expect(readdirSync(base)).toEqual([]);
  } finally {
    rmSync(real, { recursive: true, force: true });
  }
}

test("preload isola HX_HOME dentro do base, mesmo com um HX_HOME herdado", async () => {
  const base = process.env.HX_TEST_TMP_BASE ?? "";
  expect(process.env.HX_HOME).toBe(join(base, "hx-home"));
  if (process.env.HX_TEST_INNER_HXHOME) return; // a execução aninhada abaixo só confere a linha acima
  const p = Bun.spawn(
    [process.execPath, "test", "test/preload.test.ts", "-t", "preload isola HX_HOME"],
    {
      cwd: join(import.meta.dir, ".."),
      stdout: "pipe",
      stderr: "pipe",
      env: { ...process.env, HX_HOME: "/home/operador/.hx", HX_TEST_INNER_HXHOME: "1" },
    },
  );
  const [out, err, code] = await Promise.all([
    new Response(p.stdout).text(),
    new Response(p.stderr).text(),
    p.exited,
  ]);
  expect({ code, saida: `${out}${err}`.slice(-2000) }).toMatchObject({ code: 0 });
}, 30_000);
