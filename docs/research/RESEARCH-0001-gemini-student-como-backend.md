# RESEARCH-0001 — Usar a cota Gemini de estudante como backend de modelo

- **Status:** concluída
- **Data:** 2026-09-01
- **Pergunta:** dá para alimentar o loop do harness (via CLIProxyAPI, ADR-0010) com
  uma conta Google de estudante ("Edu"), sem depender do Antigravity? E dá para usar
  essa mesma conta *dentro* do Antigravity, o que resolveria por outro caminho?
- **Método:** pesquisa web (subagente, ~34 fontes), 2026-09-01. Nomes de modelo, cotas
  e políticas do Google mudaram várias vezes entre nov/2025 e mar/2026 — os números
  aqui são os mais recentes encontrados; **reconfirmar antes de agir**.

---

## 0. Aviso que atravessa tudo: a oferta de estudante não é uniforme

A promoção "Google AI grátis para estudantes" entrega planos diferentes por região:

| Região | Plano concedido (12 meses) | Equivalência |
|---|---|---|
| **EUA** | **Google AI Pro** | plano de US$ 19,99/mês — "4x usage limits", 2 TB+ |
| **~140 outros países** (Brasil incluído) | **Google AI Plus** | plano inferior — "2x usage limits", ~400 GB |
| Bolívia, Albânia, Canadá, Hong Kong, Macau, Tunísia | não elegível | — |

O selo **"Edu"** na conta indica só a *promoção*, não o tier. Antigravity e Gemini CLI
tratam **AI Pro** e **AI Plus** de forma diferente — por isso várias respostas abaixo
são **DEPENDE (do país da oferta)**.

**Situação do operador (2026-09-01):** só o selo "Edu" está visível; o tier não foi
confirmado. Sinais indiretos (idioma, região) apontam **AI Plus**. Confirmar em
`play.google.com/store/account/subscriptions` ou `one.google.com` (o volume de
armazenamento entrega: 15 GB = sem plano; 400 GB–1 TB = AI Plus; 2 TB+ = AI Pro).

---

## 1. CLIProxyAPI + conta Gemini de estudante

### 1.1 Modos de autenticação Gemini que o CLIProxyAPI suporta

| Modo | O que é | Login | Config (`config.yaml`) | Credencial em `~/.cli-proxy-api/` |
|---|---|---|---|---|
| **Gemini CLI OAuth** (Code Assist) | Mesmo fluxo OAuth do `gemini` oficial. Reaproveita a cota ligada à **conta Google** (Code Assist Individual, ou AI Pro/Ultra se a conta assinar). | `cli-proxy-api --login` (callback `localhost:8085`); `--login --no-browser` p/ headless; `--login --project_id <ID>` p/ fixar projeto GCP. Plugin novo: `--geminicli-login`. | Nenhuma key obrigatória. `oauth-model-alias.aistudio` / `.vertex` p/ renomear modelos. | JSON tipo `gemini-cli` (múltiplos `project_ids` viram "virtual auths"). |
| **Google AI Studio API key** | Chave `AIza...` de aistudio.google.com. Chamada direta a `generativelanguage.googleapis.com`. | Sem OAuth — cola a key no config. | `generative-language-api-key: [ ... ]` ou bloco novo `gemini-api-key:` (`api-key`, `weight`, `base-url`, `models`). | Nenhuma (key no config). |
| **Vertex AI** | Projeto GCP com billing/IAM. Service-account JSON (OAuth2) ou API key Vertex. | Sem `--login`; aponta o JSON / `GOOGLE_APPLICATION_CREDENTIALS`. | `vertex-api-key:` ou service account + `project_id` + `location`. | JSON de service account (você fornece). |
| **Antigravity OAuth** | OAuth da IDE Antigravity. Dá `gemini-3-pro`/`-flash` e Claude sob a cota do Antigravity ligada ao plano Google AI da conta. | `cli-proxy-api --antigravity-login` (callback `localhost:51121`); `--no-browser` disponível. | — | JSON de auth do Antigravity. |

