// decisão: ADR-0038
// Aplica o preset da pilha ao projeto: portões, `[tools].allow_commands`, `[setup]` e `.gitignore`.
// O `hx onboard` chama logo depois da fundação (projeto novo: antes do esqueleto, para o commit do
// esqueleto ter portões) ou depois dos portões detectados (projeto existente: só allowlist e
// setup). Edição cirúrgica do `.hx/config.toml`: só acrescenta ou troca a chave tocada, mantém o
// resto como está e só grava se o TOML resultante continua válido.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { type Config, DEFAULT_ALLOW } from "../config/index.ts";
import { setupFromToml } from "../config/sections.ts";
import {
  type PresetGate,
  STACK_PRESETS,
  type StackId,
  type StackPreset,
  detectProjectStack,
  parseStackId,
  presetGates,
} from "../config/stack-presets.ts";

export interface PresetApplied {
  preset: StackPreset;
  /** De onde veio a pilha: declarada por quem chamou, manifestos ou ADRs/AGENTS.md. */
  source: "explicit" | "manifest" | "docs";
  gatesWritten: PresetGate[];
  allowAdded: string[];
  setupWritten: boolean;
  ignoreAdded: string[];
}

export interface ApplyOptions {
  /** Pilha explícita; ausente = detectada (manifestos, depois ADRs e AGENTS.md). */
  stack?: StackId;
  /** Grava os portões do preset (padrão true; o projeto existente mantém os detectados). */
  gates?: boolean;
  /** Troca os portões declarados pelos do preset (a pessoa confirmou no `--handoff`). */
  replaceGates?: boolean;
  print?: (s: string) => void;
}

/** Tira do TOML a tabela `[name]` inteira (cabeçalho até o próximo cabeçalho). */
export function removeTable(text: string, name: string): string {
  const out: string[] = [];
  let skipping = false;
  for (const line of text.split("\n")) {
    if (ANY_HEADER.test(line)) skipping = HEADER.exec(line)?.[1]?.trim() === name;
    if (!skipping) out.push(line);
  }
  return out.join("\n").replace(/\n{3,}/g, "\n\n");
}

/** Tira do TOML todo bloco `[[validation.gates]]` (cabeçalho até o próximo cabeçalho). */
export function removeGateBlocks(text: string): string {
  const lines = text.split("\n");
  const out: string[] = [];
  let skipping = false;
  for (const line of lines) {
    if (ANY_HEADER.test(line)) skipping = /^\s*\[\[\s*validation\.gates\s*\]\]/.test(line);
    if (!skipping) out.push(line);
  }
  return out.join("\n").replace(/\n{3,}/g, "\n\n");
}

