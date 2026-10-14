// ADR-0038 C2: o harness roda o setup das dependências (com rede) antes dos primeiros portões do
// run e de novo quando um manifesto muda; falha é um portão `setup` reprovado, em texto simples.
import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../../src/config/index.ts";
import { buildSetupOperations } from "../../src/operations/factory.ts";
import { JailOperations } from "../../src/operations/jail.ts";
import { runGates } from "../../src/validation/gates.ts";
import { EnvSetup, envSetupFor, manifestHash, setupNote } from "../../src/validation/setup.ts";

interface Call {
  cmd: string;
  timeoutS: number;
}

function harness(files: Record<string, string>, fail?: string) {
  const calls: Call[] = [];
  const events: { kind: string; fields: Record<string, unknown> }[] = [];
  const setup = new EnvSetup({
    setup: {
      commands: ["uv sync --all-extras --all-groups"],
      manifests: ["pyproject.toml", "uv.lock"],
      timeoutS: 900,
    },
    network: "ai-jail --network",
    readManifest: (rel) => files[rel] ?? null,
    emit: (kind, fields) => events.push({ kind, fields }),
    run: async (cmd, timeoutS) => {
      calls.push({ cmd, timeoutS });
      return cmd === fail
        ? { exitCode: 1, stdout: "", stderr: "No solution found: fastapi==99 does not exist" }
        : { exitCode: 0, stdout: "Installed 30 packages", stderr: "" };
    },
  });
  return { setup, calls, events };
}

const GATES = [{ name: "testes", cmd: "uv run pytest -q" }];

/** `ops` falso dos portões: registra a ordem relativa ao setup. */
function gateOps(order: string[]) {
  return {
    run: async (cmd: string) => {
      order.push(`gate:${cmd}`);
      return { exitCode: 0, stdout: "ok", stderr: "", timedOut: false };
    },
  };
}

describe("EnvSetup", () => {
  test("roda antes do primeiro portão do run, com o timeout do setup e o evento de rede", async () => {
    const h = harness({ "pyproject.toml": '[project]\nname = "x"\n' });
    const order: string[] = [];
    const wrapped = {
      ensure: async () => {
        order.push("setup");
        return h.setup.ensure();
      },
    };
    const rep = await runGates(GATES, "/x", { ops: gateOps(order), setup: wrapped });
    expect(rep.passed).toBe(true);
    expect(order).toEqual(["setup", "gate:uv run pytest -q"]);
    expect(h.calls).toEqual([{ cmd: "uv sync --all-extras --all-groups", timeoutS: 900 }]);
    expect(h.events.map((e) => e.kind)).toEqual(["setup_start", "setup_done"]);
    expect(h.events[0]?.fields).toMatchObject({
      network: "ai-jail --network",
      reason: "first_in_run",
    });
  });

  test("não roda de novo sem mudança; roda de novo quando um manifesto muda", async () => {
    const files: Record<string, string> = { "pyproject.toml": "a" };
    const h = harness(files);
    await runGates(GATES, "/x", { ops: gateOps([]), setup: h.setup });
    await runGates(GATES, "/x", { ops: gateOps([]), setup: h.setup });
    expect(h.calls).toHaveLength(1);
    files["uv.lock"] = "lock v1";
    await runGates(GATES, "/x", { ops: gateOps([]), setup: h.setup });
    expect(h.calls).toHaveLength(2);
    expect(h.events.at(-2)?.fields.reason).toBe("manifest_changed");
    files["pyproject.toml"] = "b";
    expect((await h.setup.ensure()).status).toBe("done");
    expect((await h.setup.ensure()).status).toBe("unchanged");
    expect(h.calls).toHaveLength(3);
  });

  test("sem manifesto ainda (esqueleto por fazer): não roda nada", async () => {
    const h = harness({});
    expect((await h.setup.ensure()).status).toBe("no_manifest");
    expect(h.calls).toHaveLength(0);
  });

  test("falha vira o portão `setup` reprovado, simples, e os portões nem rodam", async () => {
    const h = harness({ "pyproject.toml": "x" }, "uv sync --all-extras --all-groups");
    const order: string[] = [];
    const rep = await runGates(GATES, "/x", { ops: gateOps(order), setup: h.setup });
    expect(rep.passed).toBe(false);
    expect(order).toEqual([]);
    expect(rep.summary()).toBe("setup=FALHOU");
    const fb = rep.feedback();
    expect(fb).toContain("Dependency setup failed: 'uv sync --all-extras --all-groups' exited 1");
    expect(fb).toContain("agents have no network");
    expect(fb).toContain("Fix pyproject.toml, uv.lock");
    expect(fb).toContain("fastapi==99 does not exist");
    expect(h.events.map((e) => e.kind)).toEqual(["setup_start", "setup_failed"]);
    // falhou: tenta de novo na próxima rodada (o hash não foi gravado)
    await runGates(GATES, "/x", { ops: gateOps(order), setup: h.setup });
    expect(h.calls).toHaveLength(2);
  });

  test("chamadas concorrentes esperam o mesmo setup", async () => {
    const h = harness({ "pyproject.toml": "x" });
    await Promise.all([h.setup.ensure(), h.setup.ensure(), h.setup.ensure()]);
    expect(h.calls).toHaveLength(1);
  });

  test("nota do run_command quando o setup acabou de rodar ou falhou", async () => {
    const ok = harness({ "pyproject.toml": "x" });
    expect(setupNote(await ok.setup.ensure(), undefined)).toContain(
      "dependencies were just installed",
    );
    expect(setupNote(await ok.setup.ensure(), undefined)).toBeUndefined();
  });

  test("hash: ordem dos manifestos não importa; conteúdo importa", () => {
    const read = (m: Record<string, string>) => (rel: string) => m[rel] ?? null;
    const a = manifestHash(["a", "b"], read({ a: "1", b: "2" }));
    expect(manifestHash(["b", "a"], read({ a: "1", b: "2" }))).toBe(a);
    expect(manifestHash(["a", "b"], read({ a: "1", b: "3" }))).not.toBe(a);
    expect(manifestHash(["a"], read({}))).toBeNull();
  });
});

