---
title: Carta do hx
type: concept
status: rascunho
updated: 2026-10-14
confidence: medium
summary: As decisões do dono sobre o que o hx precisa continuar sendo, em itens verificáveis; a régua contra a qual toda proposta de evolução (do radar, de um agente ou de uma pessoa) é avaliada antes de virar código.
sources: docs/concepts/visao-geral-e-por-onde-comecar.md, docs/concepts/lacunas-e-gatilhos.md, docs/spec/SPEC-0001-fiacao-inicial.md, docs/adr/ADR-0001-um-unico-loop-de-agente.md, docs/adr/ADR-0003-orquestrador-deterministico.md, docs/adr/ADR-0014-worktree-dedicado-por-funcionalidade.md, docs/adr/ADR-0015-reescrita-typescript.md, docs/adr/ADR-0019-llm-wiki-como-camada-de-conhecimento-do-projeto.md, docs/adr/ADR-0024-modo-de-permissao-auto-agentes-decidem-dentro-do-jail-e-de-um-piso-deterministico.md, docs/adr/ADR-0026-piso-embutido-de-perfis-e-skills-e-padrao-de-repositorio-do-hx-init.md, docs/adr/ADR-0027-executavel-para-windows-alem-de-linux.md, docs/adr/ADR-0030-juizes-nunca-caem-na-familia-do-implementador.md, docs/adr/ADR-0031-revisao-inconclusiva-nao-aprova-e-turno-final-sem-ferramentas-no-limite.md, docs/adr/ADR-0043-revisao-por-criterio-rodadas-por-progresso-e-painel-de-juizes.md
---

# Carta do hx

A Carta junta, num lugar só, as decisões do dono sobre **o que o hx é e precisa continuar
sendo**. Ela não descreve como o código funciona (isso fica nos ADRs e specs); ela diz o que
nenhuma evolução pode quebrar.

## Para que serve

- **Régua das propostas.** Toda proposta de mudança no hx — vinda do radar de notícias, de um
  agente ou de uma pessoa — é comparada com cada item abaixo antes de virar tarefa. A
  avaliação cita os itens que a proposta respeita, toca ou contraria.
- **Contrariar não é proibido, mas não é automático.** Uma proposta que contraria um item só
  avança como **pedido de mudança da Carta**, decidido pelo dono. Ela nunca é implementada
  "por dentro" de outra tarefa.
