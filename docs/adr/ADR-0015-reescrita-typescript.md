# ADR-0015: Reescrita em TypeScript (runtime Bun)

- **Status:** aceito — concluído em 2026-09-05 (SPEC-0005..0009 implementadas)
- **Data:** 2026-09-02

## Contexto
O `hx` provou o design em 13 ADRs e 4 specs, mas nunca rodou uma tarefa real de
ponta a ponta. A aposta é de ecossistema: TS/Node é onde vivem Claude Code, Codex
CLI, o SDK da Anthropic, o Ink. Brainstorm de 2026-09-02 escolheu corte limpo,
port em fases, runtime Bun, pacote único.

## Decisão
Reescrita completa em TS sob Bun, em 5 fases (SPEC-0005..0009), cada uma portando
uma spec/ADR e passando pelos mesmos critérios de aceitação. O Python é congelado:
`git tag v0-python`, `harness/`+`tests/`+`pyproject.toml` → `reference/`, apagado
quando o TS passa em A1–D12 de todas as fases. `config.toml` e `.ai/` ficam na
raiz (dado, lido pelas duas implementações).

Bun cobre TS, test runner, `Bun.spawn`, `fetch` e import de `.toml` — o núcleo
fica com ZERO dependência de runtime (o espírito "só stdlib" da SPEC-0001,
preservado). `ink`+`react` entram só na Fase 4 (TUI).

**ADR-0012 (threads vs asyncio) → substituído por SPEC-0005.** Ele escolheu
threads só para evitar reescrever tudo em async; no Bun async é o modelo.

## Consequências
Fácil: cada ADR 0001–0011/0013 transita sem mudança de intenção; os critérios de
aceitação já existem. Difícil: semanas sem harness rodável — mitigado por
`reference/` + tag e por cada fase entregar critérios verificáveis. Risco: Bun é
mais novo que Node; `.bun-version` fixa a versão.

> **Concluído (2026-09-05):** as 5 fases (SPEC-0005..0009) estão implementadas e
> mergeadas no `main`. `reference/` (o Python congelado — `harness/` + `tests/` +
> `pyproject.toml`) foi **removido** neste mesmo dia; o tag `v0-python` (`86254c6`,
> local e no remoto) preserva o Python para consulta. Os comentários `// paridade:`
> em `src/` viram breadcrumbs históricos — apontam para caminhos que só existem no
> tag. Fila "Fases 6+" liberada em [Lacunas e gatilhos](../concepts/lacunas-e-gatilhos.md).
