// hx upgrade v1.2.3 — atualiza .hx/ para versão especificada
// Validação de compatibilidade, backup, teste, rollback se falhar

import { execSync } from "node:child_process";
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export interface UpgradeOptions {
  dry?: boolean; // --dry-run
  noTest?: boolean; // pula teste pós-upgrade
  force?: boolean; // força upgrade mesmo com incompatibilidade
}

/**
 * Atualiza harness do projeto para versão especificada
 *
 * Fluxo:
 * 1. Valida versão alvo
 * 2. Verifica compatibilidade (major version check)
 * 3. Faz backup da versão atual
 * 4. Baixa e descompacta versão nova
 * 5. Testa com bun run check
 * 6. Se falhar, rollback automático
 * 7. Atualiza .hx.lock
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
  const versionRegex = /^v?\d+\.\d+\.\d+$/;
  if (!versionRegex.test(targetVersion)) {
    throw new Error(`Versão inválida: ${targetVersion} (esperado: v1.2.3 ou 1.2.3)`);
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
  execSync(`cp -r "${hxPath}" "${backupPath}"`);

  try {
    // 4. Download e descompacta
    console.log(`   Baixando versão ${targetVersion}...`);
    await downloadAndExtractHarness(hxPath, targetVersion);
    writeFileSync(join(hxPath, "VERSION"), `${targetVersion}\n`);

    // 5. Testa
    if (!opts.noTest) {
      console.log("   Testando novo harness...");
      try {
        execSync("bun run check", { cwd: projectRoot, stdio: "pipe" });
        console.log("   ✓ Testes passaram");
      } catch (e) {
        console.error("   ✗ Testes falharam, fazendo rollback...");
        rmSync(hxPath, { recursive: true });
        renameSync(backupPath, hxPath);
        throw new Error("Upgrade falhou: testes não passaram");
      }
    }

    // 6. Atualiza .hx.lock
    writeFileSync(lockFile, `${targetVersion}\n`);
    console.log(`   ✓ .hx.lock: ${targetVersion}`);

    // Limpa backup se tudo correu bem
    rmSync(backupPath, { recursive: true });

    console.log("\n✅ Harness atualizado com sucesso");
    console.log(`   git add .hx.lock && git commit -m "bump harness to ${targetVersion}"`);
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
 * Simula download de GitHub Releases
 * Em produção: fetcha hx-vX.Y.Z-PLATFORM.tar.gz, valida checksum, descompacta
 */
async function downloadAndExtractHarness(hxPath: string, version: string): Promise<void> {
  // Implementação real:
  // 1. Detecta platform (linux-x64, macos-arm64, windows-x64)
  // 2. Fetcha https://github.com/hrnx/hx/releases/download/vX.Y.Z/hx-vX.Y.Z-PLATFORM.tar.gz
  // 3. Valida SHA256 checksum
  // 4. Extrai com tar -xzf
  // 5. Valida estrutura (.hx/bin/hx, .hx/lib/core, etc)

  // Por enquanto, simula com estrutura básica
  console.log(`   [SIMULADO] Baixaria hx-${version}-linux-x64.tar.gz`);
  console.log(`   [SIMULADO] Descompactaria em ${hxPath}`);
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
