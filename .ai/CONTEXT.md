# Vocabulário do projeto `hx`

> Mantido pela skill `modelo-de-dominio`. Curto e específico deste repositório.

## Perfil
Arquivo `.md` com frontmatter em `.ai/agents/` que declara um papel de agente:
`model`, `tools`, `runtime`, `eager_skills`. Não é uma classe Python.

## Runtime
Como um perfil é executado: `model` (nosso `AgentLoop`, pago por token) ou
`claude_agent`/`claude_api` (`claude -p`, o Claude Code faz o loop). Ver ADR-0004.

## Skill eager vs. skill lazy
Eager: corpo concatenado ao system prompt na construção do perfil (`eager_skills` no
frontmatter) — necessário para `runtime=claude_agent`, que não tem o tool `skill_open`.
Lazy: só o nome+descrição entra no catálogo; o corpo é lido sob demanda via
`skill_open`. Ver ADR-0002 e ADR-0005.

## Wiki
`docs/` tratado como base de conhecimento compilada e mantida por agentes (padrão "LLM
wiki"): fontes brutas imutáveis em `docs/raw/`, páginas compiladas, e o esquema
`docs/WIKI.md`. Não é uma pasta de anotações soltas: tem índice e log gerados e um lint
determinístico (`hx wiki lint`). Ver ADR-0019.

## Fonte bruta
Texto de origem externa gravado por `hx wiki ingest` em `docs/raw/` com `sha256`. Nunca é
editado; correção vai na página compilada que o cita.

## Curador
O perfil `curator` (`.ai/agents/curator.md`) é o prompt do agente que mantém `docs/`. No
workflow `spec` ele roda como o worker `wiki-curator` (`.ai/workers.toml`, e `.hx/workers.toml`
nos projetos novos do `hx init`): `write_paths = ["docs/**"]`, sem `run_command`, sem rede,
skill `wiki`. Não é o "único escritor": o enforcement é o gate `escopo-docs` do workflow, que
reprova a run se algo fora de `docs/` mudou desde o início. Outros perfis propõem; o curador
grava em `docs/`. O gate humano continua sendo a revisão do PR.

## Cota vs. dólar
Dois orçamentos com naturezas diferentes: `max_usd` (caminho LiteLLM, você paga por
token) e `max_subscription_calls` (caminho `claude -p` sobre assinatura, você gasta
cota compartilhada com o Claude Code interativo). Ver ADR-0004.
