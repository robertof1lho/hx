// decisão: ADR-0046 (o shim mora no hx)
// O shim como serviço do usuário: `$HX_HOME/shim.toml` (upstream = CLIProxy local), as chaves em
// `$HX_HOME/shim.env` (0600: `HX_PROXY_KEY` do hx, `CLIPROXY_KEY` do upstream, NVIDIA/OpenRouter
// quando ligados) e a unit `hx-shim.service`, que roda `hx shim serve`. O hx fala com o shim em
// `127.0.0.1:8788/openai/v1` — só o hx usa o shim (ADR-0046: o Claude Code não). Arquivos que já existem só
// recebem as chaves que faltam; um `shim.toml` editado pelo operador não é reescrito.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  CLIPROXY_PORT,
  CLIPROXY_UNIT,
  type ProxyDeps,
  type StepResult,
  envFileValue,
  envFileVars,
  hasSystemd,
  proxyKeyWorks,
  systemctl,
  upsertEnvFile,
} from "./cliproxy.ts";
import { setKey } from "./config-edit.ts";

export const SHIM_PORT = 8788;
export const SHIM_UNIT = "hx-shim.service";
/** A unit do anthropic-shim de antes da mudança (o `stack` a sobe); ocupa a mesma porta. */
export const LEGACY_SHIM_UNIT = "shim.service";
/** Variável da chave do CLIProxy dentro do `shim.env`. */
export const UPSTREAM_KEY_ENV = "CLIPROXY_KEY";

export function shimBaseUrl(): string {
  return `http://127.0.0.1:${SHIM_PORT}/openai/v1`;
}

export interface ShimPaths {
  config: string;
  env: string;
  stateDir: string;
  unit: string;
}

export function shimPaths(hxHome: string, homeDir: string): ShimPaths {
  return {
    config: join(hxHome, "shim.toml"),
    env: join(hxHome, "shim.env"),
    stateDir: join(hxHome, "shim"),
    unit: join(homeDir, ".config", "systemd", "user", SHIM_UNIT),
  };
}

export function shimConfigText(): string {
  return [
    "# Shim do hx — gerado pelo hx setup (ADR-0046). Edite à vontade: o hx só acrescenta.",
    "# As chaves ficam em shim.env (0600), nunca aqui.",
    "[upstream]",
    `base_url    = "http://127.0.0.1:${CLIPROXY_PORT}/v1"`,
    `api_key_env = "${UPSTREAM_KEY_ENV}"`,
    "",
    "[server]",
    `port = ${SHIM_PORT}`,
    'host = "127.0.0.1"',
    "",
  ].join("\n");
}

