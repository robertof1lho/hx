#!/usr/bin/env node
/**
 * Gera manifesto de release com checksums e metadados
 * Executado após build bem-sucedido para criar artifacts de release
 *
 * Uso: node scripts/generate-release-manifest.mjs <version>
 */

import { execSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import crypto from "node:crypto";

const version = process.argv[2];
if (!version || !version.match(/^\d+\.\d+\.\d+/)) {
  console.error("❌ Uso: node scripts/generate-release-manifest.mjs <version>");
  console.error("   Exemplo: node scripts/generate-release-manifest.mjs 0.1.0");
  process.exit(1);
}

// Repositório dono das releases; GITHUB_REPOSITORY é definido pelo Actions,
// então um fork gera URLs apontando para si mesmo sem precisar editar o script.
const REPO = process.env.GITHUB_REPOSITORY || "robertof1lho/hx";

const buildDir = "./dist/build";
const manifestDir = "./dist/release";

if (!existsSync(buildDir)) {
  console.error(`❌ Diretório de build não encontrado: ${buildDir}`);
  process.exit(1);
}

console.log(`📦 Gerando manifesto de release para v${version}`);

// Binários esperados (ADR-0023 emendado pelo ADR-0027: Linux x64/arm64 e Windows x64)
const binaries = ["hx-linux-arm64", "hx-linux-x64", "hx-windows-x64.exe"];

// git fora de um repositório (ex.: teste com dist/ falso) não derruba o manifesto.
function git(args) {
  try {
    return execSync(`git ${args}`, { stdio: ["ignore", "pipe", "ignore"] }).toString().trim();
  } catch {
    return "unknown";
  }
}

// Calcula checksums
const checksums = {};
const manifest = {
  version,
  timestamp: new Date().toISOString(),
  buildInfo: {
    commit: git("rev-parse HEAD").slice(0, 12),
    branch: git("rev-parse --abbrev-ref HEAD"),
    buildHost: process.env.GITHUB_RUNNER_OS || process.platform,
    buildNode: process.version,
  },
  binaries: [],
  harness: null,
};

for (const binary of binaries) {
  const binPath = join(buildDir, binary);
  if (!existsSync(binPath)) {
    console.warn(`⚠️  Binário não encontrado: ${binary}`);
    continue;
  }

  const stats = statSync(binPath);
  const content = readFileSync(binPath);
  const sha256 = crypto.createHash("sha256").update(content).digest("hex");

  checksums[binary] = sha256;

  manifest.binaries.push({
    name: binary,
    size: stats.size,
    sha256,
    platform: binary.includes("windows") ? "windows" : "linux",
    arch: binary.includes("arm64") ? "arm64" : "x64",
    url: `https://github.com/${REPO}/releases/download/v${version}/${binary}`,
  });

  console.log(`✓ ${binary}`);
  console.log(`  SHA256: ${sha256.slice(0, 16)}...`);
  console.log(`  Size: ${(stats.size / 1024 / 1024).toFixed(2)} MB`);
}

// Pacote do harness (scripts/package-harness.mjs): independente de plataforma,
// é o asset que `hx init`/`hx upgrade` procuram e conferem contra o CHECKSUMS.
const harnessName = `hx-harness-v${version}.tar.gz`;
const harnessPath = join(buildDir, harnessName);
if (existsSync(harnessPath)) {
  const content = readFileSync(harnessPath);
  const sha256 = crypto.createHash("sha256").update(content).digest("hex");
  checksums[harnessName] = sha256;
  manifest.harness = {
    name: harnessName,
    size: statSync(harnessPath).size,
    sha256,
    url: `https://github.com/${REPO}/releases/download/v${version}/${harnessName}`,
  };
  console.log(`✓ ${harnessName}`);
  console.log(`  SHA256: ${sha256.slice(0, 16)}...`);
} else {
  console.warn(`⚠️  Pacote do harness não encontrado: ${harnessName} (init cairá no binário)`);
}

// Gera arquivo de checksums para verificação
const checksumContent = `${Object.entries(checksums)
  .map(([name, hash]) => `${hash}  ${name}`)
  .join("\n")}\n`;

if (!existsSync(manifestDir)) {
  mkdirSync(manifestDir, { recursive: true });
}

// Escreve arquivos
writeFileSync(join(manifestDir, `CHECKSUMS-${version}.txt`), checksumContent);
writeFileSync(join(manifestDir, `manifest-${version}.json`), JSON.stringify(manifest, null, 2));

console.log(`\n📋 Manifesto gerado:`);
console.log(`   Checksums: ${manifestDir}/CHECKSUMS-${version}.txt`);
console.log(`   Manifest: ${manifestDir}/manifest-${version}.json`);

console.log("\n✅ Manifesto criado com sucesso!");
console.log("\nPróximos passos:");
console.log(`1. git tag v${version}`);
console.log(`2. git push origin v${version}`);
console.log("3. Publish release no GitHub com estes arquivos");
