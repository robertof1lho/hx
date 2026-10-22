// decisão: ADR-0040 (metadados da sessão do Claude Code nos runs do hx)
// `hx cc statusline` · `hx cc hook` · `hx cc install [--root <projeto>]`.
//   - statusline: grava o retrato da sessão do CC e devolve a linha da statusline do próprio
//     operador (a de `~/.claude/settings.json`, nunca a do projeto: evita recursão), ou uma linha
//     curta do hx. Rápido, nunca lança, nunca imprime erro na statusline.
//   - hook: SessionStart/SessionEnd/PostToolUse (`mcp__hx__.*`); sai 0 sempre, sem saída.
//   - install: grava a statusline e os hooks no `.claude/settings.json` do projeto (mescla); com
//     `--otel [--otel-port N]` liga também a telemetria do CC para o receptor do observatório.
//   - user-statusline [--remove]: com o "sim" da pessoa (ADR-0045), aponta o `statusLine` de
//     `~/.claude/settings.json` para o hx, guardando o original (cc-user-statusline.ts).
// Fora o `user-statusline`, as configurações do usuário só são lidas, nunca escritas.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  fallbackStatusLine,
  parseHookJson,
  recordHook,
  recordStatusline,
} from "../observability/cc-session.ts";
import {
  installUserStatusline,
  removeUserStatusline,
  runLines,
  savedStatusline,
  savedUserCommand,
} from "./cc-user-statusline.ts";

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
      windowsHide: true,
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
  // ADR-0045: instalada no usuário, a statusline original fica guardada e as linhas dos runs entram.
  const saved = savedStatusline(deps.home);
  let base: string | null = null;
  try {
    const command =
      userStatusLine(deps.userSettings)?.command ?? (saved ? savedUserCommand(deps.home) : null);
    if (command) base = await (deps.run ?? shellStatusRunner)(command, stdin);
  } catch {
    // cai na linha do hx
  }
  base ??= `${fallbackStatusLine(input)}\n`;
  if (!saved) return base;
  try {
    const ws = input.workspace;
    const dir =
      (ws && typeof ws === "object" && !Array.isArray(ws)
        ? ((ws as Rec).project_dir ?? (ws as Rec).current_dir)
        : undefined) ?? input.cwd;
    const extra = runLines(deps.home, typeof dir === "string" ? dir : "", deps.now);
    if (extra.length) return `${base.replace(/\n*$/, "\n")}${extra.join("\n")}\n`;
  } catch {
    // índice ou trace ilegível: só a statusline de sempre
  }
  return base;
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

/** Porta padrão do receptor OTLP do observatório (`[otel] port` do observatorio.toml). */
export const DEFAULT_OTEL_PORT = 4318;

/**
 * Variáveis de ambiente que ligam a telemetria do Claude Code para o receptor local do observatório
 * (nomes de code.claude.com/docs/en/monitoring-usage): exportador OTLP http/json, sem cabeçalhos
 * (o receptor só aceita localhost), exportação de métricas a cada 10 s (padrão do CC: 60 s) e de
 * eventos a cada 5 s. Prompts e conteúdo de ferramentas não são ligados (`OTEL_LOG_*` ficam fora).
 */
export function otelEnv(port: number): Record<string, string> {
  return {
    CLAUDE_CODE_ENABLE_TELEMETRY: "1",
    OTEL_METRICS_EXPORTER: "otlp",
    OTEL_LOGS_EXPORTER: "otlp",
    OTEL_EXPORTER_OTLP_PROTOCOL: "http/json",
    OTEL_EXPORTER_OTLP_ENDPOINT: `http://127.0.0.1:${port}`,
    OTEL_METRIC_EXPORT_INTERVAL: "10000",
    OTEL_LOGS_EXPORT_INTERVAL: "5000",
  };
}

export interface CcInstallResult {
  status: "created" | "updated" | "unchanged" | "invalid";
  path: string;
  /** O comando de statusline do projeto que o do hx substituiu (não era do hx). */
  replacedStatusLine: string | null;
  refreshInterval: number;
  /** Porta do receptor OTel configurada com `--otel`; ausente sem a opção. */
  otelPort?: number;
}

