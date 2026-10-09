# Tarefa F3c: testes da TUI independentes do terminal e alinhamento da seleção

## Objetivo
Os testes da TUI (F3b) passam ou falham conforme o terminal de quem roda; e a linha selecionada
desalinha. Corrigir os dois.

## Contexto
- Com `FORCE_COLOR` ligado (o terminal do operador tem `FORCE_COLOR=3`), 3 testes de
  `test/tui.test.tsx` falham: "tarefa é truncada à largura", "j/k movem a seleção" e "rolagem…".
  O quadro de `lastFrame()` vem com códigos de cor ANSI: a linha selecionada deixa de começar com
  `▶` e o comprimento das linhas conta os caracteres invisíveis. Sem a variável, os 14 passam.
  Reproduza com `FORCE_COLOR=1 bun test test/tui.test.tsx`.
- Na linha do tempo e na lista de runs, a linha selecionada ganha uma coluna a mais: as outras
  começam com 4 espaços (`    23:09:00`) e a selecionada com `▶` + 4 espaços (`▶    23:09:00`),
  em vez de o marcador ocupar o lugar de um dos espaços.
- Código em `src/tui/`; testes em `test/tui.test.tsx`.

## Escopo
- Altere: `src/tui/**`, `test/tui.test.tsx`.
- Permanece: `src/sources/**`, `src/server.ts`, `public/**`, `test/fixtures/**`.

## Critérios
| # | Critério | Como se verifica |
|---|---|---|
| 1 | Os testes da TUI dão o mesmo resultado com e sem cor: as asserções de texto e de largura comparam o quadro sem códigos ANSI (uma função de teste que os remove, sem dependência nova), e a cor continua existindo na TUI | `FORCE_COLOR=1 bun test test/tui.test.tsx` e `NO_COLOR=1 bun test test/tui.test.tsx`, ambos 100% verdes |
| 2 | Um teste prova que, com cor forçada, o desfecho e os destaques continuam coloridos (há código ANSI no quadro cru) | teste com `FORCE_COLOR=1` no ambiente do teste |
| 3 | A linha selecionada e as não selecionadas têm as colunas alinhadas: o marcador ocupa a mesma largura que o recuo das outras linhas | teste que compara a posição da coluna de hora (ou de data) entre a linha selecionada e a seguinte |
| 4 | Portões verdes | `bun test`, `bun run typecheck` |

## Pronto quando
Os 4 critérios verificados, portões verdes, sem dependência nova.

## Relatório
Tabela critério → estado → evidência (arquivo:linha); arquivos alterados; suposições.
