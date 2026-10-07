// Os testes nunca leem o ~/.hx real: o registro central de runs do hx (`$HX_HOME/runs/index.jsonl`)
// de quem roda a suíte acrescentaria projetos às respostas da API.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.HX_HOME = mkdtempSync(join(tmpdir(), "obs-test-hxhome-"));
