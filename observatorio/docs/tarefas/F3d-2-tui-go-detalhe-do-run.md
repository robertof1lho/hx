# Tarefa F3d-2: TUI Go — detalhe do run

## Objetivo
`Enter` num run abre o **detalhe do run** na própria TUI Go: a linha do tempo completa, o evento
selecionado expandido, abas por tipo de evento, salto entre erros e erros agrupados. Hoje `Enter`
só mostra "linha do tempo na próxima versão".

## Contexto
- TUI Go em `tui/` (Bubble Tea 1.3, Bubbles 1.0, Lip Gloss 1.1, **vendorizados**; sem rede).
  Rode Go só pelos scripts: `bun run tui:test`, `bun run tui:vet` (go vet + gofmt),
  `bun run tui:build`. Leia antes: `tui/model.go` (estado, teclas, foco), `tui/view.go` (layout
  com caixas, `panelRows`, `box`, larguras proporcionais), `tui/format.go` (símbolos, formatação),
  `tui/client.go` (`RunDetail`), `tui/types.go` (`RunDetail`, `TimelineEvent`), `tui/commands.go`.
- Dados: `GET /api/projects/:name/runs/:runId` → `{ summary, timeline }`; cada evento tem
  `seq, ts, kind, agent?, detail` (detalhe ≤ 200 caracteres). Fixtures reais em
  `tui/testdata/run-*.json`: `run-20261005T012820-368612` (falhou, com `BLOCKED:`),
  `run-20261005T002546-4adb92` (revisões rejeitadas), `run-20261005T012044-d53dfa` (aprovado).
  Teste contra elas, não contra dados inventados.
- Referências de UX (pesquisa do operador): lazygit/tig (lista + detalhe lado a lado),
  agent-trace (erros agrupados), k9s (`Esc` volta, trilha no cabeçalho).
- Textos da interface em pt-BR.

## Escopo
- Altere: `tui/**` (exceto `tui/vendor/**` e `tui/testdata/**`).
- Permanece: `src/**`, `public/**`, `test/**`, `tui/vendor/**`, `tui/testdata/**`.

## Contrato
1. **Abrir e voltar**: `Enter` num run (painel de runs focado) abre o detalhe; `Esc` (ou
   `Backspace`) volta à tela principal com a mesma seleção. A trilha do cabeçalho vira
   `observatório › <projeto> › <tarefa truncada>`; o cabeçalho mostra desfecho, duração, US$ e
   tokens do run.
2. **Layout do detalhe** (usa a altura toda, como a tela principal): à esquerda a **linha do
   tempo**; à direita o **evento selecionado** (todos os campos: hora, tipo, agente, detalhe
   quebrado em várias linhas) e, abaixo, os **erros agrupados**. Abaixo de 100 colunas o painel
   do evento vai para baixo da linha do tempo.
3. **Linha do tempo**: uma linha por evento — hora local (HH:MM:SS), símbolo, tipo, agente e
   detalhe truncado. Símbolos: `◆` llm_call, `⚙` tool_call, `⊘` resultado que começa com
   `BLOCKED:`, `✗` resultado com `ERROR:`, `phase_done` com `ok: false`, `review` reprovado,
   `validation` reprovada; `▣` phase_done ok; `✓` review aprovado; `■` run_end; `•` demais.
   Eventos de erro/bloqueio destacados em cor **e** símbolo.
4. **Abas** `tudo · llm · tools · fases · review · erros`, trocadas com `[` e `]` (e `1`–`6`);
   a aba ativa aparece no título do painel.
5. **Navegação**: `j/k` `↑/↓`, `g/G`, `ctrl+d/ctrl+u` (meia página); `n`/`N` pulam para o
   próximo/anterior evento de erro ou bloqueio (em qualquer aba); `/` filtra pelo texto
   (`Esc` cancela). A seleção é mantida pelo `seq` ao trocar de aba ou filtrar quando o evento
   continua visível.
6. **Erros agrupados**: eventos de erro/bloqueio agrupados por chave estável (tipo + ferramenta +
   começo do detalhe sem números/caminhos variáveis), com contagem e horário da 1ª e da última
   ocorrência (ex.: `✗×3 run_command bun test`, `⊘×2 run_command FORCE_COLOR=…`).
7. **Atualização**: com o run `running`, o detalhe recarrega a cada 2 s (respeita `p`), mantendo
   a seleção pelo `seq`.
8. Rodapé e ajuda (`?`) mostram as teclas do detalhe; `q` encerra.

## Critérios
| # | Critério | Como se verifica |
|---|---|---|
| 1 | `Enter` abre o detalhe do run selecionado; `Esc` volta com a mesma seleção; cabeçalho com trilha e métricas do run | teste de `Update`/`View()` com `httptest` servindo `tui/testdata` |
| 2 | Linha do tempo com símbolo certo para cada caso do item 3 (inclusive `⊘` para `BLOCKED:` no run `20261005T012820-368612`) | teste do `View()` com a fixture real |
| 3 | Painel do evento mostra todos os campos com o detalhe quebrado em linhas | teste |
| 4 | Abas filtram por tipo; `[`/`]` e `1`–`6` trocam; título mostra a aba | teste |
| 5 | `n`/`N` levam ao próximo/anterior erro ou bloqueio; `ctrl+d/u`, `g/G`, `/` funcionam | teste com sequência de teclas |
| 6 | Erros agrupados com contagem, 1ª e última ocorrência, usando os erros reais da fixture | teste |
| 7 | Run `running` recarrega o detalhe e preserva a seleção pelo `seq`; `p` pausa | teste com dois lotes e relógio injetável |
| 8 | Altura cheia e layout estreito (< 100 colunas) como na tela principal | teste com largura 90 e altura 30 |
| 9 | Portões verdes | `bun test`, `bun run typecheck`, `bun run tui:vet`, `bun run tui:test` |

## Pronto quando
Os 9 critérios verificados com teste, portões verdes, sem dependência nova (Go: só o vendor).

## Relatório
Tabela critério → estado → evidência (arquivo:linha); arquivos criados/alterados; suposições.
