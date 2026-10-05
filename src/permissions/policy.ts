// SPEC-0013 Q54: classificador do modo de permissão `auto` — código determinístico, nenhum
// LLM (§4.1: classificador por LLM nunca é a única barreira). Para cada chamada de
// ferramenta: `allow` (roda sem perguntar) ou `ask` (pausa e pede aprovação ao operador).
//
// run_command, nesta ordem:
//   1. o parser da allowlist recusa (redirecionamento, `$(`…) → ask (não dá para classificar);
//   2. destrutivo → ask, sempre (Q32 + git push/reset --hard/clean/checkout ./restore em
//      massa + chmod/chown -R), mesmo allowlisted e no jail;
//   3. algum caminho fora da raiz do projeto → ask;
//   4. allowlisted → allow (como no strict);
//   5. o resto: allow só com backend `jail` (sem rede, escrita confinada); senão ask.
// write_file/edit_file: caminho protegido ou fora da raiz → ask. Demais ferramentas: allow.
import { posix } from "node:path";
import { allowlistReason, parseCommand, parsePrefixes } from "../tools/shell.ts";
import { type CommandCheck, baseDestructive, commandOf, findReason } from "./commands.ts";
import { GUARDED_TOOLS, protectedPattern, relativeToRoot } from "./paths.ts";

export { PERMISSION_MODES, type PermissionMode } from "./mode.ts";

export type Verdict = { kind: "allow" } | { kind: "ask"; reason: string };

export interface PolicyOptions {
  allowPrefixes: readonly string[];
  /** Backend de `[operations]`: só `jail` libera comando benigno fora da allowlist. */
  backend: string;
  /** Raiz onde os comandos rodam (no ssh/container, a raiz remota). */
  projectRoot: string;
  /** `--unsafe-yolo`: o classificador não pergunta nada (os hooks continuam valendo). */
  yolo?: boolean;
}

const ALLOW: Verdict = { kind: "allow" };
const ask = (reason: string): Verdict => ({ kind: "ask", reason });

// Opções globais do git que consomem o próximo token (`git -C dir push`).
const GIT_VALUE_OPTS = new Set(["-C", "-c", "--git-dir", "--work-tree", "--namespace"]);

/** Subcomando do git e seus argumentos, pulando opções globais. */
function gitSub(args: string[]): { sub: string; rest: string[] } | null {
  let k = 0;
  while (k < args.length) {
    const a = args[k] ?? "";
    if (!a.startsWith("-")) return { sub: a, rest: args.slice(k + 1) };
    k += GIT_VALUE_OPTS.has(a) ? 2 : 1;
  }
  return null;
}

