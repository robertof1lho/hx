# Craft defaults for web interfaces

Open this from step 4 of `frontend-web`. Every value here is a default: the project's
`.ai/design.md` and its existing tokens override it. Adapted from the MIT-licensed
`frontend-design` skill in nolly-studio/ai-engineer-skills.

## Direction

- Pick the look on purpose. The generic AI look is the habitual system font stack, a purple
  gradient on white and a grid of identical cards; replace each with a choice the
  contract or the direction sentence justifies.
- Budgets are numbers: one accent pairing per view, at most one display-font moment per
  page. Count them in the diff.

## Typography

- Two or three families, few weights, paired for contrast. Sizes come from the type scale;
  headings follow the document outline without skipping levels.
- Unitless line-height: about 1.1 for headings, 1.5–1.6 for body.
- Letter-spacing slightly negative on large headings, slightly positive on small uppercase
  labels, zero on body text.
- Measure 60–75ch (`max-w-2xl` at 16px, or `max-width: 65ch`).
- `text-wrap: balance` on headings, `text-wrap: pretty` on short descriptions, neither on
  long-form text.
- `font-variant-numeric: tabular-nums` (`tabular-nums`) on timers, counters, prices and
  table columns.
- Copy is stored in sentence case; uppercase comes from `text-transform`.
- Fonts ship as `.woff2`; use `font-weight` and `font-variant-numeric` before
  `font-variation-settings` or `font-feature-settings`; set `font-synthesis: none` and
  font smoothing (`antialiased`) once on the root.
- Body text at least 16px; inputs at least 16px on mobile (`text-base sm:text-sm`) so iOS
  does not zoom on focus.
- Contrast at least 4.5:1 for text, 3:1 for large text and UI boundaries.

## Surfaces and layout

- Concentric radii: outer radius = inner radius + padding between them.
- Elevation through layered translucent shadows rather than flat borders, strengthened on
  hover or selection. Fallback when the project defines none:
  `0 0 0 1px rgb(0 0 0 / .06), 0 1px 2px -1px rgb(0 0 0 / .06), 0 2px 4px 0 rgb(0 0 0 / .04)`,
  with a dark-mode equivalent in white at similar alpha.
- Images get a 1px inset outline (`outline: 1px solid rgb(0 0 0 / .1)`, white at 10% in dark
  mode, `outline-offset: -1px`), never tinted.
- Icon and text pairs are optically aligned; fix the SVG `viewBox` rather than nudging with
  margins.
- Hit areas at least 44×44px on touch and 40×40px with a pointer; enlarge a small control
  with a pseudo-element, and keep neighbouring hit areas from overlapping.
- Whitespace groups: spacing inside a group is smaller than spacing between groups.
- Every layout works from 320px wide upwards with no horizontal page scroll.

## Accessibility

- Semantic elements first (`button`, `a`, `nav`, `main`, `label`); ARIA only for what HTML
  cannot say.
- Every interactive element is reachable and operable by keyboard and shows a visible
  `:focus-visible` ring with 3:1 contrast.
- Every input has a programmatic label; errors are announced next to the field.
- Information is never carried by color alone.

## Review checklist

Walk it over every changed file; each item is met or reported as a deliberate deviation.

1. Contract tokens, fonts and radii used; no new hard-coded color, font or radius.
2. Accent and display-font budgets respected in each view.
3. Headings in outline order; body ≥ 16px; mobile inputs ≥ 16px; measure ≤ 75ch.
4. `tabular-nums` on changing numbers; sentence-case copy.
5. Concentric radii; elevation per contract or the fallback above; image outlines.
6. Hit areas ≥ 44px touch / 40px pointer, non-overlapping.
7. Loading, empty, error, disabled, hover, focus-visible and pressed states present.
8. Keyboard path through the changed flow; visible focus; labelled inputs; contrast.
9. Layout holds at 320px, a tablet width and a desktop width.
10. Motion follows the motion rules of step 5, including reduced motion.
