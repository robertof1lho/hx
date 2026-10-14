# ADR-0003: The orchestrator is deterministic code

- **Status:** accepted
- **Date:** 2026-08-30

## Context
It is possible to let an LLM decide the next workflow step (a "supervisor agent"). That
costs tokens at every transition, is non-deterministic, hard to test, and turns
budget control into a suggestion.

## Decision
The state machine (`IMPLEMENT → VALIDATE → CORRECT ↺ → REVIEW → DONE`) is pure Python.
No model decides a transition, retry, escalation or stop. Models are called
**inside** the states.

## Alternatives considered
| Option | Quality | Cost | Latency | Maintenance |
|---|---|---|---|---|
| LLM supervisor | variable | +1 call per transition | worse | hard to test |
| Declarative graph (framework) | good | low | good | dependency + DSL to learn |
| State machine in code | predictable | zero | best | **testable offline** |

## Consequences
Easy: testing the whole flow with a fake LLM; guaranteeing that the budget is obeyed.
Hard: very dynamic flows require editing code — accepted, it is the desired behavior.
Reversal: a state could consult an LLM for routing without changing the rest.
