# Tarefa F3d-2b: TUI Go — tela de detalhe do run (integração)

## Objetivo
Ligar a lógica do detalhe do run, que já existe e está testada (`tui/detail_logic.go`), à TUI:
`Enter` num run abre a tela de detalhe; `Esc` volta. É a continuação da F3d-2
(`docs/tarefas/F3d-2-tui-go-detalhe-do-run.md`), cujo contrato e critérios valem integralmente.

## Contexto
- **Já pronto** (commit `8787325`, não reescrever): `tui/detail_logic.go` + testes com as
  fixtures reais — `detailEventSymbol`, `isErrorEvent`, `eventLocalTime`, `eventInTab`,
  `filterEvents`, `indexOfSeq`, `nextErrorIndex`, `errorGroup`/`groupErrors`,
  `normalizeDetailSnippet`, `wrapText`. Use essas funções; acrescente só o que faltar.
- A tela principal está em `tui/model.go` (estado, teclas, foco, atualização a cada 2 s, `p`),
  `tui/view.go` (caixas com borda, `panelRows`, `box`, larguras proporcionais, largura máxima
  200 centralizada, layout estreito < 100 colunas) e `tui/commands.go` (busca do detalhe via
  `RunDetail`). Hoje `Enter` mostra "linha do tempo na próxima versão".
- Go só pelos scripts `bun run tui:test`, `bun run tui:vet`, `bun run tui:build` (vendor, sem rede).
  Fixtures reais em `tui/testdata/run-*.json`.

## Escopo
- Altere: `tui/**` (exceto `tui/vendor/**`, `tui/testdata/**` e o conteúdo de
  `tui/detail_logic.go`, que só pode ganhar funções novas).
- Permanece: `src/**`, `public/**`, `test/**`.

## Critérios
Os 9 critérios de `docs/tarefas/F3d-2-tui-go-detalhe-do-run.md` (abrir/voltar com trilha e
métricas; símbolos; painel do evento; abas; n/N, ctrl+d/u, g/G, /; erros agrupados; atualização
mantendo a seleção pelo seq; altura cheia e layout estreito; portões verdes), verificados pela
tela integrada (`Update`/`View()` com `httptest` servindo `tui/testdata`), não só pela lógica.

## Pronto quando
Os 9 critérios verificados com teste na tela integrada e os portões verdes
(`bun test`, `bun run typecheck`, `bun run tui:vet`, `bun run tui:test`).

## Relatório
Tabela critério → estado → evidência (arquivo:linha); arquivos alterados; suposições.
