# Fase 6a — Registry de workflows + runner genérico — Implementation Plan (retroativo)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.
>
> **Nota de proveniência:** este plano foi escrito **depois** da Task 1 (`src/workflows/types.ts`,
> `src/workflows/registry.ts`, `src/workflows/runner.ts`) já estar implementada e testada em
> branch. A Task 2 (eliminar a duplicação de `Ctx` entre `runWorkflow()` e `run()`) foi concluída
> nesta mesma sessão de correção. O plano documenta as duas como histórico e cobre a Task 3
> (bookkeeping de specs) e a Task 4 (validação final) como trabalho ainda a fechar.

**Goal:** Extrair de `Orchestrator.run()` um runner de workflows declarativo e genérico
(`runWorkflow`), de forma que `implement` (o fluxo de hoje) vire **um workflow entre outros** —
sem duplicar a fiação de `Ctx` (agent/gates/sh) entre o adaptador legado e a API pública nova —
preparando o terreno para a Fase 6b (servidor MCP, uma tool por workflow).

**Architecture:** `src/workflows/types.ts` define os contratos (`Ctx`, `Phase`, `Workflow`,
`RunState`, `WorkflowSummary`). `src/workflows/registry.ts` é o `WorkflowRegistry` (registro
estático + `loadProjectWorkflows` para `.ai/workflows/*.ts` dinâmicos do projeto, controlado por
`[workflows] enabled`). `src/workflows/runner.ts` é a máquina de estados pura: `next()` nunca
chama LLM (zero-token, determinístico), `runWorkflow()` faz o loop fase-a-fase com checkpoint,
captura `BudgetExceeded`/`LLMError` e normaliza para `halted_budget`/`halted_llm_error`.
`Orchestrator` ganha um helper privado `executeWorkflow()` que monta o `Ctx` **uma única vez**;
tanto `runWorkflow(name, input)` (API pública genérica) quanto `run(task)` (adaptador legado que
grava `RunSummary`/report.json no formato antigo) delegam a ele.

**Tech Stack:** Bun runtime, TypeScript strict, Biome lint/format, `bun test`.

**Spec:** `docs/spec/SPEC-0010-pilha-cc-hx-observabilidade.md` §4.1–4.2, §6 (Fase 6a, critérios
F1–F7).

## Global Constraints

- **T1 — paridade comportamental com o `run()` de hoje (F1).** Os testes de
  `test/*e2e-fake-llm*` e `test/cli.test.ts` passam **sem mudança de asserção** — mesmos
  outcomes, mesmos eventos, mesma contabilidade de `Spend`.
- **T2 — `next()` é zero-LLM (F7).** Nenhuma implementação de `Phase.next` chama `ctx.agent`;
  é inspecionável por leitura e coberto por teste que verifica `spend.llmCalls` inalterado
  através de uma transição.
- **T3 — um só ponto de construção do `Ctx`.** Depois da Task 2, nem `runWorkflow()` nem `run()`
  duplicam a fiação de `agent`/`gates`/`sh`; ambos passam por `Orchestrator["executeWorkflow"]`.
- **T4 — `strict`, sem `any` implícito.** `tsc --noEmit` limpo. Nenhum `any` novo em
  `src/workflows/*.ts` ou `src/orchestrator/machine.ts`.
- **Comando de verificação:** `bun x biome check --write src test && bun run check` (=
  `bun test && tsc --noEmit && biome check src test`).
- **Commits:** pt-BR, prefixo convencional, rodapé `Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>`.

---

## File Structure

