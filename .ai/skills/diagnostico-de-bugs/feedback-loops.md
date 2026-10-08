# Feedback loops for hard cases

Open this from step 2 of `diagnostico-de-bugs` when a plain failing test does not reproduce the
symptom. Every loop runs only commands in the `commands` allowlist of `<run_context>`; the
allowlist rejects shell loops, redirection and `$(`, so repetition comes from the tool's own
flags. When a loop needs a command that is not allowlisted, record that with `note_append` and
take the next loop.

## Intermittent failure

Raise the failure rate before theorizing: a bug that fails 1% of runs is not debuggable, one
that fails 50% is. Repeat the trigger with the test runner's repeat flag (in Bun,
`bun test <file> --rerun-each 50`), add concurrency or load, and remove retries and timeouts
that hide the failure. Record the rate before and after each change; a hypothesis is confirmed
when its change takes the rate to zero over the same number of runs. When a test waits with a
fixed sleep, the fix is usually to wait for the condition itself (the event, state or file it
needs) with a timeout that reports what it waited for.

## Order-dependent failure

The test passes alone and fails in the suite, or the reverse: another test leaks state (a
global, a temp file, an env var, a mock left installed). Reproduce with a fixed order
(`bun test --randomize --seed <n>` with the seed of a failing run), then run the suspect files
one at a time together with the failing one until one pair fails. The polluter is where the
leak is fixed.

## Regression between two known states

Script the check as one command that exits 0 when the symptom is absent and non-zero when
present, and confirm both ends first: green at the good state, red at the bad. Bisect only over
states you can switch without touching uncommitted work; your phase's changes live in the
working tree, so bisect git history only when `git bisect` is allowlisted and `git status` is
clean. Otherwise bisect what you control: halve the set of changed config keys, dependency
versions or diff hunks, keep the good half, and test. A state that cannot build or run is
untestable, not bad: skip it. Read the first bad change and explain why it causes the symptom;
it may only expose an older defect.

## Differential loop

Run the same input through the working and the failing variant (two functions, two flag
values, two recorded outputs) and compare the outputs. The first divergent field is where to
read code.

## Performance regression

Measure before theorizing: run the slow path 5 or more times and record the median as a
baseline in the scratchpad. Each probe changes one thing and records the new median; a change
counts only when it exceeds the run-to-run spread. Bisect as above when a known-fast state
exists. The regression test asserts on a measured bound with margin, never on a single run.

## Tightening any loop

Faster: drop setup the symptom does not need. Sharper: assert on the exact symptom, never on
"it did not throw", and check it is the reported failure, not a nearby one. Steadier: pin clock,
seeds, ordering, network and disk. A deterministic 2-second loop beats a flaky 30-second one.
