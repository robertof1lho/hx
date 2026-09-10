import { statSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { Workflow } from "./types.ts";

function isWorkflow(value: unknown): value is Workflow {
  if (!value || typeof value !== "object") return false;
  const workflow = value as Partial<Workflow>;
  return (
    typeof workflow.name === "string" &&
    typeof workflow.describe === "string" &&
    typeof workflow.initial === "string" &&
    !!workflow.input &&
    !!workflow.phases &&
    typeof workflow.phases === "object"
  );
}

export class WorkflowRegistry {
  private readonly entries = new Map<string, Workflow>();

  register(workflow: Workflow): void {
    if (!isWorkflow(workflow))
      throw new Error("workflow inválido: exige name, describe, input, initial e phases");
    if (this.entries.has(workflow.name)) throw new Error(`workflow duplicado: '${workflow.name}'`);
    this.entries.set(workflow.name, workflow);
  }

  get(name: string): Workflow {
    const workflow = this.entries.get(name);
    if (!workflow) throw new Error(`workflow '${name}' não encontrado`);
    return workflow;
  }

  names(): string[] {
    return [...this.entries.keys()].sort();
  }
}

export async function loadProjectWorkflows(
  root: string,
  enabled: boolean,
  registry: WorkflowRegistry,
): Promise<void> {
  if (!enabled) return;
  try {
    if (!statSync(root).isDirectory()) return;
  } catch {
    return;
  }
  const rels = [...new Bun.Glob("*.ts").scanSync(root)].sort();
  for (const rel of rels) {
    const path = join(root, rel);
    let imported: unknown;
    try {
      imported = await import(pathToFileURL(path).href);
    } catch (error) {
      throw new Error(
        `falha ao carregar workflow '${path}': ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    const module = imported as { default?: unknown; workflow?: unknown };
    const workflow = module.default ?? module.workflow;
    if (!isWorkflow(workflow))
      throw new Error(`workflow inválido em '${path}': exporte default ou workflow`);
    registry.register(workflow);
  }
}
