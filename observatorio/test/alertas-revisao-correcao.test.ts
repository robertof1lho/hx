// Alertas de revisão degradada e de correção sem progresso, a partir dos eventos do run
// (runs do finance-plan, 2026-10-12: revisor na família do implementador por falta de cota;
// 07b085 repetiu 5 CORRECT sem mudar nada até o operador parar).
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Alerta, type RunStat, computeAlerts, listRunStats } from "../src/aggregates";

const FIX = join(import.meta.dir, "fixtures", "alertas");
const CASOS = [
  "degradada",
  "aceita",
  "correct-zero",
  "escalonamento",
  "reprovacoes",
  "com-progresso",
] as const;
const failGit = (): null => null;
// fixtures: 2026-10-12 10:00–10:17 UTC
const NOW = Date.parse("2026-10-12T10:20:00Z");
const H = 3_600_000;

let root = "";
let stats: RunStat[] = [];
beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "alertas-rc-"));
  for (const caso of CASOS) {
    const dir = join(root, ".ai", "runs", caso);
    mkdirSync(dir, { recursive: true });
    copyFileSync(join(FIX, `${caso}.jsonl`), join(dir, "events.jsonl"));
  }
  stats = listRunStats([{ name: "fp", root }], { git: failGit });
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

const base = { vms: [], proxies: [], usdHoje: 0, usdDia: 20 };
const alertas = (now = NOW): Alerta[] => computeAlerts({ ...base, runs: stats, now });
const doTipo = (tipo: string, now = NOW): Alerta[] => alertas(now).filter((a) => a.tipo === tipo);

describe("revisao_degradada", () => {
  test("um alerta por run, com modelo pedido, modelo usado e cooldown mais recente", () => {
    const a = doTipo("revisao_degradada");
    expect(a).toHaveLength(1);
    const [al] = a;
    expect(al).toMatchObject({ nivel: "atencao", tipo: "revisao_degradada", alvo: "fp/degradada" });
    expect(al?.desde).toBe(new Date(1791799261 * 1000).toISOString());
    expect(al?.motivo).toContain("revisão sem independência de família");
    expect(al?.motivo).toContain("pediu gpt-5.6-terra");
    expect(al?.motivo).toContain("usou claude-sonnet-5");
    // o último model_cooldown_skip vale, não o primeiro
    expect(al?.motivo).toContain("gpt-5.6-terra até 2026-10-12 16:00 UTC");
    expect(al?.motivo).not.toContain("14:00");
    // modelo sem cooldown visto aparece sem data
    expect(al?.motivo).toContain("gemini-3-pro");
    expect(al?.motivo).not.toContain("gemini-3-pro até");
  });

  test("fora da janela dos alertas de run não alerta", () => {
    expect(doTipo("revisao_degradada", NOW + 7 * H)).toEqual([]);
  });

  test('mesma família aceita pela config (family_guard = "model") não alerta', () => {
    // O operador assina só Claude: revisor Claude é o caso normal, não uma degradação.
    expect(doTipo("revisao_degradada").map((a) => a.alvo)).not.toContain("fp/aceita");
    expect(stats.find((s) => s.runId === "aceita")?.degradacao).toBeUndefined();
  });
});

describe("correcao_sem_progresso", () => {
  const porRun = (): Map<string, Alerta> =>
    new Map(doTipo("correcao_sem_progresso").map((a) => [a.alvo, a]));

  test("CORRECT com changed = 0", () => {
    const a = porRun().get("fp/correct-zero");
    expect(a).toMatchObject({ nivel: "atencao", tipo: "correcao_sem_progresso" });
    expect(a?.motivo).toContain("CORRECT sem mudança");
    expect(a?.motivo).toContain("halted_no_progress");
    expect(a?.desde).toBe(new Date(1791799401 * 1000).toISOString());
  });

  test("escalonamento pulado (sem modelo mais forte)", () => {
    const a = porRun().get("fp/escalonamento");
    expect(a?.motivo).toContain("escalonamento pulado");
    expect(a?.motivo).toContain("claude-opus-5");
    expect(a?.motivo).toContain("em andamento");
  });

  test("duas revisões seguidas reprovadas", () => {
    const a = porRun().get("fp/reprovacoes");
    expect(a?.motivo).toContain("2 revisões seguidas reprovadas");
    expect(a?.motivo).toContain("halted_user");
    expect(a?.motivo).not.toContain("CORRECT sem mudança");
    expect(a?.desde).toBe(new Date(1791799500 * 1000).toISOString());
  });

  test("run com progresso (e runs sem sinal) não alerta; um alerta por run", () => {
    const m = porRun();
    expect(m.has("fp/com-progresso")).toBe(false);
    expect(m.has("fp/degradada")).toBe(false);
    expect([...m.keys()].sort()).toEqual(["fp/correct-zero", "fp/escalonamento", "fp/reprovacoes"]);
    expect(doTipo("correcao_sem_progresso")).toHaveLength(3);
  });

  test("fora da janela dos alertas de run não alerta", () => {
    expect(doTipo("correcao_sem_progresso", NOW + 7 * H)).toEqual([]);
  });
});
