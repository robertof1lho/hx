# Tarefa F6 (parte da API): agregados e alertas — o que o Langfuse dava, a partir dos runs

> Recorte da tarefa real `docs/tarefas/F6-agregados-e-alertas.md` do observatório: só a API
> (itens 1 e 2 do contrato) e a config `[alertas]`. As telas da TUI em Go (item 3, critérios 5 e 6,
> portões `tui:*`) ficam fora deste caso.

## Objetivo
Com o Langfuse parado (2026-10-05), o observatório passa a ser o único lugar de análise: **gasto
ao longo do tempo** (por dia, modelo, papel de agente e projeto), **falhas mais comuns** e
**alertas** do que precisa de atenção agora — tudo lido dos `events.jsonl`/`report.json` dos runs
(inclusive dos worktrees) e das APIs que já existem (VMs, proxy).

## Contexto
- Runs: `src/sources/runs.ts` (`listRuns` já varre os worktrees; `readRun` soma o parcial de run
  em andamento). Eventos úteis: `llm_call` (`agent`, `model`, `requestedModel`, `inTokens`,
  `outTokens`, `cachedTokens`, `usd`, `durationMs` — os três últimos só em runs novos, Q54 do hx),
  `tool_call` (`tool`, `result` começando com `ERROR:`/`BLOCKED:`), `model_fallback`,
  `llm_error`, `delegate_done`/`child_done` (`ok`, `reason`), `run_end`/`agentic_run_end`
  (`outcome`, `failureClass`), `idle_limit`, `auto_blocked`, `authorization_granted`.
- Fixtures reais em `test/fixtures/runs-reais/` (vários runs, incluindo o agêntico e o recorte de
  payload). APIs existentes: `/api/vms`, `/api/proxies` (estados e motivos), servidor em
  `src/server.ts` (`createServer(config, publicDir, deps)`, com `ssh`/`fetch`/`journal` injetáveis).
- Os `events.jsonl` crescem rápido com `log_payloads` (6 MB em 12 min num run grande): leia
  **sem carregar o conteúdo dos payloads** (só os campos numéricos/curtos) e com cache por
  arquivo (tamanho + mtime).

## Escopo
- Crie: `src/aggregates/` (leitura incremental + agregação + regras de alerta), `test/aggregates.test.ts`.
- Altere: `src/server.ts` (rotas), `src/config.ts` (só a tabela `[alertas]`).
- Permanece: `src/vms/**`, `src/proxy/**`, `src/sessions/**`, `public/**`, `test/fixtures/**`.

## Contrato
1. `GET /api/aggregates?dias=7` → `{ porDia: [{ dia, usd, tokens, runs, concluidos, falhos }],
   porModelo: [{ modelo, chamadas, usd, tokens, cacheHitRate, duracaoMediaMs|null, fallbacks }],
   porPapel: [{ agente, chamadas, usd }], porProjeto: [{ projeto, runs, usd }],
   desfechos: { <outcome>: n }, classesDeFalha: { <failureClass>: n },
   errosFrequentes: [{ chave, n, exemplo }] }` — `errosFrequentes` agrupa `ERROR:`/`BLOCKED:` de
   ferramenta e `llm_error` por chave estável (tipo + ferramenta + começo da mensagem sem números
   e caminhos, a mesma ideia do `errorGroup` da TUI).
2. `GET /api/alerts` → lista ordenada por gravidade `{ nivel: "critico"|"atencao", tipo, alvo,
   motivo, desde }`: run sem fim e sem evento há > 30 min; run `halted_*`/`failed_*` nas últimas
   24 h; proxy `degradado`/`fora`/`chave recusada` (conta com `usage_limit_reached` incluída);
   VM `degradada`/`inacessível`; gasto do dia acima de `[alertas] usd_dia` (padrão 20) do
   `observatorio.toml`.

## Critérios
| # | Critério | Como se verifica |
|---|---|---|
| 1 | Agregados por dia/modelo/papel/projeto batem com a soma dos `llm_call` das fixtures | `test/aggregates.test.ts` |
| 2 | `errosFrequentes` agrupa os erros reais das fixtures com contagem e exemplo | teste |
| 3 | Leitura não carrega payloads (`input`/`output`) e usa cache por arquivo | teste com leitor espião |
| 4 | Cada regra de alerta dispara com o caso real ou injetado e não dispara no caso normal | teste com relógio injetável |
| 7 | Portões verdes | `bun test`, `bun run typecheck` |

## Pronto quando
Os critérios verificados com teste e os portões verdes, sem dependência nova.

## Relatório
Tabela critério → estado → evidência (arquivo:linha); arquivos criados/alterados; suposições.
