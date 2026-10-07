#!/usr/bin/env node
/**
 * Pós-instalação do wrapper npm: baixa o executável compilado da plataforma para `bin/`,
 * onde `bin/hx.js` o procura primeiro. `fetch` nativo (Node >= 18), sem `curl` nem shell:
 * funciona igual no Linux e no Windows.
 */

import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { binaryName } from "./hx.js";

// Repositório público que hospeda os binários das releases (o código-fonte é privado).
const REPO = "robertof1lho/hx-releases";

const here = dirname(fileURLToPath(import.meta.url));
const rootDir = dirname(here);
const { version } = JSON.parse(readFileSync(join(rootDir, "package.json"), "utf-8"));

const binary = binaryName();
if (!binary) {
  console.warn(`hx: plataforma não suportada: ${process.platform} ${process.arch}`);
  console.warn("Disponíveis: linux (x64/arm64) e windows (x64).");
  process.exit(0); // não falha a instalação, só avisa
}

const url = `https://github.com/${REPO}/releases/download/v${version}/${binary}`;
const dest = join(here, binary);

try {
  console.log(`hx: baixando ${binary} (v${version})`);
  console.log(`   ${url}`);
  const res = await fetch(url, { redirect: "follow" });
  if (!res.ok) throw new Error(`HTTP ${res.status} ao baixar ${url}`);
  const data = new Uint8Array(await res.arrayBuffer());
  mkdirSync(here, { recursive: true });
  // Grava ao lado e renomeia: um download interrompido não deixa binário pela metade.
  const tmp = `${dest}.download`;
  writeFileSync(tmp, data);
  if (process.platform !== "win32") chmodSync(tmp, 0o755);
  renameSync(tmp, dest);
  console.log(`hx: instalado em ${dest}`);
} catch (e) {
  console.error(`hx: erro ao instalar: ${e instanceof Error ? e.message : e}`);
  console.error(`Baixe manualmente de https://github.com/${REPO}/releases e aponte HX_BINARY para ele.`);
  process.exit(1);
}
