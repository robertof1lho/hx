#!/usr/bin/env node
/**
 * Script de assinatura de binários
 * - Gera checksums SHA256 para verificação de integridade
 * - Suporta assinatura GPG opcional (se GPG_KEY_ID está definido)
 * - Cria manifesto de release
 */

import { execSync } from "node:child_process";
import { createHash } from "node:crypto";
import { writeFileSync, readFileSync, existsSync, readdirSync, statSync } from "node:fs";
import { join, dirname, basename } from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const projectRoot = dirname(__dirname);
const distDir = join(projectRoot, "dist");

async function sign() {
  console.log("🔐 Assinando binários...");

  // Encontra todos os executáveis
  const binaries = readdirSync(distDir)
    .filter((f) => f.startsWith("hx-") && !f.endsWith(".sha256") && !f.endsWith(".sig"))
    .sort();

  if (binaries.length === 0) {
    console.log("⚠️  Nenhum binário encontrado em dist/");
    return;
  }

  const checksums = [];

  for (const binary of binaries) {
    const filePath = join(distDir, binary);

    // Calcula checksum SHA256
    console.log(`   ${binary}`);
    // node:crypto em vez de `sha256sum`: o mesmo hash sem depender de um binário externo.
    const digest = createHash("sha256").update(readFileSync(filePath)).digest("hex");
    const checksum = `${digest}  ${basename(filePath)}`;
    checksums.push(checksum);

    // GPG signature (opcional)
    if (process.env.GPG_KEY_ID) {
      try {
        execSync(
          `gpg --default-key ${process.env.GPG_KEY_ID} --detach-sign --armor ${filePath}`,
          { stdio: "pipe" },
        );
        console.log(`   ✓ Assinado com GPG`);
      } catch (e) {
        console.warn(`   ⚠️  GPG signing falhou (chave não disponível?)`);
      }
    }
  }

  // Escreve arquivo de checksums
  const checksumsFile = join(distDir, "CHECKSUMS.txt");
  writeFileSync(checksumsFile, checksums.join("\n") + "\n");
  console.log(`\n✓ Checksums: ${checksumsFile}`);

  // Cria manifesto de release
  const manifest = {
    version: readFileSync(join(projectRoot, "package.json"), "utf-8")
      .match(/"version":\s*"([^"]+)"/)?.[1] || "0.1.0",
    timestamp: new Date().toISOString(),
    binaries: binaries.map((b) => ({
      name: b,
      checksum: readFileSync(join(distDir, b + ".sha256"), "utf-8").split(" ")[0],
      size: statSync(join(distDir, b)).size,
    })),
  };

  writeFileSync(join(distDir, "manifest.json"), JSON.stringify(manifest, null, 2));
  console.log(`✓ Manifesto: ${distDir}/manifest.json`);
}

sign().catch((e) => {
  console.error(e);
  process.exit(1);
});
