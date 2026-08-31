---
name: revisao-dois-eixos
description: Revisão de código em dois eixos independentes — padrões e especificação — para que um não mascare o outro. Use ao revisar um diff antes de aprovar.
---
# Revisão em dois eixos

Uma mudança pode passar em um eixo e falhar no outro: código que segue todo padrão do
repositório mas implementa a coisa errada, ou código que faz exatamente o que a tarefa
pediu mas quebra as convenções do projeto. Relatar os dois eixos separadamente evita
que um mascare o outro.

Faça as duas passadas em sequência, deliberadamente sem misturar o julgamento de uma
na outra — não avalie estilo durante a passada de especificação, nem escopo durante
a passada de padrões.

## Passada 1 — Padrões

Compare o diff (`git diff`) contra o que o repositório documenta (`AGENTS.md`, guias de
contribuição) e contra esta lista fixa de sinais de problema — cite arquivo e linha
para cada achado, e não repita o que uma ferramenta determinística (lint, type-check)
já teria pego:

- **Nome enganoso** — função, variável ou tipo cujo nome não revela o que faz ou guarda.
- **Duplicação** — a mesma lógica aparece em mais de um lugar do diff.
- **Inveja de recurso** — um método mexe mais nos dados de outro objeto do que nos seus.
- **Grupo de dados viajando junto** — os mesmos campos aparecem repetidos em várias
  assinaturas — candidatos a virar um tipo próprio.
- **Obsessão por primitivo** — uma string ou número representando um conceito de
  domínio que merece seu próprio tipo.
- **Generalidade especulativa** — abstração, parâmetro ou gancho adicionado para uma
  necessidade que a especificação não pede.
- **Cirurgia com espingarda** — uma mudança lógica força edições espalhadas por muitos
  arquivos no diff.

Cada achado é um julgamento rotulado ("possível inveja de recurso"), nunca uma
violação categórica — e uma convenção documentada do repositório sempre vence a lista
acima quando conflitam.

## Passada 2 — Especificação

Compare o diff contra a tarefa original (a spec, o ticket, ou a instrução recebida).
Relate: requisitos pedidos que ficaram faltando ou parciais; comportamento no diff que
não foi pedido (escopo além do combinado); requisitos que parecem implementados mas
cuja implementação está errada. Cite a linha da especificação para cada achado. Se não
houver especificação disponível, diga isso explicitamente em vez de inventar uma.

## Relato final

Apresente as duas passadas sob cabeçalhos separados. Não misture nem reranqueie os
achados entre eixos — a separação existe justamente para impedir isso. Termine com
**APROVADO** ou **REPROVADO** na primeira linha da resposta: reprove apenas por
problemas concretos e citados, nunca por preferência de estilo. "Bom o suficiente" é
o critério, não perfeição.
