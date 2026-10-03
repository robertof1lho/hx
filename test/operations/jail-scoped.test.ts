// SPEC-0011 F31 / SPEC-0013 Q44: o jail do worker honra caminho de verdade (ai-jail REAL).
// O `--lockdown` do ai-jail 1.21 descarta --map/--rw-map; o worker usa o jail por caminho
// (`scopedMountPlan`). Cada teste abaixo é uma prova de kernel, não de string de argv.
// Pulados sem o binário (o CI não o tem).
import { expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { JailOperations, jailAvailable } from "../../src/operations/jail.ts";

const hasJail = jailAvailable();

interface Fx {
  root: string;
  fora: string;
  cleanup(): void;
}

/** Projeto com src/, docs/, test/, um segredo na raiz e outro em docs/, e um diretório fora. */
function fixture(): Fx {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "hx-scoped-")));
  const fora = realpathSync(mkdtempSync(join(tmpdir(), "hx-scoped-fora-")));
  for (const d of ["src/gen", "docs", "test"]) mkdirSync(join(root, d), { recursive: true });
  writeFileSync(join(root, "src", "a.ts"), "export const a = 1;\n");
  writeFileSync(join(root, "src", "gen", "g.ts"), "export const g = 1;\n");
  writeFileSync(join(root, "docs", "d.md"), "# d\n");
  writeFileSync(join(root, "README.md"), "# readme\n");
  writeFileSync(join(root, ".env"), "TOKEN=raiz-secreto\n");
  writeFileSync(join(root, "docs", ".env"), "TOKEN=docs-secreto\n");
  writeFileSync(join(root, "docs", "deploy.pem"), "-----BEGIN PRIVATE KEY-----\n");
  writeFileSync(join(fora, "alvo.txt"), "fora-do-projeto\n");
  return {
    root,
    fora,
    cleanup: () => {
      rmSync(root, { recursive: true, force: true });
      rmSync(fora, { recursive: true, force: true });
    },
  };
}

const caps = (over: Record<string, unknown> = {}) => ({
  readPaths: ["src/**", "docs/**"],
  writePaths: ["docs/**"],
  mounts: [],
  envAllowlist: [],
  ...over,
});

test.skipIf(!hasJail)(
  "F31.11 ai-jail real: escreve em write_paths e NÃO escreve em src/, raiz nem README (efeito no disco)",
  async () => {
    const fx = fixture();
    try {
      const ops = new JailOperations(fx.root).forWorker(caps());
      expect((await ops.run("cat src/a.ts", 30)).stdout).toContain("a = 1"); // controle: o jail sobe e lê
      expect((await ops.run("echo novo > docs/novo.md", 30)).exitCode).toBe(0);
      expect(readFileSync(join(fx.root, "docs", "novo.md"), "utf8")).toBe("novo\n");
      // src/ é só-leitura: erro do kernel (Read-only file system)
      const src = await ops.run("echo x > src/oops.ts", 30);
      expect(src.exitCode).not.toBe(0);
      expect(existsSync(join(fx.root, "src", "oops.ts"))).toBe(false);
      expect((await ops.run("echo x >> src/a.ts", 30)).exitCode).not.toBe(0);
      expect(readFileSync(join(fx.root, "src", "a.ts"), "utf8")).toBe("export const a = 1;\n");
      // A raiz e o README não são write_paths: nada chega ao disco (a raiz do jail é um
      // diretório sintético em tmpfs: a escrita pode "funcionar" lá dentro e some com o jail).
      await ops.run("echo x > oops-na-raiz.txt; echo x > README.md", 30);
      expect(existsSync(join(fx.root, "oops-na-raiz.txt"))).toBe(false);
      expect(readFileSync(join(fx.root, "README.md"), "utf8")).toBe("# readme\n");
    } finally {
      fx.cleanup();
    }
  },
  60_000,
);

test.skipIf(!hasJail)(
  "F31.11 ai-jail real: operações do backend (writeText/readText) respeitam o rw-map — Q44.7 sem skip",
  () => {
    const fx = fixture();
    try {
      const ops = new JailOperations(fx.root).forWorker(caps());
      ops.writeText(join(fx.root, "docs", "nova.md"), "# nova\n");
      expect(readFileSync(join(fx.root, "docs", "nova.md"), "utf8")).toBe("# nova\n");
      ops.writeText(join(fx.root, "docs", "sub", "fundo.md"), "# fundo\n"); // subdiretório novo
      expect(readFileSync(join(fx.root, "docs", "sub", "fundo.md"), "utf8")).toBe("# fundo\n");
      expect(() => ops.writeText(join(fx.root, "src", "oops.ts"), "x\n")).toThrow();
      expect(existsSync(join(fx.root, "src", "oops.ts"))).toBe(false);
      expect(ops.readText(join(fx.root, "src", "a.ts"))).toContain("a = 1");
    } finally {
      fx.cleanup();
    }
  },
  60_000,
);

