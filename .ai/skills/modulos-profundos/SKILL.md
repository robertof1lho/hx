---
name: modulos-profundos
description: Vocabulary and discipline for designing deep modules — a lot of functionality behind a small interface. Use when deciding where to put a new piece of behavior.
---
# Deep modules

A deep module hides a lot of behavior behind a small interface. A shallow module
exposes almost as much complexity in the interface as it holds inside — and in that
case the interface does not pay the cognitive cost of existing.

## Questions to ask before adding a public function or a parameter

- Is this interface growing to accommodate a specific case, or truly generalizing? A
  parameter that only one caller uses is a sign of speculative generality.
- Does whoever uses this module need to know how it works inside to use it right? If
  so, the interface is too shallow — implementation has leaked.
- Does this change fit inside the existing module, or is it pushing a new
  responsibility into a module that already has its own?

## Where to put a new seam

Put the testable seam (see the `tdd` skill) at the boundary that is already the
module's natural interface — do not create a new boundary just to make something
testable. If the only way to test requires opening the module, that is a sign the
public interface is incomplete, not that the test needs to be more invasive.

## Warning sign

If explaining one function requires explaining three others underneath it, the
interface is not hiding anything — it is just naming the complexity instead of
reducing it.
