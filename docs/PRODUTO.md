# Observatório — painel local dos runs do hx e do ambiente

## Objetivo

Responder sem abrir terminal: **o que o hx rodou, quanto custou, onde falhou, como foram os
evals e se os serviços locais estão de pé.** Uso pessoal, local, só leitura.

## Fontes de dados (somente leitura)

| Fonte | Onde | Formato |
|---|---|---|
| Runs do hx | `<raiz>/.ai/runs/<runId>/` de cada projeto configurado | `events.jsonl` (um evento JSON por linha: `ts`, `runId`, `seq`, `kind`, …), `report.json`, `state.json` |
| Resultados de eval | `<raiz-do-hx>/evals/results/*.jsonl` | uma tentativa por linha: `suite`, `case`, `attempt`, `pass`, `outcome`, `failureClass`, `usdEquivalent`, `tokens`, `wall_s`, `oracleFailures?` |
| Baselines de eval | `<raiz-do-hx>/docs/evals/baseline-*.json` | `{ hx, suite, repeat, ts, summary, attempts[] }` |
| CLIProxy | `http://127.0.0.1:8317/v1/models` | 200 com `Authorization: Bearer $HX_PROXY_KEY` = autenticado; 401 = chave errada; erro de conexão = parado |
| Langfuse | `http://localhost:3000/api/public/health` | 200 = de pé |
| ai-memory | `http://127.0.0.1:49374/healthz` | 200 = de pé |
| Sistema | `/proc/loadavg`, `/proc/meminfo` | carga e memória disponível |
| VMs da Oracle | `ssh <alias>` com script de leitura fixo (`[[vms]]` em `observatorio.toml`) | seções `### nome`: `/proc`, `systemctl show`, `ss`, `journalctl`, `docker ps`/`stats`; segredos redigidos |

Eventos relevantes de `events.jsonl`: `run_start` (`task`), `phase_done` (`phase`, `ok`),
`llm_call` (`model`, `inTokens`, `outTokens`, `usd`), `tool_call` (`tool`, `result` começando
com `ERROR:`/`BLOCKED:`; runs antigos usam `ERRO`/`BLOQUEADO`), `validation` (`passed`), `review` (`approved`), `run_interrupted`,
`run_end` (`outcome`, `spend` com `usdEquivalent`, `tokens`, `cacheHitRate`, `elapsedS`).
Um run sem `run_end` está em andamento ou foi morto.

## Arquitetura

- **Bun puro.** `Bun.serve` serve a API e a interface web; a interface web é HTML/CSS/JS sem
  build em `public/`. Única exceção de dependência de runtime: `ink` + `react` para a TUI
  (`src/tui/`), a mesma exceção que o hx abre para a TUI dele.
- `src/sources/` — leitores puros de arquivos (recebem caminhos; nada de caminho fixo).
- `src/health/` — sondas com `fetch` e leitor de `/proc` **injetáveis** (testáveis sem rede).
- `src/server.ts` — rotas `GET /api/...` e arquivos estáticos; porta padrão `4317`.
- `src/cli.ts` — os mesmos dados no terminal.
- Configuração em `observatorio.toml` (raízes de projetos, raiz do hx, porta); a chave do
  proxy só por variável de ambiente `HX_PROXY_KEY`.

## Regras

- **Nunca** ler `.env`, `config.yaml` do proxy nem imprimir/servir a chave.
- Só leitura: o observatório nunca escreve nas fontes.
- Arquivo malformado (linha JSON quebrada, run sem `report.json`) não derruba nada: vira um
  aviso no item afetado.
- Testes com `bun:test` e fixtures congeladas em `test/fixtures/` (sem depender da máquina).

## Roteiro (cada item é uma tarefa para o hx)

| # | Entrega |
|---|---|
| F1 | Leitor de runs: `RunSummary` a partir de `events.jsonl`/`report.json` + `bun src/cli.ts runs <raiz>` |
| F2 | API: `GET /api/runs`, `GET /api/runs/:id` (linha do tempo de eventos) |
| F3 | Interface web: lista de runs e detalhe com linha do tempo |
| F3b | TUI em Ink: projetos → runs → linha do tempo no terminal (também por `ssh`/`tmux` num servidor) |
| F4 | Evals: tentativas, taxa de aprovação por caso, `oracleFailures`, comparação entre baselines |
| F5 | Saúde do ambiente: sondas do CLIProxy, Langfuse, ai-memory e sistema; VMs da Oracle (`planner`, `oficina`) pela Tailscale com SSH somente leitura (carga, memória, disco, serviços) e alerta de risco de recuperação por ociosidade do Always Free (CPU, rede e memória < 20% no p95 por 7 dias); `GET /api/health`; cartão na web e na TUI |
| F6 | Agregados e alertas: custo por dia, falhas mais comuns, run sem `run_end` há mais de 30 min |
