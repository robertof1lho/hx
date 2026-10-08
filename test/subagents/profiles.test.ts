import { expect, test } from "bun:test";
// paridade: reference/tests/test_eager_skills.py (parcial), profiles no e2e
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadProfiles, profileTools } from "../../src/subagents/profiles.ts";
import { type Tool, ToolRegistry } from "../../src/tools/registry.ts";

test("loadProfiles le .md com frontmatter", () => {
  const d = mkdtempSync(join(tmpdir(), "hx-ag-"));
  writeFileSync(
    join(d, "main.md"),
    "---\nname: main\ndescription: implementa\ntools: read_file, write_file\nmax_iterations: 30\n---\nvocê é o main\n",
  );
  writeFileSync(
    join(d, "reviewer.md"),
    "---\nname: reviewer\ndescription: revisa\nmodel: claude-sonnet-5\ntools: read_file\neager_skills: revisao\n---\nvocê revisa\n",
  );
  const p = loadProfiles(d);
  expect(Object.keys(p).sort()).toEqual(["main", "reviewer"]);
  expect(p.main!.tools).toEqual(["read_file", "write_file"]);
  expect(p.main!.maxIterations).toBe(30);
  expect(p.main!.model).toBeNull();
  expect(p.reviewer!.model).toBe("claude-sonnet-5");
  expect(p.reviewer!.eagerSkills).toEqual(["revisao"]);
  expect(p.main!.systemPrompt).toBe("você é o main");
});

test("loadProfiles em camadas: o último root a definir um nome vence (ADR-0018)", () => {
  const vanilla = mkdtempSync(join(tmpdir(), "hx-ag-vanilla-"));
  const local = mkdtempSync(join(tmpdir(), "hx-ag-local-"));
  writeFileSync(join(vanilla, "main.md"), "---\nname: main\ndescription: vanilla\n---\nv\n");
  writeFileSync(
    join(vanilla, "reviewer.md"),
    "---\nname: reviewer\ndescription: vanilla\n---\nv\n",
  );
  writeFileSync(join(local, "main.md"), "---\nname: main\ndescription: local\n---\nl\n");

  const p = loadProfiles([vanilla, join(tmpdir(), "hx-ag-inexistente-1"), local]);
  expect(Object.keys(p).sort()).toEqual(["main", "reviewer"]);
  expect(p.main!.description).toBe("local");
  expect(p.reviewer!.description).toBe("vanilla");
});

test("Q17.3/Q16: require_completion e limiares de repetição vêm do frontmatter", () => {
  const d = mkdtempSync(join(tmpdir(), "hx-ag-q17-"));
  writeFileSync(
    join(d, "rev.md"),
    "---\nname: rev\nrequire_completion: true\nrepetition_warn: 4\nrepetition_stop: 8\n---\nx\n",
  );
  writeFileSync(join(d, "plain.md"), "---\nname: plain\n---\ny\n");
  const p = loadProfiles(d);
  expect(p.rev!.requireCompletion).toBe(true);
  expect(p.rev!.repetition).toEqual({ warnAfter: 4, stopAfter: 8 });
  expect(p.plain!.requireCompletion).toBe(false);
  expect(p.plain!.repetition).toBeUndefined();
});

test("C4: final_report e final_verdict vêm do frontmatter; ausentes não aparecem no perfil", () => {
  const d = mkdtempSync(join(tmpdir(), "hx-ag-final-"));
  writeFileSync(join(d, "reader.md"), "---\nname: reader\nfinal_report: true\n---\nx\n");
  writeFileSync(join(d, "rev.md"), "---\nname: rev\nfinal_verdict: true\n---\nx\n");
  writeFileSync(join(d, "plain.md"), "---\nname: plain\n---\ny\n");
  const p = loadProfiles(d);
  expect(p.reader!.finalReport).toBe(true);
  expect(p.reader!.finalVerdict).toBeUndefined();
  expect(p.rev!.finalVerdict).toBe(true);
  expect(p.rev!.finalReport).toBeUndefined();
  expect(p.plain!.finalReport).toBeUndefined();
});

test("Q34.1: output_schema do frontmatter vira outputSchema; JSON inválido falha alto", () => {
  const d = mkdtempSync(join(tmpdir(), "hx-ag-"));
  writeFileSync(
    join(d, "rev.md"),
    '---\nname: rev\noutput_schema: {"type":"object","required":["a"]}\n---\nx\n',
  );
  writeFileSync(join(d, "plain.md"), "---\nname: plain\n---\nx\n");
  const p = loadProfiles(d);
  expect(p.rev!.outputSchema).toEqual({ type: "object", required: ["a"] });
  expect(p.plain!.outputSchema).toBeUndefined();

  const bad = mkdtempSync(join(tmpdir(), "hx-ag-"));
  writeFileSync(join(bad, "x.md"), "---\nname: x\noutput_schema: {nope\n---\nx\n");
  expect(() => loadProfiles(bad)).toThrow(/output_schema/);
});

