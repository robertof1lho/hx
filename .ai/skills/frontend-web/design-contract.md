# Writing `.ai/design.md`

Open this from step 1 of `frontend-web` when the task asks for the design contract, or a UI
task finds none and its `Change` scope includes `.ai/design.md`. The contract is downstream
of the code: it records the design language the project already speaks, with evidence. When
the project has no UI yet, it records the direction the task states.

## Format (parsed by hx)

hx parses the file (ADR-0017, SPEC-0012): one `# Title` line, then exactly these nine `##`
sections, with these Portuguese headings, in this order, none empty. The file stays under
32 KiB; the title plus `Direção visual` form the catalog summary (≤ 800 characters), so the
first sentence of `Direção visual` must stand alone.

```markdown
# <Product> — design contract

## Produto e público
## Direção visual
## Tokens e tipografia
## Layout e responsividade
## Componentes e estados
## Conteúdo e interação
## Acessibilidade
## Restrições
## Critérios de revisão
```

The body under each heading is English.

## Procedure

1. **Gather evidence.** Run the audit of step 2 of `frontend-web`. `note_append` each fact
   with its path.
   *Done when:* every font, color token, radius, shadow and motion rule you will write has a
   file path behind it.
2. **Choose the mode.**
   - *Document* (UI exists): describe what the code does; inconsistencies you find go
     under `Critérios de revisão` as open questions. Leave the UI unchanged.
   - *Propose* (no UI yet): the direction comes from the task text. Every choice the task
     leaves open goes into the report as a decision with a recommended default, and the
     contract records the default.
   *Done when:* the mode is chosen and, in Propose, each open decision has a default.
3. **Write each section.**
   - `Produto e público`: what the product does, for whom, on which devices.
   - `Direção visual`: a one-sentence summary of the look first, then personality in 2–4
     sentences (canvas, surfaces, type, color, motifs).
   - `Tokens e tipografia`: font families with their load file, role and display budget; a
     role → token table (canvas, surface, text, muted, accent, danger…) with the numeric
     accent budget and the policy for hard-coded colors; radius scale; elevation.
   - `Layout e responsividade`: containers, grid, breakpoints, spacing scale.
   - `Componentes e estados`: the component primitive and its path, icon set, size and
     stroke; the states every interactive component shows.
   - `Conteúdo e interação`: copy voice, casing, CTA labels; motion for entrance, hover,
     press and loading, with numbers.
   - `Acessibilidade`: contrast targets, focus style, touch target size, reduced motion.
   - `Restrições`: the negative rules, each phrased with its positive alternative
     ("no `transition: all`; list the animated properties").
   - `Critérios de revisão`: a checklist a reviewer verifies from the code alone, one
     line each.
   Concrete values (px, ms, ratios, token names) everywhere an adjective would go.
   *Done when:* the nine sections are filled and every value cites a real token or file.
4. **Check.** `grep` every token and path you cited; confirm the nine headings match the
   list above character for character.
   *Done when:* every citation resolves and the headings match.

Fonts, palettes and motifs of another product enter the contract only when the task says so.
