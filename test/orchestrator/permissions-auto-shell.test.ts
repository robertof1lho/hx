// Emenda ADR-0024 (2026-10-13, run finance-plan 0cf6b3): no modo auto, um agente sem autoridade
// também não muda caminho protegido pelo shell — `hx wiki new adr`, `sed -i`, `rm`, `mv`. O hx
// desfaz a mudança depois do comando e responde BLOCKED, com o mesmo `tool_call_blocked` das
// ferramentas de arquivo. Quem tem autoridade escreve; o strict segue como antes (allowlist).
import { expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../../src/config/index.ts";
import type { LLMReply, Message } from "../../src/kernel/llm.ts";
import { Orchestrator } from "../../src/orchestrator/machine.ts";

const hasShell = Bun.which("sh") !== null && Bun.which("sed") !== null;
const ADR = "docs/adr/ADR-0001-a.md";
const NOVO = "docs/adr/ADR-0009-motion.md";

function projeto(o: { mode?: "auto" | "strict"; mainAuthority?: boolean } = {}): string {
  const d = mkdtempSync(join(tmpdir(), "hx-perm-shell-"));
  mkdirSync(join(d, ".ai", "agents"), { recursive: true });
  mkdirSync(join(d, "docs", "adr"), { recursive: true });
  mkdirSync(join(d, "bin"), { recursive: true });
  writeFileSync(
    join(d, ".ai", "agents", "main.md"),
    `---\nname: main\ndescription: d\ntools: read_file, write_file, run_command\n${o.mainAuthority ? "authority: true\n" : ""}---\nprompt de main\n`,
  );
  writeFileSync(
    join(d, "config.toml"),
    `[operations]\nbackend = "local"\n[models]\nmain = "fake/coder"\n[tools]\nallow_commands = ["ls", "./bin/hx"]\n[validation]\nreview_enabled = false\n[permissions]\nmode = "${o.mode ?? "auto"}"\n`,
  );
  writeFileSync(join(d, ADR), "# ADR-0001\nvelho\n");
  // um `hx wiki new adr` de mentira: cria o ADR como o real criou no run 0cf6b3
  writeFileSync(join(d, "bin", "hx"), `#!/bin/sh\nprintf '# ADR-0009\\n' > ${NOVO}\necho criado\n`);
  chmodSync(join(d, "bin", "hx"), 0o755);
  writeFileSync(join(d, "lixo.txt"), "x");
  return d;
}

const reply = (o: Partial<LLMReply>): LLMReply => ({
  content: null,
  toolCalls: [],
  raw: null,
  usage: { inputTokens: 10, outputTokens: 10, costUsd: 0 },
  provider: null,
  ...o,
});
const cmd = (id: string, command: string) =>
  reply({ toolCalls: [{ id, name: "run_command", arguments: JSON.stringify({ command }) }] });

class ScriptedLLM {
  defaultModel = "fake/coder";
  seen: Message[][] = [];
  constructor(private script: LLMReply[]) {}
  async complete(m: Message[]): Promise<LLMReply> {
    this.seen.push(structuredClone(m));
    return this.script.shift() ?? reply({ content: "fim" });
  }
}

async function orch(dir: string, llm: ScriptedLLM) {
  const o = new Orchestrator(await loadConfig(dir), { echo: false });
  o.llm = llm as never;
  o.rebuildRegistry();
  const events: Record<string, unknown>[] = [];
  o.log.subscribers.push((r) => events.push(r));
  return { o, events };
}

const resultOf = (llm: ScriptedLLM, id: string): string => {
  for (const turn of llm.seen) {
    const m = turn.find((x) => x.role === "tool" && x.tool_call_id === id);
    if (m) return String(m.content);
  }
  return "";
};

/** Bytes de cada arquivo protegido do fixture (docs/adr e config.toml). */
function protegidos(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const f of readdirSync(join(dir, "docs", "adr"))) {
    out[`docs/adr/${f}`] = readFileSync(join(dir, "docs", "adr", f)).toString("base64");
  }
  out["config.toml"] = readFileSync(join(dir, "config.toml")).toString("base64");
  return out;
}

