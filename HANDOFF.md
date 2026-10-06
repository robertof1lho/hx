# Handoff — contexto completo para retomar este projeto

> Este documento existe porque o histórico da conversa que produziu o `hx` **não
> viaja com você** para uma sessão nova do Claude Code — nem o botão "Keep going in
> Claude Code" do claude.ai carrega o transcript, ele só abre uma sessão vazia no
> diretório. Este arquivo é a reposição disso: não repete o conteúdo dos ADRs
> (isso seria a mesma informação em dois lugares, o oposto do que a SPEC-0001
> defende), aponta para eles. Leia isto primeiro; abra os ADRs quando precisar do
> "por quê" completo de uma decisão específica.

## O que é isto

`hx` é um harness agêntico artesanal para engenharia de software. Nasceu em Python
ao longo de uma única conversa longa e foi **reescrito em TypeScript sobre Bun**
(ADR-0015, concluído em 2026-09-05; o Python está congelado no tag `v0-python`).
O princípio que guiou cada decisão, nas palavras que abriram o projeto:

> Poucos componentes, responsabilidades claras, máximo de validação
> determinística, mínimo de contexto desperdiçado, LLM só quando agrega valor.

Isso não é uma frase de efeito solta na SPEC — toda vez que uma escolha ficava entre
"mais robusto mas mais componente" e "mais simples mas exige gatilho para
evoluir depois", o projeto escolheu o segundo caminho e **anotou o gatilho**, em vez
de construir preventivamente. Isso está formalizado em
`docs/spec/SPEC-0001-fiacao-inicial.md` §7 e em `docs/spec/ROADMAP-lacunas-conhecidas.md`.

## Como chegamos aqui (ordem cronológica real)

**1. Pesquisa arquitetural ampla** (Advanced Research, fontes primárias: Anthropic
"Building Effective Agents", Cognition "Don't Build Multi-Agents", benchmarks
SWE-bench Verified vs. Pro). Produziu um relatório completo — arquitetura, modelos,
memória, banco, infraestrutura — que **não está neste repositório**, só na
conversa original. Se precisar dele, procure nas conversas passadas por "harness
artesanal" ou peça para eu recuperar.

**2. Fiação inicial** — pediu-se um MVP rodável, não só o relatório. Nasceu a
`SPEC-0001` e os três ADRs fundacionais:
- `ADR-0001` — um único `AgentLoop`; papéis são perfis (`.ai/agents/*.md`), não classes.
- `ADR-0002` — skills com divulgação progressiva (catálogo barato + `skill_open` sob demanda).
- `ADR-0003` — o orquestrador é código determinístico, nenhum LLM decide transição de estado.

Nessa fase o harness ganhou: `kernel/` (loop, budget, llm, events), `tools/`
(fs, search, shell, notes, subagent), `validation/gates.py`, `orchestrator/machine.py`
com a máquina de estados `IMPLEMENT → VALIDATE → CORRECT ↺ → REVIEW → DONE`.

**3. Claude por assinatura vs. API** — descobrimos que a assinatura não expõe um
endpoint de completion para uso próprio; o caminho sancionado é `claude -p` (sem
`--bare`, que ignora o login). Isso significa que Claude-por-assinatura não é um
*modelo* plugável no loop, é um **agente inteiro** com o próprio loop e ferramentas.
Nasceu o campo `runtime` no perfil (`model` | `claude_agent` | `claude_api`) e dois
orçamentos de natureza diferente: `max_usd` (dólar) vs. `max_subscription_calls`
(cota compartilhada com o Claude Code interativo). → `ADR-0004`.

**4. Skills importadas de `mattpocock/skills`** — adaptadas (reescritas em
português, não copiadas) para o nosso vocabulário: `tdd`, `diagnostico-de-bugs`,
`revisao-dois-eixos`, `pesquisa-com-evidencias`, `modelo-de-dominio`,
`modulos-profundos`. Criou-se `eager_skills` no frontmatter do perfil — necessário
porque `runtime=claude_agent` não tem acesso ao tool `skill_open` (as ferramentas
dentro de um `claude -p` são do Claude Code, não as nossas). → `ADR-0005`.

