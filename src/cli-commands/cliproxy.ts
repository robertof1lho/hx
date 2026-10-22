// decisão: ADR-0045 (o hx setup gerencia o CLIProxy)
// O CLIProxy do operador, gerenciado pelo hx: acha ou instala o binário — o que vem embutido no
// executável do hx (scripts/build.mjs → src/_cliproxy-bin.ts) ou, sem ele (código-fonte, alvo fora
// da matriz), o release baixado com o SHA-256 fixado aqui —, escreve o `config.yaml` e a unit systemd só quando faltam, faz o login OAuth do provedor
// (para a unit, roda `-<provedor>-login -no-browser` na pasta do proxy, sobe a unit — a mesma
// sequência do `stack login`) e diz quais provedores estão conectados pelos NOMES dos arquivos
// do auth-dir. Nunca lê o conteúdo dos tokens nem reescreve um config que já existe.
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** Versão do CLIProxyAPI que o hx instala (atualizar junto com `CLIPROXY_SHA256`). */
export const CLIPROXY_VERSION = "8.0.17";

/**
 * SHA-256 de cada asset da `CLIPROXY_VERSION`, conferidos contra o `checksums.txt` do release em
 * 2026-10-19. Fixados no código: o `checksums.txt` vem do mesmo lugar que o binário.
 */
export const CLIPROXY_SHA256: Record<string, string> = {
  linux_amd64: "b121a58ee643a7a76b1bf3f757bef75a99660d17fe5afe089bf8a5c1afcd90d3",
  linux_aarch64: "b90e3ad0868cc45624dd0a259a1ebcc23ea7c7ba87426656bafeb4bd738dd7f4",
  darwin_amd64: "540148a4f01ee297dcb5c6c99df8dc9be68c011ead4ff0751dc8c41b5485ad80",
  darwin_aarch64: "d4952068c413060e3a8c082cc616fee707c701a01bebec59c45903bce402be9d",
  windows_amd64: "fbac0be6fd4ac72e0df91c5fd9eac39246d0d8e356d1d624b2603bdf5859dea0",
};

/** Arquivo do release para um sufixo: Windows vem em `.zip` com `cli-proxy-api.exe`. */
export function cliproxyAsset(
  suffix: string,
  version = CLIPROXY_VERSION,
): { file: string; zip: boolean; exe: string } {
  const zip = suffix.startsWith("windows_");
  return {
    file: `CLIProxyAPI_${version}_${suffix}.${zip ? "zip" : "tar.gz"}`,
    zip,
    exe: zip ? "cli-proxy-api.exe" : "cli-proxy-api",
  };
}

/** O CLIProxy que o build embutiu no executável do hx (ausente no código-fonte). */
export interface EmbeddedCliproxy {
  version: string;
  read(): Promise<Uint8Array>;
  /** O `LICENSE` (MIT) do CLIProxy, que vai junto do binário instalado. */
  license(): Promise<Uint8Array | null>;
}

export async function embeddedCliproxy(): Promise<EmbeddedCliproxy | null> {
  try {
    // @ts-ignore - arquivo gerado em build (scripts/build.mjs); ausente no código-fonte
    const m = await import("../_cliproxy-bin.ts");
    const e = m.CLIPROXY_BIN as { path: string; license: string; version: string } | undefined;
    if (!e) return null;
    return {
      version: e.version,
      read: async () => await Bun.file(e.path).bytes(),
      license: async () => (e.license ? await Bun.file(e.license).bytes() : null),
    };
  } catch {
    return null; // código-fonte, ou build com HX_BUILD_NO_CLIPROXY=1
  }
}

export const CLIPROXY_PORT = 8317;
export const CLIPROXY_UNIT = "cliproxy.service";
/** Variável da chave do proxy no `.env` do projeto (a mesma do template do `hx init`). */
export const PROXY_KEY_ENV = "HX_PROXY_KEY";

export type ProviderId = "openai" | "claude" | "gemini";

export interface Provider {
  id: ProviderId;
  label: string;
  /** Flag de login do `cli-proxy-api`, sem o hífen. */
  login: string;
  /** Prefixo dos arquivos de credencial no auth-dir (`<prefixo>-<email>.json`). */
  auth: string;
  /**
   * Porta em `localhost` para onde o navegador volta no fim do OAuth (padrão do CLIProxy, registrada
   * no provedor: não se troca). Numa sessão SSH, é a que o túnel precisa levar.
   */
  callbackPort: number;
  /** Login sem retorno ao localhost (código de dispositivo), preferido numa sessão SSH. */
  deviceLogin?: string;
}

