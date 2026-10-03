# SPEC-0001 — Fiação inicial do harness `hx`

- **Status:** implementado (fase 1)
- **Data:** 2026-08-30
- **Escopo:** o mínimo necessário para executar uma tarefa de desenvolvimento de ponta a
  ponta, com sub-agentes, skills e workflow agêntico já *fiados* — ainda que rasos.

---

## 1. Objetivo

Sair do Claude Code (harness fechado, ótimo, mas de outra pessoa) para um harness próprio
e generalista, sem reconstruir o Claude Code. Esta spec cobre a **bala traçante**: uma
fatia vertical fina que atravessa todas as camadas e passa nos testes, para que cada
camada possa engordar depois sem redesenho.

### Critérios de aceitação (verificáveis)

| # | Critério | Como se verifica |
|---|---|---|
| A1 | Uma tarefa roda de ponta a ponta sem intervenção | `hx run "..."` retorna `outcome=completed` |
| A2 | O fluxo é determinístico, não decidido pelo LLM | `orchestrator/machine.py` não consulta LLM para transicionar |
| A3 | Validação determinística roda antes de qualquer LLM revisor | ordem dos estados; `test_end_to_end_fake_llm.py` |
| A4 | O orçamento corta a execução | `test_orcamento_estoura_e_a_execucao_para_sem_gastar_mais` |
| A5 | Sub-agente roda com contexto isolado e ferramentas reduzidas | `ToolRegistry.subset` + `Budget.child` |
| A6 | Skills não custam tokens até serem abertas | `test_catalogo_expoe_apenas_nome_e_descricao` |
| A7 | O revisor usa modelo de família diferente do coder | `test_ciclo_completo...` checa `models_used` |
| A8 | Todo o núcleo é testável sem rede e sem chave de API | `pytest` passa offline (15 testes) |
| A9 | O harness se valida | `hx check` verde no próprio repositório |

### Fora de escopo nesta fase (proposital)

Postgres, memória de longo prazo, embeddings, tracing OTel/Langfuse, fila de jobs,
execução paralela, UI web, sandbox por container, MCP. Cada um tem gatilho definido na
§7. Construir qualquer deles agora é complexidade sem demanda.

---

## 2. Decisões estruturais

As três que definem o formato de tudo o mais:

**D1 — Existe UM loop de agente.** `kernel/loop.py` é o único lugar onde um LLM conversa
com ferramentas. Agente principal, pesquisador e revisor são o mesmo código rodando com
perfis diferentes. Não há hierarquia de classes de agente.

**D2 — Agente, skill e ferramenta são DADOS, não código.** Um agente é um `.md` com
frontmatter em `.ai/agents/`. Uma skill é um `SKILL.md` em `.ai/skills/`. Adicionar
qualquer um dos dois não exige tocar em Python. Isso é o que torna o harness generalista:
ele não sabe nada sobre o domínio da tarefa.

**D3 — O orquestrador é código, não um LLM.** Nenhum modelo decide o próximo estado,
quando parar, quando escalar ou quando estourou o orçamento. Modelos são chamados dentro
dos estados; nunca entre eles.

---

## 3. Arquitetura da fiação

```
                       hx run "tarefa"
                              │
                    ┌─────────▼──────────┐
                    │   Orchestrator     │  máquina de estados (código puro)
                    │  IMPLEMENT →       │  budgets · retries · escalonamento
                    │  VALIDATE →        │  checkpoint · relatório
                    │  CORRECT ↺ →       │
                    │  REVIEW → DONE     │
                    └──┬──────────────┬──┘
                       │              │
              ┌────────▼────────┐  ┌──▼──────────────────┐
              │   AgentLoop     │  │  ValidationGates    │
              │ (o único loop)  │  │ sintaxe→lint→tipos  │
              └────┬───────┬────┘  │ →testes  (custo ~0) │
                   │       │       └─────────────────────┘
        ┌──────────▼──┐ ┌──▼───────────┐
        │ ToolRegistry│ │  LLMClient   │──> LiteLLM ──> qualquer provedor
        │ least priv. │ │ Usage/custo  │
        └──────┬──────┘ └──────────────┘
               │
    ┌──────────┼───────────┬────────────┬──────────┐
    ▼          ▼           ▼            ▼          ▼
 arquivo    busca       shell        notas    delegate ──┐
 (sandbox) (grep/glob) (allowlist) (scratchpad)          │
                                    skill_open           │
                                         │               │
                                 ┌───────▼──────┐  ┌─────▼──────────┐
                                 │ .ai/skills/  │  │ .ai/agents/    │
                                 │  */SKILL.md  │  │  *.md (perfis) │
                                 └──────────────┘  └────────────────┘
                                          ↑              ↑
                                  divulgação        sub-agente = mesmo
                                  progressiva       loop, orçamento menor,
                                                    contexto isolado
```

