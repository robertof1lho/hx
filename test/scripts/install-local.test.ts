// scripts/install-local.mjs: depois de um merge no main, reconstrói o binário e troca o
// `~/.local/bin/hx-exe` do operador de forma atômica. Aqui o build fica de fora (`--skip-build`)
// e o "binário" novo é um script de shell que imprime uma versão — o contrato testado é a
// verificação, o backup único e a troca por rename. O hook post-merge e o install.sh rodam
// contra um repositório git temporário.
import { describe, expect, it } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "..", "..");
const SCRIPT = join(ROOT, "scripts", "install-local.mjs");
const HOOK = join(ROOT, "scripts", "git-hooks", "post-merge");
const INSTALL_HOOKS = join(ROOT, "scripts", "git-hooks", "install.sh");

/** Ambiente sem `CI` (a suíte roda na CI também) e sem variáveis git herdadas. */
function cleanEnv(extra: Record<string, string> = {}): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v === undefined || k === "CI" || k.startsWith("GIT_") || k === "HX_INSTALL_DEST") continue;
    env[k] = v;
  }
  return { ...env, ...extra };
}

function fakeBinary(dir: string, name: string, script: string): string {
  const p = join(dir, name);
  writeFileSync(p, `#!/bin/sh\n${script}\n`);
  chmodSync(p, 0o755);
  return p;
}

const versionBin = (dir: string, name: string, v: string): string =>
  fakeBinary(dir, name, `[ "$1" = version ] && { echo "hx version ${v}"; exit 0; }\nexit 3`);

function run(args: string[], env: Record<string, string> = {}) {
  const r = Bun.spawnSync(["bun", SCRIPT, ...args], { cwd: ROOT, env: cleanEnv(env) });
  return { code: r.exitCode, out: r.stdout.toString() + r.stderr.toString() };
}

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "hx-install-local-"));
  const bin = join(dir, "bin");
  mkdirSync(bin);
  const dest = join(bin, "hx-exe");
  return { dir, bin, dest };
}

