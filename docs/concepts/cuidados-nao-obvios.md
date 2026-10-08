---
title: Cuidados não óbvios
type: concept
status: vigente
updated: 2026-10-06
confidence: medium
summary: Armadilhas que o código não deixa óbvias — hooks com privilégio total, opt-out do sandbox, orçamentos, custo de assinatura, id do Langfuse, .hx/ versionado, eval e proxy — e o porquê de cada uma.
sources: docs/adr/ADR-0008-hooks-interceptivos.md, docs/adr/ADR-0009-abstracao-de-operacoes.md, docs/adr/ADR-0006-modo-agentic-orquestrador-e-o-modelo.md, docs/adr/ADR-0011-observabilidade-via-langfuse.md, docs/adr/ADR-0016-workers-com-capacidades-declarativas.md, docs/adr/ADR-0018-hx-como-executavel-portatil.md, docs/spec/SPEC-0013-veracidade-medicao-e-robustez.md, test/kernel/runners.test.ts, src/config/index.ts, src/permissions/paths.ts
---

# Cuidados não óbvios

O que morde quem lê só o código. Herdado do antigo `HANDOFF.md` e conferido em
2026-10-06; cada item diz o porquê, o mecanismo está no arquivo citado.

## Segurança

- **Hooks executam código arbitrário** (`.ai/hooks/*.ts`) com o privilégio total do
  processo do hx. Apontar o harness para um repositório não confiável multiplica o risco.
  `[hooks].enabled = false` desliga tudo (ADR-0008).
- **`.hx/config.toml` e `.hx/workers.toml` não são caminhos protegidos** (2026-10-06). Os
  padrões de `src/permissions/paths.ts` cobrem o `config.toml` da raiz e `.ai/*.toml`, não
  `.hx/`; desde que a config deste repo foi para `.hx/` (como em todo projeto do
  `hx init`), um agente pode editar a própria config sem o hook `protected_paths` negar.
  Pendente: incluir `.hx/*.toml` nos padrões.
- **`backend = "local"` desliga o sandbox do orquestrador.** É opt-out consciente (o report
  avisa `unsandboxed_run`); testes e projetos que precisam de rede nos portões o declaram,
  como o `.hx/config.toml` deste repositório (ADR-0009, Q31).
- **`ContainerOperations` não é isolamento forte:** kernel compartilhado (ADR-0009).
- **AGENTS.md hierárquico** (Q37): entram o .ai/AGENTS.md (legado; neste repo o canônico é o `AGENTS.md` da raiz desde 2026-10-06) e os `AGENTS.md` da raiz até o
  cwd, com teto de 32 KiB (`INSTRUCTIONS_MAX_BYTES` em `src/config/index.ts`); acima dele perde-se
  o mais **geral**, nunca o mais específico, e um symlink que sai da raiz é ignorado
  (`instructions_skipped`).

## Orçamento e custo

- **`[budget_agentic]` é rede de segurança, não governança.** No `--agentic` o `manager`
  decide sozinho quando validar, revisar e commitar; o orçamento só impede runaway. Desde
  a Q52 ele vale para o run agêntico inteiro (gerente e filhos) e o `[budget]` não entra
  nele (ADR-0006).
- **Tetos rígidos de gasto estão desligados** no `.hx/config.toml` (`max_usd = 0` etc.); a
  proteção ativa é o aviso suave `warn_usd`/`warn_tokens`, que emite `budget_warning` e
  segue.
- **`total_cost_usd` de `claude -p` não é fatura na assinatura:** é estimativa, guardada em
  `spend.usdEquivalent`, fora do `maxUsd`.
- **Nunca `--bare` no caminho da assinatura:** ignora o login OAuth e vira cobrança
  silenciosa por API key. Coberto em `test/kernel/runners.test.ts`.

## Observabilidade

- **O id do trace no Langfuse não é o runId:** é `langfuseTraceId(runId)` (sha256 → 32
  hex, `src/kernel/llm.ts`). O runId cru está nos metadados e no header `X-Hx-Run-Id`
  (emenda de 2026-10-01 ao ADR-0011). O export está desligado desde 2026-10-05.

## Projeto e distribuição

- **`.hx/config.toml` e `.hx/workers.toml` são versionados de propósito.** Não ponha `.hx/`
  inteiro no `.gitignore`: a política de workers precisa ser auditável no repositório
  (ADR-0016); só `.hx/bin/`, `.hx/lib/`, `.hx/VERSION` e o diretório de runs do `.ai` são ignorados
  (ADR-0018).
- **Repositório privado:** `hx init`/`upgrade` exigem `GITHUB_TOKEN` (ex.: `gh auth
  token`), e `/releases/latest` ignora prerelease; com só a rc publicada, use
  `--version v0.1.0-rc1`.

## Eval e proxy

- **`--baseline` do `hx eval` é o arquivo de SAÍDA:** apontá-lo para um baseline
  versionado o sobrescreve.
- **Sandbox da ferramenta Bash do Claude Code:** recusa conexão do `bun` ao proxy em
  loopback (o `curl` passa); rode o eval fora dele. Observado durante a Q59 (2026-10-05) e
  não reproduzido nesta revisão.
- **Precedência de config** (o último vence): `~/.hx/config.toml` < `.hx/config.toml` <
  `config.toml` da raiz; skills piso embutido < `.hx/lib/skills` < `~/.hx/skills` < `.ai/skills`; perfis piso
  embutido < `.hx/lib/agents` < `~/.hx/lib/agents` < `.ai/agents` < `.agents/` (ADR-0018,
  Fase 8c; o piso embutido é da Q63 e garante os perfis e skills padrão em todo projeto).
- **`.ai/` de um projeto iniciado é cópia do hx, não link** (ADR-0036): trocar o binário não muda
  os perfis e skills que o projeto já tem; rode `hx upgrade` para atualizar os intocados. Um
  arquivo editado nunca é sobrescrito sem `--force`: procure os `*.hx-new` que o upgrade deixa
  ao lado e mescle à mão. Apagar o manifesto `.hx-manifest.json` de `.ai/` faz todo arquivo diferente do hx
  contar como editado.
- **CLIProxy:** `503 auth_unavailable` pede refazer o login do provedor no proxy; o
  catálogo do proxy pode ficar sem um modelo se o refresh falhar no boot, e o hx então o
  tira da cadeia por 15 min (Q54). Nunca leia nem versione `.env` ou o `config.yaml` do
  proxy.