/**
 * Mescla a statusline e os hooks do hx no `.claude/settings.json` do projeto. Entradas do hx
 * antigas (outro caminho do executável) são trocadas; as de outros donos ficam. Um arquivo que não
 * é JSON de objeto fica como está (`invalid`).
 */
export function ensureCcSettings(
  root: string,
  hx: string[],
  opts: { userSettings: string; otel?: { port: number } },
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
  // `--otel`: só o bloco `env` do projeto, chave a chave (as outras variáveis ficam como estão).
  if (opts.otel) {
    if (doc.env !== undefined && !isRec(doc.env))
      return { status: "invalid", path, replacedStatusLine: null, refreshInterval };
    doc.env = { ...((doc.env as Rec | undefined) ?? {}), ...otelEnv(opts.otel.port) };
  }
  const otelPort = opts.otel?.port;
  if (JSON.stringify(doc) === before)
    return { status: "unchanged", path, replacedStatusLine: null, refreshInterval, otelPort };
  mkdirSync(join(root, ".claude"), { recursive: true });
  writeFileSync(path, `${JSON.stringify(doc, null, 2)}\n`);
  return {
    status: existed ? "updated" : "created",
    path,
    replacedStatusLine,
    refreshInterval,
    otelPort,
  };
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
  if (r.otelPort !== undefined)
    lines.push(
      `   OpenTelemetry: ligado no env do projeto (exportador http/json para http://127.0.0.1:${r.otelPort}, métricas a cada 10s e eventos a cada 5s);`,
      "   o Claude Code passa a mandar tokens e custo por modelo (inclusive de subagentes) ao observatório. Não envia prompts nem conteúdo de ferramentas.",
      "   Precisa do observatório rodando (`hx observatorio` ou `hx observatorio serve`): sem ele o Claude Code só ignora a exportação; os dados voltam a vir da statusline.",
      "   Reinicie as sessões do Claude Code abertas neste projeto para valer.",
    );
  return lines;
}

/** `--otel-port N` válido (1–65535), ou o padrão; null quando o valor é inválido. */
export function parseOtelPort(args: string[]): number | null {
  const i = args.indexOf("--otel-port");
  if (i < 0) return DEFAULT_OTEL_PORT;
  const n = Number(args[i + 1]);
  return Number.isInteger(n) && n >= 1 && n <= 65535 ? n : null;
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
    const port = parseOtelPort(args);
    if (port === null) {
      console.error("hx cc install: --otel-port deve ser um número de 1 a 65535");
      return 2;
    }
    const r = ensureCcSettings(root, deps.hx, {
      userSettings: userSettingsPath(),
      ...(args.includes("--otel") ? { otel: { port } } : {}),
    });
    console.log("Claude Code ↔ hx:");
    for (const l of installLines(r)) console.log(l);
    return r.status === "invalid" ? 1 : 0;
  }
  if (sub === "user-statusline") {
    const path = userSettingsPath();
    const r = args.includes("--remove")
      ? removeUserStatusline(path, deps.home)
      : installUserStatusline(path, deps.home, ccCommandLine(deps.hx, "statusline"));
    for (const l of userStatuslineLines(r.status, r.path)) console.log(l);
    return r.status === "invalid" ? 1 : 0;
  }
  console.error(
    "uso: hx cc statusline | hx cc hook | hx cc install [--otel [--otel-port N]] [--root <projeto>] | hx cc user-statusline [--remove]",
  );
  return 2;
}

/** Linhas em pt-BR do `hx cc user-statusline` (e do `hx setup`). */
export function userStatuslineLines(status: string, path: string): string[] {
  switch (status) {
    case "installed":
      return [
        `✓ statusline do Claude Code (${path}) mostra os runs do hx; a sua continua aparecendo em cima`,
        `  backup em ${path}.hx-bak · para desfazer: hx cc user-statusline --remove`,
      ];
    case "unchanged":
      return ["✓ a statusline do Claude Code já mostra os runs do hx"];
    case "removed":
      return [`✓ statusline original de volta em ${path}`];
    case "absent":
      return ["a statusline do Claude Code não era a do hx; nada mudou"];
    default:
      return [`⚠ ${path} não é um JSON que eu consiga ler; não mexi nele`];
  }
}