describe("scripts/install-local.mjs", () => {
  it("instala num destino vazio, sem backup, e imprime a versão nova", () => {
    const { dir, dest } = setup();
    const src = versionBin(dir, "novo", "0.2.0");
    const r = run(["--skip-build", "--from", src, "--dest", dest]);
    expect(r.code).toBe(0);
    expect(readFileSync(dest, "utf-8")).toBe(readFileSync(src, "utf-8"));
    expect(statSync(dest).mode & 0o777).toBe(0o755);
    expect(existsSync(`${dest}.prev`)).toBe(false);
    expect(r.out).toContain("(nenhum) → 0.2.0");
  });

  it("guarda exatamente um backup .prev, troca por rename (inode novo) e imprime antiga → nova", () => {
    const { dir, bin, dest } = setup();
    const v1 = versionBin(dir, "v1", "0.1.0");
    const v2 = versionBin(dir, "v2", "0.2.0");
    const v3 = versionBin(dir, "v3", "0.3.0");
    expect(run(["--skip-build", "--from", v1, "--dest", dest]).code).toBe(0);
    const inode1 = statSync(dest).ino;

    const r2 = run(["--skip-build", "--from", v2, "--dest", dest]);
    expect(r2.code).toBe(0);
    expect(r2.out).toContain("0.1.0 → 0.2.0");
    expect(statSync(dest).ino).not.toBe(inode1); // rename, não escrita no lugar
    expect(readFileSync(`${dest}.prev`, "utf-8")).toBe(readFileSync(v1, "utf-8"));

    const r3 = run(["--skip-build", "--from", v3, "--dest", dest]);
    expect(r3.code).toBe(0);
    expect(r3.out).toContain("0.2.0 → 0.3.0");
    expect(readFileSync(dest, "utf-8")).toBe(readFileSync(v3, "utf-8"));
    expect(readFileSync(`${dest}.prev`, "utf-8")).toBe(readFileSync(v2, "utf-8"));
    // um backup só e nenhum temporário largado no diretório
    expect(readdirSync(bin).sort()).toEqual(["hx-exe", "hx-exe.prev"]);
  });

  it("o destino nunca some durante a troca", async () => {
    const { dir, dest } = setup();
    // binário novo grande o bastante para a cópia levar algum tempo
    const big = versionBin(dir, "big", "0.2.0");
    writeFileSync(big, `${readFileSync(big, "utf-8")}\n#${"x".repeat(32 * 1024 * 1024)}\n`);
    expect(
      run(["--skip-build", "--from", versionBin(dir, "v1", "0.1.0"), "--dest", dest]).code,
    ).toBe(0);

    let missing = 0;
    let checks = 0;
    const proc = Bun.spawn(["bun", SCRIPT, "--skip-build", "--from", big, "--dest", dest], {
      cwd: ROOT,
      env: cleanEnv(),
      stdout: "pipe",
      stderr: "pipe",
    });
    let done = false;
    proc.exited.then(() => {
      done = true;
    });
    while (!done) {
      checks++;
      if (!existsSync(dest)) missing++;
      await Bun.sleep(0);
    }
    expect(await proc.exited).toBe(0);
    expect(checks).toBeGreaterThan(10);
    expect(missing).toBe(0);
  });

  it("HX_INSTALL_DEST define o destino quando não há --dest", () => {
    const { dir, dest } = setup();
    const r = run(["--skip-build", "--from", versionBin(dir, "v", "0.2.0")], {
      HX_INSTALL_DEST: dest,
    });
    expect(r.code).toBe(0);
    expect(existsSync(dest)).toBe(true);
  });

  it("recusa um binário que falha no `version`: destino e backup intactos, sem temporário", () => {
    const { dir, bin, dest } = setup();
    const v1 = versionBin(dir, "v1", "0.1.0");
    expect(run(["--skip-build", "--from", v1, "--dest", dest]).code).toBe(0);
    const before = readFileSync(dest, "utf-8");
    const broken = fakeBinary(dir, "quebrado", 'echo "boom" >&2\nexit 1');

    const r = run(["--skip-build", "--from", broken, "--dest", dest]);
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("version");
    expect(readFileSync(dest, "utf-8")).toBe(before);
    expect(readdirSync(bin)).toEqual(["hx-exe"]);
  });

  it("recusa quando o binário de origem não existe", () => {
    const { dir, dest } = setup();
    const r = run(["--skip-build", "--from", join(dir, "nao-existe"), "--dest", dest]);
    expect(r.code).not.toBe(0);
    expect(existsSync(dest)).toBe(false);
  });

  it("com CI definido sai 0 com um aviso e não toca no destino", () => {
    const { dir, dest } = setup();
    const r = run(["--skip-build", "--from", versionBin(dir, "v", "0.2.0"), "--dest", dest], {
      CI: "true",
    });
    expect(r.code).toBe(0);
    expect(r.out).toContain("CI");
    expect(existsSync(dest)).toBe(false);
  });

  it("package.json expõe `install:local`", () => {
    const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf-8")) as {
      scripts: Record<string, string>;
    };
    expect(pkg.scripts["install:local"]).toBe("bun scripts/install-local.mjs");
  });

  it("reaproveita scripts/build.mjs em vez de duplicar o build", () => {
    const src = readFileSync(SCRIPT, "utf-8");
    expect(src).toContain("build.mjs");
    expect(src).not.toContain("Bun.build(");
  });
});

// ---------------------------------------------------------------- hook post-merge

function git(cwd: string, args: string[], env: Record<string, string> = {}) {
  const r = Bun.spawnSync(
    ["git", "-c", "user.name=t", "-c", "user.email=t@t", "-c", "init.defaultBranch=main", ...args],
    { cwd, env: cleanEnv(env) },
  );
  return { code: r.exitCode, out: r.stdout.toString() + r.stderr.toString() };
}

/** Repo temporário com o hook real e um install-local falso que grava um marcador. */
function hookRepo(fakeInstall: (marker: string) => string) {
  const dir = mkdtempSync(join(tmpdir(), "hx-post-merge-"));
  const marker = join(dir, "marker");
  const repo = join(dir, "repo");
  const home = join(dir, "home");
  mkdirSync(join(repo, "scripts", "git-hooks"), { recursive: true });
  mkdirSync(home);
  writeFileSync(join(repo, "scripts", "git-hooks", "post-merge"), readFileSync(HOOK, "utf-8"));
  chmodSync(join(repo, "scripts", "git-hooks", "post-merge"), 0o755);
  writeFileSync(join(repo, "scripts", "install-local.mjs"), fakeInstall(marker));
  const env = { HOME: home, XDG_STATE_HOME: "" };
  git(repo, ["init", "-q"], env);
  git(repo, ["config", "core.hooksPath", "scripts/git-hooks"], env);
  git(repo, ["add", "."], env);
  git(repo, ["commit", "-qm", "init"], env);
  git(repo, ["checkout", "-qb", "feat"], env);
  writeFileSync(join(repo, "a.txt"), "a\n");
  git(repo, ["add", "."], env);
  git(repo, ["commit", "-qm", "feat"], env);
  return {
    dir,
    repo,
    home,
    env,
    marker,
    log: join(home, ".local", "state", "hx", "install-local.log"),
  };
}

