#!/usr/bin/env node
/**
 * Matriz de build da CI (build-portable.yml): um executável compilado por alvo (ADR-0027).
 *
 * Cada alvo roda num runner do próprio SO, para o passo de verificação poder executar o binário
 * (linux-arm64 é compilado em cruz no runner x64 e só conferido com `file`). A versão do Bun
 * vem de `.bun-version`, a mesma do desenvolvimento e do ci.yml: nunca `latest`.
 *
 *   node scripts/ci-build-matrix.mjs                  # JSON completo
 *   node scripts/ci-build-matrix.mjs --github-actions # {"include":[...]} para `matrix`
 *   BUILD_TARGET=windows-x64 node scripts/ci-build-matrix.mjs --env
 */

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const bunVersion = readFileSync(join(root, ".bun-version"), "utf-8").trim();

export const buildMatrix = {
  targets: [
    { os: "ubuntu-24.04", target: "linux-x64", artifact: "hx-linux-x64", run: true },
    { os: "ubuntu-24.04", target: "linux-arm64", artifact: "hx-linux-arm64", run: false },
    { os: "windows-latest", target: "windows-x64", artifact: "hx-windows-x64.exe", run: true },
  ],
  bun_version: bunVersion,
};

const mode = process.argv[2];
if (mode === "--github-actions") {
  const include = buildMatrix.targets.map((t) => ({ ...t, bun_version: bunVersion }));
  console.log(JSON.stringify({ include }));
} else if (mode === "--env") {
  const target = process.env.BUILD_TARGET || "linux-x64";
  const config = buildMatrix.targets.find((t) => t.target === target);
  if (!config) {
    console.error(`Target desconhecido: ${target}`);
    process.exit(1);
  }
  console.log(`BUILD_TARGET=${config.target}`);
  console.log(`BUILD_ARTIFACT=${config.artifact}`);
  console.log(`BUILD_OS=${config.os}`);
  console.log(`BUN_VERSION=${bunVersion}`);
} else {
  console.log(JSON.stringify(buildMatrix, null, 2));
}
