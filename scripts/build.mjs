#!/usr/bin/env bun
/**
 * Build do executável autossuficiente do hx (SPEC-0014 D2, ADR-0027).
 *
 * `Bun.build({ compile })` embute o runtime do Bun no binário: quem baixa não precisa de Bun.
 * Cada alvo sai do seu próprio `--target=bun-<os>-<arch>` (compilação cruzada: um runner Linux
 * gera o `.exe` do Windows e vice-versa).
 *
 *   bun scripts/build.mjs                      # alvo de BUILD_TARGET, ou o da máquina
 *   bun scripts/build.mjs --target windows-x64 # um alvo
 *   bun scripts/build.mjs --all                # linux-x64, linux-arm64 e windows-x64
 *
 * Saída: `dist/hx-<alvo>` (`dist/hx-windows-x64.exe` no Windows) e `dist/<nome>.sha256`.
 * Gera, durante o build, `src/_build-info.ts` (versão/commit/alvo), `src/_builtin-assets.ts`
 * (piso embutido, ADR-0026), `src/_observatorio-tui.ts` (ADR-0041) e `src/_cliproxy-bin.ts`
 * (o CLIProxy do alvo, ADR-0045) e os apaga no fim: deixados em `src/`, mudariam o comportamento do
 * hx rodado do código-fonte (piso vindo do build antigo em vez do checkout).
 *
 * Roda com Bun (precisa de `Bun.build`), não com Node.
 */

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = dirname(dirname(fileURLToPath(import.meta.url)));

/** Alvos publicados (ADR-0027): nome do artefato, o `--target` do `bun build --compile` e o
 *  GOOS/GOARCH da TUI do observatório embutida. */
export const TARGETS = {
  "linux-x64": {
    bunTarget: "bun-linux-x64",
    artifact: "hx-linux-x64",
    goos: "linux",
    goarch: "amd64",
  },
  "linux-arm64": {
    bunTarget: "bun-linux-arm64",
    artifact: "hx-linux-arm64",
    goos: "linux",
    goarch: "arm64",
  },
  "windows-x64": {
    bunTarget: "bun-windows-x64",
    artifact: "hx-windows-x64.exe",
    goos: "windows",
    goarch: "amd64",
  },
};

function hostTarget() {
  const arch = process.arch === "arm64" ? "arm64" : "x64";
  return process.platform === "win32" ? "windows-x64" : `linux-${arch}`;
}

function parseTargets(argv) {
  if (argv.includes("--all")) return Object.keys(TARGETS);
  const picked = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--target") picked.push(argv[++i]);
    else if (a.startsWith("--target=")) picked.push(a.slice("--target=".length));
  }
  if (picked.length === 0) picked.push(process.env.BUILD_TARGET || hostTarget());
  for (const t of picked) {
    if (!t || !(t in TARGETS)) {
      console.error(`Alvo desconhecido: ${t}. Válidos: ${Object.keys(TARGETS).join(", ")}`);
      process.exit(2);
    }
  }
  return picked;
}

function gitCommit() {
  try {
    return execFileSync("git", ["rev-parse", "--short", "HEAD"], { encoding: "utf-8" }).trim();
  } catch {
    return "unknown";
  }
}

const BUILD_INFO_FILE = join(projectRoot, "src", "_build-info.ts");
const ASSETS_FILE = join(projectRoot, "src", "_builtin-assets.ts");
const TUI_FILE = join(projectRoot, "src", "_observatorio-tui.ts");
const CLIPROXY_FILE = join(projectRoot, "src", "_cliproxy-bin.ts");

/** ADR-0045: o asset do CLIProxy que entra em cada alvo do hx. */
export const CLIPROXY_ASSET_OF = {
  "linux-x64": "linux_amd64",
  "linux-arm64": "linux_aarch64",
  "windows-x64": "windows_amd64",
};

