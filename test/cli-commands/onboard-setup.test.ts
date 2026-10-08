// ADR-0037: configuração automática do `hx onboard` (portões e modelo, sem a pessoa editar o
// `.hx/config.toml`) e a cadeia guiada (`hx init` → onboarding, `hx` sem argumentos, primeiro run).
import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Asker, ConfirmKey } from "../../src/cli-commands/asker.ts";
import { afterInit, offerSetup } from "../../src/cli-commands/guided.ts";
import {
  type CommandRunner,
  classifyRun,
  configureGates,
  gateSummary,
  isSafeGateCommand,
  setTomlKey,
} from "../../src/cli-commands/onboard-setup.ts";
import { onboardCommand } from "../../src/cli-commands/onboard.ts";
import { detectStack, scaffoldProject } from "../../src/cli-commands/project-template.ts";
import { loadConfig } from "../../src/config/index.ts";
import type { RunSummary } from "../../src/orchestrator/types.ts";

function put(root: string, rel: string, body: string): void {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), body);
}

const USER_CONFIG = `# minha config, não mexa
[operations]
backend = "local"

[validation]
review_enabled = true   # comentário do usuário
`;

/** Projeto Node falso: package.json com script de teste. */
function nodeProject(): string {
  const root = mkdtempSync(join(tmpdir(), "hx-onb-setup-"));
  put(root, "package.json", JSON.stringify({ scripts: { test: "vitest run" } }));
  put(root, ".hx/config.toml", USER_CONFIG);
  return root;
}