async function waitFor(p: string, ms = 5000): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (existsSync(p)) return true;
    await Bun.sleep(25);
  }
  return existsSync(p);
}

const markerInstall = (marker: string, extra = "") =>
  `import { writeFileSync } from "node:fs";\n${extra}\nwriteFileSync(${JSON.stringify(marker)}, "ok");\nconsole.log("instalado");\n`;

describe("scripts/git-hooks/post-merge", () => {
  it("no main, roda o install-local em segundo plano e grava o log", async () => {
    const h = hookRepo((m) => markerInstall(m));
    git(h.repo, ["checkout", "-q", "main"], h.env);
    const r = git(h.repo, ["merge", "--no-ff", "-qm", "merge", "feat"], h.env);
    expect(r.code).toBe(0);
    expect(await waitFor(h.marker)).toBe(true);
    expect(await waitFor(h.log)).toBe(true);
    await Bun.sleep(200);
    expect(readFileSync(h.log, "utf-8")).toContain("instalado");
  });

  it("fora do main não roda", async () => {
    const h = hookRepo((m) => markerInstall(m));
    git(h.repo, ["checkout", "-qb", "outra", "main"], h.env);
    const r = git(h.repo, ["merge", "--no-ff", "-qm", "merge", "feat"], h.env);
    expect(r.code).toBe(0);
    await Bun.sleep(800);
    expect(existsSync(h.marker)).toBe(false);
  });

  it("não espera o install terminar e não reprova o merge quando ele falha", async () => {
    const h = hookRepo((m) => `${markerInstall(m, "await Bun.sleep(2500);")}process.exit(1);\n`);
    git(h.repo, ["checkout", "-q", "main"], h.env);
    const t0 = Date.now();
    const r = git(h.repo, ["merge", "--no-ff", "-qm", "merge", "feat"], h.env);
    const elapsed = Date.now() - t0;
    expect(r.code).toBe(0);
    expect(elapsed).toBeLessThan(2000);
    expect(existsSync(h.marker)).toBe(false); // ainda rodando
    expect(await waitFor(h.marker)).toBe(true);
  });

  it("o hook sempre termina com 0, mesmo sem bun", () => {
    const h = hookRepo((m) => markerInstall(m));
    git(h.repo, ["checkout", "-q", "main"], h.env);
    const r = Bun.spawnSync(["/bin/sh", join(h.repo, "scripts", "git-hooks", "post-merge"), "0"], {
      cwd: h.repo,
      env: { ...cleanEnv(h.env), PATH: "/usr/bin:/bin", HX_BUN: join(h.dir, "nao-existe") },
    });
    expect(r.exitCode).toBe(0);
  });
});

describe("scripts/git-hooks/install.sh", () => {
  function repo() {
    const dir = mkdtempSync(join(tmpdir(), "hx-hooks-install-"));
    git(dir, ["init", "-q"]);
    return dir;
  }
  const install = (cwd: string) => {
    const r = Bun.spawnSync(["/bin/sh", INSTALL_HOOKS], { cwd, env: cleanEnv() });
    return { code: r.exitCode, out: r.stdout.toString() + r.stderr.toString() };
  };
  const hooksPath = (cwd: string) =>
    git(cwd, ["config", "--local", "--get", "core.hooksPath"]).out.trim();

  it("aponta core.hooksPath para scripts/git-hooks só neste clone, e é idempotente", () => {
    const dir = repo();
    expect(install(dir).code).toBe(0);
    expect(hooksPath(dir)).toBe("scripts/git-hooks");
    expect(install(dir).code).toBe(0);
    expect(hooksPath(dir)).toBe("scripts/git-hooks");
  });

  it("recusa sobrescrever um core.hooksPath já configurado com outro valor", () => {
    const dir = repo();
    git(dir, ["config", "core.hooksPath", ".husky"]);
    const r = install(dir);
    expect(r.code).not.toBe(0);
    expect(r.out).toContain(".husky");
    expect(hooksPath(dir)).toBe(".husky");
  });
});
