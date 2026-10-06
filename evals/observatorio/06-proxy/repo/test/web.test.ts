import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Config } from "../src/config.ts";
import { createServer } from "../src/server.ts";

const PUBLIC = join(import.meta.dir, "..", "public");
const ROOT = join(import.meta.dir, "fixtures", "runs-reais");
const config: Config = { port: 0, projects: [{ name: "real", root: ROOT }] };
const app = createServer(config);
const get = (path: string): Response => app.fetch(new Request(`http://localhost${path}`)) as Response;
// `new Request` normaliza `..`; aqui simulamos a URL crua que um cliente pode enviar.
const getRaw = (path: string): Response => {
  const req = new Request("http://localhost/");
  Object.defineProperty(req, "url", { value: `http://localhost${path}` });
  return app.fetch(req) as Response;
};

interface Formato {
  formatDateTime(iso: unknown): string;
  formatTime(iso: unknown): string;
  formatDuration(s: unknown): string;
  formatUsd(v: unknown): string;
  formatTokens(v: unknown): string;
  outcomeClass(o: unknown): string;
  outcomeLabel(o: unknown): string;
  isAlertEvent(e: unknown): boolean;
}
const specifier = join(PUBLIC, "format.js");
const fmt: Formato = await import(specifier);

describe("arquivos estáticos", () => {
  test("/ serve index.html e cada arquivo tem o content-type certo", async () => {
    const root = get("/");
    expect(root.status).toBe(200);
    expect(root.headers.get("content-type")).toContain("text/html");
    expect(await root.text()).toBe(readFileSync(join(PUBLIC, "index.html"), "utf8"));
    expect(get("/index.html").headers.get("content-type")).toContain("text/html");
    expect(get("/app.js").headers.get("content-type")).toContain("text/javascript");
    expect(get("/format.js").headers.get("content-type")).toContain("text/javascript");
    expect(get("/styles.css").headers.get("content-type")).toContain("text/css");
    expect(get("/app.js").status).toBe(200);
  });

  test("caminhos que saem de public/ ou inexistentes dão 404", () => {
    for (const p of ["/../package.json", "/%2e%2e/package.json", "/%2E%2E/%2E%2E/AGENTS.md", "/..%2fpackage.json", "//etc/passwd", "/etc/passwd", "/%2fetc/passwd", "/nao-existe.js", "/a%00b", "/%zz"]) {
      expect({ p, status: getRaw(p).status }).toEqual({ p, status: 404 });
    }
    expect(get("/%2e%2e/package.json").status).toBe(404);
  });

  test("/api/* continua respondendo", async () => {
    const res = get("/api/projects");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/json; charset=utf-8");
    expect(await res.json()).toEqual([{ name: "real", runs: 2 }]);
    expect(get("/api/nada").status).toBe(404);
  });

  test("index.html: lang pt-BR, app.js como módulo e regiões de projetos, runs e detalhe", async () => {
    const html = await get("/").text();
    expect(html).toContain('<html lang="pt-BR">');
    expect(html).toMatch(/<script type="module" src="\/app\.js"><\/script>/);
    for (const id of ["lista-projetos", "tabela-runs", "conteudo-detalhe"]) expect(html).toContain(`id="${id}"`);
  });
});

