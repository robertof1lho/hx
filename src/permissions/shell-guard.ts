// decisão: ADR-0024 (emenda 2026-10-13: o piso de caminhos protegidos vale para o shell)
// Run finance-plan 0cf6b3: `edit_file` em `docs/adr/` voltava BLOCKED, mas `run_command` com
// `hx wiki new adr …` criou o ADR (o piso só olhava as ferramentas de arquivo). Um comando não
// diz o que escreve (`>`, `cp`, `mv`, `sed -i`, um script, o próprio `hx`), então o guarda olha
// o efeito: foto dos caminhos protegidos antes, comparação depois e desfazer exato do que mudou.
// Só os caminhos que casam `PROTECTED_GLOBS` entram na foto, nunca o repositório inteiro; ficam
// de fora `.git` (o próprio git escreve nele a cada commit, e o que é perigoso no git o
// classificador já pega) e `**/.env*` (exigiria varrer a árvore toda; o piso de segredos já
// recusa o comando que cita `.env`).
import {
  type Dirent,
  chmodSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  rmdirSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { PROTECTED_GLOBS, protectedPattern } from "./paths.ts";

/** Padrões que o guarda do shell não fotografa (ver o cabeçalho). */
const FORA_DO_GUARDA = new Set([".git", ".git/**", "**/.env*"]);

type Entry =
  | { kind: "file"; data: Buffer; mode: number }
  | { kind: "dir" }
  | { kind: "link"; target: string };

/** Foto dos caminhos protegidos sob `root` (chave: caminho relativo com `/`). */
export interface ProtectedSnapshot {
  entries: Map<string, Entry>;
}

/** Um caminho protegido que o comando mudou. */
export interface UndoneChange {
  path: string;
  /** O padrão protegido que casou. */
  pattern: string;
  /** `false` quando o desfazer falhou (permissão, disco): o caminho segue mudado. */
  restored: boolean;
}

interface Scope {
  glob: Bun.Glob;
  base: string;
  depth: number;
}

const GLOB_CHAR = /[*?[{]/;

/** Diretório fixo de cada padrão e quantos níveis abaixo dele o padrão alcança. */
const SCOPES: Scope[] = PROTECTED_GLOBS.filter((p) => !FORA_DO_GUARDA.has(p)).map((pattern) => {
  const segs = pattern.split("/");
  const k = segs.findIndex((s) => GLOB_CHAR.test(s));
  if (k < 0) return { glob: new Bun.Glob(pattern), base: segs.slice(0, -1).join("/"), depth: 1 };
  return {
    glob: new Bun.Glob(pattern),
    base: segs.slice(0, k).join("/"),
    depth: segs.includes("**") ? Number.POSITIVE_INFINITY : segs.length - k,
  };
});

function read(abs: string, d: Dirent): Entry | null {
  try {
    if (d.isSymbolicLink()) return { kind: "link", target: readlinkSync(abs) };
    if (d.isDirectory()) return { kind: "dir" };
    if (d.isFile()) return { kind: "file", data: readFileSync(abs), mode: lstatSync(abs).mode };
  } catch {
    // sumiu entre o readdir e a leitura: fica de fora da foto
  }
  return null;
}

function walk(root: string, rel: string, scope: Scope, depth: number, out: Map<string, Entry>) {
  let items: Dirent[];
  try {
    items = readdirSync(rel === "" ? root : join(root, rel), { withFileTypes: true });
  } catch {
    return;
  }
  for (const d of items) {
    const childRel = rel === "" ? d.name : `${rel}/${d.name}`;
    const abs = join(root, childRel);
    if (scope.glob.match(childRel) && !out.has(childRel)) {
      const e = read(abs, d);
      if (e !== null) out.set(childRel, e);
    }
    if (d.isDirectory() && !d.isSymbolicLink() && depth > 1) {
      walk(root, childRel, scope, depth - 1, out);
    }
  }
}

/** Fotografa os caminhos protegidos sob `root`; nunca lança. */
export function snapshotProtected(root: string): ProtectedSnapshot {
  const entries = new Map<string, Entry>();
  for (const scope of SCOPES) walk(root, scope.base, scope, scope.depth, entries);
  return { entries };
}

function same(a: Entry | undefined, b: Entry | undefined): boolean {
  if (a === undefined || b === undefined) return a === b;
  if (a.kind === "file" && b.kind === "file") return a.mode === b.mode && a.data.equals(b.data);
  if (a.kind === "link" && b.kind === "link") return a.target === b.target;
  return a.kind === b.kind;
}

const depthOf = (rel: string): number => rel.split("/").length;

function attempt(fn: () => void): boolean {
  try {
    fn();
    return true;
  } catch {
    return false;
  }
}

/**
 * Compara a árvore com a foto `before` e devolve ao estado dela todo caminho protegido que mudou
 * (criado, modificado, apagado ou renomeado), menos os que `keep` aceita (autorização `path:` do
 * gerente). Devolve o que mudou, arquivos primeiro (diretório só aparece sozinho); nunca lança.
 */
export function restoreProtected(
  root: string,
  before: ProtectedSnapshot,
  keep: (rel: string) => boolean = () => false,
): UndoneChange[] {
  const after = snapshotProtected(root).entries;
  const changed = [...new Set([...before.entries.keys(), ...after.keys()])].filter(
    (rel) => !same(before.entries.get(rel), after.get(rel)) && !keep(rel),
  );
  if (changed.length === 0) return [];
  const failed = new Set<string>();
  // 1. some o que não estava lá (ou mudou de tipo): o mais fundo primeiro
  for (const rel of [...changed].sort((a, b) => depthOf(b) - depthOf(a))) {
    const now = after.get(rel);
    const was = before.entries.get(rel);
    if (now === undefined || (was !== undefined && was.kind === now.kind && now.kind !== "link")) {
      continue;
    }
    const abs = join(root, rel);
    const ok = now.kind === "dir" ? attempt(() => rmdirSync(abs)) : attempt(() => unlinkSync(abs));
    if (!ok) failed.add(rel);
  }
  // 2. volta o que estava lá: o mais raso primeiro
  for (const rel of [...changed].sort((a, b) => depthOf(a) - depthOf(b))) {
    const was = before.entries.get(rel);
    if (was === undefined) continue;
    const abs = join(root, rel);
    const ok = attempt(() => {
      if (was.kind === "dir") {
        mkdirSync(abs, { recursive: true });
        return;
      }
      mkdirSync(dirname(abs), { recursive: true });
      if (was.kind === "link") {
        symlinkSync(was.target, abs);
        return;
      }
      writeFileSync(abs, was.data);
      chmodSync(abs, was.mode & 0o7777);
    });
    if (!ok) failed.add(rel);
  }
  const isDir = (rel: string) =>
    before.entries.get(rel)?.kind === "dir" || after.get(rel)?.kind === "dir";
  const files = changed.filter((rel) => !isDir(rel));
  return (files.length > 0 ? files : changed).sort().map((path) => ({
    path,
    pattern: protectedPattern(path) ?? "",
    restored: !failed.has(path),
  }));
}
