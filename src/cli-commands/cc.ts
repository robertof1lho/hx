// decisão: ADR-0040 (metadados da sessão do Claude Code nos runs do hx)
// `hx cc statusline` · `hx cc hook` · `hx cc install [--root <projeto>]`.
//   - statusline: grava o retrato da sessão do CC e devolve a linha da statusline do próprio
//     operador (a de `~/.claude/settings.json`, nunca a do projeto: evita recursão), ou uma linha
//     curta do hx. Rápido, nunca lança, nunca imprime erro na statusline.
//   - hook: SessionStart/SessionEnd/PostToolUse (`mcp__hx__.*`); sai 0 sempre, sem saída.
//   - install: grava a statusline e os hooks no `.claude/settings.json` do projeto (mescla).
// As configurações do usuário (`~/.claude/settings.json`) só são lidas, nunca escritas.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  fallbackStatusLine,
  parseHookJson,
  recordHook,
  recordStatusline,
} from "../observability/cc-session.ts";

/** Teto da statusline do operador: o CC já cancela a dele; aqui só não deixamos um processo preso. */
const USER_STATUSLINE_TIMEOUT_MS = 3_000;
/** Intervalo de atualização da statusline do hx quando o operador não tem um. */
export const DEFAULT_REFRESH_S = 5;

export function userSettingsPath(): string {
  return join(homedir(), ".claude", "settings.json");
}

type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec => typeof v === "object" && v !== null && !Array.isArray(v);

function readJsonObject(path: string): Rec | null {
  try {
    const v: unknown = JSON.parse(readFileSync(path, "utf8"));
    return isRec(v) ? v : null;
  } catch {
    return null;
  }
}

/** Marca da statusline do hx: um comando com ela nunca é chamado de dentro dela (recursão). */
const OWN_STATUSLINE = /\bcc\s+statusline\b/;
const OWN_HOOK = /\bcc\s+hook\s*$/;

/** A statusline do usuário (`statusLine.command`), sem a do hx; null se não houver. */
export function userStatusLine(path: string): { command: string; refreshInterval?: number } | null {
  const sl = readJsonObject(path)?.statusLine;
  if (!isRec(sl) || sl.type !== "command" || typeof sl.command !== "string") return null;
  if (!sl.command.trim() || OWN_STATUSLINE.test(sl.command)) return null;
  return {
    command: sl.command,
    ...(typeof sl.refreshInterval === "number" ? { refreshInterval: sl.refreshInterval } : {}),
  };
}

/** Roda o comando da statusline do usuário (pelo shell, como o CC faz) com o mesmo stdin. */
export type StatusRunner = (command: string, stdin: string) => Promise<string | null>;

