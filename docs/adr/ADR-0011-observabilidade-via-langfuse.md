# ADR-0011: Observabilidade de uso dos modelos via Langfuse self-hosted

- **Status:** aceito
- **Data:** 2026-08-31

## Contexto

O `ROADMAP-lacunas-conhecidas.md` listava "Langfuse/Phoenix" como lacuna aberta,
com gatilho "quando o `events.jsonl` deixar de ser suficiente para depurar custo".
Com o CLIProxy (ADR-0010), o custo em dólar deixou de vir pronto do provedor —
passou a ser estimado localmente por uma tabela parcial. Isso antecipa o gatilho:
queremos o número de custo derivado de uma tabela de preços mantida, com
visualização por run/modelo/agente, sem reimplementar isso no harness.

LangSmith foi considerado e descartado: é SaaS, manda todo prompt e completion
para a nuvem da LangChain, e puxa o ecossistema LangChain (que o harness não usa).
Contradiz a postura "rode na sua infra, aponte só para o que você confia".

## Decisão

**Langfuse self-hosted**, integrado como **plugin do `EventLog`, nunca dependência
do núcleo.** `EventLog.emit()` chama uma lista opcional de assinantes com cada
registro; o `LangfuseExporter` é registrado só quando `[observability].enabled =
true`. O SDK `langfuse` está em `[project.optional-dependencies].observability` e é
importado apenas dentro de `LangfuseExporter.from_config()`.

- **Custo oficial mora no Langfuse** (tabela de preços por modelo, derivada de
  `model + tokens`). O `report.json` e o `max_usd` usam a estimativa local de
  `[prices]` — backstop, não fonte de verdade.
- **Avisos suaves ficam no harness.** `[budget].warn_usd` / `warn_tokens` emitem
  `budget_warning` em runtime (não param). É o "gostaria de aviso de uso no
  Budget" sem trazer o Langfuse para dentro do loop.
- **Falha do exportador nunca derruba trabalho.** `EventLog.emit` captura, escreve
  em `stderr`, não re-emite evento (recursão), não propaga.
- **Dados ficam na máquina do operador.** Subir o Langfuse (docker compose) é
  operação, não código — fora do escopo desta decisão.

> **Emenda (2026-10-01) — SDK v5 (OpenTelemetry) e correlação com o shim.** O
> exportador usa `@langfuse/tracing` + `@langfuse/otel` +
> `@opentelemetry/sdk-trace-node` (opcionais), exigindo servidor Langfuse v3+.
> O trace raiz nasce com `traceId = langfuseTraceId(runId)` (sha256 do runId,
> 32 hex, mesmo algoritmo do `createTraceId` do SDK); o `LLMClient` manda esse id
> em `X-Langfuse-Trace-Id`, junto de `X-Hx-Run-Id`/`X-Hx-Agent`/`X-Hx-Iteration`,
> para o shim cair no mesmo trace. Como a raiz tem pai sintético, nome e I/O do
> trace são gravados explicitamente (`langfuse.trace.name`, `setTraceIO`).
> Validado contra Langfuse 4.36 local.
>
> **Correlação por sessão.** O id mandado ao shim é o da trace em que o hx
> registra a chamada: em runs (`run_start`/`agentic_run_start`),
> `langfuseTraceId(runId)`; em sessões interativas, `langfuseTraceId(sessionId)`
> para qualquer sessão (a 1ª usa `sessionId = runId`, as seguintes `runId#n`).
> O `openSession` passa o `sessionId` ao `AgentLoop`, que o põe no campo opcional
> `TraceContext.sessionId`. `X-Hx-Run-Id` segue com o runId cru; em sessão vai
> também `X-Hx-Session-Id`.

> **Emenda (2026-10-03) — custo = equivalente de API (SPEC-0013 D1, Q06).**
> Decisão do operador: o `usd` registrado em `llm_call`, em `report.spend` e
> exportado ao Langfuse é o **equivalente de API** — o preço público por token,
> mesmo quando a chamada sai de uma assinatura via CLIProxy. Não é fatura; é a
> régua comum para comparar runs, modelos e o efeito do cache. A tabela de
> preços é um catálogo datado em `src/kernel/models.ts` (`PRICE_CATALOG_DATE`,
> entrada/saída/cache por 1M tokens); `[prices]` do config sobrescreve por
> modelo. `prompt_tokens_details.cached_tokens` é lido (streaming e não
> streaming) e cobrado pelo preço de cache. Modelo sem preço **nunca** vira
> custo 0 silencioso: o `LLMClient` emite `cost_unknown` uma vez por modelo e
> `Usage.costKnown = false`, que faz `spend.usdKnown = false`; `hx doctor` lista
> os modelos configurados sem preço. Com o catálogo, `max_usd` volta a disparar.

## Consequências

**Fácil:** ligar/desligar é uma linha de config; um segundo exportador (Phoenix,
OTel) é outro assinante, mesmo contrato; o núcleo continua rodando `pytest`
offline sem o SDK.

**Difícil:** o mapeamento evento→SDK do Langfuse (`trace`/`generation`) segue a
API v2 e nunca foi testado contra um servidor real neste ambiente — só com client
falso injetado. Validar manualmente antes de confiar. Se o Langfuse subir a major
e quebrar a API, o pin `langfuse>=2,<4` segura, mas a atualização é manual.
