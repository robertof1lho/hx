// decisão: ADR-0038
// `hx doctor`: a pilha do projeto, o setup das dependências e se o ambiente está pronto. Linhas em
// pt-BR simples; um problema = uma ação.
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { Config } from "../config/index.ts";
import { STACK_PRESETS, type StackId, detectProjectStack } from "../config/stack-presets.ts";
import type { DoctorProblem } from "./doctor-models.ts";

export interface EnvironmentReport {
  stack: StackId | null;
  setup: string[];
  /** true = diretório do ambiente existe; false = falta; null = sem como saber (cache do usuário). */
  ready: boolean | null;
  lines: string[];
  problems: DoctorProblem[];
}

/** Ferramentas que o setup chama e precisam estar no PATH (caminho relativo não conta). */
function missingTools(commands: string[], which: (bin: string) => string | null): string[] {
  const bins = commands
    .map((c) => c.trim().split(/\s+/)[0] ?? "")
    .filter((b) => b && !b.includes("/"));
  return [...new Set(bins)].filter((b) => which(b) === null);
}

export function environmentReport(
  cfg: Pick<Config, "projectRoot" | "setup">,
  which: (bin: string) => string | null = (b) => Bun.which(b),
): EnvironmentReport {
  const root = cfg.projectRoot;
  const declared = cfg.setup?.stack;
  const detected = declared ? null : detectProjectStack(root);
  const stack = declared ?? detected?.id ?? null;
  const setup = cfg.setup?.commands ?? [];
  const lines: string[] = [];
  const problems: DoctorProblem[] = [];
  const preset = stack ? STACK_PRESETS[stack] : null;
  const from = declared
    ? "declarada em [setup]"
    : detected?.source === "docs"
      ? "pelas decisões de tecnologia (docs/adr, AGENTS.md)"
      : "pelos arquivos do projeto";
  lines.push(`pilha:     ${preset ? `${preset.label} (${from})` : "não reconhecida"}`);
  lines.push(
    `setup:     ${setup.length ? `${setup.map((c) => `\`${c}\``).join(" e ")} — o hx roda com rede antes dos portões` : "nenhum ([setup] não declarado)"}`,
  );
  // Aviso, não falha: projeto que já instala as próprias dependências segue como estava.
  if (preset && !setup.length)
    lines.push(
      `  aviso: o hx não instala as dependências deste projeto; para ele instalar antes dos portões, acrescente [setup] stack = "${preset.id}" ao .hx/config.toml`,
    );
  for (const bin of missingTools(setup, which)) {
    problems.push({
      simples: `dependências: o comando \`${bin}\` do setup não está instalado nesta máquina — instale-o e rode de novo`,
      tecnico: `[setup].commands usa '${bin}', ausente no PATH`,
    });
  }
  let ready: boolean | null = null;
  if (preset?.envDir && setup.length) {
    ready = existsSync(join(root, preset.envDir));
    lines.push(
      `ambiente:  ${ready ? `pronto (${preset.envDir} existe)` : `ainda não instalado (${preset.envDir} não existe) — o hx instala antes dos portões do próximo run; para instalar já: hx check`}`,
    );
  } else if (setup.length) {
    lines.push(
      "ambiente:  as dependências ficam no cache do usuário; o hx confere antes dos portões",
    );
  }
  return { stack, setup, ready, lines, problems };
}