export const shellStatusRunner: StatusRunner = async (command, stdin) => {
  try {
    const proc = Bun.spawn(["sh", "-c", command], {
      stdin: new TextEncoder().encode(stdin),
      stdout: "pipe",
      stderr: "ignore",
      env: process.env as Record<string, string>,
    });
    const timer = setTimeout(() => proc.kill(), USER_STATUSLINE_TIMEOUT_MS);
    const [out, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
    clearTimeout(timer);
    return code === 0 || out ? out : null;
  } catch {
    return null;
  }
};

export interface StatuslineDeps {
  home: string;
  userSettings: string;
  run?: StatusRunner;
  now?: Date;
}

/** O que a statusline imprime. Grava o retrato antes; qualquer falha vira a linha curta. */
export async function ccStatusline(stdin: string, deps: StatuslineDeps): Promise<string> {
  const input = parseHookJson(stdin) ?? {};
  try {
    recordStatusline(deps.home, input, deps.now);
  } catch {
    // disco cheio, HOME só leitura: a statusline segue
  }
  try {
    const user = userStatusLine(deps.userSettings);
    if (user) {
      const out = await (deps.run ?? shellStatusRunner)(user.command, stdin);
      if (out !== null) return out;
    }
  } catch {
    // cai na linha do hx
  }
  return `${fallbackStatusLine(input)}\n`;
}

/** `hx cc hook`: grava e nunca falha. */
export function ccHook(stdin: string, home: string, now?: Date): void {
  try {
    const input = parseHookJson(stdin);
    if (input) recordHook(home, input, now);
  } catch {
    // o hook nunca bloqueia nem quebra a ferramenta
  }
}

// ---------- install ----------

/** `'texto'` só quando precisa (espaço, aspas, metacaracteres). */
function shellWord(s: string): string {
  return /^[A-Za-z0-9_./:@%+=-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`;
}

export function ccCommandLine(hx: string[], sub: "statusline" | "hook"): string {
  return [...hx.map(shellWord), "cc", sub].join(" ");
}

export const HOOK_EVENTS: { event: string; matcher?: string }[] = [
  { event: "SessionStart" },
  { event: "SessionEnd" },
  { event: "PostToolUse", matcher: "mcp__hx__.*" },
];

export interface CcInstallResult {
  status: "created" | "updated" | "unchanged" | "invalid";
  path: string;
  /** O comando de statusline do projeto que o do hx substituiu (não era do hx). */
  replacedStatusLine: string | null;
  refreshInterval: number;
}

/**
 * Mescla a statusline e os hooks do hx no `.claude/settings.json` do projeto. Entradas do hx
 * antigas (outro caminho do executável) são trocadas; as de outros donos ficam. Um arquivo que não
 * é JSON de objeto fica como está (`invalid`).
 */
export function ensureCcSettings(
  root: string,
  hx: string[],
  opts: { userSettings: string },
): CcInstallResult {
  const path = join(root, ".claude", "settings.json");
  const user = userStatusLine(opts.userSettings);
  const refreshInterval = user?.refreshInterval ?? DEFAULT_REFRESH_S;
  const existed = existsSync(path);
  let doc: Rec = {};
  if (existed) {
    const parsed = readJsonObject(path);
    if (!parsed) return { status: "invalid", path, replacedStatusLine: null, refreshInterval };
    doc = parsed;
  }
  const before = JSON.stringify(doc);
  const prev = doc.statusLine;
  const prevCommand = isRec(prev) && typeof prev.command === "string" ? prev.command : null;
  const replacedStatusLine = prevCommand && !OWN_STATUSLINE.test(prevCommand) ? prevCommand : null;
  doc.statusLine = {
    type: "command",
    command: ccCommandLine(hx, "statusline"),
    refreshInterval,
  };
  if (doc.hooks !== undefined && !isRec(doc.hooks))
    return { status: "invalid", path, replacedStatusLine: null, refreshInterval };
  const hooks: Rec = { ...((doc.hooks as Rec | undefined) ?? {}) };
  const hookCmd = ccCommandLine(hx, "hook");
  for (const { event, matcher } of HOOK_EVENTS) {
    const groups = Array.isArray(hooks[event]) ? (hooks[event] as unknown[]) : [];
    // Tira o hook do hx de onde estiver (outro caminho, outro matcher) e põe o atual no fim.
    const kept: unknown[] = [];
    for (const g of groups) {
      if (!isRec(g) || !Array.isArray(g.hooks)) {
        kept.push(g);
        continue;
      }
      const inner = g.hooks.filter(
        (h) => !(isRec(h) && typeof h.command === "string" && OWN_HOOK.test(h.command)),
      );
      if (inner.length) kept.push({ ...g, hooks: inner });
    }
    kept.push({
      ...(matcher ? { matcher } : {}),
      hooks: [{ type: "command", command: hookCmd }],
    });
    hooks[event] = kept;
  }
  doc.hooks = hooks;
  if (JSON.stringify(doc) === before)
    return { status: "unchanged", path, replacedStatusLine: null, refreshInterval };
  mkdirSync(join(root, ".claude"), { recursive: true });
  writeFileSync(path, `${JSON.stringify(doc, null, 2)}\n`);
  return { status: existed ? "updated" : "created", path, replacedStatusLine, refreshInterval };
}

/** Linhas em pt-BR do que a instalação fez (para o `hx cc install` e o `hx onboard --handoff`). */
export function installLines(r: CcInstallResult): string[] {
  if (r.status === "invalid")
    return [
      "   ⚠ O .claude/settings.json desta pasta não é um JSON que eu consiga ler; não mexi nele. Corrija e rode `hx cc install`.",
    ];
  const lines = [
    r.status === "unchanged"
      ? "   .claude/settings.json: a statusline e os hooks do hx já estavam lá"
      : "   .claude/settings.json: statusline e hooks do hx (custo, modelo e effort da sessão do Claude Code ficam ligados aos runs)",
    `   statusline: atualiza a cada ${r.refreshInterval}s; a sua statusline de usuário continua aparecendo (o hx a chama e repassa a saída)`,
    "   hooks: SessionStart, SessionEnd e PostToolUse das ferramentas mcp__hx__*",
  ];
  if (r.replacedStatusLine)
    lines.push(
      `   ⚠ Troquei a statusline que este projeto tinha (${r.replacedStatusLine}); o hx repassa só a de usuário (~/.claude/settings.json).`,
    );
  return lines;
}

async function readStdin(): Promise<string> {
  try {
    return await new Response(Bun.stdin.stream()).text();
  } catch {
    return "";
  }
}

/** `hx cc <sub>`; devolve o código de saída. */
export async function ccCommand(
  args: string[],
  root: string,
  deps: { home: string; hx: string[] },
): Promise<number> {
  const sub = args[0];
  if (sub === "statusline") {
    const line = await ccStatusline(await readStdin(), {
      home: deps.home,
      userSettings: userSettingsPath(),
    });
    process.stdout.write(line);
    return 0;
  }
  if (sub === "hook") {
    ccHook(await readStdin(), deps.home);
    return 0;
  }
  if (sub === "install") {
    const r = ensureCcSettings(root, deps.hx, { userSettings: userSettingsPath() });
    console.log("Claude Code ↔ hx:");
    for (const l of installLines(r)) console.log(l);
    return r.status === "invalid" ? 1 : 0;
  }
  console.error("uso: hx cc statusline | hx cc hook | hx cc install [--root <projeto>]");
  return 2;
}
