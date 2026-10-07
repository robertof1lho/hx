# hx — harness agêntico artesanal

Um harness generalista para desenvolvimento assistido por agentes: **um loop**, agentes e
skills como arquivos, orquestração determinística e validação que não depende do LLM
dizer que o próprio trabalho está certo. Escrito em TypeScript sobre **Bun** (ADR-0015);
a versão original em Python está congelada no tag `v0-python`, só como histórico.

> **Comece pela wiki**, não por este arquivo: `hx wiki orient`, [`docs/index.md`](docs/index.md)
> e [Visão geral e por onde começar](docs/concepts/visao-geral-e-por-onde-comecar.md).
> O que funciona hoje está em [Estado atual do hx](docs/concepts/estado-atual-do-hx.md); o que
> não funciona, em [Limitações conhecidas](docs/concepts/limitacoes-conhecidas.md); armadilhas,
> em [Cuidados não óbvios](docs/concepts/cuidados-nao-obvios.md). Índice da pilha local:
> [`../README.md`](../README.md). Instalar, atualizar e compilar: [`INSTALL.md`](INSTALL.md).

## Começar (neste checkout)

Aqui, `hx` é `bun src/cli.ts` (o `bin` do `package.json`); instalado, é o executável. As
dependências de desenvolvimento seguem [INSTALL.md § Compilar do código-fonte](INSTALL.md#compilar-do-código-fonte).

```bash
bun run check                    # bun test + tsc --noEmit + biome + wiki lint

# Modelos vêm pelo CLIProxyAPI local (ADR-0010), em http://127.0.0.1:8317/v1.
# A chave fica em $HX_PROXY_KEY (no .env, não versionado):
bun --env-file=.env run src/cli.ts doctor   # fiação, backend/ai-jail, workers, ping no proxy
hx check                                    # só os portões determinísticos do .hx/config.toml
hx run "adicione um teste para X" --budget-usd 0.20
```

`hx doctor` não gasta token; rode-o sempre que mexer em `.hx/`, agentes ou skills.

## Comandos

| Comando | O que faz |
|---|---|
| `hx` | TUI interativa (Ink): conversa com o agente, steering enquanto ele trabalha (ADR-0012) |
| `hx run "<tarefa>"` (ou `hx --headless "<tarefa>"`) | roda até o fim sem TUI e imprime o `report.json` |
| `hx run --agentic "<tarefa>"` | o perfil `manager` decide o fluxo (ADR-0006) |
| `hx run --workflow spec "<pedido>"` · `hx run --spec SPEC-NNNN "<tarefa>"` | workflow da wiki: desenvolver uma spec · implementar e fechar uma spec (ADR-0020) |
| `hx run … --ui` · `--no-review` · `--budget-usd N` · `--permission-mode strict\|auto` | interface (contrato de design) · sem revisor · teto `max_usd` · modo de permissão (ADR-0024) |
| `hx run --revert <id> [--dry-run]` · `hx resume <id> [--force]` | desfaz uma run · retoma uma run parada |
| `hx check` · `hx doctor` | portões determinísticos · fiação carregada |
| `hx wiki <orient\|new\|ingest\|index\|log\|lint>` | manutenção da wiki (ADR-0019) |
| `hx eval <suíte> [--repeat k] [--check-oracles]` · `hx eval --compare A B` | suítes de eval em `evals/` (ex.: `observatorio`) |
| `hx stats [--json]` · `hx authorizations [--run <id>] [--json]` | agregado das runs · auditoria do modo `auto` |
| `hx memory sessions\|prune` · `hx mcp` | sessões do ai-memory · servidor MCP de controle assíncrono (ADR-0025) |
| `hx init <dir>` · `hx upgrade <versão>` · `hx version` | projeto novo com `.hx/` (ADR-0018) · atualizar · versão |

## Dois modos de orquestração

```bash
hx run "tarefa"              # determinístico: máquina de estados em código (ADR-0003)
hx run --agentic "tarefa"    # o perfil 'manager' decide o fluxo sozinho (ADR-0006)
```

Nenhum é "melhor": depende de a tarefa ser mais sequencial ou mais paralelizável (ADR-0006).
No `--agentic`, a garantia que continua sendo código é: **validação determinística sempre
roda antes de qualquer commit** — a ferramenta `commit` recusa por construção. O resto (quando
validar, quem revisa, como dividir entre `implementer`/`researcher`/`reviewer` via `delegate`
ou `spawn_team`) é decisão do `manager`, sob o orçamento de `[budget_agentic]`.

## Wiki de conhecimento (ADR-0019, ADR-0020)

`docs/` é uma wiki mantida por agentes: fontes brutas imutáveis, páginas compiladas (ADRs,
SPECs, pesquisas, conceitos), índice e log gerados, e um lint determinístico. Esquema em
[`docs/WIKI.md`](docs/WIKI.md).

```bash
hx wiki orient                         # resumo: páginas, propostas em aberto, lint, log
hx wiki new spec "<título>"            # nova página numerada, a partir do template
hx wiki ingest <arquivo> --url <URL>   # fonte bruta imutável com sha256
hx wiki index && hx wiki lint          # regenera o índice; saúde da wiki (portão do check)
```

Num `hx run`, a integração é automática: catálogo da wiki no contexto, portão de regressão no
VALIDATE (só o que a run piorou), impacto no revisor e log. `hx doctor` mostra se está ativa.

## Estrutura

```
AGENTS.md                instruções do projeto para todo agente (o CLAUDE.md importa)
INSTALL.md               instalar, atualizar, compilar do código-fonte
.hx/                     config deste repo, como em todo projeto do `hx init`
  config.toml            modelos, fallback, orçamento, allowlist, portões, backend
  workers.toml           workers com capacidades declarativas (ADR-0016)
.ai/
  agents/*.md            perfis: main, manager, implementer, reviewer, researcher, reader, curator
  skills/*/SKILL.md      procedimentos carregados sob demanda
  hooks/*.ts             hooks interceptivos
  CONTEXT.md             glossário · PROMPTING.md: formato do texto que vai para um modelo
  runs/<id>/             events.jsonl · state.json · NOTES.md · report.json (não versionado)
src/
  cli.ts                 ponto de entrada · cli-commands/: um arquivo por comando
  config/                index.ts (loadConfig) · toml, seções, modelos · builtin-floor (piso embutido)
  kernel/                loop, LLM, orçamento, eventos, compactação, recursos
  orchestrator/          machine.ts (Orchestrator) · contexto, ferramentas, revisão, sessão, report
  tools/                 arquivo, busca, shell, notas, web, delegate, spawn_team
  operations/            backends: jail, local, ssh, container
  validation/            portões determinísticos
  workflows/ wiki/ eval/ mcp/ tui/ workers/ permissions/ hooks/ memory/ observability/ …
test/                    espelha src/ (`bun test`)
evals/                   suítes de eval (smoke/, observatorio/: casos com oráculo oculto)
  baselines/             baselines versionados do `hx eval`
  tools/                 scripts de medição (ex.: gatilhos-q62)
docs/                    wiki: adr/, spec/, concepts/, research/, debts/, raw/, templates/
scripts/                 build e release (.mjs)
npm-wrapper/             pacote npm que baixa o executável
.github/                 CI e release
```

## Estender

| Quero… | Faço | Mexe no núcleo? |
|---|---|---|
| Novo papel de agente | `.ai/agents/nome.md` com frontmatter | não |
| Novo procedimento | `.ai/skills/nome/SKILL.md` | não |
| Novo hook | `.ai/hooks/nome.ts` exportando `register(hooks, cfg)` | não |
| Novo worker | bloco em `.hx/workers.toml` | não |
| Novo portão | bloco `[[validation.gates]]` no `.hx/config.toml` | não |
| Trocar de modelo | `[models]` / `model:` do perfil / `[fallback_models]` | não |
| Nova ferramenta | código em `src/tools/` + registro em `src/tools/registry.ts` | sim |

Texto que vai para um modelo (perfis, skills, `AGENTS.md`) é em inglês, no formato de
[`.ai/PROMPTING.md`](.ai/PROMPTING.md).

## Modelos

Tudo passa pelo CLIProxyAPI local, um endpoint OpenAI-compatible que expõe as assinaturas
Claude/ChatGPT/Gemini (ADR-0010). O `main` vem de `[models]`; perfis podem fixar o próprio
`model:` (o `reviewer` roda num modelo de **família diferente** da implementação, ADR-0013).
Em 429, 5xx ou timeout, o cliente percorre `[fallback_models]`; cada `llm_call` registra o
modelo pedido e o servido. Os modelos atuais estão no `.hx/config.toml` e em `.ai/agents/`.

O runtime `claude_agent` (`claude -p`, ADR-0004) continua disponível para um perfil que
declare `runtime: claude_agent`, mas nenhum perfil deste repositório o usa.

## Compactação de contexto

Toda execução (determinística, agêntica, `delegate`, `spawn_team`) passa pelo mesmo
`AgentLoop`, com três defesas configuradas em `[context]` (ADR-0007, SPEC-0004):

- **Microcompactação** (padrão 150k tokens de entrada): elide saídas de ferramenta antigas,
  sem chamar LLM.
- **Compactação** (`threshold_tokens`, padrão 200k): o meio do histórico vira um resumo por
  LLM; cabeça e os últimos `keep_last_turns` turnos ficam intactos, sem separar um
  `tool_call` do seu resultado.
- **Limite de exploração**: leituras seguidas sem escrita geram um aviso (8) e depois param
  o agente (20).

Nada disso reduz o gasto total — é robustez, não economia. `note_append` (o `NOTES.md` da
run) é a forma mais barata de não perder uma decisão.

O [`anthropic-shim`](../anthropic-shim/README.md) é outra camada: proxy de protocolo
(Anthropic Messages → OpenAI Chat Completions) que limita o payload de qualquer cliente que o
atravesse. O `hx` cuida da continuidade semântica dos seus agentes; o shim, do teto técnico
na fronteira dele.

## Hooks interceptivos

`.ai/hooks/*.ts` — módulos com `register(hooks, cfg)` que podem transformar mensagens e
resultados ou **vetar uma chamada de ferramenta antes dela existir** (`before_tool_call`).
Exemplo incluído: `.ai/hooks/protected_paths.ts` bloqueia escrita em `config.toml`, `.env*`,
`docs/adr/**`, `.git`, `.ai/hooks/**` e `.ai/*.toml` (padrões em `src/permissions/paths.ts`).
`[hooks].enabled = false` desliga tudo (ADR-0008). Hooks são código e rodam com o privilégio
do processo: só ligue para repositórios em que você confia.

## Backend de execução

As ferramentas de arquivo, busca e shell delegam a um `Operations`
(`[operations].backend`): **`jail` é o padrão** e falha fechado — sem o `ai-jail` no PATH, o
hx recusa montar as operações (`src/operations/factory.ts`). Dentro do jail os comandos rodam
sem rede (internet só via `web_fetch`/`web_search`, para perfil com `network: open`). `local`
é opt-out explícito, sem sandbox, e o report marca `unsandboxed_run`; o `.hx/config.toml` deste
repositório o declara. Há ainda `ssh` e `container`. Ver
[ADR-0009](docs/adr/ADR-0009-abstracao-de-operacoes.md) e o adendo da SPEC-0013 Q31.

## Observabilidade e custo

O trace de cada run é o `.ai/runs/<id>/events.jsonl` (chamadas de modelo com duração, cache e
fallback; ferramentas; fases; avisos), mais o `report.json` final. `hx stats` agrega o
histórico, e o observatório (TUI) lê os mesmos arquivos. O exportador Langfuse (ADR-0011)
ainda existe como opcional, mas está desligado (`[observability] enabled = false`).

Pelo proxy, o gasto real é **cota de assinatura**, não dólar. O `usd` do relatório é
estimativa por token a partir de `[prices]` (`usdKnown` diz se todo modelo tinha preço). No
`.hx/config.toml` deste repositório os tetos rígidos de `[budget]` (`max_usd`, `max_tokens`,
`max_llm_calls`, `max_tool_calls`, `max_subscription_calls` por provedor) estão em `0` =
desligados; a proteção ativa são os avisos `warn_usd`/`warn_tokens` (emitem `budget_warning`
e seguem) e o tempo (3 h de parede, 1 h ociosa). `--budget-usd N` religa `max_usd` para uma
run. O modo agêntico tem teto próprio em `[budget_agentic]`.

## Invariantes

1. Um só loop de agente — papéis são perfis, não classes.
2. O fluxo é código; nenhum LLM decide transição, retry ou parada (fora do `--agentic`).
3. Validação determinística sempre antes de revisão por LLM e antes de qualquer commit.
4. Revisor de **família diferente** do implementador (viés de auto-preferência).
5. Hooks podem interceptar, mas nunca em segredo: ficam em `.ai/hooks/`, com um interruptor único.
6. Onde as ferramentas executam é configuração, não código.
7. Sub-agente recebe fatia do orçamento e subconjunto das ferramentas.
8. Erro de ferramenta é texto de retorno, nunca exceção que derruba o loop.
9. O núcleo tem zero dependência de runtime (só `ink`+`react`, na TUI) e TS estrito.
