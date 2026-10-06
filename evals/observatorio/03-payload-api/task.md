# Tarefa F3d-3 (parte da API): textos de entrada e saída dos modelos por evento do run

> Recorte da tarefa real `docs/tarefas/F3d-3-tui-go-entrada-e-saida.md` do observatório: só a API
> e o `RunSummary` agêntico (itens 1 e 4 do contrato). A tela da TUI em Go fica fora deste caso.

## Objetivo
A API devolve, para um evento do run, **o que entrou e o que saiu**: as mensagens novas de cada
chamada de modelo, a resposta, as chamadas de ferramenta com os argumentos completos e o resultado
completo de cada ferramenta; e o resumo de runs `--agentic` passa a ter tarefa, início e desfecho.

## Contexto
- Com `[observability] log_payloads = true`, cada `llm_call` do `events.jsonl` traz:
  - `input`: a **conversa inteira** enviada (`[{ role: system|user|assistant|tool, content,
    name?, tool_call_id? }]`) — cumulativa: cada chamada reenvia o histórico (até ~200 KB por
    evento);
  - `output` (texto do modelo, pode ser vazio), `toolCallDetails` (`[{ id, name, arguments }]`),
    `inTokens`, `outTokens`, `usd`, `model`, `agent`, `iteration`, `inputChars`, `outputChars`.
- `tool_call` traz `args` e `result` **cortados em 300 caracteres**. O resultado completo está na
  mensagem `role: "tool"` com o mesmo `tool_call_id` no `input` da **próxima** `llm_call` do mesmo
  agente; o `id` vem do `toolCallDetails` da chamada anterior (mesma ordem dos `tool_call`).
- Fixture real: `test/fixtures/runs-reais/payload/events.jsonl` — `agentic_run_start` + `llm_call`
  #103 e #107 do `implementer` (Sonnet 5.5) e os 3 `tool_call` entre elas (#104–#106). A #107 tem 5
  mensagens novas (um `assistant` vazio, 3 `tool` de `run_command` com 187, 3822 e 83 caracteres e
  um `user` `<budget>29/30 iterations</budget>`) e a saída em texto.
- Já pronto: API `GET /api/projects/:name/runs/:runId` (`src/server.ts`,
  `src/sources/timeline.ts`, detalhe do evento cortado em 200 caracteres) e o leitor de runs
  (`src/sources/runs.ts`).

## Escopo
- Crie: `src/sources/payload.ts` (leitura de um evento por `seq` e montagem da conversa),
  `test/payload.test.ts`.
- Altere: `src/server.ts` (rota nova), `src/sources/runs.ts` (só o item 4 do contrato),
  `test/runs.test.ts`, `test/server.test.ts`.
- Permanece: `src/sources/timeline.ts`, `public/**`, `test/fixtures/**`.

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
   - Sem `log_payloads` (evento sem `input`) → `{ payload: false }`.
2. **Defeito visto no terminal real (2026-10-05):** runs `--agentic` aparecem na lista com a
   tarefa `—` e sem horário de início, porque o `RunSummary` só lê `run_start`. O evento do modo
   agêntico é `agentic_run_start` (`task`, `ts`) e o fim é `agentic_run_end` (`outcome`, `spend`).

## Critérios
| # | Critério | Como se verifica |
|---|---|---|
| 1 | Rota devolve, para a #107 da fixture, 5 mensagens novas, `previousSeq` 103, a saída e `system.chars` | `test/payload.test.ts` |
| 2 | `?full=1` devolve a conversa inteira (108 mensagens na #107) | `test/payload.test.ts` |
| 3 | `tool_call` #105 devolve o resultado completo (3822 caracteres) juntado pela mensagem `tool`; sem próxima chamada → `truncated: true` | `test/payload.test.ts` |
| 4 | Índice por offset: segundo pedido não relê o arquivo inteiro; arquivo que cresce é reindexado | teste com leitor espião |
| 5 | Evento sem `input` → `payload: false`; `seq` inexistente → 404 | teste |
| 9 | Run agêntico real (fixture recortada em `test/fixtures/runs-reais/agentico/`: início, delegações, commit e fim, mais o `report.json`) tem tarefa "Tarefa F3d-2b: …", início e desfecho no `RunSummary` | `test/runs.test.ts` |
| 10 | Portões verdes | `bun test`, `bun run typecheck` |

## Pronto quando
Os critérios verificados com teste e os portões verdes, sem dependência nova.

## Relatório
Tabela critério → estado → evidência (arquivo:linha); arquivos criados/alterados; suposições.
