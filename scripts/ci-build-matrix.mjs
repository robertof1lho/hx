#!/usr/bin/env node
/**
 * Gera matriz de build para CI/CD
 * - Define targets para cada plataforma (Linux/macOS, x64/arm64)
 * - Exporta como JSON ou GitHub Actions format
 */

const buildMatrix = {
  targets: [
    {
      os: "ubuntu-latest",
      arch: "x64",
      target: "linux-x64",
      rust_target: "x86_64-unknown-linux-gnu",
      artifact: "hx-linux-x64",
    },
    {
      os: "ubuntu-latest",
      arch: "arm64",
      target: "linux-arm64",
      rust_target: "aarch64-unknown-linux-gnu",
      artifact: "hx-linux-arm64",
    },
    {
      os: "macos-latest",
      arch: "x64",
      target: "darwin-x64",
      rust_target: "x86_64-apple-darwin",
      artifact: "hx-darwin-x64",
    },
    {
      os: "macos-latest",
      arch: "arm64",
      target: "darwin-arm64",
      rust_target: "aarch64-apple-darwin",
      artifact: "hx-darwin-arm64",
    },
  ],
  node_version: "22.x",
  bun_version: "latest",
};

// Se chamado como script de linha de comando
if (process.argv[2] === "--github-actions") {
  // Formato compatível com GitHub Actions matrix
  const matrix = buildMatrix.targets.map((t) => ({
    os: t.os,
    target: t.target,
    artifact: t.artifact,
  }));

  console.log(JSON.stringify({ include: matrix }));
} else if (process.argv[2] === "--env") {
  // Formato para variáveis de ambiente
  const target = process.env.BUILD_TARGET || "linux-x64";
  const config = buildMatrix.targets.find((t) => t.target === target);

  if (!config) {
    console.error(`Target desconhecido: ${target}`);
    process.exit(1);
  }

  console.log(`BUILD_TARGET=${config.target}`);
  console.log(`BUILD_ARTIFACT=${config.artifact}`);
  console.log(`BUILD_OS=${config.os}`);
  console.log(`RUST_TARGET=${config.rust_target}`);
} else {
  // Formato JSON padrão
  console.log(JSON.stringify(buildMatrix, null, 2));
}
