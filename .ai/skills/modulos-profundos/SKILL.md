---
name: modulos-profundos
description: Deep-module design check for a change inside a task: keep a small interface over a lot of behaviour. Use when about to add an export, public function, parameter or new module; when new behaviour has no obvious home; when a test seems to need a module's internals; when one change forces edits to several modules in lockstep.
---
# Deep modules

A module's **interface** is everything a caller must know to use it correctly: the signature,
plus invariants, call order, error modes and required setup. A module is **deep** when callers get
a lot of behaviour per fact they must learn, **shallow** when the interface is almost as large as
what it hides. Apply this inside your task: `Scope` → `Change` bounds what you may reshape, and the
reviewer reads your diff for interface growth.

## 1. Locate the behaviour

1. Name the behaviour you are adding in one sentence.
2. `grep` (or `lsp_references`) for the modules that already own related knowledge and read their
   exports. Group by knowledge, not by execution order: a decision that "parse", "apply" and
   "report" steps all need belongs in one module.
3. Pick the module whose existing responsibility the sentence fits. A new module needs no fitting
   owner plus more than one caller or an independent reason to change.
4. `grep` the imports you add: `kernel/` and `tools/` never import from `orchestrator/`
   (`AGENTS.md`, layer boundaries), and no gate checks it for you.

**Done when:** you can name the owner and why in one sentence, and new imports point inward.

## 2. Check every interface element

For each new export, public function, parameter or option:

- **Generality:** more than one caller needs it now. Prefer the simplest interface that covers
  all current callers; a parameter only one caller sets is a special case, so put it in that caller.
- **Leak:** a caller uses it correctly without knowing formats, storage, call order, setup steps
  or mode flags. When it must know, move that knowledge inside the module.
- **Pull complexity down:** the module picks the default, normalizes the input and handles the
  edge case, so callers do not repeat it. Define errors out of existence where the semantics
  allow (e.g. "remove" succeeds when the item is already gone); in a tool, failures are returned
  as `ERROR:` / `BLOCKED:` text, never thrown.
- **Deletion test:** imagine deleting the function or wrapper. If its complexity vanishes, it was
  a pass-through: inline it. If complexity reappears in every caller, it earns its place.
- **Name:** hard to name precisely, or explainable only by describing what is beneath it, means
  it hides nothing yet: merge or move it.

**Done when:** every new interface element passes generality, leak and deletion, or is gone.

## 3. Design it twice (new module or new exported interface only)

1. Sketch two radically different interfaces, a few lines each: one with the fewest entry
   points, one that makes the most common call trivial. For each: signature, one call site,
   what it hides.
2. Choose by depth (behaviour per fact learned), locality (where future change lands) and test
   surface; a hybrid names what it took from each.

**Done when:** both sketches and the reason for the winner are in your notes.

## 4. Place the seam and the tests

1. Accept dependencies instead of creating them; keep no global state, so collaborators such as
   a budget or a log arrive injected.
2. Add a seam (an injected interface) only where something really varies across it: two adapters
   make a real seam, as `Operations` (`src/operations/local.ts`) has local, jail, ssh and
   container; one adapter is just indirection.
3. Test through the module's public interface, driven by the `tdd` skill. A test that can reach
   the behaviour only by opening the module means the interface is incomplete: extend it for
   real callers, not for the test.
4. Deepening inside `Change` moves the tests to the new interface and deletes the ones that
   pinned the old shallow pieces.

**Done when:** your tests call only names production code uses, and no seam has one adapter.

## 5. Record and report

1. A design choice the diff does not make obvious (owner chosen, parameter rejected, functions
   merged, the step-3 winner) goes in one line through `note_append` (the planner: in the plan
   file) and into the final report's assumptions, so the reviewer sees the reasoning.
2. A deepening that needs files outside `Change` is a proposal, not an edit: name the files, the
   friction you observed and the concrete change it would make easier. Skip proposals without
   that change; speculative abstractions cost more than they return.
3. A seam decision that will be hard to reverse, or a deepening rejected for a lasting reason, is
   flagged in the report as an ADR candidate (the `adr` skill records it).

**Done when:** every non-obvious interface decision appears in the report and every
out-of-scope deepening appears as a proposal with its concrete payoff.

## Red flags

| Signal | Usual fix |
|---|---|
| Pass-through function or parameter threaded through layers that ignore it | inline, or inject where used |
| Same decision (format, limit, ordering) in several modules | one owner; others call it |
| Comment that restates code, or a long comment explaining how to call | move the contract into the interface |
