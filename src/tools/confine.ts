// SPEC-0013 Q36: confinamento de escrita de uma fase (PLAN): `write_file`/`edit_file` só nos
// caminhos exatos dados; leitura segue livre; qualquer outra ferramenta que pode escrever
// (`run_command`, `delegate`, `note_append`…) devolve `BLOCKED:`. Falha fechada: o que não é
// leitura conhecida nem declara `mutates: false` conta como escrita. Erro de política é
// observação para o modelo (`BLOCKED:`), nunca exceção.
// ADR-0032: um caminho com curinga (`test/**`) é glob (fase REPRODUCE); `commands` mantém o
// `run_command` para os comandos dados (sem encadear nem redirecionar), como nas fases
// REPRODUCE e SIMPLIFY, que precisam rodar os testes.
// decisão: ADR-0032
import { posix } from "node:path";
import { type Tool, ToolRegistry } from "./registry.ts";

const FILE_WRITERS = new Set(["write_file", "edit_file"]);
const READERS = new Set([
  "read_file",
  "list_dir",
  "grep",
  "find_files",
  "skill_open",
  "note_read",
  "run_inspect",
]);

const slash = (p: string): string => p.replace(/\\/g, "/");

/**
 * Caminho relativo à raiz, normalizado; `null` quando sai dela ou é absoluto. Absoluto é
 * recusado e não convertido: o `Sandbox` junta todo caminho à raiz, então `/raiz/a` iria parar
 * em `<raiz>/raiz/a` — aceitar aqui liberaria um arquivo diferente do conferido.
 */
function normalize(path: string): string | null {
  const p = slash(path);
  if (p.startsWith("/") || /^[A-Za-z]:/.test(p)) return null;
  const n = posix.normalize(p);
  return n === ".." || n.startsWith("../") ? null : n;
}

const GLOB = /[*?[{]/;

/** Saída que pode seguir o comando: `2>&1` e um pipe para head/tail/grep/wc. */
const TAIL = /^(?:\s+2>&1)?(?:\s*\|\s*(?:head|tail|grep|wc)(?:\s+[^|;&<>`$\n]*)?)?\s*$/;
const UNSAFE = /[;&|<>`$\n\r]/;

/** `true` quando `command` começa por um dos `commands` (palavra inteira) e não encadeia. */
export function commandAllowed(command: string, commands: readonly string[]): boolean {
  const cmd = command.trim();
  for (const prefix of commands) {
    const p = prefix.trim();
    if (!p || !(cmd === p || cmd.startsWith(`${p} `))) continue;
    // Tudo depois do primeiro `2>&1`/`|` tem de ser a cauda permitida; antes dele, nada inseguro.
    const cut = cmd.search(/\s+2>&1|\|/);
    const head = cut < 0 ? cmd : cmd.slice(0, cut);
    const tail = cut < 0 ? "" : cmd.slice(cut);
    if (!UNSAFE.test(head) && TAIL.test(tail)) return true;
  }
  return false;
}

/**
 * Cópia do registro com as escritas confinadas a `writePaths` (relativos à raiz do projeto:
 * caminho exato, ou glob quando tem curinga). Mesmos nomes e schemas: muda só o resultado de
 * uma escrita fora do escopo. `commands` (ADR-0032) deixa o `run_command` rodar esses comandos.
 */
export function confineWrites(
  registry: ToolRegistry,
  writePaths: readonly string[],
  opts: { commands?: readonly string[] } = {},
): ToolRegistry {
  const allowed = new Set(writePaths.map(normalize).filter((p): p is string => p !== null));
  const globs = [...allowed].filter((p) => GLOB.test(p)).map((p) => new Bun.Glob(p));
  const inScope = (path: string): boolean => allowed.has(path) || globs.some((g) => g.match(path));
  const scope = [...allowed].join(", ") || "nothing";
  const commands = opts.commands;
  const out = new ToolRegistry();
  for (const name of registry.names()) {
    const tool = registry.get(name) as Tool;
    if (READERS.has(name) || tool.mutates === false) {
      out.add(tool);
    } else if (FILE_WRITERS.has(name)) {
      out.add({
        ...tool,
        // o loop lê o escopo para o aviso de exploração pedir o arquivo da fase, não "a edição"
        writeScope: [...allowed],
        fn: (args, ctx) => {
          const raw = String(args.path ?? "");
          const path = normalize(raw);
          if (path === null || !inScope(path)) {
            return `BLOCKED: this phase may write only ${scope}; '${raw}' is outside it. Leave other files as they are and describe the change you have in mind in ${scope} instead.`;
          }
          return tool.fn(args, ctx);
        },
      });
    } else if (name === "run_command" && commands) {
      out.add({
        ...tool,
        fn: (args, ctx) => {
          const command = String(args.command ?? "");
          if (!commandAllowed(command, commands)) {
            return `BLOCKED: in this phase run_command runs only ${commands.join(", ")} (optionally followed by 2>&1 and a pipe into head, tail, grep or wc); '${command}' is outside that.`;
          }
          return tool.fn(args, ctx);
        },
      });
    } else {
      out.add({
        ...tool,
        fn: () =>
          `BLOCKED: '${name}' is not available in this phase: it may write outside ${scope}, the only path this phase may write. Use the read tools and write your result to ${scope}.`,
      });
    }
  }
  return out;
}
