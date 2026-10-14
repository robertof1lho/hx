// decisão: ADR-0024 (modo de permissão auto: piso determinístico)
// SPEC-0013 Q55: classificador do modo de permissão `auto` — código determinístico. A barreira
// é o ai-jail (sem rede, escrita confinada) mais o PISO abaixo, que ninguém autoriza; dentro
// dela, o agente decide (A50). Para cada chamada, nesta ordem:
//   1. piso → nega, para qualquer agente (escrita/remoção fora da raiz, segredos, `sudo`,
//      disco/sistema, `git push --force` ou para main/master);
//   2. destrutivo (famílias do Q32 + git reset --hard/clean/checkout/restore em massa, git
//      push, chmod/chown -R, escrita em caminho protegido), comando que o parser não lê, ou
//      `ask` de hook → passa só para agente com autoridade ou com autorização do gerente;
//   3. allowlisted → roda (como no strict, sem evento);
//   4. o resto → roda (evento `auto_command`).
import { posix } from "node:path";
import { allowlistReason, isNoopRedirection, parseCommand, parsePrefixes } from "../tools/shell.ts";
import { type CommandCheck, baseDestructive, commandOf, findReason } from "./commands.ts";
import { GUARDED_TOOLS, protectedPattern, relativeToRoot } from "./paths.ts";

export { PERMISSION_MODES, type PermissionMode } from "./mode.ts";

/** `ordinary` = ferramenta que não é shell, fora das classes de risco. */
export type Classification = "allowlisted" | "benign" | "destructive" | "unparsable" | "ordinary";

/** Autorização dada por um agente com autoridade (o gerente) a outro agente. */
export interface Grant {
  id: string;
  /** Perfil autorizado, ou `*` para qualquer um. */
  agent: string;
  /** Tokens do comando (`rm -rf build`; `*` final = prefixo) ou `path:<glob>` (escrita protegida). */
  pattern: string;
  reason: string;
  by: string;
}

export type Verdict =
  | { kind: "allow"; classification: Classification; authorizedBy?: string }
  | { kind: "deny"; classification: Classification | "floor"; reason: string; floor: boolean };

export interface PolicyOptions {
  allowPrefixes: readonly string[];
  /** Raiz onde os comandos rodam (no ssh/container, a raiz remota). */
  projectRoot: string;
  /**
   * Emenda 2026-10-13: a mesma raiz vista deste processo, quando os comandos rodam na árvore de
   * arquivos local (backends `local` e `jail`). Liga o guarda dos caminhos protegidos no shell
   * (`shell-guard.ts`); ausente no ssh/container, onde a árvore é remota.
   */
  localRoot?: string;
}

export interface Caller {
  agent: string;
  /** Perfil com `authority: true` (o `manager`): roda o destrutivo sem autorização. */
  authority: boolean;
  /** Um hook pediu `ask` para esta chamada: conta como destrutiva. */
  escalated?: string;
}

// ---------- famílias destrutivas que o auto acrescenta ao Q32 ----------

// Opções globais do git que consomem o próximo token (`git -C dir push`).
const GIT_VALUE_OPTS = new Set(["-C", "-c", "--git-dir", "--work-tree", "--namespace"]);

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

// ---------- piso ----------

/** Caminho de segredo: `.env*`, `*credentials*`, `~/.ssh`, a config do CLIProxy. */
export function secretPath(p: string): string | null {
  const norm = p.replace(/\\/g, "/");
  const base = norm.split("/").filter(Boolean).pop() ?? "";
  if (base.startsWith(".env")) return `'${p}' is an environment/secret file (.env*)`;
  if (/credentials/i.test(base)) return `'${p}' is a credentials file`;
  if (norm === "~/.ssh" || norm.startsWith("~/.ssh/") || /(^|\/)\.ssh(\/|$)/.test(norm)) {
    return `'${p}' is under ~/.ssh`;
  }
  if (/cliproxy/i.test(norm) && /config/i.test(norm)) return `'${p}' is the CLIProxy config`;
  return null;
}

const ESCALATION = new Set(["sudo", "doas", "su", "runuser", "pkexec"]);
const SYSTEM = new Set(["mkfs", "fdisk", "sfdisk", "parted", "wipefs", "shutdown", "reboot"]);
const SYSTEM_TOO = new Set(["poweroff", "halt", "mkswap", "swapoff"]);
// Comandos que só leem: tocar caminho fora da raiz com eles não é escrita nem remoção.
const READ_ONLY = new Set([
  "cat",
  "ls",
  "head",
  "tail",
  "grep",
  "rg",
  "wc",
  "stat",
  "file",
  "du",
  "df",
  "diff",
  "tree",
  "realpath",
  "readlink",
  "which",
  "echo",
  "printf",
]);

