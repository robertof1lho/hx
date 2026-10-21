// Contexto do projeto que abre a mensagem de cada agente: AGENTS.md hierárquico (com teto e
// avisos de truncamento), `.ai/CONTEXT.md`, catálogo de skills, briefing da wiki e contrato de
// design. O `<run_context>` (posição, portões, orçamento) é montado à parte, no orquestrador,
// e entra entre a parte estável e a volátil (SPEC-0013 Q41, `withRunContext`).
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, relative, sep } from "node:path";
import { type Config, INSTRUCTIONS_MAX_BYTES } from "../config/index.ts";
import {
  DESIGN_PATH,
  designCatalog,
  designContext,
  designReport,
  isApplicable,
  loadDesignContract,
  readAllowed,
} from "../design/contract.ts";
import type { EventLog } from "../kernel/events.ts";
import { type Skill, type SkillViewer, catalogBlock } from "../skills/loader.ts";
import { buildBriefing } from "../wiki/briefing.ts";
import { startWikiRun } from "../wiki/gate.ts";
import { type WorkerGrant, resolveWorkerCapabilities } from "../workers/capabilities.ts";
import { loadWorkerPolicies } from "../workers/config.ts";
import type { RunState as WorkflowRunState } from "../workflows/types.ts";
import { type RunRecords, headCommit } from "./run-records.ts";
import type { ContextBlocks, DesignRun } from "./types.ts";

/** Quem vê o contexto: o catálogo de skills dele (ADR-0033) e, pelo nome, o da wiki (P2, C2). */
export type ContextViewer = SkillViewer & { name?: string };

/** Perfis que recebem o `<wiki>` enxuto quando a wiki é grande (P2, C2). */
export const FOCUSED_VIEWERS: ReadonlySet<string> = new Set(["main", "manager"]);

export class ProjectContext {
  /** Avisos de instruções (truncadas/puladas) já emitidos: o bloco é remontado a cada fase. */
  private readonly truncationWarned = new Set<string>();

  constructor(
    private readonly cfg: Config,
    private readonly log: EventLog,
  ) {}

  /** Lê um doc opcional do projeto e o envolve numa tag. Devolve null quando o
   *  arquivo não existe (caso normal) ou é um diretório. */
  optionalDoc(path: string, tag: string): string | null {
    if (!existsSync(path) || !statSync(path).isFile()) return null;
    const body = readFileSync(path, "utf8").trim();
    if (body === "") return null; // arquivo vazio: tag oca só gasta token
    return `<${tag}>\n${body}\n</${tag}>`;
  }

