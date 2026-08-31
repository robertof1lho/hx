---
name: tdd
description: Desenvolvimento orientado a testes com o ciclo vermelho-verde-refatorar. Use ao construir uma funcionalidade nova ou corrigir um bug de forma test-first.
---
# TDD: vermelho → verde → refatorar

O ciclo é curto de propósito: um teste que falha, o mínimo de código para passar,
repetir. Este procedimento existe para que os testes sobrevivam a refatorações — se
eles quebram toda vez que você reorganiza código sem mudar comportamento, o problema
não é o código, é o teste.

Antes de explorar o repositório: se existir `.ai/skills/modelo-de-dominio/CONTEXT.md`,
leia — os nomes de teste e de função devem usar o vocabulário de lá, não sinônimos.

## O que é um bom teste

Um teste verifica comportamento através de uma interface pública, nunca de detalhe de
implementação. Se você reescrever a implementação inteira sem mudar o que ela promete,
o teste não deveria perceber. Um bom nome de teste é uma frase de especificação: "aceita
checkout com carrinho válido" diz exatamente qual capacidade existe.

## Costura (seam): onde o teste mora

Costura é a fronteira pública que você observa sem abrir a caixa: uma função exportada,
um endpoint, um comando de CLI. **Teste só em costuras combinadas com antecedência.**
Antes de escrever qualquer teste, escreva a lista de costuras que serão testadas e
confirme com quem pediu a tarefa (ou registre a decisão com `note_append` se estiver
sem humano por perto). Isso evita gastar esforço testando todo detalhe em vez das
trajetórias críticas.

## Anti-padrões — pare se reconhecer um destes

- **Acoplado à implementação** — o teste mocka colaborador interno, chama método
  privado, ou verifica por canal lateral (consulta o banco em vez de usar a interface
  pública). Sintoma: quebra ao refatorar mesmo sem mudança de comportamento.
- **Tautológico** — a asserção recalcula o valor esperado do mesmo jeito que o código
  produz (`assert soma(a, b) == a + b`). O valor esperado tem que vir de uma fonte
  independente: um literal conhecido, um exemplo trabalhado à mão, a especificação.
- **Fatiamento horizontal** — escrever todos os testes primeiro e toda a implementação
  depois. Isso testa a *forma* imaginada do comportamento, não o comportamento real.
  Trabalhe em fatias verticais: um teste → uma implementação mínima → repetir. Cada
  fatia é uma bala traçante que reage ao que o ciclo anterior ensinou.

## Regras do ciclo

1. **Vermelho antes de verde.** Escreva o teste que falha primeiro. Só então escreva o
   mínimo de código para fazê-lo passar — nada de antecipar testes futuros.
2. **Uma fatia por vez.** Uma costura, um teste, uma implementação mínima por ciclo.
3. **Refatoração não é parte do ciclo vermelho-verde.** Ela acontece depois, na revisão
   (`revisao-dois-eixos`), não misturada com a implementação.