| Arquivo | Papel | Task |
|---|---|---|
| `src/workflows/types.ts` | **feito** — `Ctx`, `Phase`, `Workflow`, `RunState`, `PhaseHistoryEntry`, `WorkflowSummary` | 1 |
| `src/workflows/registry.ts` | **feito** — `WorkflowRegistry` (register/get/names) + `loadProjectWorkflows` (`.ai/workflows/*.ts`, respeita `[workflows] enabled`) | 1 |
| `src/workflows/runner.ts` | **feito** — `createRunState`, `validateInput`, `runWorkflow` (loop com checkpoint, `BudgetExceeded`→`halted_budget`, `LLMError`→`halted_llm_error`) | 1 |
| `test/workflows/runner.test.ts` | **feito** — cobertura de fase-a-fase, checkpoint/report.json, e (nesta sessão) os 4 testes novos: `halted_budget`, `halted_llm_error`, input inválido antes de rodar fase, fase inicial inexistente | 1 + 2 |
| `test/workflows/registry.test.ts` | **feito** — registro estático + carga dinâmica de fixture tmp + `[workflows] enabled=false` desliga | 1 |
| `src/orchestrator/machine.ts` | **feito nesta sessão** — `executeWorkflow()` privado (monta `Ctx` uma vez, retorna `{ summary, state }`); `runWorkflow()` e `run()` passam a delegar a ele | 2 |
| `docs/spec/SPEC-0010-pilha-cc-hx-observabilidade.md` | marcar critérios F1–F7 (Fase 6a) como atendidos | 3 |
| `docs/debts/technical/2026-09-04-control-center-e-observabilidade.md` | anotar que a duplicação de `Ctx` (débito registrado ali) foi resolvida | 3 |

---

### Task 1: `src/workflows/{types,registry,runner}.ts` — os contratos e o runner puro (já implementada)

**Files:**
- `src/workflows/types.ts`, `src/workflows/registry.ts`, `src/workflows/runner.ts`
- `test/workflows/runner.test.ts`, `test/workflows/registry.test.ts`

**O que existe, mapeado aos critérios da SPEC-0010 §6:**

- [x] **F1 — `implement` equivalente ao `run()` de hoje.** `runWorkflow()` produz o mesmo
      `WorkflowSummary` (outcome, phases, spend, artifacts) que o `run()` legado consumia; os
      testes de `e2e-fake-llm` continuam verdes sem mudança de asserção.
- [x] **F3 — workflow novo aparece sem tocar o runner.** `test/workflows/runner.test.ts` usa um
      workflow de brinquedo (`two-steps`, `FIRST → SECOND → DONE`) que nunca importa nada do
      `Orchestrator`.
- [x] **F4 — `.ai/workflows/*.ts` carregados dinamicamente; `[workflows] enabled=false` desliga.**
      `loadProjectWorkflows(root, enabled, registry)` em `registry.ts`: `enabled=false` retorna
      sem tocar o filesystem; `enabled=true` faz `Bun.Glob("*.ts")` ordenado, `import()` dinâmico
      via `pathToFileURL`, aceita `export default` ou `export const workflow`, valida com
      `isWorkflow()` antes de registrar.
- [x] **F5 — fase inexistente / input inválido / perfil ausente → erro claro.** `validateInput()`
      roda antes de qualquer `phase.run()`; a Task 2 adicionou o teste explícito de fase inicial
      inexistente (`"fase 'UNKNOWN' não encontrada no workflow 'missing-phase'"`).
- [x] **F6 — `BudgetExceeded`→`halted_budget`, `LLMError`→`halted_llm_error`, `report.json`
      gravado em ambos.** `runWorkflow()` tem os dois `catch` dedicados; a Task 2 adicionou os
      dois testes que antes faltavam (o loop batia só no caminho feliz).
- [x] **F7 — `next()` nunca chama LLM.** Toda `Phase.next` no código e nos testes é síncrona e
      pura — inspeção manual confirma que nenhuma assinatura de `next` é `async` nem recebe
      `ctx`.

**Nota:** esta task já estava concluída quando a sessão de correção começou; nenhuma mudança de
código foi feita aqui. Ela entra no plano para que o histórico do repositório tenha o registro
completo Task 1 → Task 4 e para justificar `File Structure` acima.

---

### Task 2: Eliminar a duplicação de `Ctx` entre `runWorkflow()` e `run()` (concluída nesta sessão)

**Files:**
- Modify: `src/orchestrator/machine.ts`
- Modify: `test/workflows/runner.test.ts`

**Problema encontrado:** `Orchestrator.runWorkflow(name, input)` e `Orchestrator.run(task)`
montavam o `Ctx` (campos `agent`/`gates`/`sh`, `buildOperations`, `createRunState`) duas vezes,
com o mesmo corpo copiado — um dos itens do débito técnico registrado em
`docs/debts/technical/2026-09-04-control-center-e-observabilidade.md`. Além disso,
`test/workflows/runner.test.ts` só exercitava o caminho feliz (`two-steps`), sem cobrir F5/F6
diretamente no runner (a cobertura de erro vivia só indiretamente via `e2e-fake-llm`).