Fluxo de dados de uma execução: tudo em `.ai/runs/<run_id>/` — `events.jsonl` (trace),
`state.json` (checkpoint), `NOTES.md` (scratchpad), `report.json` (resumo com custo).

---

## 4. Componentes

| Componente | Arquivo | Responsabilidade | Estado | Custo |
|---|---|---|---|---|
| Orchestrator | `orchestrator/machine.py` | Máquina de estados, correção, escalonamento, relatório | `RunState` em disco | $0 |
| AgentLoop | `kernel/loop.py` | LLM ↔ ferramentas até resposta sem tool call | mensagens (efêmero) | tokens |
| Budget/Spend | `kernel/budget.py` | Tetos e circuit breaker | contadores | $0 |
| LLMClient | `kernel/llm.py` | Única porta para modelos; contabiliza uso e custo | nenhum | tokens |
| EventLog | `kernel/events.py` | Trace JSONL append-only | arquivo | $0 |
| ToolRegistry | `tools/__init__.py` | Schemas, despacho, *least privilege* via `subset()` | nenhum | $0 |
| Skills | `skills/loader.py` | Catálogo barato + `skill_open` sob demanda | arquivos | ~15 tok/skill |
| Perfis | `subagents/profiles.py` | Agente como arquivo `.md` | arquivos | $0 |
| Delegate | `tools/subagent.py` | Sub-agente com orçamento filho e limite de profundidade | nenhum | tokens |
| Gates | `validation/gates.py` | Portões determinísticos, para no primeiro erro | nenhum | ~$0 |
| Config | `config.py` | `config.toml` lido uma vez | imutável | $0 |

---

## 5. O ciclo de uma tarefa

```
hx run "adicionar endpoint GET /users/{id}"
 │
 ├─ IMPLEMENT   agente principal: grep → read_file → skill_open? → write/edit → run_command
 ├─ VALIDATE    sintaxe → lint → tipos → testes        (para no primeiro que falhar)
 ├─ CORRECT     ↺ até max_correction_loops, recebendo a saída EXATA do portão que falhou
 │              └─ esgotou? escala para models.strong uma vez, zera o contador
 ├─ REVIEW      revisor de outra família olha `git diff` — só o que máquina não verifica
 │              └─ REPROVADO? volta para CORRECT
 └─ DONE        report.json: outcome, loops, gasto, portões
```

**Regras operacionais gravadas em código:**

- *Quando delegar:* só leitura ampla (`researcher`) e revisão independente (`reviewer`).
  Escrita é single-threaded — o agente principal é o único que escreve.
- *Quando parar:* portões verdes + revisor aprovado. "Bom o suficiente" é o critério.
- *Como evitar loop infinito:* `max_correction_loops`, `max_iterations` por perfil,
  `max_subagent_depth`, e o `Spend.check()` antes de cada chamada cara.
- *Como tratar falha:* a saída do portão volta como instrução de correção. Erro de
  ferramenta volta como texto ao modelo, nunca como exceção que derruba o loop.
- *Rollback:* a tarefa roda num branch; desfazer é `git reset --hard`.

---

## 6. Interfaces de extensão (o que faz dele "generalista")

**Novo agente** — crie `<projeto>/.ai/agents/dba.md`:
```markdown
---
name: dba
description: Analisa esquemas e migrações. Somente leitura.
tools: read_file, grep, find_files
max_iterations: 12
---
Você é um DBA revisor. ...
```
Já aparece em `delegate` na próxima execução. Zero linhas de Python.

**Nova skill** — crie `<projeto>/.ai/skills/migracao/SKILL.md` com `name` e `description` no
frontmatter. Entra no catálogo custando ~15 tokens; o corpo só é lido se o agente chamar
`skill_open`. É o mecanismo de divulgação progressiva.

**Nova ferramenta** — uma função + um `Tool(...)` no registry. Contrato: recebe kwargs
JSON-serializáveis, devolve `str`, e **erro é texto de retorno, não exceção**.

