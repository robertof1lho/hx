---
name: modulos-profundos
description: Deep-module design check for a change inside an hx task: keep a small interface over a lot of behaviour. Use when about to add a public function, export or parameter; when deciding which module a new behaviour belongs to; when a test seems to need a module's internals.
---
# Deep modules

A deep module hides a lot of behaviour behind a small interface. A shallow one exposes almost
as much in its interface as it holds inside, so callers pay to learn it and gain little. You
apply this inside the task you received: the `Scope` heading (`Change`) bounds what you may
reshape, and the reviewer reads your diff for interface growth.

## 1. Locate the behaviour

1. Name the behaviour you are adding in one sentence.
2. `grep` for the modules that already own related behaviour, and read their exports.
3. Pick the module whose existing responsibility the sentence fits. A new module is justified
   only when none fits and the behaviour has more than one caller or a clear reason to change
   independently.

**Done when:** you can name the owning module and say in one sentence why it owns this.

## 2. Check the interface change

For each new export, public function or parameter, answer:

- **Generality:** does more than one caller need it, now? A parameter that one caller uses is
  speculative; put the special case in that caller.
- **Leak:** can a caller use it correctly without knowing how the module works inside? If not,
  move the knowledge inside the module.
- **Responsibility:** does it fit the module's existing job, or push a second job into it?
- **Explanation cost:** if describing it requires describing three functions beneath it, it
  names complexity instead of hiding it; merge or move until it hides something.

**Done when:** every new interface element has a yes on generality and leak, or has been
removed or moved.

## 3. Place the test seam

Test through the module's existing public interface (the `tdd` skill drives the loop). When a
test can only reach the behaviour by opening the module, the interface is incomplete: extend
it for real callers, not for the test.

**Done when:** every test you added calls only exported names that production code also uses.

## 4. Record and report

1. When the design choice is not obvious from the diff (you chose a module, rejected a new
   parameter, merged two functions), `note_append` it in one line.
2. A deepening that needs files outside `Change` is reported as a proposal, with the files and
   the reason; your change stays inside scope.
3. Add these lines to the final report's assumptions so the reviewer sees the reasoning.

**Done when:** every non-obvious interface decision appears in the report, and every
out-of-scope refactor appears as a proposal.