/** Ordem do menu do `hx setup`. Gemini entra pelo Antigravity: o 8.0.17 não tem login do Gemini CLI. */
export const PROVIDERS: readonly Provider[] = [
  // Portas de retorno do CLIProxy (sdk/auth/codex.go, sdk/auth/claude.go,
  // internal/auth/antigravity/constants.go).
  {
    id: "openai",
    label: "OpenAI",
    login: "codex-login",
    auth: "codex",
    callbackPort: 1455,
    deviceLogin: "codex-device-login",
  },
  {
    id: "claude",
    label: "Claude (Anthropic)",
    login: "claude-login",
    auth: "claude",
    callbackPort: 54545,
  },
  {
    id: "gemini",
    label: "Gemini",
    login: "antigravity-login",
    auth: "antigravity",
    callbackPort: 51121,
  },
];

/** Sessão SSH: o navegador está em outra máquina e não alcança o `localhost` desta. */
export function sshSession(env: Record<string, string | undefined>): {
  host: string;
  port: string;
  user: string;
} | null {
  const conn = env.SSH_CONNECTION?.trim().split(/\s+/);
  if (!conn && !env.SSH_TTY && !env.SSH_CLIENT) return null;
  return {
    host: conn?.[2] || "<este-servidor>",
    port: conn?.[3] || "22",
    user: env.USER || env.LOGNAME || "<usuário>",
  };
}

/** Como fazer o login daqui: o comando do CLIProxy e as instruções (título + corpo) antes dele. */
export function loginPlan(
  provider: Provider,
  env: Record<string, string | undefined>,
): { flag: string; title: string; lines: string[] } {
  const ssh = sshSession(env);
  if (!ssh)
    return {
      flag: provider.login,
      title: `Login ${provider.label}`,
      lines: ["Abra no navegador o link que aparecer abaixo e autorize a conta."],
    };
  if (provider.deviceLogin)
    return {
      flag: provider.deviceLogin,
      title: `Login ${provider.label} por código (sessão SSH)`,
      lines: ["Abra o link que aparecer abaixo em qualquer navegador e digite o código mostrado."],
    };
  const p = provider.callbackPort;
  const portFlag = ssh.port === "22" ? "" : ` -p ${ssh.port}`;
  return {
    flag: provider.login,
    title: `Login ${provider.label} numa sessão SSH`,
    lines: [
      `O navegador do seu computador precisa alcançar a porta ${p} desta máquina.`,
      "1. No SEU computador, num outro terminal, abra o túnel e deixe-o aberto:",
      `     ssh -N -L ${p}:localhost:${p}${portFlag} ${ssh.user}@${ssh.host}`,
      "2. Abra no navegador desse computador o link que aparecer abaixo e autorize a conta.",
      "3. Depois do login, feche o túnel (Ctrl+C).",
    ],
  };
}

const ALIASES: Record<string, ProviderId> = {
  openai: "openai",
  codex: "openai",
  chatgpt: "openai",
  claude: "claude",
  anthropic: "claude",
  gemini: "gemini",
  google: "gemini",
  antigravity: "gemini",
};

export function providerOf(name: string): Provider | null {
  const id = ALIASES[name.trim().toLowerCase()];
  return PROVIDERS.find((p) => p.id === id) ?? null;
}

export interface ProxyDeps {
  env: Record<string, string | undefined>;
  /** Pasta pessoal (`os.homedir()`). */
  homeDir: string;
  platform: NodeJS.Platform;
  arch: string;
  /** Busca HTTP (injetada nos testes; nada vai à rede neles). */
  fetch: (url: string) => Promise<Response>;
  /** Comando curto com a saída capturada. */
  run: (cmd: string[]) => Promise<{ code: number; stdout: string; stderr: string }>;
  /**
   * Comando no terminal da pessoa (o login imprime o link do OAuth); devolve o código de saída.
   * Com `filter`, o stdin segue herdado e cada linha de stdout/stderr passa por ele (null = some).
   */
  interactive: (
    cmd: string[],
    cwd: string,
    opts?: { filter?: (line: string) => string | null },
  ) => Promise<number>;
  /** `GET url` (com `Bearer key` quando dada): status HTTP, ou null sem resposta. */
  probe: (url: string, key?: string) => Promise<number | null>;
  sleep: (ms: number) => Promise<void>;
  /** Chave nova do proxy; padrão 32 bytes aleatórios em hex. */
  randomKey?: () => string;
  /** O CLIProxy embutido no hx; ausente ou null = baixar o release. */
  embedded?: () => Promise<EmbeddedCliproxy | null>;
  /**
   * Sobe um processo em segundo plano, sem janela de console, com stdout/stderr anexados a `log`;
   * devolve null quando subiu ou o erro em texto. Ausente = o hx não sobe nada sozinho (só avisa).
   */
  spawnDetached?: (cmd: string[], opts: DetachedOptions) => string | null;
}

