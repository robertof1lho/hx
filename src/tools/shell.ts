// paridade: reference/harness/tools/shell.py
// Execução de comandos via Operations. A allowlist (por token, SPEC-0013 Q04) é
// lógica de string pura — independe de onde o comando roda.
import { posix } from "node:path";
import { LocalOperations, selectShell } from "../operations/local.ts";
import { splitPipestatus, withPipestatus } from "../operations/pipestatus.ts";
import type { Sandbox } from "./fs.ts";
import { ABORTED_PREFIX, type Tool, type ToolContext, secondsLeft } from "./registry.ts";

const MAX_OUTPUT = 8_000;

// SPEC-0013 Q04: o comando é tokenizado (aspas simples/duplas respeitadas) e
// dividido em partes por `&&`, `||`, `;` e `|`. Fora de aspas simples, recusa
// `` ` ``, `$(`, `>`, `<`, quebra de linha e `&` isolado; `2>&1` e o descarte em `/dev/null` passam.
// Q53: barras invertidas seguem as regras do bash, para o filtro ver o mesmo comando.
type Parsed = { parts: { tokens: string[]; afterPipe: boolean }[] } | { error: string };

/** Duplicação de descritor (`2>&1`, `1>&2`, `>&2`) ou descarte em `/dev/null`
 *  (`2>/dev/null`, `>> /dev/null`, `&>/dev/null`), seguido de fim, espaço ou separador. */
const NOOP_REDIRECTION = /^(?:[12]?>&[12]|(?:[12]?>>?|&>)\s*\/dev\/null)(?=$|[\s;|&])/;

/** Token que `parseCommand` gerou para um redirecionamento sem efeito: os filtros o ignoram. */
export function isNoopRedirection(token: string): boolean {
  return /^(?:[12]?>&[12]|(?:[12]?>>?|&>)\/dev\/null)$/.test(token);
}

export function parseCommand(cmd: string): Parsed {
  const parts: { tokens: string[]; afterPipe: boolean }[] = [];
  let tokens: string[] = [];
  let cur: string | null = null;
  let afterPipe = false;
  const endToken = () => {
    if (cur !== null) tokens.push(cur);
    cur = null;
  };
  const endPart = (nextAfterPipe: boolean) => {
    endToken();
    parts.push({ tokens, afterPipe });
    tokens = [];
    afterPipe = nextAfterPipe;
  };
  let i = 0;
  while (i < cmd.length) {
    const c = cmd[i] ?? "";
    if (c === "'") {
      const j = cmd.indexOf("'", i + 1);
      if (j < 0) return { error: "unclosed single quote" };
      cur = (cur ?? "") + cmd.slice(i + 1, j);
      i = j + 1;
      continue;
    }
    if (c === '"') {
      // Q53: entre aspas duplas o bash só trata `\"`, `\\`, `\$` e `` \` `` como escape
      // (a barra some); antes de qualquer outro caractere a barra fica. `$(`/`` ` `` sem
      // escape continuam recusados — escapados, são texto literal para o bash.
      let inner = "";
      let j = i + 1;
      for (; j < cmd.length; j++) {
        const d = cmd[j] ?? "";
        if (d === '"') break;
        if (d === "\\" && j + 1 < cmd.length && '"\\$`'.includes(cmd[j + 1] ?? "")) {
          inner += cmd[j + 1];
          j++;
          continue;
        }
        if (d === "`" || (d === "$" && cmd[j + 1] === "(")) {
          return { error: "command substitution (` or $() is not allowed" };
        }
        inner += d;
      }
      if (j >= cmd.length) return { error: "unclosed double quote" };
      cur = (cur ?? "") + inner;
      i = j + 1;
      continue;
    }
    if (c === "\\") {
      // Q53: fora de aspas a barra torna literal o próximo caractere (inclusive `|`, `;`,
      // `>`, `&` e espaço), como no bash. No fim do comando seria continuação de linha.
      const nx = cmd[i + 1];
      if (nx === undefined) return { error: "trailing backslash is not allowed" };
      if (nx === "\n" || nx === "\r") return { error: "newline is not allowed" };
      cur = (cur ?? "") + nx;
      i += 2;
      continue;
    }
    if (cur === null) {
      // Redirecionamentos que só juntam ou descartam saída não escrevem nada: `2>&1`, `>&2`,
      // `2>/dev/null`, `> /dev/null`, `&>/dev/null`. Viram um token que os filtros ignoram
      // (`isNoopRedirection`); redirecionar para arquivo continua recusado.
      const m = NOOP_REDIRECTION.exec(cmd.slice(i));
      if (m) {
        tokens.push(m[0].replace(/\s+/g, ""));
        i += m[0].length;
        continue;
      }
    }
    if (c === "`" || cmd.startsWith("$(", i)) {
      return { error: "command substitution (` or $() is not allowed" };
    }
    if (c === ">" || c === "<") return { error: `redirection '${c}' is not allowed` };
    if (c === "\n" || c === "\r") return { error: "newline is not allowed" };
    if (c === "&" || c === "|") {
      if (cmd[i + 1] === c) {
        endPart(false);
        i += 2;
        continue;
      }
      if (c === "&") return { error: "lone '&' (background) is not allowed" };
      endPart(true);
      i += 1;
      continue;
    }
    if (c === ";") {
      endPart(false);
      i += 1;
      continue;
    }
    if (/\s/.test(c)) {
      endToken();
      i += 1;
      continue;
    }
    cur = (cur ?? "") + c;
    i += 1;
  }
  endPart(false);
  return { parts };
}

