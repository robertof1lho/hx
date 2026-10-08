// decisão: ADR-0038
// Setup das dependências pelo harness. Os agentes rodam sem rede (ai-jail `--no-network`), então
// ninguém instalaria `fastapi`/`pytest`; o harness — nunca o modelo — roda os comandos fixos de
// `[setup]` com rede, antes da primeira rodada de portões do run e de novo sempre que um manifesto
// (`pyproject.toml`, `uv.lock`…) mudou desde o último setup. Falha vira um portão `setup`
// reprovado, com a mensagem simples de o que fazer.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Config } from "../config/index.ts";
import type { SetupConfig } from "../config/sections.ts";
import { buildSetupOperations } from "../operations/factory.ts";
import { type GateResult, condenseOutput } from "./gates.ts";

export type SetupRun = (
  cmd: string,
  timeoutS: number,
) => Promise<{ exitCode: number; stdout: string; stderr: string; timedOut?: boolean }>;

export interface EnvSetupDeps {
  setup: SetupConfig;
  /** Roda um comando de setup com rede (o backend do projeto; no jail, `--network`). */
  run: SetupRun;
  /** Conteúdo de um manifesto (relativo à raiz) ou null se não existe. */
  readManifest: (rel: string) => string | null;
  /** Como a rede chega ao setup, para o evento (ex.: "ai-jail --network"). */
  network: string;
  emit: (kind: string, fields: Record<string, unknown>) => void;
}

export type SetupOutcome =
  | { status: "none" | "unchanged" | "no_manifest" | "done" }
  | { status: "failed"; result: GateResult };

/** Hash dos manifestos presentes; null quando a lista não é vazia e nenhum existe ainda. */
export function manifestHash(
  manifests: readonly string[],
  read: (rel: string) => string | null,
): string | null {
  const h = createHash("sha256");
  let found = 0;
  for (const rel of [...manifests].sort()) {
    const body = read(rel);
    if (body === null) continue;
    found++;
    h.update(`${rel}\0${body}\0`);
  }
  return manifests.length > 0 && found === 0 ? null : h.digest("hex");
}

export const SETUP_GATE = "setup";

function failure(
  setup: SetupConfig,
  cmd: string,
  r: { exitCode: number; stdout: string; stderr: string; timedOut?: boolean },
): GateResult {
  const what = r.timedOut ? `timed out after ${setup.timeoutS}s` : `exited ${r.exitCode}`;
  const files = setup.manifests.length ? setup.manifests.join(", ") : "the project manifest";
  return {
    name: SETUP_GATE,
    passed: false,
    exitCode: r.timedOut ? -1 : r.exitCode,
    cmd,
    skipped: false,
    output: `Dependency setup failed: '${cmd}' ${what}. The harness installs the dependencies itself, with network, before the gates; agents have no network and cannot install anything. Fix ${files} so that this command succeeds (a dependency name or version that does not exist is the usual cause); the harness runs it again as soon as a manifest changes.\n\n${condenseOutput(`${r.stdout}${r.stderr}`)}`,
  };
}

/**
 * Um por run: guarda o hash dos manifestos do último setup bem-sucedido. A primeira chamada do run
 * sempre roda (o ambiente pode ter sido apagado entre runs); as seguintes só quando o hash mudou.
 * Falhou → não grava o hash, e a próxima chamada tenta de novo.
 */
export class EnvSetup {
  private lastHash?: string;
  private inflight?: Promise<SetupOutcome>;
  private readonly deps: EnvSetupDeps;

  constructor(deps: EnvSetupDeps) {
    this.deps = deps;
  }

  /** Chamadas concorrentes esperam o mesmo setup. */
  ensure(): Promise<SetupOutcome> {
    this.inflight ??= this.doEnsure().finally(() => {
      this.inflight = undefined;
    });
    return this.inflight;
  }

