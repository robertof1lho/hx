# SPEC-0002 — CLIProxy no lugar do litellm, e observabilidade via Langfuse

- **Status:** implementada (merge `faa50da`) e validada contra modelo real em 2026-08-31.
- **Data:** 2026-08-31
- **Emendas pós-validação:** o `reviewer` **não** ficou em `claude -p` — passou a
  `runtime: model` com Claude via CLIProxy (ver ADR-0013). E `max_subscription_calls`
  foi recalibrado de `3` para a escala de `max_llm_calls` (a contagem por completion,
  não por invocação de agente, tornou `3` inviável). As menções a "reviewer intacto em
  `claude -p`" e ao teto "mesquinho" abaixo estão superadas pela ADR-0013.
- **Escopo:** trocar a camada de acesso a modelos (`kernel/llm.py`) de `litellm` para
  um cliente HTTP falando com o [CLIProxyAPI](https://github.com/router-for-me/CLIProxyAPI)
  local; adicionar custo estimado + avisos suaves ao orçamento; adicionar um exportador
  Langfuse opcional acoplado ao `EventLog`. Não muda o contrato do `AgentLoop`, do
  orquestrador, dos hooks nem da compactação — o `loop.py` ganha ~8 linhas aditivas e
  desligáveis (aviso de orçamento, contagem de cota), sem alterar asserção de teste
  existente.

---

## 1. Objetivo

Hoje o núcleo depende de `litellm` para falar com qualquer provedor. O CLIProxy resolve
o mesmo problema (roteamento multi-provedor, tradução para o dialeto OpenAI) **fora do
processo Python**, e ainda expõe a assinatura Claude, a assinatura ChatGPT e o Gemini
por uma porta só (`localhost:8317`), sem chave de API por provedor. Trocar para ele:

- remove a única dependência não-stdlib do núcleo (`AGENTS.md`: "sem dependências novas
  sem ADR");
- unifica assinatura e open-weights num único caminho de código (`runtime = "model"`);
- move a matemática de custo em dólar para onde ela é mantida melhor (Langfuse tem
  tabela de preços por modelo e deriva custo de `model + tokens`).

O `reviewer` **continua** em `claude -p` (`runtime = "claude_agent"`, ADR-0004): o proxy
dá Claude-como-completion, mas `claude -p` dá Claude-como-agente, com as ferramentas e a
compactação do Claude Code. Para revisar, o segundo ganha.

### Critérios de aceitação (verificáveis)

| # | Critério | Como se verifica |
|---|---|---|
| B1 | Nenhum `import litellm` no repositório | `grep -r "litellm" harness/ pyproject.toml` vazio |
| B2 | `LLMClient.complete()` mantém a assinatura; `LLMReply` só ganha campo com default | testes existentes de `loop.py`/`compaction.py` passam sem mudar asserção |
| B3 | O núcleo roda offline, sem rede e sem chave | `pytest` verde com `[observability].enabled = false` (padrão) |
| B4 | Tool calling sobrevive à troca | `test_llm_http.py` com servidor HTTP falso devolve `tool_calls` bem-formado |
| B5 | Custo estimado aparece no `report.json` mesmo com o proxy devolvendo custo 0 | `spend.usd > 0` quando `[prices]` cobre o modelo; `== 0` quando não cobre |
| B6 | Aviso suave é emitido sem parar a execução | `test_budget.py`: `budget_warning` no `EventLog`, execução continua |
| B7 | Cota é contada por provedor | `test_quota.py`: estourar `codex` não bloqueia `claude` |
| B8 | Exportador Langfuse só importa o SDK quando ligado | `test_observability.py`: `enabled = false` não importa `langfuse` |
| B9 | `hx doctor` mostra a nova fiação (base_url, provedores de cota, observability) | inspeção da saída |

### Fora de escopo (proposital)

- **As 6 falhas de teste no Windows** (`test_gates.py`, `test_search.py`) — shell POSIX
  assumido em `gates.py`/`search.py`. Problema pré-existente, spec própria.
- **OAuth de Gemini** — a v7.2.146 do CLIProxy não tem `-gemini-login`; entra depois via
  `-antigravity-login` ou chave do AI Studio. A fiação de cota já contempla `gemini`.
- **Streaming** — o `LLMClient` de hoje não faz streaming; o novo também não.
- **Langfuse hospedado por nós** (o `docker compose` do Langfuse) — decisão de operação,
  não de código. A spec entrega o exportador; subir o Langfuse é do operador.
- **Tabela de preços completa** — `[prices]` é parcial de propósito: só os 2-4 modelos
  que o usuário realmente usa. Modelo sem entrada → custo estimado 0, tokens contados.

---

## 2. Decisões estruturais

**D1 — O CLIProxy é infraestrutura externa, não uma dependência.** O harness fala HTTP
com ele por `urllib.request` (stdlib). Se o proxy estiver fora do ar, `LLMClient.complete()`
levanta um erro claro de conexão — mesmo tratamento de qualquer falha de rede.

**D2 — `LLMClient` é a única fronteira que muda.** A assinatura de `complete()`, o
`LLMReply` e o `Usage` continuam idênticos. `loop.py`, `compaction.py`, `machine.py`,
os hooks: nenhum toca. Isso é o que torna a troca um arquivo.

**D3 — Custo estimado é responsabilidade do `LLMClient`, não do `Spend`.** O proxy não
devolve custo. O `LLMClient` conhece o `model` e recebe a tabela `[prices]`; ele calcula
`cost_usd = (in·p_in + out·p_out) / 1e6` e devolve no `Usage.cost_usd` **exatamente como
o litellm devolvia**. O `Spend` acumula sem saber que a fonte mudou. `[budget].max_usd`
continua sendo um teto rígido de backstop.

**D4 — Custo oficial vive no Langfuse; o Budget só avisa.** O `report.json` e o
`max_usd` usam a *estimativa* de D3. O número que vale para análise histórica é o do
Langfuse (tabela de preços mantida upstream). O Budget ganha limiares **suaves**
(`warn_tokens`, `warn_usd`) que emitem evento e seguem — não param.

**D5 — Cota é por provedor.** `Spend.subscription_calls` e `Budget.max_subscription_calls`
deixam de ser `int` e viram `dict[str, int]`. O provedor de um modelo é resolvido por
glob no id (`[quota]` no `config.toml`), sem chamada extra ao proxy.

**D6 — O exportador Langfuse é um assinante do `EventLog`.** `EventLog.emit()` ganha uma
lista opcional de callbacks; o exportador é registrado só quando `[observability].enabled`.
O SDK `langfuse` é `optional-dependencies`, importado dentro do `__init__` do exportador.

---

## 3. O que muda, por arquivo

| Arquivo | Mudança | Risco |
|---|---|---|
| `harness/kernel/llm.py` | Reescrito: `urllib.request` no lugar de `litellm`. Novo campo `prices` no `__init__`. Cálculo de `cost_usd` local. Novo campo `provider` no `LLMReply`. | médio — é o coração da troca |
| `harness/kernel/budget.py` | `subscription_calls` e `max_subscription_calls` viram `dict[str,int]`. Novo `Spend.bump_subscription(provider)`. `check()` itera provedores. `Budget.child()` fatia o dict. Novos `warn_tokens`/`warn_usd`. `Spend.warnings(b)`. | médio — `frozen=True` + dict exige `field(default_factory=...)` |
| `harness/kernel/loop.py` | Após `add_llm`: se `reply.provider`, `spend.bump_subscription(reply.provider)`; checa `spend.warnings(budget)` e emite `budget_warning` uma vez por limiar. | baixo — 8 linhas |
| `harness/kernel/runners.py` | `ClaudeAgentRunner`: `subscription_calls` vira `subscription_calls["claude"]`; `bump("subscription_calls")` vira `bump_subscription("claude")`. `ApiClaudeRunner`: idem no ajuste de -1. | baixo |
| `harness/kernel/events.py` | `EventLog.__init__` ganha `subscribers: list[Callable] | None`. `emit()` chama cada um com o `rec` após escrever no JSONL. Exceção de assinante é capturada e escrita direto em `stderr` — **nunca re-emitida como evento** (evita recursão em `emit`). | baixo |
| `harness/kernel/quota.py` | **Novo.** `provider_for(model, quota_map) -> str | None` via `fnmatch`, testando as chaves na ordem do arquivo (`tomllib` preserva ordem de inserção); primeiro match vence. ~12 linhas. | baixo |
| `harness/observability/__init__.py` | **Novo.** Vazio ou re-export. | — |
| `harness/observability/langfuse.py` | **Novo.** `LangfuseExporter(cfg)` — `import langfuse` dentro do `__init__`. Mapeia `llm_call` → generation; `run_start`/`run_end` → trace. | baixo — isolado |
| `harness/config.py` | Lê `[llm]`, `[prices]`, `[quota]`, `[observability]`. `[budget].max_subscription_calls` agora aceita tabela inline. | baixo |
| `harness/orchestrator/machine.py` | Constrói `LLMClient` com `base_url`/`api_key`/`prices` do config. Registra `LangfuseExporter` como subscriber do `EventLog` se `[observability].enabled`. Passa `quota_map` ao `LLMClient`. | baixo |
| `harness/cli.py` | `hx doctor` imprime `base_url`, o mapa de cota resolvido, `observability`, e faz um `GET {base_url}/models` com timeout curto — avisa se o proxy não responde (não falha). | baixo |
| `config.toml` | Novas seções (ver §5). `[models]` aponta para ids do proxy. | — |
| `pyproject.toml` | Remove `litellm` de `dependencies`. Adiciona `observability = ["langfuse>=2"]` em `optional-dependencies`. | — |
| `AGENTS.md` (até 2026-10-06 em .ai/) | "depende apenas da stdlib + litellm" → "depende apenas da stdlib". | — |

---

## 4. Contrato do novo `LLMClient`

```python
class LLMClient:
    def __init__(self, base_url: str, api_key: str, default_model: str,
                 prices: dict[str, dict[str, float]] | None = None,
                 quota_map: dict[str, str] | None = None,
                 temperature: float = 0.0, timeout: int = 180): ...

    def complete(self, messages: list[dict], tools: list[dict] | None = None,
                 model: str | None = None) -> LLMReply: ...
```

- **Requisição:** `POST {base_url}/chat/completions`, header
  `Authorization: Bearer {api_key}`, corpo `{model, messages, tools, temperature}`.
  `tools` omitido quando vazio (o proxy rejeita `tools: []` em alguns upstreams).
- **Resposta esperada** (verificada na spike, 2026-08-31 com `gpt-5.5`):
  `choices[0].message.tool_calls[*].{id, function.name, function.arguments}`,
  `choices[0].finish_reason`, `usage.{prompt_tokens, completion_tokens}`.
  Campos extras (`reasoning_content`, `native_finish_reason`) são ignorados.
- **`LLMReply`** ganha `provider: str | None` — resultado de
  `quota.provider_for(model, quota_map)`. `None` = não conta como cota (ex.: open-weight
  via `openai-compatibility` no proxy).
- **`Usage.cost_usd`** = `(prompt_tokens·p_in + completion_tokens·p_out) / 1_000_000`,
  com `p_in`/`p_out` de `prices[model]`. `model` ausente da tabela → `0.0`.
- **Erro de conexão / HTTP != 2xx:** levanta `LLMError(str)` com corpo truncado. O
  `AgentLoop` já trata exceção do `complete()` como fim de iteração com `reason`.
- **Sem `litellm.completion_cost`, sem `resp.choices[0].message` (objeto):** tudo é
  `dict` de `json.loads`.

---

## 5. Orçamento e `config.toml`

### 5.1 Novas seções

```toml
[llm]
base_url    = "http://127.0.0.1:8317/v1"
api_key_env = "HX_PROXY_KEY"          # a chave é lida do ambiente, nunca commitada

[models]
main   = "gpt-5.5"
strong = "gpt-5.6-terra"
reviewer = ""                          # reviewer usa claude -p, não [models]

# Estimativa de custo em runtime. Langfuse é a fonte oficial; isto alimenta só os
# avisos e o max_usd de backstop. US$ por 1.000.000 de tokens. Parcial de propósito.
[prices]
"gpt-5.5"       = { input = 1.25, output = 10.0 }
"gpt-5.6-terra" = { input = 2.50, output = 20.0 }

# Qual cota de assinatura cada modelo consome. Glob no id do modelo (fnmatch).
# Primeiro match vence. Sem match → a chamada não conta contra nenhuma cota.
[quota]
"gpt-*"    = "codex"
"claude-*" = "claude"
"gemini-*" = "gemini"

# Exportador de observabilidade. Desligado por padrão — o núcleo roda offline.
[observability]
enabled  = false
provider = "langfuse"
host_env = "LANGFUSE_HOST"            # ex.: http://localhost:3000
public_key_env = "LANGFUSE_PUBLIC_KEY"
secret_key_env = "LANGFUSE_SECRET_KEY"
```

### 5.2 `[budget]` — cota vira tabela, novos avisos

```toml
[budget]
max_usd    = 0.50                      # backstop rígido, sobre a estimativa de [prices]
max_tokens = 250000                    # teto rígido real do caminho do proxy
warn_usd    = 0.30                     # aviso suave: emite budget_warning e segue
warn_tokens = 180000                   # idem
max_subscription_calls = { codex = 3, claude = 3, gemini = 3 }
```

- `warn_*` = 0 ou ausente → aviso desligado.
- `max_subscription_calls` como `int` (formato antigo) continua aceito: `Config.load`
  converte para `{"_default": N}` e o `check()` compara qualquer provedor contra
  `_default` quando não há chave específica. Mantém compatibilidade com quem não migrou.

### 5.3 `Spend.check()` — novo laço de cota

```python
for provider, used in self.subscription_calls.items():
    cap = b.max_subscription_calls.get(provider, b.max_subscription_calls.get("_default"))
    if cap is not None and used >= cap:
        raise BudgetExceeded(f"max_subscription_calls[{provider}]", used, cap)
```

### 5.4 `Budget.child()` — fatia o dict

```python
max_subscription_calls={k: max(1, v // 2) for k, v in self.max_subscription_calls.items()}
```

---

## 6. Exportador Langfuse

`harness/observability/langfuse.py`:

```python
class LangfuseExporter:
    def __init__(self, cfg):
        from langfuse import Langfuse            # só aqui — B8
        self._lf = Langfuse(host=..., public_key=..., secret_key=...)
        self._traces = {}                        # run_id -> trace

    def __call__(self, rec: dict) -> None:       # assinante do EventLog
        kind = rec["kind"]
        if kind == "run_start":  ...             # abre trace
        elif kind == "llm_call": ...             # generation: model, usage; Langfuse deriva custo
        elif kind == "run_end":  ...             # fecha trace com o spend
```

- Registrado em `Orchestrator.__init__` quando `cfg.observability["enabled"]`:
  `self.log = EventLog(self.run_dir, subscribers=[LangfuseExporter(cfg)])`.
- Falha do exportador (Langfuse fora do ar, chave errada) → `EventLog.emit` captura a
  exceção, escreve uma linha em `stderr` e segue. **Não** re-emite evento (recursão) e
  **não** interrompe a execução. Observabilidade nunca derruba trabalho.
- `pyproject.toml`: `observability = ["langfuse>=2"]` em `optional-dependencies`.
  Instalação: `pip install -e ".[dev,observability]"`.

---

## 7. ADRs a criar como parte desta spec

- **ADR-0010 — CLIProxy substitui o litellm.** Emenda explícita à ADR-0004: a linha da
  tabela de alternativas que rejeitou "token OAuth para alimentar o loop" com *"não é
  caminho suportado"* é revista — o CLIProxy é esse caminho, empacotado e mantido por
  terceiros, e a decisão foi tomada com o risco (ToS, fragilidade do OAuth) na mesa.
  Documenta também o borramento cota-vs-dólar: com ChatGPT/Gemini/Claude atrás do proxy,
  quase todo caminho consome cota, não dólar — daí a cota per-provedor de D5.
- **ADR-0011 — Observabilidade via Langfuse self-hosted.** Fecha a lacuna
  "Langfuse/Phoenix" do [Lacunas e gatilhos](../concepts/lacunas-e-gatilhos.md). Registra: exportador é plugin do
  `EventLog`, nunca dependência do núcleo; custo oficial sai do harness; dados ficam na
  máquina do operador (self-hosted), não em SaaS — foi por isso que Langfuse ganhou de
  LangSmith.

---

## 8. Riscos conhecidos

| Risco | Mitigação nesta spec | Mitigação futura |
|---|---|---|
| Proxy fora do ar trava toda execução | `LLMError` claro; `hx doctor` faz um ping em `/v1/models` e avisa | supervisor do proxy (systemd/nssm) fora do harness |
| Tradução OpenAI do proxy diverge de um upstream específico | `test_llm_http.py` com servidor falso fixa o contrato que o harness espera; spike validou `gpt-5.5` | matriz de teste por provedor quando um segundo entrar |
| `[prices]` desatualizada → `max_usd` de backstop mente | é backstop, não governança; Langfuse tem o número certo; `warn_usd` dá folga antes do teto | detectar janela/preço via API do proxy se ele passar a expor |
| OAuth do proxy quebra numa atualização da OpenAI/Anthropic | risco aceito no ADR-0010; `runtime: claude_api` continua sendo o plano B para o Claude | — |
| Cota per-provider vira config a mais para manter errada | formato `int` antigo ainda aceito (`_default`); `hx doctor` mostra o mapa resolvido | — |
| Exportador Langfuse vaza credencial em log | chaves lidas de env, nunca do `config.toml`; o exportador nunca loga o payload, só metadados | — |

---

## 9. Gatilhos para depois (não construir agora)

| Construir | Só quando |
|---|---|
| OAuth de Gemini no proxy | a v do CLIProxy ganhar `-gemini-login`, ou o AI Studio free tier não bastar |
| Cota agregada → detalhada por janela (5h/semanal) | uma execução real bater a cota e o contador de chamadas não explicar por quê |
| Segundo backend de observabilidade (Phoenix, OTel) | o exportador Langfuse não der conta de um caso de análise |
| Matriz de teste de tradução por provedor | um segundo provedor entrar pelo proxy e divergir do contrato de `gpt-5.5` |
| `docker compose` do Langfuse versionado no repo | o setup manual do Langfuse virar atrito recorrente |
