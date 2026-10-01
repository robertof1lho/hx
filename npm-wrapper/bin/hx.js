#!/usr/bin/env node
/**
 * NPM wrapper para executável portável hx
 * Detecta a plataforma e executa o binário apropriado
 */

import { execSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { existsSync } from "node:fs";

const __dirname = dirname(fileURLToPath(import.meta.url));

// Detecta plataforma
const platform = process.platform;
const arch = process.arch;

let binary;

if (platform === "darwin") {
  if (arch === "arm64") {
    binary = "hx-darwin-arm64";
  } else if (arch === "x64") {
    binary = "hx-darwin-x64";
  }
} else if (platform === "linux") {
  if (arch === "arm64") {
    binary = "hx-linux-arm64";
  } else if (arch === "x64") {
    binary = "hx-linux-x64";
  }
}

if (!binary) {
  console.error(
    `❌ Plataforma não suportada: ${platform} ${arch}\nSuportados: darwin (arm64/x64), linux (arm64/x64)`,
  );
  process.exit(1);
}

// Procura binário em diferentes locais
const binaryPaths = [
  // Em node_modules/@hx/binary-<platform>
  join(dirname(__dirname), "..", `hx-${platform}-${arch}`, "bin", binary),
  // Em node_modules/hx-<platform>-<arch>
  join(dirname(__dirname), "..", `hx-${binary}`, "bin", binary),
  // No diretório do wrapper
  join(__dirname, "..", binary),
  // No PATH
  binary,
];

let binaryPath = null;
for (const path of binaryPaths) {
  if (existsSync(path)) {
    binaryPath = path;
    break;
  }
}

if (!binaryPath) {
  console.error(
    `❌ Não foi possível encontrar binário ${binary}\nProcurado em: ${binaryPaths.join("\n  ")}`,
  );
  process.exit(1);
}

// Executa binário, passando todos os argumentos
try {
  execSync(binaryPath + " " + process.argv.slice(2).join(" "), {
    stdio: "inherit",
    shell: true,
  });
} catch (e) {
  if (e.status !== undefined) {
    process.exit(e.status);
  }
  console.error("Erro ao executar:", e.message);
  process.exit(1);
}