describe("format.js", () => {
  test("data local, hora local", () => {
    const d = new Date(2026, 9, 4, 14, 3, 5); // hora local
    expect(fmt.formatDateTime(d.toISOString())).toBe("04/10/2026 14:03:05");
    expect(fmt.formatTime(d.toISOString())).toBe("14:03:05");
    expect(fmt.formatDateTime(null)).toBe("—");
    expect(fmt.formatDateTime("lixo")).toBe("—");
  });

  test("duração", () => {
    expect(fmt.formatDuration(125)).toBe("2 min 5 s");
    expect(fmt.formatDuration(5)).toBe("5 s");
    expect(fmt.formatDuration(120)).toBe("2 min");
    expect(fmt.formatDuration(3725)).toBe("1 h 2 min 5 s");
    expect(fmt.formatDuration(0)).toBe("0 s");
    expect(fmt.formatDuration(undefined)).toBe("—");
  });

  test("USD com 4 casas e tokens com separador de milhar", () => {
    expect(fmt.formatUsd(0.12345)).toBe("US$ 0,1235");
    expect(fmt.formatUsd(2)).toBe("US$ 2,0000");
    expect(fmt.formatTokens(1234567)).toBe("1.234.567");
    expect(fmt.formatTokens(999)).toBe("999");
    expect(fmt.formatTokens(0)).toBe("0");
  });

  test("classe e rótulo do desfecho", () => {
    const casos: [string, string, string][] = [
      ["completed", "completed", "Concluído"],
      ["completed_unreviewed", "completed", "Concluído"],
      ["halted_budget", "failed", "Falhou"],
      ["failed_gate", "failed", "Falhou"],
      ["running", "running", "Em andamento"],
      ["empty", "empty", "Vazio"],
    ];
    for (const [outcome, cls, label] of casos) {
      expect(fmt.outcomeClass(outcome)).toBe(cls);
      expect(fmt.outcomeLabel(outcome)).toBe(label);
    }
    expect(fmt.outcomeClass("outra")).toBe("unknown");
    expect(fmt.outcomeLabel("outra")).toBe("outra");
  });

  test("destaque de falhas na linha do tempo", () => {
    expect(fmt.isAlertEvent({ kind: "phase_done", detail: "IMPLEMENT ok=false" })).toBe(true);
    expect(fmt.isAlertEvent({ kind: "phase_done", detail: "IMPLEMENT ok=true" })).toBe(false);
    expect(fmt.isAlertEvent({ kind: "review", detail: "approved=false" })).toBe(true);
    expect(fmt.isAlertEvent({ kind: "review", detail: "approved=true" })).toBe(false);
    expect(fmt.isAlertEvent({ kind: "tool_call", detail: "bash: ERROR: boom" })).toBe(true);
    expect(fmt.isAlertEvent({ kind: "tool_call", detail: "bash: BLOCKED: nao" })).toBe(true);
    expect(fmt.isAlertEvent({ kind: "tool_call", detail: "bash: ok" })).toBe(false);
  });
});

describe("app.js e styles.css (inspeção estática)", () => {
  const app = readFileSync(join(PUBLIC, "app.js"), "utf8");
  const css = readFileSync(join(PUBLIC, "styles.css"), "utf8");

  test("usa só rotas /api/* da F2 e importa format.js", () => {
    expect(app).toContain('"/api/projects"');
    expect(app).toContain("/api/projects/${encodeURIComponent(project)}/runs`");
    expect(app).toContain("/runs/${encodeURIComponent(runId)}`");
    const rotas = [...app.matchAll(/["'`]\/(?!format\.js)([a-z][^"'`$/]*)/g)].map((m) => m[1]);
    expect(rotas.every((r) => r === "api" || r === "api/projects" || r?.startsWith("api"))).toBe(true);
    expect(app).toContain('from "/format.js"');
  });

  test("status ≠ 200 e erro de rede viram mensagem na página", () => {
    expect(app).toContain("res.status !== 200");
    expect(app).toContain("catch (err)");
    expect(app).toContain("showError(");
    expect(app).toContain("Erro ao consultar");
  });

  test("rótulo em texto, th scope, foco visível, destaque de falha", () => {
    expect(app).toContain("outcomeLabel(outcome)");
    expect(app).toContain('scope: "col"');
    expect(app).toContain('scope: "row"');
    expect(css).toContain(":focus-visible");
    expect(css).toContain("tr.alerta");
    for (const c of ["completed", "failed", "running", "empty"]) expect(css).toContain(`.desfecho-${c}`);
  });

  test("index.html tem região de erro com role alert", () => {
    expect(readFileSync(join(PUBLIC, "index.html"), "utf8")).toContain('id="erro" role="alert"');
  });
});
