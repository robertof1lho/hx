#!/usr/bin/env node
/**
 * Script de pós-instalação para NPM wrapper
 * Baixa o binário apropriado para a plataforma
 */

import { execSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

// Repositório que hospeda os binários das releases. Mantido numa constante
// porque a mesma URL aparece no download e nas mensagens de erro.
const REPO = "robertof1lho/hx";

const __dirname = dirname(fileURLToPath(import.meta.url));
const rootDir = dirname(__dirname);

const platform = process.platform;
const arch = process.arch;
// Este arquivo é ESM (package.json tem "type": "module"), então require()
// não existe aqui — usar require() fazia o postinstall falhar na máquina
// de quem instala o pacote.
const version = JSON.parse(
  readFileSync(join(rootDir, "package.json"), "utf-8"),
).version;

// Mapa de plataformas para nomes de binários
const binaryMap = {
  darwin: {
    arm64: "hx-darwin-arm64",
    x64: "hx-darwin-x64",
  },
  linux: {
    arm64: "hx-linux-arm64",
    x64: "hx-linux-x64",
  },
};

const binary = binaryMap[platform]?.[arch];
if (!binary) {
  console.warn(`⚠️  Plataforma não suportada: ${platform} ${arch}`);
  console.warn("Disponíveis: darwin (arm64/x64), linux (arm64/x64)");
  process.exit(0); // Não falha, só avisa
}

try {
  console.log(`📥 Baixando hx ${version} para ${platform} ${arch}...`);

  // URL do release
  const releaseUrl = `https://github.com/${REPO}/releases/download/v${version}/${binary}`;
  const binDir = join(rootDir, "bin");

  // Cria diretório bin se não existir
  if (!existsSync(binDir)) {
    mkdirSync(binDir, { recursive: true });
  }

  // Faz download do binário
  const binPath = join(binDir, binary);
  console.log(`   Origem: ${releaseUrl}`);
  console.log(`   Destino: ${binPath}`);

  execSync(`curl -fL -o "${binPath}" "${releaseUrl}"`, { stdio: "inherit" });

  // Torna executável
  execSync(`chmod +x "${binPath}"`, { stdio: "pipe" });

  // Verifica se download funcionou
  if (!existsSync(binPath)) {
    throw new Error(`Arquivo não foi criado: ${binPath}`);
  }

  console.log(`✓ Binário instalado com sucesso`);
} catch (e) {
  console.error(`✗ Erro ao instalar: ${e.message}`);
  console.error("\n💡 Alternativas:");
  console.error(`  - Instale com Homebrew: brew install ${REPO}/hx`);
  console.error(`  - Ou baixe manualmente de: https://github.com/${REPO}/releases`);
  process.exit(1);
}
