// hx init <dir> — prepara um projeto para implementação guiada por agentes
// Baixa .hx/ de GitHub Releases (opcional: o piso embutido cobre perfis e skills padrão), cria
// .hx.lock, .hx/config.toml, .hx/workers.toml e o padrão de repositório (Q63,
// project-template.ts): AGENTS.md, CLAUDE.md, glossário, LLM-wiki com entrada e modelo de tarefa.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { DEFAULT_QUOTA, globalConfigDir } from "../config/index.ts";
import { DEFAULT_FALLBACK_MODELS } from "../config/models.ts";
import { DEFAULT_LLM_BASE_URL, isDefaultProxy } from "../kernel/endpoint.ts";
import { DEFAULT_MAIN_MODEL } from "../kernel/models.ts";
import { aiJailCommand } from "../operations/ai-jail-bin.ts";
import { parseFrontmatter } from "../skills/frontmatter.ts";
import { loadWorkerPolicies } from "../workers/config.ts";
import { replaceTable, setKey } from "./config-edit.ts";
import { collectAssets, initProjectAssets } from "./project-assets.ts";
import { type ProjectStack, detectStack, scaffoldProject } from "./project-template.ts";
import { getLatestVersion, installHarness, normalizeTag } from "./releases.ts";

export interface InitOptions {
  version?: string | null; // v1.2.3, padrão: latest
  offline?: boolean; // --offline: não baixa a release; vale o piso embutido
  dry?: boolean; // --dry-run
  force?: boolean; // --force (sobrescreve .hx/ existente)
  hasAiJail?: boolean; // injeção nos testes; padrão: `ai-jail` no PATH
  platform?: NodeJS.Platform; // injeção nos testes; padrão: process.platform (ADR-0027)
  /** \`--llm-url\`, \`--llm-key-env\`, \`--model\`, \`--judge-model\`: provedor fora do CLIProxy. */
  provider?: ProviderFlags;
}

/** As flags de provedor do \`hx init\`, como vieram da linha de comando. */
export interface ProviderFlags {
  llmUrl?: string;
  llmKeyEnv?: string;
  model?: string;
  judgeModel?: string;
}

/** Alguma flag de provedor foi dada? */
export function hasProviderFlags(flags: ProviderFlags | undefined): boolean {
  return Boolean(flags && (flags.llmUrl || flags.llmKeyEnv || flags.model || flags.judgeModel));
}

/**
 * Valida as flags de provedor antes de qualquer efeito. Devolve o erro (texto) ou os avisos.
 * \`--judge-model\` igual ao \`--model\` é aviso: com \`family_guard = "prefer"\` o juiz não tem
 * outro modelo e o \`hx doctor\` reprova; o usuário pode ainda mapear juízes depois.
 */
export function validateProviderFlags(
  flags: ProviderFlags,
): { error: string } | { warnings: string[] } {
  if (flags.llmUrl !== undefined) {
    let ok = false;
    try {
      const u = new URL(flags.llmUrl);
      ok = u.protocol === "http:" || u.protocol === "https:";
    } catch {
      ok = false;
    }
    if (!ok) return { error: `--llm-url espera uma URL http(s), veio '${flags.llmUrl}'` };
  }
  if (flags.llmKeyEnv !== undefined && !/^[A-Za-z_][A-Za-z0-9_]*$/.test(flags.llmKeyEnv)) {
    return {
      error: `--llm-key-env espera o NOME de uma variável de ambiente (ex.: OPENAI_API_KEY), veio '${flags.llmKeyEnv}'`,
    };
  }
  for (const [name, value] of [
    ["--model", flags.model],
    ["--judge-model", flags.judgeModel],
  ] as const) {
    if (value !== undefined && value.trim() === "") return { error: `${name} vazio` };
  }
  if (flags.judgeModel && !flags.model) {
    return { error: "--judge-model exige --model (o modelo do implementador)" };
  }
  const warnings: string[] = [];
  if (flags.model && !flags.judgeModel) {
    warnings.push(
      "sem --judge-model: os juízes (revisor e afins) usam o mesmo modelo do --model e não têm alternativa; o `hx doctor` vai apontar. Passe --judge-model <outro modelo>, de preferência de outra família",
    );
  } else if (flags.model && flags.judgeModel === flags.model) {
    warnings.push(
      "--judge-model igual ao --model: o juiz não pode usar o modelo do implementador (ADR-0030); o `hx doctor` vai apontar. Prefira um modelo de outra família",
    );
  }
  return { warnings };
}

