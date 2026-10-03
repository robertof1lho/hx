# hx — harness agêntico artesanal

Um harness generalista para desenvolvimento assistido por agentes: **um loop**, agentes e
skills como arquivos, orquestração determinística e validação que não depende do LLM
dizer que o próprio trabalho está certo.

> Especificação completa: [`docs/spec/SPEC-0001-fiacao-inicial.md`](docs/spec/SPEC-0001-fiacao-inicial.md)
> Índice da pilha local: [`../README.md`](../README.md). Para retomar este componente,
> comece por [`HANDOFF.md`](HANDOFF.md).

## Reescrita em TypeScript (em andamento)

O harness está sendo portado de Python para TypeScript sobre o runtime **Bun**
(ADR-0015). A aposta é de ecossistema: TS/Node é onde vivem Claude Code, o Codex
CLI, o SDK da Anthropic e o Ink.

- **`reference/`** — o Python congelado (`git tag v0-python`): `harness/`, `tests/`,
  `pyproject.toml`. É a especificação executável do port e roda os 151 testes
  originais; a paridade se verifica rodando as duas suítes.
- **`src/`** — a implementação TS. Núcleo com **zero dependência de runtime** (Bun
  cobre TS, test runner, `Bun.spawn`, `fetch`, import de `.toml`). `ink`+`react`
  só entram na Fase 4.
- **`bun run check`** — `bun test && tsc --noEmit && biome check src test`.

A reescrita avança em 5 fases (SPEC-0005..0009), cada uma portando uma spec/ADR e
passando pelos mesmos critérios de aceitação:

1. **Fase 1 (SPEC-0005)** — corte + núcleo + orquestrador determinístico. ✅
2. Fase 2 — CLIProxy avançado + observabilidade (SPEC-0002).
3. Fase 3 — modo agêntico, hooks, operations SSH/container.
4. Fase 4 — TUI interativa em React Ink (SPEC-0003).
5. Fase 5 — microcompactação de contexto (ADR-0007).

O `reference/` só é removido quando as 5 fases passam. As specs 0004–0007
(higiene de contexto, MCP, plugins, memória) ficam **em espera** até lá.

## Dois modos de orquestração

`hx` tem dois jeitos de rodar uma tarefa, e nenhum é "melhor" — a pesquisa (ADR-0006)
mostra que a resposta certa depende de a tarefa ser mais sequencial ou mais
paralelizável:

```bash
hx run "tarefa"              # determinístico: máquina de estados em código (ADR-0003)
hx run --agentic "tarefa"    # o perfil 'manager' decide o fluxo sozinho (ADR-0006)
```

No modo `--agentic`, a única garantia que continua sendo código é: **validação
determinística sempre roda antes de qualquer commit** — a ferramenta `commit` recusa
por construção, não por instrução de prompt. Tudo o mais (quando validar, se e quem
revisa, como decompor o trabalho entre `implementer`/`researcher`/`reviewer` via
`delegate` sequencial ou `spawn_team` paralelo) é decisão do `manager`.

## Modo interativo (TUI)

`hx` sem argumentos abre um REPL de terminal estilo Claude Code: você conversa
com o agente `manager`, vê as tool calls e a prosa aparecendo ao vivo, e
redireciona com Ctrl+C (interrompe limpo) ou digitando enquanto ele trabalha
(entra numa fila de steering). Precisa dos extras:

    pip install -e ".[interactive]"

`hx run "tarefa"` e `hx --headless "tarefa"` continuam rodando sem TUI, até o fim,
imprimindo o `report.json` — é o caminho para fila/CI. Ver
[ADR-0012](docs/adr/ADR-0012-modo-interativo-tui.md).

## Começar

```bash
git init && git add -A && git commit -m "chore: fiação inicial do harness"
python -m venv .venv && source .venv/bin/activate
pip install -e ".[dev]"

# Modelos vêm pelo CLIProxyAPI local (ADR-0010). Suba-o e exporte a chave local:
export HX_PROXY_KEY=...           # a mesma de `api-keys:` no config.yaml do proxy
hx doctor                        # mostra a fiação carregada (e pinga o proxy)
hx check                         # roda só os portões determinísticos
hx run "adicione a ferramenta glob ao registry, com teste" --budget-usd 0.20
```

`hx doctor` não gasta um token. Use-o sempre que mexer em `config.toml`, agentes ou skills.

## Wiki de conhecimento (ADR-0019, ADR-0020)

