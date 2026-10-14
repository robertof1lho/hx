# RESEARCH-0001 — Using the student Gemini quota as a model backend

- **Status:** done
- **Date:** 2026-09-01
- **Question:** can the harness loop (via CLIProxyAPI, ADR-0010) be fed with
  a Google student account ("Edu"), without depending on Antigravity? And can that same account
  be used *inside* Antigravity, which would solve it by another path?
- **Method:** web research (subagent, ~34 sources), 2026-09-01. Google's model names, quotas
  and policies changed several times between Nov/2025 and Mar/2026 — the numbers
  here are the most recent ones found; **reconfirm before acting**.

---

## 0. A warning that runs through everything: the student offer is not uniform

The "free Google AI for students" promotion delivers different plans by region:

| Region | Plan granted (12 months) | Equivalence |
|---|---|---|
| **US** | **Google AI Pro** | US$ 19.99/month plan — "4x usage limits", 2 TB+ |
| **~140 other countries** (Brazil included) | **Google AI Plus** | lower plan — "2x usage limits", ~400 GB |
| Bolivia, Albania, Canada, Hong Kong, Macau, Tunisia | not eligible | — |

The **"Edu"** badge on the account only indicates the *promotion*, not the tier. Antigravity and Gemini CLI
treat **AI Pro** and **AI Plus** differently — that is why several answers below
are **DEPENDS (on the offer's country)**.

**The operator's situation (2026-09-01):** only the "Edu" badge is visible; the tier has not been
confirmed. Indirect signals (language, region) point to **AI Plus**. Confirm at
`play.google.com/store/account/subscriptions` or `one.google.com` (the amount of
storage gives it away: 15 GB = no plan; 400 GB–1 TB = AI Plus; 2 TB+ = AI Pro).

---

## 1. CLIProxyAPI + student Gemini account

### 1.1 Gemini authentication modes that CLIProxyAPI supports

| Mode | What it is | Login | Config (`config.yaml`) | Credential in `~/.cli-proxy-api/` |
|---|---|---|---|---|
| **Gemini CLI OAuth** (Code Assist) | Same OAuth flow as the official `gemini`. Reuses the quota tied to the **Google account** (Code Assist Individual, or AI Pro/Ultra if the account subscribes). | `cli-proxy-api --login` (callback `localhost:8085`); `--login --no-browser` for headless; `--login --project_id <ID>` to pin a GCP project. New plugin: `--geminicli-login`. | No key required. `oauth-model-alias.aistudio` / `.vertex` to rename models. | `gemini-cli` type JSON (multiple `project_ids` become "virtual auths"). |
| **Google AI Studio API key** | An `AIza...` key from aistudio.google.com. Direct call to `generativelanguage.googleapis.com`. | No OAuth — paste the key into the config. | `generative-language-api-key: [ ... ]` or the new `gemini-api-key:` block (`api-key`, `weight`, `base-url`, `models`). | None (key in the config). |
| **Vertex AI** | GCP project with billing/IAM. Service-account JSON (OAuth2) or Vertex API key. | No `--login`; point to the JSON / `GOOGLE_APPLICATION_CREDENTIALS`. | `vertex-api-key:` or service account + `project_id` + `location`. | Service account JSON (you provide it). |
| **Antigravity OAuth** | The Antigravity IDE's OAuth. Gives `gemini-3-pro`/`-flash` and Claude under the Antigravity quota tied to the account's Google AI plan. | `cli-proxy-api --antigravity-login` (callback `localhost:51121`); `--no-browser` available. | — | Antigravity auth JSON. |

All of them write to `auth-dir` (default `~/.cli-proxy-api`). You can log in **several accounts**
of the same provider → round-robin / failover. The harness core keeps speaking
OpenAI-compatible at `http://127.0.0.1:8317/v1`; CLIProxyAPI translates.

### 1.2 Which mode does the student account authenticate in?

**a) Gemini CLI OAuth — YES. It is the only path in which the student plan is "worth" something.**

- The official `gemini` does OAuth with **any Google account**. Without a subscription → the
  **Code Assist Individual** tier: ~1,000 req/day, ~60/min.
- If the account has a subscription, Code Assist onboarding detects it and raises the cap:

  | Account plan | Requests/day |
  |---|---|
  | Code Assist Individual (free) | 1,000 |
  | Google AI Pro | 1,500 |
  | Google AI Ultra | 2,000 |

