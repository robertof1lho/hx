# Tarefa F5b: TUI Go — painel estilo btop (VMs, contêineres, proxy e runs)

## Objetivo
A tela inicial da TUI vira um **painel no estilo do btop**: de relance, a saúde das VMs da Oracle,
os contêineres e serviços, a conexão do CLIProxy com os provedores e os runs do hx, com séries
históricas em sparklines. `Enter` aprofunda; a tela de runs e o detalhe do run (F3d) continuam.

## Referência visual (btop, captura do operador)
- Caixas com **borda arredondada** e **título embutido na borda com número sobrescrito**
  (`╭¹cpu─…`, `╭²mem─…`); rótulos de opções também na borda (`filter`, `pause`, `tree`).
- **Sparklines/gráficos em braille** (⣀⣤⣶⣿) para séries; **barras de medidor** (`■■■■■■■····`)
  com o percentual à direita; números alinhados à direita; uma linha de cabeçalho por tabela.
- Relógio no centro da borda superior; **intervalo de atualização** no canto (`2000ms` com `-`/`+`).
- Tabela tipo `proc` com seleção, ordenação e filtro, e o rodapé de ações embutido na borda de
  baixo (`↑ select ↓  info ↵  …`, contagem `0/403` à direita).
- Paleta discreta (azul acinzentado), verde→amarelo→vermelho só para carga/erro.

## Contexto
- APIs: F5a (`/api/vms`, `/api/vms/:name`, `/api/vms/:name/series`), F5c (`/api/proxies`, F5d (`/api/sessions`, `/api/sessions/series`),
  `/api/proxies/:name`, `/api/proxies/:name/series`), runs (`/api/projects/...`). Gere
  `tui/testdata/painel-*.json` do servidor real servindo as fixtures (sem inventar dados).
- TUI em `tui/`: `model.go`, `view.go` (`box`, `panelRows`, larguras proporcionais, máx. 200
  colunas, estreito < 100), `detail_model.go`, `format.go`. Lip Gloss tem `RoundedBorder`.
  Go só pelos scripts `bun run tui:test|tui:vet|tui:build` (vendor, sem rede).
- A TUI **não executa ações**: `c` copia o comando (OSC 52) e o mostra no rodapé.

## Escopo
- Altere: `tui/**` (exceto `tui/vendor/**`).
- Permanece: `src/**`, `public/**`, `test/**`.

## Contrato
1. **Layout** (largura ≥ 100):
   ```
   ╭¹vms──────────────── 16:50:47 ───────────────╮╭²proxy──────────────────── local ▸ ─╮
   │ planner ●  cpu ⣀⣠⣤⣶ 12%  mem ■■■■□□ 49%      ││ ● ok  42 req/min ⣀⣤⣶⣤  p95 3.9s  2%│
   │   load 0.08 0.02 0.01 /2  disco ■□□□ 13%     ││ claude#0 ready  ✓612 ✗3  ⣤⣶⣿⣶⣤     │
   │   rede ↓ 1.2 KiB/s ↑ 0.4 KiB/s               ││ codex#1  ready  ✓88  ✗0  ⣀⣀⣤⣀⣀     │
   ╰──────────────────────────────────────────────╯│ modelo          tok/s p50  p95 lat │
   ╭³serviços e contêineres─── filter ── sort ──╮│ claude-sonnet-5   61       3.1s    │
   │ VM       nome              estado  cpu  mem   ││ falhas upstream: 2 (EOF, timeout)  │
   │ planner  os-study-planner  ● ativo 0.1 168M ⣀⣀││                                    │
   │ planner  cliproxy          ● ativo 0.0  65M ⣀⣀│╰────────────────────────────────────╯
   ╰─↑ select ↓ ─ info ↵ ─ copy c ──────── 2/2 ──╯╭⁴runs── hx ──────────────────────────╮
                                                  │ ● F3d-2b agêntico  48m  $1.94  ⣀⣤⣶  │
                                                  ╰─────────────────────────── 2000ms ±─╯
   ```
   Abaixo de 100 colunas as caixas empilham na ordem 1→4.
2. **Caixas numeradas**: `1`–`4` mostram/escondem cada caixa (como no btop); as visíveis dividem
   o espaço. `Tab` move o foco entre caixas; a focada tem a borda destacada.
