// Nomes de ferramenta que o `tools:` de um perfil (`.ai/agents/*.md`) pode listar. Lista estática
// para o `hx wiki lint` (`src/wiki/lint-prompts.ts`) acusar nome desconhecido sem montar o
// registro do run (que mora em `orchestrator/`). `test/tools/catalog.test.ts` a confere contra o
// registro real: ferramenta nova no registro sem entrada aqui quebra o teste.
//
// Fora da lista de propósito: `complete_task` (o loop a injeta quando o perfil exige conclusão),
// `authorize` (vem de `authority: true` no modo auto, não do frontmatter) e `wiki_ingest` /
// `request_orchestrator` (só do worker, concedidas pelo `.ai/workers.toml`).
import { MCP_TOOL_PREFIX } from "./mcp.ts";

/** Ferramentas do registro do run que um perfil pode pedir pelo nome. */
export const PROFILE_TOOL_NAMES: readonly string[] = [
  // arquivos e busca
  "read_file",
  "write_file",
  "edit_file",
  "list_dir",
  "grep",
  "find_files",
  // shell e notas do run
  "run_command",
  "note_append",
  "note_read",
  "run_inspect",
  // skills
  "skill_open",
  // delegação e entrega (modo agêntico)
  "delegate",
  "spawn_team",
  "run_validation",
  "commit",
  // rede (exige `network: open`)
  "web_fetch",
  "web_search",
  // ai-memory (só com `[memory]` ativo)
  "memory_search",
  "memory_handoff_create",
  "memory_handoff_claim",
  // LSP (só com `[[lsp.servers]]`; ausente, sai do perfil em silêncio)
  "lsp_definition",
  "lsp_references",
  "lsp_hover",
  "lsp_diagnostics",
];

/**
 * O perfil pode listar `name`? MCP (`mcp__<servidor>__<ferramenta>` ou `__*`) é dinâmico (vem do
 * servidor) e não é conferido aqui.
 */
export function isKnownProfileTool(name: string): boolean {
  return name.startsWith(MCP_TOOL_PREFIX) || PROFILE_TOOL_NAMES.includes(name);
}