test.skipIf(!hasJail)(
  "F31.12 ai-jail real: ro dentro do mesmo diretório que um rw — escreve só no rw (src/gen), não no irmão",
  async () => {
    const fx = fixture();
    try {
      const ops = new JailOperations(fx.root).forWorker(
        caps({ readPaths: ["src/**"], writePaths: ["src/gen/**"] }),
      );
      expect((await ops.run("echo y > src/gen/novo.ts", 30)).exitCode).toBe(0);
      expect(readFileSync(join(fx.root, "src", "gen", "novo.ts"), "utf8")).toBe("y\n");
      // src/ é um diretório sintético (tmpfs) no jail: a escrita no irmão pode "funcionar" lá
      // dentro; o que vale é que não chega ao host. Os arquivos ro existentes dão EROFS.
      await ops.run("echo y > src/irmao.ts", 30);
      expect(existsSync(join(fx.root, "src", "irmao.ts"))).toBe(false);
      expect((await ops.run("echo y >> src/a.ts", 30)).exitCode).not.toBe(0);
      expect(readFileSync(join(fx.root, "src", "a.ts"), "utf8")).toBe("export const a = 1;\n");
      expect((await ops.run("cat src/a.ts", 30)).stdout).toContain("a = 1");
    } finally {
      fx.cleanup();
    }
  },
  60_000,
);

test.skipIf(!hasJail)(
  "F31.13 ai-jail real: segredos mascarados (.env, .pem) mesmo dentro de read_paths; fora de read_paths nem existe",
  async () => {
    const fx = fixture();
    try {
      const ops = new JailOperations(fx.root).forWorker(caps());
      // dentro do escopo: o arquivo existe, mas vazio (máscara de kernel)
      const env = await ops.run("cat docs/.env", 30);
      expect(env.stdout).toBe("");
      expect(env.stdout + env.stderr).not.toContain("docs-secreto");
      expect((await ops.run("cat docs/deploy.pem", 30)).stdout).toBe("");
      expect((await ops.run("echo x > docs/.env", 30)).exitCode).not.toBe(0); // nem sobrescreve
      expect(readFileSync(join(fx.root, "docs", ".env"), "utf8")).toBe("TOKEN=docs-secreto\n");
      // fora do escopo: o .env da raiz não está no jail
      const raiz = await ops.run("cat .env; ls -a", 30);
      expect(raiz.stdout + raiz.stderr).not.toContain("raiz-secreto");
      expect(raiz.stdout).not.toContain(".env\n");
      // controle: arquivo comum do mesmo diretório segue legível
      expect((await ops.run("cat docs/d.md", 30)).stdout).toContain("# d");
    } finally {
      fx.cleanup();
    }
  },
  60_000,
);

test.skipIf(!hasJail)(
  "F31.14 ai-jail real: symlink para fora do projeto não vaza nem permite escrever fora",
  async () => {
    const fx = fixture();
    try {
      symlinkSync(join(fx.fora, "alvo.txt"), join(fx.root, "docs", "link.txt"));
      symlinkSync(fx.fora, join(fx.root, "docs", "dir-fora"));
      const ops = new JailOperations(fx.root).forWorker(caps());
      const lido = await ops.run("cat docs/link.txt", 30);
      expect(lido.stdout).not.toContain("fora-do-projeto");
      const dir = await ops.run("echo x > docs/dir-fora/pwned.txt", 30);
      expect(dir.exitCode).not.toBe(0);
      expect(existsSync(join(fx.fora, "pwned.txt"))).toBe(false);
      // symlink de topo (o próprio read_path aponta para fora) nem é montado
      symlinkSync(fx.fora, join(fx.root, "test-link"));
      const topo = new JailOperations(fx.root).forWorker(caps({ readPaths: ["test-link/**"] }));
      expect((await topo.run("cat test-link/alvo.txt", 30)).stdout).not.toContain(
        "fora-do-projeto",
      );
    } finally {
      fx.cleanup();
    }
  },
  60_000,
);

