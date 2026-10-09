// Gerador das fixtures `tui/testdata/evals-*.json` (evals do hx na TUI).
//
// Os JSON saem do SERVIDOR REAL: `createServer` (src/server.ts) com `[hx] root` apontando para um
// diretório temporário cujo `docs/evals/` recebe cópias de `test/fixtures/evals/baseline-*.json`.
// Nada é editado à mão.
//
// Arquivos: `evals-list.json` (GET /api/evals), `evals-<id>.json` (GET /api/evals/<id>, um por
// baseline) e `evals-compare.json` (a = f05ae73, o mais antigo; b = df34c2d).
//
// Como regenerar:
//   bun tui/testdata/gen/gen-evals.ts
// ou, onde só `bun test` é permitido:
//   EVALS_UPDATE=1 bun test tui/testdata/gen/gen-evals.test.ts   (ou apague os evals-*.json e rode o teste)
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Config } from "../../../src/config.ts";
import { baselineId } from "../../../src/sources/evals.ts";
import { createServer, type Handler } from "../../../src/server.ts";

const ROOT = join(import.meta.dir, "..", "..", "..");
const FIX = join(ROOT, "test", "fixtures", "evals");

/** Mais antigo (a) e mais novo (b), nomes de arquivo das fixtures. */
export const ARQ_A = "baseline-f05ae73.json";
export const ARQ_B = "baseline-df34c2d.json";

type Saida = Record<string, string>;

async function get(app: Handler, path: string): Promise<string> {
  const res = await app.fetch(new Request(`http://localhost${path}`));
  if (res.status !== 200) throw new Error(`${path}: status ${res.status}`);
  const text = await res.text();
  return `${JSON.stringify(JSON.parse(text) as unknown, null, 2)}\n`;
}

/** Gera todos os arquivos `evals-*.json` (nome → conteúdo) sem gravar nada. */
export async function gerarEvals(): Promise<Saida> {
  const hxRoot = mkdtempSync(join(tmpdir(), "obs-evals-"));
  try {
    const dir = join(hxRoot, "docs", "evals");
    mkdirSync(dir, { recursive: true });
    for (const nome of [ARQ_A, ARQ_B]) copyFileSync(join(FIX, nome), join(dir, nome));
    const config: Config = { port: 0, projects: [], hx: { root: hxRoot } };
    const app = createServer(config);
    const idA = baselineId(ARQ_A);
    const idB = baselineId(ARQ_B);
    const out: Saida = {};
    out["evals-list.json"] = await get(app, "/api/evals");
    out[`evals-${idA}.json`] = await get(app, `/api/evals/${idA}`);
    out[`evals-${idB}.json`] = await get(app, `/api/evals/${idB}`);
    out["evals-compare.json"] = await get(app, `/api/evals/compare?a=${idA}&b=${idB}`);
    return out;
  } finally {
    rmSync(hxRoot, { recursive: true, force: true });
  }
}

export const TESTDATA = join(dirname(import.meta.path), "..");

if (import.meta.main) {
  const out = await gerarEvals();
  mkdirSync(TESTDATA, { recursive: true });
  for (const [nome, conteudo] of Object.entries(out)) writeFileSync(join(TESTDATA, nome), conteudo);
  console.log(`${Object.keys(out).length} arquivos gravados em tui/testdata/`);
}
