// SPEC-0012 / ADR-0017 — contrato de design web declarativo (`.ai/design.md`).
// Opcional: ausente é o caso normal e não muda nada. O parser é determinístico e
// não decide nada sozinho; quem marca a tarefa como UI é a CLI (`--ui`) ou o
// workflow (`ui: true`), nunca o modelo.
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

export const DESIGN_PATH = ".ai/design.md";
export const MAX_DESIGN_BYTES = 32 * 1024;
export const MAX_SUMMARY_CHARS = 800;
/** ADR-0033: skill do piso que a tarefa de UI nomeia, para o agente abri-la de fato. */
export const UI_SKILL = "frontend-web";

export const DESIGN_SECTIONS = [
  "Produto e público",
  "Direção visual",
  "Tokens e tipografia",
  "Layout e responsividade",
  "Componentes e estados",
  "Conteúdo e interação",
  "Acessibilidade",
  "Restrições",
  "Critérios de revisão",
] as const;

export type DesignSection = (typeof DESIGN_SECTIONS)[number];

export type DesignDiagnosticCode =
  | "absent"
  | "too_large"
  | "invalid_utf8"
  | "missing_title"
  | "unknown_section"
  | "duplicate_section"
  | "out_of_order"
  | "missing_section"
  | "empty_section";

export interface DesignDiagnostic {
  code: DesignDiagnosticCode;
  message: string;
  line?: number;
}

export interface DesignContract {
  path: typeof DESIGN_PATH;
  title: string;
  summary: string;
  sections: ReadonlyMap<DesignSection, string>;
  diagnostics: readonly DesignDiagnostic[];
}

const KNOWN = new Set<string>(DESIGN_SECTIONS);
const isSection = (name: string): name is DesignSection => KNOWN.has(name);

function rejected(diag: DesignDiagnostic): DesignContract {
  return { path: DESIGN_PATH, title: "", summary: "", sections: new Map(), diagnostics: [diag] };
}

export function parseDesign(bytes: Uint8Array): DesignContract {
  if (bytes.byteLength > MAX_DESIGN_BYTES) {
    return rejected({
      code: "too_large",
      message: `${DESIGN_PATH} tem ${bytes.byteLength} bytes; o limite é ${MAX_DESIGN_BYTES}`,
    });
  }
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return rejected({ code: "invalid_utf8", message: `${DESIGN_PATH} não é UTF-8 válido` });
  }

  const diagnostics: DesignDiagnostic[] = [];
  const sections = new Map<DesignSection, string>();
  let title = "";
  let current: DesignSection | null = null;
  let buffer: string[] = [];
  let lastIndex = -1;
  const flush = () => {
    if (current) sections.set(current, buffer.join("\n").trim());
    buffer = [];
  };

  const lines = text.split(/\r?\n/);
  lines.forEach((raw, i) => {
    const line = i + 1;
    const h1 = /^#\s+(.+?)\s*$/.exec(raw);
    const h2 = /^##\s+(.+?)\s*$/.exec(raw);
    if (h1?.[1] && !title && !current) {
      title = h1[1];
      return;
    }
    if (!h2?.[1]) {
      if (current) buffer.push(raw);
      return;
    }
    flush();
    const name = h2[1];
    current = null;
    if (!isSection(name)) {
      diagnostics.push({ code: "unknown_section", message: `seção desconhecida: ${name}`, line });
      return;
    }
    if (sections.has(name)) {
      diagnostics.push({ code: "duplicate_section", message: `seção duplicada: ${name}`, line });
      return;
    }
    const index = DESIGN_SECTIONS.indexOf(name);
    if (index < lastIndex) {
      diagnostics.push({ code: "out_of_order", message: `seção fora de ordem: ${name}`, line });
    }
    lastIndex = Math.max(lastIndex, index);
    current = name;
  });
  flush();

  if (!title) diagnostics.unshift({ code: "missing_title", message: "falta o título H1" });
  for (const name of DESIGN_SECTIONS) {
    const body = sections.get(name);
    if (body === undefined) {
      diagnostics.push({ code: "missing_section", message: `seção faltante: ${name}` });
    } else if (body === "") {
      diagnostics.push({
        code: "empty_section",
        message: `seção vazia (declare "Não aplicável"): ${name}`,
      });
    }
  }

  const direction = (sections.get("Direção visual") ?? "").replace(/\s+/g, " ").trim();
  const summary = [title, direction].filter(Boolean).join(" — ").slice(0, MAX_SUMMARY_CHARS);
  return { path: DESIGN_PATH, title, summary, sections, diagnostics };
}

