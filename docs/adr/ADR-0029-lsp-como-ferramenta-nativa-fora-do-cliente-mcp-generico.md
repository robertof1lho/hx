# ADR-0029: LSP como ferramenta nativa, fora do cliente MCP genérico

- **Status:** aceito
- **Data:** 2026-10-07
- **Relacionados:** [SPEC-0017](../spec/SPEC-0017-navegacao-de-codigo-via-lsp.md), SPEC-0015 (cliente MCP), ADR-0016, ADR-0028, SPEC-0013 §11 (gatilho G2)

## Contexto
Os agentes do hx navegam código com `grep`, `find_files` e `tsc`. Para ir à definição, achar
usos ou ler o tipo de um símbolo, um language server (LSP) responde direto. O operador decidiu
em 2026-10-07 construir isso antes do gatilho G2 disparar; a SPEC-0017 foi escrita por um run
real do workflow `spec` (`20261007T105559-261b5e`, M3 da SPEC-0013).

O hx já tem um cliente MCP genérico (SPEC-0015 F6). Ele lê uma mensagem JSON-RPC por linha e
fala o vocabulário MCP (`tools/list`, `tools/call`). O LSP enquadra cada mensagem com
`Content-Length: N\r\n\r\n` e negocia com `initialize` e métodos fixos (`textDocument/definition`,
`textDocument/references`, `textDocument/hover`, `textDocument/publishDiagnostics`).

## Decisão
LSP entra como **ferramenta nativa** (`lsp_definition`, `lsp_references`, `lsp_hover`,
`lsp_diagnostics`), com um cliente LSP próprio e declaração opt-in em `[[lsp.servers]]`, não
como servidor dentro de `[[mcp.servers]]`. Regras que decorrem:

- Só leitura: as quatro operações são `mutates: false`; `rename`, code actions e
  `workspace/executeCommand` ficam fora — edição só por `edit_file`/`write_file`, sob gates e revisor.
- Mesmo modelo de confiança do MCP: o processo do servidor roda fora do jail, autorizado pela
  declaração versionada no config do projeto; a saída volta como `<untrusted_tool_output>`.
- Zero dependência de runtime: o hx não instala nem fixa language server; o binário é do projeto.

## Alternativas consideradas
| Alternativa | Por que não |
|---|---|
| Servidor LSP atrás de um adaptador MCP (ex.: um `mcp-language-server` de terceiro em `[[mcp.servers]]`) | Mais um processo e uma dependência de terceiro no caminho; o esquema das ferramentas fica a cargo do adaptador, e o hx perde o erro determinístico por extensão sem servidor (D7 da SPEC-0017) |
| Estender o `StdioConnection` do MCP para dois enquadramentos | Mistura dois protocolos num cliente só; o MCP é request/response por `tools/call`, o LSP precisa de `didOpen` e de notificações (`publishDiagnostics`) — o cliente ficaria raso e cheio de ramos |
| Rodar o servidor LSP dentro do jail de cada worker | Inicialização cara por worker (indexação) e processo longo dentro de um sandbox pensado para comandos curtos; a ferramenta não precisa do filesystem do worker, só consulta um processo vivo |

## Consequências
- Mais fácil: navegação semântica com resposta exata e erro explícito quando não há servidor
  para a extensão; o mesmo hub por run do MCP (`spawn` uma vez, `killGroup` no fim).
- Mais difícil: um cliente LSP mínimo para manter (framing, `initialize`, `didOpen`,
  notificações), testado contra um servidor falso.
- Revisar quando: um projeto real precisar de dois servidores para a mesma extensão, ou um
  adaptador MCP→LSP maduro cobrir as quatro operações com erro determinístico.