/**
 * Perfis efetivos do projeto (piso embutido + release em \`.hx/lib\`, a mesma coleta que vai para
 * \`.ai/agents\`) que trazem \`model:\` fixo no frontmatter, com a marca de juiz
 * (\`avoid_family: implementer\`). O nome é o do arquivo, a chave de \`[models.profiles]\`.
 */
export function shippedProfileModels(
  projectRoot: string,
): Array<{ name: string; model: string; judge: boolean }> {
  const out: Array<{ name: string; model: string; judge: boolean }> = [];
  for (const [rel, text] of collectAssets(projectRoot)) {
    const m = /^agents\/([^/]+)\.md$/.exec(rel);
    if (!m?.[1]) continue;
    const { meta } = parseFrontmatter(text);
    if (!meta.model) continue;
    out.push({ name: m[1], model: meta.model, judge: meta.avoid_family === "implementer" });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/** \`ProviderSetup\` do template: juízes → \`--judge-model\` (senão \`--model\`), os outros → \`--model\`. */
export function providerSetup(projectRoot: string, flags: ProviderFlags): ProviderSetup {
  const setup: ProviderSetup = { ...flags };
  if (flags.model) {
    const model = flags.model;
    setup.profiles = Object.fromEntries(
      shippedProfileModels(projectRoot).map((p) => [
        p.name,
        p.judge ? (flags.judgeModel ?? model) : model,
      ]),
    );
  }
  return setup;
}

/**
 * Inicializa novo projeto com harness versionado
 *
 * Fluxo:
 * 1. Valida ou cria diretório
 * 2. Detecta versão (latest ou específica)
 * 3. Baixa .hx/ de GitHub Releases. Sem versão explícita, uma falha (nenhuma release estável,
 *    offline, limite da API) não aborta: o piso embutido (Q63) já traz os perfis e
 *    skills padrão, e `hx upgrade <versão>` fixa uma release depois. Versão pedida que falha
 *    continua sendo erro.
 * 4. Cria .hx.lock (só com release baixada), .hx/config.toml, .hx/workers.toml
 * 5. Monta o padrão de repositório (AGENTS.md, CLAUDE.md, .ai/, docs/ wiki, experiments/) e copia
 *    os perfis e skills efetivos para .ai/agents e .ai/skills (ADR-0036)
 * 6. Atualiza o .gitignore
 */
export async function initProject(dir: string, opts: InitOptions = {}): Promise<void> {
  const projectRoot = resolve(dir);
  const withProvider = hasProviderFlags(opts.provider);
  let providerWarnings: string[] = [];
  if (withProvider && opts.provider) {
    const v = validateProviderFlags(opts.provider);
    if ("error" in v) throw new Error(v.error);
    providerWarnings = v.warnings;
  }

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
        `   ⚠ release não baixada (${e instanceof Error ? e.message : String(e)}). Seguindo com os perfis e skills padrão embutidos no hx; fixe uma release depois com \`hx upgrade <versão>\`.`,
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
  // Q31: o backend de operações é uma decisão explícita no arquivo gerado. ADR-0027 item 3: no
  // Windows não há ai-jail, então vale "local" mesmo que algo chamado ai-jail esteja no PATH.
  const platform = opts.platform ?? process.platform;
  const jailAvailable = platform !== "win32" && (opts.hasAiJail ?? aiJailCommand() !== null);
  const backend = jailAvailable ? "jail" : "local";
  // SPEC-0014 D4/G1: portões, comandos e caminhos dos workers vêm da pilha detectada.
  const stack = detectStack(projectRoot);
  const configWritten = !existsSync(configPath);
  if (configWritten) {
    writeFileSync(
      configPath,
      configTemplate(
        projectRoot,
        version ?? "(piso embutido)",
        backend,
        stack,
        platform,
        withProvider && opts.provider ? providerSetup(projectRoot, opts.provider) : undefined,
      ),
    );
    for (const w of providerWarnings) console.log(`   ⚠ ${w}`);
    if (backend === "local") {
      console.log(
        platform === "win32"
          ? '   ⚠ Windows: sem ai-jail, o config declara backend = "local" e [workers] unsandboxed_shell = true (execução sem sandbox). Use backend = "container" para isolar.'
          : '   ⚠ ai-jail não encontrado no PATH: o config declara backend = "local" e [workers] unsandboxed_shell = true (execução sem sandbox). Instale o ai-jail, troque para backend = "jail" e apague o unsandboxed_shell em .hx/config.toml.',
      );
    }
    console.log(
      stack.gates.length
        ? `   ✓ pilha detectada (${stack.stacks.join(", ")}): ${stack.gates.length} portão(ões) em .hx/config.toml`
        : "   ⚠ nenhuma pilha detectada: declare os portões em [[validation.gates]] no .hx/config.toml",
    );
  }
  if (!configWritten && withProvider) {
    console.log(
      "   ⚠ .hx/config.toml já existe e não foi alterado: --llm-url/--llm-key-env/--model/--judge-model só valem num config novo (apague-o e rode o hx init de novo, ou edite [llm] e [models] à mão)",
    );
  }
  if (!existsSync(workersPath)) writeFileSync(workersPath, workersTemplate(stack));

  // Valida contra os perfis vanilla (ADR-0016): uma política que amplia
  // capacidade falha aqui, no init, e não no primeiro `hx run`.
  await loadWorkerPolicies(projectRoot);

  // 5. Padrão de repositório: instruções, glossário e LLM-wiki própria (nunca sobrescreve)
  const scaffold = scaffoldProject(projectRoot, { name: basename(projectRoot) });
  console.log(
    `   ✓ padrão de repositório: ${scaffold.created.length} arquivo(s) criado(s), ${scaffold.skipped.length} já existia(m)`,
  );

  // ADR-0036: perfis e skills efetivos como arquivos editáveis em .ai/ (nunca sobrescreve)
  initProjectAssets(projectRoot);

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
  if (configWritten && !withProvider && isDefaultProxy(globalBaseUrl() ?? DEFAULT_LLM_BASE_URL)) {
    console.log(
      "\n   ℹ endpoint e modelos: rode `hx setup` (guiado), ou passe --llm-url, --llm-key-env, --model e --judge-model ao hx init, ou edite [llm] e [models] em .hx/config.toml",
    );
  }
  console.log("\n   Próximos passos:");
  console.log(
    "   1. hx onboard                                 # projeto em andamento: documenta o estado atual e pergunta o que você quer fazer; vazio: entrevista e funda o projeto do zero",
  );
  console.log(
    "                                                 # no fim, abre o Claude Code com o projeto já explicado: você conversa com ele e o hx executa as tarefas",
  );
  console.log(
    "   2. hx doctor                                # confere se o hx fala com o serviço de IA",
  );
  console.log('   3. git add -A && git commit -m "hx init"     # guarda a configuração no git');
}

/** `[llm].base_url` do `~/.hx/config.toml`, que fica sob o do projeto; ausente ou ilegível → null. */
function globalBaseUrl(): string | null {
  try {
    const raw = Bun.TOML.parse(readFileSync(join(globalConfigDir(), "config.toml"), "utf8")) as {
      llm?: { base_url?: unknown };
    };
    return typeof raw.llm?.base_url === "string" ? raw.llm.base_url : null;
  } catch {
    return null;
  }
}

/** `[quota]` do template: o mapa padrão do loader, escrito para o projeto poder editar. */
function quotaTable(): string {
  return Object.entries(DEFAULT_QUOTA)
    .map(([glob, provider]) => `${JSON.stringify(glob)} = ${JSON.stringify(provider)}`)
    .join("\n");
}

/** `[fallback_models]` do template: as cadeias padrão do hx, uma linha por modelo. */
function fallbackTable(): string {
  return Object.entries(DEFAULT_FALLBACK_MODELS)
    .map(([model, alts]) => `"${model}" = [${alts.map((a) => `"${a}"`).join(", ")}]`)
    .join("\n");
}

/**
 * Provedor escolhido no \`hx init\` (\`--llm-url\`, \`--llm-key-env\`, \`--model\`,
 * \`--judge-model\`): quem não tem o CLIProxy local troca o endpoint e os modelos sem editar o
 * config à mão. \`profiles\` mapeia cada perfil que traz \`model:\` fixo no frontmatter.
 */
export interface ProviderSetup {
  llmUrl?: string;
  llmKeyEnv?: string;
  model?: string;
  judgeModel?: string;
  /** Perfil → modelo, para \`[models.profiles]\` (só com \`model\`). */
  profiles?: Record<string, string>;
}

/** \`[llm]\`: sem provedor, o texto de sempre (CLIProxy local, \`HX_PROXY_KEY\`). */
function llmSection(provider?: ProviderSetup): string {
  const baseUrl = provider?.llmUrl
    ? `base_url = ${tomlString(provider.llmUrl)}`
    : '# base_url = "http://127.0.0.1:8317/v1"';
  return `[llm]
${baseUrl}
api_key_env = ${tomlString(provider?.llmKeyEnv ?? "HX_PROXY_KEY")}
# start_cmd = "..."  # comando que sobe o endpoint quando ele não responde (o hx o roda em segundo plano)`;
}

/** \`[models]\` e \`[fallback_models]\` do setup do autor (CLIProxy com Claude, Codex e Gemini). */
function defaultModelsSection(): string {
  return `[models]
# Implementador (perfil main). Juízes e revisor usam o modelo do próprio perfil (gpt-5.6-terra),
# de outra família (ADR-0030); preencha reviewer/planner só para sobrescrever.
main = "${DEFAULT_MAIN_MODEL}"
# reviewer = "gpt-5.6-terra"
# planner = "claude-opus-5-5"   # fase PLAN (hx run --plan)
# Juízes sem modelo de outra família (cotas esgotadas): "prefer" usa um modelo mais forte da
# família do main e marca o run como julgamento sem independência; "strict" para o run (ADR-0030).
family_guard = "prefer"

# Esforço de raciocínio por modelo (ADR-0042): no Sonnet 5.5, low não perdeu acerto no hx eval.
[model_effort]
"claude-sonnet-5-5" = "low"

# Reserva quando um modelo está sem cota (429), fora (5xx) ou lento: o hx tenta as alternativas
# em ordem; o \`hx doctor\` mostra qual modelo responde agora. A cadeia do main fica na família
# dele; a dos juízes (gpt-5.6-terra) só cai na família do main com family_guard = "prefer".
[fallback_models]
${fallbackTable()}`;
}

/** Chave TOML de perfil: nua quando o nome permite, senão entre aspas. */
const tomlKey = (key: string): string => (/^[A-Za-z0-9_-]+$/.test(key) ? key : tomlString(key));

/**
 * \`[models]\` com \`--model\`: o main escolhido, painel desligado (o padrão é um modelo do
 * CLIProxy) e cada perfil de modelo fixo remapeado. Sem \`[fallback_models]\` do autor: as cadeias
 * padrão ainda entram por baixo no loader, mas só valem para os modelos dele.
 */
/** Linhas de `[models.profiles]` do provedor, em ordem de nome (template e `hx setup`). */
export function profileLines(provider: ProviderSetup): string[] {
  return Object.entries(provider.profiles ?? {})
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, model]) => `${tomlKey(name)} = ${tomlString(model)}`);
}

