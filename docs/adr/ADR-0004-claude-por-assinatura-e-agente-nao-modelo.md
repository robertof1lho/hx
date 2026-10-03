# ADR-0004: Claude por assinatura é um agente, não um modelo

- **Status:** substituído por ADR-0013 (a premissa "a assinatura não expõe completions" deixou de valer; o CLIProxy do ADR-0010 expõe Claude como modelo)
- **Data:** 2026-08-30

## Contexto

Temos duas fontes de capacidade com naturezas diferentes:

1. **Modelos open-weights via API** (GLM, DeepSeek, MiniMax, Qwen) — completions cruas
   com tool calling, pagas por token. Encaixam no nosso `AgentLoop`.
2. **Assinatura Claude** — não expõe um endpoint de completion para uso próprio.
   A doc oficial é explícita: em `--bare`, o Claude Code nunca lê credenciais OAuth nem
   o keychain e exige `ANTHROPIC_API_KEY`. Bare mode não usa o login da assinatura.
   Extrair token OAuth para alimentar o LiteLLM não é caminho suportado.

O caminho sancionado para a assinatura é `claude -p` (Agent SDK via CLI), sem `--bare`.
Mas `claude -p` **não é um modelo**: é um agente completo, com o próprio loop, as
próprias ferramentas e o próprio gerenciamento de contexto. Você entrega uma tarefa e
recebe um resultado.

Estado de faturamento (verificado em 30/08/2026): a Anthropic anunciou em 14/05/2026 que
uso programático migraria para um crédito mensal separado, e **pausou a mudança em
15/06/2026**. O artigo 15036540 da Central de Ajuda segue exibindo o aviso de pausa: por
ora, Agent SDK, `claude -p` e apps de terceiros continuam consumindo os limites da
assinatura. É uma pausa, não uma decisão final.

## Decisão

O perfil de agente ganha o campo `runtime`, com três valores:

| `runtime` | Executor | Loop | Ferramentas | Recurso escasso |
|---|---|---|---|---|
| `model` | `AgentLoop` (nosso) | nosso | nossas, com *least privilege* | dólar (`max_usd`) |
| `claude_agent` | `claude -p` | do Claude Code | do Claude Code (`--allowedTools`) | **cota** (`max_subscription_calls`) |
| `claude_api` | `claude -p` + `ANTHROPIC_API_KEY` | do Claude Code | do Claude Code | dólar |

Consequências no orçamento: sobre assinatura **não existe cobrança por token**, então
`total_cost_usd` do `--output-format json` é registrado como `usd_equivalent` (referência
de grandeza) e **não** entra em `max_usd`. O teto que vale ali é `max_subscription_calls`,
porque a cota é compartilhada com o seu Claude Code interativo: estourar o orçamento do
harness significa ficar sem Claude Code para trabalhar.

## Alternativas consideradas

| Opção | Prós | Contras | Por que não |
|---|---|---|---|
| Token OAuth no LiteLLM | Claude como modelo no nosso loop | não é caminho suportado; quebra a qualquer atualização | descartada |
| Só API key para Claude | previsível, sem cota | paga o que a assinatura já cobre | vira `claude_api`, não default |
| Só open-weights | mais barato | perde o revisor mais forte | perfil por papel resolve |
| `runtime` no perfil | troca é 1 linha de markdown | duas semânticas de orçamento no código | **escolhida** |

## Consequências

**Fácil:** trocar qualquer papel entre assinatura e API editando uma linha de frontmatter.
Se a Anthropic retomar a mudança de faturamento, `runtime: claude_agent` → `claude_api`
e a economia do harness continua funcionando (Reversibility).

**Difícil:** perfis `claude_agent` não respeitam nosso `ToolRegistry` — as ferramentas são
as do Claude Code, controladas por `--allowedTools`. Duas superfícies de permissão para
manter. Aceito: em troca vem o context management do Claude Code de graça.

**Cuidado operacional:** cada `claude -p` pode consumir centenas de milhares de tokens da
cota. `max_subscription_calls = 3` é deliberadamente mesquinho.
