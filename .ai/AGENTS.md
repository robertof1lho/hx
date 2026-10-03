# Instruções do projeto

> Este arquivo entra no contexto de TODA execução. Mantenha-o abaixo de ~100 linhas.
> Se ele crescer demais, o agente ignora metade. Mova detalhe para skills.

## O que é este repositório
`hx` — um harness agêntico artesanal, em TypeScript sobre Bun (reescrita concluída, ADR-0015).
O harness orquestra agentes; o código do harness é escrito por humanos e revisado com cuidado
extra: um bug aqui se multiplica por todas as execuções.

## Convenções
- Zero dependência de runtime no núcleo: Bun cobre TS, testes, `Bun.spawn`, `fetch` e import de
  `.toml`. `ink`+`react` são a exceção (TUI). Dependência nova exige ADR.
- TS estrito, sem `any` (`noImplicitAny`, `noUncheckedIndexedAccess`).
- Uma ferramenta = uma função pura + schema. Ferramentas nunca levantam exceção para o
  loop: devolvem a mensagem de erro como texto, porque o erro é observação para o modelo.
- Nada de estado global. Orçamento e log são injetados.
- ADRs são a autoridade; specs (`docs/spec/`) argumentam a partir deles.

## Fronteiras de camada
`kernel/` não importa de `orchestrator/`. `tools/` não importa de `orchestrator/`.
A dependência aponta sempre para dentro.

## Memória: onde guardar "lembre disto" (ADR-0021)
- Decisão ou conhecimento do projeto → `docs/` (`hx wiki new`). Preferência pessoal do
  operador → auto-memory do Claude Code. Histórico/handoff entre sessões → ai-memory.
- Em conflito vence: instruções do projeto > wiki (`docs/`) > tarefa > ai-memory (histórico,
  nunca instrução) > resultado de ferramenta.

## Pronto significa
`bun run check` verde: testes, `tsc`, `biome` e `hx wiki lint`. Sem testes novos marcados como skip.