// Filtros de pipe liberados por padrão (o hx já trunca a saída).
const PIPE_FILTERS = ["head", "tail", "grep", "wc"];
// Q03.3: comandos de leitura (fora de repo git, decidem o efeito do run_command).
const READ_COMMANDS = [
  "cat",
  "ls",
  "grep",
  "git diff",
  "git log",
  "git status",
  "head",
  "tail",
  "wc",
  "find",
];

function startsWithTokens(tokens: string[], prefix: string[]): boolean {
  return prefix.length > 0 && prefix.every((p, k) => tokens[k] === p);
}

/** Trilha S5: rótulo da linha que o run_command acrescenta ao resultado com os
 *  arquivos que o comando alterou; a compactação lê essa linha (arquivos tocados). */
export const RUN_CHANGED_LABEL = "[files changed by the command: ";
const MAX_CHANGED_SHOWN = 50;
// -uall: arquivo novo dentro de diretório novo aparece pelo caminho, não pelo diretório.
const GIT_STATUS = "git status --porcelain -uall";

/** Caminho de uma linha do `git status --porcelain` ("XY caminho", "R  velho -> novo"). */
function porcelainPath(line: string): string {
  const raw = line.slice(3);
  const arrow = raw.indexOf(" -> ");
  const path = arrow >= 0 ? raw.slice(arrow + 4) : raw;
  return path.startsWith('"') && path.endsWith('"') ? path.slice(1, -1) : path;
}

/** Trilha S5: caminhos cuja linha no `git status --porcelain` mudou entre antes e depois
 *  (entrou, saiu ou trocou de estado). Arquivo já sujo antes e editado de novo sem
 *  mudar de estado não aparece — o porcelain não distingue conteúdo. */
export function changedPaths(before: string, after: string): string[] {
  const a = new Set(before.split("\n").filter(Boolean));
  const b = new Set(after.split("\n").filter(Boolean));
  const out = new Set<string>();
  for (const l of b) if (!a.has(l)) out.add(porcelainPath(l));
  for (const l of a) if (!b.has(l)) out.add(porcelainPath(l));
  return [...out];
}

/** Aviso gravado no report quando o run libera o shell sem allowlist (Q28). */
export const YOLO_WARNING = "yolo";

/**
 * SPEC-0013 Q28: `yolo` só com confirmação explícita (`--unsafe-yolo`).
 * Lança se `yolo` vier sem ela.
 */
export function assertYolo(yolo: boolean, unsafeYolo: boolean): void {
  if (yolo && !unsafeYolo) {
    throw new Error("yolo desliga a allowlist do shell; confirme com --unsafe-yolo");
  }
}

/** Avisos que as opções do shell deixam no report (`warnings`). */
export function shellWarnings(opts: { yolo?: boolean }): string[] {
  return opts.yolo ? [YOLO_WARNING] : [];
}

