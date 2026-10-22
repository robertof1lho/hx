// paridade: reference/harness/tools/agentic.py
// Ferramentas do modo agêntico. Duas delas carregam a ÚNICA garantia que continua
// sendo código no modo agent-as-orchestrator: validação determinística sempre roda
// antes de qualquer commit. O modelo decide QUANDO chamar `commit`; o que acontece
// DENTRO da ferramenta não é decisão dele.
import type { Config } from "../config/index.ts";
import type { EventLog } from "../kernel/events.ts";
import { buildOperations } from "../operations/factory.ts";
import { LocalOperations, type Operations } from "../operations/local.ts";
import {
  type GateResult,
  ValidationReport,
  noGates,
  runGates,
  validationFailureFields,
} from "../validation/gates.ts";
import type { SetupOutcome } from "../validation/setup.ts";
import { type WikiRun, checkWikiGate, startWikiRun } from "../wiki/gate.ts";
import type { Tool } from "./registry.ts";

const MAX_OUTPUT = 4_000;
const GIT_TIMEOUT_S = 60;

/** Identidade do git que o `commit` usa (autor e committer). */
export interface GitIdentity {
  name: string;
  email: string;
}

/** Fallback quando nem `[git]` nem o `git config` do host dão a identidade (Q52, A41). */
export const FALLBACK_GIT_IDENTITY: GitIdentity = { name: "hx", email: "hx@localhost" };

function hostGitConfig(root: string, key: string): string | undefined {
  const env = { ...process.env };
  for (const k of ["GIT_DIR", "GIT_WORK_TREE", "GIT_COMMON_DIR", "GIT_INDEX_FILE"]) delete env[k];
  // `-C root` primeiro (config local do projeto + global); raiz que não existe no host
  // (backend ssh/container) cai na global.
  for (const argv of [
    ["git", "-C", root, "config", key],
    ["git", "config", "--global", key],
  ]) {
    try {
      const p = Bun.spawnSync(argv, {
        stdout: "pipe",
        stderr: "ignore",
        env,
        timeout: 5000,
        windowsHide: true,
      });
      const value = p.exitCode === 0 ? p.stdout.toString().trim() : "";
      if (value) return value;
    } catch {
      return undefined;
    }
  }
  return undefined;
}

/**
 * SPEC-0013 Q52: identidade do commit, resolvida NO HOST. Dentro do ai-jail o git não vê o
 * `~/.gitconfig` do operador (nem herda o ambiente) e o `commit` saía 128 com "Author identity
 * unknown" (run `20261005T170638-8b305b`). Ordem: `git config user.name/user.email` do projeto
 * no host → `[git] user_name/user_email` do config → `hx <hx@localhost>`.
 */
export function resolveGitIdentity(
  root: string,
  configured: Partial<GitIdentity> = {},
  lookup: (root: string, key: string) => string | undefined = hostGitConfig,
): GitIdentity {
  return {
    name: lookup(root, "user.name") || configured.name || FALLBACK_GIT_IDENTITY.name,
    email: lookup(root, "user.email") || configured.email || FALLBACK_GIT_IDENTITY.email,
  };
}

/** Prefixo de ambiente do `git commit`: vale em qualquer backend (local, jail, ssh, container). */
export function gitIdentityEnv(id: GitIdentity): string {
  return [
    `GIT_AUTHOR_NAME=${shQuote(id.name)}`,
    `GIT_AUTHOR_EMAIL=${shQuote(id.email)}`,
    `GIT_COMMITTER_NAME=${shQuote(id.name)}`,
    `GIT_COMMITTER_EMAIL=${shQuote(id.email)}`,
  ].join(" ");
}

/** Anexo do resultado de um commit que não entregou: o que isso muda no desfecho (Q52). */
const NOT_DELIVERED =
  "Nothing was committed: the run will not end as completed unless a later commit succeeds.";

/** Nome do portão da wiki no relatório (o mesmo do VALIDATE do workflow, ADR-0020). */
const WIKI_GATE = "wiki-regressao";

/**
 * Auditoria de desfechos D3 (run `92e294`): baseline da wiki para o portão do `commit`. Mesma
 * condição do workflow (`ProjectContext.wikiActive` + `startWikiRun`): `[wiki] enabled`, backend
 * local ou jail (o lint lê o disco do host) e `docs/index.md` presente. `null` = sem wiki.
 */
