// hx upgrade v1.2.3 — atualiza .hx/ para versão especificada
// Validação de compatibilidade, backup, teste, rollback se falhar

import { spawnSync } from "node:child_process";
import { cpSync, existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { upgradeAssets } from "./project-assets.ts";
import { RELEASES_REPO, installHarness, normalizeTag, platformBinary } from "./releases.ts";

/** `vX.Y.Z` ou `X.Y.Z`, com sufixo semver opcional (`-rc1`, `-beta.2`): as tags que a release publica. */
export const VERSION_RE = /^v?\d+\.\d+\.\d+(?:-[0-9A-Za-z][0-9A-Za-z.-]*)?$/;

/**
 * Como relançar este mesmo hx: no executável compilado, `process.execPath` já é o hx; rodando
 * do código-fonte, é o Bun e o script de entrada vai junto. Não depende de `bun` no PATH.
 */
export function selfCommand(
  execPath: string = process.execPath,
  main: string = Bun.main,
): string[] {
  const exe = basename(execPath).toLowerCase();
  return exe === "bun" || exe === "bun.exe" ? [execPath, main] : [execPath];
}

export interface UpgradeOptions {
  dry?: boolean; // --dry-run
  noTest?: boolean; // pula teste pós-upgrade
  force?: boolean; // força upgrade mesmo com incompatibilidade e sobrescreve .ai/ editado (ADR-0036)
}

/**
 * Atualiza harness do projeto para versão especificada
 *
 * Fluxo:
 * 1. Valida versão alvo
 * 2. Verifica compatibilidade (major version check)
 * 3. Faz backup da versão atual
 * 4. Baixa e descompacta versão nova
 * 5. Testa com `hx check` (os portões do projeto)
 * 6. Se falhar, rollback automático
 * 7. Atualiza .hx.lock
 * 8. Atualiza os perfis e skills intocados de .ai/ (ADR-0036); os editados ganham `.hx-new`
 */
export async function upgradeHarness(
  projectRoot: string,
  targetVersion: string,
  opts: UpgradeOptions = {},
): Promise<void> {
  const hxPath = join(projectRoot, ".hx");
  const lockFile = join(projectRoot, ".hx.lock");

  if (!existsSync(hxPath)) {
    throw new Error(`.hx/ não encontrado. Execute 'hx init' primeiro.`);
  }

  const currentVersion = readFileSync(lockFile, "utf-8").trim();

  console.log("🔄 Atualizando harness");
  console.log(`   De: ${currentVersion}`);
  console.log(`   Para: ${targetVersion}`);

  // 1. Valida versão alvo
  if (!VERSION_RE.test(targetVersion)) {
    throw new Error(
      `Versão inválida: ${targetVersion} (esperado: v1.2.3, 1.2.3 ou um prerelease como v1.2.3-rc1)`,
    );
  }

  // 2. Verifica compatibilidade
  const compatible = checkCompatibility(currentVersion, targetVersion, opts.force);
  if (!compatible) {
    throw new Error("Incompatibilidade de major version. Use --force para ignorar aviso.");
  }

  if (opts.dry) {
    console.log(`   [DRY RUN] Atualizaria para ${targetVersion}`);
    return;
  }

  // 3. Backup
  const backupPath = `${hxPath}.backup-${currentVersion}`;
  console.log(`   Fazendo backup: ${backupPath}`);
  cpSync(hxPath, backupPath, { recursive: true });

  try {
    // 4. Download e descompacta
    console.log(`   Baixando versão ${targetVersion}...`);
    // installHarness preserva .hx/config.toml e .hx/workers.toml do projeto.
    await installHarness(hxPath, targetVersion);

    // 5. Testa
    if (!opts.noTest) {
      console.log("   Testando novo harness...");
      // Os portões do próprio projeto, pelo mesmo hx: `bun run check` exigiria Bun e um script
      // `check` no package.json de quem usa o executável.
      const [cmd = process.execPath, ...args] = selfCommand();
      const res = spawnSync(cmd, [...args, "check"], {
        cwd: projectRoot,
        stdio: "pipe",
        windowsHide: true,
      });
      if (res.status === 0) {
        console.log("   ✓ Testes passaram");
      } else {
        console.error("   ✗ Testes falharam, fazendo rollback...");
        rmSync(hxPath, { recursive: true });
        renameSync(backupPath, hxPath);
        throw new Error("Upgrade falhou: testes não passaram");
      }
    }

    // 6. Atualiza .hx.lock
    writeFileSync(lockFile, `${normalizeTag(targetVersion)}\n`);
    console.log(`   ✓ .hx.lock: ${normalizeTag(targetVersion)}`);

    // Limpa backup se tudo correu bem
    rmSync(backupPath, { recursive: true });

    // ADR-0036: perfis e skills de .ai/ seguem a release nova sem pisar nas edições.
    upgradeAssets(projectRoot, { force: opts.force });

    console.log("\n✅ Harness atualizado com sucesso");
    console.log(`   git add .hx.lock && git commit -m "bump harness to ${targetVersion}"`);
    // `hx upgrade` troca o harness do projeto (.hx/), não o executável que está rodando.
    console.log(
      `   O executável hx não muda com este comando: para atualizá-lo, baixe ${platformBinary()} de https://github.com/${RELEASES_REPO}/releases/tag/${normalizeTag(targetVersion)} (ou npm install -g @robertof1lho/hx@latest). Veja INSTALL.md.`,
    );
  } catch (e) {
    // Rollback automático se algo der errado
    if (existsSync(backupPath)) {
      console.error(`   Rollback para ${currentVersion}...`);
      rmSync(hxPath, { recursive: true });
      renameSync(backupPath, hxPath);
    }
    throw e;
  }
}

/**
 * Verifica se versão nova é compatível com a atual
 *
 * Regra simples: major version deve ser igual (v1.x.x → v1.y.z OK, v2.x.x requer --force)
 */
function checkCompatibility(currentVersion: string, targetVersion: string, force = false): boolean {
  const parseMajor = (v: string) => {
    const clean = v.replace(/^v/, "");
    const major = clean.split(".")[0];
    return Number.parseInt(major ?? "0", 10);
  };

  const currentMajor = parseMajor(currentVersion);
  const targetMajor = parseMajor(targetVersion);

  if (currentMajor !== targetMajor) {
    if (!force) {
      console.warn(`   ⚠️ Major version mismatch: ${currentVersion} → ${targetVersion}`);
      console.warn("   Use --force para confirmar upgrade de breaking change.");
      return false;
    }
    console.warn("   ⚠️ Breaking change confirmado com --force");
  }

  return true;
}

/**
 * Mostra a versão do harness fixada pelo projeto (`.hx.lock`), se houver.
 *
 * Não é fatal quando falta: o executável é portátil e `hx version` precisa
 * funcionar fora de um projeto inicializado. Quem reporta a versão do
 * BINÁRIO é `showVersion()` em src/version.ts — esta função cobre o outro
 * eixo, o harness versionado por repo.
 *
 * @returns true se havia um `.hx.lock` para mostrar.
 */
export function showHarnessVersion(projectRoot: string): boolean {
  const lockFile = join(projectRoot, ".hx.lock");

  if (!existsSync(lockFile)) return false;

  const version = readFileSync(lockFile, "utf-8").trim();
  if (!version) return false;

  console.log(`harness:   ${version}`);
  return true;
}
