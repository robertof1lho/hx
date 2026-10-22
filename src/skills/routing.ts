// decisão: ADR-0033 (rota T: o código nomeia a skill na tarefa quando um sinal dispara)
// Tabela de roteamento de skills: sinal determinístico → skill nomeada na instrução da fase.
// O catálogo quase nunca é aberto (`skill_open` 1 vez em 340 instâncias de agente), então a
// skill que importa chega pela tarefa, escolhida por código. Conservadora: texto ambíguo não
// dispara nada. Dados, não lógica espalhada: uma rota nova é uma linha aqui e um teste.
import type { Skill } from "./loader.ts";

/** O que uma rota pode olhar. Só a tarefa por enquanto; fase e perfil ficam no chamador. */
export interface RouteSignals {
  task: string;
}

export interface SkillRoute {
  skill: string;
  /** Quando segui-la, em inglês: vai na instrução depois do nome. */
  follow: string;
  /** Todas as expressões precisam casar (E lógico): verbo E amplitude, por exemplo. */
  all: readonly RegExp[];
}

/**
 * Rotas disparadas pelo texto da tarefa, na fase IMPLEMENT. As outras rotas de código seguem onde
 * estão e não mudam: `ci-vermelho` em `ciTask` (src/github/fix-ci.ts) e `diagnostico-de-bugs` na
 * 2ª falha do mesmo portão (`gateFailureFeedback`, src/orchestrator/handoff.ts).
 */
export const TASK_ROUTES: readonly SkillRoute[] = [
  {
    skill: "refatoracao-ampla",
    follow:
      "inventory every use of the old name first, change in batches that still compile, and prove zero hits for the old name at the end",
    all: [
      // verbo de refatoração estrutural (inglês e português)
      /\b(?:renam(?:e|es|ed|ing)|retyp(?:e|es|ed|ing)|move\b|moving\b|renomei(?:e|a|ar)|renomear|mov(?:a|er)\b|mude o tipo|mudar o tipo|troque o tipo|trocar o tipo|change the (?:type|signature) of)/i,
      // amplitude: muitos arquivos, todos os usos
      /\b(?:(?:across|throughout) (?:the |all |every )?(?:codebase|code|files|repo|repository|project|modules|packages|callers|call sites)|everywhere|all (?:the )?(?:files|callers|call sites|usages|uses|occurrences|references|modules)|every (?:file|caller|call site|usage|use|occurrence|reference)|many files|codebase|whole (?:project|repo|repository)|em todos os (?:arquivos|usos|lugares|chamadores|módulos)|todas as (?:ocorrências|chamadas|referências)|vários arquivos|pelo projeto|no projeto (?:todo|inteiro)|em todo o (?:projeto|código|repositório))/i,
    ],
  },
];

/**
 * Rotas disparadas pelo estado do run, não pelo texto: o perfil, a fase e um gatilho de estado —
 * o merge parado na partida (a mesma condição do `<merge_in_progress>`, KIT X7) ou o contrato de
 * design aplicado num `hx run --ui` (SPEC-0012). Quem resolve um merge é o `main` no
 * IMPLEMENT/CORRECT ou o `manager` no `--agentic` (fase `RUN`); nenhum dos dois tem `skill_open`,
 * então o corpo chega por `inlineNamedSkills`.
 */
export interface StateSignals {
  profile: string;
  phase: string;
  mergeInProgress: boolean;
  /** `hx run --ui` com o contrato `.ai/design.md` aplicado. */
  uiDesign?: boolean;
}

export interface StateRoute {
  skill: string;
  follow: string;
  /** O sinal de estado que precisa ser verdadeiro para a rota disparar. */
  when: "mergeInProgress" | "uiDesign";
  /** Perfil → fases em que a rota vale. */
  at: Readonly<Record<string, readonly string[]>>;
}

