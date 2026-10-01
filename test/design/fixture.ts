import { DESIGN_SECTIONS } from "../../src/design/contract.ts";

/** Um `.ai/design.md` válido: H1 + todas as seções na ordem da SPEC-0012 §4. */
export function validDesign(title = "Planejador sóbrio"): string {
  return [
    `# ${title}`,
    "",
    ...DESIGN_SECTIONS.flatMap((s) => [
      `## ${s}`,
      s === "Direção visual" ? "- sóbria, focada, clara" : `- regra de ${s}`,
      "",
    ]),
  ].join("\n");
}
