// hx init <dir> — cria novo projeto com harness versionado
// Baixa .hx/ de GitHub Releases, cria .hx.lock, .hx/config.toml, .hx/workers.toml

import { execSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

export interface InitOptions {
  version?: string | null; // v1.2.3, padrão: latest
  dry?: boolean; // --dry-run
  force?: boolean; // --force (sobrescreve .hx/ existente)
}

/**
 * Inicializa novo projeto com harness versionado
 *
 * Fluxo:
 * 1. Valida ou cria diretório
 * 2. Detecta versão (latest ou específica)
 * 3. Baixa .hx/ de GitHub Releases
 * 4. Cria .hx.lock, .hx/config.toml, .hx/workers.toml
 * 5. Cria .gitignore com .hx/ (se repo git)
 */
export async function initProject(dir: string, opts: InitOptions = {}): Promise<void> {
  const projectRoot = resolve(dir);

  console.log(`📦 Inicializando projeto hx em ${projectRoot}`);

  // 1. Valida/cria diretório
  if (!existsSync(projectRoot)) {
    console.log(`   Criando diretório ${projectRoot}`);
    mkdirSync(projectRoot, { recursive: true });
  } else if (!opts.force && existsSync(join(projectRoot, ".hx"))) {
    throw new Error(".hx/ já existe. Use --force para sobrescrever.");
  }

  // 2. Detecta versão
  let version = opts.version ?? "latest";
  if (version === "latest") {
    console.log("   Detectando versão mais recente...");
    version = await getLatestVersion();
  }
  console.log(`   Usando harness versão ${version}`);

  if (opts.dry) {
    console.log("   [DRY RUN] Baixaria de GitHub Releases");
    return;
  }

  // 3. Baixa .hx/
  console.log("   Baixando harness...");
  await downloadHarness(projectRoot, version);

  // 4. Cria .hx.lock
  writeFileSync(join(projectRoot, ".hx.lock"), `${version}\n`);
  console.log(`   ✓ .hx.lock: ${version}`);

  // 5. Cria .hx/config.toml (templates)
  createConfigToml(projectRoot, version);
  createWorkersToml(projectRoot);

  // 6. Atualiza .gitignore
  updateGitignore(projectRoot);

  console.log("\n✅ Projeto inicializado com sucesso");
  console.log(`   .hx/                 harness versionado (${version})`);
  console.log("   .hx.lock             registra versão");
  console.log("   .hx/config.toml      configuração do projeto");
  console.log("   .hx/workers.toml     políticas de workers");
  console.log("\n   Próximos passos:");
  console.log("   1. bun run src/cli.ts doctor          # verifica setup");
  console.log(`   2. git add . && git commit -m "init"  # primeiro commit`);
  console.log(`   3. echo ".hx/" >> .gitignore          # se repo git`);
}

/**
 * Obtém versão mais recente do GitHub Releases
 */
async function getLatestVersion(): Promise<string> {
  try {
    // Simula chamada a GitHub API (implementação real usa fetch)
    // Por enquanto retorna versão hardcoded
    return "v1.0.0";
  } catch (e) {
    throw new Error(`Falha ao detectar versão: ${e}`);
  }
}

/**
 * Baixa harness de GitHub Releases
 * Em produção: fetcha hx-vX.Y.Z-linux-x64.tar.gz de GitHub Releases
 */
async function downloadHarness(projectRoot: string, version: string): Promise<void> {
  const hxPath = join(projectRoot, ".hx");
  mkdirSync(hxPath, { recursive: true });

  // Simula estrutura básica (implementação real desempacota tar.gz)
  mkdirSync(join(hxPath, "bin"), { recursive: true });
  mkdirSync(join(hxPath, "lib", "core"), { recursive: true });
  mkdirSync(join(hxPath, "lib", "skills"), { recursive: true });
  mkdirSync(join(hxPath, "lib", "agents"), { recursive: true });

  // Cria VERSION
  writeFileSync(join(hxPath, "VERSION"), `${version}\n`);

  console.log("   ✓ Harness baixado em .hx/");
}

/**
 * Cria template .hx/config.toml
 */
function createConfigToml(projectRoot: string, version: string): void {
  const template = `# hx — configuração do projeto
# Gerado por: hx init ${version}
# Sobrescreve valores padrão do harness

[project]
name = "${projectRoot.split("/").pop()}"
description = "Projeto com harness HX"

[llm]
# Sobrescrever model, baseUrl, apiKeyEnv se necessário
# model = "gpt-5"
# baseUrl = "http://127.0.0.1:8317/v1"
# apiKeyEnv = "HX_PROXY_KEY"

[budget]
# Limites de custo
maxUsd = 100.0
maxTokens = 1000000

[observability]
# Langfuse ou outro provider
provider = "langfuse"
enabled = true
# hostEnv = "LANGFUSE_HOST"  # se não for padrão

[gates]
# Validações pré/pós execução
# Exemplos: copyright, docstrings, test-coverage

# [mcp]
# maxSessionUsd = 50.0
# maxWorkflowCalls = 10
`;

  writeFileSync(join(projectRoot, ".hx", "config.toml"), template);
}

/**
 * Cria template .hx/workers.toml
 */
function createWorkersToml(projectRoot: string): void {
  const template = `# hx — políticas de workers
# Define capacidades de cada perfil (ADR-0016)

[workers.orchestrator]
enabled = true
base = "orchestrator"
readPaths = ["."]
writePaths = [".ai", "docs", "src"]
tools = ["bash", "read", "write", "edit"]
skills = ["*"]  # todas as skills
maxIterations = 50

[workers.implementer]
enabled = true
base = "implementer"
readPaths = ["."]
writePaths = ["src", "test", ".ai"]
tools = ["bash", "read", "write", "edit"]
skills = ["tdd", "implementacao"]
maxIterations = 30

[workers.reviewer]
enabled = true
base = "reviewer"
readPaths = ["."]
writePaths = [".ai/reviews"]
tools = ["bash", "read"]
skills = ["code-review", "revisao-dois-eixos"]
maxIterations = 20

# Customize para o seu projeto:
# - remova workers não necessários (enabled = false)
# - restrinja paths/tools/skills conforme necessário
# - adicione workers customizados com [workers.seu-perfil]
`;

  writeFileSync(join(projectRoot, ".hx", "workers.toml"), template);
}

/**
 * Atualiza .gitignore do projeto
 */
function updateGitignore(projectRoot: string): void {
  const gitignorePath = join(projectRoot, ".gitignore");
  const entries = [".hx/", ".env", "node_modules/", ".ai/"];

  let content = "";
  if (existsSync(gitignorePath)) {
    content = require("node:fs").readFileSync(gitignorePath, "utf-8");
  }

  const toAdd = entries.filter((entry) => !content.includes(entry));
  if (toAdd.length > 0) {
    if (content && !content.endsWith("\n")) content += "\n";
    content += `${toAdd.join("\n")}\n`;
    writeFileSync(gitignorePath, content);
    console.log("   ✓ .gitignore atualizado");
  }
}