Todos gravam em `auth-dir` (default `~/.cli-proxy-api`). Dá para logar **várias contas**
do mesmo provedor → round-robin / failover. O núcleo do harness continua falando
OpenAI-compatible em `http://127.0.0.1:8317/v1`; o CLIProxyAPI traduz.

### 1.2 A conta de estudante autentica em qual modo?

**a) Gemini CLI OAuth — SIM. É o único caminho em que o plano de estudante "vale" algo.**

- O `gemini` oficial faz OAuth com **qualquer conta Google**. Sem assinatura → tier
  **Code Assist Individual**: ~1.000 req/dia, ~60/min.
- Se a conta tiver assinatura, o onboarding do Code Assist detecta e sobe o teto:

  | Plano da conta | Requisições/dia |
  |---|---|
  | Code Assist Individual (grátis) | 1.000 |
  | Google AI Pro | 1.500 |
  | Google AI Ultra | 2.000 |

- **Mudança de 25/03/2026** (discussão #2239, "Google Tightens Gemini CLI Abuse
  Detection"): no **tier grátis**, os modelos **Pro** (`gemini-2.5-pro` / `gemini-3-pro`)
  passaram a exigir plano pago; conta grátis fica só com **Flash**. Ter AI Pro de
  estudante é justamente o que reabre os modelos Pro pelo OAuth.
- O CLIProxyAPI **reaproveita esse fluxo** — a cota/tier recebido é o que o Google
  associa à conta.
  - Estudante **EUA (AI Pro)** → 1.500/dia + modelos Pro pelo proxy.
  - Estudante **internacional (AI Plus)** → **DEPENDE**: sem documentação de que AI
    Plus suba o teto do Code Assist; provável continuar em 1.000/dia (tier Individual).
    Nenhuma fonte confirma bump para AI Plus.

**b) API key do Google AI Studio — SIM, dá para gerar; mas o free tier é IGUAL para todos.**

- Qualquer conta gera key grátis. O free tier da Gemini API **não depende do plano**.
- Doc oficial "Google AI plans": *"AI Studio UI only: Google AI plan benefits apply
  only within the Google AI Studio web interface. Direct use of the Gemini API (API
  keys / external apps) is billed and managed separately."*
- Limites recentes do free tier via key: da ordem de **~250 req/dia**, **só Flash** (Pro
  via key exige billing). Pior que o caminho OAuth.
- **Não aproveita a cota de estudante.** Serve como fallback pequeno.

**c) A assinatura AI Pro/Advanced dá acesso programático (API)? — NÃO.**

- AI Pro / Ultra são assinaturas de **produto de consumo** (app Gemini, Gemini no
  Gmail/Docs, NotebookLM, AI Studio **web**). Nenhuma inclui acesso à API nem sobe o
  tier da Gemini API.
- Único "uso programático" que a assinatura afeta é **indireto**: pelo OAuth do
  Code Assist/Gemini CLI (item a) — que tecnicamente não é a "Gemini API", e sim o
  backend do Code Assist. É essa brecha que o CLIProxyAPI explora (e a que o Google
  está caçando — ver 1.4).

### 1.3 Passo a passo (caminho recomendado: Gemini CLI OAuth)

**1. Config mínima** (`~/.cli-proxy-api/config.yaml`):

```yaml
host: ""
port: 8317
auth-dir: "~/.cli-proxy-api"

# chave(s) que o núcleo manda no Authorization: Bearer ...  (= HX_PROXY_KEY)
api-keys:
  - "chave-interna-do-harness"

# opcional: fallback via AI Studio API key (free tier, só Flash)
# generative-language-api-key:
#   - "AIzaSy...."

# opcional: renomear modelos expostos
# oauth-model-alias:
#   aistudio:
#     - name: "gemini-2.5-pro"
#       alias: "gemini-pro"
```

**2. Login OAuth com a conta de estudante:**

```bash
# máquina com navegador:
cli-proxy-api --login

# servidor headless / WSL:
cli-proxy-api --login --no-browser        # imprime URL p/ colar no navegador

# fixar projeto GCP (se houver um com billing):
cli-proxy-api --login --project_id SEU_PROJECT_ID
```

