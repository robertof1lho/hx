// SPEC-0013 Q25: snapshot git sombra (--git-dir separado) e revert.
import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { revertSnapshot, sealSnapshot, takeSnapshot } from "../../src/kernel/snapshot.ts";

function git(cwd: string, ...args: string[]): string {
  const r = Bun.spawnSync(["git", ...args], { cwd, stdout: "pipe", stderr: "pipe" });
  if (r.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr.toString()}`);
  return r.stdout.toString();
}

function repo(): string {
  const d = mkdtempSync(join(tmpdir(), "hx-snap-"));
  git(d, "init", "-q");
  git(d, "config", "user.email", "t@t");
  git(d, "config", "user.name", "t");
  writeFileSync(join(d, ".gitignore"), ".ai/runs/\n");
  writeFileSync(join(d, "a.txt"), "a1\n");
  writeFileSync(join(d, "b.txt"), "b1\n");
  git(d, "add", ".");
  git(d, "commit", "-qm", "base");
  writeFileSync(join(d, "a.txt"), "a2 não commitado\n"); // trabalho do usuário em andamento
  writeFileSync(join(d, "staged.txt"), "s\n");
  git(d, "add", "staged.txt");
  writeFileSync(join(d, "untracked.txt"), "u\n");
  return d;
}

function userView(d: string) {
  return {
    index: readFileSync(join(d, ".git", "index")).toString("base64"),
    refs: git(d, "for-each-ref"),
    head: git(d, "rev-parse", "HEAD"),
    stash: git(d, "stash", "list"),
    status: git(d, "status", "--porcelain"),
  };
}

test("Q25.1: snapshot não altera índice, refs nem git stash list do usuário", () => {
  const d = repo();
  const before = userView(d);
  const snap = takeSnapshot(d, join(d, ".ai", "runs", "r1", "snapshot.git"));
  expect(snap.commit).toMatch(/^[0-9a-f]{40}$/);
  expect(userView(d)).toEqual(before);
});

test("Q25.2: --revert restaura a árvore (diff vazio)", () => {
  const d = repo();
  const shadow = join(d, ".ai", "runs", "r1", "snapshot.git");
  takeSnapshot(d, shadow);
  const before = userView(d);
  // o run muta: edita, apaga, cria (inclusive em subpasta)
  writeFileSync(join(d, "a.txt"), "mexido pelo run\n");
  rmSync(join(d, "b.txt"));
  mkdirSync(join(d, "novo"), { recursive: true });
  writeFileSync(join(d, "novo", "c.txt"), "c\n");
  sealSnapshot(d, shadow); // fim do run
  const plan = revertSnapshot(d, shadow);
  expect(plan.reverted.sort()).toEqual(["a.txt", "b.txt", "novo/c.txt"]);
  expect(plan.conflicts).toEqual([]);
  expect(readFileSync(join(d, "a.txt"), "utf8")).toBe("a2 não commitado\n");
  expect(existsSync(join(d, "novo", "c.txt"))).toBe(false);
  expect(userView(d)).toEqual(before);
  // segundo revert: nada a fazer
  expect(revertSnapshot(d, shadow)).toEqual({ reverted: [], conflicts: [] });
});

test("Q25.3: revert preserva edição e arquivo novo do usuário feitos depois do run", () => {
  const d = repo();
  const shadow = join(d, ".ai", "runs", "r1", "snapshot.git");
  takeSnapshot(d, shadow);
  writeFileSync(join(d, "a.txt"), "mexido pelo run\n"); // o run
  sealSnapshot(d, shadow); // fim do run
  writeFileSync(join(d, "b.txt"), "b editado pelo usuário\n"); // depois do run
  writeFileSync(join(d, "novo-feature.ts"), "export const x = 1;\n");
  const plan = revertSnapshot(d, shadow);
  expect(plan).toEqual({ reverted: ["a.txt"], conflicts: [] });
  expect(readFileSync(join(d, "a.txt"), "utf8")).toBe("a2 não commitado\n");
  expect(readFileSync(join(d, "b.txt"), "utf8")).toBe("b editado pelo usuário\n");
  expect(existsSync(join(d, "novo-feature.ts"))).toBe(true);
});

test("Q25.4: --dry-run lista o que seria revertido sem tocar a árvore", () => {
  const d = repo();
  const shadow = join(d, ".ai", "runs", "r1", "snapshot.git");
  takeSnapshot(d, shadow);
  writeFileSync(join(d, "a.txt"), "mexido pelo run\n");
  writeFileSync(join(d, "criado.txt"), "do run\n");
  sealSnapshot(d, shadow);
  const before = userView(d);
  const plan = revertSnapshot(d, shadow, { dryRun: true });
  expect(plan.reverted.sort()).toEqual(["a.txt", "criado.txt"]);
  expect(plan.conflicts).toEqual([]);
  expect(readFileSync(join(d, "a.txt"), "utf8")).toBe("mexido pelo run\n");
  expect(existsSync(join(d, "criado.txt"))).toBe(true);
  expect(userView(d)).toEqual(before);
});

test("Q25.5: caminho mudado pelo run e depois pelo usuário é preservado como conflito", () => {
  const d = repo();
  const shadow = join(d, ".ai", "runs", "r1", "snapshot.git");
  takeSnapshot(d, shadow);
  writeFileSync(join(d, "a.txt"), "mexido pelo run\n");
  writeFileSync(join(d, "b.txt"), "b do run\n");
  writeFileSync(join(d, "criado.txt"), "do run\n");
  sealSnapshot(d, shadow);
  writeFileSync(join(d, "a.txt"), "usuário editou depois\n");
  writeFileSync(join(d, "criado.txt"), "usuário editou o arquivo criado pelo run\n");
  const plan = revertSnapshot(d, shadow);
  expect(plan.reverted).toEqual(["b.txt"]);
  expect(plan.conflicts.sort()).toEqual(["a.txt", "criado.txt"]);
  expect(readFileSync(join(d, "a.txt"), "utf8")).toBe("usuário editou depois\n");
  expect(readFileSync(join(d, "criado.txt"), "utf8")).toBe(
    "usuário editou o arquivo criado pelo run\n",
  );
  expect(readFileSync(join(d, "b.txt"), "utf8")).toBe("b1\n");
});

test("Q25.6: sem selo de fim de run o revert é recusado e nada muda", () => {
  const d = repo();
  const shadow = join(d, ".ai", "runs", "r1", "snapshot.git");
  takeSnapshot(d, shadow);
  writeFileSync(join(d, "a.txt"), "mexido pelo run\n");
  writeFileSync(join(d, "novo-feature.ts"), "x\n");
  expect(() => revertSnapshot(d, shadow)).toThrow(/selo/);
  expect(readFileSync(join(d, "a.txt"), "utf8")).toBe("mexido pelo run\n");
  expect(existsSync(join(d, "novo-feature.ts"))).toBe(true);
});

test("Q25.7: hx run --revert --dry-run lista sem tocar; conflito sai com 1 e preserva", () => {
  const d = repo();
  const shadow = join(d, ".ai", "runs", "r1", "snapshot.git");
  takeSnapshot(d, shadow);
  writeFileSync(join(d, "a.txt"), "mexido pelo run\n");
  writeFileSync(join(d, "b.txt"), "b do run\n");
  sealSnapshot(d, shadow);
  const cli = join(import.meta.dir, "..", "..", "src", "cli.ts");
  const hx = (...args: string[]) => {
    const r = Bun.spawnSync(["bun", cli, "run", "--revert", "r1", "--root", d, ...args], {
      stdout: "pipe",
      stderr: "pipe",
    });
    return { code: r.exitCode, out: r.stdout.toString(), err: r.stderr.toString() };
  };
  const dry = hx("--dry-run");
  expect(dry.code).toBe(0);
  expect(dry.out).toContain("--dry-run");
  expect(dry.out).toContain("a.txt");
  expect(readFileSync(join(d, "a.txt"), "utf8")).toBe("mexido pelo run\n");
  writeFileSync(join(d, "a.txt"), "usuário editou depois\n");
  const real = hx();
  expect(real.code).toBe(1);
  expect(real.out).toContain("b.txt");
  expect(real.err).toContain("a.txt");
  expect(readFileSync(join(d, "a.txt"), "utf8")).toBe("usuário editou depois\n");
  expect(readFileSync(join(d, "b.txt"), "utf8")).toBe("b1\n");
});

test("R7.6: hx run --revert recusa runId com caminho (../) sem tocar a árvore", () => {
  const d = repo();
  // snapshot plantado FORA de .ai/runs/, alcançável por ../
  const shadow = join(d, ".ai", "fora", "snapshot.git");
  takeSnapshot(d, shadow);
  writeFileSync(join(d, "a.txt"), "mexido\n");
  sealSnapshot(d, shadow);
  const cli = join(import.meta.dir, "..", "..", "src", "cli.ts");
  const r = Bun.spawnSync(["bun", cli, "run", "--revert", "../fora", "--root", d], {
    stdout: "pipe",
    stderr: "pipe",
  });
  expect(r.exitCode).toBe(2);
  expect(r.stderr.toString()).toContain("runId inválido");
  expect(readFileSync(join(d, "a.txt"), "utf8")).toBe("mexido\n");
});

const SECRETS = [
  ".env",
  ".env.local",
  "sub/.env",
  "certs/server.pem",
  "tls.key",
  "id_ed25519",
  ".npmrc",
  ".netrc",
  ".ssh/config",
  ".aws/credentials",
  ".kube/config",
];

function shadowGit(d: string, shadow: string, ...args: string[]): string {
  const r = Bun.spawnSync(["git", "--git-dir", shadow, "--work-tree", d, ...args], {
    cwd: d,
    stdout: "pipe",
    stderr: "pipe",
  });
  if (r.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr.toString()}`);
  return r.stdout.toString();
}

