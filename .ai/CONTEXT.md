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

## Cota vs. dólar
Dois orçamentos com naturezas diferentes: `max_usd` (caminho LiteLLM, você paga por
token) e `max_subscription_calls` (caminho `claude -p` sobre assinatura, você gasta
cota compartilhada com o Claude Code interativo). Ver ADR-0004.
