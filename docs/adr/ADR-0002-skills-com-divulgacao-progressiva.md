# ADR-0002: Skills como arquivos com divulgação progressiva

- **Status:** aceito; emendado por ADR-0032 (no run, a skill chega eager ou nomeada na tarefa; catálogo por perfil)
- **Data:** 2026-08-30

## Contexto
Procedimentos ("como escrever um ADR aqui", "como fazer uma migração") precisam estar
disponíveis ao agente. Colocá-los todos no system prompt é caro e piora o *context rot*:
a precisão de recuperação cai conforme a janela cresce.

## Decisão
Cada skill é uma pasta com `SKILL.md` e frontmatter `name`/`description`. No system prompt
entra **apenas** o catálogo (nome + descrição, ~15 tokens por skill). O corpo é carregado
sob demanda pela ferramenta `skill_open`. Arquivos de apoio na pasta são listados, não
inseridos.

## Alternativas consideradas
| Opção | Prós | Contras | Por que não |
|---|---|---|---|
| Tudo no system prompt | simples; cacheável | custo linear; dilui o sinal | não escala com o nº de skills |
| RAG por embeddings | seleção automática | infraestrutura + latência + recall imperfeito | complexidade sem demanda na fase 1 |
| Catálogo + `skill_open` | custo quase zero; o modelo escolhe; editável à mão | uma ida e volta a mais quando usa | **escolhida** |

## Consequências
Fácil: adicionar dezenas de skills sem inflar o prompt; versionar procedimentos em git.
Difícil: a `description` vira a interface — descrição ruim, skill nunca é aberta.
Reversão: trivial (concatenar os corpos no prompt).
