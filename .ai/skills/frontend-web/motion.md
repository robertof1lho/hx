# Motion

Open this from step 5 of `frontend-web` when a change animates anything. The contract's
motion rules override these defaults. API facts are from the Motion docs (motion.dev,
React API); check the installed version's docs when a signature disagrees.

## Rules

- **Purpose.** Each animation explains a change of state: something appeared, moved, was
  pressed, finished loading. Decoration that explains nothing is cut.
- **Interruptible.** Interactive states use transitions or springs, which retarget from the
  current value mid-flight; keyframes are for one-shot sequences only.
- **Compositor only.** Animate `transform`, `opacity` and `filter`. Layout properties
  (`width`, `height`, `top`, `padding`) and paint properties (`box-shadow`,
  `border-radius`) cost a frame budget of 16.7ms at 60fps and about 8ms at 120fps; use
  `filter: drop-shadow` for an animated shadow and `clip-path: inset(... round ...)` for an
  animated radius. CSS variables are not hardware-accelerated, even inside `transform`.
- **Simple stays CSS.** A hover color or a single opacity change is a CSS transition on
  the named properties (`transition-property: opacity, transform`), never
  `transition: all`.
- **`will-change`** only on `transform`, `opacity` or `filter`, only after seeing
  first-frame stutter; each one takes GPU memory.
- **Reduced motion.** Every entrance, press and scroll effect has a reduced path: fade
  instead of move, no parallax, no autoplay. Educational transitions may stay.

## Default values

| Case | Value |
|---|---|
| Spring for UI | `{ type: "spring", bounce: 0 }`, tune with `visualDuration` (s) |
| Entrance | 600ms `cubic-bezier(0.2, 0, 0, 1)` from `opacity: 0`, `translateY(8px)`, `blur(4px)` |
| Stagger | 60–100ms per semantic chunk (heading, body, actions), not per element |
| Exit | subtler than the entrance: fade with a fixed ~12px shift and light blur |
| Press | `scale(0.96)`; never below 0.95 |
| Icon swap | cross-fade in place, scale 0.25→1, blur 4px→0, spring |
| First paint | no animation (`initial={false}` on `AnimatePresence`) |

## Motion for React (`motion` package)

- Install `motion`; import from `motion/react` (`framer-motion` is the former name; use
  whichever the project already has).
- `<motion.div initial animate exit transition>`; physical values (`x`, `scale`) default to
  springs, visual ones (`opacity`, `color`) to tweens. `<MotionConfig transition>` sets
  defaults for a subtree.
- **Variants** propagate named states to children; orchestrate with `when` and
  `delayChildren: stagger(0.08)`.
- **AnimatePresence** stays mounted with the condition inside it:
  `<AnimatePresence initial={false}>{open && <Panel key="panel" />}</AnimatePresence>`.
  Children need a stable unique `key` (never the array index). `mode="wait"` runs exit then
  enter; `mode="popLayout"` takes the exiting element out of flow (the parent needs a
  non-static `position`, custom children forward their ref).
- **Layout.** `layout` animates size and position through transforms; `layoutId` makes a
  shared-element transition; `LayoutGroup` for siblings that re-render separately;
  `layoutScroll` on scroll containers. Set `borderRadius` and `boxShadow` through `style`
  so they are scale-corrected; avoid `display: inline` and SVG for layout animations; add
  `scrollbar-gutter: stable` where the scrollbar would jump.
- **Gestures.** `whileHover`, `whileTap` (also fires from Enter on a focused element),
  `whileFocus` (follows `:focus-visible`), `drag`.
- **Scroll.** `whileInView` with `viewport={{ once: true }}` for reveals; `useScroll` +
  `useTransform` for scroll-linked values, smoothed with `useSpring` when needed.
- **Reduced motion.** Wrap the app in `<MotionConfig reducedMotion="user">` (drops
  transform and layout animation, keeps opacity and color), and branch on
  `useReducedMotion()` where the reduced path differs.
- **Bundle.** The full `motion` component does not tree-shake; for a size-sensitive page use
  `import * as m from "motion/react-m"` inside
  `<LazyMotion features={domAnimation} strict>` (`domMax` when drag or layout is needed).

## Without a motion library

Use CSS transitions and `@keyframes` with the same values, gated by
`@media (prefers-reduced-motion: no-preference)`, or the Web Animations API. Add a library
only when the task needs springs, exit animations or shared layout and the task scope
allows a new dependency.
