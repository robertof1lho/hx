// `hx setup`: liga o hx a um endpoint de LLM sem editar o config à mão. Usa o mesmo gerador das
// flags do `hx init` (`providerSetup`, `configTemplate`, `applyProviderToConfig`): mesmas tabelas
// `[llm]`, `[models]` e `[models.profiles]`. No terminal pergunta o que faltou (endpoint, variável
// da chave, a chave em si para o `.env`, main e juiz a partir do `/models`); sem terminal, só com
// as flags. `--sandbox` baixa o ai-jail validado (sandbox-install.ts). Termina rodando o doctor.
// ADR-0045/0046: sem endpoint nas flags, abre o menu de provedores (OpenAI, Claude, Gemini, Outro);
// os de login configuram CLIProxy e shim e apontam o hx para o shim (setup-providers.ts).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DEFAULT_LLM_BASE_URL } from "../kernel/endpoint.ts";
import { familyOf } from "../kernel/model-family.ts";
import { aiJailCommand } from "../operations/ai-jail-bin.ts";
import type { Asker } from "./asker.ts";
import { installUserStatusline, savedStatusline } from "./cc-user-statusline.ts";
import { userStatuslineLines } from "./cc.ts";
import { type ProxyDeps, connectedProviders, proxyPaths } from "./cliproxy.ts";
import { removeKey, setKey } from "./config-edit.ts";
import {
  type ProviderFlags,
  type ProviderSetup,
  applyProviderToConfig,
  configTemplate,
  providerSetup,
  validateProviderFlags,
} from "./init.ts";
import { detectStack } from "./project-template.ts";
import {
  BWRAP_HINT,
  type SandboxDeps,
  installAiJail,
  sandboxSupported,
} from "./sandbox-install.ts";
import { type Choice, askChoice, choiceOf, setupManaged } from "./setup-providers.ts";

export const SETUP_USAGE =
  "uso: hx setup [--provider openai|claude|gemini|openrouter|nvidia|other] [--llm-url <url>] [--llm-key-env <VAR>] [--model <id>] [--judge-model <id>] [--global] [--sandbox|--no-sandbox] [--yes]";

/** Variável da chave sugerida num setup novo (o template do init segue com HX_PROXY_KEY). */
export const DEFAULT_SETUP_KEY_ENV = "HX_LLM_KEY";

export interface SetupFlags extends ProviderFlags {
  global: boolean;
  /** true = `--sandbox`, false = `--no-sandbox`, ausente = perguntar no terminal. */
  sandbox?: boolean;
  yes: boolean;
  /** `--provider`: pula o menu (openai, claude, gemini, openrouter, nvidia, other). */
  provider?: string;
}

const VALUE_FLAGS: Record<string, keyof ProviderFlags> = {
  "--llm-url": "llmUrl",
  "--llm-key-env": "llmKeyEnv",
  "--model": "model",
  "--judge-model": "judgeModel",
};

/** Flags do `hx setup`; texto = erro de uso. */
export function parseSetupArgs(args: readonly string[]): SetupFlags | string {
  const flags: SetupFlags = { global: false, yes: false };
  for (let i = 0; i < args.length; i++) {
    const a = args[i] ?? "";
    const key = VALUE_FLAGS[a];
    if (key) {
      const v = args[i + 1];
      if (v === undefined || v.startsWith("--")) return `${a} espera um valor`;
      flags[key] = v;
      i++;
    } else if (a === "--global") flags.global = true;
    else if (a === "--sandbox") flags.sandbox = true;
    else if (a === "--no-sandbox") flags.sandbox = false;
    else if (a === "--yes" || a === "-y") flags.yes = true;
    else if (a === "--provider") {
      const v = args[i + 1];
      if (v === undefined || v.startsWith("--")) return "--provider espera um valor";
      if (!choiceOf(v))
        return `provedor desconhecido '${v}' (openai, claude, gemini, openrouter, nvidia, other)`;
      flags.provider = v;
      i++;
    } else return `argumento desconhecido '${a}'`;
  }
  if (args.includes("--sandbox") && args.includes("--no-sandbox"))
    return "--sandbox e --no-sandbox juntos";
  return flags;
}