// ADR-0045: o CLIProxy (MIT) do alvo entra no binário, conferido contra o SHA-256 fixado em
// src/cli-commands/cliproxy.ts (o mesmo mapa do download em runtime); o `hx setup` o grava em
// ~/.local/bin/cliproxy. O release fica em cache em dist/cliproxy/<versão>/ (um build offline
// reaproveita). HX_BUILD_NO_CLIPROXY=1 compila sem ele (o setup então baixa o release).
async function writeCliproxyModule(target) {
  if (process.env.HX_BUILD_NO_CLIPROXY === "1") {
    rmSync(CLIPROXY_FILE, { force: true });
    return null;
  }
  const { CLIPROXY_SHA256, CLIPROXY_VERSION, cliproxyAsset, cliproxyUrl } = await import(
    "../src/cli-commands/cliproxy.ts"
  );
  const suffix = CLIPROXY_ASSET_OF[target];
  const asset = cliproxyAsset(suffix);
  const expected = CLIPROXY_SHA256[suffix];
  if (!expected) throw new Error(`sem SHA-256 fixado para o CLIProxy ${suffix}`);
  const cacheDir = join(projectRoot, "dist", "cliproxy", CLIPROXY_VERSION);
  const archive = join(cacheDir, asset.file);
  mkdirSync(cacheDir, { recursive: true });
  if (!existsSync(archive)) {
    const url = cliproxyUrl(suffix);
    const r = await fetch(url);
    if (!r.ok) throw new Error(`falha ao baixar ${url}: HTTP ${r.status}`);
    writeFileSync(archive, new Uint8Array(await r.arrayBuffer()));
  }
  const got = createHash("sha256").update(readFileSync(archive)).digest("hex");
  if (got !== expected) {
    rmSync(archive, { force: true });
    throw new Error(
      `checksum do CLIProxy ${asset.file} não confere (esperado ${expected}, veio ${got})`,
    );
  }
  const outDir = join(projectRoot, "dist", "cliproxy", target);
  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });
  // .tar.gz no Linux; .zip (Windows) pelo bsdtar do runner Windows ou, fora dele, pelo unzip.
  const files = [asset.exe, "LICENSE"];
  try {
    execFileSync("tar", [asset.zip ? "-xf" : "-xzf", archive, "-C", outDir, ...files], {
      stdio: "pipe",
    });
  } catch (e) {
    if (!asset.zip) throw e;
    execFileSync("unzip", ["-o", archive, ...files, "-d", outDir], { stdio: "pipe" });
  }
  const bin = join(outDir, asset.exe);
  const license = join(outDir, "LICENSE");
  writeFileSync(
    CLIPROXY_FILE,
    `// @generated by build.mjs - não editar\nimport binPath from ${JSON.stringify(bin)} with { type: "file" };\nimport licensePath from ${JSON.stringify(license)} with { type: "file" };\nexport const CLIPROXY_BIN = { path: binPath, license: licensePath, version: "${CLIPROXY_VERSION}", asset: "${asset.file}" };\n`,
  );
  return {
    version: CLIPROXY_VERSION,
    asset: asset.file,
    mb: readFileSync(bin).length / 1024 / 1024,
  };
}

// ADR-0041: a TUI (Go) do observatório entra no binário. Compilação cruzada por alvo (sem cgo),
// com o Go e o vendor/ do observatório (observatorio/scripts/go.sh); o executável vai embutido
// por `type: "file"` e `hx observatorio` o extrai em $HX_HOME/observatorio/<hash>/ na 1ª vez.
// HX_BUILD_NO_TUI=1 compila sem ela (o `hx observatorio` do binário então explica e sai).
function writeTuiModule(target) {
  if (process.env.HX_BUILD_NO_TUI === "1") {
    rmSync(TUI_FILE, { force: true });
    return null;
  }
  const { goos, goarch } = TARGETS[target];
  const name = goos === "windows" ? "observatorio-tui.exe" : "observatorio-tui";
  const out = join(projectRoot, "dist", "tui", target, name);
  mkdirSync(dirname(out), { recursive: true });
  // O mesmo ambiente fixo do observatorio/scripts/go.sh (só o vendor/, sem baixar nada), sem o
  // `sh`: o runner Windows compila também.
  const tuiDir = join(projectRoot, "observatorio", "tui");
  const mise = join(homedir(), ".local", "share", "mise", "installs", "go", "latest", "bin", "go");
  execFileSync(
    existsSync(mise) ? mise : "go",
    ["build", "-trimpath", "-ldflags=-s -w", "-o", out, "."],
    {
      cwd: tuiDir,
      stdio: "inherit",
      env: {
        ...process.env,
        GOOS: goos,
        GOARCH: goarch,
        CGO_ENABLED: "0",
        GOFLAGS: "-mod=vendor",
        GOCACHE: join(tuiDir, ".gocache"),
        GOTOOLCHAIN: "local",
        GOTELEMETRY: "off",
        GOPROXY: "off",
      },
    },
  );
  const hash = createHash("sha256").update(readFileSync(out)).digest("hex").slice(0, 16);
  writeFileSync(
    TUI_FILE,
    `// @generated by build.mjs - não editar\nimport tuiPath from ${JSON.stringify(out)} with { type: "file" };\nexport const OBSERVATORIO_TUI = { path: tuiPath, hash: "${hash}", name: "${name}" };\n`,
  );
  return { name, hash };
}

function writeBuildInfo(info) {
  writeFileSync(
    BUILD_INFO_FILE,
    `// @generated by build.mjs - não editar\nexport const BUILD_INFO = ${JSON.stringify(info, null, 2)} as const;\n`,
  );
}