test("S3.3: segredos não ignorados pelo .gitignore ficam fora do git sombra; revert os preserva", () => {
  const d = repo();
  for (const s of SECRETS) {
    mkdirSync(join(d, s, ".."), { recursive: true });
    writeFileSync(join(d, s), `SEGREDO=${s}\n`);
  }
  writeFileSync(join(d, ".env.example"), "TOKEN=\n"); // modelo sem valor: entra
  writeFileSync(join(d, "id_ed25519.pub"), "ssh-ed25519 AAAA\n"); // chave pública: entra
  const shadow = join(d, ".ai", "runs", "r1", "snapshot.git");
  takeSnapshot(d, shadow);
  // o run mexe num segredo, cria outro e edita um arquivo comum
  writeFileSync(join(d, ".env"), "SEGREDO=trocado-pelo-run\n");
  writeFileSync(join(d, ".env.prod"), "SEGREDO=novo\n");
  writeFileSync(join(d, "a.txt"), "mexido pelo run\n");
  sealSnapshot(d, shadow);
  for (const rev of ["HEAD", "refs/hx/final"]) {
    const tree = shadowGit(d, shadow, "ls-tree", "-r", "--name-only", rev).split("\n");
    for (const s of [...SECRETS, ".env.prod"]) expect(tree).not.toContain(s);
    expect(tree).toContain(".env.example");
    expect(tree).toContain("id_ed25519.pub");
    expect(tree).toContain("a.txt");
  }
  // nem como objeto solto: o conteúdo do segredo nunca é gravado no repositório sombra
  const objects = shadowGit(d, shadow, "cat-file", "--batch-all-objects", "--batch-check");
  for (const s of [...SECRETS, ".env.prod"]) {
    const sha = shadowGit(d, shadow, "hash-object", join(d, s)).trim();
    expect(objects).not.toContain(sha);
  }
  const plan = revertSnapshot(d, shadow);
  expect(plan).toEqual({ reverted: ["a.txt"], conflicts: [] });
  expect(readFileSync(join(d, ".env"), "utf8")).toBe("SEGREDO=trocado-pelo-run\n");
  expect(readFileSync(join(d, ".env.prod"), "utf8")).toBe("SEGREDO=novo\n");
  expect(readFileSync(join(d, ".ssh", "config"), "utf8")).toBe("SEGREDO=.ssh/config\n");
  // revert não grava o segredo (estado atual) no objeto sombra
  const after = shadowGit(d, shadow, "cat-file", "--batch-all-objects", "--batch-check");
  for (const s of [".env", ".env.prod"]) {
    expect(after).not.toContain(shadowGit(d, shadow, "hash-object", join(d, s)).trim());
  }
});