export interface SetupDeps {
  /** Raiz do projeto (`--root`). */
  root: string;
  /** `$HX_HOME` (o `--global` escreve `$HX_HOME/config.toml`). */
  home: string;
  /** stdin e stdout são terminal? */
  tty: boolean;
  asker?: Asker;
  /** Pergunta sem eco (a chave). Ausente = `asker.ask`. */
  askSecret?: (prompt: string) => Promise<string>;
  out: (line: string) => void;
  err: (line: string) => void;
  env: Record<string, string | undefined>;
  /** `GET <base_url>/models`: ids, ou null quando não deu para listar. */
  listModels: (baseUrl: string, apiKey: string, apiKeyEnv: string) => Promise<string[] | null>;
  sandbox: SandboxDeps;
  /**
   * Roda o `hx doctor` (mesmo caminho do comando) com `env` somado ao ambiente (a chave recém
   * digitada); devolve o código de saída.
   */
  doctor?: (root: string, env: Record<string, string>) => Promise<number>;
  /**
   * Caminho gerenciado (ADR-0045/0046): CLIProxy, shim e como chamar este hx. Ausente = sem menu
   * de provedores (só o fluxo direto de endpoint).
   */
  managed?: { proxy: ProxyDeps; hxHome: string; hx: readonly string[] };
  /**
   * ADR-0045: oferecer os runs do hx na statusline do Claude Code do usuário. `command` é o
   * `hx cc statusline` deste hx; ausente = não pergunta.
   */
  statusline?: { settingsPath: string; home: string; command: string };
}

/** Valor atual de uma chave no TOML (texto), ou undefined. */
function current(text: string): { baseUrl?: string; keyEnv?: string; main?: string } {
  try {
    const raw = Bun.TOML.parse(text) as {
      llm?: { base_url?: unknown; api_key_env?: unknown };
      models?: { main?: unknown };
    };
    const str = (v: unknown) => (typeof v === "string" && v !== "" ? v : undefined);
    const out: { baseUrl?: string; keyEnv?: string; main?: string } = {};
    const baseUrl = str(raw.llm?.base_url);
    const keyEnv = str(raw.llm?.api_key_env);
    const main = str(raw.models?.main);
    if (baseUrl) out.baseUrl = baseUrl;
    if (keyEnv) out.keyEnv = keyEnv;
    if (main) out.main = main;
    return out;
  } catch {
    return {};
  }
}

/** Juiz sugerido: o primeiro de família conhecida e diferente da do main; senão outro modelo. */
export function suggestJudge(ids: readonly string[], main: string): string {
  const fam = familyOf(main);
  const other = ids.find((id) => id !== main && familyOf(id) !== null && familyOf(id) !== fam);
  return other ?? ids.find((id) => id !== main) ?? main;
}

/** Escolha numa lista: número (1-based), id digitado ou vazio (= padrão). */
function pick(answer: string, ids: readonly string[], dflt: string): string {
  const a = answer.trim();
  if (a === "") return dflt;
  const n = Number(a);
  if (Number.isInteger(n) && n >= 1 && n <= ids.length) return ids[n - 1] ?? dflt;
  return a;
}

/**
 * Grava `VAR=valor` no `.env` do projeto: troca só a linha da variável ou acrescenta; cria com
 * 0600. Garante `.env` no `.gitignore`. O valor nunca é impresso.
 */
export function upsertEnvKey(root: string, name: string, value: string): void {
  const path = join(root, ".env");
  const lines = existsSync(path) ? readFileSync(path, "utf8").split("\n") : [];
  if (lines.length && lines[lines.length - 1] === "") lines.pop();
  const re = new RegExp(`^\\s*(export\\s+)?${name}\\s*=`);
  const line = `${name}=${value}`;
  const at = lines.findIndex((l) => re.test(l));
  if (at >= 0) lines[at] = line;
  else lines.push(line);
  writeFileSync(path, `${lines.join("\n")}\n`, { mode: 0o600 });
  const gi = join(root, ".gitignore");
  const text = existsSync(gi) ? readFileSync(gi, "utf8") : "";
  if (!text.split("\n").some((l) => l.trim() === ".env" || l.trim() === "/.env")) {
    writeFileSync(gi, `${text}${text === "" || text.endsWith("\n") ? "" : "\n"}.env\n`);
  }
}

