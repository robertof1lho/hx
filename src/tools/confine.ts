// SPEC-0013 Q36: confinamento de escrita de uma fase (PLAN): `write_file`/`edit_file` só nos
// caminhos exatos dados; leitura segue livre; qualquer outra ferramenta que pode escrever
// (`run_command`, `delegate`, `note_append`…) devolve `BLOCKED:`. Falha fechada: o que não é
// leitura conhecida nem declara `mutates: false` conta como escrita. Erro de política é
// observação para o modelo (`BLOCKED:`), nunca exceção.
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

/**
 * Cópia do registro com as escritas confinadas a `writePaths` (caminhos exatos, relativos à
 * raiz do projeto). Mesmos nomes e schemas: muda só o resultado de uma escrita fora do escopo.
 */
export function confineWrites(registry: ToolRegistry, writePaths: readonly string[]): ToolRegistry {
  const allowed = new Set(writePaths.map(normalize).filter((p): p is string => p !== null));
  const scope = [...allowed].join(", ") || "nothing";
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
          if (path === null || !allowed.has(path)) {
            return `BLOCKED: this phase may write only ${scope}; '${raw}' is outside it. Leave other files as they are and describe the change you have in mind in ${scope} instead.`;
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