Na seleção de projeto: **se tiver AI Pro, escolha o projeto ligado à assinatura;
evite os `gen-lang-client-*` automáticos**, que ficam presos no tier restrito. O token
vira JSON em `~/.cli-proxy-api/`. Pode rodar `--login` várias vezes com contas
diferentes para balanceamento.

**3. Subir e testar:**

```bash
cli-proxy-api                              # 127.0.0.1:8317

curl http://127.0.0.1:8317/v1/models \
  -H "Authorization: Bearer chave-interna-do-harness"

curl http://127.0.0.1:8317/v1/chat/completions \
  -H "Authorization: Bearer chave-interna-do-harness" \
  -H "Content-Type: application/json" \
  -d '{"model":"gemini-2.5-pro","messages":[{"role":"user","content":"ping"}]}'
```

**Modelos tipicamente disponíveis pelo OAuth** (confirmar com `/v1/models`):
`gemini-2.5-pro`, `gemini-2.5-flash`, `gemini-2.0-flash`; nas builds recentes
`gemini-3-pro` / `gemini-3-flash` (canal EXPERIMENTAL que o plugin ativa). Conta grátis
pós-25/03/2026 → espere só os `*-flash`.

**Amarração no harness:** `config.toml` já aponta `[llm].base_url` para o proxy e lê
`HX_PROXY_KEY`. Um modelo Gemini entra via `[models]` (ex.: `main = "gemini-2.5-pro"`)
e a cota casa com `"gemini-*" = "gemini"` em `[quota]` (já existe). Ver ADR-0010.

### 1.4 Limites e risco de ToS/ban

**Rate limits / quota**
- OAuth Individual grátis: **1.000 req/dia**, ~60/min.
- OAuth + AI Pro: **1.500/dia**. + Ultra: **2.000/dia**. AI Plus: sem confirmação de aumento.
- Cota diária **não some** em plano de assinatura — só pay-as-you-go (Vertex / key com
  billing) escapa da contagem por requisição.
- API key AI Studio free: ~250/dia, Flash.
- Pós-25/03/2026: modelos Pro exigem plano pago no caminho OAuth grátis.

**Risco de ToS / ban — REAL e documentado (ALTO).** Marcar **não recomendado se a
conta é importante:**
- Issue #1803 ("Account Suspended After Using Gemini CLI + Antigravity"): suspensão
  **permanente**; motivo do Google = *"logging in using third-party software"*, mesmo
  sem automação agressiva. Atingiu Gemini CLI, Antigravity e Code Assist juntos.
- Issue #1823 / discussão #1884: formulário de **apelação** para "ToS suspension for
  Antigravity, Gemini CLI, and Gemini Code Assist" — volume alto o suficiente para
  virar tópico fixo.
- Issue #1637: "Google blocked my 3 email id at once".
- Discussão #2239 (25/03/2026): Google apertou a **detecção de abuso**, foco explícito
  em *"third-party OAuth misuse"*; recomendação da própria comunidade foi *remover o
  provider Gemini CLI para não cair em ban*.
- O risco recai sobre a **conta Google inteira** (Gmail, Drive), não só a cota de IA.
- API key do AI Studio é um pouco menos arriscada (canal de API "de verdade"), mas tem
  ToS de uso automatizado e free tier pequeno.

---

## 2. Conta de estudante DENTRO do Antigravity

### 2.1 O Antigravity aceita conta Google pessoal e usa o plano da conta? — SIM.

- Antigravity (IDE/agent do Google, ~nov/2025, preview público gratuito, Win/mac/Linux)
  loga com **conta Google pessoal comum**.
- **Não tem assinatura própria.** A doc de Plans diz que ele usa os planos Google AI da
  conta: Free / AI Plus / AI Pro / AI Ultra (5x / 20x) / rota organizacional via GCP.
- Tier grátis: Gemini 3 Pro, Gemini 3 Flash, e (em janelas variáveis) modelos Claude,
  tab completions ilimitadas, Agent Manager, Browser.

