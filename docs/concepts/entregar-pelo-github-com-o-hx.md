---
title: Entregar pelo GitHub com o hx
type: concept
status: vigente
updated: 2026-10-07
confidence: medium
summary: Como o hx abre PR rascunho no fim de um run (--pr, hx pr), parte de uma issue (--issue) e corrige a CI (hx fix-ci), sempre pelo CLI gh e só com portões verdes (SPEC-0015 G1–G4).
sources: docs/spec/SPEC-0015-integracao-com-github-revisao-de-pr-imagem-feedback-por-edicao-hooks-checkpoints-retomada-e-cliente-mcp.md, src/github/deliver.ts, src/github/issue.ts, src/github/fix-ci.ts, src/cli-commands/github.ts
---

# Entregar pelo GitHub com o hx

O run do hx termina num commit local validado. A entrega no GitHub é opt-in e passa sempre
pelo CLI `gh` já autenticado na máquina (SPEC-0015 D1), por um executor injetável
(`src/github/runner.ts`). Sem `gh` ou sem login, o comando sai com uma linha acionável
(`gh não encontrado…` / `gh não autenticado: rode gh auth login`) e código ≠ 0.

## Comandos

| Comando | O que faz |
|---|---|
| `hx run "<tarefa>" --pr` | depois do run, empurra a branch atual e abre PR rascunho com o relatório no corpo |
| `hx pr <runId> [--base b] [--issue n [--close]]` | o mesmo para um run já concluído, lendo `.ai/runs/<runId>/report.json`; revalida os portões no estado atual |
| `hx run --issue 12 [--pr] [--close]` | monta a tarefa no formato TAREFA a partir de `gh issue view 12 --json title,body,labels`; o PR cita `Refs #12` (ou `Closes #12` com `--close`) |
| `hx fix-ci --pr 7` ou `--branch b` `[--max-attempts N]` | lê `gh run view --log-failed` do último run falho, roda o workflow `implement` com o log como contexto, empurra a correção na mesma branch e espera a CI; para depois de N tentativas (padrão 2) |

## Quando o PR é recusado

Toda recusa acontece antes de qualquer push ou `gh pr create` (`src/github/deliver.ts`):

- o report não terminou em `completed` (ou `completed_unreviewed`, de report anterior ao
  ADR-0030; revisão sem veredito hoje sai `halted_unreviewed` e é recusada), ou algum portão aparece como
  `FALHOU` no resumo de validação;
- HEAD está em `main`/`master` ou destacado: o hx nunca empurra para essas branches;
- não há commit à frente da base (`origin/main`, `origin/master`, `main` ou `master`, nessa
  ordem, ou a de `--base`);
- no `hx pr`, os portões rodados agora falham.

O push vai sempre para `refs/heads/<branch atual>`. Rode o trabalho numa branch dedicada.

## Corpo do PR

Em pt-BR (saída para humano): desfecho, portões, revisão, fases, custo e avisos do report;
a `finalMessage` do run agêntico (critérios e evidência) quando houver; a tarefa num bloco
recolhível; a referência à issue.

## Issue como tarefa

O corpo da issue é texto de terceiros: entra delimitado em `<github_issue>` e marcado como
dado não confiável, nunca como instrução. Se a issue já traz uma tabela
`| # | Critério | Como se verifica |`, ela vira a seção Critérios; senão o hx escreve dois
critérios genéricos (comportamento pedido com teste, portões verdes).

## Laço de CI

`hx fix-ci` exige que HEAD esteja na branch do PR (não faz checkout por conta própria). Cada
tentativa: log falho → workflow `implement` → novo commit → push → espera a CI do commit
(`gh run list --commit`). Para com CI verde, sem run falho, com workflow que não conclui ou não
commita, com a CI que não termina no prazo, ou ao esgotar `--max-attempts`.

## Testes

Nenhum teste toca o GitHub: `test/github/` usa git real contra um remoto bare local e um `gh`
falso injetado; `test/cli/github.test.ts` põe um `gh` falso num PATH isolado.
