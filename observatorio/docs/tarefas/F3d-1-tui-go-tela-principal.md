# Tarefa F3d-1: TUI em Go (Bubble Tea) — tela principal

## Objetivo
Trocar a TUI em Ink por uma TUI em Go (Bubble Tea) mais intuitiva: uma tela principal com projetos,
runs e o resumo do run selecionado **lado a lado** (sem trocar de tela), cabeçalho com trilha,
rodapé com as teclas do painel focado e ajuda com `?`. A linha do tempo do run fica para a F3d-2.

## Contexto
- Módulo Go em `tui/` (Go 1.27, `go.mod` `observatorio/tui`) com Bubble Tea 1.3, Bubbles 1.0 e
  Lip Gloss 1.1 **já vendorizados** em `tui/vendor/`. Não há rede: use só o vendor. Rode Go sempre
  pelos scripts: `bun run tui:test`, `bun run tui:vet` (go vet + gofmt), `bun run tui:build`
  (eles fixam GOFLAGS=-mod=vendor, cache local e GOPROXY=off). `tui/main.go` é um esqueleto.
- **Os dados vêm da API HTTP do observatório** (`src/server.ts`, F2), não de arquivos:
  `GET /api/projects` → `[{name, runs}]`; `GET /api/projects/:name/runs` → `RunSummary[]`
  (`runId, task, outcome, phases, usdEquivalent, tokens, cacheHitRate, elapsedS, startedAt,
  endedAt, failureClass, warnings`); `GET /api/projects/:name/runs/:runId` →
  `{summary, timeline}` (eventos com `seq, ts, kind, agent?, detail`). Leia `src/server.ts`,
  `src/sources/runs.ts` e `src/sources/timeline.ts` para os formatos exatos.
- **Respostas reais da API** para os testes em `tui/testdata/` (`projects.json`,
  `runs-observatorio.json`, `runs-hx.json`, `run-*.json`): um run que falhou com `BLOCKED:`
  (`run-20261005T012820-368612`), um concluído, um com revisões rejeitadas, e pastas vazias.
  Teste contra elas (com `net/http/httptest`), não contra dados inventados.
- Referências de UX: lazygit/k9s (painéis lado a lado, trilha, `?`, `/`), agenttop/agent-deck
  (estados e filtros de status). Textos da interface em pt-BR.

## Escopo
- Altere: `tui/**` (exceto `tui/vendor/**` e `tui/testdata/**`), `package.json` (só os scripts
  `tui*`), `src/cli.ts` (só o comando `tui`), e remova a TUI em Ink: `src/tui/**`,
  `test/tui.test.tsx` e as dependências `ink`, `react`, `@types/react`, `ink-testing-library`
  do `package.json` (o `bun.lock` acompanha).
- Leia: `src/server.ts`, `src/sources/**`, `docs/PRODUTO.md`, `tui/testdata/**`.
- Permanece: `src/server.ts`, `src/sources/**`, `public/**`, `test/fixtures/**`,
  `tui/vendor/**`, `tui/testdata/**`.

## Contrato
1. **Cliente da API** (`tui/api`): `--api <url>` (padrão `http://127.0.0.1:4317`). Se a API não
   responde e `--spawn` está ligado (padrão), a TUI sobe `bun src/server.ts` na raiz do
   repositório (diretório pai de `tui/`), espera até 5 s e encerra esse processo ao sair.
2. **Tela principal**, 3 painéis lado a lado:
   - **Projetos**: nome e contagem por desfecho (`✓` concluído, `✗` falhou, `●` em andamento,
     `○` vazio).
   - **Runs** do projeto selecionado, do mais recente para o mais antigo: estado, início
     (data e hora locais), tarefa (truncada), última fase, duração, US$ (2 casas), tokens
     (k/M), cache %.
   - **Resumo** do run selecionado (atualiza ao mover o cursor, sem `Enter`): desfecho,
     fases com `✓/✗`, custo, tokens, avisos e os 5 últimos eventos com símbolo.
3. **Cabeçalho fixo**: `observatório › <projeto> › runs`, indicador de atualização (`⟳ 2s` ou
   `‖ pausado`) e `? ajuda`. **Rodapé** com as teclas válidas no painel focado.
4. **Teclas**: `j/k` `↑/↓` movem; `g/G` início/fim; `Tab` e `h/l` `←/→` trocam o painel
   focado; `/` filtra a lista focada pelo texto (`Esc` cancela, `Enter` confirma); `!` alterna
   "só falhas" na lista de runs; `r` recarrega; `p` pausa a atualização; `?` abre/fecha a
   ajuda com todas as teclas; `q` sai. `Enter` num run fica reservado para a F3d-2 (pode mostrar
   "linha do tempo na próxima versão").
5. **Atualização ao vivo** a cada 2 s (suspensa com `p`), preservando a seleção pelo `runId`
   (nunca pela posição). Run `running` sem evento novo há mais de 10 min aparece como **parado**
   (`◌`), não como em andamento.
6. **Estados vazios e de erro** dizem o que fazer: sem projetos → como configurar
   `observatorio.toml`; API fora e sem `--spawn` → o comando para subir o servidor.
7. **Largura**: abaixo de 100 colunas o painel de projetos vira só a trilha no cabeçalho e o
   resumo passa para baixo da lista de runs. Cor sempre acompanhada de símbolo; `NO_COLOR`
   respeitado.
8. `bun run tui` compila e abre a TUI Go; a TUI em Ink deixa de existir.

## Critérios
| # | Critério | Como se verifica |
|---|---|---|
| 1 | O cliente lê as três rotas e decodifica os formatos reais | teste Go com `httptest` servindo `tui/testdata/*.json` |
| 2 | API fora: com `--spawn` sobe o servidor (comando e diretório certos) e o encerra ao sair; sem `--spawn` mostra a mensagem do item 6 | teste com o lançador injetável (sem subir processo real) |
| 3 | A tela principal mostra os 3 painéis com os dados reais: contagens por desfecho, linha do run `20261005T012820-368612` com `✗`, e o resumo com fases e últimos eventos | teste do `View()` do modelo com os dados de `testdata` e largura 120 |
| 4 | Mover o cursor troca o resumo sem `Enter`; `Tab`/`h/l` trocam o foco e o rodapé muda conforme o painel | teste de `Update` com sequência de teclas |
| 5 | `/` filtra, `Esc` cancela; `!` mostra só falhas | teste |
| 6 | Atualização preserva a seleção pelo `runId` quando um run novo entra no topo; `p` pausa | teste com dois lotes de dados |
| 7 | Run `running` sem evento há > 10 min aparece como parado (`◌`) | teste com relógio injetável |
| 8 | `?` mostra a ajuda com todas as teclas; estados vazio e de erro do item 6 | teste |
| 9 | Largura < 100: projetos recolhidos na trilha e resumo abaixo da lista | teste com largura 90 |
| 10 | TUI Ink removida (arquivos e dependências); `bun run tui` usa a TUI Go | inspeção do diff e `bun run tui:build` |
| 11 | Portões verdes: `bun test`, `bun run typecheck`, `bun run tui:vet`, `bun run tui:test` | portões |

## Pronto quando
Os 11 critérios verificados com teste, portões verdes, sem dependência nova (Go: só o vendor).

## Relatório
Tabela critério → estado → evidência (arquivo:linha); arquivos criados/removidos; suposições.