/**
 * As mesmas tabelas do template com provedor (\`[llm]\`, \`[models]\` main e \`panel_reviewer\`,
 * \`[models.profiles]\`) aplicadas a um config existente, sem tocar no resto (\`hx setup\`).
 * Sem \`model\`, só o \`[llm]\` muda.
 */
export function applyProviderToConfig(text: string, provider: ProviderSetup): string {
  let out = text;
  if (provider.llmUrl) out = setKey(out, "llm", "base_url", tomlString(provider.llmUrl));
  if (provider.llmKeyEnv) out = setKey(out, "llm", "api_key_env", tomlString(provider.llmKeyEnv));
  if (provider.model) {
    out = setKey(out, "models", "main", tomlString(provider.model));
    out = setKey(out, "models", "panel_reviewer", "[]");
    // Título curto dos runs: só quando o projeto ainda não escolheu um modelo de nome.
    if (!/^\[naming\][^[]*^\s*model\s*=/m.test(out))
      out = setKey(out, "naming", "model", tomlString(provider.model));
    const lines = profileLines(provider);
    if (lines.length) out = replaceTable(out, "models.profiles", lines, "models");
  }
  return out;
}

function providerModelsSection(main: string, provider: ProviderSetup): string {
  const profiles = profileLines(provider);
  const table = profiles.length
    ? `
# Perfis que trazem um modelo fixo no frontmatter (.ai/agents), remapeados para o seu provedor
# pelo \`hx init\`. Juízes (avoid_family: implementer) usam o --judge-model: de preferência um
# modelo de outra família que não a do main (ADR-0030); o \`hx doctor\` avisa quando nenhum serve.
[models.profiles]
${profiles.join("\n")}
`
    : "";
  return `[models]
# Implementador (perfil main), escolhido no \`hx init --model\`.
main = ${tomlString(main)}
# Juízes sem modelo de outra família: "prefer" usa outro modelo da família do main e marca o run
# como julgamento sem independência; "strict" para o run (ADR-0030).
family_guard = "prefer"
# Segundo juiz do painel (ADR-0043): desligado. Liste modelos do seu provedor para ligar.
panel_reviewer = []
${table}
# Reserva quando um modelo está sem cota (429), fora (5xx) ou lento: o hx tenta as alternativas
# em ordem; o \`hx doctor\` mostra qual modelo responde agora. Nome com ponto precisa de aspas.
# [fallback_models]
# ${tomlString(main)} = ["<outro modelo do provedor>"]

# Título curto de cada run na lista (uma chamada curta por run, sem ferramentas); um modelo barato
# basta. Sem esta seção fica só o nome derivado da tarefa.
[naming]
model = ${tomlString(main)}`;
}

/**
 * Template de .hx/config.toml — mesmas chaves (snake_case) que `loadConfig` lê.
 * Fica entre `~/.hx/config.toml` e um `config.toml` na raiz (ADR-0018, Fase 8c).
 */
export function configTemplate(
  projectRoot: string,
  version: string,
  backend: "jail" | "local",
  stack: ProjectStack = detectStack(projectRoot),
  platform: NodeJS.Platform = process.platform,
  provider?: ProviderSetup,
): string {
  const windows = platform === "win32";
  const operations =
    backend === "jail"
      ? `# Decisão explícita (ADR-0009): todas as ferramentas do agente rodam dentro do ai-jail.
# "local" = sem sandbox.
backend = "jail"`
      : windows
        ? `# Windows (ADR-0027): não há ai-jail, então o backend é "local" (execução SEM sandbox).
# Para isolar, use backend = "container" (Docker Desktop).
backend = "local"`
        : `# ai-jail não foi encontrado no PATH quando este arquivo foi gerado, então o backend
# é "local" (execução SEM sandbox). Instale o ai-jail e troque para backend = "jail".
backend = "local"`;
  // SPEC-0014 D7/W3: sem jail, workers com run_command só rodam com o opt-in explícito.
  const workers =
    backend === "jail"
      ? ""
      : `

[workers]
# Sem ai-jail${windows ? " (Windows)" : ""}, um worker com run_command rodaria o shell SEM sandbox:
# este opt-in o permite, e o report e o hx doctor marcam unsandboxed_workers. Apague a linha
# para voltar a falhar fechado.
unsandboxed_shell = true`;
  return `# hx — configuração do projeto
# Gerado por: hx init ${version}
# Precedência: ~/.hx/config.toml < .hx/config.toml < config.toml (raiz)

[project]
name = "${basename(projectRoot)}"

${llmSection(provider)}

${provider?.model ? providerModelsSection(provider.model, provider) : defaultModelsSection()}

# Qual cota de assinatura cada modelo consome; glob no id, primeiro que casa vence.
[quota]
${quotaTable()}

[operations]
${operations}${workers}

[budget]
max_usd = 1.0

# Custo = equivalente de API (ADR-0011): o hx traz um catálogo datado de preços
# que vale por padrão. Modelo fora do catálogo emite cost_unknown e o report
# marca usdKnown = false. Sobrescreva por modelo (USD por 1M tokens):
# [prices]
# "claude-sonnet-5-5" = { input = 2.0, output = 10.0, cachedInput = 0.1 }

[observability]
# Opt-in: exige os pacotes Langfuse instalados e LANGFUSE_* no ambiente.
enabled = false
# Payload (o que foi ao modelo e o que voltou, já redigido) no events.jsonl de todo run, headless
# inclusive; é o que o observatório mostra no detalhe do run. Padrão ligado; false desliga.
log_payloads = true

# Passos opcionais do workflow implement (ADR-0032), todos desligados por padrão. Cada um chama um
# perfil de .ai/agents/ e só muda o fluxo pelo que o código confere.
# [workflow]
# oracle_after_corrections = 2   # no 2º CORRECT o oracle aconselha o próximo (0 = desligado)
# reproduce = true               # REPRODUCE: test-engineer escreve testes que falham antes do IMPLEMENT
# test_paths = ["test/**"]       # onde o REPRODUCE pode escrever (padrão: test/, tests/, *.test.*…)
# simplify = true                # SIMPLIFY: simplifier depois do VALIDATE verde; vermelho desfaz
# review_passes = ["security", "silent-failure"]   # passes extra no REVIEW, quando o diff casa

# Entrega automática de um run aprovado (ADR-0044), desligada por padrão; \`hx run --integrate\`
# liga para um run. Só com portões verdes e revisão aprovada; quem empurra é o hx, nunca um agente.
# [integrate]
# enabled = true
# target = "main"      # branch que recebe o trabalho
# remote = "origin"
# delivery = "push"    # "push": merge --no-ff e push do target | "pr": push da branch do run e PR
# draft = false        # só com delivery = "pr": abre o PR como rascunho
# cleanup = true       # depois do push: remove o worktree e a branch do run

${gatesSection(stack)}${lspSection(stack)}`;
}

/**
 * SPEC-0017 D9: language server sugerido por pilha (o hx não instala nem fixa nenhum). §9: o
 * exemplo TS liga só o servidor semântico (`useSyntaxServer = "never"`: sem ele, o servidor
 * responde errado pelo modo só-sintaxe enquanto carrega o projeto) e pede `typescript@5`
 * (o `typescript@7` não traz `tsserver.js`).
 */
const LSP_EXAMPLES: Record<
  string,
  {
    name: string;
    command: string;
    args: string[];
    languages: string[];
    install?: string;
    initializationOptions?: string;
  }
> = {
  node: {
    name: "typescript",
    command: "typescript-language-server",
    args: ["--stdio"],
    languages: [".ts", ".tsx", ".js", ".jsx"],
    install:
      "npm i -D typescript-language-server typescript@5 (o typescript@7 não traz tsserver.js)",
    initializationOptions: '{ tsserver = { useSyntaxServer = "never" } }',
  },
  python: { name: "python", command: "pyright-langserver", args: ["--stdio"], languages: [".py"] },
  go: { name: "go", command: "gopls", args: [], languages: [".go"] },
  rust: { name: "rust", command: "rust-analyzer", args: [], languages: [".rs"] },
};

/**
 * SPEC-0017 D9: `[[lsp.servers]]` comentado por pilha detectada. Descomentar liga as ferramentas
 * `lsp_*` (perfis e workers que as listam); o binário é do operador.
 */
function lspSection(stack: ProjectStack): string {
  const examples = stack.stacks.flatMap((name) => {
    const ex = LSP_EXAMPLES[name];
    return ex ? [ex] : [];
  });
  if (!examples.length) return "";
  const blocks = examples.map(
    (ex) =>
      `${ex.install ? `# Instalação: ${ex.install}\n` : ""}# [[lsp.servers]]\n# name = ${tomlString(ex.name)}\n# command = ${tomlString(ex.command)}\n# args = ${tomlList(ex.args)}\n# languages = ${tomlList(ex.languages)}\n${ex.initializationOptions ? `# initialization_options = ${ex.initializationOptions}\n` : ""}`,
  );
  return `
# Navegação de código via LSP (SPEC-0017): ferramentas lsp_definition, lsp_references, lsp_hover
# e lsp_diagnostics, só leitura. Desligado: instale o language server da pilha e descomente; os
# perfis padrão (.ai/agents) já as listam, workers (.hx/workers.toml) precisam listá-las.
# O processo sobe na 1ª chamada do run, fora do jail, e morre no fim do run.
${blocks.join("\n")}`;
}

/** Strings TOML básicas: JSON é um subconjunto válido para o que um comando de portão contém. */
const tomlString = (value: string): string => JSON.stringify(value);
const tomlList = (values: string[]): string => `[${values.map(tomlString).join(", ")}]`;

function gatesSection(stack: ProjectStack): string {
  if (!stack.gates.length) {
    return `# Nenhuma pilha detectada (package.json, pyproject.toml, go.mod, Cargo.toml): declare
# os portões que definem "pronto". Sem portão, nada é verificado antes da entrega.
# [[validation.gates]]
# name = "testes"
# cmd  = "<comando de teste do projeto>"
`;
  }
  const blocks = stack.gates.map(
    (g) => `[[validation.gates]]\nname = ${tomlString(g.name)}\ncmd  = ${tomlString(g.cmd)}\n`,
  );
  return `# Portões detectados pela pilha (${stack.stacks.join(", ")}), SPEC-0014 G1: rodam antes de
# qualquer revisão e definem "pronto". Os workers com shell podem rodá-los (ADR-0028).
${blocks.join("\n")}`;
}

/**
 * Template de .hx/workers.toml — cada worker só restringe o seu perfil vanilla (ADR-0016) e
 * declara os comandos e a rede que pode usar (ADR-0028). Caminhos e comandos vêm da pilha
 * detectada (SPEC-0014 G1). `initProject` valida.
 */
export function workersTemplate(stack: ProjectStack): string {
  const commands = stack.workerCommands;
  const allow = (cmds: string[]): string =>
    cmds.length ? `allow_commands = ${tomlList(cmds)}\n` : "";
  const curatorRead = stack.readPaths.includes(".")
    ? ["."]
    : [...new Set(["docs/**", ...stack.writePaths, ".ai/**", "README.md"])];
  return `# hx — política de workers do projeto (ADR-0016, ADR-0028)
# Perfis vanilla: reader, researcher, code-writer, test-runner, reviewer.
# Ferramentas, caminhos e skills só restringem o perfil base. Comandos e rede vêm do projeto:
# o worker com run_command roda os comandos dos portões mais o seu allow_commands, e só fala
# com os hosts que declarar em network = ["host.exemplo"] (nunca amplia o jail sem rede).

[workers.code-writer]
base = "code-writer"
enabled = true
read_paths = ${tomlList(stack.readPaths)}
write_paths = ${tomlList(stack.writePaths)}
tools = ["read_file", "list_dir", "grep", "find_files", "write_file", "edit_file", "run_command"]
${allow(commands)}skills = ["tdd", "implementacao"]

[workers.test-runner]
base = "test-runner"
enabled = true
read_paths = ["."]
tools = ["read_file", "list_dir", "grep", "find_files", "run_command"]
${allow(commands)}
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
base = "curator"
agent = "curator"
enabled = true
read_paths = ${tomlList(curatorRead)}
write_paths = ["docs/**"]
tools = ["read_file", "list_dir", "grep", "find_files", "write_file", "edit_file", "skill_open"]
skills = ["wiki", "adr", "modelo-de-dominio"]
max_iterations = 25
`;
}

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