- **Change of 25/03/2026** (discussion #2239, "Google Tightens Gemini CLI Abuse
  Detection"): on the **free tier**, the **Pro** models (`gemini-2.5-pro` / `gemini-3-pro`)
  started requiring a paid plan; a free account only gets **Flash**. Having student AI Pro
  is exactly what reopens the Pro models through OAuth.
- CLIProxyAPI **reuses that flow** — the quota/tier received is whatever Google
  associates with the account.
  - **US student (AI Pro)** → 1,500/day + Pro models through the proxy.
  - **International student (AI Plus)** → **DEPENDS**: no documentation that AI
    Plus raises the Code Assist cap; it probably stays at 1,000/day (Individual tier).
    No source confirms a bump for AI Plus.

**b) Google AI Studio API key — YES, one can be generated; but the free tier is THE SAME for everyone.**

- Any account generates a free key. The Gemini API free tier **does not depend on the plan**.
- Official "Google AI plans" doc: *"AI Studio UI only: Google AI plan benefits apply
  only within the Google AI Studio web interface. Direct use of the Gemini API (API
  keys / external apps) is billed and managed separately."*
- Recent free-tier limits via key: on the order of **~250 req/day**, **Flash only** (Pro
  via key requires billing). Worse than the OAuth path.
- **It does not take advantage of the student quota.** It serves as a small fallback.

**c) Does the AI Pro/Advanced subscription give programmatic (API) access? — NO.**

- AI Pro / Ultra are **consumer product** subscriptions (Gemini app, Gemini in
  Gmail/Docs, NotebookLM, AI Studio **web**). None includes API access or raises the
  Gemini API tier.
- The only "programmatic use" the subscription affects is **indirect**: through the
  Code Assist/Gemini CLI OAuth (item a) — which technically is not the "Gemini API", but the
  Code Assist backend. That is the loophole CLIProxyAPI exploits (and the one Google
  is hunting down — see 1.4).

### 1.3 Step by step (recommended path: Gemini CLI OAuth)

**1. Minimal config** (`~/.cli-proxy-api/config.yaml`):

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

**2. OAuth login with the student account:**

```bash
# máquina com navegador:
cli-proxy-api --login

# servidor headless / WSL:
cli-proxy-api --login --no-browser        # imprime URL p/ colar no navegador

# fixar projeto GCP (se houver um com billing):
cli-proxy-api --login --project_id SEU_PROJECT_ID
```

At project selection: **if you have AI Pro, choose the project tied to the subscription;
avoid the automatic `gen-lang-client-*` ones**, which stay stuck on the restricted tier. The token
becomes JSON in `~/.cli-proxy-api/`. You can run `--login` several times with different
accounts for load balancing.

**3. Start and test:**

```bash
cli-proxy-api                              # 127.0.0.1:8317

curl http://127.0.0.1:8317/v1/models \
  -H "Authorization: Bearer chave-interna-do-harness"

curl http://127.0.0.1:8317/v1/chat/completions \
  -H "Authorization: Bearer chave-interna-do-harness" \
  -H "Content-Type: application/json" \
  -d '{"model":"gemini-2.5-pro","messages":[{"role":"user","content":"ping"}]}'
```

**Models typically available through OAuth** (confirm with `/v1/models`):
`gemini-2.5-pro`, `gemini-2.5-flash`, `gemini-2.0-flash`; in recent builds
`gemini-3-pro` / `gemini-3-flash` (EXPERIMENTAL channel that the plugin enables). Free account
after 25/03/2026 → expect only the `*-flash` ones.

**Wiring in the harness:** `config.toml` already points `[llm].base_url` at the proxy and reads
`HX_PROXY_KEY`. A Gemini model goes in via `[models]` (e.g. `main = "gemini-2.5-pro"`)
and the quota matches `"gemini-*" = "gemini"` in `[quota]` (already exists). See ADR-0010.

### 1.4 Limits and ToS/ban risk

**Rate limits / quota**
- Free Individual OAuth: **1,000 req/day**, ~60/min.
- OAuth + AI Pro: **1,500/day**. + Ultra: **2,000/day**. AI Plus: no confirmation of an increase.
- The daily quota **does not go away** on a subscription plan — only pay-as-you-go (Vertex / key with
  billing) escapes per-request counting.
- Free AI Studio API key: ~250/day, Flash.
- After 25/03/2026: Pro models require a paid plan on the free OAuth path.

