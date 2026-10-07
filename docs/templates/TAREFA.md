# Modelo de tarefa de implementação

Fonte única do formato de tarefa dada a um agente: prompt de subagente, `hx run
"<tarefa>"` e `hx run --ui`. A tarefa é texto para modelo, por isso vai inteira em inglês,
cabeçalhos incluídos (`.ai/PROMPTING.md`). Espelha os critérios de aceite das specs: o agente
recebe o mesmo contrato verificável que a spec define, com as linhas da tabela da spec
(`| # | Critério | Como se verifica |`) copiadas sob o cabeçalho em inglês
`| # | Criterion | How to verify |`.

Os perfis em `.ai/agents/` tratam a seção **Criteria** como a definição de pronto e a
seção **Scope** como o perímetro de escrita. Por isso as duas são obrigatórias.

## Formato

```markdown
## Goal
One sentence: the observable result the task delivers.

## Context
- Starting files (exact path): where the relevant code lives.
- Source spec/ADR, if any (path only — the agent reads it).
- What is already known: observed deviations, with file:line.

## Scope
- Change: <files or directories>.
- Read: <what serves as reference>.
- Keep: <what another work stream or decision owns>.

## Criteria
| # | Criterion | How to verify |
|---|---|---|
| C1 | <behavior or property> | <named test, command, or file:line inspection> |

Inherit the spec's IDs when the task implements one (F28, D11…); create local IDs only
for criteria the spec does not have.

A task that implements a spec: pass `hx run --spec SPEC-NNNN` and include the criterion
`| W1 | SPEC-NNNN leaves 'proposta' with evidence | wiki-regressao gate green |`; the harness
requires the spec to close, and the pages that cite the changed code go to the reviewer.

## Done when
- Every criterion has a state: **done** (file:line + how it was verified) or **already
  met** (file:line that shows it).
- Gates green: <commands, e.g. `bun run check`>.

## Report
Table criterion → state → evidence; files changed; assumptions.
```

## Regras de escrita

- **Critério verificável:** cada linha diz como provar — teste nomeado, comando com
  saída esperada ou arquivo:linha. "Melhorar a acessibilidade" não é critério;
  "barra de progresso expõe `role=progressbar` com `aria-valuenow`" é.
- **Escopo em positivo:** diga o que alterar (**Change**) e o que permanece (**Keep**); o
  agente escreve dentro do perímetro de **Change**.
- **Contexto aponta, não copia:** caminho da spec, do contrato de design ou do
  código. O hx já injeta `AGENTS.md`, `CONTEXT.md` e, em `--ui`, o `.ai/design.md`;
  repetir esse conteúdo na tarefa cria duas fontes para a mesma regra.
- **Desvios conhecidos com arquivo:linha:** encurtam a exploração. Sem eles, o agente
  gasta o orçamento procurando.