export interface DetachedOptions {
  /** Arquivo de log (criado com a pasta; o processo só acrescenta). */
  log: string;
  cwd?: string;
  /** Variáveis somadas ao ambiente do hx. */
  env?: Record<string, string>;
  /** Solto do hx (sessão/grupo próprio): sobrevive ao fim do processo que o subiu. */
  detached: boolean;
  /** `cmd.exe /s /c "<cmd>"` precisa da linha sem o escape de aspas do MSVCRT. */
  windowsVerbatimArguments?: boolean;
}

export interface ProxyPaths {
  dir: string;
  bin: string;
  config: string;
  unit: string;
  authDir: string;
}

function expandHome(p: string, homeDir: string): string {
  return p === "~" ? homeDir : p.startsWith("~/") ? join(homeDir, p.slice(2)) : p;
}

/**
 * `auth-dir` do config (v8 em `oauth:` ou o legado no topo), lido só nessa linha; o resto do
 * arquivo (chaves, upstreams) nunca é interpretado. Padrão `~/.cli-proxy-api`.
 */
export function authDirFromConfig(text: string | null, homeDir: string): string {
  const m = text ? /^\s*auth-dir:\s*["']?([^"'\n#]+?)["']?\s*(#.*)?$/m.exec(text) : null;
  return expandHome(m?.[1]?.trim() || "~/.cli-proxy-api", homeDir);
}

export function proxyPaths(
  deps: Pick<ProxyDeps, "env" | "homeDir"> & { platform?: NodeJS.Platform },
): ProxyPaths {
  const dir = expandHome(
    deps.env.CLIPROXY_DIR || join(deps.homeDir, ".local", "bin", "cliproxy"),
    deps.homeDir,
  );
  const config = join(dir, "config.yaml");
  const text = existsSync(config) ? readFileSync(config, "utf8") : null;
  return {
    dir,
    bin: join(dir, deps.platform === "win32" ? "cli-proxy-api.exe" : "cli-proxy-api"),
    config,
    unit: join(deps.homeDir, ".config", "systemd", "user", CLIPROXY_UNIT),
    authDir: authDirFromConfig(text, deps.homeDir),
  };
}

/** Sufixo do asset (`linux_amd64`…) desta máquina, ou null sem build publicado. */
export function assetSuffix(platform: NodeJS.Platform, arch: string): string | null {
  const os =
    platform === "linux"
      ? "linux"
      : platform === "darwin"
        ? "darwin"
        : platform === "win32"
          ? "windows"
          : null;
  const cpu = arch === "x64" ? "amd64" : arch === "arm64" ? "aarch64" : null;
  return os && cpu ? `${os}_${cpu}` : null;
}

export function cliproxyUrl(suffix: string, version = CLIPROXY_VERSION): string {
  return `https://github.com/router-for-me/CLIProxyAPI/releases/download/v${version}/${cliproxyAsset(suffix, version).file}`;
}

/** Grava o executável na pasta do proxy (temporário + rename: nunca um binário pela metade). */
async function placeBinary(paths: ProxyPaths, bytes: Uint8Array | Blob): Promise<void> {
  mkdirSync(paths.dir, { recursive: true });
  const tmp = `${paths.bin}.tmp-${process.pid}`;
  await Bun.write(tmp, bytes);
  chmodSync(tmp, 0o755);
  renameSync(tmp, paths.bin);
}

export type StepResult = { ok: true; message: string } | { ok: false; message: string };

/**
 * Instala `cli-proxy-api` na pasta do proxy (0755): o embutido no hx, quando é da versão fixada;
 * senão baixa o release e confere o SHA-256. O `LICENSE` (MIT) vai junto como `LICENSE.cliproxy`.
 */
export async function installCliproxy(deps: ProxyDeps, paths: ProxyPaths): Promise<StepResult> {
  const embedded = deps.embedded ? await deps.embedded() : null;
  if (embedded && embedded.version === CLIPROXY_VERSION) {
    try {
      await placeBinary(paths, await embedded.read());
      const license = await embedded.license();
      if (license) writeFileSync(join(paths.dir, "LICENSE.cliproxy"), license);
      return {
        ok: true,
        message: `CLIProxy ${CLIPROXY_VERSION} (embutido no hx) instalado em ${paths.bin}`,
      };
    } catch (e) {
      return {
        ok: false,
        message: `não consegui gravar o CLIProxy em ${paths.bin}: ${e instanceof Error ? e.message : String(e)}`,
      };
    }
  }
  const suffix = assetSuffix(deps.platform, deps.arch);
  const expected = suffix ? CLIPROXY_SHA256[suffix] : undefined;
  if (!suffix || !expected)
    return {
      ok: false,
      message: `o CLIProxy não tem build para ${deps.platform}/${deps.arch}: instale-o à mão em ${paths.dir} (https://github.com/router-for-me/CLIProxyAPI/releases)`,
    };
  const url = cliproxyUrl(suffix);
  let work: string | null = null;
  try {
    let response: Response;
    try {
      response = await deps.fetch(url);
    } catch (e) {
      throw new Error(`falha ao baixar ${url}: ${e instanceof Error ? e.message : String(e)}`);
    }
    if (!response.ok) throw new Error(`falha ao baixar ${url}: HTTP ${response.status}`);
    const tarball = new Uint8Array(await response.arrayBuffer());
    const got = new Bun.CryptoHasher("sha256").update(tarball).digest("hex");
    if (got !== expected)
      throw new Error(
        `checksum do CLIProxy não confere (esperado ${expected}, veio ${got}): nada instalado`,
      );
    work = mkdtempSync(join(tmpdir(), "hx-cliproxy-"));
    const asset = cliproxyAsset(suffix);
    const archive = join(work, asset.file);
    await Bun.write(archive, tarball);
    // .zip: o `tar` do Windows (bsdtar) abre; fora dele, o `unzip`.
    let x = await deps.run(
      asset.zip
        ? ["tar", "-xf", archive, "-C", work, asset.exe]
        : ["tar", "-xzf", archive, "-C", work, asset.exe],
    );
    if (asset.zip && x.code !== 0)
      x = await deps.run(["unzip", "-o", archive, asset.exe, "-d", work]);
    const extracted = join(work, asset.exe);
    if (x.code !== 0 || !existsSync(extracted))
      throw new Error(`não consegui extrair o ${asset.exe}: ${x.stderr.trim()}`);
    await placeBinary(paths, Bun.file(extracted));
    return {
      ok: true,
      message: `CLIProxy ${CLIPROXY_VERSION} baixado e instalado em ${paths.bin}`,
    };
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : String(e) };
  } finally {
    if (work) rmSync(work, { recursive: true, force: true });
  }
}

