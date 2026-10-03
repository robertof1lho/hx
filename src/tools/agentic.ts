// paridade: reference/harness/tools/agentic.py
// Ferramentas do modo agêntico. Duas delas carregam a ÚNICA garantia que continua
// sendo código no modo agent-as-orchestrator: validação determinística sempre roda
// antes de qualquer commit. O modelo decide QUANDO chamar `commit`; o que acontece
// DENTRO da ferramenta não é decisão dele.
import type { Config } from "../config.ts";
import type { EventLog } from "../kernel/events.ts";
import { buildOperations } from "../operations/factory.ts";
import { LocalOperations, type Operations } from "../operations/local.ts";
import { runGates } from "../validation/gates.ts";
import type { Tool } from "./registry.ts";

const MAX_OUTPUT = 4_000;
const GIT_TIMEOUT_S = 60;

// Aspas simples POSIX: a mensagem vira um único argumento, sem interpolação.
function shQuote(s: string): string {
  return `'${s.replace(/'/g, "'\\''")}'`;
}

export function agenticTools(
  cfg: Config,
  log: EventLog,
  deps: { ops?: Pick<Operations, "run"> } = {},
): Tool[] {
  // SPEC-0004 D11 / ADR-0009: portões e git rodam pelo `Operations` configurado —
  // com backend ssh/container, valida e commita ONDE o trabalho foi editado.
  const ops =
    deps.ops ??
    (cfg.operations
      ? buildOperations(cfg.projectRoot, cfg.operations)
      : new LocalOperations(cfg.projectRoot));

  // Só relata. Nunca commita. O gerente pode chamar quantas vezes quiser, a
  // qualquer momento — é assim que ele decide "quando validar", que no modo
  // determinístico era uma transição fixa da máquina de estados.
  const runValidation = async (): Promise<string> => {
    const report = await runGates(cfg.gates, cfg.projectRoot, { stopOnFirstFailure: false, ops });
    log.emit("validation", { summary: report.summary(), passed: report.passed });
    if (report.passed) return `ok: ${report.summary()}`;
    return `REPROVADO: ${report.summary()}\n\n${report.feedback()}`;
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
    const report = await runGates(cfg.gates, cfg.projectRoot, { stopOnFirstFailure: true, ops });
    log.emit("commit_attempt", { summary: report.summary(), passed: report.passed });
    if (!report.passed) {
      return `RECUSADO: a validação determinística falhou, commit bloqueado.\n${report.feedback()}\nCorrija e chame commit novamente.`;
    }
    const add = await ops.run("git add -A", GIT_TIMEOUT_S);
    if (add.timedOut) return `ERRO ao commitar: timeout de ${GIT_TIMEOUT_S}s excedido`;
    if (add.exitCode !== 0) {
      return `ERRO ao commitar: ${(add.stdout + add.stderr).slice(0, MAX_OUTPUT)}`;
    }
    const r = await ops.run(`git commit -m ${shQuote(message)}`, GIT_TIMEOUT_S);
    if (r.timedOut) {
      return `ERRO no git commit (exit=-1):\ntimeout de ${GIT_TIMEOUT_S}s excedido`;
    }
    if (r.exitCode !== 0) {
      const out = (r.stdout + r.stderr).slice(0, MAX_OUTPUT);
      return `ERRO no git commit (exit=${r.exitCode}):\n${out}`;
    }
    // S1b: o sha identifica o commit sem depender de mensagem + janela de tempo
    // (Keep Rate, SPEC-0013 Q39). Best-effort: falhar aqui não desfaz o commit.
    const sha = await headSha();
    log.emit("commit_done", { message: message.slice(0, 120), ...(sha ? { sha } : {}) });
    return `ok: commit realizado — ${report.summary()}`;
  };

  return [
    {
      name: "run_validation",
      description:
        "Roda os portões determinísticos (build, lint, tipos, testes) e relata " +
        "o resultado, sem commitar. Use para saber se o estado atual está bom " +
        "antes de decidir o próximo passo.",
      parameters: { type: "object", properties: {} },
      fn: runValidation,
    },
    {
      name: "commit",
      description:
        "Registra o trabalho no git. SEMPRE roda a validação determinística " +
        "primeiro e RECUSA o commit se algo falhar — não há como contornar " +
        "isso. Esta é a única forma válida de encerrar uma entrega.",
      parameters: {
        type: "object",
        properties: { message: { type: "string" } },
        required: ["message"],
      },
      fn: commit,
      mutates: true,
    },
  ];
}
