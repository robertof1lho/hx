// hx init <dir> — cria novo projeto com harness versionado
// Baixa .hx/ de GitHub Releases, cria .hx.lock, .hx/config.toml, .hx/workers.toml

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { loadWorkerPolicies } from "../workers/config.ts";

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

  // 5. Cria .hx/config.toml e .hx/workers.toml (templates). Com --force só o
  // harness é atualizado: a política que o projeto já editou é preservada.
  const configPath = join(projectRoot, ".hx", "config.toml");
  const workersPath = join(projectRoot, ".hx", "workers.toml");
  if (!existsSync(configPath)) writeFileSync(configPath, configTemplate(projectRoot, version));
  if (!existsSync(workersPath)) writeFileSync(workersPath, WORKERS_TEMPLATE);

  // Valida contra os perfis vanilla (ADR-0016): uma política que amplia
  // capacidade falha aqui, no init, e não no primeiro `hx run`.
  await loadWorkerPolicies(projectRoot);

  // 6. Atualiza .gitignore
  updateGitignore(projectRoot);

  console.log("\n✅ Projeto inicializado com sucesso");
  console.log(`   .hx/                 harness versionado (${version})`);
  console.log("   .hx.lock             registra versão");
  console.log("   .hx/config.toml      configuração do projeto");
  console.log("   .hx/workers.toml     políticas de workers");
  console.log("\n   Próximos passos:");
  console.log("   1. hx doctor                                  # verifica setup");
  console.log("   2. git add .hx/config.toml .hx/workers.toml .gitignore .hx.lock");
  console.log(`      git commit -m "hx init"                    # versiona a política`);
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
 * Template de .hx/config.toml — mesmas chaves (snake_case) que `loadConfig` lê.
 * Fica entre `~/.hx/config.toml` e um `config.toml` na raiz (ADR-0018, Fase 8c).
 */
function configTemplate(projectRoot: string, version: string): string {
  return `# hx — configuração do projeto
# Gerado por: hx init ${version}
# Precedência: ~/.hx/config.toml < .hx/config.toml < config.toml (raiz)

[project]
name = "${basename(projectRoot)}"

[llm]
# base_url = "http://127.0.0.1:8317/v1"
api_key_env = "HX_PROXY_KEY"

# [models]
# main = "gpt-5.5"
# reviewer = "claude-sonnet-5"

[budget]
max_usd = 1.0

[observability]
# Opt-in: exige os pacotes Langfuse instalados e LANGFUSE_* no ambiente.
enabled = false

# [validation]
# gates = []
`;
}

/**
 * Template de .hx/workers.toml — cada worker só restringe o seu perfil vanilla
 * (ADR-0016: capacidade = vanilla ∩ projeto ∩ grant). `initProject` valida.
 */
const WORKERS_TEMPLATE = `# hx — política de workers do projeto (ADR-0016)
# Perfis vanilla: reader, researcher, code-writer, test-runner, reviewer.
# Um worker só pode restringir o perfil base, nunca ampliar.

[workers.code-writer]
base = "code-writer"
enabled = true
read_paths = ["src/**", "test/**"]
write_paths = ["src/**", "test/**"]
tools = ["read_file", "list_dir", "grep", "find_files", "write_file", "edit_file", "run_command"]
allow_commands = ["bun test"]
skills = ["tdd", "implementacao"]

[workers.test-runner]
base = "test-runner"
enabled = true
read_paths = ["."]
tools = ["read_file", "list_dir", "grep", "find_files", "run_command"]

[workers.reviewer]
base = "reviewer"
enabled = true
read_paths = ["."]
tools = ["read_file", "list_dir", "grep", "find_files", "skill_open"]
skills = ["revisao-dois-eixos"]
`;

/**
 * Atualiza .gitignore do projeto. Ignora só o que é baixado ou gerado — o
 * harness em .hx/ e os runs — e deixa .hx/config.toml, .hx/workers.toml e
 * .ai/ versionados: a política de workers precisa ser auditável no repo.
 */
function updateGitignore(projectRoot: string): void {
  const gitignorePath = join(projectRoot, ".gitignore");
  const entries = [".hx/bin/", ".hx/lib/", ".hx/VERSION", ".ai/runs/", ".env", "node_modules/"];

  let content = "";
  if (existsSync(gitignorePath)) {
    content = readFileSync(gitignorePath, "utf-8");
  }

  const present = new Set(content.split("\n").map((line) => line.trim()));
  const toAdd = entries.filter((entry) => !present.has(entry));
  if (toAdd.length > 0) {
    if (content && !content.endsWith("\n")) content += "\n";
    content += `${toAdd.join("\n")}\n`;
    writeFileSync(gitignorePath, content);
    console.log("   ✓ .gitignore atualizado");
  }
}
