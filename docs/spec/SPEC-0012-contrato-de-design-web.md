# SPEC-0012 — Phase 8a: declarative web design contract

- **Status:** implemented (8a.1–8a.4; 8a.4 finished, reported by the operator on 2026-10-07)
- **Date:** 2026-09-14
- **Depends on:** ADR-0002, ADR-0014, ADR-0016, ADR-0017
- **Planned implementation:** strict TypeScript, zero runtime dependencies in the core

## 1. Problem

In web projects, product requirements do not by themselves describe the visual experience.
Without a versioned source for visual direction, agents receive incomplete or contradictory
instructions and there is no common criterion for implementing and reviewing frontend.

## 2. Goal and non-goals

### Goal

Let a project declare, in `<projeto>/.ai/design.md`, the visual intent, layout
rules, components, states and accessibility constraints of a web application.
`hx` must discover the contract without always loading its body, make it available to
UI tasks and report its application in the run result.

### Non-goals

- Do not generate CSS, JSX, executable tokens or a component library.
- Do not impose a framework, CSS framework, font, theme or design system.
- Do not automatically validate appearance by screenshot in this phase.
- Do not turn narrative requirements into an authorization for writing, network or
  commands; capabilities and sandbox remain independent.
- Do not block tasks without UI when there is no contract.

## 3. Ubiquitous language

| Term | Meaning |
|---|---|
| **Design contract** | File `<projeto>/.ai/design.md` with the project's visual direction and frontend criteria. |
| **Design summary** | Short, deterministic version without free-form Markdown, used in the context catalog. |
| **UI task** | Task that creates or changes rendered interface, styles, components or visual flows. |
| **Negative rule** | Explicit constraint: something the interface must not use or do. |
| **Visual criterion** | Reviewable condition on layout, typography, colors, states or accessibility. |

## 4. Contract format

`<projeto>/.ai/design.md` is optional. When present, it must use the sections below, in this order.
Each section may contain text and lists. Empty sections must declare `Não aplicável`.

```md
# Nome da direção visual

## Produto e público
- O que a aplicação ajuda a pessoa a fazer.
- Contexto de uso, dispositivo prioritário e nível de atenção disponível.

## Direção visual
- Adjetivos que definem a aparência e o tom.
- Referências conceituais, sem depender de marcas ou imagens externas.

## Tokens e tipografia
- Paleta, contraste, escala de espaçamento, bordas, sombras e famílias tipográficas.
- Quando houver valor exato, registrar unidade e uso esperado.

## Layout e responsividade
- Hierarquia de informação, largura, densidade, grids e comportamento mobile.

## Componentes e estados
- Componentes que devem existir; estados vazio, carregando, erro, foco, desabilitado
  e sucesso relevantes para cada fluxo.

## Conteúdo e interação
- Tom da microcopy, rótulos, feedback e interações críticas.

## Acessibilidade
- Requisitos de semântica, teclado, foco, contraste e redução de movimento.

## Restrições
- Decisões negativas explícitas, por exemplo: sem gradientes, sem carrosséis, sem
  elementos decorativos que escondam o progresso.

## Critérios de revisão
- Checklist visual específico do projeto que uma pessoa ou reviewer pode verificar.
```

The parser accepts only UTF-8, at most 32 KiB, and `##` headings from the list. An unknown,
duplicate or missing heading produces a diagnostic in `hx doctor`; it does not prevent
runs that are not UI runs. The first H1 line and the `Direção visual` section form
the design summary, limited to 800 characters.

## 5. Discovery and context

`hx` adds `DesignContract` to the project's loaded context:

```ts
type DesignContract = {
  path: ".ai/design.md";
  title: string;
  summary: string;
  sections: ReadonlyMap<DesignSection, string>;
  diagnostics: readonly DesignDiagnostic[];
};
```

At the start of every run, the catalog contains only `title`, `summary`, existence and
diagnostics. The body does not enter the history automatically. A task is a UI task
when the description includes the `ui` marker or when the workflow/profile declares it as
such; the classification is not decided by the model.

For a valid UI task, the loop loads the whole contract into the context before
planning. Workers that change UI receive the same version limited to 32 KiB, provided
the effective policy allows reading `<projeto>/.ai/design.md`. UI reviewers receive the
contract and the diff. Without permission, the spawn fails before the model, instead of omitting the
contract silently.