**5. Pivô: "quero um harness orquestrado por um agente mesmo".** Antes de
implementar, fui buscar benchmarks (pedido explícito). Achado central: multi-agente
ingênuo tende a **piorar** performance em tarefas sequenciais como código (Google
Research, arXiv 2512.08296: -39% a -70%; a própria Anthropic admite que seu padrão
orquestrador-workers é "menos eficaz para tarefas fortemente interdependentes como
programação"). Mas a Cognition/Devin prova que funciona em produção no formato
**map-reduce-and-manage** (gerente decompõe, filhos executam, gerente sintetiza —
nunca enxame não-estruturado). Decisão: **modo novo, adicionado ao lado do
determinístico, não substituindo** — evidência não sustentava jogar fora um
orquestrador testado. Nasceram `hx run --agentic`, o perfil `manager` (nunca
escreve código), `implementer`, e o tool `spawn_team` (paralelismo real via
`ThreadPoolExecutor`, testado com contador de concorrência simultânea). A única
garantia que continua em código, por pedido explícito: `commit` sempre roda
`run_gates()` antes, sem exceção possível. → `ADR-0006`.

**6. Comparação com o Pi (pi.dev)** — harness minimalista concorrente, filosofia
quase idêntica. Validou várias decisões já tomadas (divulgação progressiva,
`AGENTS.md`, dual auth) e expôs 3 lacunas reais, todas fechadas nesta conversa:
- **Compactação de contexto** — não existia nenhuma. Gatilho determinístico
  (reaproveita `usage.input_tokens`, sem lib de tokens), corte só em fronteira de
  turno completo (nunca separa `tool_call` de `tool_result` — testado
  estruturalmente), resumo por LLM contabilizado no `Spend`. → `ADR-0007`.
- **Hooks interceptivos** — `EventLog` só observava, não interceptava. Dois
  primitivos: filtro (`run_filter`/`notify`) e portão (`check_tool_call`, pode
  vetar/modificar `before_tool_call`). Ferramenta vetada nunca executa de verdade
  (testado, não por convenção). Exemplo funcionando: `.ai/hooks/protected_paths.py`.
  → `ADR-0008`.
- **Abstração de operações** — `fs.py`/`search.py`/`shell.py` eram hardcoded para
  filesystem/subprocess locais. Criou-se `Operations` (Protocol pequeno:
  `read_text`/`write_text`/`exists`/`is_dir`/`list_entries`/`run`), três backends
  (`local`, `ssh` via subprocess+stdin sem lib nova, `container` via `docker exec`).
  → `ADR-0009`.

**7. Mapeamento do blog decodingai.com** (Paul Iusztin) — achado que reforçou o
ADR-0009 com vocabulário melhor ("Opção 1: harness inteiro no sandbox" vs. "Opção
2: só a execução das ferramentas cruza — é onde a engenharia de harness de
verdade acontece") e incidentes reais citáveis (OpenAI/Hugging Face jul/2026;
Anthropic: 141.006 execuções isoladas, acesso não autorizado em 3 organizações).
Também mapeou o que ainda falta, curto e longo prazo — virou
`docs/spec/ROADMAP-lacunas-conhecidas.md`, não uma implementação nova.

**8. Reescrita em TypeScript sobre Bun** (ADR-0015, SPEC-0005..0009). Cinco fases:
núcleo, ferramentas, hooks/operations/agêntico, TUI em React Ink, compactação.
Concluída em 2026-09-05. Regras que ficaram: zero dependência de runtime no núcleo
(`ink`/`react` são a exceção da TUI; os SDKs Langfuse são opcionais e só carregam
com `[observability].enabled`), TS estrito sem `any`, comentários `// paridade:`
apontando para o Python do tag `v0-python`.

**9. Fases 6–7 — pilha Claude Code ↔ hx e workers declarativos.**
- **Fase 6 (SPEC-0010):** 6a registry+runner de workflows, 6b `hx mcp` (servidor
  MCP para o Claude Code delegar ao hx), 6c `ai-jail` + `hx doctor`, 6d memória
  opt-in via `ai-memory`. Mergeadas (PRs #3–#9).
- **Fase 7 (SPEC-0011, ADR-0016):** perfis vanilla de workers (`reader`,
  `researcher`, `code-writer`, `test-runner`, `reviewer`), política por projeto em
  `workers.toml`, capacidade efetiva = `vanilla ∩ projeto ∩ grant`. 7a mergeada; o
  PR #10 (`36e6e88`, "enforce worker capabilities and MCP limits") trouxe código de
  7b–7d. SPEC-0011 implementada em 2026-10-01 (critérios F28–F37 em
  `test/workers/acceptance.test.ts`).

**10. Fase 8 — hx como executável portátil** (ADR-0018, aceito):
- **8a:** contrato de design web declarativo (ADR-0017, SPEC-0012) — só documento.
- **8b:** build portátil (`bun build`, `scripts/build.mjs`, matriz de CI), CLI dual
  (repo local ou executável), `hx init`/`hx upgrade`/`hx version`.
- **8c (2026-10-01):** integração de projeto via `.hx/`. Precedências (o último vence):
  config `~/.hx/config.toml` < `.hx/config.toml` < `config.toml` da raiz; skills
  `.hx/lib/skills` < `~/.hx/skills` < `.ai/skills`; perfis `.hx/lib/agents` <
  `~/.hx/lib/agents` < `.ai/agents` < `.agents/`; workers `.hx/workers.toml` com
  fallback para `.ai/workers.toml`. `hx init` gera templates válidos, valida a
  política contra os perfis vanilla, `--force` preserva o que foi editado, e o
  `.gitignore` só ignora o harness baixado (`.hx/bin/`, `.hx/lib/`, `.hx/VERSION`)
  e `.ai/runs/` — a política fica versionada.
- **8d:** distribuição (GitHub Releases, NPM) em `.github/workflows/`. Só Linux/Ubuntu
  desde 2026-10-05 (ADR-0023): sem binários macOS, sem Homebrew, CI só em `ubuntu-24.04`.

**11. Observabilidade e resiliência (2026-10-01).**
- Exportador Langfuse migrado para o **SDK v5 (OpenTelemetry)** — emenda ao
  ADR-0011. Correlação com o shim: o trace raiz usa `langfuseTraceId(runId)`
  (sha256 → 32 hex), o mesmo valor que o `LLMClient` manda em `X-Langfuse-Trace-Id`
  (mais `X-Hx-Run-Id`/`X-Hx-Agent`/`X-Hx-Iteration`). Generations levam a resposta
  como mensagem de chat com `tool_calls`; erros de LLM saem com `level: ERROR`.
- **Fallback de modelo em 429:** `[fallback_models]` — o `LLMClient` tenta as
  alternativas em ordem, sem ciclo; o `llm_call` registra o modelo que respondeu.
  `ModelRouter` + `[model_catalog]`/`[model_pools]` é opt-in: só age com
  `[model_pools].executor`; sem ele vale `models.main`.
- **Ondas paralelas 1–3** (cada frente num subagente em worktree): download real em
  `init`/`upgrade`, sandbox por worker (SPEC-0011 F28–F37), microcompactação, contrato de
  design 8a.1–8a.3 (SPEC-0012 implementada; 8a.4 pendente), `v0.1.0-rc1` publicada e instalada
  por `hx init` real, `hx run --agentic` real e backend `container` validado em Docker. Bugs que
  só a infra real mostrou: `ai-jail` sem `cwd = root` deixava o projeto fora do sandbox; `find
  -printf` não existe no busybox; repo privado exige baixar o asset pela URL de API.

**12. Fase 9 — veracidade, medição e robustez (SPEC-0013, 2026-10-03).** Ondas 1–6 mescladas:
desfecho honesto, custo equivalente de API, redação central, shell por token, `hx eval` com
baseline, `hx resume`, snapshot/revert, rede por domínio no jail, wiki × ai-memory. Decisão do
operador na Q31: **`jail` é o backend padrão** (adendo de 2026-10-03 ao ADR-0009). Uma
auditoria cética das ondas 1–5 achou bugs que passavam em todos os testes; as trilhas R1–R7
corrigiram cada um com teste que falha sem a correção (SPEC-0013 §12). A validação real com
proxy e jail achou mais dois defeitos que os testes não viam (sala do eval sem `node_modules`
no jail; run morto na primeira fase não retomável), corrigidos com R8; S1–S6 fecharam os
riscos residuais da auditoria. Medição pós-auditoria: 21 de 24 tentativas, 7 de 8 tarefas,
sem regressão contra o baseline anterior (SPEC-0013 §8.1).

## Trilha de decisões (índice dos ADRs)

| ADR | Decisão em uma linha |
|---|---|
| 0001 | Um único `AgentLoop`; agente é perfil (dado), não classe |
| 0002 | Skills: catálogo barato sempre presente, corpo sob demanda (`skill_open`) |
| 0003 | Orquestrador determinístico — nenhum LLM decide transição de estado |
| 0004 | Claude por assinatura é agente inteiro (`claude -p`), não modelo plugável |
| 0005 | Skills importadas por reescrita; `eager_skills` para runtime sem `skill_open` |
| 0006 | Modo agêntico (`manager`+`spawn_team`) somado ao determinístico, não substituindo |
| 0007 | Compactação: gatilho determinístico, resumo por LLM, corte só em fronteira de turno |
| 0008 | Hooks: filtro + portão; ferramenta vetada nunca executa |
| 0009 | `Operations` plugável (local/ssh/container/jail); adendo 2026-10-03: `jail` é o padrão, com falha fechada |
| 0010 | CLIProxyAPI no lugar do litellm — núcleo sem dependência; emenda ao 0004 |
| 0011 | Observabilidade via Langfuse self-hosted — plugin do `EventLog`, opcional (emenda 2026-10-01: SDK v5 + correlação com o shim) |
| 0012 | Modo interativo / TUI (SPEC-0003) |
| 0013 | Reviewer via CLIProxy (`claude-sonnet-5` como modelo), não `claude -p` |
| 0014 | Funcionalidades e subagentes rodam em worktree git dedicado; `main` só recebe merge |
| 0015 | Reescrita completa em TypeScript sobre Bun, em 5 fases (SPEC-0005..0009) — concluída 2026-09-05 |
| 0016 | Workers com capacidades declarativas: `vanilla ∩ projeto ∩ grant`, projeto e grant só restringem |
| 0017 | Contrato de design web declarativo (`.ai/design.md`, SPEC-0012) — 8a.1–8a.3 implementadas |
| 0018 | hx como executável portátil com harness versionado por projeto (`.hx/`) — aceito; `v0.1.0-rc1` publicada e instalada |
| 0019 | `docs/` é uma LLM wiki mantida por agentes (`hx wiki`, esquema em `docs/WIKI.md`) |
| 0020 | A wiki integrada ao fluxo autônomo: contexto, portão de regressão, `--spec`, workflow `spec` |
| 0021 | Fronteira entre as camadas de memória: wiki × ai-memory × auto-memória × scratchpad |

## Estado atual (verificável, não apenas declarado — 2026-10-03, `main` @ `26e5645`+)

```bash
bun run check                 # bun test && tsc --noEmit && biome check && wiki lint → 1034 pass, 4 skip, 0 falhas
bun run src/cli.ts doctor     # fiação, backend/ai-jail, workers, skills, ai-memory, ping no CLIProxy
```

- **Backend padrão é `jail`, com falha fechada** (SPEC-0013 Q31, `3944a88`). `[operations].backend`
  ausente vale `jail`; sem `ai-jail` no PATH o `hx` recusa montar as operações e diz como sair
  (instalar ou declarar `backend = "local"`). `local` é opt-out explícito e o report avisa
  `unsandboxed_run`. `hx init` grava a decisão no `.hx/config.toml`; `hx doctor` sem ai-jail
  avisa e segue (`68c7b5d`). Comandos que não executam ferramentas não dependem do ai-jail.
- **Rede é permissão do perfil** (SPEC-0013 Q50, decisão do operador de 2026-10-05). Todo
  comando no jail — `run_command` de qualquer perfil, portões, shell de worker — roda com
  `--no-network` explícito (loopback continua). Antes disso o modo do orquestrador herdava o
  `~/.ai-jail` do operador (`network = true`) e tinha internet, embora este arquivo dissesse o
  contrário (achado medido, A33). A internet existe só como ferramenta: `web_fetch` e
  `web_search` (DuckDuckGo HTML), no processo do hx, para perfis com `network: open` no
  frontmatter (hoje só `researcher`) ou workers com `network = "open"` (só o vanilla
  `researcher` admite). Cada acesso vira `web_access` no `events.jsonl`, `webAccess` no
  `report.json` e observação no Langfuse; `hx doctor` mostra quem tem rede.
- **Tempo do run: 3 h de parede, 1 h ociosa** (SPEC-0013 Q51, decisão do operador de
  2026-10-05). `max_wall_seconds = 10800` e `max_idle_seconds = 3600` em `[budget]` e
  `[budget_agentic]` (padrão no loader e no `config.toml`; 0 desliga). Trabalhando, o run segue
  até as 3 h; uma hora sem **nenhum** evento no `events.jsonl` (modelo, ferramenta, fase, filho,
  worker) emite `idle_limit` e para pelo caminho do S1 em `halted_idle` (classe `env`,
  retomável com `hx resume`). O filho de `delegate`/`spawn_team` não tem mais 30% do tempo de
  parede: herda o teto e o prazo do pai (A38). Fora da sessão interativa. Risco: um passo mudo
  por mais de 1 h (`claude -p`, portão longo) é tratado como ocioso.
- **Modo agêntico honesto** (SPEC-0013 Q52, run real `20261005T170638-8b305b` do observatório).
  No `--agentic`, gerente **e filhos** usam `[budget_agentic]` (antes os filhos tiravam a fatia do
  `[budget]` normal e paravam no `max_llm_calls` dele; A40). O `commit` passa a identidade do git
  resolvida no host (`git config` do projeto → `[git] user_name/user_email` → `hx <hx@localhost>`)
  como `GIT_AUTHOR_*`/`GIT_COMMITTER_*`: dentro do jail não há `~/.gitconfig` e o commit saía 128
  (A41). O desfecho lê os eventos: último commit que falhou → `halted_commit_failed`; delegação com
  `ok=false` sem nova tentativa ok do mesmo agente → `halted_delegation_failed`; `incomplete` e
  `failureClass` no `report.json` (A42, A43). Run sem nenhum commit segue `completed` (risco).
- **Medição por chamada e ruído do proxy** (SPEC-0013 Q54, journal do CLIProxy e runs do
  observatório de 2026-10-05). O `llm_call` ganha `requestedModel`, `durationMs` (parede do
  `complete`, com o streaming), `cachedTokens`/`cacheCreationTokens`; `model` segue sendo o
  servido, e o evento `model_fallback` marca cada troca. `llm_retry`/`cost_unknown` passaram a
  chegar ao `events.jsonl`, porque o `onEvent` não estava ligado (A45). O par `400 → 200` do
  journal era o catálogo do proxy sem `claude-sonnet-5-5`, porque o refresh de modelos falhou no
  boot, com o hx repedindo o modelo a cada chamada: agora ele fica fora da cadeia por 15 min
  (A46). Os 401 em trio eram `test/cli.test.ts` batendo no proxy real com chave inválida; agora
  vão para um proxy falso (A46). O 500 de alias de ferramenta do OAuth do Claude repete, e o
  alias vazado recebe a dica do nome real (A47). Filho que lança conta como delegação que falhou
  (A48). Os modelos dos perfis vanilla têm cadeia padrão sob a do projeto, e o `hx doctor` avisa
  quando um modelo em uso fica sem cadeia (A49).
- **Modo de permissão `auto`** (SPEC-0013 Q55, ADR-0024, decisão do operador de 2026-10-05:
  sem aprovação humana). `[permissions] mode = "strict"` (padrão, igual a antes) ou `"auto"`
  (`hx run --permission-mode auto`). No auto a barreira é o jail mais um **piso** que ninguém
  autoriza (fora da raiz, `.env*`/credenciais/`~/.ssh`/config do CLIProxy, `sudo`, disco/sistema,
  `git push --force` ou para main/master); o destrutivo (rm -r/-f, kill*, git push/reset
  --hard/clean, checkout/restore em massa, chmod/chown -R, caminho protegido) roda só para perfil
  com `authority: true` (o `manager`) ou com `authorize(agent, pattern, reason)` dele — o filho
  bloqueado relata e a próxima delegação passa; o resto roda direto. Sem gerente (workflow,
  workers), destrutivo fica BLOCKED. Auditoria: `auto_command`, `auto_blocked`,
  `authorization_granted`, `hx authorizations --json`. Fora do jail: aviso `auto_without_jail`.
- **Suíte de eval ampliada** (SPEC-0013 Q61). `evals/observatorio/` tem 6 casos (F1b, F2, F3d-3, F4, F6, F5c — só API). O `gate_tests` agora vê teste vermelho; o revisor tem um turno final de veredito (`final_verdict: true`); `hx eval` recusa caso com solução escondida em backend `local`.
- **Pendências da SPEC-0013 medidas** (Q62). Nenhum gatilho disparou em 28 runs reais; Q26 cascata, Q29, Q33 e Q46 fechados com dado; Q36/Q41/Q35 seguem condicionados. Reproduzir: `python3 scripts/gatilhos-q62/medir.py`.
- **Cota esgotada lembrada** (SPEC-0013 Q60). O 429 `usage_limit_reached`/`insufficient_quota` deixa o modelo fora da cadeia por 15 min, como o `model_not_found`; o 429 comum (rate limit) segue sem memória.
- **Streaming recusado pelo provedor** (SPEC-0013 Q58). O 400 `stream_options can only be set if stream is true` (caminho do `gpt-oss` no proxy) faz o hx repetir o mesmo modelo sem streaming e lembrar a escolha; se ainda falhar, cai no fallback (`gpt-oss → haiku`). Evento `llm_stream_disabled`.
- **MCP como plano de controle assíncrono** (SPEC-0013 Q56, ADR-0025). O `hx mcp` roda **fora do
  jail** e expõe `hx_start` (lança `hx run --run-id <id>` destacado com `setsid` e devolve o id em
  ~100 ms), `hx_status`, `hx_wait` (≤ 300 s), `hx_report`, `hx_runs` (projeto + worktrees) e
  `hx_interrupt` (SIGINT → `halted_user`). O run sobrevive à sessão; pid e log ficam em
  `.ai/runs/<id>/process.{json,log}`. Cada run aplica o próprio jail/recursos/permissão (A57). Os
  `hx__<workflow>` síncronos seguem, com aviso (A60). Registro (substitui os dois antigos):
  `claude mcp remove hx -s user; claude mcp add -s user hx -- bun --env-file=<hx>/.env
  <hx>/src/cli.ts mcp`; o `.mcp.json` do repo faz o mesmo. Validado ponta a ponta com o `hx run`
  real (chave inválida → `halted_llm_error` em segundos).
- **Lições dos runs do observatório** (SPEC-0013 Q57, branch `feat/melhorias-f3c`). IMPLEMENT que
  para em `max_iterations`/`exploration_limit` depois de escrever não perde o trabalho: com diff
  novo os portões rodam (verde → REVIEW, evento `implement_limit_salvaged`; vermelho → CORRECT) (A61).
  No strict, `FORCE_COLOR`/`NO_COLOR`/`CI`/`TERM=<simples>` podem prefixar comando liberado (A62).
  O revisor recebe `## New untracked files` e recusa rascunho; `stray_file_suspect` avisa por nome
  (A63). `exploration_nudge_after` caiu de 12 para 8 e os perfis pedem a primeira edição cedo (A64).
- **Git em worktree dentro do jail** (`af6d887`): o `.git` comum é descoberto no host e montado
  por entrada — escrita só em `objects/`, `refs/heads/`, `logs/` e no gitdir do worktree;
  `hooks/` e `config` só-leitura. `--no-save-config` evita o `.ai-jail` na raiz.
- **Arquitetura dos workers** (`1ee4127`, `src/operations/jail.ts`, `src/workers/scoped-fs.ts`):
  o `--lockdown` do ai-jail 1.21 monta o projeto só-leitura e descarta `--map`/`--rw-map`, então o
  worker roda fora dele, com endurecimento explícito (sem rede, env filtrado, sem
  GPU/docker/display/ssh, HOME vazio, cwd descartável) e montagem por caminho (`read_paths` ro,
  `write_paths` rw, segredos mascarados). `read_file`/`list_dir`/`grep`/`find_files` rodam **no
  processo do hx** sob a política `scoped-fs` (escopo por glob, realpath, segredos); a escrita
  passa pela política e é **executada no jail**, onde só os `write_paths` são graváveis, com
  conferência de que persistiu; `run_command` roda inteiro no jail. Jail indisponível falha antes
  do modelo (`WorkerSetupError`); `jail = false` só vale para worker sem `run_command`
  (SPEC-0013 A18).
- **Curador da wiki como worker** (Q44, `c0e6335`, `79cd937`): DRAFT e CORRECT do workflow `spec`
  rodam como worker `wiki-curator` (perfil `curator`, `write_paths = ["docs/**"]`, sem rede, sem
  shell, `wiki_ingest` host-side só para `docs/raw/`); o portão `escopo-docs` segue como defesa
  em profundidade. Sem o worker na política, recua ao agente `curator` e avisa.
- **ai-memory** (`7fb49bf`, `43ac01d`): cliente pelo contrato real (MCP em `{url}/mcp`, porta
  49374), exportador pelo `POST /hook`; `hx doctor` avisa `[memory].project` ausente (Q43.5).
- **Correções da auditoria das ondas 1–5** (detalhe e riscos residuais em SPEC-0013 §12):
  - *R1 Q25:* `--revert` só desfaz o que o run mudou e preserva edição posterior; `--dry-run` (`9792fee`).
  - *R2 Q30:* isolamento por worktree do `spawn_team` ligado de verdade e com falha explícita (`87289c4`).
  - *R3 Q24:* `hx resume` retoma em CORRECT e após `halted_user`/`time_limit`/`halted_no_progress` (`83f0384`).
  - *R4 Q21–Q23:* teto rígido no `condenseOutput`; diff do handoff/revisor inclui arquivo novo e avisa falha do git (`f7d66ca`).
  - *R5 Q32:* `security_monitor` usa o parser do shell; `protected_paths` normaliza e segue symlink (`f8025a2`).
  - *R6 Q35/Q37:* `history-*.jsonl` só com metadados por padrão; corte de AGENTS.md preserva o mais específico (`b1185bc`).
  - *R7:* `runId` validado no resume e no revert; `sh -c` e wrappers examinados; `node_modules` do filho é cópia; AGENTS.md symlink para fora é ignorado (`f77ab06`, `eae7b2b`).
- **Depois da validação real** (SPEC-0013 §8.1 e §12.1):
  - *R8:* `state.json` gravado no início do workflow (run morto na 1ª fase é retomável); `hx run`/`hx resume` headless tratam SIGINT/SIGTERM → `halted_user`, report, selo, saída 130/143; 2º sinal força (`c94a8d9`).
  - *S1:* o sinal cancela o `fetch` do LLM em curso e mata o grupo dos runners `claude_agent`/`claude_api`; `--agentic` sai `halted_user` (`3b9fcf8`).
  - *S2:* `security_monitor` examina `su -c`, fica conservador com opção de wrapper desconhecida; `.ai/*.toml` protegidos; `.ai/hooks` tipados pelo `tsc` (`cbbee5f`).
  - *S3:* segredos fora do snapshot e intocados pelo revert; cópia do `node_modules` por plataforma (`9d0d7e4`).
  - *S4:* `hx resume` confere raiz e HEAD (`--force` para HEAD avançado) e não duplica fase (`2593e29`).
  - *S5:* comando do portão no feedback; AGENTS.md ≤ 32 KiB com a nota; skill aberta sobrevive à compactação; `run_command` registra arquivos tocados (`fbef312`).
  - *S6:* preload de `TMPDIR` funciona com `--rerun-each` (`58da592`).
- **Eval — suíte `observatorio`** (SPEC-0013 Q59, §8.2). A suíte em uso: 3 tarefas reais do
  observatório empacotadas em `evals/observatorio/<caso>/` (árvore do pai do commit da tarefa em
  `repo/`, testes ocultos pelo contrato em `oracle/`, referência em `reference/`); `hx eval
  observatorio --check-oracles` prova que cada oráculo falha no início e passa na referência. Toda
  tentativa grava `reviewApproved`/`falseApproval` (M2) e arquiva run, diff e oráculo em
  `evals/results/<ts>/<runId>/`. Baseline `docs/evals/baseline-observatorio-50b2f1b.json`: k=1,
  3/3, US$ 0,44 por tarefa resolvida, 0 aprovações falsas; o revisor `gpt-5.6-terra` estava em 429
  e o `claude-sonnet-5` revisou; no caso 03 o revisor esgotou as 12 iterações
  (`completed_unreviewed`). Defeito achado ao medir (A70): desde a Q48 o `hx eval` não rodava o
  agente real (o `hx run` filho não herdava o `HX_RUN_TOKEN` e a trava o recusava). Na sessão do
  Claude Code, o sandbox da ferramenta Bash recusa conexão do `bun` ao proxy em loopback (o `curl`
  passa): rode o eval fora dele.
- **Eval — suíte `smoke` (histórico, congelada pela A71):** `evals/smoke` tem 8 casos (01–05 salas da demo com oráculos endurecidos; 06–08 de
  código, `931274a`); resumo e comparador medem tokens e `wall_s` quando o USD é 0 (`e00351a`).
  Baselines: `docs/evals/baseline-df34c2d.json` (01–08, k=3, backend jail: pass@1 87,5%,
  21/24, USD 11,47, 90% de cache; caso 08 reprovado 3/3 com `completed`) e o anterior
  `baseline-f05ae73.json` (01–05). Salas em `~/.cache/hx/eval` (`HX_EVAL_DIR`), `node_modules`
  por reflink; a tentativa reprovada grava `oracleFailures` (`26e5645`). **`--baseline` é o
  arquivo de SAÍDA**: apontá-lo para um baseline versionado o sobrescreve.
- **Modelos:** todos pelo **CLIProxyAPI local** (`127.0.0.1:8317/v1`, dialeto
  OpenAI). No `config.toml` do repo: `main = claude-haiku-4-5-20251001` (default de
  desenvolvimento desde a reescrita), reviewer pelo perfil (`claude-sonnet-5`).
  Fallback ativo: `claude-haiku-4-5-20251001 → gemini-3.1-flash-lite`. Chave em
  `$HX_PROXY_KEY` (`.env`, não versionado). Binário e `config.yaml` do proxy em
  `~/.local/bin/cliproxy/` — subir com
  `~/.local/bin/cliproxy/cli-proxy-api -config ~/.local/bin/cliproxy/config.yaml`.
- **Observabilidade:** Langfuse **4.36** self-hosted em `localhost:3000` (compose
  `langfuse-local`; chaves `LANGFUSE_*` no `.env` do hx). Para rodar sem expor a chave:
  `bun --env-file=.env run ...`. `usdEquivalent` é o equivalente de API total (`usd` +
  estimativa de assinatura, `591354b`).
- **Distribuição:** o repo `robertof1lho/hx` é **privado** — `hx init`/`upgrade` exigem
  `GITHUB_TOKEN` (ex.: `gh auth token`). `/releases/latest` ignora prereleases, então
  com só a rc publicada use `--version v0.1.0-rc1`.

### Limitações conhecidas

- **Release estável `v0.1.0`** exige o secret `NPM_TOKEN`; sem ele o `publish-npm` pula
  (`a7f7783`). Passo a passo do operador:
  `docs/concepts/publicar-uma-release-estavel.md`.
- **`backend=ssh`** só foi testado contra sshd em Docker (alpine e debian); host SSH real nunca.
  429 de provedor real também nunca (só simulado).
- **Rede no jail:** nenhum comando no jail tem internet (Q50). A allowlist de domínio (Q38) só
  vale para o shell de worker, passa por um gateway SOCKS5 num socket unix e só atende clientes
  SOCKS (ex.: `curl` via `ALL_PROXY`); `npm`/`bun install`/`pip`/`git` por rede dentro do jail
  não funcionam. Portões que precisam de rede pedem `backend = "local"` explícito.
- **Internet da pesquisa** (Q50): aberta e registrada, não allowlist. Riscos residuais: DNS
  rebinding entre a checagem e a conexão do `web_fetch`, injeção de conteúdo no researcher
  (defesa só de prompt e de escopo) e vazamento pelo que vai na consulta (SPEC-0013 §12.2).
- **Isolamento por worktree do `spawn_team`** só no backend local; worktree órfão após SIGKILL;
  em ext4 a cópia do `node_modules` é cópia real; o caminho do macOS só foi testado pelo argv (macOS não é suportado: ADR-0023).
- **Retomada** recomeça a fase do zero (sem dedupe de efeitos); **revert** não protege edição
  feita durante o run e recusa runs sem selo.
- **Hooks:** wrappers fora da lista (`setsid`, `taskset`, `ssh host cmd`, `python -c`) ainda
  passam pelo `security_monitor`; opção de wrapper desconhecida gera falso positivo.
- Workers só com `runtime = "model"` (`claude_agent`/`claude_api` recusados por desenho, ROADMAP).

## Fila — o que falta

| Item | Estado |
|---|---|
| Suíte `observatorio` (Q59): 3 casos, k=1, 3/3 no primeiro baseline — no teto. Somar casos (F6 agregados, F4 evals) ou rodar k=3 antes de usar o comparador como portão; revisor do caso 03 sem veredito em 12 iterações | próximo passo |
| Caso 08 da smoke (M2, §8.1) | congelado com a suíte smoke (A71); M2 agora é medido por tentativa na `observatorio` |
| **Q44.2 / M3:** workflow `spec` real num worktree mantendo `escopo-docs` verde | não exercitado |
| `run_command` BLOQUEADO em 24,3% das chamadas na medição: é o dado que Q26 (cascata) e Q28 pediam | avaliar |
| SPEC-0013 restante: Q36, Q41, Q46 (gatilhos G1, G3, G5); Q26 cascata/Q29/Q33 (sem dado A×B); riscos residuais da §12.2 | só com gatilho |
| Exploração sem fim: a sala 02 gastou 30 iterações só lendo; o perfil `main` agora tem critério de saída, mas falta confirmar em run real — se não bastar, impor o limite no orquestrador (código) | a validar |
| CLIProxy: login refeito em 2026-10-03 (Claude e Gemini respondem; `gpt-5.5` dá 404) | ok; refazer login quando voltar `503 auth_unavailable` |
| Release estável `v0.1.0`: exige o secret `NPM_TOKEN` (`docs/concepts/publicar-uma-release-estavel.md`) | o rc exercitou tudo menos o NPM |
| Workers: rede só por gateway SOCKS (sem loopback, sem npm/pip/git); runtimes `claude_agent`/`claude_api` recusados em worker | limitações conhecidas (SPEC-0011, SPEC-0013 §12.2) |
| Débitos #3/#4: sessão viva com `runtime: claude_agent` (cenário c) | fora de escopo até decisão de produto |
| Replay; LSP; isolamento > container | `ROADMAP-lacunas-conhecidas.md` — só com gatilho (princípio do projeto) |

## Por onde começar

1. Leia `.ai/AGENTS.md` (curto, de propósito), `CLAUDE.md` (operativo do agente) e
   `docs/spec/ROADMAP-lacunas-conhecidas.md`.
2. `bun install` e `bun run check` antes de mexer em qualquer coisa.
3. Suba o CLIProxy (comando acima) e rode `bun --env-file=.env run src/cli.ts doctor`;
   sem proxy, qualquer `hx run` dá `LLMError`.
4. Extensão (novo agente, skill, hook, worker): são arquivos em `.ai/` (ou `.hx/`
   num projeto inicializado) — não precisa tocar o núcleo.
5. Núcleo (`src/kernel/`, `src/orchestrator/`): leia o ADR relevante primeiro. Cada
   um documenta as alternativas descartadas — evita reabrir debate resolvido.
6. Trabalho novo em worktree dedicado (ADR-0014); `main` só recebe merge `--no-ff`.

## Cuidados que não são óbvios olhando só o código

- **Hooks executam código arbitrário** (`.ai/hooks/*.ts`), com privilégio total do
  processo. Multiplica o risco de apontar o harness para um repositório não
  confiável. `[hooks].enabled = false` desliga tudo.
- **`backend = "local"` desliga o sandbox do orquestrador** — é opt-out consciente (o report
  avisa `unsandboxed_run`); testes e projetos que precisam de rede nos portões o declaram.
- **AGENTS.md hierárquico (Q37):** entram o `.ai/AGENTS.md` e os `AGENTS.md` da raiz até o cwd,
  com teto de 32 KiB; acima dele perde-se o mais **geral**, nunca o mais específico, e um
  symlink que sai da raiz é ignorado (`instructions_skipped`).
- **`ContainerOperations` (via `docker exec`) não é isolamento forte** — kernel
  compartilhado. Protege contra acidente, não contra agente adversarial (ADR-0009).
- **`[budget_agentic]` é rede de segurança, não governança** — no `--agentic` o
  `manager` decide sozinho quando validar/revisar/commitar; o orçamento só impede
  runaway. Não confundir com `[budget]` do modo determinístico: desde a Q52 ele vale para
  o run agêntico inteiro (gerente e filhos), e o `[budget]` não entra nele.
- **`total_cost_usd` de `claude -p` não é fatura na assinatura** — é estimativa,
  guardada em `spend.usdEquivalent`, fora do `maxUsd`.
- **Nunca `--bare` no caminho da assinatura** — ignora o login OAuth e vira
  cobrança silenciosa por API key. Coberto em `test/kernel/runners.test.ts`.
- **O id do Langfuse não é o runId** — é `langfuseTraceId(runId)`. Para achar o
  trace de um run, derive o id; o runId cru está nos metadados e em `X-Hx-Run-Id`.
- **`.hx/config.toml` e `.hx/workers.toml` são versionados de propósito** — não
  adicione `.hx/` inteiro ao `.gitignore`; a política de workers precisa ser
  auditável no repositório (ADR-0016).