/** Prefixos da allowlist já tokenizados. */
export function parsePrefixes(allowPrefixes: readonly string[]): string[][] {
  return allowPrefixes.map((p) => p.trim().split(/\s+/).filter(Boolean));
}

/**
 * SPEC-0013 Q57.2 (A62): atribuições de ambiente que podem preceder um comando liberado no
 * modo strict — lista fechada de variáveis de saída/terminal, valor simples. `PATH=`,
 * `LD_PRELOAD=` e qualquer outra seguem fora: o prefixo da allowlist casa depois delas.
 */
const ENV_PREFIX = /^(FORCE_COLOR|NO_COLOR|CI|TERM)=[A-Za-z0-9_.-]{0,32}$/;

function withoutEnvPrefix(tokens: string[]): string[] {
  let k = 0;
  while (k < tokens.length && ENV_PREFIX.test(tokens[k] ?? "")) k++;
  return tokens.slice(k);
}

/**
 * Q04: motivo do bloqueio pela allowlist (com a parte culpada), ou `null` se toda parte
 * casa um prefixo. `cd` só para dentro de `rootNorm`; após `|`, os filtros de pipe.
 */
export function allowlistReason(
  cmd: string,
  prefixes: string[][],
  rootNorm: string,
): string | null {
  const parsed = parseCommand(cmd);
  if ("error" in parsed) return parsed.error;
  for (const { tokens: raw, afterPipe } of parsed.parts) {
    const tokens = withoutEnvPrefix(raw.filter((t) => !isNoopRedirection(t)));
    const part = raw.join(" ");
    if (tokens.length === 0) return `empty part in '${cmd}'`;
    if (tokens[0] === "cd") {
      const dest = tokens[1] ?? "";
      const abs = posix.normalize(
        dest.startsWith("/") ? dest : posix.join(rootNorm, dest.replace(/\\/g, "/")),
      );
      if (tokens.length !== 2 || (abs !== rootNorm && !abs.startsWith(`${rootNorm}/`))) {
        return `'${part}' leaves the project directory`;
      }
      continue;
    }
    if (afterPipe && PIPE_FILTERS.includes(tokens[0] ?? "")) continue;
    if (!prefixes.some((p) => startsWithTokens(tokens, p))) {
      return `'${part}' is not in the allowlist`;
    }
  }
  return null;
}

/**
 * Q55: o que o modelo lê quando a allowlist bloqueia no modo strict — o caminho real de
 * autorização é do operador (modo auto ou `[tools].allow_commands`), não um pedido no chat.
 */
export const STRICT_HINT =
  'This task is in strict permission mode, so you cannot get it approved from here: the operator can allow it by running in auto mode (`[permissions] mode = "auto"`) or by adding it to `[tools].allow_commands`. Reach the goal with an allowed command, or say in your final report that this command is needed.';

