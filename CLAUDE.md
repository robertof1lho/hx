@AGENTS.md

# hx — regras do operador (Claude Code)

As instruções do projeto estão no `AGENTS.md` importado acima (o mesmo que os runs do hx e
outras ferramentas leem). Aqui fica só o que vale para quem opera o repositório.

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

## Planejamento por design antes de algo novo

Antes de implementar algo novo (funcionalidade, comando, tela, workflow, regra de negócio),
ofereça ao operador o planejamento por design (skill `hx-planning-by-design`): rodadas socráticas
de perguntas que fecham escopo, decisões e critérios e terminam no brief do run do hx. Sem oferta
para bug com reprodução clara, ajuste de uma linha ou de um único doc/config, ou tarefa que já
tem spec.

## Antes de commitar

`bun run check` (`bun test && tsc --noEmit && biome check src test .ai/hooks && hx wiki lint`, mais
`check:observatorio`: `bun test` e typecheck de `observatorio/`; o `go test` da TUI fica fora).

## Proxy / chaves

- CLIProxy em `http://127.0.0.1:8317/v1`; chave via `$HX_PROXY_KEY` (`.env`, não
  versionado). O mesmo valor consta em `api-keys:` no `config.yaml` do proxy.
- Nunca ler nem versionar `.env` ou o `config.yaml` do proxy em prompt/commit.