3. **¹vms**: uma seção por VM com símbolo de estado (`●` ok, `▲` degradada, `✗` inacessível,
   `⊘` autenticação), sparkline de CPU (última hora), barras de memória/swap/disco, carga sobre
   núcleos, rede ↓/↑ por segundo, motivo quando degradada.
4. **²proxy**: um proxy por vez (`←`/`→` troca, nome na borda): estado e motivo, req/min com
   sparkline, p95, erro %; contas por provedor (`provedor#índice`, status, ✓/✗, sparkline de
   `recent_requests`); tabela por modelo (tok/s p50, latência p95, chamadas) quando houver;
   contagem das falhas de upstream recentes. `sem chave` mostra só o que vem do log, com o aviso
   na borda.
5. **³serviços e contêineres**: tabela única (VM, nome, tipo serviço/contêiner, estado, saúde,
   CPU %, memória, portas, mini-sparkline de CPU); `f` filtra por texto, `s` alterna a ordenação
   (CPU, memória, nome); `Enter` abre o detalhe com as últimas linhas de log; `c` copia
   `ssh <vm> journalctl -u <svc> -f` ou `ssh <vm> docker logs -f <ctr>`.
6. **⁴sessões** (API da F5d, `/api/sessions` e `/series`): na borda, o total —
   `4 ativas · 312k tok/min · US$ 9.10 · CPU 38% · mem 3.1G/15G`; abaixo, sparklines do conjunto
   (sessões ativas, tokens/min, CPU %, memória) na última hora; depois uma linha por sessão ativa:
   tipo (`hx`/`cc`), projeto/worktree, tarefa ou título, duração, tokens/min com sparkline,
   tokens totais (entrada/saída/cache), US$ (ou "assinatura" para Claude), CPU %, memória (e o
   teto do cgroup quando houver: `1.2G/4G`). `!` alterna para os runs recentes concluídos.
   `Enter` numa sessão `hx` abre o detalhe do run (F3d).
   **Visto ao vivo (2026-10-05):** o `tokensPorMin` da API soma leitura de cache e chega a
   ~1,9 M/min com 3 sessões — assusta mais que informa. Mostre **saída/min** como número principal
   e **cache/min** à parte (menor, cinza); a sessão sem processo (recursos `null`) mostra `—`.
7. **Borda superior** com o relógio; **intervalo** de atualização no canto inferior direito,
   `+`/`-` em passos 1 s/2 s/5 s/10 s (padrão 2 s; VMs e proxy respeitam o cache de 10 s do
   servidor); `p` pausa; `?` ajuda; `q` sai.
8. **Sparklines em braille** com escala própria por série e largura da caixa; sem dado → `·`.

## Critérios
| # | Critério | Como se verifica |
|---|---|---|
| 1 | Quatro caixas com borda arredondada e título numerado; `1`–`4` escondem/mostram; `Tab` foca | teste do `View()`/`Update` |
| 2 | Função de sparkline em braille: série crescente, constante, vazia e maior que a largura | teste unitário |
| 3 | ¹vms com sparkline, barras e os quatro estados a partir das fixtures | teste do `View()` |
| 4 | ²proxy com estado, req/min, p95, contas, modelos e `sem chave`; `←`/`→` troca | teste do `View()` |
| 5 | ³tabela com filtro `f`, ordenação `s`, `Enter` com log, `c` com o comando certo (sem executar) | teste com sequência de teclas |
| 6 | ⁴sessões: total na borda, sparklines do conjunto, linha por sessão com tokens/min, US$, CPU e memória (teto do cgroup); `Enter` em sessão hx abre o detalhe do run | teste do `View()`/`Update` com fixtures da F5d |
| 7 | `+`/`-` mudam o intervalo mostrado na borda; `p` pausa; relógio injetável | teste |
| 8 | Largura 90 empilha; 200×50 ocupa a tela sem linha estourada | teste do `View()` |
| 9 | Portões verdes | `bun test`, `bun run typecheck`, `bun run tui:vet`, `bun run tui:test` |

## Pronto quando
Os 9 critérios verificados com teste e os portões verdes.

## Relatório
Tabela critério → estado → evidência (arquivo:linha); arquivos alterados; suposições.
