// Q30 (SPEC-0013): isolamento por worktree git para filhos de `spawn_team`.
// Cada filho trabalha num `git worktree add --detach` próprio, criado de um commit
// de snapshot do working tree do pai (inclusive sujo e não rastreado). Ao fim o
// diff contra esse snapshot (commits do filho e arquivos novos incluídos) vira
// patch, o worktree é removido e o pai aplica os patches em sequência no repo
// principal, com `git apply --check` antes de cada um, para nunca deixar o
// principal meio-aplicado.
import {
  type Dirent,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { hostname } from "node:os";
import { isAbsolute, join } from "node:path";
import { pidAlive } from "../kernel/resources.ts";

export interface GitResult {
  code: number;
  stdout: string;
  stderr: string;
}

export async function git(
  cwd: string,
  args: string[],
  stdin?: string,
  env?: Record<string, string>,
): Promise<GitResult> {
  const p = Bun.spawn(["git", ...args], {
    cwd,
    ...(env ? { env: { ...process.env, ...env } } : {}),
    stdin: stdin === undefined ? "ignore" : new TextEncoder().encode(stdin),
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(p.stdout).text(),
    new Response(p.stderr).text(),
    p.exited,
  ]);
  return { code, stdout, stderr };
}

export interface ChildWorktree {
  path: string;
  /** Commit de snapshot do working tree do pai de onde o filho partiu. */
  base: string;
  /** Diff do worktree contra `base`: commits do filho, edições e arquivos novos. */
  patch(): Promise<string>;
  /** Remove o worktree (idempotente; nunca lança). */
  remove(): Promise<void>;
}

const SNAPSHOT_ID = {
  GIT_AUTHOR_NAME: "hx",
  GIT_AUTHOR_EMAIL: "hx@localhost",
  GIT_COMMITTER_NAME: "hx",
  GIT_COMMITTER_EMAIL: "hx@localhost",
};

/**
 * Commit (solto, sem ref) com o working tree atual de `repoRoot`: modificados e não
 * rastreados (respeitando `.gitignore`). Usa um índice temporário, então o índice,
 * o HEAD e os refs do pai ficam intactos.
 */
async function snapshotWorkingTree(repoRoot: string, scratch: string): Promise<string> {
  const env = { ...SNAPSHOT_ID, GIT_INDEX_FILE: join(scratch, "index") };
  const head = await git(repoRoot, ["rev-parse", "--verify", "-q", "HEAD^{commit}"]);
  const parent = head.code === 0 ? head.stdout.trim() : "";
  const steps: string[][] = [...(parent ? [["read-tree", parent]] : []), ["add", "-A", "--", "."]];
  for (const args of steps) {
    const r = await git(repoRoot, args, undefined, env);
    if (r.code !== 0) throw new Error(`snapshot do working tree falhou: ${r.stderr.trim()}`);
  }
  const tree = await git(repoRoot, ["write-tree"], undefined, env);
  if (tree.code !== 0) throw new Error(`git write-tree falhou: ${tree.stderr.trim()}`);
  const commit = await git(
    repoRoot,
    [
      "commit-tree",
      tree.stdout.trim(),
      ...(parent ? ["-p", parent] : []),
      "-m",
      "hx: base do filho",
    ],
    undefined,
    env,
  );
  if (commit.code !== 0) throw new Error(`git commit-tree falhou: ${commit.stderr.trim()}`);
  return commit.stdout.trim();
}

/**
 * Comandos de cópia do `node_modules`, em ordem de tentativa. Linux: `cp -a --reflink=auto`
 * (CoW em btrfs/xfs, cópia em disco nos demais). macOS: `cp -cR` (clonefile do APFS) e, se
 * falhar (HFS+, cp sem `-c`), `cp -R`. Outras plataformas: nenhum — vai direto ao `cpSync`.
 */
export function nodeModulesCopyCommands(
  platform: NodeJS.Platform,
  src: string,
  dest: string,
): string[][] {
  if (platform === "linux") return [["cp", "-a", "--reflink=auto", `${src}/.`, dest]];
  if (platform === "darwin")
    return [
      ["cp", "-cR", `${src}/.`, dest],
      ["cp", "-R", `${src}/.`, dest],
    ];
  return [];
}

/** Aviso de cópia lenta ou por fallback: o filho não fica parado em silêncio. */
export interface CopyNotice {
  /** `none`: nem `cp` nem `cpSync` conseguiram — o filho roda sem dependências. */
  method: "cp" | "cpSync" | "none";
  bytes: number;
  ms: number;
  message: string;
}

export interface CopyNodeModulesOptions {
  platform?: NodeJS.Platform;
  /** Recebe o aviso; padrão: uma linha no stderr. */
  onNotice?: (n: CopyNotice) => void;
  /** Acima disto (ms) a cópia pelo `cp` também avisa — FS sem reflink copia em disco. */
  slowMs?: number;
}

/** Bytes de conteúdo sob `dir` (sem seguir symlink). */
function treeBytes(dir: string): number {
  let total = 0;
  let entries: Dirent[];
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return 0;
  }
  for (const e of entries) {
    const p = join(dir, e.name);
    if (e.isDirectory()) total += treeBytes(p);
    else if (e.isFile()) total += lstatSync(p).size;
  }
  return total;
}