  private async doEnsure(): Promise<SetupOutcome> {
    const { setup, run, emit } = this.deps;
    if (!setup.commands.length) return { status: "none" };
    const hash = manifestHash(setup.manifests, this.deps.readManifest);
    if (hash === null) return { status: "no_manifest" };
    if (hash === this.lastHash) return { status: "unchanged" };
    const reason = this.lastHash === undefined ? "first_in_run" : "manifest_changed";
    emit("setup_start", { commands: setup.commands, network: this.deps.network, reason });
    const t0 = performance.now();
    for (const cmd of setup.commands) {
      const r = await run(cmd, setup.timeoutS);
      if (r.timedOut || r.exitCode !== 0) {
        const result = failure(setup, cmd, r);
        emit("setup_failed", {
          cmd,
          exitCode: result.exitCode,
          timedOut: r.timedOut === true,
          output: condenseOutput(`${r.stdout}${r.stderr}`, 2000),
        });
        return { status: "failed", result };
      }
    }
    this.lastHash = hash;
    emit("setup_done", {
      commands: setup.commands,
      seconds: Math.round((performance.now() - t0) / 100) / 10,
    });
    return { status: "done" };
  }
}

/** Raiz no host: local e jail leem os manifestos direto do disco. */
function hostReader(root: string): (rel: string) => string | null {
  return (rel) => {
    try {
      return readFileSync(join(root, rel), "utf8");
    } catch {
      return null;
    }
  };
}

/** O `EnvSetup` do run, ou undefined quando `[setup]` não declara comandos. */
export function envSetupFor(
  cfg: Pick<Config, "projectRoot" | "operations" | "setup">,
  emit: (kind: string, fields: Record<string, unknown>) => void,
): EnvSetup | undefined {
  const setup = cfg.setup;
  if (!setup?.commands.length) return undefined;
  const remote = cfg.operations.backend === "ssh" || cfg.operations.backend === "container";
  // Lazy: `buildOperations` lança sem ai-jail; o erro vira o setup reprovado, não o run inteiro.
  let built: ReturnType<typeof buildSetupOperations> | undefined;
  const ops = () => {
    built ??= buildSetupOperations(cfg.projectRoot, cfg.operations);
    return built;
  };
  let network = "";
  try {
    network = ops().network;
  } catch (e) {
    network = e instanceof Error ? e.message : String(e);
  }
  return new EnvSetup({
    setup,
    network,
    emit,
    run: async (cmd, timeoutS) => {
      try {
        return await ops().ops.run(cmd, timeoutS);
      } catch (e) {
        return { exitCode: -1, stdout: "", stderr: e instanceof Error ? e.message : String(e) };
      }
    },
    readManifest: remote
      ? (rel) => {
          try {
            const o = ops().ops;
            return o.exists(rel) ? o.readText(rel) : null;
          } catch {
            return null;
          }
        }
      : hostReader(cfg.projectRoot),
  });
}

/** Linha em pt-BR simples de um evento de setup (para o `hx check`); outro evento → null. */
export function describeSetupEvent(kind: string, f: Record<string, unknown>): string | null {
  const list = (v: unknown) => (Array.isArray(v) ? v.join(" && ") : String(v ?? ""));
  if (kind === "setup_start")
    return `📦 Instalando as dependências do projeto: \`${list(f.commands)}\` (com rede: ${String(f.network)})`;
  if (kind === "setup_done") return `   ✓ dependências instaladas (${String(f.seconds)}s)`;
  if (kind === "setup_failed")
    return `✗ A instalação das dependências falhou: \`${String(f.cmd)}\` ${f.timedOut ? "passou do tempo" : `saiu com ${String(f.exitCode)}`}. Confira o manifesto do projeto (ex.: um pacote ou versão que não existe) e rode de novo.\n${String(f.output ?? "")}`;
  return null;
}

/** Nota para o resultado de um `run_command` quando o harness acabou de rodar o setup. */
export function setupNote(o: SetupOutcome, setup: SetupConfig | undefined): string | undefined {
  if (o.status === "done")
    return `NOTE: the harness just installed the dependencies (${setup?.commands.join(" && ")}) before this command; it reruns them whenever a manifest changes.`;
  if (o.status === "failed")
    return `NOTE: dependency setup failed, so this command may miss packages.\n${o.result.output}`;
  return undefined;
}
