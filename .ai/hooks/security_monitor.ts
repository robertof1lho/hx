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
// Trilha S2: cada wrapper declara as opções que conhece — `flags` (sem valor), `values`
// (consomem valor: colado ou o próximo token), `rest` (valor opcional só colado, xargs
// `-i`) — e quantos operandos posicionais precedem o comando (`timeout 5 rm`). Opção
// fora da tabela não se sabe se consome valor: o hook fica conservador e examina cada
// sufixo restante como possível comando (`sudo --nova valor rm -rf x` → `rm -rf x`).
type WrapperSpec = {
  flags?: string;
  values?: string;
  rest?: string;
  longFlags?: string[];
  longValues?: string[];
  positionals?: number;
};
const WRAPPERS: Record<string, WrapperSpec> = {
  sudo: {
    flags: "AbBEeHiKklnPSsVv",
    values: "ugCDprtUTR",
    longFlags: [
      "--askpass",
      "--background",
      "--bell",
      "--edit",
      "--help",
      "--set-home",
      "--login",
      "--remove-timestamp",
      "--reset-timestamp",
      "--list",
      "--non-interactive",
      "--preserve-groups",
      "--preserve-env",
      "--stdin",
      "--shell",
      "--validate",
      "--version",
    ],
    longValues: [
      "--user",
      "--group",
      "--close-from",
      "--chdir",
      "--prompt",
      "--role",
      "--type",
      "--other-user",
      "--host",
      "--command-timeout",
      "--chroot",
    ],
  },
  doas: { flags: "nsL", values: "uC" },
  env: {
    flags: "i0v",
    values: "uCS",
    longFlags: [
      "--ignore-environment",
      "--null",
      "--debug",
      "--list-signal-handling",
      "--default-signal",
      "--ignore-signal",
      "--block-signal",
    ],
    longValues: ["--unset", "--chdir", "--split-string"],
  },
  nohup: {},
  time: {
    flags: "pvqa",
    values: "fo",
    longFlags: ["--portability", "--verbose", "--quiet", "--append"],
    longValues: ["--format", "--output"],
  },
  command: { flags: "pvV" },
  exec: { flags: "cl", values: "a" },
  xargs: {
    flags: "0rtpxo",
    values: "adEILnPs",
    rest: "ile",
    longFlags: [
      "--null",
      "--no-run-if-empty",
      "--verbose",
      "--interactive",
      "--exit",
      "--open-tty",
      "--show-limits",
      "--replace",
      "--eof",
      "--max-lines",
    ],
    longValues: [
      "--arg-file",
      "--delimiter",
      "--max-args",
      "--max-procs",
      "--max-chars",
      "--process-slot-var",
    ],
  },
  nice: { values: "n", longValues: ["--adjustment"] },
  timeout: {
    flags: "v",
    values: "sk",
    longFlags: ["--foreground", "--preserve-status", "--verbose"],
    longValues: ["--signal", "--kill-after"],
    positionals: 1,
  },
  stdbuf: { values: "ioe", longValues: ["--input", "--output", "--error"] },
  ionice: {
    flags: "t",
    values: "cnpPu",
    longFlags: ["--ignore"],
    longValues: ["--class", "--classdata", "--pid", "--pgid", "--uid"],
  },
};
const KILLERS = new Set(["kill", "killall", "pkill"]);
// Shells cujo `-c "<script>"` é um comando a examinar como os demais.
const SHELLS = new Set(["bash", "sh", "zsh", "dash", "ksh", "fish"]);
// `su`/`runuser`: `-c`/`--command` carregam um script para o shell do usuário-alvo.
const SWITCH_USER = new Set(["su", "runuser"]);
const SU_VALUES = "sgGwu";
const SU_LONG_VALUES = new Set([
  "--shell",
  "--group",
  "--supp-group",
  "--whitelist-environment",
  "--user",
]);
const SU_COMMAND = new Set(["--command", "--session-command"]);
const MAX_DEPTH = 4;

const baseName = (t: string): string => t.split("/").pop() ?? t;

type Found = { name: string; args: string[] } | { script: string };

type Option = { kind: "flag" } | { kind: "value"; inline?: string } | { kind: "unknown" };

/** Como a opção `t` do wrapper se comporta: sem valor, com valor (colado ou o próximo) ou desconhecida. */
function optionOf(wrapper: string, spec: WrapperSpec, t: string): Option {
  if (t.startsWith("--")) {
    const eq = t.indexOf("=");
    const name = eq < 0 ? t : t.slice(0, eq);
    if (spec.longValues?.includes(name)) {
      return eq < 0 ? { kind: "value" } : { kind: "value", inline: t.slice(eq + 1) };
    }
    return spec.longFlags?.includes(name) ? { kind: "flag" } : { kind: "unknown" };
  }
  if (wrapper === "env" && t === "-") return { kind: "flag" };
  if (wrapper === "nice" && /^-\d+$/.test(t)) return { kind: "flag" };
  // opções curtas agrupadas (`-Eu root`): a primeira que consome valor leva o resto do token
  for (let j = 1; j < t.length; j += 1) {
    const ch = t[j] ?? "";
    if (spec.values?.includes(ch)) {
      return j === t.length - 1 ? { kind: "value" } : { kind: "value", inline: t.slice(j + 1) };
    }
    if (spec.rest?.includes(ch)) return { kind: "flag" };
    if (!spec.flags?.includes(ch)) return { kind: "unknown" };
  }
  return t.length > 1 ? { kind: "flag" } : { kind: "unknown" };
}