- [x] **Step 1: Extrair `executeWorkflow()` privado em `Orchestrator`**

  Adicionar em `src/orchestrator/machine.ts` uma interface interna:

  ```ts
  interface PreparedWorkflowRun {
    summary: WorkflowSummary;
    state: WorkflowRunState; // RunState de workflows/types.ts, importado com alias
  }
  ```

  E um método privado `executeWorkflow(name: string, input: Record<string, unknown>): Promise<PreparedWorkflowRun>`
  que:
  - resolve o `workflow` via `this.workflows.get(name)`;
  - cria o `state` com `createRunState(this.runId, workflow.initial)`;
  - seta `state.data.context`, `state.data.reviewEnabled`, `state.data.reviewer` (os campos que
    o `run()` legado precisa, inofensivos para outros workflows que não os leem);
  - monta o `Ctx` (agent/gates/sh) **uma vez**;
  - chama `runWorkflow(workflow, ctx, { profiles: this.profiles, checkpoint: ... })`;
  - retorna `{ summary, state }`.

  `runWorkflow(name, input)` (a API pública) vira:
  ```ts
  async runWorkflow(name: string, input: Record<string, unknown>): Promise<WorkflowSummary> {
    const { summary } = await this.executeWorkflow(name, input);
    return summary;
  }
  ```

  `run(task)` (o adaptador legado) vira:
  ```ts
  async run(task: string): Promise<RunSummary> {
    this.log.emit("run_start", { runId: this.runId, task, budget: { ...this.budget } });
    const { summary: result, state } = await this.executeWorkflow("implement", { task });
    const report = state.data.validation as ValidationReport | undefined;
    // ...montagem de RunSummary como antes, agora lendo de `result`/`state`
  }
  ```

  Run: `bun test test/orchestrator test/cli.test.ts`
  Expected: nenhuma asserção muda (T1); todos os testes que já passavam continuam passando.

- [x] **Step 2: Cobrir F5/F6 diretamente no runner**

  Adicionar em `test/workflows/runner.test.ts`, usando `fixture(initialPhase = "FIRST")`
  (parametrizado para permitir uma fase inicial inexistente):

  1. `"runner normaliza estouro de orçamento e registra o encerramento"` — workflow de uma fase
     que lança `new BudgetExceeded("max_usd", 1, 0.5)`; espera `summary.outcome === "halted_budget"`,
     `report.json` com `outcome: "halted_budget"`, e os eventos `budget_stop`/`workflow_end` no
     `events.jsonl`.
  2. `"runner normaliza erro de LLM e registra o encerramento"` — mesma forma com
     `new LLMError("falha do provedor")` → `"halted_llm_error"`, evento `llm_error`.
  3. `"runner rejeita schema inválido antes de executar uma fase"` — `ctx.input = {}` (falta
     `task` obrigatório); asserta que `phase.run` **nunca roda** (`ran` continua `false`) e que
     a promise rejeita com `"input.task é obrigatório"`.
  4. `"runner rejeita workflow cuja fase inicial não existe"` — `fixture("UNKNOWN")` +
     `workflow.initial = "UNKNOWN"`, `phases: {}`; asserta rejeição com
     `"fase 'UNKNOWN' não encontrada no workflow 'missing-phase'"`.

  Run: `bun test test/workflows/runner.test.ts`
  Expected: 38 pass / 0 fail no diretório `test/orchestrator` + `test/workflows` combinado
  (baseline anterior + 4 testes novos).

- [x] **Step 3: check**

  Run: `bun x biome check --write src test && bun run check`
  Expected: `bun test` verde (baseline completo, sem regressão), `tsc --noEmit` limpo, Biome sem
  achados.

---

### Task 3: Bookkeeping — SPEC-0010 e débito técnico

**Files:**
- Modify: `docs/spec/SPEC-0010-pilha-cc-hx-observabilidade.md`
- Modify: `docs/debts/technical/2026-09-04-control-center-e-observabilidade.md`

- [x] **Step 1: Marcar Fase 6a como implementada na SPEC-0010**

  Na tabela de critérios da Fase 6a (§6), anotar F1–F7 como atendidos, referenciando este plano
  e os arquivos de teste (`test/workflows/runner.test.ts`, `test/workflows/registry.test.ts`,
  `test/orchestrator/*`). Não mudar o status geral da spec (ela é um charter de 4 fases — 6b/6c/6d
  seguem propostas).

