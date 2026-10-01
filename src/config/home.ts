// Detecta modo de operação e localiza harness versionado
// Opção C: cada projeto tem .hx/ versionado, baixado via 'hx init'

import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

/**
 * Mode de operação do harness:
 * - "project": .hx/ versionado dentro do projeto (produção)
 * - "dev": repo de desenvolvimento (desenvolvimento local com symlink)
 */
export type HxMode = "project" | "dev";

export interface HxHome {
  path: string;
  mode: HxMode;
  version: string | null;
}

/**
 * Localiza e valida diretório .hx/ do projeto
 *
 * Prioridade:
 * 1. HX_HOME (variável de ambiente, para teste)
 * 2. .hx/ relativo ao cwd (projeto com harness versionado)
 * 3. ~/.hx (symlink para desenvolvimento, se existir)
 * 4. repo root (compatibilidade com modo dev)
 */
export function getHxHome(cwd = process.cwd()): HxHome {
  // 1. Variável de ambiente (teste)
  if (process.env.HX_HOME) {
    const path = process.env.HX_HOME;
    const version = readVersionFile(path);
    return { path, mode: "dev", version };
  }

  // 2. .hx/ no projeto (Opção C: produção)
  const projectHx = join(cwd, ".hx");
  if (existsSync(projectHx)) {
    const version = readVersionFile(projectHx);
    return { path: projectHx, mode: "project", version };
  }

  // 3. ~/.hx (symlink para desenvolvimento)
  const globalHx = join(homedir(), ".hx");
  if (existsSync(globalHx)) {
    const version = readVersionFile(globalHx);
    // Se é symlink, modo dev; se é diretório real, modo project
    const mode = isSymlink(globalHx) ? "dev" : "project";
    return { path: globalHx, mode, version };
  }

  // 4. Repo root (compatibilidade com modo dev)
  const repoRoot = findRepoRoot(cwd);
  if (repoRoot && isHxRepo(repoRoot)) {
    const version = readVersionFile(repoRoot);
    return { path: repoRoot, mode: "dev", version };
  }

  // Não encontrou, erro
  throw new Error(
    "HX_HOME não configurado e .hx/ não existe. " +
      "Execute 'hx init <dir>' para criar um projeto novo ou aponte HX_HOME.",
  );
}

/**
 * Lê VERSION do harness
 * Formato esperado: v1.2.3 ou 1.2.3 (primeira linha)
 */
function readVersionFile(hxPath: string): string | null {
  try {
    const versionFile = join(hxPath, "VERSION");
    if (!existsSync(versionFile)) return null;
    const content = readFileSync(versionFile, "utf-8").trim();
    if (!content) return null;
    const firstLine = content.split("\n")[0];
    return firstLine || null;
  } catch {
    return null;
  }
}

/**
 * Verifica se é symlink (usado para detectar modo dev)
 */
function isSymlink(path: string): boolean {
  try {
    const stat = require("node:fs").lstatSync(path);
    return stat.isSymbolicLink();
  } catch {
    return false;
  }
}

/**
 * Verifica se diretório é repositório hx (tem src/cli.ts)
 */
function isHxRepo(dir: string): boolean {
  return existsSync(join(dir, "src", "cli.ts"));
}

/**
 * Encontra raiz do repositório git
 */
function findRepoRoot(startDir: string): string | null {
  let current = resolve(startDir);
  while (current !== "/") {
    if (existsSync(join(current, ".git"))) {
      return current;
    }
    current = resolve(current, "..");
  }
  return null;
}

/**
 * Valida compatibilidade entre executável e config do projeto
 *
 * Exemplo: se projeto tem .hx.lock com v1.2.3 mas executável é v2.0.0,
 * avisa que pode haver incompatibilidade.
 */
export function validateCompatibility(
  projectRoot: string,
  executableVersion: string,
): { compatible: boolean; message?: string } {
  try {
    const lockFile = join(projectRoot, ".hx.lock");
    if (!existsSync(lockFile)) {
      // Novo projeto, não há check necessário
      return { compatible: true };
    }

    const lockContent = readFileSync(lockFile, "utf-8").trim();
    if (!lockContent) {
      // Arquivo vazio, não consegue validar
      return { compatible: true };
    }

    const lockVersionRaw = lockContent.split("\n")[0];
    const lockVersion = lockVersionRaw ?? "";
    if (!lockVersion) {
      return { compatible: true };
    }

    // Valida formato de versão
    const versionRegex = /^v?\d+\.\d+\.\d+$/;
    if (!versionRegex.test(lockVersion) || !versionRegex.test(executableVersion)) {
      return { compatible: true }; // Versão inválida, assume compatível
    }

    // Parse semver (simplificado: v1.2.3 → [1, 2, 3])
    const parseSemver = (v: string) => {
      const clean = v.replace(/^v/, "");
      return clean.split(".").map(Number);
    };

    const [execMajor] = parseSemver(executableVersion);
    const [lockMajor] = parseSemver(lockVersion);

    if (execMajor !== lockMajor) {
      return {
        compatible: false,
        message:
          `Major version mismatch: projeto usa ${lockVersion}, ` +
          `mas executável é ${executableVersion}. ` +
          `Execute 'hx upgrade ${executableVersion}' para atualizar.`,
      };
    }

    return { compatible: true };
  } catch (e) {
    // Se não conseguir validar, assume compatível (dev mode)
    return { compatible: true };
  }
}