`docs/` é uma wiki mantida por agentes: fontes brutas imutáveis, páginas compiladas (ADRs,
SPECs, pesquisas, conceitos), índice e log gerados, e um lint determinístico. Esquema em
[`docs/WIKI.md`](docs/WIKI.md).

```bash
hx wiki orient                         # resumo: páginas, propostas em aberto, lint, log
hx wiki new spec "<título>"            # nova página numerada, a partir do template
hx wiki ingest <arquivo> --url <URL>   # fonte bruta imutável com sha256
hx wiki lint                           # saúde da wiki (portão do `bun run check`)

hx run --workflow spec "<pedido>"      # o curador desenvolve uma SPEC; o harness valida
hx run --spec SPEC-0014 "<tarefa>"     # implementa e exige fechar a spec ao terminar
```

Num `hx run`, a integração é automática: catálogo da wiki no contexto, portão de regressão no
VALIDATE (só o que a run piorou), impacto no revisor e log. `hx doctor` mostra se está ativa.

## Estrutura

```
config.toml              modelos, orçamento, allowlist, portões
.ai/
  AGENTS.md              instruções do projeto (teto: ~100 linhas)
  agents/*.md            perfis: main, researcher, reviewer
  skills/*/SKILL.md      procedimentos carregados sob demanda
  runs/<id>/             events.jsonl · state.json · NOTES.md · report.json
harness/
  kernel/                loop, orçamento, LLM, eventos
  tools/                 arquivo, busca, shell, notas, delegate
  skills/  subagents/    carregadores (skills e perfis)
  validation/gates.py    portões determinísticos
  orchestrator/machine.py  a máquina de estados
docs/spec/  docs/adr/    especificação e decisões
```

## Estender

| Quero… | Faço | Python? |
|---|---|---|
| Novo papel de agente | `.ai/agents/nome.md` com frontmatter | não |
| Novo procedimento | `.ai/skills/nome/SKILL.md` | não |
| Novo portão | bloco `[[validation.gates]]` | não |
| Trocar de modelo | `[models]` no `config.toml` | não |
| Nova ferramenta | função + `Tool(...)` no registry | sim |

## Duas fontes de capacidade

| | `runtime = "model"` | `runtime = "claude_agent"` |
|---|---|---|
| Executor | nosso `AgentLoop` | `claude -p` (Claude Code) |
| Modelos | via CLIProxyAPI local (Claude/ChatGPT/Gemini) | sua assinatura Claude, como agente |
| Ferramentas | nossas, com *least privilege* | as do Claude Code, via `--allowedTools` |
| Teto | `max_tokens` / `max_llm_calls` (+ `max_usd` backstop) | `max_subscription_calls[provedor]` |
| Bom para | volume: implementar, corrigir | julgamento: revisar, planejar |

O CLIProxy (ADR-0010) expõe as assinaturas Claude/ChatGPT/Gemini como um endpoint
OpenAI-compatible local — é assim que Claude vira um modelo plugável no `AgentLoop`. Mas
o `reviewer` continua em `claude -p` (`runtime: claude_agent`): ali Claude é **agente
inteiro**, com as ferramentas e a compactação do Claude Code, e é o que julgamento pede.
Ver [ADR-0004](docs/adr/ADR-0004-claude-por-assinatura-e-agente-nao-modelo.md) e
[ADR-0010](docs/adr/ADR-0010-cliproxy-no-lugar-do-litellm.md).

> A Anthropic pausou em 15/06/2026 a separação do uso programático em crédito próprio.
> É pausa, não decisão final — reconfira o artigo 15036540 antes de escalar volume.

## Compactação de contexto

Toda execução (determinística, agêntica, delegate, spawn_team) passa pelo mesmo
`AgentLoop`, então todas ganham compactação automática de graça: quando o
`input_tokens` da última chamada ultrapassa `[context].threshold_tokens`, o meio do
histórico é resumido por um LLM e substituído por um resumo denso — cabeça (system +
tarefa original) e os últimos `keep_last_turns` turnos ficam intactos. O corte só
acontece em fronteira de turno completo, nunca separando um `tool_call` do seu
`tool_result`. Ver [ADR-0007](docs/adr/ADR-0007-compactacao-de-contexto.md).

Isso NÃO reduz o gasto total (`max_usd`/`max_tokens` do `[budget]` continuam
cumulativos, e o resumo em si custa uma chamada extra) — é uma garantia de
robustez, não de economia. `note_append` continua sendo a forma mais barata de não
perder uma decisão: o que está no scratchpad sobrevive à compactação sem custar
tokens de resumo.

