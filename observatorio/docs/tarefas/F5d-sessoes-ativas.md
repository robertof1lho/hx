# Tarefa F5d: sessões ativas em paralelo — tokens, custo e recursos da máquina

## Objetivo
Quando várias implementações rodam em paralelo (runs do hx em worktrees diferentes e sessões do
Claude Code), o observatório mostra **quantas sessões estão ativas agora** e, para cada uma e no
total, o gasto em **tokens/US$** e em **recursos da máquina** (CPU, memória, processos). Esta
tarefa entrega a coleta e a API; a caixa da TUI entra na F5b.

## Contexto (medido em 2026-10-05 com 4 trabalhos em paralelo)
- **Runs do hx**: um run está ativo enquanto o `events.jsonl` não tem `run_end`/`agentic_run_end`.
  Cada run roda num scope do systemd do usuário, nomeado no evento `resources_admitted`
  (`"unit": "hx-run-379931-18bef20f.scope"`, `"cgroup": true`). O caminho do cgroup sai de
  `systemctl --user show <unit> -p ControlGroup --value` (ex.:
  `/user.slice/user-1000.slice/user@1000.service/app.slice/…/<unit>`) e os números de
  `/sys/fs/cgroup<caminho>/{memory.current,memory.peak,memory.max,cpu.stat,pids.current}` —
  exatos por run. Tokens/US$ vêm dos `llm_call` do próprio `events.jsonl`.
- **Runs em worktrees**: o run da F5a rodou em `~/Documents/hrnx/observatorio-f5a` (worktree do
  repositório `observatorio`), que o observatório hoje não enxerga. Cada projeto configurado deve
  incluir as `.ai/runs` de todos os seus worktrees (`git -C <raiz> worktree list --porcelain`).
- **Sessões do Claude Code**: transcritos em `~/.claude/projects/<slug>/<sessionId>.jsonl`; cada
  linha tem `timestamp`, `sessionId`, `cwd`, `gitBranch` e, nas respostas do modelo,
  `message.model` e `message.usage` (`input_tokens`, `output_tokens`,
  `cache_read_input_tokens`, `cache_creation_input_tokens`). Sessão ativa = última linha há menos
  de 5 min (configurável). Recursos: o processo `claude` cujo `cwd` (`/proc/<pid>/cwd`) é o `cwd` da
  sessão — RSS de `/proc/<pid>/status` e CPU de `/proc/<pid>/stat` (diferença entre coletas),
  somando os filhos (`/proc/<pid>/task/*/children`). Processos `claude bg-pty-host`/`bg-spare` com
  `cwd` em `/tmp/cc-daemon-*` são infraestrutura: contam no total da máquina, não como sessão.
  **Nunca ler nem devolver o conteúdo das mensagens** — só os campos acima.
- Máquina: `/proc/stat` (CPU total), `/proc/meminfo`, `/proc/loadavg`, núcleos.
- Fixtures reais em `test/fixtures/sessoes/`: `claude-auto.jsonl` e `claude-llm19.jsonl`
  (transcritos recortados das trilhas AUTO e LLM19: 117 e 108 respostas com `usage`, sem texto) e
  `cgroup-exemplo/` (arquivos de cgroup reais de um scope ativo). Para runs do hx use
  `test/fixtures/runs-reais/` (há runs concluídos e o recorte agêntico).

## Escopo
- Crie: `src/sessions/` (coletores com leitores de arquivo, `/proc`, cgroup e `systemctl`
  **injetáveis**), `test/sessions.test.ts`.
- Altere: `src/server.ts` (rotas), `src/config.ts` (`[sessions]`: `claude_projects_dir`,
  `active_window_s = 300`, `include_claude = true`), a leitura de runs para varrer os worktrees
  (`src/sources/runs.ts` só nesse ponto) e `test/runs.test.ts`.
- Permanece: `tui/**`, `public/**`, `src/vms/**`, `src/proxy/**`.

## Contrato
1. `GET /api/sessions` →
   ```
   { coletadoEm, maquina: { nucleos, cpuPct, memTotalMb, memUsadaMb, load1 },
     total: { ativas, hx, claude, tokensPorMin, tokens: { entrada, saida, cacheLeitura, cacheCriacao },
              usd, cpuPct, memMb, processos },
     sessoes: [ { tipo: "hx"|"claude", id, projeto, worktree, branch, tarefa|titulo, modelo(s),
                  inicio, ultimaAtividade, duracaoS,
                  tokens: {…}, tokensPorMin (últimos 5 min), usd (hx) | usdEquivalente (claude, pela
                  tabela de preços do hx quando o modelo é conhecido, senão null),
                  recursos: { cpuPct, memMb, memPicoMb, memMaxMb, processos, fonte: "cgroup"|"proc" } } ] }
   ```
   ordenadas por atividade recente. CPU % só a partir da segunda coleta (antes, `null`).
2. `GET /api/sessions/series` → últimos 60 min, um ponto por coleta (10 s): ativas, tokens/min,
   US$/min, CPU % e memória do conjunto e por sessão.
3. **Worktrees**: runs de `observatorio-f5a` aparecem no projeto `observatorio` com
   `worktree: "observatorio-f5a"` e `branch`.
4. Run sem scope (`cgroup: false` ou scope já encerrado) → recursos `null` com motivo; nunca
   exceção.
5. Cache de 10 s; leitura incremental dos transcritos (offset por arquivo), sem reler arquivos de
   vários MB a cada coleta.

## Critérios
| # | Critério | Como se verifica |
|---|---|---|
| 1 | Sessões do Claude das fixtures: tokens somados por tipo, modelo, `cwd`, ativa/inativa pela janela | `test/sessions.test.ts` com relógio injetável |
| 2 | Nenhum campo de conteúdo de mensagem sai na API (varredura da resposta) | teste |
| 3 | Recursos de run hx a partir dos arquivos `cgroup-exemplo/` e do `unit` do `resources_admitted`; CPU % pela diferença de `usage_usec` entre duas coletas | teste com leitores injetados |
| 4 | Recursos de sessão Claude via `/proc` injetado (RSS, CPU somando filhos); `bg-pty-host`/`bg-spare` fora das sessões | teste |
| 5 | Runs dos worktrees de um projeto aparecem com `worktree` e `branch` | teste com `git worktree list --porcelain` injetado |
| 6 | Totais (`ativas`, tokens/min, US$, CPU, memória) batem com a soma das sessões | teste |
| 7 | `/api/sessions/series` limitada a 360 pontos | teste |
| 8 | Portões verdes | `bun test`, `bun run typecheck`, `bun run tui:vet`, `bun run tui:test` |

## Pronto quando
Os 8 critérios verificados com teste e os portões verdes. Nenhum teste lê `~/.claude` nem `/proc`
reais.

## Relatório
Tabela critério → estado → evidência (arquivo:linha); arquivos criados/alterados; suposições.
