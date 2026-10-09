# Tarefa F3d-3: TUI Go — textos de entrada e saída dos modelos no detalhe do run

## Objetivo
No detalhe do run, o operador lê **o que entrou e o que saiu** de cada chamada de modelo e de cada
ferramenta: as mensagens novas da chamada, a resposta do modelo, as chamadas de ferramenta com os
argumentos completos e o resultado completo de cada ferramenta.

## Contexto
- Com `[observability] log_payloads = true` (ligado no observatório), cada `llm_call` do
  `events.jsonl` traz:
  - `input`: a **conversa inteira** enviada (`[{ role: system|user|assistant|tool, content,
    name?, tool_call_id? }]`) — cumulativa: cada chamada reenvia o histórico (até ~200 KB por
    evento; o run `20261005T195827-4daede` tem 6,3 MB em 12 min);
  - `output` (texto do modelo, pode ser vazio), `toolCallDetails` (`[{ id, name, arguments }]`),
    `inTokens`, `outTokens`, `usd`, `model`, `agent`, `iteration`, `inputChars`, `outputChars`.
- `tool_call` traz `args` e `result` **cortados em 300 caracteres**. O resultado completo está na
  mensagem `role: "tool"` com o mesmo `tool_call_id` no `input` da **próxima** `llm_call` do mesmo
  agente; o `id` vem do `toolCallDetails` da chamada anterior (mesma ordem dos `tool_call`).
- Fixture real: `test/fixtures/runs-reais/payload/events.jsonl` — `agentic_run_start` + `llm_call`
  #103 e #107 do `implementer` (Sonnet 5.5) e os 3 `tool_call` entre elas (#104–#106). A #107 tem 5
  mensagens novas (um `assistant` vazio, 3 `tool` de `run_command` com 187, 3822 e 83 caracteres e
  um `user` `<budget>29/30 iterations</budget>`) e a saída em texto.
- Prévia aprovada pelo operador: `docs/tarefas/F3d-3-previa.txt`.
- Já pronto: tela de detalhe do run (F3d-2/F3d-2b: `tui/detail_model.go`, `tui/detail_view.go`,
  `tui/detail_logic.go`), API `GET /api/projects/:name/runs/:runId` (`src/server.ts`,
  `src/sources/timeline.ts`, detalhe do evento cortado em 200 caracteres).

## Escopo
- Crie: `src/sources/payload.ts` (leitura de um evento por `seq` e montagem da conversa),
  `test/payload.test.ts`, `tui/payload_*.go` e testes.
- Altere: `src/server.ts` (rota nova), `tui/detail_model.go`/`tui/detail_view.go` (abrir a tela),
  `tui/client.go`, `tui/types.go`.
- Altere também: `src/sources/runs.ts` (só o item 4 do contrato) e `test/runs.test.ts`.
- Permanece: `src/sources/timeline.ts`, `public/**`, `tui/vendor/**`,
  `test/fixtures/**` (exceto o que já veio com a tarefa).

## Contrato
1. **API** `GET /api/projects/:name/runs/:runId/events/:seq`:
   - `llm_call` → `{ event: { seq, ts, agent, model, iteration, inTokens, outTokens, usd },
     system: { chars, text }, newMessages: [...], previousSeq, conversationLength, output,
     toolCalls: [{ id, name, arguments (JSON formatado) }] }`; `newMessages` = `input` a partir do
     tamanho do `input` da `llm_call` anterior **do mesmo agente** (a primeira chamada: tudo menos o
     `system`); `?full=1` devolve a conversa inteira em `messages`.
   - `tool_call` → `{ event, tool, args (completo, do `toolCallDetails`), result (completo, da
     mensagem `tool` da próxima `llm_call` do agente; o cortado de 300 com `truncated: true` se não
     houver próxima) }`.
   - Outros tipos → o evento inteiro. `seq` inexistente → 404.
   - Leitura **sem carregar o arquivo inteiro a cada pedido**: índice `seq → offset` por arquivo,
     refeito quando o tamanho/mtime muda.
   - Sem `log_payloads` (evento sem `input`) → `{ payload: false }`, e a TUI explica que o run foi
     gravado sem payloads.
