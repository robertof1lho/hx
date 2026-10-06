// hx init <dir> — prepara um projeto para implementação guiada por agentes
// Baixa .hx/ de GitHub Releases (opcional: o piso embutido cobre perfis e skills padrão), cria
// .hx.lock, .hx/config.toml, .hx/workers.toml e o padrão de repositório (Q63,
// project-template.ts): AGENTS.md, CLAUDE.md, glossário, LLM-wiki com entrada e modelo de tarefa.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { loadWorkerPolicies } from "../workers/config.ts";
import { scaffoldProject } from "./project-template.ts";
import { getLatestVersion, installHarness, normalizeTag } from "./releases.ts";

export interface InitOptions {
  version?: string | null; // v1.2.3, padrão: latest
  offline?: boolean; // --offline: não baixa a release; vale o piso embutido
  dry?: boolean; // --dry-run
  force?: boolean; // --force (sobrescreve .hx/ existente)
  hasAiJail?: boolean; // injeção nos testes; padrão: `ai-jail` no PATH
}

/**
 * Inicializa novo projeto com harness versionado
 *
 * Fluxo:
 * 1. Valida ou cria diretório
 * 2. Detecta versão (latest ou específica)
 * 3. Baixa .hx/ de GitHub Releases. Sem versão explícita, uma falha (repo privado sem token,
 *    nenhuma release estável, offline) não aborta: o piso embutido (Q63) já traz os perfis e
 *    skills padrão, e `hx upgrade <versão>` fixa uma release depois. Versão pedida que falha
 *    continua sendo erro.
 * 4. Cria .hx.lock (só com release baixada), .hx/config.toml, .hx/workers.toml
 * 5. Monta o padrão de repositório (AGENTS.md, CLAUDE.md, .ai/, docs/ wiki, experiments/)
 * 6. Atualiza o .gitignore
 */
export async function initProject(dir: string, opts: InitOptions = {}): Promise<void> {
  const projectRoot = resolve(dir);

  console.log(`📦 Inicializando projeto hx em ${projectRoot}`);

  // 1. Valida/cria diretório
  if (!existsSync(projectRoot)) {
    console.log(`   Criando diretório ${projectRoot}`);
    mkdirSync(projectRoot, { recursive: true });
  } else if (!opts.force && existsSync(join(projectRoot, ".hx", "config.toml"))) {
    throw new Error(".hx/ já existe. Use --force para sobrescrever.");
  }

  // 2–4. Release fixada (opcional)
  const explicit = Boolean(opts.version && opts.version !== "latest");
  let version: string | null = null;
  if (!opts.offline) {
    try {
      let v = opts.version ?? "latest";
      if (v === "latest") {
        console.log("   Detectando versão mais recente...");
        v = await getLatestVersion();
      }
      v = normalizeTag(v);
      console.log(`   Usando harness versão ${v}`);
      if (opts.dry) {
        console.log("   [DRY RUN] Baixaria de GitHub Releases e montaria o padrão de repositório");
        return;
      }
      console.log("   Baixando harness...");
      await installHarness(join(projectRoot, ".hx"), v);
      console.log("   ✓ Harness baixado e verificado (SHA-256) em .hx/");
      writeFileSync(join(projectRoot, ".hx.lock"), `${v}\n`);
      console.log(`   ✓ .hx.lock: ${v}`);
      version = v;
    } catch (e) {
      if (explicit) throw e;
      console.log(
        `   ⚠ release não baixada (${e instanceof Error ? e.message : String(e)}). Seguindo com os perfis e skills padrão embutidos no hx; fixe uma release depois com \`hx upgrade <versão>\` (repo privado: exporte GITHUB_TOKEN).`,
      );
    }
  }
  if (opts.dry) {
    console.log("   [DRY RUN] Montaria .hx/ e o padrão de repositório");
    return;
  }
  mkdirSync(join(projectRoot, ".hx"), { recursive: true });

  // 5. Cria .hx/config.toml e .hx/workers.toml (templates). Com --force só o
  // harness é atualizado: a política que o projeto já editou é preservada.
  const configPath = join(projectRoot, ".hx", "config.toml");
  const workersPath = join(projectRoot, ".hx", "workers.toml");
  // Q31: o backend de operações é uma decisão explícita no arquivo gerado.
  const backend = (opts.hasAiJail ?? Bun.which("ai-jail") !== null) ? "jail" : "local";
  if (!existsSync(configPath)) {
    writeFileSync(configPath, configTemplate(projectRoot, version ?? "(piso embutido)", backend));
    if (backend === "local") {
      console.log(
        '   ⚠ ai-jail não encontrado no PATH: o config declara backend = "local" (execução sem sandbox). Instale o ai-jail e troque para backend = "jail" em .hx/config.toml.',
      );
    }
  }
  if (!existsSync(workersPath)) writeFileSync(workersPath, WORKERS_TEMPLATE);

  // Valida contra os perfis vanilla (ADR-0016): uma política que amplia
  // capacidade falha aqui, no init, e não no primeiro `hx run`.
  await loadWorkerPolicies(projectRoot);

  // 5. Padrão de repositório: instruções, glossário e LLM-wiki própria (nunca sobrescreve)
  const scaffold = scaffoldProject(projectRoot, { name: basename(projectRoot) });
  console.log(
    `   ✓ padrão de repositório: ${scaffold.created.length} arquivo(s) criado(s), ${scaffold.skipped.length} já existia(m)`,
  );

  // 6. Atualiza .gitignore
  updateGitignore(projectRoot);

  console.log("\n✅ Projeto inicializado com sucesso");
  console.log(
    `   .hx/                 harness ${version ? `versionado (${version}, .hx.lock)` : "do piso embutido"}`,
  );
  console.log("   .hx/config.toml      configuração do projeto (modelos, portões, backend)");
  console.log("   .hx/workers.toml     políticas de workers");
  console.log("   AGENTS.md            instruções para todo agente (CLAUDE.md importa)");
  console.log(
    "   docs/                LLM-wiki do projeto (entrada: docs/concepts/visao-geral-e-por-onde-comecar.md)",
  );
  console.log("   .ai/                 perfis, skills e glossário do projeto");
  console.log("\n   Próximos passos:");
  console.log("   1. Complete os TODO de AGENTS.md e da página de entrada da wiki");
  console.log("   2. Declare os portões em [validation] no .hx/config.toml");
  console.log("   3. hx doctor                                  # verifica setup");
  console.log('   4. git add -A && git commit -m "hx init"     # versiona a política e a wiki');
}