const isSplitString = (wrapper: string, t: string): boolean =>
  wrapper === "env" && (/^-[^-]*S/.test(t) || t.startsWith("--split-string"));

/** Scripts de `su -c`/`--command`, onde quer que apareçam (inclusive após `--`). */
function switchUserScripts(args: string[]): string[] {
  const scripts: string[] = [];
  for (let i = 0; i < args.length; i += 1) {
    const a = args[i] ?? "";
    if (a.startsWith("--")) {
      const eq = a.indexOf("=");
      const name = eq < 0 ? a : a.slice(0, eq);
      if (SU_COMMAND.has(name)) {
        const script = eq < 0 ? args[++i] : a.slice(eq + 1);
        if (script !== undefined) scripts.push(script);
      } else if (SU_LONG_VALUES.has(name) && eq < 0) {
        i += 1;
      }
      continue;
    }
    if (!/^-[a-zA-Z]/.test(a)) continue;
    for (let j = 1; j < a.length; j += 1) {
      const ch = a[j] ?? "";
      if (ch === "c") {
        const script = j === a.length - 1 ? args[++i] : a.slice(j + 1);
        if (script !== undefined) scripts.push(script);
        break;
      }
      if (SU_VALUES.includes(ch)) {
        if (j === a.length - 1) i += 1;
        break;
      }
    }
  }
  return scripts;
}

/** O que o comando de cabeça `head` executa de fato: ele mesmo ou o script de `-c`. */
function classify(head: string, args: string[]): Found[] {
  const name = baseName(head);
  if (SHELLS.has(name)) {
    // `bash -c`, `bash -lc`, `sh -ec`…: o primeiro operando após a opção é o script
    const c = args.findIndex((a) => /^-[a-zA-Z]*c[a-zA-Z]*$/.test(a));
    const script = c < 0 ? undefined : args[c + 1];
    if (script !== undefined) return [{ script }];
  }
  if (SWITCH_USER.has(name)) {
    const scripts = switchUserScripts(args);
    // `runuser -u root -- cmd` executa `cmd` direto: o que vem após `--` também é comando
    const dash = args.indexOf("--");
    const tail = name === "runuser" && dash >= 0 ? commandOf(args.slice(dash + 1)) : [];
    if (scripts.length > 0 || tail.length > 0)
      return [...scripts.map((script) => ({ script })), ...tail];
  }
  return [{ name, args }];
}

/**
 * Comandos que `tokens` pode executar. Com `fanout`, uma opção de wrapper desconhecida
 * faz cada sufixo restante virar candidato (sem novo fanout: todo sufixo já é coberto).
 */
function commandOf(tokens: string[], fanout = true): Found[] {
  let k = 0;
  let wrapper: string | null = null;
  let optsDone = false;
  let pending = 0;
  while (k < tokens.length) {
    const t = tokens[k] ?? "";
    const spec = WRAPPERS[baseName(t)];
    if (spec !== undefined && pending === 0) {
      wrapper = baseName(t);
      optsDone = false;
      pending = spec.positionals ?? 0;
      k += 1;
      continue;
    }
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(t)) {
      k += 1;
      continue;
    }
    if (wrapper !== null && !optsDone && t.startsWith("-")) {
      if (t === "--") {
        optsDone = true;
        k += 1;
        continue;
      }
      const option = optionOf(wrapper, WRAPPERS[wrapper] ?? {}, t);
      if (option.kind === "unknown") {
        if (!fanout) {
          k += 1;
          continue;
        }
        const found: Found[] = [];
        for (let j = k + 1; j < tokens.length; j += 1)
          found.push(...commandOf(tokens.slice(j), false));
        return found;
      }
      if (option.kind === "value" && isSplitString(wrapper, t)) {
        const script = option.inline ?? tokens[k + 1];
        if (script !== undefined) return [{ script }];
      }
      k += option.kind === "value" && option.inline === undefined ? 2 : 1;
      continue;
    }
    if (wrapper !== null && pending > 0) {
      pending -= 1;
      k += 1;
      continue;
    }
    break;
  }
  const head = tokens[k];
  if (head === undefined) return [];
  return classify(head, tokens.slice(k + 1));
}

function isRecursiveOrForce(arg: string): boolean {
  if (arg === "--recursive" || arg === "--force") return true;
  return /^-[a-zA-Z]*[rRf]/.test(arg) && !arg.startsWith("--");
}

/** Motivo da negação, ou `null` se o comando passa. */
export function destructiveReason(command: string, depth = 0): string | null {
  if (depth > MAX_DEPTH) return "shell nesting too deep";
  const parsed = parseCommand(command);
  if ("error" in parsed) return parsed.error;
  for (const { tokens } of parsed.parts) {
    for (const cmd of commandOf(tokens)) {
      if ("script" in cmd) {
        const inner = destructiveReason(cmd.script, depth + 1);
        if (inner !== null) return inner;
        continue;
      }
      if (cmd.name === "rm" && cmd.args.some(isRecursiveOrForce)) return "recursive/forced rm";
      if (KILLERS.has(cmd.name)) return `${cmd.name} terminates processes`;
      if (cmd.name === "find" && cmd.args.some((a) => a === "-delete" || a === "-exec")) {
        return "find with -delete/-exec";
      }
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
      reason: `BLOCKED: run_command '${command}': potentially destructive (${why}) (.ai/hooks/security_monitor.ts). Do not retry it in another form; reach the goal with a non-destructive command, or, if it is really needed, say in your final report that a human must run it.`,
    } satisfies ToolCallDecision;
  });
}
