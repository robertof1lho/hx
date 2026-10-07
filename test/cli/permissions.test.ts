// SPEC-0013 Q55 (critérios 1 e 6): `[permissions]` no loader e no doctor, `--permission-mode`
// e a auditoria só-leitura `hx authorizations [--run] [--json]` num projeto temporário.
import { expect, test } from "bun:test";
import { appendFileSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../../src/config/index.ts";

const CLI = join(import.meta.dir, "..", "..", "src", "cli.ts");
const BUN = process.execPath;

function projeto(extra = ""): string {
  const d = mkdtempSync(join(tmpdir(), "hx-perm-cli-"));
  mkdirSync(join(d, ".ai", "agents"), { recursive: true });
  writeFileSync(join(d, ".ai", "agents", "main.md"), "---\nname: main\ndescription: d\n---\np\n");
  writeFileSync(
    join(d, "config.toml"),
    `[models]\nmain = "m"\n[operations]\nbackend = "local"\n${extra}`,
  );
  return d;
}

async function hx(dir: string, ...args: string[]) {
  const proc = Bun.spawn([BUN, "run", CLI, ...args, "--root", dir], {
    stdout: "pipe",
    stderr: "pipe",
  });
  const code = await proc.exited;
  return {
    code,
    out: await new Response(proc.stdout).text(),
    err: await new Response(proc.stderr).text(),
  };
}

test("Q55.1 [permissions].mode: padrão strict; auto lido; modo inválido falha", async () => {
  expect((await loadConfig(projeto())).permissions).toEqual({ mode: "strict" });
  expect((await loadConfig(projeto('[permissions]\nmode = "auto"\n'))).permissions).toEqual({
    mode: "auto",
  });
  await expect(loadConfig(projeto('[permissions]\nmode = "yolo"\n'))).rejects.toThrow(
    /\[permissions\]\.mode inválido/,
  );
});

test("Q55.1 hx doctor mostra [permissions] (texto e --json)", async () => {
  const dir = projeto('[permissions]\nmode = "auto"\n');
  const txt = await hx(dir, "doctor");
  expect(txt.out).toContain("permissões: mode=auto");
  expect(txt.out).toContain("auto_without_jail");
  const js = await hx(dir, "doctor", "--json");
  expect(JSON.parse(js.out).permissoes).toEqual({ mode: "auto" });
});

test("Q55.1 --permission-mode inválido sai com 2 antes de rodar", async () => {
  const r = await hx(projeto(), "run", "tarefa", "--permission-mode", "talvez");
  expect(r.code).toBe(2);
  expect(r.err).toContain("--permission-mode aceita strict ou auto");
});

test("Q55.6 hx authorizations: auditoria da mais nova, --run filtra, --json", async () => {
  const dir = projeto();
  const g = (runId: string, id: string, at: string) =>
    `${JSON.stringify({ id, agent: "implementer", pattern: "rm -rf build", reason: "r", by: "manager", runId, at })}\n`;
  for (const [run, id, at] of [
    ["r1", "g1", "2026-10-05T10:00:00.000Z"],
    ["r2", "g1", "2026-10-05T11:00:00.000Z"],
  ] as const) {
    mkdirSync(join(dir, ".ai", "runs", run), { recursive: true });
    appendFileSync(join(dir, ".ai", "runs", run, "authorizations.jsonl"), g(run, id, at));
  }
  const all = JSON.parse((await hx(dir, "authorizations", "--json")).out) as { runId: string }[];
  expect(all.map((x) => x.runId)).toEqual(["r2", "r1"]);
  const one = JSON.parse((await hx(dir, "authorizations", "--run", "r1", "--json")).out);
  expect(one).toHaveLength(1);
  const txt = await hx(dir, "authorizations");
  expect(txt.out).toContain("manager → implementer: rm -rf build");
  expect((await hx(dir, "authorizations", "--run", "../x")).code).toBe(2);
  expect((await hx(projeto(), "authorizations")).out).toContain("nenhuma autorização");
});
