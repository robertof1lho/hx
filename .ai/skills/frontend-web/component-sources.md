# Third-party animated components

Open this from step 6 of `frontend-web` before adopting a component from outside the
project. Facts as of 2026-10; check the source's site when it disagrees.

## Before fetching

- **Network.** `<run_context>` lists the allowed domains. Without the source's domain, build
  the effect locally with the motion rules of step 5.
- **Dependencies.** A component that pulls in a new package (`motion`, `gsap`,
  `three`…) needs the task's scope to allow it; otherwise build it with what the project
  has.
- **License.** Record the source, the license and any attribution duty in the final
  report.

## Sources

| Source | What it offers | Stack | How to get it | License |
|---|---|---|---|---|
| shadcn/ui registry | accessible base primitives (dialog, menu, form) | React, Tailwind, Radix or Base UI | `npx shadcn add <name>` | MIT |
| Skiper UI (skiper-ui.com) | ~100 animated components: minimal interactions, hovers, heroes, navbars, scroll effects, preloaders, carousels | React, Tailwind, `framer-motion`/`motion`; some use GSAP or Anime.js | `npx shadcn add @skiper-ui/skiperN` (Pro needs a license key in a registry header) | free tier requires attribution to Skiper UI; Pro does not |
| OriginKit (originkit.dev) | WebGL/shader backgrounds and effects: particles, terrain, ribbons, globe, ASCII wave | React, Next.js, Vite or Framer; CSS, Tailwind or CSS Modules | copy from the live preview, or its MCP server with a free API key (10 fetches/day) | free; confirm terms on the site |
| Motion examples (motion.dev) | reference implementations of common patterns | `motion` | copy the example | per example |

## Adapting

1. Replace every color, radius, font and shadow in the component with the project's tokens.
2. Add the states and keyboard behaviour of step 4 that the component lacks.
3. Add a reduced-motion path (step 5); a WebGL or shader effect falls back to a static
   image or gradient under reduced motion and on devices without WebGL.
4. Keep heavy effects (WebGL, scroll-linked GSAP) out of the critical path: lazy-load
   them below the fold or after first paint.
*Done when:* the component reads as native to the project and every item of the review
checklist (step 7) holds for it.
