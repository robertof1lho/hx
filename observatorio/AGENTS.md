# Observatório — instruções para o agente

Leia `docs/PRODUTO.md` antes de começar: fontes, arquitetura, regras e roteiro.

- TypeScript estrito, sem `any`. Bun puro: **nenhuma dependência de runtime** (só `typescript`
  e `@types/bun` em dev). Nada de framework de UI web: a interface é a TUI em `tui/`.
- Funções de leitura recebem caminhos por parâmetro; sondas recebem `fetch`/leitor de
  arquivo injetáveis. Nada de caminho absoluto da máquina no código.
- Todo comportamento novo vem com teste `bun:test`; dados de teste em `test/fixtures/`.
- Portões: `bun test` e `bun run typecheck` verdes. Eles rodam também no `bun run check` da raiz
  do hx (`check:observatorio`): o observatório vive em `observatorio/` no repositório do hx
  (ADR-0039 do hx) e uma quebra aqui quebra o check de lá.
- TUI em Go (`tui/`): `bun run tui:test` (`go test ./...` pelo `scripts/go.sh`, só o `vendor/`,
  sem rede) e `bun run tui:vet` (vet + gofmt). Ficam fora do check do hx porque exigem o toolchain
  Go; rode-os sempre que mexer em `tui/`. `bun run check` aqui roda tudo junto.
- Abrir: `hx observatorio` (do checkout do hx) ou `bun run tui` aqui. Sem `[hx] root` no
  `observatorio.toml`, a raiz do hx é a pasta pai de `observatorio/`.
- Ações sobre runs (pausar, continuar, apagar) e projetos (esquecer, mostrar) passam pelo CLI do hx
  (`hx pause|continue|runs rm`, `hx projects rm|show`)
  chamado com argv explícito, nunca por shell; o observatório não apaga nem congela nada sozinho.
- Nunca leia `.env` nem o `config.yaml` do proxy; a chave do proxy só via `HX_PROXY_KEY`.