/** Pathspec que alcança muitos arquivos: diretório inteiro, glob ou mais de 3 caminhos. */
function manyPaths(paths: string[]): boolean {
  return (
    paths.length > 3 ||
    paths.some((p) => p === "." || p === ":/" || p.endsWith("/") || /[*?[]/.test(p))
  );
}

const isRecursive = (a: string): boolean =>
  a === "--recursive" || (/^-[a-zA-Z]*R/.test(a) && !a.startsWith("--"));

/** Famílias destrutivas que só o modo auto acrescenta (o hook do strict não muda). */
const autoDestructive: CommandCheck = (cmd) => {
  if (["chmod", "chown", "chgrp"].includes(cmd.name) && cmd.args.some(isRecursive)) {
    return `${cmd.name} -R changes permissions of a whole tree`;
  }
  if (cmd.name !== "git") return null;
  const git = gitSub(cmd.args);
  if (git === null) return null;
  const { sub, rest } = git;
  if (sub === "push") return "git push publishes to a remote";
  if (sub === "reset" && rest.includes("--hard")) return "git reset --hard discards changes";
  if (sub === "clean" && !rest.some((a) => a === "-n" || a === "--dry-run")) {
    return "git clean deletes untracked files";
  }
  const paths = (xs: string[]) => {
    const dash = xs.indexOf("--");
    return dash >= 0 ? xs.slice(dash + 1) : xs.filter((a) => !a.startsWith("-"));
  };
  if (sub === "checkout") {
    const force = rest.some((a) => a === "-f" || a === "--force");
    const target = rest.includes("--") ? paths(rest) : rest.filter((a) => a === ".");
    if (force || manyPaths(target)) return "git checkout discards changes in many files";
  }
  if (sub === "restore") {
    const onlyStaged = rest.some((a) => a === "--staged" || a === "-S") && !rest.includes("-W");
    if (!onlyStaged && manyPaths(paths(rest))) return "git restore discards changes in many files";
  }
  return null;
};

const destructive: CommandCheck = (cmd) => baseDestructive(cmd) ?? autoDestructive(cmd);

/** Primeiro token que aponta para fora de `rootNorm`, ou `null`. */
function outsideToken(tokens: string[], rootNorm: string): string | null {
  for (const raw of tokens) {
    // `--output=/tmp/x`: o valor da opção também é caminho
    const t = raw.startsWith("-") && raw.includes("=") ? raw.slice(raw.indexOf("=") + 1) : raw;
    if (t.startsWith("~")) return raw; // home de alguém: sempre fora da raiz
    const dotted = t === ".." || t.startsWith("../") || t.includes("/../") || t.endsWith("/..");
    if (!t.startsWith("/") && !dotted) continue;
    if (t === "/dev/null") continue;
    const abs = posix.normalize(t.startsWith("/") ? t : posix.join(rootNorm, t));
    if (abs !== rootNorm && !abs.startsWith(`${rootNorm}/`)) return raw;
  }
  return null;
}

/** Caminho fora da raiz em qualquer parte do comando, inclusive em `bash -c "<script>"`. */
function outsideReason(command: string, rootNorm: string, depth = 0): string | null {
  if (depth > 4) return "shell nesting too deep";
  const parsed = parseCommand(command);
  if ("error" in parsed) return parsed.error;
  for (const { tokens } of parsed.parts) {
    const hit = outsideToken(tokens, rootNorm);
    if (hit !== null) return `'${hit}' is outside the project root`;
    for (const found of commandOf(tokens)) {
      if (!("script" in found)) continue;
      const inner = outsideReason(found.script, rootNorm, depth + 1);
      if (inner !== null) return inner;
    }
  }
  return null;
}

function classifyCommand(command: string, o: PolicyOptions): Verdict {
  const parsed = parseCommand(command);
  if ("error" in parsed) return ask(`the command cannot be checked (${parsed.error})`);
  const why = findReason(command, destructive);
  if (why !== null) return ask(`potentially destructive: ${why}`);
  const rootNorm = posix.normalize(o.projectRoot.replace(/\\/g, "/"));
  const outside = outsideReason(command, rootNorm);
  if (outside !== null) return ask(outside);
  const notAllowed = allowlistReason(command, parsePrefixes(o.allowPrefixes), rootNorm);
  if (notAllowed === null) return ALLOW;
  if (o.backend === "jail") return ALLOW;
  return ask(`${notAllowed}, and backend '${o.backend}' is not the network-less jail`);
}

export function classifyToolCall(
  tool: string,
  args: Record<string, unknown>,
  o: PolicyOptions,
): Verdict {
  if (o.yolo === true) return ALLOW;
  if (tool === "run_command") return classifyCommand(String(args.command ?? ""), o);
  if (GUARDED_TOOLS.has(tool)) {
    const path = String(args.path ?? "");
    const rel = relativeToRoot(o.projectRoot, path);
    if (rel === null) return ask(`'${path}' is outside the project root`);
    const pattern = protectedPattern(rel);
    if (pattern !== null) return ask(`'${path}' is a protected path (${pattern})`);
  }
  return ALLOW;
}
