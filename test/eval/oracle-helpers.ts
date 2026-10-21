// Ajudantes dos testes de oráculo: workspaces descartáveis do os-study-planner e as
// soluções de referência (usadas só aqui, nunca no prompt do agente).
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { findReposRoot, loadSuite } from "../../src/eval/suite.ts";
import type { EvalCase } from "../../src/eval/types.ts";
import { gitWorkspaces } from "../../src/eval/workspace.ts";

export const EVALS = join(import.meta.dir, "..", "..", "evals");
export const REPOS = process.env.HX_EVAL_REPOS ?? findReposRoot(EVALS, "os-study-planner") ?? "";
export const HAS_REPO = REPOS !== "" && existsSync(join(REPOS, "os-study-planner", ".git"));
/**
 * Q59: a suíte smoke é histórica (o os-study-planner não testa mais o hx) e o checkout pode não
 * existir — na CI nunca existe. Sem ele, os testes de oráculo da smoke pulam com o motivo no nome
 * e um aviso, em vez de falhar. A suíte observatorio é empacotada e não depende de checkout.
 */
export const SKIP_REASON = HAS_REPO
  ? ""
  : ` [pulado: checkout do os-study-planner ausente em '${REPOS || "(nenhuma raiz achada)"}'; defina HX_EVAL_REPOS]`;
if (!HAS_REPO) console.warn(`hx eval smoke:${SKIP_REASON}`);

/** Commit do os-study-planner com as salas 01, 03, 04 e 05 já alinhadas (referência de UI). */
const ALIGNED = "c85ec1b";

export const UI_ROOMS: Record<string, string> = {
  "01-visao-geral": "VisaoGeral",
  "03-sessoes": "Sessoes",
  "04-revisoes": "Revisoes",
  "05-simulados": "Simulados",
};

export const ALL_CASES = [
  "01-visao-geral",
  "02-programa",
  "03-sessoes",
  "04-revisoes",
  "05-simulados",
  "06-plano-diario",
  "07-fila-desempate",
  "08-fila-resumo",
];

export async function git(cwd: string, ...args: string[]): Promise<void> {
  const p = Bun.spawn(["git", ...args], { cwd, stdout: "pipe", stderr: "pipe" });
  const [err, code] = await Promise.all([new Response(p.stderr).text(), p.exited]);
  if (code !== 0) throw new Error(`git ${args.join(" ")}: ${err}`);
}

// Cada oráculo roda `tsc -b` + `vite build` + `bun test`; muitos em paralelo estouram a
// memória da máquina (o kernel mata o tsc com 137, visto com carga 20–30 e 3 vagas). Padrão: um
// oráculo por vez; `HX_TEST_ORACLE_PARALLEL=N` abre N vagas numa máquina ociosa.
const MAX_PARALLEL = Math.max(1, Number(process.env.HX_TEST_ORACLE_PARALLEL) || 1);
let active = 0;
const waiting: (() => void)[] = [];

/** Roda `fn` ocupando uma das MAX_PARALLEL vagas de oráculo. */
export async function limited<T>(fn: () => Promise<T>): Promise<T> {
  while (active >= MAX_PARALLEL) await new Promise<void>((resolve) => waiting.push(resolve));
  active += 1;
  try {
    return await fn();
  } finally {
    active -= 1;
    waiting.shift()?.();
  }
}

/** Prepara a cópia descartável do caso, roda `fn` e descarta. */
export function withWork<T>(c: EvalCase, fn: (dir: string) => Promise<T>): Promise<T> {
  return limited(async () => {
    const suite = loadSuite(EVALS, "smoke");
    const ws = gitWorkspaces(REPOS, suite.overlayDir, { nodeModules: "link" });
    const dir = await ws.prepare(c);
    try {
      return await fn(dir);
    } finally {
      await ws.dispose(dir);
    }
  });
}

export function caseOf(id: string): EvalCase {
  const c = loadSuite(EVALS, "smoke").cases.find((x) => x.id === id);
  if (!c) throw new Error(`caso ${id} não existe`);
  return c;
}

export function edit(dir: string, rel: string, fn: (s: string) => string): void {
  const p = join(dir, rel);
  const before = readFileSync(p, "utf8");
  const after = fn(before);
  if (after === before) throw new Error(`edição sem efeito em ${rel}`);
  writeFileSync(p, after);
}

/** Referência de UI: só a sala do caso e o CSS vêm do commit alinhado (escopo da tarefa). */
export async function applyAligned(dir: string, room: string): Promise<void> {
  await git(dir, "checkout", ALIGNED, "--", `src/rooms/${room}.tsx`, "src/styles.css");
}

/** Referência da sala 02 (nunca alinhada no histórico): progressbar completa + foco visível. */
export function applyPrograma(dir: string): void {
  edit(dir, "src/rooms/Programa.tsx", (s) =>
    s
      .replace(
        "<span>Progresso concluído</span>",
        '<span id="program-progress-label">Progresso concluído</span>',
      )
      .replace(
        '<div className="progress-track">',
        '<div className="progress-track" role="progressbar" aria-labelledby="program-progress-label" aria-valuenow={progress} aria-valuemin={0} aria-valuemax={100}>',
      ),
  );
  appendFileSync(
    join(dir, "src/styles.css"),
    "\na:focus-visible, button:focus-visible, input:focus-visible, select:focus-visible, textarea:focus-visible, [tabindex]:focus-visible {\n  outline: 1px solid #23211d;\n  outline-offset: 2px;\n}\n",
  );
}

/**
 * Solução de referência dos casos de código (06, 07, 08): a árvore de
 * `test/eval/reference/<caso>/` vai por cima do workspace. `x.ref` cria/substitui `x`;
 * `x.append.ref` acrescenta ao fim de `x` (teste existente só ganha linhas). Esses arquivos
 * ficam fora de `evals/` de propósito: nunca chegam ao agente e provam que o oráculo é satisfazível.
 */
export function applyReference(dir: string, caseId: string): void {
  const root = join(import.meta.dir, "reference", caseId);
  for (const rel of readdirSync(root, { recursive: true }).map(String)) {
    if (!rel.endsWith(".ref")) continue;
    const text = readFileSync(join(root, rel), "utf8");
    const append = rel.endsWith(".append.ref");
    const target = join(dir, rel.slice(0, rel.length - (append ? ".append.ref" : ".ref").length));
    mkdirSync(dirname(target), { recursive: true });
    if (append) appendFileSync(target, text);
    else writeFileSync(target, text);
  }
}
