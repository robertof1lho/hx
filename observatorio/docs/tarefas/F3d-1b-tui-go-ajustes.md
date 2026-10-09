# Tarefa F3d-1b: ajustes da tela principal da TUI Go

## Objetivo
Corrigir os defeitos que o operador achou ao rodar a TUI Go (F3d-1) num terminal real com os dados
reais, e concluir a remoção da TUI em Ink.

## Contexto
- A TUI Go está em `tui/` (F3d-1, commit `84b36da`): `model.go`, `view.go`, `format.go`,
  `activity.go`, `client.go`, `launcher.go`, `commands.go` e testes. `bun run tui:test`,
  `bun run tui:vet` e `bun run tui:build` passam. Leia esses arquivos antes de mudar.
- Defeitos observados num pseudo-terminal de 120×30 com o `observatorio.toml` real:
  1. **`q` não encerra** depois de abrir e fechar a ajuda (`?`, `?`, `q`): o processo continuou
     até ser morto. Em `model.go:306` o `q` com a ajuda aberta só fecha a ajuda.
  2. **A lista de runs esconde as métricas**: as colunas depois da tarefa saem como `…`
     (`✗ 05/10 09:42 Tarefa F3d-1: TUI em Go…       …`); custo, tokens, duração e cache não
     aparecem em 120 colunas.
  3. **Ao abrir, aparece "nenhum projeto configurado"** por um instante, antes de a primeira
     resposta da API chegar; o certo é um estado "carregando…".
  4. **O estado parado não funciona**: o run `20261004T230224-cde265` (em andamento desde ontem,
     sem evento há horas) aparece como `●`. `activity.go` mede a inatividade desde a abertura da
     TUI, não desde o último evento do run.
- Dados: API do observatório (`src/server.ts`). Para o item 4, o resumo do run precisa do horário
  do último evento: acrescente `lastEventAt` (ISO) ao `RunSummary` em `src/sources/runs.ts`
  (último `ts` do `events.jsonl`) e use-o na TUI; inatividade = agora − `lastEventAt`.
- Fixtures reais em `tui/testdata/` (regere o que precisar a partir do servidor real, sem
  inventar dados) e `test/fixtures/runs-reais/`.

## Escopo
- Altere: `tui/**` (exceto `tui/vendor/**`), `src/sources/runs.ts` (só o campo `lastEventAt`),
  `test/runs.test.ts`, `src/cli.ts` (só o comando `tui`).
- Já feito pelo operador: a TUI em Ink saiu (`src/tui/**`, `test/tui.test.tsx`, dependências
  `ink`/`react`/`@types/react`/`ink-testing-library`, script `tui:ink`).
- Permanece: `src/server.ts`, `public/**`, `test/fixtures/**`, `tui/vendor/**`.

## Critérios
| # | Critério | Como se verifica |
|---|---|---|
| 1 | `q` encerra a TUI em qualquer estado (com ou sem a ajuda aberta; `Esc` fecha a ajuda) | teste de `Update`: `?`, `?`, `q` → `tea.Quit`; `?`, `q` → `tea.Quit` |
| 2 | Em 120 colunas a linha do run mostra estado, início, tarefa (truncada), fase, duração, US$, tokens e cache, sem `…` no lugar das métricas; a tarefa é a coluna que encolhe | teste do `View()` em largura 120 com `runs-observatorio.json`: a linha do run concluído contém `US$` e os tokens formatados |
| 3 | Antes da primeira resposta da API a tela mostra "carregando…", não o estado vazio | teste do modelo sem dados carregados |
| 4 | `RunSummary.lastEventAt` existe (ISO, último `ts` dos eventos) e a TUI marca como parado (`◌`) um run `running` com `lastEventAt` há mais de 10 min | teste TS em `test/runs.test.ts` com o run real; teste Go com relógio injetável |
| 5 | `bun src/cli.ts tui` não importa mais nada da TUI Ink e orienta a usar `bun run tui` (ou executa o binário Go) | teste do comando; `bun run typecheck` verde |
| 6 | Portões verdes | `bun test`, `bun run typecheck`, `bun run tui:vet`, `bun run tui:test` |

## Pronto quando
Os 6 critérios verificados com teste e os portões verdes.

## Relatório
Tabela critério → estado → evidência (arquivo:linha); arquivos alterados/removidos; suposições.
