---
name: frontend-web
description: Build, restyle or review a web interface with deliberate craft — type, surfaces, states, motion — held to the project's design contract. Use when a task creates or changes UI (components, pages, styling, animation); when a project needs its `.ai/design.md` written; when reviewing a UI diff.
---
# Frontend web: the contract first, then craft

**Where you are.** A task touches a web interface. With `hx run --ui` the whole contract is
already in your prompt as `<design_contract>`, and the reviewer will check your diff against
it: the `Critérios de revisão` and `Restrições` sections, the states in `Componentes e
estados`, the `Acessibilidade` requirements, the tokens and layout. In other runs the
project catalog only says whether `.ai/design.md` exists; open it with `read_file` before
planning any UI change.

**Precedence.** The project's contract wins, then the project's existing code, then the
defaults in this skill. Work inside the styling system, component primitive and motion
library the project already has; this skill fills gaps, it never replaces a choice the
project made.

**Tools.** `read_file`, `grep` and `find_files` audit the code; `write_file` and `edit_file`
change it inside the task's `Change` scope; `run_command` runs the build and test gates from
`<run_context>`; `note_append` keeps the audit and the direction across compaction;
`skill_open("frontend-web", file="<name>.md")` opens the reference files named below.

## Procedure

1. **Load the contract.** Use `<design_contract>` or `read_file(".ai/design.md")`.
   *Done when:* you can state the fonts, the color tokens and accent budget, the radius and
   elevation rules, the motion rules and every negative rule in `Restrições`, or you have
   confirmed there is no contract. A task that asks for the contract itself, or a UI task
   in a project without one whose `Change` scope includes `.ai/design.md`, branches to
   `design-contract.md` and comes back here afterwards.
2. **Audit the existing system.** Read `package.json` and the token sources (`globals.css`,
   `tailwind.config.*`, theme files), the font loading, the component directory
   (`components/ui/` or equivalent), the motion library in use, and the two or three most
   polished existing screens. `note_append` one line per finding with its path.
   *Done when:* you know, with a file path for each, the styling system, the component
   primitive, the icon set, the motion library (or that there is none) and the class or
   token for canvas, surface, text and accent.
3. **Commit to a direction** (new screens only; a change to an existing screen inherits its
   direction). Write one sentence naming the point of view (e.g. "dense, quiet work tool:
   one accent, hairline elevation, no entrance motion beyond fades") and `note_append` it.
   Intentionality over intensity: a minimal direction is executed through exact spacing and
   type, a maximalist one through elaborate effects, never a generic middle.
   *Done when:* the sentence is recorded and agrees with the contract.
4. **Build.** Reuse the project's components before writing new ones; extract a shared
   component on the third repetition. Apply `craft.md` for type, surfaces, layout and touch
   targets. Implement every state the contract lists for the changed flow, plus loading,
   empty, error, disabled, hover, focus-visible and pressed for each interactive element.
   *Done when:* each changed component renders each of its states, with tokens from the
   contract or the existing code (no new hard-coded colors, fonts or radii).
5. **Add motion.** Open `motion.md` when the change animates anything. Motion explains a
   change of state; it is interruptible, uses only `transform`, `opacity` and `filter`, and
   honours reduced motion.
   *Done when:* each animation names the state change it explains and has a reduced-motion
   path.
6. **Source components** only when the task asks for a showcase effect the project lacks
   (animated hero, scroll effect, shader background). Open `component-sources.md` first: it
   covers network, licensing and adaptation.
   *Done when:* the adopted component uses the project's tokens and its license obligation
   is met, or you built it locally instead.
7. **Verify.** Run the build and test gates with `run_command`. Walk the review checklist
   at the end of `craft.md` over every changed file, then the contract's
   `Critérios de revisão`.
   *Done when:* the gates are green and every checklist item is met or appears in the
   report as a deliberate deviation, with its reason.

**Hand back:** in the final report, map each `Criteria` row to its evidence (file:line, the
command that ran green), state the direction sentence for new screens, and list every
deviation from the contract and every third-party component with its source and license.

## Reviewing a UI diff

Read `<design_contract>` (or `.ai/design.md`), then apply the checklist at the end of
`craft.md` and the motion rules in `motion.md` to the diff. A finding cites file:line and
the rule it breaks; a contract violation outranks a craft default.

## Exploring layouts

When the task asks for alternatives, build variants that differ in structure (information
order, navigation, density), never in color alone; let every variant render the same data,
loaded once; merge the strongest parts into one winner and ship only the winner, with the
variant switcher removed.