/** Confere se o texto editado diz o que pedimos (TOML válido e com os valores certos). */
function editMatches(text: string, setup: ProviderSetup, backend?: "jail"): boolean {
  try {
    const raw = Bun.TOML.parse(text) as {
      llm?: Record<string, unknown>;
      models?: Record<string, unknown> & { profiles?: Record<string, unknown> };
      operations?: Record<string, unknown>;
      workers?: Record<string, unknown>;
    };
    if (setup.llmUrl && raw.llm?.base_url !== setup.llmUrl) return false;
    if (setup.llmKeyEnv && raw.llm?.api_key_env !== setup.llmKeyEnv) return false;
    if (setup.model) {
      if (raw.models?.main !== setup.model) return false;
      const panel = raw.models?.panel_reviewer;
      if (!Array.isArray(panel) || panel.length) return false;
      for (const [name, model] of Object.entries(setup.profiles ?? {})) {
        if (raw.models?.profiles?.[name] !== model) return false;
      }
    }
    if (backend && raw.operations?.backend !== backend) return false;
    if (backend && raw.workers?.unsandboxed_shell !== undefined) return false;
    return true;
  } catch {
    return false;
  }
}

export async function setupCommand(flags: SetupFlags, deps: SetupDeps): Promise<number> {
  const { out, err } = deps;
  const checked = validateProviderFlags(flags);
  if ("error" in checked) {
    err(`hx setup: ${checked.error}`);
    err(SETUP_USAGE);
    return 2;
  }
  const interactive = deps.tty && !flags.yes && deps.asker !== undefined;
  const anyFlag =
    flags.llmUrl !== undefined ||
    flags.llmKeyEnv !== undefined ||
    flags.model !== undefined ||
    flags.sandbox !== undefined ||
    flags.provider !== undefined;
  if (!interactive && !anyFlag) {
    err(
      "hx setup: sem terminal, diga o que configurar pelas flags (ao menos --llm-url, --llm-key-env, --model ou --sandbox)",
    );
    err(SETUP_USAGE);
    return 2;
  }

  const target = flags.global
    ? join(deps.home, "config.toml")
    : join(deps.root, ".hx", "config.toml");
  const existing = existsSync(target) ? readFileSync(target, "utf8") : null;
  const now = current(existing ?? "");
  const chosen: ProviderFlags = { ...flags };
  let typedKey = "";
  const secret =
    deps.asker?.secret?.bind(deps.asker) ??
    deps.askSecret ??
    ((p: string) => deps.asker?.ask(p) ?? Promise.resolve(""));

  // Menu de provedores: só sem endpoint nas flags (quem passa --llm-url quer o fluxo direto).
  let choice: Choice | null = flags.provider ? choiceOf(flags.provider) : null;
  if (
    !choice &&
    interactive &&
    deps.asker &&
    deps.managed &&
    flags.llmUrl === undefined &&
    flags.llmKeyEnv === undefined
  )
    choice = await askChoice(
      deps.asker,
      out,
      connectedProviders(proxyPaths(deps.managed.proxy).authDir),
    );
  let families: string[] = [];
  let managedKey = "";
  if (choice && choice !== "direct") {
    if (!deps.managed) {
      err("hx setup: o caminho gerenciado (CLIProxy + shim) não está disponível aqui");
      return 1;
    }
    const managed = await setupManaged(choice, {
      ...deps.managed,
      ...(interactive && deps.asker ? { asker: deps.asker } : {}),
      askSecret: secret,
      out,
      err,
    });
    if (!managed) return 1;
    chosen.llmUrl = managed.llmUrl;
    chosen.llmKeyEnv = managed.llmKeyEnv;
    families = managed.families;
    managedKey = managed.key;
    if (flags.global)
      out(
        `ℹ a chave do hx no shim está em ${deps.managed.hxHome}/shim.env (HX_PROXY_KEY): exporte-a no seu shell ou rode hx setup em cada projeto`,
      );
    else typedKey = managed.key;
  }
  const managedPath = families.length > 0 || (choice !== null && choice !== "direct");

  if (interactive && deps.asker) {
    const asker = deps.asker;
    const baseDefault = now.baseUrl ?? DEFAULT_LLM_BASE_URL;
    if (chosen.llmUrl === undefined) {
      const a = (
        await asker.ask(`URL do endpoint de LLM (dialeto OpenAI) [${baseDefault}]: `)
      ).trim();
      if (a !== "" || !now.baseUrl) chosen.llmUrl = a || baseDefault;
    }
    if (chosen.llmKeyEnv === undefined) {
      const dflt = now.keyEnv ?? DEFAULT_SETUP_KEY_ENV;
      const a = (await asker.ask(`variável de ambiente com a chave [${dflt}]: `)).trim();
      chosen.llmKeyEnv = a || dflt;
    }
    const v = validateProviderFlags(chosen);
    if ("error" in v) {
      err(`hx setup: ${v.error}`);
      return 2;
    }
    if (!flags.global && !managedPath) {
      typedKey = (
        await secret(`valor da chave para gravar em .env como $${chosen.llmKeyEnv} (Enter pula): `)
      ).trim();
    }
    if (chosen.model === undefined) {
      const baseUrl = chosen.llmUrl ?? baseDefault;
      const keyEnv = chosen.llmKeyEnv ?? DEFAULT_SETUP_KEY_ENV;
      const ids = await deps.listModels(
        baseUrl,
        typedKey || managedKey || (deps.env[keyEnv] ?? ""),
        keyEnv,
      );
      if (ids?.length) {
        // TUI: a lista inteira com setas e filtro; modo de linhas: as 40 primeiras numeradas.
        if (!asker.select) {
          const shown = ids.slice(0, 40);
          out(`modelos em ${baseUrl}/models:`);
          shown.forEach((id, i) => out(`  ${String(i + 1).padStart(2)}. ${id}`));
          if (ids.length > shown.length) out(`  … mais ${ids.length - shown.length}; digite o id`);
        }
        const pickModel = async (title: string, dflt: string, fam?: string): Promise<string> => {
          if (!asker.select)
            return pick(await asker.ask(`${title} (número ou id) [${dflt}]: `), ids, dflt);
          const options = ids.map((id) => {
            const f = familyOf(id);
            const hint = f ? (fam && f !== fam ? `${f} · outra família` : f) : undefined;
            return hint ? { label: id, hint } : { label: id };
          });
          const a = await asker.select(title, options, {
            initial: Math.max(ids.indexOf(dflt), 0),
            allowCustom: true,
          });
          return "custom" in a ? a.custom : (ids[a.index] ?? dflt);
        };
        const ofFamily = (fam: string | undefined) =>
          fam ? ids.find((id) => familyOf(id) === fam) : undefined;
        const mainDefault =
          ofFamily(families[0]) ?? (now.main && ids.includes(now.main) ? now.main : (ids[0] ?? ""));
        chosen.model = await pickModel("modelo do implementador", mainDefault);
        const judgeDefault =
          chosen.judgeModel ??
          families
            .slice(1)
            .map(ofFamily)
            .find((id) => id !== undefined) ??
          suggestJudge(ids, chosen.model);
        chosen.judgeModel = await pickModel(
          "modelo dos juízes, de preferência de outra família",
          judgeDefault,
          familyOf(chosen.model) ?? undefined,
        );
      } else {
        out(`não consegui listar ${baseUrl}/models: digite os ids`);
        const mainDefault = now.main ?? "";
        const m =
          (await asker.ask(`modelo do implementador [${mainDefault}]: `)).trim() || mainDefault;
        if (m) {
          chosen.model = m;
          const j = (await asker.ask(`modelo dos juízes [${m}]: `)).trim();
          chosen.judgeModel = j || m;
        }
      }
    }
  }
  const final = validateProviderFlags(chosen);
  if ("error" in final) {
    err(`hx setup: ${final.error}`);
    return 2;
  }
  for (const w of final.warnings) out(`⚠ ${w}`);

  // Sandbox antes de tocar no config: falha de rede ou de checksum deixa tudo como estava.
  let jailOn = false;
  const supported = sandboxSupported(deps.sandbox.platform, deps.sandbox.arch);
  let wantSandbox = flags.sandbox === true;
  if (
    flags.sandbox === undefined &&
    interactive &&
    deps.asker &&
    supported &&
    aiJailCommand() === null
  ) {
    wantSandbox = await deps.asker.confirm(
      "setup",
      "o sandbox (ai-jail) não está instalado. Baixar a versão validada para $HX_HOME/bin? [S/n]",
      true,
    );
  }
  if (wantSandbox) {
    const r = await installAiJail(deps.sandbox);
    if (!r.ok && r.unsupported) {
      out(r.message);
    } else if (!r.ok) {
      err(`hx setup: ${r.message}`);
      err("hx setup: nada instalado e o config não foi alterado");
      return 1;
    } else {
      out(`✓ ai-jail instalado em ${r.path}`);
      if (r.bwrap) jailOn = true;
      else
        out(
          `⚠ o ai-jail precisa do bubblewrap para isolar; o backend segue como está — ${BWRAP_HINT}`,
        );
    }
  }

  const setup = providerSetup(deps.root, chosen);
  const backendJail = jailOn ? ("jail" as const) : undefined;
  const fresh = (): string => {
    if (flags.global) {
      let t = applyProviderToConfig("# hx — configuração global (hx setup)\n", setup);
      if (backendJail) t = setKey(t, "operations", "backend", '"jail"');
      return t;
    }
    const platform = deps.sandbox.platform;
    const backend =
      backendJail ?? (platform !== "win32" && aiJailCommand() !== null ? "jail" : "local");
    return configTemplate(
      deps.root,
      "(hx setup)",
      backend,
      detectStack(deps.root),
      platform,
      setup,
    );
  };
  mkdirSync(dirname(target), { recursive: true });
  if (existing === null) {
    writeFileSync(target, fresh());
    out(`✓ ${target} criado`);
  } else {
    let text = applyProviderToConfig(existing, setup);
    if (backendJail) {
      text = setKey(text, "operations", "backend", '"jail"');
      text = removeKey(text, "workers", "unsandboxed_shell");
    }
    if (editMatches(text, setup, backendJail)) {
      writeFileSync(target, text);
      out(
        `✓ ${target} atualizado ([llm], [models] e [models.profiles]; o resto ficou como estava)`,
      );
    } else {
      writeFileSync(`${target}.bak`, existing);
      writeFileSync(target, fresh());
      out(
        `⚠ não deu para editar ${target} no lugar: o anterior ficou em ${target}.bak e um novo foi gerado`,
      );
    }
  }
  if (typedKey) {
    upsertEnvKey(deps.root, chosen.llmKeyEnv ?? DEFAULT_SETUP_KEY_ENV, typedKey);
    out(
      `✓ chave gravada em .env como $${chosen.llmKeyEnv ?? DEFAULT_SETUP_KEY_ENV} (.env no .gitignore)`,
    );
  }
  if (interactive && deps.asker && deps.statusline && !savedStatusline(deps.statusline.home)) {
    const sl = deps.statusline;
    const yes = await deps.asker.confirm(
      "statusline",
      `Mostrar os runs do hx na statusline do Claude Code (${sl.settingsPath})? A sua continua aparecendo. [s/N]`,
      false,
    );
    if (yes) {
      const r = installUserStatusline(sl.settingsPath, sl.home, sl.command);
      for (const l of userStatuslineLines(r.status, r.path)) out(l);
    }
  }
  if (!deps.doctor) return 0;
  out("\nhx doctor:");
  return deps.doctor(
    deps.root,
    typedKey ? { [chosen.llmKeyEnv ?? DEFAULT_SETUP_KEY_ENV]: typedKey } : {},
  );
}