  /** SPEC-0013 Q37: AGENTS.md hierárquico (`cfg.instructionFiles`) concatenado do mais
   *  geral ao mais específico, com teto de INSTRUCTIONS_MAX_BYTES. Acima do teto o
   *  orçamento vai primeiro ao mais ESPECÍFICO (o de menor escopo, que prevalece): os
   *  arquivos entram inteiros do mais específico para o mais geral enquanto couberem;
   *  o primeiro que não cabe é cortado no fim, e os mais gerais que sobram saem. O
   *  corte vira o evento `instructions_truncated` (uma vez por combinação de
   *  arquivos/tamanho, pois o bloco é remontado a cada fase). */
  instructionsDoc(): string | null {
    const sections: { path: string; body: string }[] = [];
    // Auditoria R7: um AGENTS.md que é symlink resolvendo para fora da raiz não entra no
    // prompt (vira `instructions_skipped`, uma vez por arquivo/destino).
    const realRoot = realpathSync(this.cfg.projectRoot);
    for (const path of this.cfg.instructionFiles) {
      if (!existsSync(path) || !statSync(path).isFile()) continue;
      const real = realpathSync(path);
      const rel = relative(realRoot, real);
      if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
        const key = `skip:${path}:${real}`;
        if (!this.truncationWarned.has(key)) {
          this.truncationWarned.add(key);
          this.log.emit("instructions_skipped", {
            path: relative(this.cfg.projectRoot, path),
            reason: `symlink resolve para fora da raiz do projeto (${real})`,
          });
        }
        continue;
      }
      const body = readFileSync(path, "utf8").trim();
      if (body !== "") sections.push({ path, body });
    }
    if (sections.length === 0) return null;
    const parts = sections.map((s) =>
      sections.length === 1
        ? s.body
        : `<!-- source: ${relative(this.cfg.projectRoot, s.path)} -->\n${s.body}`,
    );
    const SEP = "\n\n";
    const OPEN = "<project_instructions>\n";
    const CLOSE = "\n</project_instructions>";
    const wrap = (body: string): string => `${OPEN}${body}${CLOSE}`;
    let text = parts.join(SEP);
    // Trilha S5: o teto vale para o bloco inteiro (tags + nota de truncamento), não só
    // para os AGENTS.md concatenados — senão o prompt passa do teto que promete.
    const bytes = Buffer.byteLength(wrap(text));
    if (bytes > INSTRUCTIONS_MAX_BYTES) {
      const note = `\n[... instructions truncated at ${INSTRUCTIONS_MAX_BYTES} bytes; the most specific AGENTS.md was kept first ...]`;
      const room = INSTRUCTIONS_MAX_BYTES - Buffer.byteLength(wrap(note));
      const fit = fitSpecificFirst(parts, room, Buffer.byteLength(SEP));
      const files = sections.map((s) => relative(this.cfg.projectRoot, s.path));
      const key = `${sections.map((s) => s.path).join("|")}:${bytes}`;
      if (!this.truncationWarned.has(key)) {
        this.truncationWarned.add(key);
        this.log.emit("instructions_truncated", {
          bytes,
          limit: INSTRUCTIONS_MAX_BYTES,
          files,
          truncated: fit.cut === null ? null : files[fit.cut],
          omitted: files.slice(0, fit.omitted),
        });
      }
      text = `${fit.kept.join(SEP)}${note}`;
    }
    return wrap(text);
  }

  // SPEC-0012: carrega `.ai/design.md` (opcional). Só tarefa de UI com contrato sem
  // diagnósticos aplica o corpo; o resto vê no máximo o catálogo.
  designRun(ui: boolean): DesignRun {
    const contract = loadDesignContract(this.cfg.projectRoot);
    const applied = ui && isApplicable(contract);
    if (ui && !applied) {
      this.log.emit("design_not_applied", {
        path: DESIGN_PATH,
        diagnostics: contract ? contract.diagnostics.map((d) => d.code) : ["absent"],
      });
    }
    const report = contract || ui ? designReport(contract, applied) : null;
    return { contract, ui, applied, report };
  }

  // F42: worker de UI só recebe o contrato se a política efetiva permite lê-lo.
  async assertWorkerReadsDesign(
    design: DesignRun,
    name: string,
    grant?: WorkerGrant,
  ): Promise<void> {
    if (!design.applied) return;
    const policy = (await loadWorkerPolicies(this.cfg.projectRoot))[name];
    if (!policy) return; // runWorker reporta o worker inexistente
    if (!readAllowed(resolveWorkerCapabilities(policy, grant).readPaths)) {
      throw new Error(`worker '${name}' de UI não pode ler ${DESIGN_PATH} (read_paths)`);
    }
  }

  // ADR-0020: a wiki lê e escreve `docs/` no disco do harness, então só atua quando as
  // ferramentas veem o mesmo sistema de arquivos (local e jail; ssh/container são remotos),
  // e com `docs/index.md` presente. Fora disso, nada muda.
  wikiActive(): boolean {
    const { backend } = this.cfg.operations;
    return this.cfg.wiki.enabled && (backend === "local" || backend === "jail");
  }

  /** Marca a run como "com wiki": baseline do lint e spec alvo. `--spec` sem wiki é erro
   *  quando o workflow fecha a spec; nos demais (ex.: `spec`) é só a spec a revisar.
   *  Grava spec e HEAD em `records`; devolve se a wiki está ativa na run. */
  startWiki(
    state: WorkflowRunState,
    spec: string | undefined,
    closes: boolean,
    records: Pick<RunRecords, "spec" | "baseCommit">,
  ): boolean {
    if (spec !== undefined && !/^SPEC-\d{4}$/.test(spec)) {
      throw new Error(`--spec inválido '${spec}' (use SPEC-NNNN)`);
    }
    records.spec = spec;
    records.baseCommit = headCommit(this.cfg.projectRoot);
    const run = this.wikiActive()
      ? startWikiRun(this.cfg.projectRoot, closes ? spec : undefined)
      : null;
    if (run) state.data.wiki = run;
    else if (spec !== undefined && closes) {
      throw new Error("--spec exige uma wiki ativa: rode `hx wiki init` (ou ligue [wiki].enabled)");
    } else if (this.cfg.wiki.enabled) {
      this.log.emit("wiki_skip", {
        reason: this.wikiActive() ? "sem docs/index.md" : "ops remotas",
      });
    }
    return run !== null;
  }

  /**
   * Contexto do projeto (a mensagem inicial do agente), partido pela volatilidade (SPEC-0013
   * Q41): instruções → CONTEXT.md → skills → design ficam em `stable`, antes do `<run_context>`;
   * catálogo da wiki → pré-carga ficam em `volatile`, depois dele. ADR-0033: com
   * `viewer`, o catálogo é o daquele perfil; sem, o padrão (o workflow troca por agente).
   */
  block(
    skills: Record<string, Skill>,
    design: DesignRun = this.designRun(false),
    task?: string,
    spec?: string,
    viewer?: ContextViewer,
  ): ContextBlocks {
    const stable: string[] = [];
    // AGENTS.md = como agir; CONTEXT.md = vocabulário do domínio. Instruções
    // primeiro, para que o vocabulário chegue já sob as regras do projeto.
    const inst = this.instructionsDoc();
    if (inst) stable.push(inst);
    const ctx = this.optionalDoc(this.cfg.projectContext, "project_context");
    if (ctx) stable.push(ctx);
    // Portões, allowlist e orçamento ficam no `<run_context>` (um fato, um lugar).
    const skillsBlock = catalogBlock(skills, viewer);
    if (skillsBlock) stable.push(skillsBlock);
    // P2 (C3): o contrato de design (~30k chars) só muda com `.ai/design.md` e com a tarefa ser
    // de UI; antes do `<run_context>` ele entra no prefixo em cache já na 1ª chamada.
    if (design.contract) {
      stable.push(design.applied ? designContext(design.contract) : designCatalog(design.contract));
    }

    const volatile: string[] = [];
    // ADR-0020: catálogo da wiki (barato) + páginas nomeadas por ID na tarefa.
    const briefing = this.wikiActive()
      ? buildBriefing(this.cfg.projectRoot, {
          task: task ?? "",
          spec,
          maxPreloadBytes: this.cfg.wiki.maxPreloadBytes,
          maxCatalog: this.cfg.wiki.maxCatalog,
        })
      : null;
    // P2 (C2): `main`/`manager` (e o contexto padrão do workflow, que serve ao `main`) recebem o
    // catálogo enxuto; os demais, o inteiro. `wikiCatalog` guarda o inteiro para quem precisa do
    // mapa (planner, curator, onboarder: `withWikiCatalog` no workflow-ctx).
    const focus = briefing?.focused && (!viewer?.name || FOCUSED_VIEWERS.has(viewer.name));
    if (briefing) {
      volatile.push(focus ? (briefing.focused as string) : briefing.catalog);
      if (briefing.preload) volatile.push(briefing.preload);
      this.log.emit("wiki_briefing", {
        preloaded: briefing.preloaded,
        focused: Boolean(focus),
        bytes:
          Buffer.byteLength(focus ? (briefing.focused as string) : briefing.catalog) +
          Buffer.byteLength(briefing.preload ?? ""),
      });
    }
    return {
      stable: stable.join("\n\n"),
      volatile: volatile.join("\n\n"),
      ...(focus && briefing ? { wikiCatalog: briefing.catalog } : {}),
    };
  }
}