/**
 * Template de .hx/config.toml — mesmas chaves (snake_case) que `loadConfig` lê.
 * Fica entre `~/.hx/config.toml` e um `config.toml` na raiz (ADR-0018, Fase 8c).
 */
export function configTemplate(
  projectRoot: string,
  version: string,
  backend: "jail" | "local",
): string {
  const operations =
    backend === "jail"
      ? `# Decisão explícita (ADR-0009): todas as ferramentas do agente rodam dentro do ai-jail.
# "local" = sem sandbox.
backend = "jail"`
      : `# ai-jail não foi encontrado no PATH quando este arquivo foi gerado, então o backend
# é "local" (execução SEM sandbox). Instale o ai-jail e troque para backend = "jail".
backend = "local"`;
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

[operations]
${operations}

[budget]
max_usd = 1.0

# Custo = equivalente de API (ADR-0011): o hx traz um catálogo datado de preços
# que vale por padrão. Modelo fora do catálogo emite cost_unknown e o report
# marca usdKnown = false. Sobrescreva por modelo (USD por 1M tokens):
# [prices]
# "gpt-5.5" = { input = 1.25, output = 10.0, cachedInput = 0.125 }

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

# O curador do workflow \`spec\` (SPEC-0013 Q44): escreve só em docs/, sem run_command (o harness
# regenera índice e log) e sem rede além do loop do modelo, que roda fora do jail. O portão
# \`escopo-docs\` do workflow continua como defesa em profundidade.
[workers.wiki-curator]
base = "code-writer"
agent = "curator"
enabled = true
read_paths = ["docs/**", "src/**", "test/**", ".ai/**", "README.md"]
write_paths = ["docs/**"]
tools = ["read_file", "list_dir", "grep", "find_files", "write_file", "edit_file", "skill_open"]
skills = ["wiki"]
max_iterations = 25
`;

/**
 * Atualiza .gitignore do projeto. Ignora só o que é baixado ou gerado — o
 * harness em .hx/, os runs e o `.ai-jail` (config que o ai-jail grava na raiz) — e deixa .hx/config.toml, .hx/workers.toml e
 * .ai/ versionados: a política de workers precisa ser auditável no repo.
 */
function updateGitignore(projectRoot: string): void {
  const gitignorePath = join(projectRoot, ".gitignore");
  const entries = [
    ".hx/bin/",
    ".hx/lib/",
    ".hx/VERSION",
    ".ai/runs/",
    ".ai-jail",
    ".env",
    "node_modules/",
  ];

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
