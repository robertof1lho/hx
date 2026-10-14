# ADR-0017: Declarative web design contract

- **Status:** accepted
- **Date:** 2026-09-14
- **Related:** ADR-0001, ADR-0002, ADR-0003, ADR-0014, ADR-0016

## Context

`hx` receives web product tasks in which the visual direction usually exists only
in the conversation: tone, density, typography, components, states and constraints. An agent
can implement the functional requirements and still produce a visually
incoherent, generic interface, or one incompatible with the project's explicit preferences.

Long prompts repeated in every task are not a reviewable source of truth. A
complete design system in code would also be premature: the harness should not impose a
CSS library, framework or its own rendering layer on every project.

## Decision

Web projects may declare an optional **design contract** in `<projeto>/.ai/design.md`.
The file is versioned Markdown, human-readable and structured in fixed sections.
It records the project's visual intent and verifiable criteria; it does not generate CSS,
does not replace product specifications and does not change tools by itself.

The contract is loaded through progressive disclosure:

1. the context catalog says that the project has a design contract and presents
   a short summary;
2. tasks that create or change the interface must open the file before planning;
3. the relevant excerpt is included in the context of UI implementers and reviewers;
4. the reviewer evaluates adherence to the contract in addition to the functional gates.

The absence of `<projeto>/.ai/design.md` preserves `hx`'s current behavior. The file is
project context, not a security boundary: permissions remain defined
by the workers' effective capabilities and by the sandbox.

## Alternatives considered

| Option | Why not |
|---|---|
| Visual direction only in the task prompt | loses context between runs, is not auditable and encourages repetition |
| Mandatory tokens in JSON/TOML | rigid for qualitative intent and uncomfortable for human authoring |
| Automatically generate a design system/code | creates undue coupling to a framework and goes beyond the role of a contract |
| Allow a free format without sections | reduces comparability, discovery and systematic review |

## Consequences

**Positive:** the visual direction is versioned with the project; tasks and reviews use
the same source of truth; the interface can be evaluated against explicit constraints;
the contract works with React, static HTML or any other frontend.

**Costs:** the contract requires maintenance when the direction changes; some qualitative
requirements still require human or visual inspection; the first implementation
will need to limit size and provide a summary without losing important negative rules.

**Not decided here:** screenshot generation, visual evaluation by a model, component
library, graphical editor, token export and Figma synchronization. These
items are only considered when repeated use of the contract reveals a real bottleneck.