/** SPEC-0013 Q37: escolhe o que cabe em `limit` bytes dando prioridade ao fim da lista
 *  (o arquivo mais específico). Percorre do último ao primeiro: inteiros enquanto
 *  couberem; o primeiro que não cabe é cortado no fim (corte em bytes, sem deixar
 *  sequência UTF-8 partida); os anteriores a ele saem. `kept` mantém a ordem original
 *  (geral → específico); `omitted` = quantos do início saíram; `cut` = índice cortado. */
export function fitSpecificFirst(
  parts: string[],
  limit: number,
  sepBytes: number,
): { kept: string[]; omitted: number; cut: number | null } {
  const kept: string[] = [];
  let budget = limit;
  for (let i = parts.length - 1; i >= 0; i--) {
    const part = parts[i]!;
    const sep = kept.length > 0 ? sepBytes : 0;
    const size = Buffer.byteLength(part);
    if (size + sep <= budget) {
      kept.unshift(part);
      budget -= size + sep;
      continue;
    }
    const room = budget - sep;
    if (room > 0) {
      const head = Buffer.from(part)
        .subarray(0, room)
        .toString("utf8")
        .replace(/\uFFFD$/, "");
      if (head.trim() !== "") {
        kept.unshift(head);
        return { kept, omitted: i, cut: i };
      }
    }
    return { kept, omitted: i + 1, cut: null };
  }
  return { kept, omitted: 0, cut: null };
}
