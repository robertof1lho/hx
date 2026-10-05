// SPEC-0013 Q54 (critérios 1 e 5): `[permissions]` no loader e no doctor, `--permission-mode`
// e o canal do operador (`hx approvals [--json]`, `hx approve … [--deny]`) num projeto temporário.
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../../src/config.ts";
import {
  type ApprovalRecord,
  readApproval,
  writeRequest,
} from "../../src/permissions/approvals.ts";

const CLI = join(import.meta.dir, "..", "..", "src", "cli.ts");
const BUN = process.execPath;

function projeto(extra = ""): string {
  const d = mkdtempSync(join(tmpdir(), "hx-approvals-cli-"));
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

const pedido = (runId: string, id: string, at: string): ApprovalRecord => ({
  approvalId: id,
  runId,
  status: "pending",
  agent: "implementer",
  tool: "run_command",
  summary: "git push origin main",
  reason: "potentially destructive: git push publishes to a remote",
  cwd: "/p",
  requestedAt: at,
});

test("Q54.1 [permissions]: padrão strict/1800; auto e timeout lidos; modo inválido falha", async () => {
  expect((await loadConfig(projeto())).permissions).toEqual({
    mode: "strict",
    approvalTimeoutS: 1800,
  });
  const auto = await loadConfig(projeto('[permissions]\nmode = "auto"\napproval_timeout_s = 60\n'));
  expect(auto.permissions).toEqual({ mode: "auto", approvalTimeoutS: 60 });
  await expect(loadConfig(projeto('[permissions]\nmode = "yolo"\n'))).rejects.toThrow(
    /\[permissions\]\.mode inválido/,
  );
});

test("Q54.1 hx doctor mostra [permissions] (texto e --json)", async () => {
  const dir = projeto('[permissions]\nmode = "auto"\napproval_timeout_s = 90\n');
  const txt = await hx(dir, "doctor");
  expect(txt.out).toContain("permissões: mode=auto approval_timeout_s=90");
  const js = await hx(dir, "doctor", "--json");
  expect(JSON.parse(js.out).permissoes).toEqual({ mode: "auto", approvalTimeoutS: 90 });
});

test("Q54.1 --permission-mode inválido sai com 2 antes de rodar", async () => {
  const r = await hx(projeto(), "run", "tarefa", "--permission-mode", "talvez");
  expect(r.code).toBe(2);
  expect(r.err).toContain("--permission-mode aceita strict ou auto");
});

test("Q54.5 hx approvals lista pendentes do mais novo, --run filtra, --json é JSON", async () => {
  const dir = projeto();
  const runs = join(dir, ".ai", "runs");
  writeRequest(join(runs, "r1"), pedido("r1", "a1", "2026-10-05T10:00:00.000Z"));
  writeRequest(join(runs, "r2"), pedido("r2", "b1", "2026-10-05T11:00:00.000Z"));
  const txt = await hx(dir, "approvals");
  expect(txt.code).toBe(0);
  expect(txt.out.indexOf("b1")).toBeLessThan(txt.out.indexOf("a1"));
  expect(txt.out).toContain("hx approve r2 b1");
  const js = await hx(dir, "approvals", "--json");
  expect((JSON.parse(js.out) as ApprovalRecord[]).map((r) => r.approvalId)).toEqual(["b1", "a1"]);
  const one = await hx(dir, "approvals", "--run", "r1", "--json");
  expect((JSON.parse(one.out) as ApprovalRecord[]).map((r) => r.approvalId)).toEqual(["a1"]);
  expect((await hx(dir, "approvals", "--run", "../x")).code).toBe(2);
});

test("Q54.5 hx approve aprova/nega só pendente; ids desconhecidos dão erro", async () => {
  const dir = projeto();
  const runs = join(dir, ".ai", "runs");
  writeRequest(join(runs, "r1"), pedido("r1", "a1", "2026-10-05T10:00:00.000Z"));
  writeRequest(join(runs, "r1"), pedido("r1", "a2", "2026-10-05T10:01:00.000Z"));

  const ok = await hx(dir, "approve", "r1", "a1");
  expect(ok.code).toBe(0);
  expect(readApproval(join(runs, "r1"), "a1")).toMatchObject({
    status: "approved",
    decidedBy: "operator",
  });

  const no = await hx(dir, "approve", "r1", "a2", "--deny", "--reason", "sem push hoje");
  expect(no.code).toBe(0);
  const rec = JSON.parse(readFileSync(join(runs, "r1", "approvals", "a2.json"), "utf8"));
  expect(rec).toMatchObject({ status: "denied", decisionReason: "sem push hoje" });

  const again = await hx(dir, "approve", "r1", "a1", "--deny");
  expect(again.code).toBe(1);
  expect(again.err).toContain("já decidida");
  expect((await hx(dir, "approve", "r1", "zz")).err).toContain("não existe");
  expect((await hx(dir, "approve", "rX", "a1")).code).toBe(1);
  expect((await hx(dir, "approve", "r1")).code).toBe(2);
  const left = await hx(dir, "approvals", "--json");
  expect(JSON.parse(left.out)).toEqual([]);
});
