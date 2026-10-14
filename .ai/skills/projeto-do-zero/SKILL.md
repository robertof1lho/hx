---
name: projeto-do-zero
description: Project from zero - interview the person about a new project (goal, users, first-version features, stack, constraints, deploy), propose defaults, and write the vision SPEC, the stack ADRs, AGENTS.md, the gates and a scaffold task. Use when a repository holds only the hx files and someone describes what to build; when `hx onboard` runs in new-project mode.
---
# Project from zero

A new project starts with decisions, not code. This skill turns a free-text description into
the few decisions every later run depends on, then writes them where hx reads them: the vision
as a SPEC, each stack choice as an ADR, the working rules in AGENTS.md, done as gates, and the
first code as a task for a normal implement run. Under `hx onboard` the interview happens in two
runs: the first writes questions, the CLI collects answers, the second writes the foundation.

## Interview

1. **Map the description to six topics**: product goal, users, first-version features, preferred
   stack, constraints (budget, deadline, compliance, hosting), deploy target. *Done when* each
   topic is marked answered or open.
2. **Ask only the open topics**, at most 8 questions, short, in Brazilian Portuguese, one topic
   each. Every question carries a default: a mainstream, well-documented choice that fits the
   description (for a web API, a typed language with its standard test runner; for a CLI, a
   single binary or a script with no service to run). *Done when* every open topic has one
   question with a default.

## Foundation

1. **Settle each choice.** An answer wins; an empty answer takes the default; a contradiction
   between answers takes the narrower scope and goes into the SPEC's risks. *Done when* each
   topic has one decision and its reason.
2. **Vision SPEC.** Problem = the product goal and its users; Decisions cite the ADRs; the
   first-version features are criteria rows, each with a `Como se verifica` a test or a command
   can answer; everything else the person mentioned goes under out of scope as the backlog.
   *Done when* the SPEC passes the `wiki` skill's SPEC checklist.
3. **One ADR per stack choice** (language and runtime, framework, test tool, deploy target),
   status `proposta`, with the alternatives the person or you weighed. A choice that is cheap to
   change later (a lint rule) is a line in AGENTS.md instead. *Done when* every hard-to-reverse
   choice has its ADR.
4. **AGENTS.md.** Replace every TODO: what the project is, the check command, the planned
   top-level directories, the conventions of the chosen stack. *Done when* no TODO line is left.
5. **Gates.** The commands that define done for the stack (tests first, then types and lint),
   each runnable without a network or a service. They are run after the scaffold exists, and those
   that run are configured as gates. *Done when* each gate is one command.
6. **Scaffold task** in the `docs/templates/TAREFA.md` shape, in English: the minimal skeleton
   (manifest, one module, one passing test, the gate commands working), nothing from the
   features yet. Criteria: each gate command exits 0, the test file exists and passes. *Done
   when* an implementer who sees only the task and the repository can finish it without a
   design choice.

The scaffold runs as its own `hx run`, which the end of `hx onboard` hands to Claude Code (or
prints as a command): the ADRs stay `proposta` until the person accepts them, and code built on a
rejected stack is wasted, so the person decides when it starts.