test.skipIf(!hasJail)(
  "F31.15 ai-jail real: sem rede, ambiente filtrado, HOME vazio e sem o ~/.ai-jail do operador",
  async () => {
    const fx = fixture();
    process.env.HX_TEST_SEGREDO = "valor-super-secreto";
    process.env.HX_TEST_PERMITIDA = "ok";
    try {
      const server = Bun.serve({
        port: 0,
        hostname: "127.0.0.1",
        fetch: () => new Response("alcancou"),
      });
      try {
        const ops = new JailOperations(fx.root).forWorker(
          caps({ envAllowlist: ["HX_TEST_PERMITIDA"] }),
        );
        const env = await ops.run("env", 30);
        expect(env.stdout).not.toContain("valor-super-secreto");
        expect(env.stdout).not.toContain("HX_TEST_SEGREDO");
        expect(env.stdout).toContain("HX_TEST_PERMITIDA=ok");
        // rede: o netns é vazio — nem o loopback do host é alcançável
        const net = await ops.run(
          `bash -c 'if (exec 3<>/dev/tcp/127.0.0.1/${server.port}) 2>/dev/null; then echo conectou; else echo recusou; fi'`,
          30,
        );
        expect(net.stdout).toContain("recusou");
        // HOME neutro: nada de ~/.ssh, e o repositório do hx (ro_maps do ~/.ai-jail) não aparece
        const home = await ops.run('echo "$HOME"; ls -A "$HOME"; ls /home 2>&1', 30);
        expect(home.stdout).not.toContain(".ssh");
        expect(home.stdout).not.toContain("Documents");
        expect(home.stdout).not.toContain(".bun");
      } finally {
        server.stop(true);
      }
    } finally {
      Reflect.deleteProperty(process.env, "HX_TEST_SEGREDO");
      Reflect.deleteProperty(process.env, "HX_TEST_PERMITIDA");
      fx.cleanup();
    }
  },
  60_000,
);

test.skipIf(!hasJail)(
  "F31.16 ai-jail real: sem `git` no shell o .git não existe no jail; com `git` o repositório é legível e a config mascarada",
  async () => {
    const fx = fixture();
    try {
      const sh = (args: string[]) =>
        Bun.spawnSync(args, { cwd: fx.root, stdout: "pipe", stderr: "pipe" });
      sh(["git", "init", "-q"]);
      sh(["git", "config", "remote.origin.url", "https://usuario:token-secreto@exemplo.com/r.git"]);
      sh(["git", "add", "src", "docs/d.md", "README.md"]);
      sh(["git", "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "base"]);
      writeFileSync(join(fx.root, "src", "a.ts"), "export const a = 2;\n");

      const sem = new JailOperations(fx.root).forWorker(caps({ readPaths: ["src/**"] }));
      expect((await sem.run("git status --porcelain", 30)).exitCode).not.toBe(0); // sem .git no jail
      expect((await sem.run("cat .git/config", 30)).stdout).not.toContain("token-secreto");

      const com = new JailOperations(fx.root).forWorker(
        caps({ git: true, readPaths: [], writePaths: [] }),
      );
      const diff = await com.run("git diff --stat", 30);
      expect(diff.exitCode).toBe(0);
      expect(diff.stdout).toContain("src/a.ts");
      const cfg = await com.run("cat .git/config", 30);
      expect(cfg.stdout + cfg.stderr).not.toContain("token-secreto");
      expect((await com.run("cat .env", 30)).stdout).toBe(""); // segredo mascarado também aqui
      expect((await com.run("echo x > README.md", 30)).exitCode).not.toBe(0); // projeto só-leitura
      expect(readFileSync(join(fx.root, "README.md"), "utf8")).toBe("# readme\n");
    } finally {
      fx.cleanup();
    }
  },
  90_000,
);

test.skipIf(!hasJail)(
  "F31.17 ai-jail real: execuções não deixam scratch nem .ai-jail e o write_paths ausente é criado no host",
  async () => {
    const fx = fixture();
    try {
      const ops = new JailOperations(fx.root).forWorker(caps({ writePaths: ["novo-dir/**"] }));
      expect((await ops.run("echo ok > novo-dir/x.txt", 30)).exitCode).toBe(0);
      expect(readFileSync(join(fx.root, "novo-dir", "x.txt"), "utf8")).toBe("ok\n");
      expect(existsSync(join(fx.root, ".ai-jail"))).toBe(false);
    } finally {
      fx.cleanup();
    }
  },
  60_000,
);