- [x] **Step 2: Fechar o item de débito técnico sobre duplicação de `Ctx`**

  O item não existia como uma das entradas #1–#10 da tabela "Abertos" (a duplicação nasceu
  *depois* daquela revisão, junto com a própria Fase 6a). Registrado direto em "Fechados" em
  `docs/debts/technical/2026-09-04-control-center-e-observabilidade.md`, apontando para
  `Orchestrator["executeWorkflow"]` e para este plano.

- [x] **Step 3: Commit**

  ```bash
  git add docs/spec/SPEC-0010-pilha-cc-hx-observabilidade.md docs/debts/technical/2026-09-04-control-center-e-observabilidade.md docs/superpowers/plans/2026-09-10-fase-6a-runner-declarativo.md
  git commit -m "docs: Fase 6a (registry+runner) documentada como implementada; débito de duplicação de Ctx fechado"
  ```

---

### Task 4: Validação completa e isolamento

**Files:** nenhum (task de verificação)

- [ ] **Step 1: `bun run check` na íntegra**

  Run: `bun run check` (= `bun test && tsc --noEmit && biome check src test`)
  Expected: 100% dos testes verdes, `tsc` limpo, Biome sem achados. Anotar a contagem final
  `pass`/`fail`.

- [ ] **Step 2: Revisão de isolamento do worktree**

  Confirmar que o trabalho está isolado no worktree `spec-0010-fase6a-runner-fix` (branch
  dedicada) e que `git status --short` na raiz do worktree só lista os arquivos deste plano —
  nenhuma mudança acidental fora do escopo da Fase 6a.

- [ ] **Step 3: Commit final (se Task 4 não foi só verificação)**

  Se Task 4 não gerar diffs (é só validação), não há commit — encerrar a sessão com o handoff
  apontando para o merge/revisão do worktree.

---

## Self-Review

**1. Spec coverage (SPEC-0010 §6, Fase 6a, F1–F7):**

| Critério | Task | Status |
|---|---|---|
| F1 — equivalente ao `run()` de hoje, sem mudar asserção de `e2e-fake-llm` | 1 (implementação) + 2 (refactor sem mudar comportamento) | feito |
| F2 — `run(task)` continua existindo, delega a `runWorkflow('implement', ...)` | 2 | feito |
| F3 — workflow novo aparece sem tocar o runner | 1 | feito |
| F4 — `.ai/workflows/*.ts` dinâmico; `enabled=false` desliga | 1 | feito |
| F5 — fase inexistente / input inválido → erro claro | 1 (validateInput) + 2 (testes diretos) | feito |
| F6 — `BudgetExceeded`→`halted_budget`, `LLMError`→`halted_llm_error`, `report.json` | 1 (runner) + 2 (testes diretos) | feito |
| F7 — `next()` nunca chama LLM | 1 | feito |

Nenhum critério da Fase 6a ficou sem cobertura de código ou teste.

**2. Placeholder scan:** sem "TBD"/"TODO". Os passos de Task 3/4 restantes são bookkeeping e
verificação, não código pendente.

**3. Type consistency:**
- `WorkflowSummary` (Task 1, `types.ts`) — consumido idêntico por `executeWorkflow()` (Task 2)
  e pelos testes de `runner.test.ts`. ✅
- `PreparedWorkflowRun` (Task 2, interno a `machine.ts`) — usado só dentro do arquivo, não
  vaza para a API pública (`runWorkflow` continua retornando `WorkflowSummary`). ✅
- `RunState` de `workflows/types.ts` (aliasado `WorkflowRunState` em `machine.ts` para não
  colidir com o `RunState` legado do adaptador `run()`) — usado consistentemente em
  `executeWorkflow`, `checkpointWorkflow`. ✅
- `BudgetExceeded`/`LLMError` (Task 2, testes) — mesmas classes de `src/kernel/budget.ts` e
  `src/kernel/llm.ts` já usadas pelo `runner.ts` em produção. ✅

Consistência OK. Plano documenta trabalho já validado por `bun test` (38 pass / 0 fail em
`test/orchestrator` + `test/workflows`) e fecha com Task 3/4 pendentes de execução.