- **Só o dono muda a Carta.** Agentes propõem; a mudança entra por commit revisado pelo dono,
  com a data e o motivo na seção [Histórico](#histórico).

Cada item tem um id estável (`C1`, `C2`…), a regra, o porquê e como se verifica. Ids não são
reaproveitados: um item retirado fica no histórico.

## Produto

- **C1 — Generalista.** O hx serve a projetos de qualquer tipo, linguagem e tamanho, não a um
  caso de uso do dono. *Por quê:* o hx nasceu para sair de um harness fechado e de outra
  pessoa para um próprio e generalista (SPEC-0001). *Verifica:* nenhuma regra, prompt ou
  padrão supõe uma pilha, um framework ou um projeto específico; o que é específico vem do
  projeto (`.hx/config.toml`, `.ai/`), detectado ou declarado.
- **C2 — Fácil de usar por quem não é o dono.** Do download ao primeiro `hx run` em poucos
  comandos (`hx init`, `hx setup`, `hx doctor`), com mensagens que dizem o que falta e como
  corrigir. *Verifica:* uma proposta nova não acrescenta passo obrigatório de configuração;
  todo erro novo diz a chave de config ou o comando que resolve.
- **C3 — Qualquer provedor de modelo.** O hx fala com qualquer endpoint compatível com OpenAI
  com tool calling; nenhum provedor, proxy ou assinatura é obrigatório. *Verifica:* o caminho
  feliz funciona só com `[llm] base_url`, `api_key_env` e dois modelos.
- **C4 — O que é público não expõe o setup do dono.** Binário, README do `hx-releases`,
  mensagens ao usuário e padrões gerados não nomeiam as ferramentas, contas ou máquinas do
  dono. *Verifica:* `hx help`, `hx doctor` e o README não citam ferramentas do dono; os
  padrões do dono vivem na config dele, não no produto. (Decisão de 2026-10-13.)
- **C5 — Defaults seguros e desligáveis.** O que é novo e opcional entra desligado ou com o
  padrão mais conservador, e liga por uma chave de config. *Verifica:* sem a chave nova, o
  comportamento e a saída de `hx init` são os de antes.

## Arquitetura

- **C6 — O princípio.** "Poucos componentes, responsabilidades claras, máximo de validação
  determinística, mínimo de contexto desperdiçado, LLM só quando agrega valor." Entre "mais
  robusto com mais componente" e "mais simples com um gatilho para evoluir", fica o segundo, e
  o gatilho é anotado em [Lacunas e gatilhos](lacunas-e-gatilhos.md).
- **C7 — Um loop, perfis como dados.** Um único loop de agente; comportamento novo de agente
  vem de perfil, skill ou prompt, não de outro loop (ADR-0001).
- **C8 — Orquestração é código.** Fases, gates, merge e decisões que um script toma sem errar
  são código determinístico, não modelo (ADR-0003). *Verifica:* a proposta não troca uma
  checagem determinística por um julgamento de LLM.
- **C9 — Zero dependência de runtime no núcleo.** Bun cobre TS, testes, spawn e fetch;
  `ink`+`react` são a exceção da TUI. Dependência nova exige ADR (ADR-0015, `AGENTS.md`).
- **C10 — Um binário portável.** Linux x64/ARM64 e Windows x64, sem Bun, Node ou Go na máquina
  de quem usa (ADR-0027). O que não é do produto (radar, scripts do dono) fica fora do
  binário.

## Qualidade e segurança

- **C11 — Nada entra sem prova.** Uma mudança só chega ao `main` com todos os testes, lints e
  typecheck verdes **e** aprovada pelos juízes e revisores. Revisão inconclusiva não aprova
  (ADR-0031, ADR-0043). (Decisão de 2026-10-13 para a integração automática.)
- **C12 — Juízes independentes.** O juiz nunca usa o modelo do implementador e prefere outra
  família (ADR-0030).
- **C13 — Piso determinístico de segurança.** Agentes não fazem push no `main`, force push,
  nem tocam segredos ou o que está fora do projeto; caminhos protegidos (`docs/adr/**`,
  config) só com autoridade (ADR-0024). Automação nova passa pelo piso, não ao lado dele.
- **C14 — Trabalho isolado.** Funcionalidade nova roda em worktree dedicado e entra no `main`
  por merge `--no-ff` (ADR-0014).

## Autonomia

- **C15 — Sem humano no meio do trabalho.** Dentro de uma tarefa, os agentes decidem,
  registram e seguem; a barreira é o jail e o piso, não um pedido de aprovação (ADR-0024).
- **C16 — O dono decide o rumo, não o passo.** O dono aprova o que entra (propostas do radar,
  mudanças da Carta) e o que é irreversível fora do repositório (publicação no npm, que exige
  o 2FA dele). O resto — implementar, revisar, integrar — é automático. (Decisões de
  2026-10-13/14.)

## Agentes e prompts

- **C17 — Agentes recebem só a tarefa.** O prompt diz o que fazer e com que regras; não diz
  que o agente está dentro de um harness nem como o hx funciona por dentro. (Decisão de
  2026-10-13.)
- **C18 — Prompts em inglês, wiki em português.** Tarefas e prompts para agentes 100% em
  inglês; páginas de `docs/` em português do Brasil (`AGENTS.md`).
- **C19 — Conhecimento na wiki.** Decisão e conhecimento do projeto vão para `docs/` pela
  `hx wiki`, com fonte; nada importante vive só numa conversa (ADR-0019).

## Observabilidade

- **C20 — Observatório é trace, e é TUI.** O observatório mostra runs, VMs e o proxy; não vira
  gerenciador de sessões nem ganha frontend web (decisões do dono).

## Histórico

| Data | Mudança | Motivo |
|---|---|---|
| 2026-10-14 | Rascunho inicial (C1–C20) | Régua para o radar de notícias e para a evolução automática do hx |

## Contradições

- **C3 × padrões do dono.** Os padrões de `hx init` sem flags ainda apontam para o endpoint
  local e os modelos do dono. C3 se cumpre pelos flags de `hx init`/`hx setup` (0.4.0); um
  padrão neutro de verdade fica como gatilho: a primeira reclamação de quem não é o dono.
