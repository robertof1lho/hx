#!/usr/bin/env node
/**
 * Wrapper npm do hx: acha o executável compilado da plataforma e o executa com os mesmos
 * argumentos (SPEC-0014 D9, ADR-0027).
 *
 * - `spawnSync(binário, argv)` sem shell: cada argumento chega intacto (`hx run "a b; touch x"`
 *   é UM argumento, e nada é interpretado por um shell).
 * - O código de saída do binário é o do wrapper; morte por sinal vira 128 + número do sinal.
 * - Só usa node:child_process/fs/path: roda em qualquer Node >= 18; o binário não precisa de Bun.
 */

import { spawnSync } from "node:child_process";
import { existsSync, realpathSync, statSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { constants } from "node:os";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));

/** Nome do binário publicado para a plataforma (ADR-0027), ou null se não há. */
export function binaryName(platform = process.platform, arch = process.arch) {
  if (platform === "linux" && (arch === "x64" || arch === "arm64")) return `hx-linux-${arch}`;
  if (platform === "win32" && arch === "x64") return "hx-windows-x64.exe";
  return null;
}

function isFile(p) {
  try {
    return statSync(p).isFile();
  } catch {
    return false;
  }
}

/**
 * Onde procurar, em ordem: `HX_BINARY` (sobrepõe), `bin/` do pacote (onde o postinstall baixa)
 * e cada diretório do PATH. Só pelo nome da plataforma, nunca por `hx`: no PATH, `hx` é este
 * próprio wrapper, e procurá-lo faria o wrapper chamar a si mesmo.
 */
export function candidates(binary, env = process.env, dir = here) {
  const list = [];
  if (env.HX_BINARY) list.push(env.HX_BINARY);
  list.push(join(dir, binary));
  const path = env.PATH ?? env.Path ?? "";
  for (const d of path.split(delimiter)) if (d) list.push(join(d, binary));
  return list;
}

export function findBinary(binary, env = process.env, dir = here) {
  return candidates(binary, env, dir).find(isFile) ?? null;
}

function main() {
  const binary = binaryName();
  if (!binary) {
    console.error(
      `hx: plataforma não suportada: ${process.platform} ${process.arch}. Suportadas: linux (x64/arm64) e windows (x64).`,
    );
    return 1;
  }
  const path = findBinary(binary);
  if (!path) {
    console.error(
      `hx: executável ${binary} não encontrado. Procurado em:\n  ${candidates(binary).join("\n  ")}\n` +
        "Reinstale o pacote (o postinstall baixa o binário) ou baixe-o de https://github.com/robertof1lho/hx-releases/releases e aponte HX_BINARY para ele.",
    );
    return 1;
  }
  const res = spawnSync(path, process.argv.slice(2), { stdio: "inherit" });
  if (res.error) {
    console.error(`hx: falha ao executar ${path}: ${res.error.message}`);
    return 1;
  }
  if (res.signal) return 128 + (constants.signals[res.signal] ?? 0);
  return res.status ?? 1;
}

// Só executa quando chamado como programa (o teste importa as funções acima).
const invoked = process.argv[1] && existsSync(process.argv[1]) ? realpathSync(process.argv[1]) : "";
if (invoked === realpathSync(fileURLToPath(import.meta.url))) process.exit(main());
