---
name: hx-writing-prompts
description: Write or edit text that hx sends to a model - a skill, a profile body, AGENTS.md, a task, a tool description or a prompt string in src/ - to the .ai/PROMPTING.md standard, and prove it changes behaviour. Use when creating or editing a SKILL.md or its support files; when editing a profile body, AGENTS.md or a prompt string in code; when a skill does not fire or is not followed.
audience: operator
---
# Writing prompts and skills for hx

`.ai/PROMPTING.md` is the standard: language, `<run_context>`, protocol tokens, profile and
skill shape, writing rules. Read it before the first edit; this skill is the procedure that
applies it. Inside a run you work with `read_file`, `grep`, `edit_file`, `run_command` and
`skill_open`; from Claude Code or Codex, with their file tools and a shell.

## Steps

1. **Find the one home for the text.** Run facts (commands, gates, budget, paths) live in
   `<run_context>` and are never restated; a procedure lives in a skill; a role in a profile;
   project knowledge in `docs/`; a rule a regex, lint or gate can check lives in code. Search
   `.ai/skills/`, `.ai/agents/` and the `skills:` list of `hx doctor`, and extend an existing
   skill before adding a near-duplicate. Done when you have named the single file that will hold
   the text.
2. **Establish the failure.** Quote what the agent does today without the text: a trace
   (`hx-observing-runs`), a reviewer note, or `hx eval skills <skill> --arms with,without`. If the
   control run already behaves, there is nothing to write. Done when you hold the quoted failing
   behaviour, or a sentence saying the text adds a new capability.
3. **Match the form to the failure.**

   | Observed failure | Write |
   |---|---|
   | output has the wrong shape | a positive contract: the parts of the output, in order |
   | a required element is missing | a required slot in the template the agent fills |
   | a known rule is skipped under pressure | the rule as a hard guardrail, paired with the positive target and its reason |
   | behaviour should depend on a condition | a conditional on an observable predicate ("when `<handoff>` is present, …") |

   Done when each failure from step 2 has one form.
4. **Write it.**
   - **Description** (skills and profiles): front-load the leading word; one clause of what it
     does, then `Use when …; when …` with one trigger per distinct branch. Keep the workflow out
     of it: an agent that reads a summarised workflow follows the summary and skips the body.
   - **Body**: where the agent is in the run, which hx tools it uses, numbered steps that each
     end on a checkable *Done when*, then reference. Name only tools the agent has, and tie the
     output to the task's `Criteria` and the final report.
   - **Profile body**: the six sections of `PROMPTING.md` in order (see `hx-creating-agents`).
   - **Tool description or result string**: when to use the tool, the input shape, the failures
     the agent can fix itself; failures start with `ERROR:` or `BLOCKED:`. Internals, retries and
     caching stay in code.
   - Write for the smallest model that reads it (`reader`, `researcher` run on a cheap model):
     action words, the target behaviour stated positively, examples in the exact runtime shape.
   - Give the reason behind a rule that is not obvious; the model generalises from reasons.

   Done when every step in the body has a *Done when*.
5. **Prune.** For each sentence ask whether it changes behaviour versus the model's default;
   delete the whole sentence when it does not. Replace a restated command, flag list or config
   value with a pointer to where it lives. Move material only some branches need into a sibling
   file, opened with `skill_open("<skill>", file="<file>.md")` and pointed at from `SKILL.md`.
   Done when every remaining line passes the test.
6. **Verify.** `hx wiki lint` (rules below) is clean for the file; `hx doctor` lists the skill or
   profile; one run where it should fire shows a `skill_open` of it in `events.jsonl` and its
   steps followed. For text that shapes behaviour, compare 5 or more runs with and without it
   (`hx eval skills <skill> --repeat 5`, scenarios in `evals/skills/<skill>/`) and read every
   flagged output yourself; `hx-measuring-changes` has the mechanics (oracles, k, fixed model,
   baseline). Inside a run an agent rarely opens a skill from the catalog alone (ADR-0032): make
   it eager, or name it in the profile body or in the text hx generates for the task. Done when
   lint is clean and you hold one trace as evidence.

## Lint rules (`hx wiki lint`, for `.ai/skills/` and `.ai/agents/`)

| Rule | Limit |
|---|---|
| `name` | ≤ 64 characters, lowercase letters, digits and hyphens, without "claude" or "anthropic"; equal to the skill folder or the profile file stem |
| `description` | ≤ 1024 characters (the catalog cuts at 400, so keep the triggers inside 400), no XML tags, contains `Use when` |
| body | under 500 lines; aim for well under 150 |
| support files | one level deep: a sibling file never points at another sibling |
| any file over 100 lines | its first `##` section is `## Contents` listing the sections |

Skill names are stable identifiers: renaming breaks `eager_skills`, worker `skills` lists and
tests that load the skill by name.
