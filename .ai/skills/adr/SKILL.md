---
name: adr
description: Como registrar uma decisão arquitetural (ADR) neste projeto. Use quando a tarefa envolver uma escolha custosa de reverter.
---
# Registrar um ADR

Só crie um ADR quando a decisão for **cara de reverter**: escolha de banco, fronteira
de módulo, formato de contrato público, dependência estrutural. Decisão reversível em
uma tarde não vira ADR — vira nota.

## Procedimento
1. Encontre o próximo número: `find_files` em `docs/adr/*.md`.
2. Crie `docs/adr/ADR-NNNN-titulo-em-kebab-case.md` com o modelo abaixo.
3. Referencie o ADR no resumo final da tarefa.

## Modelo
```markdown
# ADR-NNNN: <título>

- **Status:** proposto | aceito | substituído por ADR-XXXX
- **Data:** AAAA-MM-DD

## Contexto
O que force a decisão. Fatos e restrições, não opiniões.

## Decisão
O que foi decidido, na voz ativa: "Usaremos X".

## Alternativas consideradas
| Opção | Prós | Contras | Por que não |

## Consequências
O que fica mais fácil e o que fica mais difícil. Inclua o custo de reversão.
```

Mantenha abaixo de uma página. Um ADR que ninguém lê é desperdício de tokens.
