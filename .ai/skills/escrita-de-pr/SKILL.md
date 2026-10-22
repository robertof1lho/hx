---
name: escrita-de-pr
description: Write a pull request or merge commit title and body from facts already gathered (task, run report, diff stat, commits, recent commit subjects), in the repository's commit style and language, never inventing evidence. Use when you are the pr-writer delivering an approved run; when you write a commit message and its title must follow the repository's style.
---
# Writing a PR (or a commit message)

**Stakes.** The title lands in `git log` for good and the body is what a reviewer reads before
the diff. A criterion or a test command in the body that the run never produced is a false claim
in the project's history; a section that says "no source" is not.

**Inputs.** As `pr-writer`: the blocks `<task>`, `## Run report`, `## Diff stat`,
`## Commits of the run`, `## Recent commit subjects on the target` and, when present,
`## Linked issue`. As `manager` writing a `commit` message: your own task and diff, and the
subjects you can read; apply only steps 1 and 2.

## Procedure

1. **Detect the style and the language.** Read the recent subjects. When most match
   `type(scope): text` or `type: text` (`feat`, `fix`, `chore`, `docs`, `refactor`, `test`,
   `perf`, `ci`, `build`), the repository uses conventional commits: reuse its types and its
   scopes. Otherwise copy the dominant shape (capitalised imperative, ticket prefix, …). The
   language is the language of those subjects: Portuguese subjects mean a Brazilian Portuguese
   title and body, headings included.
   *Done when:* you can name the style (conventional or the observed shape) and the language.
   With no subjects, use conventional commits in English.
2. **Write the title.** One line, at most 72 characters, in that style and language, saying what
   the change does for its user, not how (`feat(integrate): entrega por PR com texto do
   pr-writer`). No trailing period, no run id, no issue number.
   *Done when:* the title fits in 72 characters and matches step 1.
3. **Write the body sections, in this order,** with the headings in the repository's language
   (Portuguese in parentheses):
   - **Summary** (`Resumo`): what changed and why, 2 to 4 lines, from `Goal` and the report.
   - **Changes** (`Mudanças`): bullets grouped by area (directory or module), each naming the
     files from the diff stat and what changed in them.
   - **Criteria** (`Critérios`): table `| # | Criterion | Evidence |` (`| # | Critério |
     Evidência |`), one row per criterion of the report, evidence copied from it. No criteria in
     the report: one line saying the report lists none.
   - **Risks and rollback** (`Riscos e reversão`): what could break and how to undo it (revert of
     the merge commit, a config key to turn off), from the diff and the report's warnings.
   - **How to test** (`Como testar`): the gate commands and the `How to verify` commands from the
     task or the report, in a fenced block.
   - The issue line from `## Linked issue` (`Closes #n` or `Refs #n`), alone, as the last line.
   *Done when:* every section exists and every fact in it traces to one of the inputs.
4. **Fit the mode.** For `MERGE_MESSAGE` (the text goes under the merge subject), keep the same
   sections but compress `Changes` to one line per area and drop `How to test` when it only
   repeats the gates.
   *Done when:* the body suits the phase named in `<run_context>`.

## Output

As `pr-writer`: only `{"title": "...", "body": "..."}` through `complete_task`. As `manager`:
the title from step 2 is the first line of the `commit` message.
