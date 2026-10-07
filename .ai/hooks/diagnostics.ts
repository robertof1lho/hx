// SPEC-0004 §5.4: enricher de lint pós-escrita (ADR-0008 — um hook é um arquivo;
// desliga com `[hooks].enabled = false` ou removendo este arquivo). A lógica vive
// em src/hooks/diagnostics.ts (tipada e testada); aqui só a fiação ao Operations
// configurado, para o lint rodar onde o arquivo foi escrito (ADR-0009).
import type { Config } from "../../src/config/index.ts";
import { diagnosticsFilter } from "../../src/hooks/diagnostics.ts";
import { AFTER_TOOL_CALL, type HookRegistry } from "../../src/hooks/registry.ts";
import { buildOperations } from "../../src/operations/factory.ts";

export function register(hooks: HookRegistry, cfg: Config): void {
  if (!cfg?.projectRoot || !cfg.operations) return;
  const ops = buildOperations(cfg.projectRoot, cfg.operations);
  hooks.on(AFTER_TOOL_CALL, diagnosticsFilter(ops));
}
