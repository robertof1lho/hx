# Observatório — instruções para o agente

Leia `docs/PRODUTO.md` antes de começar: fontes, arquitetura, regras e roteiro.

- TypeScript estrito, sem `any`. Bun puro: **nenhuma dependência de runtime** (só `typescript`
  e `@types/bun` em dev). Nada de framework de UI web: a interface é a TUI em `tui/`.
- Funções de leitura recebem caminhos por parâmetro; sondas recebem `fetch`/leitor de
  arquivo injetáveis. Nada de caminho absoluto da máquina no código.
- Todo comportamento novo vem com teste `bun:test`; dados de teste em `test/fixtures/`.
- Portões: `bun test` e `bun run typecheck` verdes.
- Nunca leia `.env` nem o `config.yaml` do proxy; a chave do proxy só via `HX_PROXY_KEY`.