2. **TUI**: no detalhe do run, `Enter` (ou `i`) num `llm_call`/`tool_call` abre a **tela de
   entrada/saída** em altura cheia:
   - cabeçalho: tipo, seq, agente, modelo, hora, tokens de entrada/saída, US$;
   - abas `entrada · saída · ferramentas` (`Tab`/`1`–`3`):
     - **entrada**: linha do `system` recolhida (`s` expande), "N chamadas anteriores deste
       agente", as mensagens novas com papel e ícone (`▷ user`, `◁ assistant`, `⚙ tool · <nome> ·
       N chars`); resultado de ferramenta longo recolhido em 6 linhas com "… +N linhas" (`Enter`
       expande); `a` alterna para a conversa inteira;
     - **saída**: o texto do modelo e cada chamada de ferramenta com os argumentos em JSON
       formatado;
     - **ferramentas** (`tool_call`): argumentos e resultado completos;
   - rolagem `j/k`, `ctrl+d/u`, `g/G`; `[`/`]` vai para a `llm_call` anterior/próxima do mesmo
     agente; `/` busca no texto com `n`/`N`; `w` liga/desliga a quebra de linha; `y` copia a aba
     atual (OSC 52); `Esc` volta ao detalhe com a mesma seleção.
   - Texto como veio do evento (já redigido pelo hx), sem interpretar escapes ANSI.
3. Layout estreito (< 100 colunas) e largo como as outras telas; rodapé com as teclas.
4. **Defeito visto no terminal real (2026-10-05):** runs `--agentic` aparecem na lista e na trilha
   do detalhe com a tarefa `—` e sem horário de início, porque o `RunSummary` só lê `run_start`.
   O evento do modo agêntico é `agentic_run_start` (`task`, `ts`) e o fim é `agentic_run_end`
   (`outcome`, `spend`); o run `20261005T195827-4daede` é o caso real.

## Critérios
| # | Critério | Como se verifica |
|---|---|---|
| 1 | Rota devolve, para a #107 da fixture, 5 mensagens novas, `previousSeq` 103, a saída e `system.chars` | `test/payload.test.ts` |
| 2 | `?full=1` devolve a conversa inteira (108 mensagens na #107) | `test/payload.test.ts` |
| 3 | `tool_call` #105 devolve o resultado completo (3822 caracteres) juntado pela mensagem `tool`; sem próxima chamada → `truncated: true` | `test/payload.test.ts` |
| 4 | Índice por offset: segundo pedido não relê o arquivo inteiro; arquivo que cresce é reindexado | teste com leitor espião |
| 5 | Evento sem `input` → `payload: false`; `seq` inexistente → 404 | teste |
| 6 | `Enter` num `llm_call` abre a tela; abas; `s`, `a`, `Enter` expandem; `Esc` volta com a mesma seleção | teste de `Update`/`View()` com `httptest` servindo a fixture |
| 7 | `[`/`]` navegam entre chamadas do mesmo agente; `/` com `n`/`N`; `w`; `y` gera a sequência OSC 52 | teste com sequência de teclas |
| 8 | Largura 90 e 200 sem linha estourada | teste do `View()` |
| 9 | Run agêntico real `20261005T195827-4daede` (fixture recortada em `test/fixtures/runs-reais/agentico/`: início, delegações, commit e fim, mais o `report.json`) tem tarefa "Tarefa F3d-2b: …", início e desfecho no `RunSummary` | `test/runs.test.ts` |
| 10 | Portões verdes | `bun test`, `bun run typecheck`, `bun run tui:vet`, `bun run tui:test` |

## Pronto quando
Os 10 critérios verificados com teste e os portões verdes.

## Relatório
Tabela critério → estado → evidência (arquivo:linha); arquivos criados/alterados; suposições.