/** Config mínimo do formato v8: só localhost, uma chave, o auth-dir padrão. */
export function proxyConfigText(key: string): string {
  return [
    "# CLIProxy — gerado pelo hx setup (ADR-0045). Edite à vontade: o hx não reescreve este arquivo.",
    "config-version: 8",
    "server:",
    '  host: "127.0.0.1"',
    `  port: ${CLIPROXY_PORT}`,
    "access:",
    "  api-keys:",
    `    - "${key}"`,
    "oauth:",
    '  auth-dir: "~/.cli-proxy-api"',
    "",
  ].join("\n");
}

export function unitText(paths: ProxyPaths): string {
  return [
    "# CLIProxy — gerado pelo hx setup (ADR-0045).",
    "[Unit]",
    "Description=CLIProxyAPI (endpoint de LLM do hx)",
    "After=network-online.target",
    "",
    "[Service]",
    `WorkingDirectory=${paths.dir}`,
    `ExecStart=${paths.bin} -config ${paths.config}`,
    "Restart=always",
    "RestartSec=5",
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

/** systemd de usuário disponível (Linux com sessão de usuário). */
export async function hasSystemd(deps: ProxyDeps): Promise<boolean> {
  if (deps.platform !== "linux") return false;
  try {
    return (await deps.run(["systemctl", "--user", "show-environment"])).code === 0;
  } catch {
    return false;
  }
}

export function healthUrl(): string {
  return `http://127.0.0.1:${CLIPROXY_PORT}/v1/models`;
}

/** O proxy responde? 200 ou 401 (pediu chave) = de pé. */
export async function proxyUp(deps: ProxyDeps): Promise<boolean> {
  const s = await deps.probe(healthUrl());
  return s === 200 || s === 401;
}

async function waitUp(deps: ProxyDeps, ms = 15_000): Promise<boolean> {
  for (let t = 0; t <= ms; t += 500) {
    if (await proxyUp(deps)) return true;
    await deps.sleep(500);
  }
  return false;
}

/** `$HX_HOME/logs`: onde ficam os logs do que o hx sobe em segundo plano. */
export function hxLogsDir(deps: Pick<ProxyDeps, "env" | "homeDir">): string {
  return join(deps.env.HX_HOME || join(deps.homeDir, ".hx"), "logs");
}

/**
 * Sem systemd: sobe o CLIProxy solto do hx e sem janela (`<bin> -config <config>`, na pasta dele,
 * como a unit), com o log em `$HX_HOME/logs/cliproxy.log`, e espera ele responder.
 */
export async function startProxyBackground(
  deps: ProxyDeps,
  paths: ProxyPaths,
  waitMs = 15_000,
): Promise<StepResult> {
  if (!deps.spawnDetached)
    return { ok: false, message: "este hx não sabe subir o CLIProxy em segundo plano" };
  if (!existsSync(paths.bin))
    return { ok: false, message: `CLIProxy ausente em ${paths.bin} (rode \`hx proxy install\`)` };
  const log = join(hxLogsDir(deps), "cliproxy.log");
  const err = deps.spawnDetached([paths.bin, "-config", paths.config], {
    log,
    cwd: paths.dir,
    detached: true,
  });
  if (err) return { ok: false, message: `não consegui subir o CLIProxy (${paths.bin}): ${err}` };
  if (!(await waitUp(deps, waitMs)))
    return {
      ok: false,
      message: `o CLIProxy subiu mas não responde em ${healthUrl()} (veja ${log})`,
    };
  return {
    ok: true,
    message: `CLIProxy de pé em segundo plano em 127.0.0.1:${CLIPROXY_PORT} (log em ${log})`,
  };
}

export async function systemctl(
  deps: ProxyDeps,
  ...args: string[]
): Promise<{ code: number; stdout: string; stderr: string }> {
  return deps.run(["systemctl", "--user", ...args]);
}

export interface EnsureResult {
  ok: boolean;
  /** O que foi feito, em pt-BR, uma linha por passo. */
  lines: string[];
  /** Chave nova escrita no config (só quando o hx criou o config agora). */
  key?: string;
  /** O hx consegue parar e subir o proxy (systemd de usuário). */
  managed: boolean;
}

/**
 * Deixa o CLIProxy instalado, configurado e de pé: instala o binário, escreve o config e a unit
 * que faltarem e sobe o serviço. O que já existe fica como está.
 */
export async function ensureProxy(deps: ProxyDeps, paths: ProxyPaths): Promise<EnsureResult> {
  const lines: string[] = [];
  let key: string | undefined;
  if (existsSync(paths.bin)) lines.push(`✓ CLIProxy encontrado em ${paths.bin}`);
  else {
    const r = await installCliproxy(deps, paths);
    if (!r.ok) return { ok: false, lines: [...lines, `✗ ${r.message}`], managed: false };
    lines.push(`✓ ${r.message}`);
  }
  if (existsSync(paths.config)) lines.push(`✓ config do proxy mantido (${paths.config})`);
  else {
    key = (deps.randomKey ?? newKey)();
    mkdirSync(paths.dir, { recursive: true });
    writeFileSync(paths.config, proxyConfigText(key), { mode: 0o600 });
    lines.push(`✓ config do proxy criado em ${paths.config} (só localhost, chave nova)`);
  }
  const managed = await hasSystemd(deps);
  if (!managed) {
    // Sem systemd (Windows, macOS, Linux sem sessão de usuário): o hx sobe o proxy sozinho.
    if (await proxyUp(deps)) lines.push("✓ proxy respondendo em 127.0.0.1:8317");
    else if (!deps.spawnDetached)
      lines.push(
        `⚠ sem systemd de usuário: suba o proxy você mesmo (cd ${paths.dir} && ./cli-proxy-api -config config.yaml)`,
      );
    else {
      const r = await startProxyBackground(deps, paths);
      if (!r.ok)
        return { ok: false, lines: [...lines, `✗ ${r.message}`], ...(key ? { key } : {}), managed };
      lines.push(`✓ ${r.message}`);
    }
    return { ok: true, lines, ...(key ? { key } : {}), managed };
  }
  if (!existsSync(paths.unit)) {
    mkdirSync(join(paths.unit, ".."), { recursive: true });
    writeFileSync(paths.unit, unitText(paths));
    await systemctl(deps, "daemon-reload");
    lines.push(`✓ serviço ${CLIPROXY_UNIT} criado`);
  }
  const start = await systemctl(deps, "enable", "--now", CLIPROXY_UNIT);
  if (start.code !== 0)
    return {
      ok: false,
      lines: [...lines, `✗ não consegui subir ${CLIPROXY_UNIT}: ${start.stderr.trim()}`],
      ...(key ? { key } : {}),
      managed,
    };
  // Config criado agora com o serviço já rodando (unit do operador): reinicia para ler a chave.
  if (key) await systemctl(deps, "restart", CLIPROXY_UNIT);
  if (!(await waitUp(deps)))
    return {
      ok: false,
      lines: [
        ...lines,
        `✗ ${CLIPROXY_UNIT} subiu mas não responde em ${healthUrl()} (hx proxy logs)`,
      ],
      ...(key ? { key } : {}),
      managed,
    };
  lines.push("✓ proxy de pé em 127.0.0.1:8317");
  return { ok: true, lines, ...(key ? { key } : {}), managed };
}

/** Provedores com credencial no auth-dir, pelos nomes dos arquivos (o conteúdo nunca é lido). */
export function connectedProviders(authDir: string): Record<ProviderId, number> {
  const count: Record<ProviderId, number> = { openai: 0, claude: 0, gemini: 0 };
  let names: string[] = [];
  try {
    names = readdirSync(authDir).filter((n) => n.endsWith(".json"));
  } catch {
    return count;
  }
  for (const p of PROVIDERS) count[p.id] = names.filter((n) => n.startsWith(`${p.auth}-`)).length;
  return count;
}

/**
 * Login OAuth do provedor: para a unit (se houver systemd), roda o login com `-no-browser` no
 * terminal da pessoa — o CLIProxy imprime o link — e sobe a unit de novo, mesmo se o login falhar.
 */
export async function loginProvider(
  deps: ProxyDeps,
  paths: ProxyPaths,
  provider: Provider,
  opts: {
    managed: boolean;
    out: (line: string) => void;
    /** O quadro de instruções da TUI; ausente = linhas comuns. */
    note?: (title: string, lines: readonly string[]) => void;
    /** Solta o terminal para o login (depois das instruções) e o retoma no fim. */
    pause?: () => void | Promise<void>;
    resume?: () => void;
  },
): Promise<StepResult> {
  if (!existsSync(paths.bin))
    return { ok: false, message: `CLIProxy não encontrado em ${paths.bin} (hx proxy install)` };
  const plan = loginPlan(provider, deps.env);
  if (opts.note) opts.note(plan.title, plan.lines);
  else {
    opts.out(`\n→ ${plan.title}`);
    for (const l of plan.lines) opts.out(`  ${l}`);
  }
  await opts.pause?.();
  if (opts.managed) await systemctl(deps, "stop", CLIPROXY_UNIT);
  let code: number;
  try {
    code = await deps.interactive(
      [paths.bin, "-config", paths.config, `-${plan.flag}`, "-no-browser"],
      paths.dir,
      { filter: loginOutputFilter() },
    );
  } finally {
    if (opts.managed) await systemctl(deps, "start", CLIPROXY_UNIT);
    opts.resume?.();
  }
  if (opts.managed && !(await waitUp(deps)))
    return { ok: false, message: `${CLIPROXY_UNIT} não voltou depois do login (hx proxy logs)` };
  if (code !== 0) return { ok: false, message: `login ${provider.label} saiu com código ${code}` };
  const n = connectedProviders(paths.authDir)[provider.id];
  return n > 0
    ? { ok: true, message: `${provider.label} conectado` }
    : {
        ok: false,
        message: `o login terminou mas não há credencial ${provider.auth}-*.json em ${paths.authDir}`,
      };
}

/**
 * Filtro da saída do `cli-proxy-api -<provedor>-login` (8.0.17, visto em 2026-10-19): some o banner
 * de versão, as linhas de log e o bloco "SSH tunnel may be required" — que ele imprime sempre, com
 * usuário e IP chutados; o hx mostra o túnel certo quando há SSH (`loginPlan`). O link vira uma
 * linha destacada. Linha desconhecida passa como está: um pedido do CLIProxy nunca fica escondido.
 */
export function loginOutputFilter(): (line: string) => string | null {
  let inBlock = false;
  return (raw) => {
    const line = raw.replace(/\r$/, "");
    const t = line.trim();
    if (/^={10,}$/.test(t)) {
      inBlock = !inBlock;
      return null;
    }
    if (inBlock) return null;
    if (!t) return null;
    if (/^CLIProxyAPI Version:/.test(t)) return null;
    if (/^\[\d{4}-\d\d-\d\d [\d:]+\]/.test(t)) return null;
    if (/^To authenticate from a remote machine/i.test(t)) return null;
    if (/^Visit the following URL/i.test(t)) return null;
    if (/^https?:\/\//.test(t)) return `  → ${t}\n`;
    return `  ${t}`;
  };
}

/** A chave abre o `/v1/models` do CLIProxy? */
export async function proxyKeyWorks(deps: ProxyDeps, key: string): Promise<boolean> {
  return key !== "" && (await deps.probe(healthUrl(), key)) === 200;
}

/**
 * `NOME=valor` num arquivo de ambiente: troca só a linha da variável ou acrescenta; grava com
 * 0600. O valor nunca é impresso.
 */
export function upsertEnvFile(path: string, name: string, value: string): void {
  const lines = existsSync(path) ? readFileSync(path, "utf8").split("\n") : [];
  if (lines.length && lines[lines.length - 1] === "") lines.pop();
  const re = new RegExp(`^\\s*(export\\s+)?${name}\\s*=`);
  const at = lines.findIndex((l) => re.test(l));
  if (at >= 0) lines[at] = `${name}=${value}`;
  else lines.push(`${name}=${value}`);
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, `${lines.join("\n")}\n`, { mode: 0o600 });
  chmodSync(path, 0o600);
}

/** Valor de `NOME=` num arquivo de ambiente do próprio hx, ou "". */
export function envFileValue(path: string, name: string): string {
  if (!existsSync(path)) return "";
  const re = new RegExp(`^\\s*(?:export\\s+)?${name}\\s*=(.*)$`);
  for (const line of readFileSync(path, "utf8").split(/\r?\n/)) {
    const m = re.exec(line);
    if (m) return (m[1] ?? "").trim();
  }
  return "";
}

/** Todas as variáveis `NOME=valor` de um arquivo de ambiente do próprio hx (sem comentários). */
export function envFileVars(path: string): Record<string, string> {
  const out: Record<string, string> = {};
  if (!existsSync(path)) return out;
  for (const line of readFileSync(path, "utf8").split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$/.exec(line);
    if (m?.[1]) out[m[1]] = (m[2] ?? "").trim();
  }
  return out;
}

/** Linhas do `hx proxy status`. */
export async function statusLines(deps: ProxyDeps, paths: ProxyPaths): Promise<string[]> {
  const lines: string[] = [];
  const managed = await hasSystemd(deps);
  const unit = managed
    ? (await systemctl(deps, "is-active", CLIPROXY_UNIT)).stdout.trim() || "desconhecido"
    : "sem systemd";
  const up = await proxyUp(deps);
  lines.push(`binário:   ${existsSync(paths.bin) ? paths.bin : "ausente (hx proxy install)"}`);
  lines.push(
    `config:    ${existsSync(paths.config) ? paths.config : "ausente (hx proxy install)"}`,
  );
  lines.push(`serviço:   ${CLIPROXY_UNIT} ${unit}`);
  lines.push(
    `endpoint:  ${healthUrl().replace(/\/models$/, "")} ${up ? "✓ respondendo" : "✗ sem resposta"}`,
  );
  const count = connectedProviders(paths.authDir);
  for (const p of PROVIDERS) {
    const n = count[p.id];
    lines.push(
      `${`${p.label}:`.padEnd(20)} ${n ? `✓ ${n} conta${n > 1 ? "s" : ""}` : `— sem login (hx proxy login ${p.id})`}`,
    );
  }
  return lines;
}