**Novo portão** — um bloco `[[validation.gates]]` no `config.toml`. Ordene do mais barato
ao mais caro; a execução para no primeiro que falhar.

---

## 7. Gatilhos para a próxima fase

Não construa antes do gatilho disparar.

| Construir | Só quando |
|---|---|
| Compactação de contexto | uma execução real estourar `max_tokens` |
| Memória em markdown (`<projeto>/.ai/memory/`; hoje `ai-memory`, ADR-0021) | o mesmo erro for corrigido em 3 tarefas diferentes |
| PostgreSQL + pgvector | busca por texto na memória ficar insuficiente, ou >1 worker |
| Fila SKIP LOCKED | precisar rodar tarefas em paralelo ou retomar após crash |
| Langfuse/Phoenix | o `events.jsonl` deixar de ser suficiente para depurar custo |
| Sandbox em container | o harness rodar código não confiável |
| MCP | precisar de ferramentas de terceiros (aí o `ai-memory` do Akita entra como servidor) |

---

## 8. Riscos conhecidos

| Risco | Mitigação nesta fase | Mitigação futura |
|---|---|---|
| Agente executa comando destrutivo | allowlist por prefixo em `config.toml`; `--yolo` explícito | container descartável |
| Custo descontrolado | circuit breaker antes de cada chamada; orçamento filho para sub-agentes | limite de gasto no LiteLLM |
| Revisor com viés de auto-preferência | `models.reviewer` obrigatoriamente de outra família | rubrica + amostragem humana |
| Contexto estourado silenciosamente | `max_iterations` e `max_tokens` cortam | compactação com preservação de decisões |
| `AGENTS.md` crescer e ser ignorado | teto de ~100 linhas declarado no próprio arquivo | mover detalhe para skills |
| Sub-agente devolver ruído | perfil obriga resposta ≤ ~40 linhas; só o texto final volta | avaliação do resumo |

---

## Anexo A — Roteamento entre open-weights e assinatura Claude

Duas fontes de capacidade, com recursos escassos diferentes. O perfil declara qual usar
pelo campo `runtime`; o orquestrador não sabe de modelos. Ver ADR-0004.

### Política recomendada

| Papel | `runtime` | Modelo | Volume | Por quê |
|---|---|---|---|---|
| `main` (implementar/corrigir) | `model` | GLM-5.2 / DeepSeek V4 | alto — 80% das chamadas | é onde o volume mora; pagar por token sai barato e não toca na cota |
| escalonamento | `model` | DeepSeek V4 Pro | raro | só quando os loops de correção esgotam |
| `researcher` | `model` | GLM-5.2 | médio | leitura ampla é barata; não vale gastar cota |
| `reviewer` | `claude_agent` | assinatura | baixo — 1-2 por tarefa | julgamento é onde a qualidade paga; volume baixo cabe na cota |
| spec/plano de tarefa grande | `claude_agent` | assinatura | raro | decisão cara de errar |

A regra de revisor cross-family sai de graça: coder open-weights (família chinesa) +
revisor Claude são famílias distintas, então o viés de auto-preferência não se aplica.

### Dois orçamentos, não um

```
max_usd                 → caminho LiteLLM.  Estoura = você pagou demais.
max_subscription_calls  → caminho claude -p. Estoura = você ficou sem Claude Code
                          interativo, porque a cota é a mesma.
```

`total_cost_usd` reportado pelo `claude -p --output-format json` é estimativa do cliente
e, na assinatura, não é fatura. O harness registra em `spend.usd_equivalent` como
referência de grandeza e mantém fora de `max_usd`.

### Cuidados operacionais

- **Nunca `--bare` no caminho da assinatura.** Bare mode não lê OAuth nem keychain e
  exige `ANTHROPIC_API_KEY` — silenciosamente vira cobrança por token.
- **Permissões são duas superfícies.** Perfis `model` usam nosso `ToolRegistry.subset()`;
  perfis `claude_agent` usam `--allowedTools` do Claude Code. Mantenha as duas restritas.
- **Sem `--bare`, um `-p` roda hooks e conecta servidores MCP do repositório**, mesmo em
  pasta nunca confiada, e sem diálogo de confiança. Só aponte o harness para repositórios
  que você confia.
- **A pausa de 15/06/2026 pode ser revertida.** Se o crédito separado voltar, troque
  `runtime: claude_agent` por `claude_api` e a economia volta a ser em dólar. Um campo.
