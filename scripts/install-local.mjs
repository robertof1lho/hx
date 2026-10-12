#!/usr/bin/env bun
/**
 * Instala o hx compilado na máquina do operador, trocando o binário de forma atômica.
 *
 * O `~/.local/bin/hx-exe` (atalho do observatório e runs headless) não se atualizava sozinho: a
 * 0.2.0 entrou no main e o binário ficou na 0.1.0. Este script é o que o hook
 * `scripts/git-hooks/post-merge` chama depois de um merge no main; também roda à mão.
 *
 *   bun scripts/install-local.mjs                  # build do alvo da máquina e instala
 *   bun scripts/install-local.mjs --skip-build     # usa o dist/hx-linux-<arch> que já existe
 *   bun scripts/install-local.mjs --dest <caminho> # destino (padrão $HX_INSTALL_DEST ou ~/.local/bin/hx-exe)
 *   bun scripts/install-local.mjs --from <binário> # instala outro binário (testes)
 *
 * Passos: build (reusa scripts/build.mjs) → o binário novo precisa responder `version` →
 * cópia para um temporário no diretório do destino → o destino atual vira o único backup
 * `<destino>.prev` → `rename` do temporário sobre o destino. O rename é atômico: o destino
 * nunca some e processos já rodando seguem no inode antigo.
 *
 * Não roda na CI (`CI` definido → sai 0 com um aviso) nem fora de Linux x64/arm64.
 */

import { execFileSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, renameSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = dirname(dirname(fileURLToPath(import.meta.url)));

function parseArgs(argv) {
  const opts = {
    dest: process.env.HX_INSTALL_DEST || join(homedir(), ".local", "bin", "hx-exe"),
    skipBuild: false,
    from: null,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--skip-build") opts.skipBuild = true;
    else if (a === "--dest") opts.dest = argv[++i];
    else if (a.startsWith("--dest=")) opts.dest = a.slice("--dest=".length);
    else if (a === "--from") opts.from = argv[++i];
    else if (a.startsWith("--from=")) opts.from = a.slice("--from=".length);
    else throw new Error(`opção desconhecida: ${a}`);
  }
  if (!opts.dest) throw new Error("--dest sem caminho");
  return opts;
}

/** Primeira linha de `<bin> version` ("hx version X") reduzida a "X"; null se o binário falha. */
function versionOf(bin) {
  try {
    const out = execFileSync(bin, ["version"], {
      encoding: "utf-8",
      timeout: 30_000,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const first = out.split("\n")[0]?.trim() ?? "";
    if (!first) return null;
    return first.replace(/^hx version\s+/, "");
  } catch {
    return null;
  }
}

function main() {
  if (process.env.CI) {
    console.log("install-local: CI detectado, nada a instalar.");
    return 0;
  }
  if (process.platform !== "linux" || (process.arch !== "x64" && process.arch !== "arm64")) {
    console.log(`install-local: só Linux x64/arm64 (aqui: ${process.platform}-${process.arch}); nada a instalar.`);
    return 0;
  }
  const opts = parseArgs(process.argv.slice(2));
  const target = `linux-${process.arch}`;
  const src = opts.from ?? join(projectRoot, "dist", `hx-${target}`);

  if (!opts.skipBuild && !opts.from) {
    // reusa o build oficial (versão do package.json, commit, piso e TUI embutidos)
    execFileSync(process.execPath, [join(projectRoot, "scripts", "build.mjs"), "--target", target], {
      cwd: projectRoot,
      stdio: "inherit",
    });
  }
  if (!existsSync(src)) {
    console.error(`install-local: binário não encontrado: ${src}`);
    return 1;
  }

  const dest = opts.dest;
  const dir = dirname(dest);
  mkdirSync(dir, { recursive: true });
  // o temporário fica no mesmo diretório: rename só é atômico dentro do mesmo sistema de arquivos
  const tmp = join(dir, `.${basename(dest)}.new.${process.pid}`);
  const prevTmp = join(dir, `.${basename(dest)}.prev.${process.pid}`);
  try {
    copyFileSync(src, tmp);
    chmodSync(tmp, 0o755);
    const next = versionOf(tmp);
    if (!next) {
      console.error(`install-local: o binário novo falhou em \`version\` (${src}); nada trocado.`);
      return 1;
    }
    const prev = existsSync(dest) ? versionOf(dest) ?? "(desconhecida)" : "(nenhum)";
    if (existsSync(dest)) {
      // um backup só: a cópia do atual substitui o .prev anterior, também por rename
      copyFileSync(dest, prevTmp);
      chmodSync(prevTmp, 0o755);
      renameSync(prevTmp, `${dest}.prev`);
    }
    renameSync(tmp, dest);
    console.log(`install-local: ${dest}: ${prev} → ${next}`);
    return 0;
  } finally {
    rmSync(tmp, { force: true });
    rmSync(prevTmp, { force: true });
  }
}

if (import.meta.main) {
  try {
    process.exit(main());
  } catch (e) {
    console.error(`install-local: ${e instanceof Error ? e.message : e}`);
    process.exit(1);
  }
}