**ToS / ban risk — REAL and documented (HIGH).** Mark as **not recommended if the
account is important:**
- Issue #1803 ("Account Suspended After Using Gemini CLI + Antigravity"): **permanent**
  suspension; Google's reason = *"logging in using third-party software"*, even
  without aggressive automation. It hit Gemini CLI, Antigravity and Code Assist together.
- Issue #1823 / discussion #1884: **appeal** form for "ToS suspension for
  Antigravity, Gemini CLI, and Gemini Code Assist" — high enough volume to
  become a pinned topic.
- Issue #1637: "Google blocked my 3 email id at once".
- Discussion #2239 (25/03/2026): Google tightened **abuse detection**, with an explicit focus
  on *"third-party OAuth misuse"*; the community's own recommendation was to *remove the
  Gemini CLI provider to avoid getting banned*.
- The risk falls on the **whole Google account** (Gmail, Drive), not just the AI quota.
- The AI Studio API key is a bit less risky (a "real" API channel), but it has
  ToS on automated use and a small free tier.

---

## 2. Student account INSIDE Antigravity

### 2.1 Does Antigravity accept a personal Google account and use the account's plan? — YES.

- Antigravity (Google's IDE/agent, ~Nov/2025, free public preview, Win/mac/Linux)
  logs in with an **ordinary personal Google account**.
- **It has no subscription of its own.** The Plans doc says it uses the account's Google AI
  plans: Free / AI Plus / AI Pro / AI Ultra (5x / 20x) / organizational route via GCP.
- Free tier: Gemini 3 Pro, Gemini 3 Flash, and (in varying windows) Claude models,
  unlimited tab completions, Agent Manager, Browser.

### 2.2 Logging in with the student account, does it get AI Pro limits? — DEPENDS on the country.

- **Google blog, 05/12/2025** ("Pro and Ultra subscribers now have higher rate
  limits for Google Antigravity"): **Pro and Ultra** subscribers get the highest
  limits, with **quotas that renew every 5 hours**. The free plan moved to a larger
  **weekly** cap.
- Antigravity's Plans doc:

  | Plan | Quota in Antigravity |
  |---|---|
  | Google AI Ultra | maximum; refresh every 5h + high weekly cap; third-party models |
  | Google AI Pro | high; refresh every 5h up to the weekly cap |
  | Others (Free and, by the wording, **AI Plus**) | "meaningful quota, refreshed weekly" — weekly cap only, no 5h refresh |

- Therefore:
  - **US student (= AI Pro)** → **YES**: on logging into Antigravity with that account,
    it gets the Pro tier automatically (Antigravity reads the subscription tied to the account).
  - **International student (= AI Plus)** → does **NOT** get the Pro tier; it stays in the
    weekly quota band, above Free but without the 5h benefit.
- Caveat: there is a report on the official forum of a paid subscription not recognized in
  Antigravity/VS Code — usually it is a logged-in account different from the one with the plan, or
  slow propagation. Confirm that it is the **same** account in Antigravity and in the Gemini app.

### 2.3 Documentation that the student offer covers Antigravity? — DEPENDS / indirect.

- There is no Google page saying this literally.
- Documented logical chain: (1) the student offer in the US **is** AI Pro; (2)
  Antigravity uses the account's Google AI plan; (3) AI Pro gives the high tier in Antigravity
  (blog 05/12/2025). Hence, for a US student, **yes, by transitivity**.
- For whoever received **AI Plus**, no Pro tier benefit in Antigravity.

### 2.4 Reuse the Antigravity OAuth token in CLIProxyAPI? — YES, supported natively.

- CLIProxyAPI has a first-class **Antigravity** provider: `cli-proxy-api
  --antigravity-login` (callback `localhost:51121`, `--no-browser` ok). It does its own
  Antigravity-style OAuth and writes the JSON to `~/.cli-proxy-api/`. There is no need to extract
  anything from the installed app — it is the same flow.
- Equivalent precedent outside CLIProxyAPI: `NoeFabris/opencode-antigravity-auth` —
  OAuth with a personal account (callback `51121`), refresh token in
  `~/.config/opencode/antigravity-accounts.json`, exposes `gemini-3-pro`, `gemini-3-flash`,
  `claude-sonnet`/`opus`, with a **double quota** (Antigravity pool + Gemini CLI pool, with
  fallback).
- **Advantage:** uses the Antigravity quota (with AI Pro, 5h refresh) instead of Code Assist's
  hard cap of 1,000–1,500/day.
- **Disadvantage:** **the same ban risk** — the reported suspensions (#1803, #1823)
  were precisely of accounts using Antigravity + Gemini CLI through third parties.
- There is no mode that accepts a credential blob "pasted" from the Antigravity app; what is
  supported is `--antigravity-login` itself.

---

## 3. Recommendation

**The most viable path to use the student quota as the harness backend:**

1. **If the account is Google AI Pro (US):** the best cost/benefit is **CLIProxyAPI with the
   Antigravity provider** (`--antigravity-login`) — it takes advantage of the Pro tier (refresh every
   5h, generous quota, `gemini-3-pro`). Second best: `--login` (Gemini CLI OAuth),
   1,500 req/day + Pro models. Both come out at `http://127.0.0.1:8317/v1` with no change to the
   core.
2. **If it is Google AI Plus (outside the US — the operator's likely case):** the plan barely
   helps on these paths. Use `--login` (Gemini CLI OAuth) and count on ~1,000
   req/day, probably Flash only after March/2026. Stable Pro models → only
   **Vertex / API key with billing** (pay-as-you-go), which is not "free".
3. **AI Studio API key:** only as a small fallback (~250/day, Flash). It does not use the student
   quota.

**Practical first step:** confirm whether the offer is AI Pro or AI Plus
(`play.google.com/store/account/subscriptions`). That decides whether any free path
is worth it.

**Risks (all OAuth paths via CLIProxyAPI):**
- **Permanent ban of the whole Google account** for "login with third-party software" —
  documented and recurring (#1803, #1637, #1823; discussion #2239, 25/03/2026). Detection
  intensified in 2026.
- The daily quota cannot be removed on a subscription plan; Pro models moved to paid on the
  free tier.
- The subscription may not be recognized if the logged-in account is not exactly the one with the plan.

**Mitigations:** use a **secondary/disposable** Google account for the OAuth (not the
main one with critical Gmail/Drive); do not run automated load 24/7; keep a fallback
(AI Studio API key, or CLIProxyAPI's own Claude/Codex provider) for when the Gemini
account gets blocked; follow the repo's issues before scaling up usage.

**Zero risk:** none of the options above is officially allowed. The only use 100% within
the Terms is **Vertex AI / Gemini API key with billing** (pay-as-you-go) — which does not
take advantage of the student quota.

---

## 4. Sources (with date when available)

**CLIProxyAPI**
- github.com/router-for-me/CLIProxyAPI (README, `config.example.yaml`) — active 2026
- github.com/router-for-me/cpa-plugin-gemini-cli
- help.router-for.me · router-for-me-cliproxyapi.mintlify.app/introduction
- deepwiki.com/router-for-me/CLIProxyAPI/4.2-gemini-and-vertex-endpoints
- blog.wenhaofree.com/en/posts/articles/cli-proxy-api-google-pro-guide/ (2026)
- github.com/router-for-me/CLIProxyAPI/discussions/2239 — "PSA: Google Tightens Gemini CLI Abuse Detection", 25/03/2026
- github.com/router-for-me/CLIProxyAPI/issues/1803, /1823, /1637 · discussions/1884

**Gemini CLI / API quotas**
- geminicli.com/docs/resources/quota-and-pricing/ — 1,000 / 1,500 / 2,000 per day
- github.com/google-gemini/gemini-cli/blob/main/docs/resources/quota-and-pricing.md
- ai.google.dev/gemini-api/docs/google-ai-plans — "AI Studio UI only"
- gemini.google/subscriptions/

**Student offer**
- blog.google/innovation-and-ai/products/gemini-app/student-offer-google-ai/
- gemini.google/students/
- felloai.com/how-to-claim-your-free-google-ai-pro-for-students/ — updated 21/08/2026 (AI Pro US vs AI Plus ~140 countries; excluded regions)
- tomsguide.com/ai/gemini-ai-pro-is-free-for-students-for-one-year... (2026)

**Antigravity**
- antigravity.google/docs/plans/ · antigravity.google/pricing/ · antigravity.google/blog/changes-to-antigravity-plans
- blog.google/feed/new-antigravity-rate-limits-pro-ultra-subsribers/ — 05/12/2025
- support.google.com/gemini/thread/390473268 — subscription not recognized in Antigravity/VS Code
- en.wikipedia.org/wiki/Google_Antigravity
- github.com/NoeFabris/opencode-antigravity-auth — Antigravity OAuth, double quota
- github.com/google-gemini/gemini-cli/discussions/20632 — "Addressing Antigravity Bans"
