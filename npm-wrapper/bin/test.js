#!/usr/bin/env node
/**
 * Script de teste para NPM wrapper
 * Verifica se o binário foi instalado e funciona
 */

import { execSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const binDir = join(__dirname, "..");

console.log("🧪 Testando hx wrapper NPM...\n");

try {
  // Testa se hx.js existe
  const hxJs = join(binDir, "hx.js");
  if (!existsSync(hxJs)) {
    throw new Error(`hx.js não encontrado em ${hxJs}`);
  }
  console.log("✓ Script wrapper encontrado");

  // Testa versão
  console.log("   Testando: hx version");
  const output = execSync(`node ${hxJs} version`, { encoding: "utf-8" });
  if (!output.includes("hx version")) {
    throw new Error("Resposta inesperada de 'hx version'");
  }
  console.log(`✓ Executável respondeu: ${output.trim()}`);

  console.log("\n✅ Wrapper instalado e funcionando!");
  process.exit(0);
} catch (e) {
  console.error(`\n❌ Erro: ${e.message}`);
  console.error("\n💡 Verifique:");
  console.error("  - Se o binário foi baixado em npm install");
  console.error("  - Se npm postinstall foi executado");
  console.error("  - Sua conexão de internet para download do binário");
  process.exit(1);
}