### Limite com o `anthropic-shim`

O `hx` é o **orquestrador**: mantém o estado de uma execução, coordena agentes,
skills, tools, hooks, orçamento e gates; por isso é dono da compactação semântica
acima. Ela resume por LLM o histórico de trabalho de um `AgentLoop` para que o
agente continue a tarefa sem perder decisões.

O [`anthropic-shim`](../anthropic-shim/README.md) é o **proxy de protocolo**:
traduz Anthropic Messages API para OpenAI Chat Completions, roteia o request ao
upstream e protege o payload que sai nessa fronteira. A **microcompactação** é
responsabilidade dele, não do `hx`: ao cruzar seu limiar, o shim elide `tool_result`
antigos de cada request, preserva a cauda recente e mantém pares de tool válidos.
Se necessário, ele também faz uma compactação determinística e aplica um teto final
ao payload. Assim, o `hx` administra a continuidade semântica de seus agentes, e o
shim limita tecnicamente qualquer cliente que o atravesse — inclusive, mas não só,
o `hx`.

## Hooks interceptivos

`.ai/hooks/*.py` — módulos com `register(hooks, cfg)` que podem transformar mensagens,
resultado de ferramenta, ou **vetar/modificar uma chamada de ferramenta antes dela
existir** (`before_tool_call`). Ferramenta vetada nunca executa de verdade — testado
estruturalmente, não por convenção de prompt. Exemplo incluído:
`.ai/hooks/protected_paths.py` bloqueia escrita em `config.toml`/`.env`/`docs/adr/*`.
`[hooks].enabled = false` desliga tudo. Ver [ADR-0008](docs/adr/ADR-0008-hooks-interceptivos.md).

Hooks são código, não dado — rodam com privilégio total do processo. Só aponte o
harness (com hooks ligados) para repositórios em que você confia.

## Backend de execução (local / SSH / container)

`fs.py`, `search.py` e `shell.py` não sabem mais onde executam de fato — delegam a um
`Operations` (`[operations].backend` no `config.toml`: `local` padrão, `ssh` ou
`container`). O harness continua rodando local; só o `read`/`write`/`edit`/`bash`
cruza para o backend escolhido. `container` (via `docker exec`) é isolamento de
namespace/cgroup — protege contra acidente, não contra um agente adversarial
determinado. Ver [ADR-0009](docs/adr/ADR-0009-abstracao-de-operacoes.md), que também
documenta quando isolar vale a pena (não é "sempre").

## Observabilidade (opcional)

`[observability].enabled = true` + `pip install -e ".[observability]"` +
`LANGFUSE_*` no ambiente liga um exportador que espelha cada run e cada chamada de
modelo para um Langfuse self-hosted. Desligado, o harness roda offline e a
observabilidade é o `events.jsonl` de sempre. O custo oficial em dólar vive no
Langfuse; o `[budget]` só tem estimativa (`[prices]`) e avisos (`warn_usd` /
`warn_tokens`, que emitem `budget_warning` e não param). Ver
[ADR-0011](docs/adr/ADR-0011-observabilidade-via-langfuse.md).

## Invariantes

1. Um só loop de agente — papéis são perfis, não classes.
2. O fluxo é código; nenhum LLM decide transição, retry ou parada.
3. Validação determinística sempre antes de revisão por LLM.
4. Revisor de **família diferente** do coder (viés de auto-preferência).
   Coder ChatGPT/Gemini (via proxy) + revisor Claude (`claude -p`) satisfaz isso.
5. Hooks podem interceptar, mas nunca em segredo: `.ai/hooks/` é visível no
   repositório, `[hooks].enabled` é um interruptor único e explícito.
6. Onde as ferramentas executam é configuração, não código — trocar de backend
   nunca exige tocar `fs.py`/`search.py`/`shell.py`.
5. Sub-agente recebe fatia do orçamento e subconjunto das ferramentas.
6. Erro de ferramenta é texto de retorno, nunca exceção que derruba o loop.
7. O núcleo roda em `pytest` sem rede e sem chave de API.

## Custo

Tudo pelo proxy consome **cota de assinatura**, não dólar: um `run` típico (uma
correção + uma revisão) gasta ~40k tokens da janela do provedor de `models.main` mais
1-2 chamadas da cota do `claude` (o revisor). Por isso
`max_subscription_calls = { codex = 3, claude = 3, gemini = 3 }` por execução — cada
provedor tem seu contador. O `usd` no `report.json` é **estimativa** de `[prices]`; o
número oficial vem do Langfuse.