function formatBytes(n: number): string {
  if (n >= 1024 ** 3) return `${(n / 1024 ** 3).toFixed(1)} GB`;
  if (n >= 1024 ** 2) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  if (n >= 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${n} B`;
}

async function runCopy(argv: string[]): Promise<boolean> {
  try {
    // env explícito: o PATH vigente (não o da partida do processo) resolve o `cp`
    const p = Bun.spawn(argv, {
      env: { ...process.env },
      stdout: "ignore",
      stderr: "ignore",
      windowsHide: true,
    });
    return (await p.exited) === 0;
  } catch {
    return false; // `cp` ausente
  }
}

/**
 * Auditoria R7: o `node_modules` do filho é uma CÓPIA, não um symlink — pelo symlink, o
 * shell do filho (`run_command`, que não passa pelo Sandbox) criava, apagava e alterava
 * arquivos no `node_modules` do pai. O comando vem de `nodeModulesCopyCommands`; se todos
 * falharem (ou não houver `cp`), copia com `fs.cpSync`. Cópia por fallback ou lenta emite
 * aviso com tamanho e tempo (`onNotice`).
 */
export async function copyNodeModules(
  repoRoot: string,
  dest: string,
  opts: CopyNodeModulesOptions = {},
): Promise<void> {
  const nm = join(repoRoot, "node_modules");
  if (!existsSync(nm) || existsSync(dest)) return;
  // realpath: se o próprio node_modules do pai for symlink, copia o conteúdo, não o link
  const src = realpathSync(nm);
  const notify = opts.onNotice ?? ((n: CopyNotice) => process.stderr.write(`hx: ${n.message}\n`));
  const t0 = performance.now();
  let method: CopyNotice["method"] | undefined;
  for (const argv of nodeModulesCopyCommands(opts.platform ?? process.platform, src, dest)) {
    if (await runCopy(argv)) {
      method = "cp";
      break;
    }
    rmSync(dest, { recursive: true, force: true });
  }
  if (!method) {
    try {
      cpSync(src, dest, { recursive: true, verbatimSymlinks: true });
      method = "cpSync";
    } catch (e) {
      rmSync(dest, { recursive: true, force: true });
      const ms = Math.round(performance.now() - t0);
      const why = e instanceof Error ? e.message : String(e);
      notify({ method: "none", bytes: 0, ms, message: `cópia do node_modules falhou: ${why}` });
      return;
    }
  }
  const ms = Math.round(performance.now() - t0);
  if (method === "cp" && ms < (opts.slowMs ?? 2000)) return;
  const bytes = treeBytes(dest);
  const how =
    method === "cp" ? "cp lento (provável cópia em disco, sem reflink)" : "fs.cpSync (fallback)";
  notify({
    method,
    bytes,
    ms,
    message: `node_modules copiado por ${how}: ${formatBytes(bytes)} em ${(ms / 1000).toFixed(1)} s`,
  });
}

// Exclui a cópia do node_modules do patch. Não é `:!node_modules`: nomear literalmente um
// caminho ignorado pelo .gitignore faz o `git add` sair 1; o colchete evita o literal.
const NO_NODE_MODULES = ":(exclude,glob)node_module[s]/**";

/**
 * Diretório dos worktrees de filho: dentro do `.git` comum do repo, no mesmo sistema de
 * arquivos do `node_modules` — o reflink da cópia só vale no mesmo FS, e um tmpfs em
 * `/tmp` faria cada filho custar RAM do tamanho do `node_modules`.
 */
async function scratchRoot(repoRoot: string): Promise<string> {
  const r = await git(repoRoot, ["rev-parse", "--git-common-dir"]);
  if (r.code !== 0) throw new Error(`git rev-parse --git-common-dir falhou: ${r.stderr.trim()}`);
  const dir = scratchDirOf(repoRoot, r.stdout.trim());
  mkdirSync(dir, { recursive: true });
  return dir;
}

function scratchDirOf(repoRoot: string, common: string): string {
  return join(isAbsolute(common) ? common : join(repoRoot, common), "hx-worktrees");
}

/** Dono de um `wt-*`: o processo do hx que o criou (SPEC-0014 R7). */
interface ScratchOwner {
  pid: number;
  host: string;
  createdAt: string;
}

const OWNER_FILE = "hx-owner.json";

function readOwner(scratch: string): ScratchOwner | null {
  try {
    const raw = JSON.parse(
      readFileSync(join(scratch, OWNER_FILE), "utf8"),
    ) as Partial<ScratchOwner>;
    return typeof raw.pid === "number" && typeof raw.host === "string"
      ? (raw as ScratchOwner)
      : null;
  } catch {
    return null;
  }
}

export interface SweepOptions {
  /** `wt-*` sem dono legível (anterior ao registro, ou de outra máquina) só sai acima disto. */
  maxAgeMs?: number;
  now?: number;
  alive?: (pid: number) => boolean;
  host?: string;
}

export interface SweepResult {
  /** `wt-*` removidos (dono morto, ou sem dono e antigos). */
  removed: string[];
  /** `git worktree prune` rodou com sucesso. */
  pruned: boolean;
}

/** Sem dono legível, um `wt-*` só é órfão depois de um dia: nenhum run o recria tão tarde. */
const ORPHAN_MAX_AGE_MS = 24 * 60 * 60 * 1000;

/**
 * SPEC-0014 R7 (D10): limpeza na partida do run. Remove os `wt-*` do scratch cujo dono morreu
 * (pid inexistente nesta máquina) — e, sem dono legível (criado antes do registro, ou por
 * outra máquina com o mesmo `.git`), os mais antigos que `maxAgeMs` — e roda
 * `git worktree prune` para apagar os metadados dos worktrees que sumiram. O worktree de um
 * run vivo (dono com pid vivo) nunca é tocado. Fora de um repo git não faz nada; nunca lança.
 */
export async function sweepOrphanWorktrees(
  repoRoot: string,
  opts: SweepOptions = {},
): Promise<SweepResult> {
  const result: SweepResult = { removed: [], pruned: false };
  try {
    const r = await git(repoRoot, ["rev-parse", "--git-common-dir"]);
    if (r.code !== 0) return result;
    const dir = scratchDirOf(repoRoot, r.stdout.trim());
    const alive = opts.alive ?? pidAlive;
    const host = opts.host ?? hostname();
    const now = opts.now ?? Date.now();
    const maxAge = opts.maxAgeMs ?? ORPHAN_MAX_AGE_MS;
    let entries: Dirent[] = [];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      entries = []; // nenhum filho com worktree ainda
    }
    for (const e of entries) {
      if (!e.isDirectory() || !e.name.startsWith("wt-")) continue;
      const scratch = join(dir, e.name);
      const owner = readOwner(scratch);
      let orphan: boolean;
      if (owner && owner.host === host) orphan = !alive(owner.pid);
      else {
        try {
          orphan = now - statSync(scratch).mtimeMs > maxAge;
        } catch {
          continue; // sumiu no meio da varredura
        }
      }
      if (!orphan) continue;
      rmSync(scratch, { recursive: true, force: true });
      result.removed.push(scratch);
    }
    result.pruned = (await git(repoRoot, ["worktree", "prune"])).code === 0;
  } catch {
    // limpeza é melhor esforço: nunca derruba a partida do run
  }
  return result;
}

/** ADR-0034 (best-of-N): diretório onde o juiz de seleção vê os candidatos lado a lado. */
export interface JudgingDir {
  path: string;
  /** Move o worktree do candidato para `<path>/<id>` e devolve o novo caminho. */
  adopt(wt: ChildWorktree, id: string): Promise<string>;
  /** Remove os worktrees adotados e o diretório (idempotente; nunca lança). */
  remove(): Promise<void>;
}

/**
 * ADR-0034: cria o diretório de juízo no scratch dos worktrees (com dono, para a limpeza na
 * partida). Os candidatos entram por `git worktree move`: mesmo sistema de arquivos, então o
 * `node_modules` copiado vai junto sem nova cópia, e o nome do diretório vira o id neutro.
 */
export async function addJudgingDir(repoRoot: string): Promise<JudgingDir> {
  const path = mkdtempSync(join(await scratchRoot(repoRoot), "wt-"));
  const owner: ScratchOwner = {
    pid: process.pid,
    host: hostname(),
    createdAt: new Date().toISOString(),
  };
  writeFileSync(join(path, OWNER_FILE), JSON.stringify(owner), "utf8");
  const adopted: string[] = [];
  let removed = false;
  return {
    path,
    async adopt(wt, id) {
      const dest = join(path, id.replace(/[^A-Za-z0-9_.-]/g, "_"));
      const r = await git(repoRoot, ["worktree", "move", wt.path, dest]);
      if (r.code !== 0) throw new Error(`git worktree move falhou: ${r.stderr.trim()}`);
      adopted.push(dest);
      return dest;
    },
    async remove() {
      if (removed) return;
      removed = true;
      for (const dest of adopted) await git(repoRoot, ["worktree", "remove", "--force", dest]);
      rmSync(path, { recursive: true, force: true });
      await git(repoRoot, ["worktree", "prune"]);
    },
  };
}

/** Scratch `wt-*` com dono (SPEC-0014 R7): a limpeza na partida distingue órfão de vivo. */
async function ownedScratch(repoRoot: string): Promise<string> {
  const scratch = mkdtempSync(join(await scratchRoot(repoRoot), "wt-"));
  const owner: ScratchOwner = {
    pid: process.pid,
    host: hostname(),
    createdAt: new Date().toISOString(),
  };
  writeFileSync(join(scratch, OWNER_FILE), JSON.stringify(owner), "utf8");
  return scratch;
}

export interface ScratchWorktree {
  path: string;
  /** Diretório `wt-*` que contém o worktree (e o que mais o chamador puser nele). */
  scratch: string;
  /** Remove o worktree e o scratch (idempotente; nunca lança). */
  remove(): Promise<void>;
}

/**
 * ADR-0044: worktree destacado em `ref`, no scratch com dono — a integração faz nele o merge e
 * roda os portões, sem tocar no checkout do operador. Um run que morre no meio deixa um `wt-*`
 * órfão que a limpeza na partida remove.
 */
export async function addDetachedWorktree(
  repoRoot: string,
  label: string,
  ref: string,
): Promise<ScratchWorktree> {
  const scratch = await ownedScratch(repoRoot);
  const path = join(scratch, label.replace(/[^A-Za-z0-9_.-]/g, "_"));
  const r = await git(repoRoot, ["worktree", "add", "--detach", path, ref]);
  if (r.code !== 0) {
    rmSync(scratch, { recursive: true, force: true });
    throw new Error(`git worktree add falhou: ${r.stderr.trim()}`);
  }
  let removed = false;
  return {
    path,
    scratch,
    async remove() {
      if (removed) return;
      removed = true;
      await git(repoRoot, ["worktree", "remove", "--force", path]);
      rmSync(scratch, { recursive: true, force: true });
      await git(repoRoot, ["worktree", "prune"]);
    },
  };
}

/**
 * Cria um worktree destacado a partir do working tree atual de `repoRoot` (o filho
 * vê o que o pai vê, inclusive sujo); `node_modules` por cópia (`copyNodeModules`).
 */
export async function addWorktree(
  repoRoot: string,
  label: string,
  onNotice?: (n: CopyNotice) => void,
): Promise<ChildWorktree> {
  const scratch = await ownedScratch(repoRoot);
  const path = join(scratch, label.replace(/[^A-Za-z0-9_.-]/g, "_"));
  let baseSha: string;
  try {
    baseSha = await snapshotWorkingTree(repoRoot, scratch);
    const r = await git(repoRoot, ["worktree", "add", "--detach", path, baseSha]);
    if (r.code !== 0) throw new Error(`git worktree add falhou: ${r.stderr.trim()}`);
  } catch (e) {
    rmSync(scratch, { recursive: true, force: true });
    throw e;
  }
  await copyNodeModules(repoRoot, join(path, "node_modules"), onNotice ? { onNotice } : {});
  let removed = false;
  return {
    path,
    base: baseSha,
    async patch() {
      // Contra a BASE gravada, não contra o HEAD: se o filho commitou, `diff HEAD`
      // seria vazio e o trabalho se perderia. intent-to-add faz os não rastreados
      // aparecerem no diff; a cópia do node_modules fica fora.
      const add = await git(path, ["add", "-A", "--intent-to-add", "--", ".", NO_NODE_MODULES]);
      if (add.code !== 0)
        throw new Error(`git add no worktree falhou (${add.code}): ${add.stderr.trim()}`);
      const d = await git(path, ["diff", "--binary", baseSha, "--", ".", NO_NODE_MODULES]);
      if (d.code !== 0) throw new Error(`git diff no worktree falhou: ${d.stderr.trim()}`);
      return d.stdout;
    },
    async remove() {
      if (removed) return;
      removed = true;
      await git(repoRoot, ["worktree", "remove", "--force", path]);
      rmSync(scratch, { recursive: true, force: true });
      await git(repoRoot, ["worktree", "prune"]);
    },
  };
}

export interface ApplyOutcome {
  label: string;
  ok: boolean;
  detail: string;
}

/** Aplica patches em ordem; um patch que não aplica limpo é recusado inteiro. */
export async function applyPatches(
  repoRoot: string,
  patches: { label: string; patch: string }[],
): Promise<ApplyOutcome[]> {
  const out: ApplyOutcome[] = [];
  for (const { label, patch } of patches) {
    if (!patch.trim()) {
      out.push({ label, ok: true, detail: "no changes" });
      continue;
    }
    const check = await git(repoRoot, ["apply", "--check", "--binary", "-"], patch);
    if (check.code !== 0) {
      out.push({ label, ok: false, detail: `CONFLICT: ${check.stderr.trim()}` });
      continue;
    }
    const a = await git(repoRoot, ["apply", "--binary", "-"], patch);
    out.push(
      a.code === 0
        ? { label, ok: true, detail: "applied" }
        : { label, ok: false, detail: `CONFLICT: ${a.stderr.trim()}` },
    );
  }
  return out;
}