const HEADER = /^\s*\[([^\][]+)\]\s*(?:#.*)?$/;
/** Cabeçalho de tabela (`[x]`) ou de lista de tabelas (`[[x]]`); nunca uma linha de valor. */
const ANY_HEADER = /^\s*\[\[?[^\]="',]+\]\]?\s*(?:#.*)?$/;

/** Fim de um valor TOML que começa na linha `i` (arrays em várias linhas incluídos). */
function valueEnd(lines: string[], i: number): number {
  const first = lines[i] ?? "";
  const value = first.slice(first.indexOf("=") + 1);
  let depth = 0;
  let inStr = false;
  for (let k = i; k < lines.length; k++) {
    const text = k === i ? value : (lines[k] ?? "");
    for (let c = 0; c < text.length; c++) {
      const ch = text[c];
      if (inStr) {
        if (ch === "\\") c++;
        else if (ch === '"') inStr = false;
      } else if (ch === '"') inStr = true;
      else if (ch === "#") break;
      else if (ch === "[") depth++;
      else if (ch === "]") depth--;
    }
    if (depth <= 0) return k;
  }
  return i;
}

/** `key = value` em `[table]`: troca o valor (mesmo em várias linhas) ou insere após o cabeçalho. */
export function setTomlValue(text: string, table: string, key: string, value: string): string {
  const lines = text.split("\n");
  const start = lines.findIndex((l) => HEADER.exec(l)?.[1]?.trim() === table);
  if (start < 0) {
    const sep = text === "" || text.endsWith("\n\n") ? "" : text.endsWith("\n") ? "\n" : "\n\n";
    return `${text}${sep}[${table}]\n${key} = ${value}\n`;
  }
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    if (ANY_HEADER.test(lines[i] ?? "")) {
      end = i;
      break;
    }
  }
  const keyRe = new RegExp(`^\\s*${key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*=`);
  for (let i = start + 1; i < end; i++) {
    if (keyRe.test(lines[i] ?? "")) {
      const last = valueEnd(lines, i);
      lines.splice(i, last - i + 1, `${key} = ${value}`);
      return lines.join("\n");
    }
  }
  lines.splice(start + 1, 0, `${key} = ${value}`);
  return lines.join("\n");
}

const tomlList = (xs: string[]): string => `[${xs.map((x) => JSON.stringify(x)).join(", ")}]`;

interface RawProject {
  validation?: { gates?: { cmd?: unknown; enabled?: unknown }[] };
  tools?: { allow_commands?: unknown };
  setup?: unknown;
}

function parse(text: string): RawProject | null {
  try {
    return Bun.TOML.parse(text) as RawProject;
  } catch {
    return null;
  }
}

/** Entradas que faltam no `.gitignore` (compara sem a barra final). */
function addIgnores(root: string, entries: string[]): string[] {
  if (!entries.length) return [];
  const path = join(root, ".gitignore");
  const before = existsSync(path) ? readFileSync(path, "utf8") : "";
  const have = new Set(
    before
      .split("\n")
      .map((l) => l.trim().replace(/^\//, "").replace(/\/$/, ""))
      .filter(Boolean),
  );
  const add = entries.filter((e) => !have.has(e.replace(/\/$/, "")));
  if (!add.length) return [];
  const sep = before === "" || before.endsWith("\n") ? "" : "\n";
  writeFileSync(
    path,
    `${before}${sep}${before ? "\n" : ""}# Ambiente e caches da pilha (hx, ADR-0038)\n${add.join("\n")}\n`,
  );
  return add;
}

/** Comentário do hx sobre os portões de uma pilha (qualquer rótulo, para achar o de uma pilha antiga). */
const GATES_NOTE =
  /^# Portões da pilha .* \(hx, ADR-0038\): o que o hx roda para conferir o trabalho\.$/m;
const ONBOARD_GATES_NOTE =
  "# Portões configurados pelo hx onboard: comandos que o hx roda para conferir o trabalho.";
const SETUP_NOTE = [
  "# Dependências (hx, ADR-0038): o hx roda estes comandos, com rede, antes dos portões e de novo",
  "# quando um manifesto muda. Os agentes não têm rede e não instalam nada.",
];

/**
 * Os comentários que o hx grava ficam colados no que explicam: o dos portões (com o rótulo da
 * pilha atual) logo acima do primeiro `[[validation.gates]]`, o das dependências logo acima de
 * `[setup]`. Tirar os blocos de uma pilha antiga deixava os comentários dela soltos: no
 * finance-plan (bun), "Portões da pilha Python com pip e venv" ficou acima de `[tools]` e o das
 * dependências apareceu duas vezes. Aqui os do hx saem de onde estiverem e voltam ao lugar certo.
 */
export function placeNotes(
  text: string,
  label: string,
  which: { gates: boolean; setup: boolean },
): string {
  const gatesNote = `# Portões da pilha ${label} (hx, ADR-0038): o que o hx roda para conferir o trabalho.`;
  const drop = (l: string): boolean =>
    (which.gates && (GATES_NOTE.test(l) || l === ONBOARD_GATES_NOTE)) ||
    (which.setup && SETUP_NOTE.includes(l));
  const lines = text.split("\n").filter((l) => !drop(l));
  const above = (re: RegExp, note: string[]): void => {
    const at = lines.findIndex((l) => re.test(l));
    if (at < 0) return;
    const blank = at > 0 && (lines[at - 1] ?? "").trim() !== "" ? [""] : [];
    lines.splice(at, 0, ...blank, ...note);
  };
  if (which.gates) above(/^\s*\[\[\s*validation\.gates\s*\]\]/, [gatesNote]);
  if (which.setup) above(/^\s*\[\s*setup\s*\]\s*(?:#.*)?$/, SETUP_NOTE);
  return lines.join("\n").replace(/\n{3,}/g, "\n\n");
}

/**
 * Aplica o preset; devolve null quando a pilha não foi reconhecida (nada muda). Atualiza também o
 * `cfg` em memória (portões, allowlist e setup), para o resto do onboarding ver o que foi gravado.
 */
export function applyStackPreset(cfg: Config, opts: ApplyOptions = {}): PresetApplied | null {
  const root = cfg.projectRoot;
  const detected = opts.stack ? null : detectProjectStack(root);
  const id = opts.stack ?? detected?.id;
  if (!id) return null;
  const preset = STACK_PRESETS[id];
  const path = join(root, ".hx", "config.toml");
  const before = existsSync(path) ? readFileSync(path, "utf8") : "";
  const raw = parse(before);
  if (!raw) return null; // TOML do usuário já inválido: não mexe

  let text = opts.replaceGates ? removeGateBlocks(before) : before;
  if (opts.replaceGates) cfg.gates = [];
  // 1. portões: os do preset que ainda não estão lá (comando igual = mesmo portão)
  const existing = opts.replaceGates
    ? []
    : [
        ...(raw.validation?.gates ?? []).map((g) => String(g.cmd ?? "").trim()),
        ...cfg.gates.map((g) => g.cmd.trim()),
      ];
  const gatesWritten =
    opts.gates === false ? [] : presetGates(id, root).filter((g) => !existing.includes(g.cmd));
  if (gatesWritten.length) {
    const blocks = gatesWritten.map(
      (g) =>
        `[[validation.gates]]\nname = ${JSON.stringify(g.name)}\ncmd  = ${JSON.stringify(g.cmd)}\n`,
    );
    const sep = text === "" ? "" : text.endsWith("\n") ? "\n" : "\n\n";
    text = `${text}${sep}${blocks.join("\n")}`;
  }
  // 2. allowlist: a atual (ou o padrão com os portões) + a da pilha + todo portão
  const declared = Array.isArray(raw.tools?.allow_commands)
    ? (raw.tools?.allow_commands as unknown[]).map(String)
    : null;
  // pilha trocada (a pessoa confirmou): sai o que era da pilha antiga (allowlist e portões dela)
  const oldId = parseStackId((raw.setup as { stack?: unknown } | undefined)?.stack);
  const swapping = opts.replaceGates === true && oldId !== null && oldId !== preset.id;
  const oldOnly = swapping && oldId ? new Set([...STACK_PRESETS[oldId].allow]) : new Set<string>();
  const oldGates = opts.replaceGates
    ? (raw.validation?.gates ?? []).map((g) => String(g.cmd ?? "").trim())
    : [];
  const base = (declared ?? [...DEFAULT_ALLOW]).filter(
    (a) => !oldOnly.has(a) && !oldGates.includes(a),
  );
  const gateCmds = [...existing, ...gatesWritten.map((g) => g.cmd)].filter(Boolean);
  const allow = [...new Set([...base, ...preset.allow, ...gateCmds])];
  const allowAdded = allow.filter((a) => !(declared ?? []).includes(a));
  if (declared === null || allowAdded.length || allow.length !== declared.length)
    text = setTomlValue(text, "tools", "allow_commands", tomlList(allow));
  // 3. setup: quando o usuário ainda não declarou o seu, ou quando a pilha foi trocada
  if (swapping) text = removeTable(text, "setup");
  const setupWritten = raw.setup === undefined || swapping;
  if (setupWritten) {
    const sep = text === "" ? "" : text.endsWith("\n") ? "\n" : "\n\n";
    text = `${text}${sep}[setup]
stack     = ${JSON.stringify(preset.id)}
commands  = ${tomlList(preset.setup)}
manifests = ${tomlList(preset.manifests)}
`;
  }
  text = placeNotes(text, preset.label, {
    gates: gatesWritten.length > 0 || opts.replaceGates === true || GATES_NOTE.test(before),
    setup: setupWritten || SETUP_NOTE.some((l) => before.includes(l)),
  });
  const after = parse(text);
  if (!after) return null;
  if (text !== before) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
  }
  const ignoreAdded = addIgnores(root, preset.ignore);
  // o mesmo estado em memória (o onboarding segue com este `cfg`)
  cfg.gates = [...cfg.gates, ...gatesWritten.map((g) => ({ name: g.name, cmd: g.cmd }))];
  cfg.allowCommands = allow;
  cfg.setup = setupFromToml(after.setup);
  const applied: PresetApplied = {
    preset,
    source: opts.stack ? "explicit" : (detected?.source ?? "manifest"),
    gatesWritten,
    allowAdded,
    setupWritten,
    ignoreAdded,
  };
  if (opts.print) for (const l of presetSummary(applied)) opts.print(l);
  return applied;
}

/** O resumo em pt-BR simples. */
export function presetSummary(a: PresetApplied): string[] {
  const from =
    a.source === "docs"
      ? "pelas decisões de tecnologia"
      : a.source === "manifest"
        ? "pelos arquivos do projeto"
        : "como pedido";
  const lines = [`🧰 Pilha: ${a.preset.label} (reconhecida ${from}).`];
  if (a.gatesWritten.length)
    lines.push(
      `   Verificações configuradas: ${a.gatesWritten.map((g) => `\`${g.cmd}\``).join(", ")}. A primeira tarefa só termina com elas passando.`,
    );
  if (a.allowAdded.length)
    lines.push(
      `   Comandos que os agentes podem rodar: ${a.allowAdded.map((c) => `\`${c}\``).join(", ")}`,
    );
  if (a.setupWritten)
    lines.push(
      `   Dependências: o hx instala com \`${a.preset.setup.join(" && ")}\` antes de conferir o trabalho (os agentes não têm internet).`,
    );
  return lines;
}