In this first phase, `hx run --ui "..."` is the explicit CLI marker. Workflows
can set `ui: true` metadata. Automatic detection may be considered if
the marker results in repeated friction.

## 6. Review and report

The reviewer of a UI task receives an additional instruction to check:

1. adherence to the review criteria and negative constraints;
2. coverage of the declared states for the changed flow;
3. semantics, keyboard focus and contrast where the contract requires them;
4. inconsistencies between the changed UI and the documented tokens/layout.

The run result includes:

```json
{
  "design": {
    "contractPath": ".ai/design.md",
    "title": "Planejador de estudos sóbrio e focado",
    "applied": true,
    "diagnostics": []
  }
}
```

This records the context used; it does not automatically prove visual quality.

## 7. Validation case: operating systems study planner

The first application that exercises this contract is a new sibling repository of `hx`.
It organizes study for an operating systems exam on **2026-10-02**.

### 7.1 Stack and persistence

- React + Vite and TypeScript frontend;
- local Bun + TypeScript backend, with an HTTP API and SQLite;
- offline execution; the SQLite database is local and must not go into Git;
- no login, remote sync or deploy is needed in the first version.

### 7.2 Initial flows

- register operating systems topics and study sessions;
- plan sessions between the current date and 2026-10-02;
- complete/reopen sessions and track progress by topic and by period;
- schedule and record reviews;
- register mock exams, date, result, notes and points to revisit;
- present a dashboard that highlights the next action and the risk of falling behind the plan.

### 7.3 Initial demo contract

- direction: sober, focused, clear and dense without looking administrative;
- priority: next session, progress toward the exam and planning decisions;
- layout: content in a readable column, summary dashboard and forms without excessive
  modals; responsive for desktop and phone use;
- components: simple navigation, session/review/mock-exam cards, textual and
  visual progress, empty/error/loading/focus states;
- accessibility: semantic HTML, visible focus, keyboard, AA contrast and no state
  conveyed by color alone;
- constraints: no gradients, carousels, gamification, decorative animations or an excess
  of competing cards;
- microcopy: direct, in Brazilian Portuguese, action-focused and without guilt language.

The demo repository starts with `<projeto>/.ai/design.md` containing this contract and with a
local domain/API specification before the implementation.

## 8. Implementation slicing

| Increment | Delivery | Exit criterion |
|---|---|---|
| **8a.1 — Model** | parser, `DesignContract` type, diagnostics and `hx doctor` | valid, absent and invalid file have deterministic behavior |
| **8a.2 — Context** | catalog, `--ui` marker and bounded injection into loops/workers | UI task sees the contract; ordinary task does not load the body |
| **8a.3 — Review** | UI checklist and `design` block in the report | reviewer receives contract/diff and run records application |
| **8a.4 — Demo** | local study planner with a filled-in contract | sessions, reviews and mock-exam flows work against the SQLite API |

## 9. Acceptance criteria

