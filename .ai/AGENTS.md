# Instruções do projeto

> Este arquivo entra no contexto de TODA execução. Mantenha-o abaixo de ~100 linhas.
> Se ele crescer demais, o agente ignora metade. Mova detalhe para skills.

## O que é este repositório
`hx` — um harness agêntico artesanal. O harness orquestra agentes; o código do harness
é escrito por humanos e revisado com cuidado extra: um bug aqui se multiplica por todas
as execuções.

## Convenções
- Python 3.11+, `from __future__ import annotations` em todo módulo.
- Sem dependências novas sem ADR. O núcleo depende APENAS da stdlib. Extras
  opcionais (ex.: langfuse) ficam em [project.optional-dependencies] e nunca são
  importados por kernel/.
- Uma ferramenta = uma função pura + schema. Ferramentas nunca levantam exceção para o
  loop: devolvem a mensagem de erro como texto, porque o erro é observação para o modelo.
- Nada de estado global. Orçamento e log são injetados.

## Fronteiras de camada
`kernel/` não importa de `orchestrator/`. `tools/` não importa de `orchestrator/`.
A dependência aponta sempre para dentro.

## Pronto significa
`hx check` verde: ruff, mypy e pytest. Sem warnings, sem testes marcados como skip.
