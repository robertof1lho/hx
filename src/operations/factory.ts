// paridade: reference/harness/operations/factory.py
// decisão: ADR-0009 (abstração de operações: um só lugar escolhe o backend)
// Constrói o backend certo a partir do config. Um só lugar decide isso — Sandbox e
// as ferramentas não sabem (nem precisam saber) qual backend estão usando.
import { homeAiJail } from "./ai-jail-bin.ts";
import { ContainerOperations } from "./container.ts";
import { JailOperations } from "./jail.ts";
import { LocalOperations, type Operations } from "./local.ts";
import { SSHOperations } from "./ssh.ts";

export interface OperationsConfig {
  backend: "local" | "ssh" | "container" | "jail";
  root: string;
  sshHost: string;
  sshOpts: string[];
  containerName: string;
  timeout: number;
  /** `true` quando `[operations].backend` não foi declarado e o padrão (jail) foi aplicado. */
  backendDefaulted?: boolean;
}

/** Resolve um binário no PATH (injetável nos testes). */
export type FindBinary = (name: string) => string | null;

function jailUnavailable(cfg: OperationsConfig): Error {
  const fix =
    'Instale o ai-jail (https://github.com/akitaonrails/ai-jail) e ponha-o no PATH, ou declare explicitamente [operations] backend = "local" em .hx/config.toml (execução SEM sandbox).';
  return new Error(
    cfg.backendDefaulted
      ? `[operations] backend não declarado: o padrão é "jail", mas o ai-jail não está no PATH. ${fix}`
      : `[operations] backend="jail" exige o ai-jail no PATH. ${fix}`,
  );
}

export function buildOperations(
  projectRoot: string,
  cfg: OperationsConfig,
  findBinary: FindBinary = Bun.which,
): Operations {
  if (cfg.backend === "local") return new LocalOperations(projectRoot);
  if (cfg.backend === "ssh") {
    if (!cfg.sshHost) throw new Error("[operations] backend='ssh' exige ssh_host");
    if (!cfg.root)
      throw new Error("[operations] backend='ssh' exige root (caminho no host remoto)");
    return new SSHOperations(cfg.root, cfg.sshHost, cfg.sshOpts, cfg.timeout);
  }
  if (cfg.backend === "container") {
    if (!cfg.containerName)
      throw new Error("[operations] backend='container' exige container_name");
    if (!cfg.root)
      throw new Error("[operations] backend='container' exige root (caminho no container)");
    return new ContainerOperations(cfg.root, cfg.containerName, cfg.timeout);
  }
  if (cfg.backend === "jail") {
    // Falha FECHADO (Q31): sem ai-jail nunca cai para `local` em silêncio.
    // `$HX_HOME/bin/ai-jail` (instalado pelo `hx setup --sandbox`) também vale.
    if (findBinary("ai-jail") === null && homeAiJail() === null) throw jailUnavailable(cfg);
    return new JailOperations(cfg.root || projectRoot, cfg.timeout);
  }
  throw new Error(`[operations] backend desconhecido: '${cfg.backend}'`);
}

/**
 * ADR-0038: as operações do setup das dependências — o mesmo backend do projeto, com rede. No
 * jail, `--network` só neste processo; local, ssh e container já têm a rede da própria máquina.
 */
export function buildSetupOperations(
  projectRoot: string,
  cfg: OperationsConfig,
  findBinary: FindBinary = Bun.which,
): { ops: Operations; network: string } {
  const ops = buildOperations(projectRoot, cfg, findBinary);
  if (ops instanceof JailOperations)
    return { ops: ops.withNetwork(), network: "ai-jail --network" };
  return { ops, network: `backend ${cfg.backend}, rede da própria máquina` };
}
