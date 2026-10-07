// SPEC-0015 G6: `action.yml` (composite) — estrutura, entradas, segredo nunca ecoado, e o
// passo que roda o hx (com um `hx` falso) monta os argumentos e expõe o report.
import { expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

interface Step {
  name?: string;
  id?: string;
  shell?: string;
  run?: string;
  env?: Record<string, string>;
}
interface Action {
  name: string;
  inputs: Record<string, { required?: boolean; default?: string; description?: string }>;
  outputs: Record<string, { value: string }>;
  runs: { using: string; steps: Step[] };
}

const ROOT = join(import.meta.dir, "..");
const action = Bun.YAML.parse(readFileSync(join(ROOT, "action.yml"), "utf8")) as Action;

test("G6: action composta com as entradas declaradas e o report como saída", () => {
  expect(action.runs.using).toBe("composite");
  for (const name of ["mode", "task", "pr", "version", "proxy-url", "api-key"]) {
    expect(action.inputs[name]).toBeDefined();
    expect(action.inputs[name]?.description).toBeTruthy();
  }
  expect(action.inputs["api-key"]?.required).toBe(true);
  expect(action.inputs["api-key"]?.default).toBeUndefined();
  expect(action.inputs.mode?.default).toBe("run");
  expect(action.inputs.version?.default).toBe("latest");
  expect(action.outputs.report?.value).toBe("${{ steps.hx.outputs.report }}");
  for (const step of action.runs.steps) expect(step.shell).toBe("bash");
});

test("G6: instala o binário da release certo para cada SO do runner", () => {
  const install = action.runs.steps.find((s) => s.name === "Install hx")?.run ?? "";
  for (const asset of ["hx-linux-x64", "hx-linux-arm64", "hx-windows-x64.exe"]) {
    expect(install).toContain(asset);
  }
  expect(install).toContain("gh release download");
  expect(install).toContain("GITHUB_PATH");
});

test("G6: a chave só chega ao hx por env; nenhum passo a interpola nem ecoa", () => {
  const text = readFileSync(join(ROOT, "action.yml"), "utf8");
  // a única referência a inputs.api-key é o env HX_PROXY_KEY do passo que roda o hx
  expect(text.match(/inputs\.api-key/g)?.length).toBe(1);
  const runStep = action.runs.steps.find((s) => s.id === "hx");
  expect(runStep?.env?.HX_PROXY_KEY).toBe("${{ inputs.api-key }}");
  for (const step of action.runs.steps) {
    const run = step.run ?? "";
    expect(run).not.toContain("${{");
    expect(run).not.toMatch(/\$\{?HX_PROXY_KEY/); // o nome em api_key_env, nunca o valor
  }
});

const canRunBash = process.platform !== "win32" && Bun.which("bash") !== null;

/** Roda o passo "Run hx" com um `hx` falso que grava os argumentos e deixa um report. */
function runStep(env: Record<string, string>): { code: number; args: string[]; output: string } {
  const script = action.runs.steps.find((s) => s.id === "hx")?.run ?? "";
  const dir = mkdtempSync(join(tmpdir(), "hx-g6-"));
  const bin = join(dir, "bin");
  mkdirSync(bin);
  writeFileSync(
    join(bin, "hx"),
    [
      "#!/usr/bin/env bash",
      'printf "%s\\n" "$@" > "$HX_ARGS_FILE"',
      "mkdir -p .ai/runs/20261006T000000-abc123",
      "echo '{}' > .ai/runs/20261006T000000-abc123/report.json",
      "exit 1",
    ].join("\n"),
  );
  chmodSync(join(bin, "hx"), 0o755);
  const work = join(dir, "work");
  mkdirSync(work);
  const out = join(dir, "out");
  writeFileSync(out, "");
  const argsFile = join(dir, "args");
  const r = Bun.spawnSync(["bash", "-c", script], {
    cwd: work,
    env: {
      PATH: `${bin}:${process.env.PATH ?? ""}`,
      GITHUB_OUTPUT: out,
      HX_ARGS_FILE: argsFile,
      HX_PROXY_KEY: "segredo-nao-ecoar",
      HX_TASK: "",
      HX_PR: "",
      HX_COMMENT: "true",
      ...env,
    },
    stdout: "pipe",
    stderr: "pipe",
  });
  const printed = r.stdout.toString() + r.stderr.toString();
  expect(printed).not.toContain("segredo-nao-ecoar");
  let args: string[] = [];
  try {
    args = readFileSync(argsFile, "utf8").trim().split("\n");
  } catch {
    args = [];
  }
  return { code: r.exitCode, args, output: readFileSync(out, "utf8") };
}

test.skipIf(!canRunBash)(
  "G6: mode=review com pr roda `hx review --pr N --comment` e expõe o report",
  () => {
    const r = runStep({ HX_MODE: "review", HX_PR: "7" });
    expect(r.args).toEqual(["review", "--pr", "7", "--comment"]);
    expect(r.code).toBe(1); // o código do hx é preservado
    expect(r.output).toMatch(/^report=.*\.ai\/runs\/20261006T000000-abc123\/report\.json$/m);
    expect(r.output).toContain("exit-code=1");
  },
);

test.skipIf(!canRunBash)(
  "G6: mode=run passa a tarefa ao `hx run --headless`; fix-ci e modo inválido",
  () => {
    expect(runStep({ HX_MODE: "run", HX_TASK: "corrija o bug; rm -rf /" }).args).toEqual([
      "run",
      "--headless",
      "corrija o bug; rm -rf /",
    ]);
    expect(runStep({ HX_MODE: "fix-ci", HX_PR: "3" }).args).toEqual(["fix-ci", "--pr", "3"]);
    expect(runStep({ HX_MODE: "xpto" }).code).toBe(2);
    expect(runStep({ HX_MODE: "review", HX_PR: "7; echo" }).code).toBe(2);
    expect(runStep({ HX_MODE: "run" }).code).toBe(2);
  },
);
