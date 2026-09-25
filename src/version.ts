/**
 * Version and build information
 * Injetado durante build por scripts/build.mjs
 */

export interface BuildInfo {
  version: string;
  commit: string;
  timestamp: string;
  buildTarget: string;
}

// Padrão de development - sobrescrito durante build
let buildInfo: BuildInfo = {
  version: "0.1.0-dev",
  commit: "unknown",
  timestamp: new Date().toISOString(),
  buildTarget: "dev",
};

// Tenta carregar arquivo de build info gerado
try {
  // @ts-ignore - arquivo gerado em build
  const injected = await import("./_build-info.ts");
  if (injected.BUILD_INFO) {
    buildInfo = injected.BUILD_INFO;
  }
} catch (e) {
  // Arquivo não existe (desenvolvimento local)
}

export function getVersion(): string {
  return buildInfo.version;
}

export function getBuildInfo(): BuildInfo {
  return buildInfo;
}

export function showVersion(): void {
  const { version, commit, timestamp, buildTarget } = buildInfo;
  console.log(`hx version ${version}`);
  if (buildTarget !== "dev") {
    console.log(`  commit: ${commit}`);
    console.log(`  built: ${timestamp}`);
    console.log(`  target: ${buildTarget}`);
  }
}