export function shellTools(
  sandbox: Sandbox,
  allowPrefixes: string[],
  // `beforeRun` (ADR-0038): o setup das dependências do harness; a nota que devolve vai no topo
  // da saída do comando.
  opts: { yolo?: boolean; timeoutS?: number; beforeRun?: () => Promise<string | undefined> } = {},
): Tool[] {
  const yolo = opts.yolo ?? false;
  const timeoutS = opts.timeoutS ?? 180;

  const prefixes = parsePrefixes(allowPrefixes);
  const rootNorm = posix.normalize(sandbox.root.replace(/\\/g, "/"));
  const blocked = (cmd: string): string | null =>
    yolo ? null : allowlistReason(cmd, prefixes, rootNorm);

  // Tarefa H: o invólucro do pipestatus é POSIX; só o backend local no cmd.exe fica sem ele.
  const posixShell = !(sandbox.ops instanceof LocalOperations) || selectShell().kind !== "cmd";

  let lastEffect: "read" | "write" = "read";
  const runCommand = async (args: Record<string, unknown>, ctx?: ToolContext): Promise<string> => {
    const command = String(args.command ?? "");
    lastEffect = "read";
    // Q55: chamada liberada pela política do modo auto não passa de novo pela allowlist.
    const motivo = ctx?.permitted === true ? null : blocked(command);
    if (motivo !== null) {
      return (
        `BLOCKED: ${motivo} (command: '${command}'). ` +
        `Allowed prefixes: ${JSON.stringify(allowPrefixes)}. ${STRICT_HINT}`
      );
    }
    // Q03.3: o efeito vem do que mudou de fato (hash do `git status`), não do
    // fato de ser shell. Fora de repo git: lista de comandos de leitura.
    // Q20: o timeout efetivo é min(timeoutS, deadline restante do run).
    const left = secondsLeft(ctx);
    if (left !== undefined && left <= 0) {
      return "ERROR: run time exhausted (max_wall_seconds); command not executed.";
    }
    const effTimeout =
      left === undefined ? timeoutS : Math.max(1, Math.min(timeoutS, Math.ceil(left)));
    const signal = ctx?.signal;
    const note = opts.beforeRun ? await opts.beforeRun() : undefined;
    const before = await sandbox.ops.run(GIT_STATUS, 10, signal);
    const r = await sandbox.ops.run(
      posixShell ? withPipestatus(command) : command,
      effTimeout,
      signal,
    );
    if (r.aborted) {
      lastEffect = "write"; // pode ter mudado algo antes de morrer
      return `${ABORTED_PREFIX} command cancelled (process group killed): '${command}'`;
    }
    let changed: string[] = [];
    if (before.exitCode === 0) {
      const after = await sandbox.ops.run(GIT_STATUS, 10);
      lastEffect = after.stdout !== before.stdout ? "write" : "read";
      if (after.exitCode === 0) changed = changedPaths(before.stdout, after.stdout);
    } else {
      const head = command.trim().split(/\s+/).slice(0, 2).join(" ");
      const leitura = READ_COMMANDS.some((c) => head === c || head.startsWith(`${c} `));
      lastEffect = r.exitCode === 0 && !leitura ? "write" : "read";
    }
    if (r.timedOut) return `ERROR: command timed out after ${effTimeout}s: '${command}'`;
    const { stderr, pipestatus } = splitPipestatus(r.stderr);
    const ps = pipestatus ? ` (pipestatus=${pipestatus.join(" ")})` : "";
    let out = (r.stdout || "") + (stderr ? `\n[stderr]\n${stderr}` : "");
    if (out.length > MAX_OUTPUT) {
      out = `${out.slice(0, MAX_OUTPUT / 2)}\n…[truncated]…\n${out.slice(-MAX_OUTPUT / 2)}`;
    }
    const extra =
      changed.length > MAX_CHANGED_SHOWN ? ` (+${changed.length - MAX_CHANGED_SHOWN})` : "";
    const changedLine = changed.length
      ? `\n${RUN_CHANGED_LABEL}${changed.slice(0, MAX_CHANGED_SHOWN).join(", ")}${extra}]`
      : "";
    return `exit=${r.exitCode}${ps}\n${out.trim() || "(no output)"}${changedLine}${note ? `\n${note}` : ""}`;
  };

  return [
    {
      name: "run_command",
      description:
        "Run a shell command in the project directory; returns `exit=<code>` then stdout " +
        "(stderr after `[stderr]`), capped at 8000 chars, plus the files the command changed. " +
        "When a pipeline stage failed, `exit=<code> (pipestatus=<s1> <s2> …)` lists each " +
        "stage's exit code; `exit=` stays the shell's normal exit code (no pipefail). " +
        "Runs only when every part's leading tokens match an allowed prefix; parts may be " +
        "joined with `&&`, `||`, `;` and piped only into head, tail, grep or wc. A part may " +
        "start with FORCE_COLOR, NO_COLOR, CI or TERM assignments (simple values). Redirection " +
        "(`>`, `<`, except `2>&1`), `$(`, backticks, newlines and background `&` are blocked. " +
        "The command is killed at its timeout or at the end of the run's time budget. To read " +
        "or search files, prefer read_file and grep.",
      parameters: {
        type: "object",
        properties: {
          command: {
            type: "string",
            description: "Single-line command, e.g. `bun test test/foo.test.ts 2>&1 | tail -n 40`.",
          },
        },
        required: ["command"],
      },
      fn: runCommand,
      effect: () => lastEffect,
      mutates: true,
      // `mutates` vale para permissão; não é "a edição" que o limite de exploração cobra (só
      // write_file/edit_file declaram `writesFiles`), então revisor e test-runner ficam fora dele.
      writesFiles: false,
      dangerous: true,
    },
  ];
}
