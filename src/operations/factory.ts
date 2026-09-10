// paridade: reference/harness/operations/factory.py
// Constrói o backend certo a partir do config. Um só lugar decide isso — Sandbox e
// as ferramentas não sabem (nem precisam saber) qual backend estão usando.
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
}

export function buildOperations(projectRoot: string, cfg: OperationsConfig): Operations {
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
    return new JailOperations(cfg.root || projectRoot, cfg.timeout);
  }
  throw new Error(`[operations] backend desconhecido: '${cfg.backend}'`);
}
