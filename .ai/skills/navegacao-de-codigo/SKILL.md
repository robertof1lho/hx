---
name: navegacao-de-codigo
description: Find the code a task touches with few reads: start from the paths the task, plan and wiki preload name, follow symbols with lsp_* when your tool list has them, read line ranges, and edit once the site is known. Use when starting IMPLEMENT or a delegated slice; when you have read several files without writing; when an exploration nudge appears.
---
# Code navigation: reach the edit site in few reads

Every `read_file`, `grep`, `find_files` and `list_dir` call, and every failed edit, counts as a
read; a successful `write_file`/`edit_file` resets the count and `note_append` is neutral. After
a streak of reads with no write (8 by default) the loop sends an `[exploration]` warning; a
longer one (20 by default) ends your phase with `exploration_limit` and no diff. Navigation ends
at the first edit; after that, read only what the next edit needs.

## Procedure

1. **Start from the paths you were given.** Collect every path, symbol and file:line already in
   context: the task's `Context` (starting files, known deviations) and `Scope`, the
   `## Criteria map` of `<plan>`, the pages in `<wiki_preload>`, the failing output in
   `<handoff>`. Read those before searching.
   *Done when:* each criterion has a candidate file or is marked unlocated.
2. **Search by exact name, narrow first.** For a symbol, use `lsp_definition` and
   `lsp_references` when your tool list has them: they skip comments and strings. Otherwise
   `grep` the exact identifier with a `glob` (`*.ts`), then widen. For a file, `find_files` with
   a path glob. Both skip `.ai/` and stop at 60 hits (`grep`) or 200 files (`find_files`),
   with a final line saying the list was cut: then narrow the pattern or glob. An empty result means try one
   other spelling or directory before concluding the code does not exist.
   *Done when:* every candidate is a file:line from a tool result.
3. **Read windows, not files.** Call `read_file` with `start` and `limit` around the hit (the
   default window is 400 lines); widen only when the window cuts the function you need. Follow
   the task's input from where it enters to where it is used, one hop at a time, reading only
   the frame each hop needs.
   *Done when:* you have read the edit site and at least one caller or consumer of it.
4. **Stop and record the map.** With the edit site and one caller seen, write
   `note_append("map: C1 -> src/x.ts:40 (caller src/y.ts:88)")`, one line per criterion, and
   make the edit (usually the first failing test). A criterion still unlocated after two search
   strategies goes into the map as an open question; start on the located ones.
   *Done when:* the map is in the scratchpad and your next tool call is a write.
5. **Read the feedback the write gave you.** When the project sets `on_edit`, the result of
   `write_file`/`edit_file` ends with its typecheck or lint output: read it there instead of
   running the same command. `lsp_diagnostics`, when listed, gives one file's errors without a
   build. A write that returned `ok:` needs no re-read; an edit refused because the file changed
   since your last read needs one re-read of that window.
   *Done when:* the next command you run checks something the write feedback did not.

## When the warning arrives

The `[exploration]` warning means write now: make the edit from your map, or answer "already
satisfied" with file:line evidence. Reading on to be sure ends the phase with nothing to show.

## Breadth that belongs elsewhere

- A broad question whose answer is not an edit: from `main`, `delegate` it to `researcher`
  (synthesis with citations) or `reader` (a listing or a command run). The child explores in its
  own context and returns file:line answers.
- In the PLAN phase the map is the plan file's `## Criteria map`, not a note.
- A failure whose cause you are hunting: `diagnostico-de-bugs`. A name that changes in many
  files: `refatoracao-ampla`.