| ID | Criterion | How to verify |
|---|---|---|
| F38 | Absent `<projeto>/.ai/design.md` keeps the current behavior; a valid file is discovered without loading the full body. | `test/design/contract.test.ts`: "F38: ausente devolve null…", "F38: catálogo traz título/resumo/diagnósticos, nunca o corpo"; `test/orchestrator/design.test.ts`: "F38: design.md ausente — prompt idêntico…" |
| F39 | The parser accepts the defined format, limits size and emits deterministic diagnostics for invalid sections. | `contract.test.ts`: the 5 tests "F39: …" (valid format, summary ≤ 800, invalid sections, empty section/H1, 32 KiB/UTF-8) |
| F40 | `hx doctor` shows title/summary/diagnostics without printing content outside the contract. | `test/cli.test.ts`: "F40: hx doctor sem .ai/design.md informa ausência", "F40: hx doctor com design.md inválido lista diagnósticos sem imprimir o corpo" |
| F41 | `hx run --ui` and `ui: true` workflows load the contract before planning; ordinary runs do not load it. | `test/orchestrator/design.test.ts`: "F41: hx run --ui carrega o contrato inteiro…", "F41: workflow ui: true…", "F38/F41: run comum com contrato vê só o catálogo…" |
| F42 | A UI worker/reviewer receives the same contract only if its capability allows reading `<projeto>/.ai/design.md`; otherwise, the spawn fails. | `design.test.ts`: "F42: reviewer de UI sem permissão de leitura falha antes do modelo", "F42: worker de UI sem read_paths…", "F42: readAllowed…" |
| F43 | UI review uses the documented constraints, states, accessibility and criteria. | `design.test.ts`: "F43: checklist cobre restrições, estados, acessibilidade e tokens/layout", "F43/F44: reviewer de UI recebe contrato + checklist…" |
| F44 | `report.json` records title, path, diagnostics and whether the contract was applied. | `design.test.ts`: "F44: bloco de report com caminho, título, aplicado e diagnósticos", "F43/F44: …", "U1–U3: …" (inconclusive review/no verdict/rejected) |
| F45 | The demo uses React/Vite + local Bun/SQLite API, has sessions, reviews, mock exams and planning up to 2026-10-02. | inspection of the `os-study-planner` repo (React/Vite + `server/` Bun/SQLite) and `hx doctor --root` (design ok) |
| F46 | The demo meets its `<projeto>/.ai/design.md`, including the sober/focused look, responsiveness and basic accessibility requirements. | `hx run --ui` per screen in the demo with `bun test` + `bun run build` gates green and `report.json` → `design.applied: true`; review against `<projeto>/.ai/design.md` |

## 10. Later phases

1. More ergonomic deterministic classification of UI tasks, if `--ui` becomes
   repetitive.
2. Preview/screenshot and visual evaluation, only after defining a reproducible environment.
3. Export of tokens to framework formats, if multiple projects repeat the
   same tokens.
4. Visual editor, integration with design tools or a component library,
   only with concrete demand.

## 11. Implementation decisions (8a.1–8a.3)

Where the text above was ambiguous, the implementation chose the smallest reversible default:

- **UI marker:** only `hx run --ui` and `ui: true` on the `Workflow` object. The `ui`
  marker inside the task description is not interpreted (avoids false positives in free
  text); it can be added later.
- **Invalid contract in a UI task:** the run does not fail; the body is not injected,
  `design.applied = false`, the diagnostics go to `report.json` and the
  `design_not_applied` event is emitted. Runs without UI see only the catalog.
- **Catalog:** enters every context block when the file exists (title, summary,
  diagnostics, no body). When absent, the prompt is byte for byte what it was before.
- **Permission (F42):** a UI worker requires the effective `read_paths` (policy ∩
  grant) to cover `<projeto>/.ai/design.md`; a UI reviewer with explicit `tools` requires `read_file`.
  In both, the error is thrown before any call to the model.
- **Reviewer's diff:** the reviewer receives the contract and the checklist inline and is instructed to
  read the change with `git diff` (as it already did); the diff is not precomputed in the prompt.
- **report.json:** its own `design` key (only when there is a contract or the task is a UI task),
  with `review` whenever the UI reviewer ran: `{ checklist: true, approved, status }`.
  With a verdict, `approved: true|false` and `status: "approved"|"rejected"` (previous
  format preserved). Without a conclusion, `approved: null` and `status: "inconclusive"`
  (with `reason`: `max_iterations`, `budget_exceeded`, `interrupted`…) or
  `status: "no_verdict"` (no APROVADO/REPROVADO on the 1st line). The run continues in both
  cases (gates have already passed), but the report records that the checklist did not conclude.
- **UI reviewer budget:** the UI review uses
  `max(max_iterations do perfil, [validation] ui_review_max_iterations)` (default 30);
  the ordinary review keeps the profile's `max_iterations`. Reason: in the 1st real `hx run --ui`
  the default reviewer (12) ran out of iterations reading contract + checklist + diff;
  a floor only on the UI review does not inflate the ordinary review and is reverted with one key.
  `runWorkflow` does not write `report.json` today; the block is restricted to `hx run`.
- **Diagnostics:** stable codes `too_large`, `invalid_utf8`, `missing_title`,
  `unknown_section`, `duplicate_section`, `out_of_order`, `missing_section`,
  `empty_section` (and `absent` in the report). Summary = `título — Direção visual`, whitespace
  collapsed, cut at 800 characters.