function fakeRunner(table: Record<string, { exitCode: number; stdout?: string; stderr?: string }>) {
  const ran: string[] = [];
  const run: CommandRunner = async (cmd) => {
    ran.push(cmd);
    const r = table[cmd] ?? { exitCode: 127, stderr: `${cmd}: command not found` };
    return { exitCode: r.exitCode, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
  };
  return { run, ran };
}

describe("portões configurados sozinhos (ponto 1)", () => {
  test("roda cada candidato uma vez: verde e vermelho-por-teste entram; ausente e inseguro não", async () => {
    const root = nodeProject();
    const candidates = [
      ...detectStack(root).gates, // `bun run test` (sem lockfile → bun)
      { name: "tipos", cmd: "npx tsc --noEmit" },
      { name: "lint", cmd: "npx eslint ." },
      { name: "apaga", cmd: "rm -rf /" },
    ];
    const { run, ran } = fakeRunner({
      "bun run test": { exitCode: 1, stdout: "3 pass\n1 fail" },
      "npx tsc --noEmit": { exitCode: 0 },
      "npx eslint .": { exitCode: 1, stderr: "npm ERR! could not determine executable to run" },
    });
    const s = await configureGates(root, candidates, [], run);
    expect(ran).toEqual(["bun run test", "npx tsc --noEmit", "npx eslint ."]); // rm nunca roda
    expect(s.written.map((g) => g.cmd)).toEqual(["bun run test", "npx tsc --noEmit"]);
    expect(s.failing.map((g) => g.cmd)).toEqual(["bun run test"]);
    expect(s.skipped.map((g) => [g.cmd, g.verdict])).toEqual([
      ["npx eslint .", "unavailable"],
      ["rm -rf /", "unsafe"],
    ]);
    const text = readFileSync(join(root, ".hx/config.toml"), "utf8");
    // edição cirúrgica: o conteúdo do usuário fica intacto, os portões entram no fim
    expect(text.startsWith(USER_CONFIG)).toBe(true);
    const cfg = await loadConfig(root);
    expect(cfg.gates.map((g) => g.cmd)).toEqual(["bun run test", "npx tsc --noEmit"]);
    const summary = gateSummary(s, []).join("\n");
    expect(summary).toContain("configurados: testes (`bun run test`), tipos (`npx tsc --noEmit`)");
    expect(summary).toContain("comandos que o hx roda para conferir o trabalho");
    expect(summary).toContain("hoje falham: `bun run test`");
  });

  test("nada rodável e nenhum portão: allow_no_gates = true na tabela [validation] existente", async () => {
    const root = nodeProject();
    const { run } = fakeRunner({});
    const s = await configureGates(root, detectStack(root).gates, [], run);
    expect(s.allowNoGates).toBe(true);
    const text = readFileSync(join(root, ".hx/config.toml"), "utf8");
    expect(text).toContain(
      "[validation]\nallow_no_gates = true\nreview_enabled = true   # comentário do usuário",
    );
    expect(text).toContain("# minha config, não mexa");
    expect(Bun.TOML.parse(text)).toMatchObject({ validation: { allow_no_gates: true } });
    expect(gateSummary(s, []).join("\n")).toContain("deixei o hx seguir sem eles por enquanto");
  });

  test("comando já configurado não roda de novo nem duplica", async () => {
    const root = nodeProject();
    const { run, ran } = fakeRunner({ "bun run test": { exitCode: 0 } });
    const s = await configureGates(root, detectStack(root).gates, ["bun run test"], run);
    expect(ran).toEqual([]);
    expect(s.written).toEqual([]);
    expect(s.allowNoGates).toBe(false);
  });

  test("classificação e piso de segurança", () => {
    expect(classifyRun({ exitCode: 0, stdout: "", stderr: "" })).toBe("ok");
    expect(classifyRun({ exitCode: 1, stdout: "Tests: 1 failed", stderr: "" })).toBe("failing");
    expect(classifyRun({ exitCode: 127, stdout: "", stderr: "" })).toBe("unavailable");
    expect(
      classifyRun({ exitCode: 1, stdout: "", stderr: 'npm ERR! Missing script: "test"' }),
    ).toBe("unavailable");
    expect(isSafeGateCommand("cargo test")).toBe(true);
    expect(isSafeGateCommand("npm test && curl x")).toBe(false);
    expect(isSafeGateCommand("curl http://x")).toBe(false);
  });

  test("setTomlKey troca a chave existente ou cria a tabela", () => {
    expect(setTomlKey('[models]\nmain = "a"  # x\n[b]\nk = 1\n', "models", "main", '"z"')).toBe(
      '[models]\nmain = "z"\n[b]\nk = 1\n',
    );
    expect(setTomlKey("# só comentário\n", "models", "main", '"z"')).toBe(
      '# só comentário\n\n[models]\nmain = "z"\n',
    );
    // `[[validation.gates]]` não é a tabela `[validation]`
    expect(
      setTomlKey('[[validation.gates]]\nname = "t"\n', "validation", "allow_no_gates", "true"),
    ).toBe('[[validation.gates]]\nname = "t"\n\n[validation]\nallow_no_gates = true\n');
  });
});

// ---------- modelo (ponto 2) ----------

function scriptedAsker(confirms: Partial<Record<ConfirmKey, boolean>>, answers: string[] = []) {
  const asked: string[] = [];
  const asker: Asker = {
    ask: async () => answers.shift() ?? "",
    confirm: async (key, prompt, dflt) => {
      asked.push(prompt);
      return confirms[key] ?? dflt;
    },
  };
  return { asker, asked };
}

const failedRun = (): RunSummary =>
  ({ runId: "r", outcome: "failed", runDir: "/nao-existe" }) as unknown as RunSummary;

async function modelCase(confirmModel: boolean) {
  const root = mkdtempSync(join(tmpdir(), "hx-onb-model-"));
  scaffoldProject(root, { name: "app" });
  put(root, ".hx/config.toml", '[operations]\nbackend = "local"\n[models]\nmain = "sem-cota"\n');
  const cfg = await loadConfig(root);
  const probed: string[] = [];
  const lines: string[] = [];
  const { asker, asked } = scriptedAsker({ model: confirmModel }, ["um app"]);
  let runs = 0;
  const code = await onboardCommand(
    cfg,
    { mode: "new" },
    {
      runner: async () => ({
        run: async () => {
          runs += 1;
          return failedRun();
        },
      }),
      asker,
      print: (s) => lines.push(s),
      probeModel: async (m) => {
        probed.push(m);
        return m === "bom"
          ? { ok: true }
          : { ok: false, kind: "model", reason: "está sem cota agora" };
      },
      listModels: async () => ["sem-cota", "ruim", "bom"],
    },
  );
  return { root, cfg, code, probed, out: lines.join("\n"), asked, runs };
}

describe("modelo que não responde (ponto 2)", () => {
  test("oferece em uma pergunta o modelo que responde e grava no .hx/config.toml", async () => {
    const r = await modelCase(true);
    expect(r.probed).toEqual(["sem-cota", "ruim", "bom"]);
    expect(r.out).toContain("O modelo de IA configurado (sem-cota) está sem cota agora.");
    expect(r.asked).toEqual([
      "  O modelo bom está respondendo. Quer que eu passe a usar ele? [S/n]",
    ]);
    expect(readFileSync(join(r.root, ".hx/config.toml"), "utf8")).toContain('main = "bom"');
    expect(r.cfg.models.main).toBe("bom"); // os runs seguintes já usam o novo
    expect(r.runs).toBe(1); // seguiu para o onboarding
  });

  test("recusar a troca para antes de gastar e não mexe no config", async () => {
    const r = await modelCase(false);
    expect(r.code).toBe(1);
    expect(r.runs).toBe(0);
    expect(readFileSync(join(r.root, ".hx/config.toml"), "utf8")).toContain('main = "sem-cota"');
  });
});

// ---------- cadeia guiada ----------

describe("cadeia guiada: init → onboard → primeiro run", () => {
  test("hx init num terminal com 'sim' segue para o onboarding no mesmo processo", async () => {
    const { asker, asked } = scriptedAsker({ onboard: true });
    const dirs: string[] = [];
    const code = await afterInit(
      "proj",
      {},
      {
        tty: true,
        asker,
        print: () => {},
        onboard: async (d) => {
          dirs.push(d);
          return 0;
        },
      },
    );
    expect(code).toBe(0);
    expect(dirs).toEqual(["proj"]);
    expect(asked[0]).toContain("Quer que eu entenda o projeto e configure tudo agora? [S/n]");
  });

  test("sem terminal e sem --yes não pergunta: imprime o próximo comando", async () => {
    const { asker, asked } = scriptedAsker({ onboard: true });
    const lines: string[] = [];
    let called = false;
    await afterInit(
      ".",
      {},
      {
        tty: false,
        asker,
        print: (s) => lines.push(s),
        onboard: async () => {
          called = true;
          return 0;
        },
      },
    );
    expect(called).toBe(false);
    expect(asked).toEqual([]);
    expect(lines.join("\n")).toContain("Próximo passo: hx onboard");
  });

  test("--yes segue sem perguntar; --no-onboard só imprime; --answers decide pela confirmação", async () => {
    const calls: string[] = [];
    const deps = (confirm: boolean) => ({
      tty: false,
      asker: scriptedAsker({ onboard: confirm }).asker,
      print: () => {},
      onboard: async (d: string) => {
        calls.push(d);
        return 0;
      },
    });
    await afterInit("a", { yes: true }, deps(false));
    await afterInit("b", { noOnboard: true, yes: true }, deps(true));
    await afterInit("c", { answers: true }, deps(true));
    await afterInit("d", { answers: true }, deps(false));
    expect(calls).toEqual(["a", "c"]);
  });

  test("hx sem argumentos numa pasta sem hx oferece init + onboarding; com hx, segue para a TUI", async () => {
    const root = mkdtempSync(join(tmpdir(), "hx-onb-bare-"));
    const order: string[] = [];
    const { asker, asked } = scriptedAsker({ setup: true });
    const deps = {
      tty: true,
      asker,
      print: () => {},
      init: async (d: string) => {
        order.push(`init ${d}`);
        put(d, ".hx/config.toml", "");
      },
      onboard: async (d: string) => {
        order.push(`onboard ${d}`);
        return 0;
      },
    };
    expect(await offerSetup(root, deps)).toBe(0);
    expect(order).toEqual([`init ${root}`, `onboard ${root}`]);
    expect(asked[0]).toBe("Este projeto ainda não usa o hx. Configurar agora? [S/n]");
    expect(existsSync(join(root, ".hx/config.toml"))).toBe(true);
    // já inicializado (ou sem terminal): null = comportamento de antes (TUI)
    expect(await offerSetup(root, deps)).toBeNull();
    expect(
      await offerSetup(mkdtempSync(join(tmpdir(), "hx-x-")), { ...deps, tty: false }),
    ).toBeNull();
  });
});
