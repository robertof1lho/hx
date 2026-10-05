// Guarda do .github/workflows/ci.yml: o CI não roda localmente, então o que dá para verificar
// aqui é o contrato dele (YAML válido, gatilhos, versão do Bun fixada, o comando que reprova).
import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "..", "..");
const read = (rel: string): string => readFileSync(join(ROOT, rel), "utf-8");

type Step = { uses?: string; run?: string; with?: Record<string, string>; if?: string };
interface Workflow {
  on: { push?: { branches?: string[] }; pull_request?: unknown; workflow_dispatch?: unknown };
  concurrency?: { group?: string; "cancel-in-progress"?: boolean };
  permissions?: Record<string, string>;
  jobs: Record<
    string,
    {
      name?: string;
      "runs-on": string;
      "timeout-minutes"?: number;
      strategy?: unknown;
      steps: Step[];
    }
  >;
}

const ci = Bun.YAML.parse(read(".github/workflows/ci.yml")) as Workflow;

describe("ci.yml", () => {
  it("dispara em qualquer push de branch e em PR (merge direto também é verificado)", () => {
    expect(ci.on.push?.branches).toEqual(["**"]);
    expect("pull_request" in ci.on).toBe(true);
  });

  it("tem um job `check` com timeout e permissão mínima", () => {
    const job = ci.jobs.check;
    expect(job?.name).toStartWith("check");
    expect(job?.["timeout-minutes"]).toBeGreaterThan(0);
    expect(ci.permissions).toEqual({ contents: "read" });
  });

  it("instala com lockfile congelado e roda `bun run check`, o mesmo portão do desenvolvimento", () => {
    const runs = (ci.jobs.check?.steps ?? []).map((s) => s.run ?? "");
    expect(runs).toContain("bun install --frozen-lockfile");
    expect(runs).toContain("bun run check");
    // `check` precisa continuar sendo testes + tipos + lint + wiki
    const check = (JSON.parse(read("package.json")) as { scripts: Record<string, string> }).scripts
      .check;
    for (const part of ["bun test", "tsc --noEmit", "biome check", "wiki lint"]) {
      expect(check).toContain(part);
    }
  });

  it("roda só no Ubuntu fixo, sem matriz de SO (só Ubuntu é suportado, ADR-0023)", () => {
    const job = ci.jobs.check;
    // `ubuntu-latest` mudaria o ambiente sem nenhum commit
    expect(job?.["runs-on"]).toMatch(/^ubuntu-\d{2}\.\d{2}$/);
    expect(job?.strategy).toBeUndefined();
    expect(read(".github/workflows/ci.yml")).not.toMatch(/macos/i);
  });

  it("usa a versão do Bun de .bun-version, nunca `latest`", () => {
    const setup = ci.jobs.check?.steps.find((s) => s.uses?.startsWith("oven-sh/setup-bun"));
    expect(setup?.with?.["bun-version-file"]).toBe(".bun-version");
    expect(setup?.with?.["bun-version"]).toBeUndefined();
    expect(read(".bun-version").trim()).toMatch(/^\d+\.\d+\.\d+$/);
  });

  it("cancela execuções superadas da mesma branch", () => {
    expect(ci.concurrency?.["cancel-in-progress"]).toBe(true);
    expect(ci.concurrency?.group).toContain("head_ref");
  });

  it("o resumo da wiki roda mesmo com o check vermelho", () => {
    const summary = ci.jobs.check?.steps.find((s) => s.run?.includes("wiki orient"));
    expect(summary?.if).toBe("always()");
  });
});
