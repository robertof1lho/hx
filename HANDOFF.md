# Handoff — contexto completo para retomar este projeto

> Este documento existe porque o histórico da conversa que produziu o `hx` **não
> viaja com você** para uma sessão nova do Claude Code — nem o botão "Keep going in
> Claude Code" do claude.ai carrega o transcript, ele só abre uma sessão vazia no
> diretório. Este arquivo é a reposição disso: não repete o conteúdo dos ADRs
> (isso seria a mesma informação em dois lugares, o oposto do que a SPEC-0001
> defende), aponta para eles. Leia isto primeiro; abra os ADRs quando precisar do
> "por quê" completo de uma decisão específica.

## O que é isto

`hx` é um harness agêntico artesanal para engenharia de software, construído do
zero em Python ao longo de uma única conversa longa. O princípio que guiou cada
decisão, nas palavras que abriram o projeto:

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
| 0010 | CLIProxyAPI no lugar do litellm — núcleo vira stdlib pura; emenda ao 0004 |
| 0011 | Observabilidade via Langfuse self-hosted — plugin do `EventLog`, opcional |
| 0012 | Modo interativo / TUI (SPEC-0003) |
| 0013 | Reviewer via CLIProxy (`claude-sonnet-5` como modelo), não `claude -p` — supersede a escolha de runtime do 0004/0010 para esse papel |
| 0014 | Funcionalidades e subagentes rodam em worktree git dedicado; `main` só recebe merge |
| 0015 | Reescrita completa em TypeScript sobre Bun, em 5 fases (SPEC-0005..0009) — concluída 2026-09-05 |

## Estado atual (verificável, não apenas declarado)

```bash
hx doctor   # fiação + ping no CLIProxy;  hx check → 122 testes, ruff limpo, offline
```

- **Modelos:** vêm todos pelo **CLIProxyAPI local** (`localhost:8317`, dialeto
  OpenAI). Sem litellm. `main = gpt-5.5` (assinatura ChatGPT), `reviewer =
  claude-sonnet-5` (assinatura Claude) — cross-family satisfeito por um proxy só.
  Chave local em `$HX_PROXY_KEY`. Binário e `config.yaml` do proxy em
  `~/.local/bin/cliproxy/` (fora do repo).
- **Validado contra modelo real (2026-09-01):** `hx run` determinístico completo —
  coder implementa, gates verdes, reviewer Claude revisa, custo estimado de
  `[prices]`, cota contada por provedor (`{codex: N, claude: M}`), avisos suaves
  (`budget_warning`), circuit breaker. A validação achou 6 bugs de calibração/config
  (nenhum de arquitetura) — todos corrigidos, ver merge `0c4d619`.
- **Observabilidade:** `[observability].enabled` + `pip install -e ".[observability]"`
  + env `LANGFUSE_*` liga o exportador. Langfuse v2 self-hosted testado em
  `~/.local/hx-langfuse/docker-compose.yml` (`localhost:3000`, keys
  `pk-lf-hx-local`/`sk-lf-hx-local`). Traces chegam com generations + model + usage.
- **NUNCA testado contra infra real:** `backend=ssh`/`container`. Validar antes de confiar.
- **Modo `--agentic` nunca rodado com modelo real** — só o determinístico foi validado.

## Fila de specs (2026-09-01)

| Spec | Tema | Estado |
|---|---|---|
| 0001 | Fiação inicial | implementada |
| 0002 | CLIProxy + Langfuse | implementada e **validada** contra modelo real |
| 0003 | Modo interativo TUI (REPL estilo Claude Code) | **spec escrita** (`docs/spec/SPEC-0003-*`), falta plano + implementação |
| 0004 | Config cascade global→projeto + MCP | não escrita — gatilho do MCP já disparou |
| 0005 | Plugins (bundle skills+agents+hooks+mcp) | não escrita; depende de 0004 |
| 0006 | Memória de longo prazo (`.ai/memory/`, Akita `ai-memory` via MCP) | não escrita; gatilho "mesmo erro 3×" ainda não disparou |

## Por onde começar

1. Leia `.ai/AGENTS.md` (curto, de propósito) e `docs/spec/SPEC-0001-fiacao-inicial.md`.
2. Leia `docs/spec/ROADMAP-lacunas-conhecidas.md` — é a lista priorizada do que
   falta, já separada em curto/longo prazo com o gatilho de cada item.
3. Rode `hx doctor` e `hx check` antes de mexer em qualquer coisa. Suba o CLIProxy
   primeiro (`~/.local/bin/cliproxy/cli-proxy-api.exe -config .../config.yaml`) e
   `export HX_PROXY_KEY=...`, senão qualquer `hx run` dá `LLMError`.
4. Se a tarefa for extensão (novo agente, nova skill, novo portão): não precisa
   tocar Python — são arquivos em `.ai/`. Ver a tabela "Estender" no `README.md`.
5. Se a tarefa for tocar o núcleo (`harness/kernel/`, `harness/orchestrator/`):
   leia o ADR relevante primeiro. Cada um documenta não só a decisão, mas as
   alternativas descartadas e por quê — evita reabrir um debate já resolvido.

## Cuidados que não são óbvios olhando só o código

- **Hooks executam código arbitrário** (`.ai/hooks/*.py`), com privilégio total do
  processo. Isso multiplica o risco de apontar o harness para um repositório não
  confiável. `[hooks].enabled = false` desliga tudo.
- **`ContainerOperations` (via `docker exec`) não é isolamento forte** — é
  namespace/cgroup, kernel compartilhado. Protege contra acidente, não contra um
  agente adversarial determinado a escapar. Documentado com a escada de força
  completa no ADR-0009.
- **`[budget_agentic]` é rede de segurança, não governança** — no modo `--agentic`,
  o `manager` decide sozinho quando validar/revisar/commitar; o orçamento generoso
  (US$ 5 padrão) só existe para impedir runaway literal, não para ditar o fluxo.
  Não confundir com `[budget]` do modo determinístico, que é mais apertado de propósito.
- **`total_cost_usd` de `claude -p` não é fatura na assinatura** — é estimativa do
  cliente, guardada em `spend.usd_equivalent`, fora do `max_usd`.
- **Nunca `--bare` no caminho da assinatura** — ignora o login OAuth e vira
  cobrança silenciosa por API key. Há teste cobrindo isso (`test_runners.py`).