### 2.2 Logando com a conta de estudante, ganha limites de AI Pro? — DEPENDE do país.

- **Blog do Google, 05/12/2025** ("Pro and Ultra subscribers now have higher rate
  limits for Google Antigravity"): assinantes **Pro e Ultra** recebem os limites mais
  altos, com **quotas que renovam a cada 5 horas**. Plano grátis passou a um teto
  **semanal** maior.
- Doc de Plans do Antigravity:

  | Plano | Cota no Antigravity |
  |---|---|
  | Google AI Ultra | máxima; refresh a cada 5h + teto semanal alto; modelos de terceiros |
  | Google AI Pro | alta; refresh a cada 5h até o teto semanal |
  | Demais (Free e, pela redação, **AI Plus**) | "meaningful quota, refreshed weekly" — só teto semanal, sem refresh de 5h |

- Portanto:
  - Estudante **EUA (= AI Pro)** → **SIM**: ao logar no Antigravity com essa conta,
    pega o tier Pro automaticamente (o Antigravity lê a assinatura ligada à conta).
  - Estudante **internacional (= AI Plus)** → **NÃO** ganha tier Pro; fica na faixa de
    cota semanal, acima do Free mas sem o benefício de 5h.
- Caveat: há relato no fórum oficial de assinatura paga não reconhecida no
  Antigravity/VS Code — em geral é conta logada diferente da que tem o plano, ou
  propagação lenta. Confirmar que é a **mesma** conta no Antigravity e no app Gemini.

### 2.3 Documentação de que a oferta de estudante cobre o Antigravity? — DEPENDE / indireto.

- Não há página do Google dizendo textualmente isso.
- Cadeia lógica documentada: (1) a oferta de estudante nos EUA **é** AI Pro; (2)
  Antigravity usa o plano Google AI da conta; (3) AI Pro dá o tier alto no Antigravity
  (blog 05/12/2025). Logo, para estudante-EUA, **sim, por transitividade**.
- Para quem recebeu **AI Plus**, sem benefício de tier Pro no Antigravity.

### 2.4 Reaproveitar o token OAuth do Antigravity no CLIProxyAPI? — SIM, suportado nativamente.

- CLIProxyAPI tem provider **Antigravity** de primeira classe: `cli-proxy-api
  --antigravity-login` (callback `localhost:51121`, `--no-browser` ok). Faz o próprio
  OAuth estilo Antigravity e grava o JSON em `~/.cli-proxy-api/`. Não precisa extrair
  nada do app instalado — é o mesmo fluxo.
- Precedente equivalente fora do CLIProxyAPI: `NoeFabris/opencode-antigravity-auth` —
  OAuth com conta pessoal (callback `51121`), refresh token em
  `~/.config/opencode/antigravity-accounts.json`, expõe `gemini-3-pro`, `gemini-3-flash`,
  `claude-sonnet`/`opus`, com **quota dupla** (pool Antigravity + pool Gemini CLI, com
  fallback).
- **Vantagem:** usa a cota do Antigravity (com AI Pro, refresh de 5h) em vez do teto
  rígido de 1.000–1.500/dia do Code Assist.
- **Desvantagem:** **mesmo risco de ban** — as suspensões relatadas (#1803, #1823)
  foram justamente de contas usando Antigravity + Gemini CLI via terceiros.
- Não existe modo que aceite um blob de credencial "colado" do app Antigravity; o
  suportado é o próprio `--antigravity-login`.

---

## 3. Recomendação

**Caminho mais viável para usar a cota de estudante como backend do harness:**

1. **Se a conta for Google AI Pro (EUA):** melhor custo/benefício é **CLIProxyAPI com
   provider Antigravity** (`--antigravity-login`) — aproveita o tier Pro (refresh a cada
   5h, cota generosa, `gemini-3-pro`). Segundo melhor: `--login` (Gemini CLI OAuth),
   1.500 req/dia + modelos Pro. Ambos saem em `http://127.0.0.1:8317/v1` sem mudança no
   núcleo.
2. **Se for Google AI Plus (fora dos EUA — provável caso do operador):** o plano quase
   não ajuda nesses caminhos. Usar `--login` (Gemini CLI OAuth) e contar com ~1.000
   req/dia, provavelmente só Flash pós-março/2026. Modelos Pro estáveis → só
   **Vertex / API key com billing** (pay-as-you-go), que não é "de graça".
3. **API key do AI Studio:** só como fallback pequeno (~250/dia, Flash). Não usa a cota
   de estudante.

**Primeiro passo prático:** confirmar se a oferta é AI Pro ou AI Plus
(`play.google.com/store/account/subscriptions`). Isso decide se algum caminho gratuito
vale a pena.

**Riscos (todos os caminhos OAuth via CLIProxyAPI):**
- **Ban permanente da conta Google inteira** por "login com software de terceiros" —
  documentado e recorrente (#1803, #1637, #1823; discussão #2239, 25/03/2026). Detecção
  intensificada em 2026.
- Cota diária não é removível em plano de assinatura; modelos Pro migraram para pago no
  tier grátis.
- Assinatura pode não ser reconhecida se a conta logada não for exatamente a do plano.

**Mitigações:** usar conta Google **secundária/descartável** para o OAuth (não a
principal com Gmail/Drive críticos); não rodar carga automatizada 24/7; manter fallback
(API key AI Studio, ou provider Claude/Codex do próprio CLIProxyAPI) para quando a conta
Gemini for bloqueada; acompanhar as issues do repo antes de escalar uso.

**Zero risco:** nenhuma opção acima é oficialmente permitida. O único uso 100% dentro
dos Termos é **Vertex AI / Gemini API key com billing** (pay-as-you-go) — que não
aproveita a cota de estudante.

---

## 4. Fontes (com data quando disponível)

**CLIProxyAPI**
- github.com/router-for-me/CLIProxyAPI (README, `config.example.yaml`) — ativo 2026
- github.com/router-for-me/cpa-plugin-gemini-cli
- help.router-for.me · router-for-me-cliproxyapi.mintlify.app/introduction
- deepwiki.com/router-for-me/CLIProxyAPI/4.2-gemini-and-vertex-endpoints
- blog.wenhaofree.com/en/posts/articles/cli-proxy-api-google-pro-guide/ (2026)
- github.com/router-for-me/CLIProxyAPI/discussions/2239 — "PSA: Google Tightens Gemini CLI Abuse Detection", 25/03/2026
- github.com/router-for-me/CLIProxyAPI/issues/1803, /1823, /1637 · discussions/1884

**Cotas Gemini CLI / API**
- geminicli.com/docs/resources/quota-and-pricing/ — 1.000 / 1.500 / 2.000 por dia
- github.com/google-gemini/gemini-cli/blob/main/docs/resources/quota-and-pricing.md
- ai.google.dev/gemini-api/docs/google-ai-plans — "AI Studio UI only"
- gemini.google/subscriptions/

**Oferta de estudante**
- blog.google/innovation-and-ai/products/gemini-app/student-offer-google-ai/
- gemini.google/students/
- felloai.com/how-to-claim-your-free-google-ai-pro-for-students/ — atualizado 21/08/2026 (AI Pro EUA vs AI Plus ~140 países; regiões excluídas)
- tomsguide.com/ai/gemini-ai-pro-is-free-for-students-for-one-year... (2026)

**Antigravity**
- antigravity.google/docs/plans/ · antigravity.google/pricing/ · antigravity.google/blog/changes-to-antigravity-plans
- blog.google/feed/new-antigravity-rate-limits-pro-ultra-subsribers/ — 05/12/2025
- support.google.com/gemini/thread/390473268 — assinatura não reconhecida no Antigravity/VS Code
- en.wikipedia.org/wiki/Google_Antigravity
- github.com/NoeFabris/opencode-antigravity-auth — OAuth Antigravity, quota dupla
- github.com/google-gemini/gemini-cli/discussions/20632 — "Addressing Antigravity Bans"
