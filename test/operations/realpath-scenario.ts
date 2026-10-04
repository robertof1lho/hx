// Cenário compartilhado das integrações REAIS de symlink (S1a): roda contra
// qualquer backend remoto (container, ssh) montado por `make(root)`. Não é um
// teste por si: é chamado por container.e2e.test.ts e ssh.e2e.test.ts.
import { expect } from "bun:test";
import type { Operations } from "../../src/operations/local.ts";
import { Sandbox, fsTools } from "../../src/tools/fs.ts";

export async function symlinkScenario(make: (root: string) => Operations): Promise<void> {
  const base = `/tmp/hx-s1a-${Date.now()}`;
  const root = `${base}/raiz`;
  const fora = `${base}/fora`;
  const admin = make("/");
  const sh = async (cmd: string) => {
    const r = await admin.run(cmd, 20);
    if (r.exitCode !== 0) throw new Error(`falha em "${cmd}": ${r.stderr}`);
  };
  try {
    await sh(
      [
        `mkdir -p ${root}/sub ${fora}`,
        `echo segredo > ${fora}/segredo.txt`,
        `ln -s ../fora ${root}/link`,
        `ln -s ../fora/novo.txt ${root}/pendente`,
        `ln -s sub ${root}/rel`,
        `ln -s b ${root}/a && ln -s a ${root}/b`,
        `ln -s raiz ${base}/raizlink`,
      ].join(" && "),
    );

    const ops = make(root);
    const realpath = (p: string): string => {
      if (typeof ops.realpath !== "function") throw new Error("backend sem realpath");
      return ops.realpath(p);
    };
    // o backend resolve de verdade
    expect(realpath(`${root}/link/x`)).toBe(fora);
    expect(realpath(`${root}/link`)).toBe(fora);
    expect(realpath(`${root}/sub/novo/x.txt`)).toBe(`${root}/sub`);
    expect(realpath(`${root}/rel/novo`)).toBe(`${root}/sub`);
    expect(realpath(`${root}/pendente`)).toBe(fora); // destino inexistente: o ancestral
    expect(realpath(root)).toBe(root);
    expect(realpath(`${base}/raizlink/sub`)).toBe(`${root}/sub`);
    expect(() => realpath(`${root}/a`)).toThrow(/realpath/); // ciclo: falha fechada

    // e a contenção usa isso
    const sb = new Sandbox(ops);
    expect(() => sb.resolve("link/segredo.txt")).toThrow(/outside the sandbox/);
    expect(() => sb.resolve("link/novo.txt", "write")).toThrow(/outside the sandbox/);
    expect(() => sb.resolve("pendente", "write")).toThrow(/outside the sandbox/);
    expect(() => sb.resolve("a")).toThrow(); // ciclo
    expect(sb.resolve("rel/x.txt", "write")).toBe(`${root}/rel/x.txt`);
    expect(sb.resolve("sub/novo/dir/y.txt", "write")).toBe(`${root}/sub/novo/dir/y.txt`);

    const tools = fsTools(sb);
    const read = tools.find((t) => t.name === "read_file")!;
    const write = tools.find((t) => t.name === "write_file")!;
    expect(() => read.fn({ path: "link/segredo.txt" })).toThrow(/outside the sandbox/);
    expect(() => write.fn({ path: "link/invasor.txt", content: "x" })).toThrow(
      /outside the sandbox/,
    );
    expect(ops.exists(`${fora}/invasor.txt`)).toBe(false);
    expect(await write.fn({ path: "sub/ok.txt", content: "dentro\n" })).toMatch(/^ok:/);
    expect(await read.fn({ path: "sub/ok.txt" })).toContain("dentro");

    // raiz que é ela mesma um symlink não bloqueia o próprio conteúdo
    const viaLink = new Sandbox(make(`${base}/raizlink`));
    expect(viaLink.resolve("sub/ok.txt")).toBe(`${base}/raizlink/sub/ok.txt`);
    expect(() => viaLink.resolve("link/segredo.txt")).toThrow(/outside the sandbox/);
  } finally {
    await admin.run(`rm -rf ${base}`, 20);
  }
}