function shellWord(s: string): string {
  return /^[A-Za-z0-9_./:@%+=-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`;
}

export function shimUnitText(hx: readonly string[], hxHome: string, paths: ShimPaths): string {
  return [
    "# Shim do hx — gerado pelo hx setup (ADR-0046).",
    "[Unit]",
    "Description=Shim do hx (Anthropic e OpenAI na frente, CLIProxy atrás)",
    `Wants=${CLIPROXY_UNIT}`,
    `After=${CLIPROXY_UNIT}`,
    "",
    "[Service]",
    `Environment=HX_HOME=${hxHome}`,
    `EnvironmentFile=-${paths.env}`,
    `ExecStart=${[...hx, "shim", "serve"].map(shellWord).join(" ")}`,
    "Restart=always",
    "RestartSec=3",
    "",
    "[Install]",
    "WantedBy=default.target",
    "",
  ].join("\n");
}

function newKey(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return `hx-${Buffer.from(bytes).toString("hex")}`;
}

/**
 * A chave do CLIProxy: a primeira candidata que abre o `/v1/models` dele. Candidatas: a recém-
 * criada pelo setup, a do `shim.env`, `$CLIPROXY_KEY` e `$HX_PROXY_KEY` (quando o hx falava direto
 * com o proxy, era esta). Nenhuma funciona: a recém-criada, se houver (é a do config que o hx
 * acabou de escrever; o proxy só não subiu ainda), senão "" (o setup pergunta).
 */
export async function findUpstreamKey(
  deps: ProxyDeps,
  paths: ShimPaths,
  fresh?: string,
): Promise<string> {
  const candidates = [
    fresh ?? "",
    envFileValue(paths.env, UPSTREAM_KEY_ENV),
    deps.env[UPSTREAM_KEY_ENV] ?? "",
    deps.env.HX_PROXY_KEY ?? "",
  ];
  for (const key of candidates) if (await proxyKeyWorks(deps, key)) return key;
  return fresh ?? "";
}

/** A chave que o hx usa no shim: a do `shim.env`, senão uma nova. */
export function harnessKey(paths: ShimPaths, randomKey: () => string = newKey): string {
  return envFileValue(paths.env, "HX_PROXY_KEY") || randomKey();
}

/** Liga um provedor extra do shim (`[nvidia]` ou `[openrouter]`) e guarda a chave dele. */
export function enableExtraProvider(
  paths: ShimPaths,
  provider: "nvidia" | "openrouter",
  key: string,
): void {
  const text = existsSync(paths.config) ? readFileSync(paths.config, "utf8") : shimConfigText();
  writeFileSync(paths.config, setKey(text, provider, "enabled", "true"));
  upsertEnvFile(paths.env, provider === "nvidia" ? "NVIDIA_API_KEY" : "OPENROUTER_API_KEY", key);
}

async function shimUp(deps: ProxyDeps, key: string): Promise<boolean> {
  return (await deps.probe(`${shimBaseUrl()}/models`, key)) === 200;
}

/**
 * Sem systemd: sobe `hx shim serve` solto do hx e sem janela, com o mesmo ambiente da unit
 * (`HX_HOME` e as chaves do `shim.env`) e o log em `$HX_HOME/logs/shim.log`, e espera o shim
 * responder com a chave do hx.
 */
export async function startShimBackground(
  deps: ProxyDeps,
  paths: ShimPaths,
  opts: { hx: readonly string[]; hxHome: string },
  waitMs = 15_000,
): Promise<StepResult> {
  if (!deps.spawnDetached)
    return { ok: false, message: "este hx não sabe subir o shim em segundo plano" };
  const key = envFileValue(paths.env, "HX_PROXY_KEY");
  if (!key)
    return { ok: false, message: `sem a chave do shim em ${paths.env} (rode \`hx setup\`)` };
  if (await shimUp(deps, key)) return { ok: true, message: `shim respondendo em ${shimBaseUrl()}` };
  const log = join(opts.hxHome, "logs", "shim.log");
  const err = deps.spawnDetached([...opts.hx, "shim", "serve"], {
    log,
    cwd: opts.hxHome,
    env: { ...envFileVars(paths.env), HX_HOME: opts.hxHome },
    detached: true,
  });
  if (err) return { ok: false, message: `não consegui subir o shim: ${err}` };
  for (let t = 0; t <= waitMs; t += 500) {
    if (await shimUp(deps, key))
      return {
        ok: true,
        message: `shim de pé em segundo plano em ${shimBaseUrl()} (log em ${log})`,
      };
    await deps.sleep(500);
  }
  return { ok: false, message: `o shim subiu mas não responde em ${shimBaseUrl()} (veja ${log})` };
}

export interface ShimEnsureResult {
  ok: boolean;
  lines: string[];
  /** A chave do hx no shim (vai para o `.env` do projeto como `$HX_PROXY_KEY`). */
  key: string;
}

/**
 * Deixa o shim configurado e de pé: `shim.toml` (se faltar), as chaves no `shim.env`, a unit
 * `hx-shim.service` (com systemd) e o serviço respondendo em `/openai/v1` com a chave do hx.
 */
export async function ensureShim(
  deps: ProxyDeps,
  paths: ShimPaths,
  opts: { hx: readonly string[]; hxHome: string; upstreamKey: string },
): Promise<ShimEnsureResult> {
  const lines: string[] = [];
  mkdirSync(paths.stateDir, { recursive: true });
  if (!existsSync(paths.config)) {
    writeFileSync(paths.config, shimConfigText());
    lines.push(`✓ config do shim criado em ${paths.config}`);
  } else lines.push(`✓ config do shim mantido (${paths.config})`);
  const key = harnessKey(paths, deps.randomKey);
  upsertEnvFile(paths.env, "HX_PROXY_KEY", key);
  if (opts.upstreamKey) upsertEnvFile(paths.env, UPSTREAM_KEY_ENV, opts.upstreamKey);
  lines.push(`✓ chaves do shim em ${paths.env} (0600)`);
  if (!(await hasSystemd(deps))) {
    // Sem systemd: o hx sobe o shim sozinho (e de novo, sob demanda, a cada run: endpoint-start.ts).
    if (await shimUp(deps, key)) lines.push(`✓ shim respondendo em ${shimBaseUrl()}`);
    else if (!deps.spawnDetached)
      lines.push("⚠ sem systemd de usuário: suba o shim você mesmo (hx shim serve)");
    else {
      const r = await startShimBackground(deps, paths, opts);
      lines.push(`${r.ok ? "✓" : "✗"} ${r.message}`);
      return { ok: r.ok, lines, key };
    }
    return { ok: true, lines, key };
  }
  const legacy = (await systemctl(deps, "is-active", LEGACY_SHIM_UNIT)).stdout.trim();
  if (legacy === "active") {
    lines.push(
      `✗ o shim antigo (${LEGACY_SHIM_UNIT}, anthropic-shim) ocupa a porta ${SHIM_PORT}: desligue-o com \`systemctl --user disable --now ${LEGACY_SHIM_UNIT}\` (e tire-o do stack) e rode \`hx proxy up\``,
    );
    return { ok: false, lines, key };
  }
  mkdirSync(join(paths.unit, ".."), { recursive: true });
  writeFileSync(paths.unit, shimUnitText(opts.hx, opts.hxHome, paths));
  await systemctl(deps, "daemon-reload");
  const start = await systemctl(deps, "enable", SHIM_UNIT);
  if (start.code !== 0) {
    lines.push(`✗ não consegui habilitar ${SHIM_UNIT}: ${start.stderr.trim()}`);
    return { ok: false, lines, key };
  }
  // restart (não start): as chaves do shim.env só entram num processo novo.
  await systemctl(deps, "restart", SHIM_UNIT);
  for (let t = 0; t <= 15_000; t += 500) {
    if (await shimUp(deps, key)) {
      lines.push(`✓ shim de pé em ${shimBaseUrl()}`);
      return { ok: true, lines, key };
    }
    await deps.sleep(500);
  }
  lines.push(`✗ ${SHIM_UNIT} subiu mas não responde em ${shimBaseUrl()} (hx proxy logs)`);
  return { ok: false, lines, key };
}

/** Linhas do shim no `hx proxy status`. */
export async function shimStatusLines(deps: ProxyDeps, paths: ShimPaths): Promise<string[]> {
  const unit = (await hasSystemd(deps))
    ? (await systemctl(deps, "is-active", SHIM_UNIT)).stdout.trim() || "desconhecido"
    : "sem systemd";
  const key = envFileValue(paths.env, "HX_PROXY_KEY");
  const up = key ? await shimUp(deps, key) : false;
  const lines = [
    `shim:      ${SHIM_UNIT} ${unit} · ${shimBaseUrl()} ${up ? "✓ respondendo" : "✗ sem resposta"}`,
    `           config ${existsSync(paths.config) ? paths.config : "ausente (hx setup)"}`,
  ];
  if (
    unit !== "sem systemd" &&
    (await systemctl(deps, "is-active", LEGACY_SHIM_UNIT)).stdout.trim() === "active"
  )
    lines.push(
      `⚠ o shim antigo (${LEGACY_SHIM_UNIT}, anthropic-shim) está ativo na ${SHIM_PORT}: para migrar, \`systemctl --user disable --now ${LEGACY_SHIM_UNIT}\` e \`hx proxy install\``,
    );
  return lines;
}