export const STATE_ROUTES: readonly StateRoute[] = [
  {
    skill: "conflitos-de-merge",
    follow:
      "quote each side's constraints first, check every one against the merged tree (files that merged cleanly included), and keep frozen files byte for byte",
    when: "mergeInProgress",
    at: { main: ["IMPLEMENT", "CORRECT"], manager: ["RUN"] },
  },
  {
    skill: "frontend-web",
    follow:
      "fix the direction from the design contract before writing code, build every state, and verify with its checklist; the contract overrides the skill's defaults",
    when: "uiDesign",
    at: { main: ["IMPLEMENT", "CORRECT"] },
  },
];

/**
 * Bloco das rotas de estado que disparam, só com skills que o run tem (`available`): sem a skill
 * (o braço "without" da eval, um projeto que a removeu) não há linha nenhuma. Vazio quando nada
 * dispara.
 */
export function stateRoutedSkillsText(
  signals: StateSignals,
  available: Record<string, unknown>,
  routes: readonly StateRoute[] = STATE_ROUTES,
): string {
  const fired = routes.filter(
    (r, i) =>
      routes.findIndex((o) => o.skill === r.skill) === i &&
      signals[r.when] === true &&
      (r.at[signals.profile] ?? []).includes(signals.phase) &&
      available[r.skill] !== undefined,
  );
  if (!fired.length) return "";
  return `## Skills for this task\n${fired.map((r) => `- ${skillDirective(r)}`).join("\n")}`;
}

/** Skills que as rotas mandam seguir, na ordem da tabela, sem repetição. */
export function routeSkills(
  signals: RouteSignals,
  routes: readonly SkillRoute[] = TASK_ROUTES,
): SkillRoute[] {
  const seen = new Set<string>();
  return routes.filter((r) => {
    if (seen.has(r.skill) || !r.all.every((re) => re.test(signals.task))) return false;
    seen.add(r.skill);
    return true;
  });
}

/** Linha da instrução que nomeia a skill, no mesmo formato das rotas de `ciTask` e do CORRECT. */
export function skillDirective(route: Pick<SkillRoute, "skill" | "follow">): string {
  return `Before editing, call skill_open("${route.skill}") and follow it: ${route.follow}.`;
}

/** Bloco das rotas que disparam para a tarefa; vazio quando nenhuma dispara. */
export function routedSkillsText(task: string): string {
  const routes = routeSkills({ task });
  if (!routes.length) return "";
  return `## Skills for this task\n${routes.map((r) => `- ${skillDirective(r)}`).join("\n")}`;
}

/** A frase de rota (`skillDirective`, `ciTask`, `gateFailureFeedback`) no começo de uma linha ou
 *  de uma frase: código que só cita `skill_open("x")` (um diff, uma saída de portão) não conta. */
const NAMED_RE = /(?:^|\. )(?:- )?Before editing, call skill_open\("([A-Za-z0-9_-]+)"\)/gm;

/** Nomes de skill que as linhas de rota de um texto mandam abrir, sem repetição. */
export function namedSkills(text: string): string[] {
  return [...new Set([...text.matchAll(NAMED_RE)].map((m) => m[1] as string))];
}

/**
 * Rota T para quem não tem `skill_open` (o `main` e outros perfis de lista explícita): o texto
 * manda abrir a skill, mas a ferramenta não existe para ele. O harness então entrega o corpo junto
 * da instrução. Pula as eager (já no system prompt) e as que o run não tem.
 */
export function inlineNamedSkills(
  text: string,
  skills: Record<string, Skill>,
  eager: readonly string[] = [],
): string {
  const blocks = namedSkills(text)
    .filter((name) => !eager.includes(name))
    .map((name) => skills[name])
    .filter((s): s is Skill => s !== undefined)
    .map((s) => `<skill name="${s.name}">\n${s.body.trim()}\n</skill>`);
  if (!blocks.length) return "";
  return `You have no skill_open tool, so the skills named above are given here in full; "call skill_open" means follow the matching block.\n\n${blocks.join("\n\n")}`;
}
