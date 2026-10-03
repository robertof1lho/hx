# ADR-0017: Contrato de design web declarativo

- **Status:** aceito
- **Data:** 2026-09-14
- **Relacionados:** ADR-0001, ADR-0002, ADR-0003, ADR-0014, ADR-0016

## Contexto

O `hx` recebe tarefas de produtos web em que a direção visual costuma existir apenas
na conversa: tom, densidade, tipografia, componentes, estados e restrições. Um agente
pode implementar requisitos funcionais e ainda produzir uma interface visualmente
incoerente, genérica ou incompatível com preferências explícitas do projeto.

Prompts longos repetidos em cada tarefa não são uma fonte de verdade revisável. Um
sistema de design completo em código também seria prematuro: o harness não deve impor
biblioteca CSS, framework ou uma camada de renderização própria a cada projeto.

## Decisão

Projetos web podem declarar um **contrato de design** opcional em `<projeto>/.ai/design.md`.
O arquivo é Markdown versionado, legível por pessoas e estruturado por seções fixas.
Ele registra a intenção visual e os critérios verificáveis do projeto; não gera CSS,
não substitui especificações de produto e não altera ferramentas por si só.

O contrato é carregado por divulgação progressiva:

1. o catálogo de contexto informa que o projeto possui contrato de design e apresenta
   um resumo curto;
2. tarefas que criem ou alterem interface devem abrir o arquivo antes de planejar;
3. o trecho relevante é incluído no contexto de implementadores e reviewers de UI;
4. o reviewer avalia aderência ao contrato além dos gates funcionais.

A ausência de `<projeto>/.ai/design.md` preserva o comportamento atual do `hx`. O arquivo é
contexto do projeto, não fronteira de segurança: permissões continuam sendo definidas
pelas capacidades efetivas de workers e pelo sandbox.

## Alternativas consideradas

| Opção | Por que não |
|---|---|
| Direção visual somente no prompt da tarefa | perde contexto entre runs, não é auditável e incentiva repetição |
| Tokens obrigatórios em JSON/TOML | rígido para intenção qualitativa e pouco confortável para autoria humana |
| Gerar um design system/código automaticamente | cria acoplamento indevido a framework e ultrapassa o papel de contrato |
| Permitir formato livre sem seções | reduz comparabilidade, descoberta e revisão sistemática |

## Consequências

**Positivas:** a direção visual é versionada junto do projeto; tarefas e reviews usam
a mesma fonte de verdade; a interface pode ser avaliada contra restrições explícitas;
o contrato funciona com React, HTML estático ou outro frontend.

**Custos:** o contrato exige manutenção quando a direção muda; alguns requisitos
qualitativos continuam a exigir inspeção humana ou visual; a primeira implementação
precisará limitar tamanho e fornecer resumo sem perder regras negativas importantes.

**Não decidido aqui:** geração de screenshots, avaliação visual por modelo, biblioteca
de componentes, editor gráfico, exportação de tokens e sincronização com Figma. Esses
itens só são considerados quando uso repetido do contrato revelar um gargalo real.