function wikiBaseline(cfg: Config): WikiRun | null {
  if (cfg.wiki?.enabled === false) return null;
  const backend = cfg.operations?.backend ?? "local";
  if (backend !== "local" && backend !== "jail") return null;
  try {
    return startWikiRun(cfg.projectRoot, null);
  } catch {
    return null;
  }
}

// Aspas simples POSIX: a mensagem vira um único argumento, sem interpolação.
function shQuote(s: string): string {
  return `'${s.replace(/'/g, "'\\''")}'`;
}

export function agenticTools(
  cfg: Config,
  log: EventLog,
  deps: {
    ops?: Pick<Operations, "run">;
    identity?: GitIdentity;
    /** ADR-0038: setup das dependências (com rede) antes dos portões. */
    setup?: { ensure(): Promise<SetupOutcome> };
    /** D3: baseline da wiki; ausente = tirado agora (ver `wikiBaseline`), `null` = sem wiki. */
    wiki?: WikiRun | null;
  } = {},
): Tool[] {
  // SPEC-0004 D11 / ADR-0009: portões e git rodam pelo `Operations` configurado —
  // com backend ssh/container, valida e commita ONDE o trabalho foi editado.
  const ops =
    deps.ops ??
    (cfg.operations
      ? buildOperations(cfg.projectRoot, cfg.operations)
      : new LocalOperations(cfg.projectRoot));
  // Resolvida uma vez, no primeiro commit (o lookup no host custa dois `git config`).
  let identity = deps.identity;
  // D3: tirado na construção — o registro é montado antes de o gerente começar, então o
  // portão cobra só o que ESTE run introduziu na wiki.
  const wiki = deps.wiki !== undefined ? deps.wiki : wikiBaseline(cfg);

  /**
   * D3: com os portões verdes e uma wiki no projeto, o portão de regressão da wiki entra no
   * relatório como no VALIDATE do workflow (`withWikiGate`). O `wiki_gate` vai ao events.jsonl,
   * de onde o juiz de conclusão o recebe como evidência produzida por código.
   */
  const withWiki = (report: ValidationReport, source: string): ValidationReport => {
    if (!wiki || !report.passed) return report;
    const outcome = checkWikiGate(cfg.projectRoot, wiki);
    log.emit("wiki_gate", {
      passed: outcome.passed,
      introduced: outcome.introduced.length,
      spec: wiki.spec,
      source,
      output: outcome.output.slice(0, 2000),
    });
    const gate: GateResult = {
      name: WIKI_GATE,
      passed: outcome.passed,
      exitCode: outcome.passed ? 0 : 1,
      output: outcome.output,
      skipped: false,
    };
    return new ValidationReport([...report.results, gate]);
  };

  // Só relata. Nunca commita. O gerente pode chamar quantas vezes quiser, a
  // qualquer momento — é assim que ele decide "quando validar", que no modo
  // determinístico era uma transição fixa da máquina de estados.
  const runValidation = async (): Promise<string> => {
    // SPEC-0014 R1: sem portões, dizer que nada foi validado (não um "ok" vazio).
    if (noGates(cfg.gates)) {
      log.emit("validation", { summary: "no gates", passed: true, reason: "gates_empty" });
      return "ok: no validation gates are configured — nothing was validated.";
    }
    const report = withWiki(
      await runGates(cfg.gates, cfg.projectRoot, {
        stopOnFirstFailure: false,
        ops,
        ...(deps.setup ? { setup: deps.setup } : {}),
      }),
      "run_validation",
    );
    log.emit("validation", {
      summary: report.summary(),
      passed: report.passed,
      ...validationFailureFields(report),
    });
    if (report.passed) return `ok: ${report.summary()}`;
    return `gates failed: ${report.summary()}\n\n${report.feedback()}`;
  };

  // sha completo do HEAD, pelo mesmo `Operations` que commitou; undefined se não der.
  const headSha = async (): Promise<string | undefined> => {
    const r = await ops.run("git rev-parse HEAD", GIT_TIMEOUT_S);
    if (r.exitCode !== 0 || r.timedOut) return undefined;
    const sha = r.stdout.trim().toLowerCase();
    return /^[0-9a-f]{40}$/.test(sha) ? sha : undefined;
  };

  // A ÚNICA porta de saída do trabalho. Roda os portões primeiro; se algum falhar,
  // RECUSA o commit e devolve o motivo — não existe caminho no código que permita
  // commitar sem os portões verdes, mesmo que o modelo tente.
  const commit = async (args: Record<string, unknown>): Promise<string> => {
    const message = String(args.message);
    // SPEC-0014 R1: zero portões não é "tudo verde" — sem `allow_no_gates`, nada é entregue.
    if (noGates(cfg.gates) && cfg.allowNoGates !== true) {
      log.emit("commit_attempt", { summary: "no gates", passed: false, reason: "gates_empty" });
      return `BLOCKED: no validation gates are configured, commit refused.\nAdd gates under [validation] in config.toml, or set [validation] allow_no_gates = true to deliver without them. ${NOT_DELIVERED}`;
    }
    const report = withWiki(
      await runGates(cfg.gates, cfg.projectRoot, {
        stopOnFirstFailure: true,
        ops,
        ...(deps.setup ? { setup: deps.setup } : {}),
      }),
      "commit",
    );
    log.emit("commit_attempt", { summary: report.summary(), passed: report.passed });
    if (!report.passed) {
      return `BLOCKED: validation failed, commit refused.\n${report.feedback()}\nFix the failures and call commit again. ${NOT_DELIVERED}`;
    }
    // Falha do git (não dos portões): `commit_failed` — o desfecho do `--agentic` o lê (Q52).
    const failed = (text: string): string => {
      log.emit("commit_failed", { error: text.slice(0, 300) });
      return `${text}\n${NOT_DELIVERED}`;
    };
    const add = await ops.run("git add -A", GIT_TIMEOUT_S);
    if (add.timedOut) return failed(`ERROR: git add timed out after ${GIT_TIMEOUT_S}s`);
    if (add.exitCode !== 0) {
      return failed(`ERROR: git add failed: ${(add.stdout + add.stderr).slice(0, MAX_OUTPUT)}`);
    }
    identity ??= resolveGitIdentity(cfg.projectRoot, cfg.git);
    const r = await ops.run(
      `${gitIdentityEnv(identity)} git commit -m ${shQuote(message)}`,
      GIT_TIMEOUT_S,
    );
    if (r.timedOut) {
      return failed(`ERROR: git commit failed (exit=-1):\ntimed out after ${GIT_TIMEOUT_S}s`);
    }
    if (r.exitCode !== 0) {
      const out = (r.stdout + r.stderr).slice(0, MAX_OUTPUT);
      return failed(`ERROR: git commit failed (exit=${r.exitCode}):\n${out}`);
    }
    // S1b: o sha identifica o commit sem depender de mensagem + janela de tempo
    // (Keep Rate, SPEC-0013 Q39). Best-effort: falhar aqui não desfaz o commit.
    const sha = await headSha();
    log.emit("commit_done", { message: message.slice(0, 120), ...(sha ? { sha } : {}) });
    // O gerente cita o sha na mensagem final; sem sha legível, diz isso em vez de omitir.
    return `ok: committed ${sha ? `sha ${sha}` : "(sha unknown: git rev-parse HEAD failed)"} — ${report.summary()}`;
  };

  return [
    {
      name: "run_validation",
      description:
        "Run every deterministic validation gate (build, lint, types, tests; plus the wiki " +
        "regression gate when the project has a docs/ wiki) and report the " +
        "result without committing: `ok: <summary>` when all pass, otherwise " +
        "`gates failed: <summary>` followed by the failing output. Use it to check the current " +
        "state before deciding the next step; call it as often as needed.",
      parameters: { type: "object", properties: {} },
      fn: runValidation,
    },
    {
      name: "commit",
      description:
        "Commit all current changes to git. Always runs the validation gates first (plus the " +
        "wiki regression gate when the project has a docs/ wiki) and " +
        "refuses the commit (`BLOCKED:` plus the failing output) if any gate fails; there is " +
        "no way around this. On success it returns `ok: committed sha <full sha>`. This is the " +
        "only valid way to deliver the work.",
      parameters: {
        type: "object",
        properties: {
          message: { type: "string", description: "Commit message (conventional-commit style)." },
        },
        required: ["message"],
      },
      fn: commit,
      mutates: true,
    },
  ];
}
