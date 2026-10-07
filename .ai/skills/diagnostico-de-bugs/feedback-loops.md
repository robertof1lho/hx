# Feedback loops for hard cases

Open this from step 2 of `diagnostico-de-bugs` when a plain failing test cannot reproduce the
symptom. Every loop below still runs only commands in the `commands` allowlist of
`<run_context>`; when the tool a loop needs is not there, record that with `note_append` and
pick the next loop.

## Intermittent failure

The target is a higher failure rate, not a clean reproduction: a bug that fails 1% of runs is
not debuggable, one that fails 50% is. Run the trigger repeatedly (the project's test command from
the gates in `<run_context>`, in its repeat mode or 50 times in a row), add load or concurrency, narrow time windows, remove retries and
timeouts that hide the failure. Record the rate before and after each change; a hypothesis is
confirmed when its change takes the rate to zero across the same number of runs.

## Bisection between two known states

When the symptom appeared between a known-good and a known-bad state (commit, version, config),
script the check as one command that exits non-zero on the symptom, then bisect over the
states. With `git` allowlisted this is `git bisect run <command>`; without it, bisect over
the inputs or config values you control. The loop ends on the first bad state.

## Differential loop

Run the same input through the old and the new implementation (two functions, two branches
of a flag, two recorded outputs) and diff the outputs. The first divergent field is where to
read code.

## Performance regression

Measure before theorizing: run the slow path 5 or more times and record the median as a
baseline in the scratchpad. Each probe changes one thing and records the new median; a
change counts only when the difference exceeds the run-to-run spread. Bisect as above when
a known-fast state exists.

## Tightening any loop

Faster: drop setup the symptom does not need. More specific: assert on the exact symptom,
never on "it didn't throw". More deterministic: pin clock, seeds, ordering, network and disk.
A deterministic 2-second loop beats a flaky 30-second one.
