---
name: refatoracao-ampla
description: Rename, move, delete or change the signature of a symbol used across files without stale callers or behaviour change: inventory every use, change in batches that still compile, prove zero hits for the old name. Use when a change renames, moves or deletes an exported symbol, file, route or config key; when a signature change reaches more than one file.
---
# Wide refactor: no stale caller, no behaviour change

A rename, move, delete or signature change is done when the old form has no use left except the
ones you decided to keep, the gates are green, and no test assertion changed. Behaviour stays as
it was: a bug or improvement you notice on the way goes to `note_append("noticed: <file:line>
<issue>")` and the report, not into this diff.

## Procedure

1. **Inventory every use.** Start at the declaration: `lsp_references` on it when your tool list
   has it. Then `grep` the exact old name anyway, because a language server misses text: route
   and event names, config keys, dynamic imports, CLI flags, test fixtures and snapshots, docs
   and wiki pages, comments that cite a path, re-exports. Search the variants too: other case
   styles (`fooBar`, `foo_bar`, `foo-bar`, `FOO_BAR`), the plural, and for a moved file its path
   without extension. `grep` skips `.ai/` (profiles, skills, hooks) and stops at 60 hits (a
   final line says the list was cut): read `.ai/` with `list_dir`/`read_file` when the name could live there, and split a
   full page of hits by directory or `glob`.
   *Done when:* `note_append("inventory: <old> -> <n> sites")` lists every hit as file:line,
   each marked change, keep (with the reason) or not-a-use.
2. **Choose the shape.** Swap directly when every use is in this repository and inside `Change`.
   Use expand-migrate-contract when a use is out of your reach (a published API, a persisted key
   or file format, another service, a `Keep` file): add the new form beside the old, move the
   uses you own, and remove the old form only when the task asks; otherwise it stays as a
   documented alias. An alias the task did not ask for is scope you added.
   *Done when:* `note_append("ruling: <direct|expand-contract> because <use out of reach>")`.
3. **Change in batches that build.** Move the declaration and its uses one group at a time (a
   module, a directory) and run the typecheck, or the narrowest gate from `<run_context>`, after
   each batch. The type checker finds a missed caller in typed code for free; it is blind to
   strings and dynamic lookups, which only the inventory covers. In tests, change only the lines
   that name the old symbol or path; assertions and expected values stay as they were. A test
   whose expectation has to change means behaviour changed: stop and report it.
   *Done when:* every batch ended with a green typecheck and every change-marked site is done.
4. **Move what points at the code.** Comments that link code to elsewhere move with it (for
   example `// paridade:` and `// decisão: ADR-NNNN`). When your context has a `<wiki>` block, update
   every `docs/` page that cites a moved or deleted path: the `wiki-regressao` gate fails on a
   cited path that no longer exists.
   *Done when:* no comment, doc or config line in the inventory still points at the old form.
5. **Prove zero.** `grep` the old name and every variant again. The only hits left are the
   keep-marked ones. Then run every gate from `<run_context>`.
   *Done when:* the second inventory equals the keep list and the gates are green.

## Report

Add to your profile's report: the inventory (sites changed, sites kept and why), the shape and
its reason, the patterns of the zero-hit searches you ran, and every alias or doc left behind
for a later contract step.

## Planning a refactor

A planner or manager whose step renames, moves or deletes a shared name writes
"follow `refatoracao-ampla`" into that step or assignment, so the implementer opens it.

## Outside this skill

Where the new boundary or interface goes: `modulos-profundos`. Renaming a domain term:
`modelo-de-dominio`. Ordering the slices of a larger change: `planejamento`. A merge stopped on
`CONFLICT:`: `conflitos-de-merge`.
