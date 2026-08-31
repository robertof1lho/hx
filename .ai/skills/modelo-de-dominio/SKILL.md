---
name: modelo-de-dominio
description: Construir e manter um vocabulário compartilhado do domínio em .ai/CONTEXT.md. Use quando um termo do domínio for ambíguo ou quando uma decisão de nomenclatura for tomada.
---
# Modelo de domínio compartilhado

No início de um projeto, quem pede a tarefa e o agente falam línguas diferentes: um
usa o jargão do negócio, o outro decodifica variável por variável a cada sessão. Um
vocabulário compartilhado resolve isso de uma vez.

`.ai/CONTEXT.md` é esse vocabulário. Curto, específico deste projeto, sem explicar
conceitos genéricos de programação.

## Quando atualizar

- Um termo do domínio apareceu e não está no arquivo.
- Uma decisão de nomenclatura foi tomada em conversa mas não ficou registrada.
- Um termo mudou de significado (ex.: "ativo" passou a significar outra coisa).

## Como escrever uma entrada

Formato: termo → definição de uma frase → onde ele aparece no código.

```markdown
## Cascata de materialização
Quando uma lição dentro de uma seção de um curso ganha um lugar físico no sistema de
arquivos. Ver `materializer.py`. Contraste com "lição virtual" (ainda sem lugar).
```

Prefira o termo do domínio ao invés da descrição mecânica: "cascata de materialização"
em vez de "quando uma lição dentro de uma seção é dada um lugar no sistema de
arquivos" toda vez que o assunto aparecer. Isso paga dividendo a cada sessão: nomes de
variável, função e arquivo ficam consistentes, e o agente gasta menos tokens
decodificando o próprio domínio.

## Regra de manutenção

Um vocabulário desatualizado é pior que nenhum — gera confiança falsa. Ao tocar um
módulo cujo termo mudou de sentido, atualize a entrada como parte da tarefa, não depois.
