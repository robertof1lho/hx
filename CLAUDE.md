# hx — instruções para o agente

Numa sessão nova, comece por **`hx wiki orient`** e **`docs/index.md`** (a wiki em `docs/`,
ADR-0019; a porta de entrada é `docs/concepts/visao-geral-e-por-onde-comecar.md`).
Este arquivo é só o operativo — o que fazer e o que não fazer.

## Worktree dedicado por padrão (ADR-0014)

Funcionalidade nova, port de fase (SPEC-000x) e execução de SDD rodam num
**worktree git dedicado**, criado do `main` atualizado, numa branch de feature.
O `main` só recebe merge, nunca commit direto de trabalho em andamento.

- Cria o worktree com `superpowers:using-git-worktrees` antes da primeira tarefa.
- Subagentes implementadores herdam o worktree do controlador — não criam o seu.
- Fecha com `superpowers:finishing-a-development-branch` (merge `--no-ff` →
  `git worktree remove` → `git branch -d`).
- **Sem worktree:** edição de um único doc/config, hotfix de uma linha, ou quando
  o operador disser explicitamente "trabalhe no lugar" nesta sessão.

## Convenções de código

- **T1 — zero dependência de runtime no núcleo.** Bun cobre TS, test runner,
  `Bun.spawn`, `fetch`, import de `.toml`. `ink`+`react` são a exceção (TUI).
- **T2 — TS estrito, sem `any`.** `noImplicitAny`, `noUncheckedIndexedAccess`.
- **T3 — comentários `// paridade:`** apontam para o Python congelado no tag
  `v0-python` (breadcrumbs históricos; `reference/` foi removido).
- **`bun run check`** antes de qualquer commit — `bun test && tsc --noEmit && biome check src test && bun src/cli.ts wiki lint`.
- ADRs são a autoridade; specs (`docs/spec/`) argumentam a partir deles.
- **Tarefa para agente** (prompt de subagente, `hx run`, `hx run --ui`): escreva no
  formato de `docs/templates/TAREFA.md` — critérios `| # | Critério | Como se verifica |`
  herdados da spec, escopo em positivo e critério de pronto.
- **Critérios de aceite de spec** sempre com a coluna `Como se verifica`.
- **Texto que vai para um modelo** (perfil em `.ai/agents/`, skill, `.ai/AGENTS.md`, string de
  prompt no código): em inglês, no formato de `.ai/PROMPTING.md`.

## Wiki de conhecimento (ADR-0019)

`docs/` é uma wiki mantida por agentes; esquema em `docs/WIKI.md`, procedimento na skill `wiki`.

- **Comece** por `hx wiki orient` e `docs/index.md`; procure antes de criar página.
- **Crie** com `hx wiki new <adr|spec|research|concept> "<título>"` e fontes com
  `hx wiki ingest`. Nunca edite `docs/index.md`, `docs/log.md` nem `docs/raw/` à mão.
- **Feche** com `hx wiki index` e `hx wiki lint` (erro reprova o `hx check`; aviso é fila).
- Substituir, não apagar: `Supersede:` na nova, `substituído por ID` na antiga.

## Proxy / chaves

- CLIProxy em `http://127.0.0.1:8317/v1`; chave via `$HX_PROXY_KEY` (`.env`, não
  versionado). O mesmo valor consta em `api-keys:` no `config.yaml` do proxy.
- Nunca ler nem versionar `.env` ou o `config.yaml` do proxy em prompt/commit.