describe("config e backend", () => {
  async function cfgWith(body: string) {
    const dir = mkdtempSync(join(tmpdir(), "hx-setupcfg-"));
    writeFileSync(join(dir, "config.toml"), body);
    return loadConfig(dir);
  }

  test("[setup] stack preenche comandos e manifestos do preset; ausente = sem setup", async () => {
    expect((await cfgWith("")).setup?.commands).toEqual([]);
    const cfg = await cfgWith('[operations]\nbackend = "local"\n[setup]\nstack = "python-uv"\n');
    expect(cfg.setup).toMatchObject({
      stack: "python-uv",
      commands: ["uv sync --all-extras --all-groups"],
      manifests: ["pyproject.toml", "uv.lock"],
    });
    expect(envSetupFor(cfg, () => {})).toBeInstanceOf(EnvSetup);
    expect(envSetupFor(await cfgWith(""), () => {})).toBeUndefined();
  });

  test("[setup] inválido falha fechado", async () => {
    await expect(cfgWith('[setup]\nstack = "cobol"\n')).rejects.toThrow("pilha desconhecida");
    await expect(cfgWith("[setup]\ncomand = []\n")).rejects.toThrow("chave desconhecida");
    await expect(cfgWith('[setup]\nmanifests = ["../x"]\n')).rejects.toThrow("relativos");
  });

  test("no jail, só o setup ganha --network; o resto segue --no-network", () => {
    const root = mkdtempSync(join(tmpdir(), "hx-setupjail-"));
    const opsCfg = {
      backend: "jail" as const,
      root: "",
      sshHost: "",
      sshOpts: [],
      containerName: "",
      timeout: 30,
    };
    const { ops, network } = buildSetupOperations(root, opsCfg, () => "/usr/bin/ai-jail");
    expect(network).toBe("ai-jail --network");
    const argv = (ops as JailOperations).jailArgv("uv sync");
    expect(argv).toContain("--network");
    expect(argv).not.toContain("--no-network");
    const plain = new JailOperations(root).jailArgv("pytest");
    expect(plain).toContain("--no-network");
    expect(plain).not.toContain("--network");
    // worker (com capacidades) nunca ganha a rede aberta
    const worker = new JailOperations(root).forWorker({
      readPaths: [],
      writePaths: [],
      mounts: [],
      envAllowlist: [],
    });
    expect(() => worker.withNetwork()).toThrow();
  });
});