// Q63: piso embutido — perfis e skills padrão (`.ai/agents`, `.ai/skills`) dentro do binário,
// gravados em $HX_HOME/builtin/<hash>/ na primeira execução (src/config/builtin-floor.ts).
function writeBuiltinAssets() {
  const assets = {};
  const walk = (dir, prefix) => {
    const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
      a.name < b.name ? -1 : 1,
    );
    for (const e of entries) {
      const rel = `${prefix}/${e.name}`;
      if (e.isDirectory()) walk(join(dir, e.name), rel);
      else if (e.isFile()) assets[rel] = readFileSync(join(dir, e.name), "utf-8");
    }
  };
  walk(join(projectRoot, ".ai", "agents"), "agents");
  walk(join(projectRoot, ".ai", "skills"), "skills");
  const json = JSON.stringify(assets);
  const hash = createHash("sha256").update(json).digest("hex").slice(0, 16);
  writeFileSync(
    ASSETS_FILE,
    `// @generated by build.mjs - não editar\nexport const BUILTIN_HASH = "${hash}";\nexport const BUILTIN_ASSETS: Record<string, string> = ${json};\n`,
  );
  return { count: Object.keys(assets).length, hash };
}

// react-devtools-core: o ink só o importa com DEV=true, e o pacote não é dependência do hx.
// Sem resolver, o bundler falha; marcado externo, o binário compilado quebra ao iniciar
// (o módulo não existe na máquina de quem roda). Por isso um stub.
const devtoolsStub = {
  name: "react-devtools-core-stub",
  setup(b) {
    b.onResolve({ filter: /^react-devtools-core$/ }, () => ({
      path: join(projectRoot, "src", "tui", "devtools-stub.ts"),
    }));
  },
};

async function compile(target, version, commit, timestamp) {
  const { bunTarget, artifact } = TARGETS[target];
  writeBuildInfo({ version, commit, timestamp, buildTarget: target });
  const outfile = join(projectRoot, "dist", artifact);
  console.log(`\n📦 ${artifact} (--target=${bunTarget})`);
  const tui = writeTuiModule(target);
  console.log(
    tui ? `   TUI do observatório: ${tui.name} (${tui.hash})` : "   sem a TUI do observatório",
  );
  const cliproxy = await writeCliproxyModule(target);
  console.log(
    cliproxy
      ? `   CLIProxy ${cliproxy.version}: ${cliproxy.asset} (${cliproxy.mb.toFixed(1)} MB)`
      : "   sem o CLIProxy (o hx setup baixa o release)",
  );
  const result = await Bun.build({
    entrypoints: [join(projectRoot, "src", "cli.ts")],
    // O Bun acrescenta `.exe` sozinho no alvo Windows: passa o nome sem a extensão.
    compile: { target: bunTarget, outfile: outfile.replace(/\.exe$/, "") },
    // Sem minificar: o ganho é ~2% do binário (o runtime domina) e uma pilha de erro com
    // nomes reais vale mais para quem reporta um bug.
    minify: false,
    plugins: [devtoolsStub],
  });
  if (!result.success) {
    for (const log of result.logs) console.error(log);
    throw new Error(`build de ${artifact} falhou`);
  }
  if (!artifact.endsWith(".exe")) chmodSync(outfile, 0o755);
  // node:crypto em vez de `sha256sum`: o mesmo hash sem depender de um binário externo.
  const data = readFileSync(outfile);
  const digest = createHash("sha256").update(data).digest("hex");
  writeFileSync(`${outfile}.sha256`, `${digest}  ${artifact}\n`); // só o nome: `sha256sum -c`
  console.log(`   ✓ ${outfile} (${(data.length / 1024 / 1024).toFixed(1)} MB)`);
}

async function main() {
  if (typeof Bun === "undefined") {
    console.error("scripts/build.mjs precisa do Bun (Bun.build): rode `bun scripts/build.mjs`.");
    process.exit(2);
  }
  const targets = parseTargets(process.argv.slice(2));
  const pkg = JSON.parse(readFileSync(join(projectRoot, "package.json"), "utf-8"));
  const version = pkg.version || "0.1.0";
  const commit = gitCommit();
  const timestamp = new Date().toISOString();
  console.log(`🏗️  Build do hx ${version} (${commit}) com Bun ${Bun.version}`);
  mkdirSync(join(projectRoot, "dist"), { recursive: true });
  try {
    const floor = writeBuiltinAssets();
    console.log(`   Piso embutido: ${floor.count} arquivos (${floor.hash})`);
    for (const t of targets) await compile(t, version, commit, timestamp);
  } finally {
    rmSync(BUILD_INFO_FILE, { force: true });
    rmSync(ASSETS_FILE, { force: true });
    rmSync(TUI_FILE, { force: true });
    rmSync(CLIPROXY_FILE, { force: true });
  }
  console.log("\n✅ Pronto.");
}

if (import.meta.main) {
  main().catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  });
}
