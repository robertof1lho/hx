# Tarefa F5e: painel — números errados e layout (visto pelo operador em 2026-10-05)

## Objetivo
Corrigir o que o painel (F5b) mostra errado ou mal: taxa de erro do proxy, p95 vazio, custo e
duração das sessões, e o aproveitamento do espaço na tela.

## Contexto (medido na API real)
- **Proxy `erro 83%`**: na janela de 5 min não houve geração; os 4xx eram 20 `GET /v1/models`
  com 401 (a sonda do próprio observatório, sem chave) e as chamadas `/v0/management/*`
  (`porRota` mostra só essas duas rotas). `geracao4xxPct` era 0. O `erroPct` do resumo conta
  qualquer rota. `p95Ms` é `null` porque não houve geração na janela.
- **Sessões `US$ 0.00`**: `usdEquivalente` vem `null` para sessões com modelos
  `["<synthetic>", "claude-opus-5", "claude-opus-5-5", "claude-sonnet-5-5"]` — `<synthetic>`
  (mensagens sintéticas do Claude Code, sem custo) torna o total nulo.
- **Duração `106h…`**: `duracaoS` conta desde a primeira linha do transcrito (sessão de
  2026-10-01, retomada várias vezes); a coluna trunca.
- **Layout** (captura do operador, 186×42): a caixa ¹vms ocupa metade da altura para 5 linhas
  de conteúdo; na ³ o estado sai `? degrad…`; o rodapé da ⁴ troca as teclas por
  "sessão Claude Code: sem run para detalhar (Enter só abre sessões hx; r abre a tela de runs)" e
  a mensagem não sai.
- Código: `src/proxy/` (estatística e estado), `src/sessions/` (custo e duração),
  `tui/painel_*.go` (layout, colunas, rodapé). Fixtures em `test/fixtures/proxy/`,
  `test/fixtures/sessoes/`, `tui/testdata/`.

## Escopo
- Altere: `src/proxy/**`, `src/sessions/**`, `test/proxy.test.ts`, `test/sessions.test.ts`,
  `tui/painel*.go` e testes.
- Permanece: o resto de `src/`, `public/**`, `tui/vendor/**`.

## Critérios
| # | Critério | Como se verifica |
|---|---|---|
| 1 | `erroPct` do proxy conta só as rotas de geração (`/v1/messages`, `/v1/chat/completions`, `/v1/responses`); a sonda `/v1/models` e `/v0/management/*` não entram; com 0 geração na janela o erro é `null` | teste com linhas reais de `gin` (401 em `/v1/models`, 200 em `auth-files`) |
| 2 | O estado `degradado` por 4xx usa só gerações; conta `unavailable`/`error` continua degradando | teste |
| 3 | Na caixa ² sem geração na janela de 5 min: "sem gerações em 5 min" e o p95 da última hora com o rótulo `p95 1h` | teste do `View()` |
| 4 | `usdEquivalente` da sessão soma os modelos com preço conhecido e ignora `<synthetic>` e desconhecidos (lista `modelosSemPreco`); total do painel deixa de ser US$ 0.00 com Opus/Sonnet | teste com a fixture `claude-auto.jsonl` + uma linha `<synthetic>` |
| 5 | `duracaoS` da sessão = trecho ativo atual (intervalo > 30 min entre linhas reinicia a contagem); `inicioSessao` mantém a primeira linha | teste com relógio injetável |
| 6 | Durações na TUI em formato curto sem truncar (`45m`, `3h12m`, `4d10h`); estado da ³ sem truncar (`▲ degradado` cabe ou vira símbolo + palavra curta) | teste do `View()` em 120 e 186 colunas |
| 7 | A linha de cima (¹ e ²) usa a altura do conteúdo (mínimo 6, máximo metade da tela) e o resto vai para ³ e ⁴ | teste do `View()` em 186×42 |
| 8 | Mensagem de status no rodapé some depois de 4 s (ou na próxima tecla) e as teclas voltam | teste com relógio injetável |
| 9 | Portões verdes | `bun test`, `bun run typecheck`, `bun run tui:vet`, `bun run tui:test` |

## Pronto quando
Os 9 critérios verificados com teste e os portões verdes.

## Relatório
Tabela critério → estado → evidência (arquivo:linha); arquivos alterados; suposições.
