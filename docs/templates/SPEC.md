# SPEC-{{NUMBER}} — {{TITLE}}

- **Status:** proposed
- **Date:** {{DATE}}
- **Depends on:**
- **Sources:**

## 1. Problem
What fails or is missing today, with evidence (file:line, run, report). No solution here.

## 2. Domain
- **Context:** <bounded context listed in docs/domain/mapa-de-contextos.md; — if the project has only one>
- **Terms:** <glossary terms the spec uses or creates, comma-separated>

Optional domain story: numbered sentences in the vocabulary of the terms (actor, verb, object).
A new term enters the glossary (.ai/CONTEXT.md) through the modelo-de-dominio skill.

## 3. Decisions
Each decision with an ID (D1, D2…) and its why. One that is expensive to reverse becomes an ADR and is cited here.

## 4. Model (optional)
Only when the spec creates or changes a business rule; otherwise, delete the section. One table
per aggregate, and each invariant cites the ID of the criterion that verifies it.

### Aggregate <Name>
| Invariant | Command | Event | States |
|---|---|---|---|
| <rule that never breaks> (F1) | <action that protects it> | <fact in the past tense> | <state → state> |

## 5. Acceptance criteria
Behavior may follow the EARS form: WHEN <trigger>, THE SYSTEM SHALL <response>.

| # | Criterion | How to verify |
|---|---|---|
| F1 | <observable behavior> | <named test, command with expected output, or file:line> |

## 6. Plan (optional)
Only when the work splits into tasks; otherwise, delete the section. Every criterion lands in a
task; tasks of the same wave (same dependencies satisfied) do not change the same file.

| T# | Criteria | Change | Depends |
|---|---|---|---|
| T1 | F1 | <files the task changes> | — |

## 7. Out of scope
What this spec deliberately does not do, and the trigger to do it later.

## 8. Risks and open questions
What can still change the decision. A question only the product owner can answer goes here.
