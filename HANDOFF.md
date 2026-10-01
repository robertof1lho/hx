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
  7b–7d. **A SPEC-0011 continua marcada "proposta"** — conferir os critérios de
  aceite de 7b–7d antes de marcá-la implementada.

**10. Fase 8 — hx como executável portátil** (ADR-0018, ainda "proposto"):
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
- **8d:** distribuição (GitHub Releases, NPM, Homebrew) em `.github/workflows/`.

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
| 0009 | `Operations` plugável (local/ssh/container); sandbox ≠ segurança forte por padrão |
| 0010 | CLIProxyAPI no lugar do litellm — núcleo sem dependência; emenda ao 0004 |
| 0011 | Observabilidade via Langfuse self-hosted — plugin do `EventLog`, opcional (emenda 2026-10-01: SDK v5 + correlação com o shim) |
| 0012 | Modo interativo / TUI (SPEC-0003) |
| 0013 | Reviewer via CLIProxy (`claude-sonnet-5` como modelo), não `claude -p` |
| 0014 | Funcionalidades e subagentes rodam em worktree git dedicado; `main` só recebe merge |
| 0015 | Reescrita completa em TypeScript sobre Bun, em 5 fases (SPEC-0005..0009) — concluída 2026-09-05 |
| 0016 | Workers com capacidades declarativas: `vanilla ∩ projeto ∩ grant`, projeto e grant só restringem |
| 0017 | Contrato de design web declarativo (`.ai/design.md`, SPEC-0012) |
| 0018 | hx como executável portátil com harness versionado por projeto (`.hx/`) — **proposto**; 8b–8d implementadas, 8a (SPEC-0012) só documento |

## Estado atual (verificável, não apenas declarado — 2026-10-01, após a onda paralela 1)

```bash
bun run check                 # bun test && tsc --noEmit && biome check → 398 testes, 0 falhas
bun run src/cli.ts doctor     # fiação, workers, skills, ping no CLIProxy
```

- **Onda paralela 1 (2026-10-01)** — 6 frentes por subagente, mergeadas no `main`:
  T1 download real em `init`/`upgrade` (GitHub Releases + SHA-256); T2 SPEC-0011
  F28–F37 (sandbox por worker, env filtrado, eventos redigidos); T3a microcompactação,
  resumo em 6 seções, débito #10; T3b manifesto de skill, lint pós-escrita por hook,
  commit/portões pelo `Operations`; T4 sessão interativa da TUI vira trace Langfuse;
  T5 TUI aguarda turno em voo, restaura terminal, steering limpo no cancel. Mais:
  tetos do `[budget_agentic]` religados (débito #6) e `ai-jail` com `cwd = root`
  (bug pré-existente: com `--root` ≠ cwd, o projeto ficava fora do jail).
- **Specs:** 0004, 0010 e 0011 implementadas. 0012 (fase 8a) proposta, sem código.
- **Modelos:** todos pelo **CLIProxyAPI local** (`127.0.0.1:8317/v1`, dialeto
  OpenAI). No `config.toml` do repo: `main = claude-haiku-4-5-20251001` (default de
  desenvolvimento desde a reescrita), reviewer pelo perfil (`claude-sonnet-5`).
  Fallback ativo: `claude-haiku-4-5-20251001 → gemini-3.1-flash-lite`. O proxy
  servia 40 modelos em 2026-10-01; `claude-gateway-gemini-3-flash` não existe mais.
  Chave em `$HX_PROXY_KEY` (`.env`, não versionado). Binário e `config.yaml` do proxy
  em `~/.local/bin/cliproxy/` — subir com
  `~/.local/bin/cliproxy/cli-proxy-api -config ~/.local/bin/cliproxy/config.yaml`.
- **Observabilidade:** Langfuse **4.36** self-hosted em `localhost:3000` (compose
  `langfuse-local`; as chaves `LANGFUSE_*` estão no `.env` do hx — as antigas
  `pk-lf-hx-local` da instalação v2 não valem mais). Validado em 2026-10-01: runs e
  sessões interativas (trace `hx-session` → span por turno → generation). Para rodar
  sem expor a chave: `bun --env-file=.env run ...`.
- **Workers exigem `ai-jail`** com backend local (falham fechado sem ele); só
  `runtime = "model"`. Instalado nesta máquina em `~/.local/bin/ai-jail`.
- **Fallback validado** contra o CLIProxy real com 429 simulado por um interposer
  local. Nunca visto um 429 real de provedor.
- **Release:** `init`/`upgrade` baixam do GitHub Releases de verdade, mas o
  `release.yml` não publica o pacote do harness (`hx-harness-<tag>.tar.gz`) — hoje
  o `init` cairia no fallback de instalar só o binário em `.hx/bin/hx`. Nenhuma tag
  criada; o `release.yml` nunca rodou.
- **NUNCA testado contra infra real:** `backend=ssh`/`container`; modo `--agentic`.

## Fila — o que falta, em ordem sugerida

| Item | Estado |
|---|---|
| `release.yml`/`build-portable.yml` empacotar `hx-harness-<tag>.tar.gz` (lib/core, skills, agents) e listá-lo no `CHECKSUMS` | o `init` já procura esse asset |
| Primeira tag `v0.1.0-rc1` para exercitar o `release.yml`; depois ADR-0018 → aceito | tag pública — só com ok do operador |
| `hx run --agentic` e `hx run` com fallback contra modelo real; `ssh`/`container` contra infra real | nunca rodados — têm custo |
| Fase 8a / SPEC-0012 (8a.1 parser + doctor → 8a.2 `--ui` → 8a.3 review → 8a.4 demo) | proposta, sem código |
| Workers: `report.json` sem resumo de workers (SPEC-0011 §7); `registerWorkerStateTracking` nunca dispara (`EventLog` sem `subscribe`); rede só-loopback inviável no `ai-jail` | lacunas fora de F28–F37 |
| Shim: só a 1ª sessão interativa do processo correlaciona (`X-Langfuse-Trace-Id` usa o `runId`) | exige passar `sessionId` pelo `LLMClient` |
| Débito #9: apagar ou manter o `App` (REPL da Fase 4) | decisão do operador |
| Débitos #3/#4: sessão viva com `runtime: claude_agent` (cenário c) | fora de escopo até decisão |
| Execução durável / retomada após crash; suite de regressão; replay; LSP; isolamento > container | `ROADMAP-lacunas-conhecidas.md` — só com gatilho |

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
- **`ContainerOperations` (via `docker exec`) não é isolamento forte** — kernel
  compartilhado. Protege contra acidente, não contra agente adversarial (ADR-0009).
- **`[budget_agentic]` é rede de segurança, não governança** — no `--agentic` o
  `manager` decide sozinho quando validar/revisar/commitar; o orçamento só impede
  runaway. Não confundir com `[budget]` do modo determinístico.
- **`total_cost_usd` de `claude -p` não é fatura na assinatura** — é estimativa,
  guardada em `spend.usdEquivalent`, fora do `maxUsd`.
- **Nunca `--bare` no caminho da assinatura** — ignora o login OAuth e vira
  cobrança silenciosa por API key. Coberto em `test/kernel/runners.test.ts`.
- **O id do Langfuse não é o runId** — é `langfuseTraceId(runId)`. Para achar o
  trace de um run, derive o id; o runId cru está nos metadados e em `X-Hx-Run-Id`.
- **`.hx/config.toml` e `.hx/workers.toml` são versionados de propósito** — não
  adicione `.hx/` inteiro ao `.gitignore`; a política de workers precisa ser
  auditável no repositório (ADR-0016).
