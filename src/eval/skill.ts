// RESEARCH-0004 (evals por skill): cada cenário de `evals/skills/<skill>/` roda nos dois braços
// (a skill no catálogo do agente, e fora dele) e em cada modelo; o veredito é o `check.sh` e o
// resumo dá a taxa de acerto por braço e o delta. Reaproveita a suíte (`loadSuite`), as salas
// (`Workspaces`), o laço (`runSuite`) e o `checkOracles` do `hx eval`.
//
// O braço controla o catálogo pelo piso de skills (`HX_VANILLA_DIR`, builtin-floor.ts): uma
// cópia dos perfis e das skills do hx ao lado da sala, sem a skill medida no braço "without".
// O catálogo é conferido com o mesmo caminho do run (`loadConfig` + `loadSkills`) antes do
// agente: se a skill ainda aparecer (global do usuário, `.ai/skills` da sala), falha fechado.
// O modelo do braço vai em `.hx/config.toml`, commitado na sala.
import { cpSync, existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { HX_SOURCE_ROOT } from "../config/builtin-floor.ts";
import { loadConfig } from "../config/index.ts";
import { bashPath } from "../operations/local.ts";
import { loadSkills } from "../skills/loader.ts";
import { type OracleCheck, checkOracles, runSuite } from "./runner.ts";
import { loadSuite } from "./suite.ts";
import { EXCLUDED_CLASSES } from "./summary.ts";
import type { AgentRunner, Attempt, EvalCase, Suite, Workspaces } from "./types.ts";
import { applyReferenceDir } from "./workspace.ts";

export type SkillArm = "with" | "without";
export const SKILL_ARMS: readonly SkillArm[] = ["with", "without"];
/** Padrão: um modelo barato e um forte (`--models` troca). */
export const DEFAULT_SKILL_MODELS: readonly string[] = [
  "claude-haiku-4-5-20251001",
  "claude-sonnet-5",
];
/** Pasta das suítes por skill, sob `evals/`. */
export const SKILLS_DIR = "skills";

/** De onde vêm os perfis e as skills do piso do braço (o `.ai/` do checkout do hx). */
export interface FloorSource {
  agents: string;
  skills: string;
}

export function defaultFloorSource(): FloorSource {
  return {
    agents: join(HX_SOURCE_ROOT, ".ai", "agents"),
    skills: join(HX_SOURCE_ROOT, ".ai", "skills"),
  };
}

/** Skills com suíte: as pastas de `evals/skills/` que têm ao menos um caso (`<id>/task.md`). */
export function listSkillSuites(evalsDir: string): string[] {
  const root = join(evalsDir, SKILLS_DIR);
  if (!existsSync(root)) return [];
  return readdirSync(root)
    .filter((n) => {
      const d = join(root, n);
      return (
        statSync(d).isDirectory() && readdirSync(d).some((c) => existsSync(join(d, c, "task.md")))
      );
    })
    .sort();
}

/**
 * A suíte de uma skill: os casos de `evals/skills/<skill>/`, nunca de UI, com a sobreposição
 * comum `evals/skills/overlay/` (config do hx das salas).
 */
export function loadSkillSuite(evalsDir: string, skill: string): Suite {
  const s = loadSuite(join(evalsDir, SKILLS_DIR), skill);
  const overlay = join(evalsDir, SKILLS_DIR, "overlay");
  return {
    ...s,
    name: `${SKILLS_DIR}/${skill}`,
    ui: false,
    cases: s.cases.map((c) => ({ ...c, ui: false })),
    overlayDir: existsSync(overlay) ? overlay : null,
  };
}

/** `.hx/config.toml` do braço: o modelo como `main` (e nos perfis que executam), sem fallback. */
export function armConfigToml(model: string): string {
  const m = JSON.stringify(model);
  return [
    "# Gerado por src/eval/skill.ts: o modelo deste braço do eval por skill.",
    "[models]",
    `main = ${m}`,
    'strong = ""',
    "",
    "[models.profiles]",
    `main = ${m}`,
    `implementer = ${m}`,
    "",
    "# sem cadeia: um 429 vira falha de provider (excluída), não outro modelo no braço",
    "[fallback_models]",
    `${m} = []`,
    "",
  ].join("\n");
}

/**
 * Monta o piso do braço em `dest` (`agents/`, `skills/`): cópia do `source`, sem a pasta da
 * skill no braço "without". A skill é achada pelo nome do frontmatter, como o loader a vê.
 */
export function buildArmFloor(
  dest: string,
  source: FloorSource,
  skill: string,
  arm: SkillArm,
): string {
  const found = loadSkills([source.skills])[skill];
  if (!found)
    throw new Error(`skill '${skill}' não existe no piso de skills do hx (${source.skills})`);
  const skillDir = dirname(found.path);
  mkdirSync(dest, { recursive: true });
  cpSync(source.agents, join(dest, "agents"), { recursive: true });
  cpSync(source.skills, join(dest, "skills"), {
    recursive: true,
    filter: (src) => arm === "with" || relative(skillDir, src).startsWith(".."),
  });
  return dest;
}

/**
 * Os nomes do catálogo de skills que o hx monta para `room` com o `env` do braço: o mesmo
 * caminho do run (`loadConfig` → `skillsDirs` → `loadSkills`). O `env` vale só durante a leitura.
 */
export async function skillCatalog(room: string, env: Record<string, string>): Promise<string[]> {
  const prev: Record<string, string | undefined> = {};
  for (const k of Object.keys(env)) prev[k] = process.env[k];
  Object.assign(process.env, env);
  try {
    const cfg = await loadConfig(room);
    return Object.keys(loadSkills(cfg.skillsDirs)).sort();
  } finally {
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

const EVAL_GIT = ["-c", "user.name=hx-eval", "-c", "user.email=hx-eval@invalid"];

async function sh(cmd: string[], cwd: string, env: Record<string, string> = {}): Promise<void> {
  const p = Bun.spawn(cmd, {
    cwd,
    env: { ...process.env, ...env },
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
  });
  const [out, err, code] = await Promise.all([
    new Response(p.stdout).text(),
    new Response(p.stderr).text(),
    p.exited,
  ]);
  if (code !== 0)
    throw new Error(`${cmd.join(" ")} falhou (${code}) em ${cwd}: ${(out + err).trim()}`);
}

/** O script do caso (`<caso>/<nome>`) ou, sem ele, o da suíte (`<skill>/<nome>`). */
function caseScript(c: EvalCase, suiteDir: string, name: string): string | null {
  for (const p of [join(c.dir, name), join(suiteDir, name)]) if (existsSync(p)) return p;
  return null;
}

/** `setup.sh` / `reference.sh`: cwd = sala, `HX_EVAL_CASE_DIR` = pasta do caso. */
async function runCaseScript(c: EvalCase, suiteDir: string, name: string, room: string) {
  const script = caseScript(c, suiteDir, name);
  if (script) await sh([bashPath(), script], room, { HX_EVAL_CASE_DIR: c.dir });
}

export interface ArmOpts {
  skill: string;
  arm: SkillArm;
  model: string;
  /** `evals/skills/<skill>/`: onde ficam o `setup.sh` e o `reference.sh` comuns aos casos. */
  suiteDir: string;
  source?: FloorSource;
}

export interface SkillArmWorkspaces extends Workspaces {
  /** O ambiente do agente para a sala `dir` (o piso do braço). */
  envFor(dir: string): Record<string, string>;
}

/**
 * Salas de um braço: a sala da suíte, mais o `.hx/config.toml` do modelo (commitado), o piso
 * do braço ao lado da sala (fora da árvore do agente, removido junto no `dispose`), a conferência
 * do catálogo e o `setup.sh` do cenário (ex.: começar o merge que vai conflitar).
 */
export function skillArmWorkspaces(base: Workspaces, o: ArmOpts): SkillArmWorkspaces {
  const envs = new Map<string, Record<string, string>>();
  return {
    async prepare(c: EvalCase): Promise<string> {
      const room = await base.prepare(c);
      try {
        mkdirSync(join(room, ".hx"), { recursive: true });
        writeFileSync(join(room, ".hx", "config.toml"), armConfigToml(o.model), "utf8");
        await sh(["git", "add", "-f", ".hx/config.toml"], room);
        await sh(["git", ...EVAL_GIT, "commit", "--quiet", "-m", `eval: modelo ${o.model}`], room);
        const floor = buildArmFloor(
          join(room, "..", `hx-skill-floor-${o.arm}`),
          o.source ?? defaultFloorSource(),
          o.skill,
          o.arm,
        );
        const env = { HX_VANILLA_DIR: floor };
        const names = await skillCatalog(room, env);
        if (o.arm === "with" && !names.includes(o.skill))
          throw new Error(`braço "with": a skill '${o.skill}' não está no catálogo da sala`);
        if (o.arm === "without" && names.includes(o.skill))
          throw new Error(
            `braço "without": a skill '${o.skill}' continua no catálogo da sala (skill global em $HX_HOME/skills ou em .ai/skills da sala); remova-a para medir sem ela`,
          );
        await runCaseScript(c, o.suiteDir, "setup.sh", room);
        envs.set(room, env);
        return room;
      } catch (e) {
        await base.dispose(room);
        throw e;
      }
    },
    async dispose(dir: string): Promise<void> {
      envs.delete(dir);
      await base.dispose(dir);
    },
    envFor(dir: string): Record<string, string> {
      return envs.get(dir) ?? {};
    },
  };
}

export interface SkillEvalOpts {
  suite: Suite;
  skill: string;
  models: readonly string[];
  arms?: readonly SkillArm[];
  repeat: number;
  runAgent: AgentRunner;
  /** As salas da suíte (sem braço): o braço se soma por cima. */
  workspaces: Workspaces;
  source?: FloorSource;
  now?: () => Date;
  onAttempt?: (a: Attempt) => void;
  /** As tentativas arquivadas vão para `<archiveDir>/<modelo>-<braço>/<runId>/`. */
  archiveDir?: string;
}

/** Modelo × braço × caso × k: cada tentativa numa sala nova, marcada com skill, braço e modelo. */
export async function runSkillEval(o: SkillEvalOpts): Promise<Attempt[]> {
  const out: Attempt[] = [];
  for (const model of o.models) {
    for (const arm of o.arms ?? SKILL_ARMS) {
      const ws = skillArmWorkspaces(o.workspaces, {
        skill: o.skill,
        arm,
        model,
        suiteDir: o.suite.dir,
        source: o.source,
      });
      const runAgent: AgentRunner = (task, dir, opts) =>
        o.runAgent(task, dir, { ...opts, ui: false, env: { ...opts.env, ...ws.envFor(dir) } });
      out.push(
        ...(await runSuite({
          suite: o.suite,
          repeat: o.repeat,
          runAgent,
          workspaces: ws,
          now: o.now,
          onAttempt: o.onAttempt,
          archiveDir: o.archiveDir ? join(o.archiveDir, `${model}-${arm}`) : undefined,
          extra: { skill: o.skill, arm, model },
        })),
      );
    }
  }
  return out;
}

/**
 * O `--check-oracles` da skill: cada oráculo falha na sala inicial (depois do `setup.sh`) e passa
 * com `reference/` por cima (mais o `reference.sh`, ex.: concluir o merge). Sem agente, sem custo.
 */
export async function checkSkillOracles(
  suite: Suite,
  skill: string,
  workspaces: Workspaces,
  source?: FloorSource,
): Promise<OracleCheck[]> {
  const ws = skillArmWorkspaces(workspaces, {
    skill,
    arm: "with",
    model: DEFAULT_SKILL_MODELS[0] ?? "",
    suiteDir: suite.dir,
    source,
  });
  return checkOracles(suite, ws, async (c, dir) => {
    applyReferenceDir(c, dir);
    await runCaseScript(c, suite.dir, "reference.sh", dir);
  });
}

export interface ArmSummary {
  attempts: number;
  /** Fora provider/config (Q11.4): medem a infraestrutura, não a skill. */
  valid: number;
  passes: number;
  passRate: number;
  tokensMean: number;
}

export interface SkillDelta {
  skill: string;
  model: string;
  with: ArmSummary;
  without: ArmSummary;
  /** Taxa com − taxa sem (fração); null quando um dos braços não tem tentativa válida. */
  delta: number | null;
}

function armSummary(as: Attempt[]): ArmSummary {
  const valid = as.filter((a) => !(a.failureClass && EXCLUDED_CLASSES.has(a.failureClass)));
  const passes = valid.filter((a) => a.pass).length;
  return {
    attempts: as.length,
    valid: valid.length,
    passes,
    passRate: valid.length ? passes / valid.length : 0,
    tokensMean: valid.length ? valid.reduce((s, a) => s + a.tokens, 0) / valid.length : 0,
  };
}

/** Uma linha por skill × modelo, na ordem em que aparecem nas tentativas. */
export function summarizeSkillEval(attempts: Attempt[]): SkillDelta[] {
  const keys: [string, string][] = [];
  for (const a of attempts) {
    const k: [string, string] = [a.skill ?? "", a.model ?? ""];
    if (!keys.some(([s, m]) => s === k[0] && m === k[1])) keys.push(k);
  }
  return keys.map(([skill, model]) => {
    const mine = attempts.filter((a) => (a.skill ?? "") === skill && (a.model ?? "") === model);
    const w = armSummary(mine.filter((a) => a.arm === "with"));
    const wo = armSummary(mine.filter((a) => a.arm === "without"));
    return {
      skill,
      model,
      with: w,
      without: wo,
      delta: w.valid && wo.valid ? w.passRate - wo.passRate : null,
    };
  });
}

const pct = (x: number): string => `${(x * 100).toFixed(1)}%`;

export function formatSkillSummary(rows: SkillDelta[]): string {
  return rows
    .map((r) => {
      const d =
        r.delta === null
          ? "delta —"
          : `delta ${r.delta >= 0 ? "+" : ""}${(r.delta * 100).toFixed(1)} pp`;
      const arm = (s: ArmSummary) =>
        `${s.passes}/${s.valid} (${pct(s.passRate)})${s.attempts > s.valid ? ` +${s.attempts - s.valid} excluídas` : ""}`;
      return `${r.skill} · ${r.model}: com ${arm(r.with)} · sem ${arm(r.without)} · ${d}; tokens médios com ${Math.round(r.with.tokensMean)} / sem ${Math.round(r.without.tokensMean)}`;
    })
    .join("\n");
}