/** null quando o arquivo não existe (caso normal) ou não é arquivo regular. */
export function loadDesignContract(root: string): DesignContract | null {
  const path = join(root, DESIGN_PATH);
  if (!existsSync(path) || !statSync(path).isFile()) return null;
  return parseDesign(new Uint8Array(readFileSync(path)));
}

/** Contrato utilizável numa tarefa de UI: sem nenhum diagnóstico. */
export function isApplicable(c: DesignContract | null): c is DesignContract {
  return c !== null && c.diagnostics.length === 0;
}

function diagnosticsText(c: DesignContract): string {
  return c.diagnostics.map((d) => `- ${d.code}: ${d.message}`).join("\n");
}

/** Catálogo (divulgação progressiva): existência, título, resumo e diagnósticos.
 *  Nunca o corpo das seções. */
export function designCatalog(c: DesignContract): string {
  const lines = [`path: ${c.path}`, `title: ${c.title || "(untitled)"}`];
  if (c.summary) lines.push(`summary: ${c.summary}`);
  if (c.diagnostics.length) lines.push(`diagnostics:\n${diagnosticsText(c)}`);
  lines.push(
    "This is not a UI task, so the full contract is not loaded. Read it with read_file only if the task touches the UI.",
  );
  return `<design_available>\n${lines.join("\n")}\n</design_available>`;
}

/** Contrato inteiro para tarefas de UI. Limitado a 32 KiB pelo parser. */
export function designContext(c: DesignContract): string {
  const body = DESIGN_SECTIONS.map((s) => `## ${s}\n${c.sections.get(s) ?? ""}`).join("\n\n");
  return `<design_contract path="${c.path}">\n# ${c.title}\n\n${body}\n</design_contract>`;
}

/** ADR-0033: tarefa de UI com contrato aplicado nomeia a skill de frontend. */
export function uiSkillHint(): string {
  return `This is a UI task: before planning, run skill_open("${UI_SKILL}") and follow it; the design contract above overrides its defaults.`;
}

/** SPEC-0012 §6: instrução adicional do reviewer de uma tarefa de UI. */
export function uiReviewChecklist(): string {
  return [
    "This is a UI task. Besides the normal review, check the diff against <design_contract> above:",
    "1. compliance with the sections Critérios de revisão and Restrições (negative rules);",
    "2. coverage of the states declared in Componentes e estados for the changed flow;",
    "3. semantics, keyboard focus and contrast wherever the Acessibilidade section requires them;",
    "4. inconsistencies between the changed UI and the documented tokens/layout.",
    "REJECT concrete contract violations, citing file:line and the rule violated.",
  ].join("\n");
}

/** Mesma semântica de `read_paths` do Sandbox: `undefined` = sem restrição. */
export function readAllowed(readPaths: readonly string[] | undefined): boolean {
  if (!readPaths) return true;
  return readPaths.some((raw) => {
    const allowed = raw.replace(/\\/g, "/").replace(/^\.\//, "");
    if (allowed === DESIGN_PATH) return true;
    if (!allowed.endsWith("/**") && allowed !== "**") return false;
    const prefix = allowed === "**" ? "" : allowed.slice(0, -3);
    return prefix === "" || prefix === "." || DESIGN_PATH.startsWith(`${prefix}/`);
  });
}

/**
 * SPEC-0012 §11 / F44: resultado da checklist de UI. `approved` é boolean quando
 * houve veredito e `null` quando a revisão não concluiu (inconclusiva/sem veredito).
 */
export type DesignReview =
  | { checklist: true; approved: true; status: "approved" }
  | { checklist: true; approved: false; status: "rejected" }
  | { checklist: true; approved: null; status: "inconclusive"; reason: string }
  | { checklist: true; approved: null; status: "no_verdict" };

export interface DesignReport {
  contractPath: typeof DESIGN_PATH;
  title: string | null;
  applied: boolean;
  diagnostics: DesignDiagnostic[];
  review?: DesignReview;
}

export function designReport(c: DesignContract | null, applied: boolean): DesignReport {
  return {
    contractPath: DESIGN_PATH,
    title: c ? c.title || null : null,
    applied,
    diagnostics: c
      ? [...c.diagnostics]
      : [{ code: "absent", message: `${DESIGN_PATH} não existe` }],
  };
}
