#!/usr/bin/env node
/**
 * Gera o pacote do harness `hx-harness-<tag>.tar.gz` que `hx init`/`hx upgrade`
 * baixam do GitHub Releases (ver src/cli-commands/releases.ts e ADR-0018).
 *
 * Conteúdo (raiz do tarball = raiz de `.hx/` do projeto):
 *   VERSION        tag da release (installHarness também o reescreve)
 *   lib/skills/    ← .ai/skills  (camada mais baixa de skills: .hx/lib/skills)
 *   lib/agents/    ← .ai/agents  (camada mais baixa de perfis: .hx/lib/agents)
 *
 * Fica de fora, de propósito:
 *   config.toml, workers.toml  política do projeto — nunca vêm do pacote
 *   bin/                       o binário é por plataforma (hx-<os>-<arch>) e
 *                              chega por brew/npm/download; o pacote é neutro
 *   lib/core, .ai/hooks        nada no runtime lê .hx/lib/core nem hooks em .hx/;
 *                              os hooks de .ai/hooks são do repositório do hx
 *
 * Determinismo: lista de arquivos ordenada, mtime fixo, dono 0:0, modos
 * normalizados e gzip sem timestamp — o mesmo commit gera os mesmos bytes.
 *
 * Uso: node scripts/package-harness.mjs <tag> [--out <dir>]   (padrão: dist/)
 * Saída: <dir>/hx-harness-<tag>.tar.gz e <dir>/hx-harness-<tag>.tar.gz.sha256
 */

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

const projectRoot = dirname(dirname(fileURLToPath(import.meta.url)));

/** Origem no repo → destino dentro do pacote. */
const LAYOUT = [
  [".ai/skills", "lib/skills"],
  [".ai/agents", "lib/agents"],
];

const FIXED_TIME = new Date("2000-01-01T00:00:00Z");

const args = process.argv.slice(2);
const rawTag = args[0];
if (!rawTag || !/^v?\d+\.\d+\.\d+/.test(rawTag)) {
  console.error("❌ Uso: node scripts/package-harness.mjs <tag> [--out <dir>]");
  console.error("   Exemplo: node scripts/package-harness.mjs v0.1.0");
  process.exit(1);
}
const tag = rawTag.startsWith("v") ? rawTag : `v${rawTag}`;
const outIdx = args.indexOf("--out");
const outDir = outIdx >= 0 && args[outIdx + 1] ? args[outIdx + 1] : join(projectRoot, "dist");

/** Arquivos (relativos a `dir`), ordenados por código — independente de locale. */
function walk(dir, prefix = "") {
  const out = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...walk(join(dir, e.name), rel));
    else if (e.isFile()) out.push(rel);
  }
  return out.sort();
}

function isGnuTar() {
  const v = spawnSync("tar", ["--version"], { encoding: "utf-8" });
  return v.status === 0 && v.stdout.includes("GNU tar");
}

const staging = mkdtempSync(join(tmpdir(), "hx-package-"));
try {
  const tree = join(staging, "tree");
  mkdirSync(tree);
  writeFileSync(join(tree, "VERSION"), `${tag}\n`);
  for (const [from, to] of LAYOUT) {
    const src = join(projectRoot, from);
    if (!existsSync(src)) {
      console.error(`❌ Diretório do harness não encontrado: ${from}`);
      process.exit(1);
    }
    cpSync(src, join(tree, to), { recursive: true });
  }

  const files = walk(tree);
  for (const f of files) {
    chmodSync(join(tree, f), 0o644);
    utimesSync(join(tree, f), FIXED_TIME, FIXED_TIME);
  }

  // Só arquivos, na ordem dada (sem recursão do tar, que segue o readdir do FS).
  const owner = isGnuTar()
    ? ["--owner=0", "--group=0", "--numeric-owner", "--format=ustar"]
    : ["--uid", "0", "--gid", "0", "--uname", "", "--gname", "", "--format", "ustar"];
  const tar = spawnSync("tar", ["-cf", "-", ...owner, "-C", tree, "--", ...files], {
    maxBuffer: 256 * 1024 * 1024,
  });
  if (tar.status !== 0) {
    console.error(`❌ tar saiu com ${tar.status}: ${tar.stderr?.toString() ?? ""}`);
    process.exit(1);
  }
  // gzipSync grava mtime 0 no cabeçalho — `tar -z` gravaria o relógio.
  const archive = gzipSync(tar.stdout, { level: 9 });

  mkdirSync(outDir, { recursive: true });
  const name = `hx-harness-${tag}.tar.gz`;
  const outFile = join(outDir, name);
  writeFileSync(outFile, archive);
  const digest = createHash("sha256").update(archive).digest("hex");
  writeFileSync(`${outFile}.sha256`, `${digest}  ${name}\n`); // só o nome: `sha256sum -c`

  console.log(`✅ Harness empacotado: ${outFile} (${files.length} arquivos)`);
  console.log(`   SHA256: ${digest}`);
} finally {
  rmSync(staging, { recursive: true, force: true });
}