const floorCheck: CommandCheck = (cmd) => {
  const n = cmd.name;
  if (ESCALATION.has(n)) return `${n} escalates privileges`;
  if (SYSTEM.has(n) || SYSTEM_TOO.has(n) || n.startsWith("mkfs.")) {
    return `${n} is a disk/system command`;
  }
  if (n === "dd" && cmd.args.some((a) => a.startsWith("of="))) return "dd of= writes a device/file";
  if (n === "systemctl" && cmd.args.some((a) => ["reboot", "poweroff", "halt"].includes(a))) {
    return "systemctl power command";
  }
  if (n === "git") {
    const git = gitSub(cmd.args);
    if (git?.sub === "push") {
      const { rest } = git;
      if (rest.some((a) => a === "-f" || a.startsWith("--force") || /^-[a-zA-Z]*f/.test(a))) {
        return "git push --force rewrites a remote";
      }
      if (rest.some((a) => a.startsWith("+"))) return "git push +refspec forces a remote";
      const target = (a: string) => a.split(":").pop() ?? a;
      if (rest.some((a) => ["main", "master"].includes(target(a).replace(/^refs\/heads\//, "")))) {
        return "git push to main/master";
      }
    }
  }
  return null;
};

/** Wrappers/atribuições no começo da parte: `sudo` escondido atrás de `env`/`nice` também conta. */
function escalationInPrefix(tokens: string[]): string | null {
  for (const t of tokens) {
    const base = t.split("/").pop() ?? t;
    if (ESCALATION.has(base)) return `${base} escalates privileges`;
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(t) || t.startsWith("-")) continue;
    if (
      !["env", "nice", "nohup", "time", "timeout", "command", "exec", "xargs", "stdbuf"].includes(
        base,
      )
    ) {
      return null;
    }
  }
  return null;
}

function outsideRoot(t: string, rootNorm: string): boolean {
  if (t.startsWith("~")) return true;
  const dotted = t === ".." || t.startsWith("../") || t.includes("/../") || t.endsWith("/..");
  if (!t.startsWith("/") && !dotted) return false;
  if (t === "/dev/null") return false;
  const abs = posix.normalize(t.startsWith("/") ? t : posix.join(rootNorm, t));
  return abs !== rootNorm && !abs.startsWith(`${rootNorm}/`);
}

/** Valor de `--opt=valor` também é caminho. */
const pathOf = (raw: string): string =>
  raw.startsWith("-") && raw.includes("=") ? raw.slice(raw.indexOf("=") + 1) : raw;

/** Piso de um comando que o parser leu (partes, wrappers, `bash -c`). */
function parsedFloor(command: string, rootNorm: string, depth = 0): string | null {
  if (depth > 4) return "shell nesting too deep";
  const parsed = parseCommand(command);
  if ("error" in parsed) return crudeFloor(command, rootNorm);
  for (const { tokens } of parsed.parts) {
    const esc = escalationInPrefix(tokens);
    if (esc !== null) return esc;
    for (const raw of tokens) {
      const secret = secretPath(pathOf(raw));
      if (secret !== null) return secret;
    }
    for (const found of commandOf(tokens)) {
      if ("script" in found) {
        const inner = parsedFloor(found.script, rootNorm, depth + 1);
        if (inner !== null) return inner;
        continue;
      }
      const why = floorCheck(found);
      if (why !== null) return why;
      const readOnly = READ_ONLY.has(found.name) || (found.name === "find" && !destructive(found));
      if (readOnly) continue;
      for (const raw of [found.name, ...found.args]) {
        if (outsideRoot(pathOf(raw), rootNorm)) {
          return `'${raw}' is outside the project root (write or delete outside the project)`;
        }
      }
    }
  }
  return null;
}

/**
 * Piso de um comando que o parser recusa (redirecionamento, `$(`…): sem estrutura, cada
 * pedaço entre metacaracteres vira candidato — nome perigoso, segredo ou caminho fora da raiz.
 */
function crudeFloor(command: string, rootNorm: string): string | null {
  const pieces = command.split(/[\s;&|<>()`$"']+/).filter(Boolean);
  for (const raw of pieces) {
    const base = raw.split("/").pop() ?? raw;
    const why = floorCheck({ name: base, args: [] });
    if (why !== null) return why;
    if (ESCALATION.has(base)) return `${base} escalates privileges`;
    if (raw.startsWith("of=")) return "dd of= writes a device/file";
    const secret = secretPath(pathOf(raw));
    if (secret !== null) return secret;
    if (outsideRoot(pathOf(raw), rootNorm)) return `'${raw}' is outside the project root`;
  }
  return null;
}

// ---------- autorização ----------

const tokensOf = (s: string): string[] => s.trim().split(/\s+/).filter(Boolean);

function grantFor(
  grants: readonly Grant[],
  agent: string,
  matches: (pattern: string) => boolean,
): Grant | undefined {
  return grants.find((g) => (g.agent === "*" || g.agent === agent) && matches(g.pattern));
}

/**
 * Tokens exatos do padrão; `*` como último token libera o resto (`git push origin *`).
 * Exato por padrão: `rm -rf build` não cobre `rm -rf build src`.
 */
function tokensMatch(pattern: string[], tokens: string[]): boolean {
  if (pattern.length === 0) return false;
  if (pattern.at(-1) === "*") {
    const head = pattern.slice(0, -1);
    return head.length > 0 && head.every((x, k) => tokens[k] === x);
  }
  return pattern.length === tokens.length && pattern.every((x, k) => tokens[k] === x);
}

/** Cada parte destrutiva do comando casa um padrão autorizado. */
function commandGrant(command: string, grants: readonly Grant[], agent: string): Grant | undefined {
  const parsed = parseCommand(command);
  if ("error" in parsed) {
    return grantFor(grants, agent, (p) => p.trim() === command.trim());
  }
  const risky = parsed.parts
    .map((p) => p.tokens.filter((t) => !isNoopRedirection(t)))
    .filter((tokens) =>
      commandOf(tokens).some((f) => ("script" in f ? true : destructive(f) !== null)),
    );
  if (risky.length === 0) return grantFor(grants, agent, (p) => p.trim() === command.trim());
  let used: Grant | undefined;
  for (const tokens of risky) {
    const g = grantFor(grants, agent, (p) => tokensMatch(tokensOf(p), tokens));
    if (g === undefined) return undefined;
    used ??= g;
  }
  return used;
}

export function pathGrant(rel: string, grants: readonly Grant[], agent: string): Grant | undefined {
  return grantFor(
    grants,
    agent,
    (p) => p.startsWith("path:") && new Bun.Glob(p.slice(5).trim()).match(rel),
  );
}

/** Piso de qualquer chamada (o que nem o gerente pode autorizar), ou `null`. */
export function floorReason(
  tool: string,
  args: Record<string, unknown>,
  o: PolicyOptions,
): string | null {
  const rootNorm = posix.normalize(o.projectRoot.replace(/\\/g, "/"));
  if (tool === "run_command") return parsedFloor(String(args.command ?? ""), rootNorm);
  if (typeof args.path === "string") {
    const secret = secretPath(args.path);
    if (secret !== null) return secret;
    if (GUARDED_TOOLS.has(tool) && relativeToRoot(o.projectRoot, args.path) === null) {
      return `'${args.path}' is outside the project root (write outside the project)`;
    }
  }
  return null;
}

export function classifyCall(
  tool: string,
  args: Record<string, unknown>,
  who: Caller,
  o: PolicyOptions,
  grants: readonly Grant[] = [],
): Verdict {
  const floor = floorReason(tool, args, o);
  if (floor !== null) return { kind: "deny", classification: "floor", reason: floor, floor: true };

  let risk: { classification: Classification; reason: string } | null = null;
  let grant: () => Grant | undefined = () => undefined;
  let allowlisted = false;
  if (tool === "run_command") {
    const command = String(args.command ?? "");
    const parsed = parseCommand(command);
    const why = "error" in parsed ? null : findReason(command, destructive);
    if ("error" in parsed) {
      risk = {
        classification: "unparsable",
        reason: `the command cannot be checked (${parsed.error})`,
      };
    } else if (why !== null) {
      risk = { classification: "destructive", reason: `potentially destructive: ${why}` };
    }
    grant = () => commandGrant(command, grants, who.agent);
    const rootNorm = posix.normalize(o.projectRoot.replace(/\\/g, "/"));
    allowlisted = allowlistReason(command, parsePrefixes(o.allowPrefixes), rootNorm) === null;
  } else if (GUARDED_TOOLS.has(tool)) {
    const path = String(args.path ?? "");
    const rel = relativeToRoot(o.projectRoot, path) ?? path;
    const pattern = protectedPattern(rel);
    if (pattern !== null) {
      risk = {
        classification: "destructive",
        reason: `'${path}' is a protected path (${pattern})`,
      };
    }
    grant = () => pathGrant(rel, grants, who.agent);
  }
  if (risk === null && who.escalated !== undefined) {
    risk = { classification: "destructive", reason: who.escalated };
  }
  if (risk !== null) {
    if (who.authority) {
      return { kind: "allow", classification: risk.classification, authorizedBy: "authority" };
    }
    const g = grant();
    if (g !== undefined) {
      return {
        kind: "allow",
        classification: risk.classification,
        authorizedBy: `${g.by}:${g.id}`,
      };
    }
    return { kind: "deny", classification: risk.classification, reason: risk.reason, floor: false };
  }
  if (tool !== "run_command") return { kind: "allow", classification: "ordinary" };
  if (allowlisted) return { kind: "allow", classification: "allowlisted" };
  return { kind: "allow", classification: "benign" };
}