// NET: rede é permissão do perfil — `none` (padrão) ou `open`; só `open` recebe web_fetch/web_search.
test("NET.2: loadProfiles lê network (none padrão, open) e recusa valor inválido", () => {
  const d = mkdtempSync(join(tmpdir(), "hx-ag-net-"));
  writeFileSync(join(d, "a.md"), "---\nname: a\ntools: read_file\n---\nx\n");
  writeFileSync(
    join(d, "b.md"),
    "---\nname: b\nnetwork: open\ntools: read_file, web_fetch, web_search\n---\nx\n",
  );
  writeFileSync(join(d, "c.md"), "---\nname: c\nnetwork: none\n---\nx\n");
  const p = loadProfiles(d);
  expect(p.a?.network).toBe("none");
  expect(p.b?.network).toBe("open");
  expect(p.c?.network).toBe("none");

  const bad = mkdtempSync(join(tmpdir(), "hx-ag-net-bad-"));
  writeFileSync(join(bad, "x.md"), "---\nname: x\nnetwork: allowlist\n---\nx\n");
  expect(() => loadProfiles(bad)).toThrow(/network inválido 'allowlist'/);
});

test("NET.3: perfil sem network open que lista web_fetch é recusado no loader", () => {
  const d = mkdtempSync(join(tmpdir(), "hx-ag-net-tools-"));
  writeFileSync(join(d, "x.md"), "---\nname: x\ntools: read_file, web_fetch\n---\nx\n");
  expect(() => loadProfiles(d)).toThrow(/web_fetch exige network: open/);
});

test("NET.3: profileTools só entrega web_fetch/web_search a perfil com network open", () => {
  const tool = (name: string): Tool => ({ name, description: "", parameters: {}, fn: () => "ok" });
  const reg = new ToolRegistry(["read_file", "web_fetch", "web_search"].map(tool));
  const base = { tools: [] as string[], runtime: "model", name: "p" };
  // perfil sem lista de ferramentas recebe o registry inteiro — menos as de rede, salvo `open`
  expect(profileTools(reg, { ...base }).names()).toEqual(["read_file"]);
  expect(profileTools(reg, { ...base, network: "none" }).names()).toEqual(["read_file"]);
  expect(profileTools(reg, { ...base, network: "open" }).names()).toEqual([
    "read_file",
    "web_fetch",
    "web_search",
  ]);
  expect(
    profileTools(reg, { ...base, tools: ["read_file", "web_search"], network: "open" }).names(),
  ).toEqual(["read_file", "web_search"]);
  // perfil montado em código sem passar pelo loader: falha fechado
  expect(() => profileTools(reg, { ...base, tools: ["web_fetch"] })).toThrow(/network: open/);
  // runtime claude_agent traz as próprias ferramentas; as de rede do hx ficam fora sem `open`
  expect(profileTools(reg, { ...base, runtime: "claude_agent" }).names()).toEqual(["read_file"]);
});

// SPEC-0013 Q57.3/Q57.4: perfis padrão pedem escrita cedo e proíbem arquivos de rascunho.
const AGENTS = join(import.meta.dir, "..", "..", ".ai", "agents");
const perfil = (nome: string) => readFileSync(join(AGENTS, `${nome}.md`), "utf8");
// texto corrido: a quebra de linha do perfil não decide o teste
const corrido = (nome: string) => perfil(nome).replace(/\s+/g, " ");

test("Q57.3: revisor recusa arquivos novos desnecessários; implementadores não os deixam", () => {
  const rev = perfil("reviewer");
  expect(rev).toContain("New untracked files");
  expect(rev).toContain("a new file the task does not need");
  expect(corrido("main")).toContain(
    "delete the scratch tests, debug scripts and dumps you created",
  );
  expect(corrido("implementer")).toContain(
    "delete scratch tests, debug scripts and dumps you created",
  );
});

test("Q57.4: main e implementer pedem a primeira edição depois de ler só o que a tarefa aponta", () => {
  expect(corrido("main")).toContain(
    "make your first edit (usually a failing test) right after the files the task points to",
  );
  expect(corrido("implementer")).toContain(
    "make the first edit (usually a failing test) as soon as one criterion is mapped",
  );
});

// ADR-0030: `avoid_family: implementer` — o perfil nunca recebe modelo da família do implementador.
test("avoid_family: implementer vira avoidFamily; ausente fica fora; valor desconhecido falha alto", () => {
  const d = mkdtempSync(join(tmpdir(), "hx-ag-family-"));
  writeFileSync(join(d, "judge.md"), "---\nname: judge\navoid_family: implementer\n---\nx\n");
  writeFileSync(join(d, "plain.md"), "---\nname: plain\n---\ny\n");
  const p = loadProfiles(d);
  expect(p.judge!.avoidFamily).toBe("implementer");
  expect(p.plain!.avoidFamily).toBeUndefined();

  const bad = mkdtempSync(join(tmpdir(), "hx-ag-family-bad-"));
  writeFileSync(join(bad, "judge.md"), "---\nname: judge\navoid_family: openai\n---\nx\n");
  expect(() => loadProfiles(bad)).toThrow(/avoid_family/);
});

test("ADR-0033: `skills:` do frontmatter filtra o catálogo; ausente não aparece, vazio = nenhuma", () => {
  const d = mkdtempSync(join(tmpdir(), "hx-ag-skills-"));
  writeFileSync(join(d, "cur.md"), "---\nname: cur\nskills: wiki, adr\n---\nx\n");
  writeFileSync(join(d, "nada.md"), "---\nname: nada\nskills:\n---\nx\n");
  writeFileSync(join(d, "plain.md"), "---\nname: plain\n---\nx\n");
  const p = loadProfiles(d);
  expect(p.cur!.skills).toEqual(["wiki", "adr"]);
  expect(p.nada!.skills).toEqual([]);
  expect(p.plain!.skills).toBeUndefined();
});
