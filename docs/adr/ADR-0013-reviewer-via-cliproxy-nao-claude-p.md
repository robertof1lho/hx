# ADR-0013: Reviewer via CLIProxy (Claude como modelo), não `claude -p`

- **Status:** aceito
- **Data:** 2026-08-31
- **Supersede:** ADR-0004 — a decisão de que o `reviewer` roda em `runtime:
  claude_agent`. O ADR-0004 fica registrado como histórico — a premissa dele ("a
  assinatura não expõe completions") deixou de valer.
- **Emenda:** ADR-0010 — a ressalva de que "para julgamento, `claude -p` ganha". O
  ADR-0010 segue vigente quanto à escolha do CLIProxy.
- **Nota (2026-10-08):** o invariante cross-family passa a valer também no fallback de modelo:
  ver [ADR-0030](ADR-0030-juizes-nunca-caem-na-familia-do-implementador.md)
  (`avoid_family: implementer`).

## Contexto

O ADR-0004 nasceu de um fato que era verdadeiro em ago/2026: a assinatura Claude não
expunha um endpoint de completion para uso próprio, então Claude só entrava no harness
como **agente inteiro** via `claude -p`. O `reviewer` foi o único papel que ficou
nesse runtime.

O CLIProxy (ADR-0010) mudou o fato: `-claude-login` autentica a assinatura e o proxy
passa a expor `claude-sonnet-5`, `claude-opus-*` etc. como modelos OpenAI-compatible
em `localhost:8317`. A spike de validação (2026-08-31) confirmou tool calling e
`usage` bem-formados para os modelos `gpt-*`; os `claude-*` entram pela mesma tradução.

Dois fatos operacionais empurraram a decisão:

1. **O `claude` local (Claude Code) bate limite mensal.** `claude -p` compartilha essa
   janela. Numa sessão de trabalho real, o reviewer via `claude -p` some junto com o
   seu Claude Code interativo. O proxy usa a mesma cota de assinatura, mas o harness
   agora a contabiliza por completion (ADR-0010), o que dá visibilidade — e o teto
   `max_subscription_calls[claude]` protege sem depender do binário `claude`.
2. **Um caminho de código só.** Com o reviewer em `runtime: model`, todo papel passa
   pelo `AgentLoop` + `LLMClient`. `ClaudeAgentRunner`/`ApiClaudeRunner` deixam de ter
   uso por padrão.

## Decisão

`.ai/agents/reviewer.md` passa de `runtime: claude_agent` para `model:
claude-sonnet-5`, com as **nossas** ferramentas (`read_file`, `grep`, `find_files`,
`run_command`) no lugar das do Claude Code (`Read`, `Glob`, `Bash(...)`). O
`run_command` já tem `git diff`/`git log` na allowlist. `eager_skills:
revisao-dois-eixos` continua — agora opcional (o runtime `model` tem `skill_open`),
mas mantido porque o reviewer sempre a usa.

**Cross-family continua satisfeito:** `main = gpt-5.5` (família OpenAI) + `reviewer =
claude-sonnet-5` (família Anthropic). O viés de auto-preferência não se aplica.

**`ClaudeAgentRunner` e `ApiClaudeRunner` ficam no código** para quem quiser
`runtime: claude_agent` explicitamente (context management do Claude Code de graça,
ferramentas maduras). Não são mais o default de nenhum perfil. Se voltarem a ser
usados, considerar um teto de cota separado e bem menor — cada `claude -p` é uma
invocação inteira, não uma completion.

## Alternativas consideradas

| Opção | Prós | Contras | Por que não |
|---|---|---|---|
| Manter `reviewer` em `claude -p` (ADR-0004) | ferramentas + compactação do Claude Code de graça | depende do binário `claude` e da janela compartilhada com o Claude Code interativo; segunda superfície de permissão | os dois fatos operacionais acima |
| Reviewer em modelo `gpt-*` (sem Claude) | zero risco de conta Anthropic | perde o revisor cross-family mais forte; `gpt` revisando `gpt` reintroduz auto-preferência | cross-family é invariante do projeto |
| Reviewer em `claude-opus-*` via proxy | julgamento mais forte | consome cota de assinatura muito mais rápido | `sonnet-5` é suficiente para revisão; escalar é uma linha de frontmatter |

## Consequências

**Fácil:** trocar o modelo do reviewer é uma linha; o caminho de código é o mesmo de
todos os outros papéis; nada depende do binário `claude` estar instalado ou dentro da
cota.

**Difícil:** o reviewer perde o context management automático do Claude Code — se uma
revisão de diff gigante estourar contexto, cai na compactação do ADR-0007 como
qualquer outro loop (aceitável; revisão raramente é longa).

**Risco assumido:** todo o tráfego de modelo agora passa pelo CLIProxy — um projeto
de terceiros sobre fluxos OAuth não-oficiais. O plano B continua sendo `runtime:
claude_api` (ANTHROPIC_API_KEY, fatura em dólar) se o OAuth do proxy quebrar.

## Ajuste de calibração incluído nesta mudança

A validação de 2026-08-31 mostrou que `max_subscription_calls = { codex = 3, ... }`
— herdado da era `claude -p`, onde `3` significava "3 invocações de agente inteiro" —
faz uma tarefa normal parar na 3ª completion. Corrigido para a escala de
`max_llm_calls` (proteção-contra-runaway, não teto "mesquinho"): `{ codex = 300,
claude = 150, gemini = 300 }` no `[budget]`, proporcionalmente maior no
`[budget_agentic]`. Comentário do `config.toml` reescrito.
