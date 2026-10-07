# Writing prompts and skills for hx

The full standard is `.ai/PROMPTING.md` in the hx repository; this is the working checklist.

## Prompts (profiles, skills, prompt strings in code)

- English for everything the model reads as instruction; Brazilian Portuguese for operator
  output; TAREFA headings are English too (`Goal`, `Context`, `Scope`, `Criteria`, `Done when`, `Report`).
- Describe the target behaviour. A prohibition only as a hard guardrail, paired with what to
  do instead.
- Every step ends on a checkable completion criterion; exploration has an explicit stop.
- One meaning, one place: run facts live in `<run_context>` (never restate allowlists, gates
  or budgets), procedures in skills, the role in the profile.
- Protocol tokens are exact: `APPROVED`/`REJECTED` first line, `ERROR:`/`BLOCKED:` tool
  prefixes, block tags in snake_case.
- Delete any sentence that does not change behaviour versus the model's default. Short beats
  complete-but-ignored.
- Give the reason behind a rule when it is not obvious; the model generalises from reasons.

## Skills

A skill is a procedure loaded on demand: `.ai/skills/<name>/SKILL.md`, plus optional sibling
files for branches only some runs need.

1. **Description is the trigger.** English, front-load the leading verb, one trigger per
   distinct branch ("Use when …; when …"). The model sees only name + description until it
   opens the skill. `name`: at most 64 characters, lowercase letters, digits and hyphens, equal
   to the folder name. `description`: at most 1024 characters (the hx catalog cuts at 400), no
   XML tags, with a "Use when" clause.
2. **Body**: where the agent is in the run, which hx tools it uses, then the procedure as
   numbered steps with *Done when* criteria, then reference. Name the tools the agent actually
   has; tie the output to the task's `Criteria` and the final report.
3. **Progressive disclosure.** Keep `SKILL.md` short (well under 150 lines); move branch-only
   material to a sibling file and point to it with
   `skill_open("<skill>", file="<file>.md")`. The body stays under 500 lines; references stay
   one level deep (a sibling file never points to another sibling); any file over 100 lines
   opens with a `## Contents` section listing its sections.
4. **One skill, one procedure.** Before creating, search `.ai/skills/` and the default list in
   the `hx` skill; extend an existing skill instead of adding a near-duplicate.
5. **Names are stable identifiers.** Renaming breaks `eager_skills` and worker policies.
6. **Verify.** `hx wiki lint` enforces the rules in items 1 and 3 for `.ai/skills/` and
   `.ai/agents/`; `hx doctor` lists it under `skills:`; run a task that should trigger it and check
   in the trace that `skill_open` happened and the steps were followed.

## Where skills live (later layers win by name)

built-in defaults < `.hx/lib/skills/` (pinned release) < `~/.hx/skills/` (user) <
`.ai/skills/` (project).
