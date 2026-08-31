# hx — harness agêntico artesanal

Um harness generalista para desenvolvimento assistido por agentes: **um loop**, agentes e
skills como arquivos, orquestração determinística e validação que não depende do LLM
dizer que o próprio trabalho está certo.

> Especificação completa: [`docs/spec/SPEC-0001-fiacao-inicial.md`](docs/spec/SPEC-0001-fiacao-inicial.md)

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

## Começar

```bash
git init && git add -A && git commit -m "chore: fiação inicial do harness"
python -m venv .venv && source .venv/bin/activate
pip install -e ".[dev]"

export OPENAI_API_KEY=...        # ou ANTHROPIC_API_KEY, GEMINI_API_KEY, DEEPSEEK_API_KEY…
hx doctor                        # mostra a fiação carregada
hx check                         # roda só os portões determinísticos
hx run "adicione a ferramenta glob ao registry, com teste" --budget-usd 0.20
```

`hx doctor` não gasta um token. Use-o sempre que mexer em `config.toml`, agentes ou skills.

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
| Modelos | open-weights via LiteLLM | sua assinatura Claude |
| Ferramentas | nossas, com *least privilege* | as do Claude Code, via `--allowedTools` |
| Teto | `max_usd` | `max_subscription_calls` |
| Bom para | volume: implementar, corrigir | julgamento: revisar, planejar |

A assinatura não expõe completions para uso próprio — `--bare` exige `ANTHROPIC_API_KEY`
e ignora o login. Por isso Claude entra como **agente inteiro**, não como modelo. Trocar
um papel entre assinatura e API é uma linha no frontmatter: `runtime: claude_api`.
Ver [ADR-0004](docs/adr/ADR-0004-claude-por-assinatura-e-agente-nao-modelo.md).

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

## Invariantes

1. Um só loop de agente — papéis são perfis, não classes.
2. O fluxo é código; nenhum LLM decide transição, retry ou parada.
3. Validação determinística sempre antes de revisão por LLM.
4. Revisor de **família diferente** do coder (viés de auto-preferência).
   Coder open-weights + revisor Claude satisfaz isso naturalmente.
5. Hooks podem interceptar, mas nunca em segredo: `.ai/hooks/` é visível no
   repositório, `[hooks].enabled` é um interruptor único e explícito.
6. Onde as ferramentas executam é configuração, não código — trocar de backend
   nunca exige tocar `fs.py`/`search.py`/`shell.py`.
5. Sub-agente recebe fatia do orçamento e subconjunto das ferramentas.
6. Erro de ferramenta é texto de retorno, nunca exceção que derruba o loop.
7. O núcleo roda em `pytest` sem rede e sem chave de API.

## Custo

Coder open-weights: um `run` típico (uma correção + uma revisão) fica em ~40k tokens,
~US$ 0,01. Revisor na assinatura: US$ 0,00 de fatura, mas consome cota — a mesma que o
seu Claude Code interativo usa. Por isso `max_subscription_calls = 3` por execução.