test.skipIf(!hasShell)(
  "sem autoridade: redirecionamento, hx wiki new adr, sed -i, rm e mv em caminho protegido acabam BLOCKED e a árvore volta byte a byte",
  async () => {
    const dir = projeto();
    const antes = protegidos(dir);
    const llm = new ScriptedLLM([
      cmd("1", "echo x > docs/adr/X.md"),
      cmd("2", './bin/hx wiki new adr "Motion nos componentes"'),
      cmd("3", `sed -i s/velho/novo/ ${ADR}`),
      cmd("4", `rm ${ADR}`),
      cmd("5", `mv ${ADR} docs/adr/ADR-0002-b.md`),
      cmd("6", "touch feito.txt && echo ok"),
      reply({ content: "pronto" }),
    ]);
    const { o, events } = await orch(dir, llm);
    await o.run("crie o ADR de motion");

    expect(resultOf(llm, "1")).toStartWith("BLOCKED:");
    const r2 = resultOf(llm, "2");
    expect(r2).toStartWith(
      `BLOCKED: the command changed protected path(s) ${NOVO} (docs/adr/**); the change was undone.`,
    );
    expect(r2).toContain("In auto mode only an agent with authority changes these paths.");
    // a saída do próprio comando vem depois
    expect(r2).toContain("[command output]\nexit=0\ncriado");
    for (const id of ["3", "4", "5"]) {
      expect(resultOf(llm, id)).toStartWith("BLOCKED: the command changed protected path(s)");
      expect(resultOf(llm, id)).toContain(ADR);
    }
    expect(resultOf(llm, "5")).toContain("docs/adr/ADR-0002-b.md");
    // o comando comum segue intacto
    expect(resultOf(llm, "6")).toStartWith("exit=0");
    expect(existsSync(join(dir, "feito.txt"))).toBe(true);

    expect(protegidos(dir)).toEqual(antes);
    expect(existsSync(join(dir, NOVO))).toBe(false);

    const blocked = events.filter(
      (e) => e.kind === "tool_call_blocked" && e.tool === "run_command",
    );
    expect(blocked.map((e) => e.target)).toEqual(
      expect.arrayContaining([NOVO, ADR, "docs/adr/ADR-0002-b.md"]),
    );
    expect(blocked.find((e) => e.target === NOVO)).toMatchObject({
      agent: "main",
      reason: `BLOCKED: the command changed protected path '${NOVO}' (docs/adr/**); the change was undone.`,
    });
    expect(events.find((e) => e.kind === "auto_blocked" && Array.isArray(e.undone))).toMatchObject({
      agent: "main",
      tool: "run_command",
      undone: [NOVO],
      floor: false,
    });
  },
  20_000,
);

test.skipIf(!hasShell)("com autoridade, o shell escreve no caminho protegido", async () => {
  const dir = projeto({ mainAuthority: true });
  const llm = new ScriptedLLM([cmd("1", "./bin/hx wiki new adr Motion"), reply({ content: "ok" })]);
  const { o, events } = await orch(dir, llm);
  await o.run("crie o ADR");
  expect(resultOf(llm, "1")).toStartWith("exit=0");
  expect(readFileSync(join(dir, NOVO), "utf8")).toBe("# ADR-0009\n");
  expect(events.some((e) => e.kind === "tool_call_blocked")).toBe(false);
});

test.skipIf(!hasShell)("autorização path: do gerente vale também para o shell", async () => {
  const dir = projeto();
  const llm = new ScriptedLLM([cmd("1", "./bin/hx wiki new adr Motion"), reply({ content: "ok" })]);
  const { o } = await orch(dir, llm);
  const grant = o.autoPolicy?.authorize("manager", {
    agent: "main",
    pattern: "path:docs/adr/ADR-0009*.md",
    reason: "a tarefa pede o ADR",
  });
  expect(typeof grant).toBe("object");
  await o.run("crie o ADR");
  expect(resultOf(llm, "1")).toStartWith("exit=0");
  expect(existsSync(join(dir, NOVO))).toBe(true);
});

test.skipIf(!hasShell)(
  "strict segue como antes: a allowlist decide; sem guarda do shell",
  async () => {
    const dir = projeto({ mode: "strict" });
    const llm = new ScriptedLLM([
      cmd("1", "./bin/hx wiki new adr Motion"),
      cmd("2", `sed -i s/velho/novo/ ${ADR}`),
      reply({ content: "ok" }),
    ]);
    const { o, events } = await orch(dir, llm);
    expect(o.permissionMode).toBe("strict");
    await o.run("crie o ADR");
    // comando na allowlist roda (o strict não ganhou o guarda; ver ADR-0024, emenda 2026-10-13)
    expect(resultOf(llm, "1")).toStartWith("exit=0");
    expect(existsSync(join(dir, NOVO))).toBe(true);
    // fora da allowlist: BLOCKED pela allowlist, antes de rodar
    expect(resultOf(llm, "2")).toStartWith("BLOCKED:");
    expect(resultOf(llm, "2")).toContain("is not in the allowlist");
    expect(readFileSync(join(dir, ADR), "utf8")).toBe("# ADR-0001\nvelho\n");
    expect(events.some((e) => String(e.kind).startsWith("auto_"))).toBe(false);
  },
  20_000,
);
