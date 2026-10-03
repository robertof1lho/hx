// SPEC-0013 Q32: vigia `run_command` (a tool de shell real; `bash` não existe)
// e nega comandos potencialmente destrutivos, pedindo execução humana.
// Reaproveita o parser da allowlist (src/tools/shell.ts, Q04): o que o parser
// recusa (redirecionamento, `$(`, crase, `&` isolado) é negado aqui também — o
// hook vale mesmo com `yolo`, quando a allowlist não roda —, e o que ele aceita
// (inclusive `2>&1`, Q04.2) é examinado por token, parte a parte.
import {
  BEFORE_TOOL_CALL,
  type HookRegistry,
  type ToolCallDecision,
} from "../../src/hooks/registry.ts";
import { parseCommand } from "../../src/tools/shell.ts";

// Prefixos que só embrulham o comando real: `sudo rm -rf x` ainda é `rm`.
const WRAPPERS = new Set(["sudo", "env", "nohup", "time", "command", "exec", "xargs", "doas"]);
const KILLERS = new Set(["kill", "killall", "pkill"]);
// Auditoria R7: opções do wrapper que consomem um valor — em `sudo -u root rm`, `root` é
// valor de `-u`, não o comando. `env -S` carrega um comando inteiro (examinado à parte).
const VALUE_OPTS: Record<string, Set<string>> = {
  sudo: new Set(["-u", "-g", "-C", "-D", "-p", "-r", "-t", "-U", "-T", "-R"]),
  doas: new Set(["-u", "-C"]),
  env: new Set(["-u", "-C", "-S"]),
  time: new Set(["-f", "-o"]),
  exec: new Set(["-a"]),
  xargs: new Set(["-a", "-d", "-E", "-I", "-L", "-n", "-P", "-s"]),
};
const LONG_VALUE_OPTS: Record<string, Set<string>> = {
  sudo: new Set(["--user", "--group", "--close-from", "--chdir", "--prompt", "--role", "--type"]),
  env: new Set(["--unset", "--chdir", "--split-string"]),
  time: new Set(["--format", "--output"]),
  xargs: new Set(["--arg-file", "--delimiter", "--max-lines", "--max-args", "--max-procs"]),
};
// Shells cujo `-c "<script>"` é um comando a examinar como os demais.
const SHELLS = new Set(["bash", "sh", "zsh", "dash", "ksh", "fish"]);
const MAX_DEPTH = 4;

const baseName = (t: string): string => t.split("/").pop() ?? t;

type Found = { name: string; args: string[] } | { script: string };

/**
 * Valor que a opção `t` do `wrapper` consome: `inline` (colado, `-uroot`/`--user=root`),
 * `next` (o próximo token) ou nenhum.
 */
function optionValue(wrapper: string, t: string): { inline: string } | "next" | null {
  if (t.startsWith("--")) {
    const eq = t.indexOf("=");
    const name = eq < 0 ? t : t.slice(0, eq);
    if (!LONG_VALUE_OPTS[wrapper]?.has(name)) return null;
    return eq < 0 ? "next" : { inline: t.slice(eq + 1) };
  }
  // opções curtas agrupadas (`-Eu root`): a primeira que consome valor leva o resto do token
  const opts = VALUE_OPTS[wrapper];
  for (let j = 1; j < t.length; j += 1) {
    if (opts?.has(`-${t[j]}`)) return j === t.length - 1 ? "next" : { inline: t.slice(j + 1) };
  }
  return null;
}

const isSplitString = (wrapper: string, t: string): boolean =>
  wrapper === "env" && (/^-[^-]*S/.test(t) || t.startsWith("--split-string"));

function commandOf(tokens: string[]): Found | null {
  let k = 0;
  let wrapper: string | null = null;
  while (k < tokens.length) {
    const t = tokens[k] ?? "";
    if (WRAPPERS.has(baseName(t))) {
      wrapper = baseName(t);
      k += 1;
      continue;
    }
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(t)) {
      k += 1;
      continue;
    }
    if (wrapper !== null && t.startsWith("-")) {
      if (t === "--") {
        wrapper = null;
        k += 1;
        continue;
      }
      const value = optionValue(wrapper, t);
      if (value !== null && isSplitString(wrapper, t)) {
        const script = value === "next" ? tokens[k + 1] : value.inline;
        if (script !== undefined) return { script };
      }
      k += value === "next" ? 2 : 1;
      continue;
    }
    break;
  }
  const head = tokens[k];
  if (head === undefined) return null;
  const name = baseName(head);
  const args = tokens.slice(k + 1);
  if (SHELLS.has(name)) {
    // `bash -c`, `bash -lc`, `sh -ec`…: o primeiro operando após a opção é o script
    const c = args.findIndex((a) => /^-[a-zA-Z]*c[a-zA-Z]*$/.test(a));
    const script = c < 0 ? undefined : args[c + 1];
    if (script !== undefined) return { script };
  }
  return { name, args };
}

function isRecursiveOrForce(arg: string): boolean {
  if (arg === "--recursive" || arg === "--force") return true;
  return /^-[a-zA-Z]*[rRf]/.test(arg) && !arg.startsWith("--");
}

/** Motivo da negação, ou `null` se o comando passa. */
export function destructiveReason(command: string, depth = 0): string | null {
  if (depth > MAX_DEPTH) return "aninhamento de shell excessivo";
  const parsed = parseCommand(command);
  if ("error" in parsed) return parsed.error;
  for (const { tokens } of parsed.parts) {
    const cmd = commandOf(tokens);
    if (cmd === null) continue;
    if ("script" in cmd) {
      const inner = destructiveReason(cmd.script, depth + 1);
      if (inner !== null) return inner;
      continue;
    }
    if (cmd.name === "rm" && cmd.args.some(isRecursiveOrForce)) return "rm recursivo/forçado";
    if (KILLERS.has(cmd.name)) return `${cmd.name} encerra processos`;
    if (cmd.name === "find" && cmd.args.some((a) => a === "-delete" || a === "-exec")) {
      return "find com -delete/-exec";
    }
  }
  return null;
}

export function register(hooks: HookRegistry): void {
  hooks.on(BEFORE_TOOL_CALL, (name: string, args: Record<string, unknown>) => {
    if (name !== "run_command") return null;
    const command = String(args.command ?? "");
    const why = destructiveReason(command);
    if (why === null) return null;
    return {
      allow: false,
      reason: `Comando potencialmente destrutivo detectado (${why}): '${command}'. Por favor, execute manualmente ou autorize explicitamente.`,
    } satisfies ToolCallDecision;
  });
}
