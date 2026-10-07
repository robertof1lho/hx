// ADR-0027 / SPEC-0014 W5: regras de caminho do Windows testadas no Linux pela costura
// `platform` do Sandbox e por um backend falso com raiz e realpath no formato `path.win32`.
import { expect, test } from "bun:test";
import { win32 } from "node:path";
import type { Operations } from "../../src/operations/local.ts";
import { Sandbox, fsTools } from "../../src/tools/fs.ts";
import { fakeOps } from "../fake-ops.ts";

const ROOT = win32.join("C:\\", "Users", "dev", "proj");

/** Backend falso: raiz Windows; `files` (com "/") existem; realpath devolve com "\" como o Windows. */
function winOps(files: Record<string, string> = {}, realpath?: (p: string) => string): Operations {
  const base = fakeOps();
  const norm = (p: string) => p.replace(/\\/g, "/").toLowerCase();
  const known = new Map(Object.entries(files).map(([k, v]) => [norm(k), v]));
  const dirs = new Set<string>();
  for (const k of known.keys()) {
    let d = k;
    while (d.includes("/")) {
      d = d.slice(0, d.lastIndexOf("/"));
      dirs.add(d);
    }
  }
  return {
    ...base,
    root: ROOT,
    exists: (p) => known.has(norm(p)) || dirs.has(norm(p)),
    isDir: (p) => dirs.has(norm(p)),
    readText: (p) => known.get(norm(p)) ?? "",
    listEntries: (p) => {
      const prefix = `${norm(p)}/`;
      const names = new Map<string, boolean>();
      for (const k of [...known.keys(), ...dirs]) {
        if (!k.startsWith(prefix)) continue;
        const rest = k.slice(prefix.length);
        const name = rest.split("/")[0] ?? "";
        names.set(name, rest.includes("/") || dirs.has(`${prefix}${name}`));
      }
      return [...names.entries()];
    },
    ...(realpath ? { realpath } : {}),
  };
}

const win = (ops: Operations = winOps(), extra: { denySecrets?: boolean } = {}) =>
  new Sandbox(ops, { platform: "win32", ...extra });

test("W5: aceita \\ e / e devolve o caminho com /", () => {
  const sb = win();
  expect(sb.resolve("src\\app.ts")).toBe("C:/Users/dev/proj/src/app.ts");
  expect(sb.resolve("src/app.ts")).toBe("C:/Users/dev/proj/src/app.ts");
  expect(sb.relative("C:\\Users\\dev\\proj\\src\\app.ts")).toBe("src/app.ts");
});

test("W5: recusa escape por .., por outra letra de unidade e por UNC", () => {
  const sb = win();
  expect(() => sb.resolve("..\\fora.txt")).toThrow(/outside the sandbox/);
  expect(() => sb.resolve("D:\\proj\\x.ts")).toThrow(/outside the sandbox/);
  expect(() => sb.resolve("D:/proj/x.ts")).toThrow(/outside the sandbox/);
  expect(() => sb.resolve("D:x.ts")).toThrow(/outside the sandbox/);
  expect(() => sb.resolve("\\\\servidor\\share\\x")).toThrow(/outside the sandbox/);
  expect(() => sb.resolve("C:\\Users\\dev\\proj2\\x")).toThrow(/outside the sandbox/); // prefixo
  expect(() => sb.resolve("c:\\users\\dev\\outro\\x")).toThrow(/outside the sandbox/);
});

test("W5: caminho absoluto dentro da raiz com outra caixa passa e fica com a grafia da raiz", () => {
  const sb = win();
  expect(sb.resolve("c:\\users\\DEV\\Proj\\src\\app.ts")).toBe("C:/Users/dev/proj/src/app.ts");
  expect(sb.relative("c:/users/dev/PROJ/src/app.ts")).toBe("src/app.ts");
});

test("W5: ':' colado no meio do caminho (outra unidade, fluxo alternativo) é recusado", () => {
  const sb = win();
  expect(() => sb.resolve("src/D:/x")).toThrow(/':' is not allowed/);
  expect(() => sb.resolve("a.txt:oculto")).toThrow(/':' is not allowed/);
});

test("W5: realpath com \\ e caixa diferente continua dentro; symlink para outra unidade é negado", () => {
  const dentro = win(winOps({}, (p) => p.replace(/\//g, "\\").toUpperCase()));
  expect(dentro.resolve("src/novo.ts")).toBe("C:/Users/dev/proj/src/novo.ts");

  const fora = win(
    winOps({ "C:/Users/dev/proj/link/x": "" }, (p) =>
      p.toLowerCase().includes("/link") ? "D:\\segredo\\x" : p.replace(/\//g, "\\"),
    ),
  );
  expect(() => fora.resolve("link/x")).toThrow(
    /outside the sandbox: link\/x \(symlink to D:\/segredo/,
  );
});

test("W5: escopo e segredos comparam sem caixa no Windows", () => {
  const scoped = new Sandbox(winOps(), {
    platform: "win32",
    writePaths: ["Docs/**"],
  });
  expect(scoped.resolve("docs\\a.md", "write")).toBe("C:/Users/dev/proj/docs/a.md");
  expect(() => scoped.resolve("src\\a.ts", "write")).toThrow(/not granted for write/);

  const sb = win(winOps(), { denySecrets: true });
  expect(() => sb.resolve(".ENV")).toThrow(/secret path denied/);
  expect(() => sb.resolve(".GIT\\config")).toThrow(/secret path denied/);
  // no Linux a caixa conta (são arquivos distintos)
  expect(new Sandbox(winOps(), { platform: "linux", denySecrets: true }).resolve(".GIT/x")).toBe(
    "C:/Users/dev/proj/.GIT/x",
  );
});

test("W5: no Windows com raiz POSIX remota (ssh/container), as regras POSIX valem", () => {
  const remoto = new Sandbox(fakeOps(), { platform: "win32", denySecrets: true });
  expect(remoto.resolve(".ENV/x")).toBe("/remoto/.ENV/x"); // a caixa conta no Linux remoto
  expect(remoto.resolve("D:/x")).toBe("/remoto/D:/x"); // nome POSIX, não letra de unidade
  expect(() => remoto.resolve("..\\fora")).toThrow(/outside the sandbox/);
});

test("W5: read_file, write_file e list_dir devolvem caminhos com /", () => {
  const ops = winOps({ "C:/Users/dev/proj/src/app.ts": "a\nb\n" });
  const writes: string[] = [];
  ops.writeText = (p) => {
    writes.push(p);
  };
  const tools = new Map(fsTools(win(ops)).map((t) => [t.name, t]));
  const read = String(tools.get("read_file")?.fn({ path: "src\\app.ts" }));
  expect(read.startsWith("# src/app.ts (lines 1-2 of 2)")).toBe(true);
  expect(String(tools.get("write_file")?.fn({ path: "src\\b.ts", content: "x" }))).toStartWith(
    "ok: src/b.ts written",
  );
  expect(writes).toEqual(["C:/Users/dev/proj/src/b.ts"]);
  expect(String(tools.get("list_dir")?.fn({ path: "src" }))).toBe("- src/app.ts");
});
