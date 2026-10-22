// Backend local isolado via `ai-jail`. Diferente do container/SSH, `root` continua
// sendo caminho no host: cada operação abre um processo separado dentro do jail.
import { lookup } from "node:dns/promises";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
} from "node:fs";
import { type Socket, connect, createServer, isIP } from "node:net";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve, sep } from "node:path";
import { spawnAsOomVictim } from "../kernel/resources.ts";
import { aiJailCommand, aiJailPath } from "./ai-jail-bin.ts";
import { type Operations, type RunResult, abortedResult, awaitProc, killGroup } from "./local.ts";
import { findSecretPaths } from "./secrets.ts";
import { listEntriesCmd, parseEntries, shQuote } from "./ssh.ts";

export interface JailCapabilities {
  readPaths: string[];
  writePaths: string[];
  mounts: string[];
  envAllowlist: string[];
  /** Allowlist de domínio (SPEC-0013 Q38): hostnames exatos, só HTTPS (443). Vazio = sem rede. */
  network?: string[];
  /**
   * O shell do worker pode rodar `git`: o projeto inteiro entra SÓ-LEITURA (menos segredos e a
   * config do repositório), pois `git diff`/`status` precisam da árvore toda — senão todo
   * arquivo fora de `readPaths` apareceria como apagado. O escopo de leitura do shell passa a
   * ser o projeto; `readPaths` segue valendo nas ferramentas de arquivo do worker.
   */
  git?: boolean;
}

/**
 * O `ai-jail` está disponível — no PATH deste processo ou em `$HX_HOME/bin` (pré-condição de
 * todo worker, F31)?
 */
export function jailAvailable(): boolean {
  // PATH explícito: o `Bun.which` sem opções usa o PATH de quando o processo subiu, e o spawn
  // do jail usa o `process.env.PATH` de agora.
  return aiJailCommand(process.env.PATH ?? "") !== null;
}

/**
 * Versão do ai-jail validada com o hx (flags, máscaras e a postura de rede/credencial medidas
 * nesta versão). Os padrões mudam entre versões — na 2.x o README lista agent-state
 * (credencial do harness montada rw) e egress filtrado para registries como ligados por
 * padrão —, e o modo orquestrador chama o jail sem essas flags explícitas: outra versão
 * pode mudar rede e credenciais das ferramentas em silêncio. Por isso é aviso.
 */
export const VALIDATED_AI_JAIL = "1.21.0";

/** `ai-jail 1.21.0` / `ai-jail v2.6.4` → `1.21.0` / `2.6.4`; outra coisa → null. */
export function parseAiJailVersion(out: string): string | null {
  return /ai-jail\s+v?(\d+\.\d+\.\d+)/.exec(out)?.[1] ?? null;
}

/** Versão do `ai-jail` (PATH ou `$HX_HOME/bin`, `--version`), ou null se ausente/ilegível. */
export function aiJailVersion(path: string = process.env.PATH ?? ""): string | null {
  const bin = aiJailPath(path);
  if (!bin) return null;
  try {
    const r = Bun.spawnSync([bin, "--version"], {
      stdout: "pipe",
      stderr: "pipe",
      windowsHide: true,
    });
    return parseAiJailVersion(`${r.stdout.toString()}${r.stderr.toString()}`);
  } catch {
    return null;
  }
}

export interface JailVersionStatus {
  version: string | null;
  validated: boolean;
  warning?: string;
}

export function jailVersionStatus(version: string | null): JailVersionStatus {
  if (version === VALIDATED_AI_JAIL) return { version, validated: true };
  return {
    version,
    validated: false,
    warning: `ai-jail ${version ?? "de versão desconhecida"} difere da validada ${VALIDATED_AI_JAIL}: os padrões de rede e credencial mudam entre versões (na 2.x, agent-state e egress para registries vêm ligados); valide antes de usar ou instale a ${VALIDATED_AI_JAIL}`,
  };
}

/** Mensagem única de "jail indisponível", com as duas saídas que o operador tem. */
export const JAIL_UNAVAILABLE =
  "jail indisponível (instale o ai-jail — https://github.com/akitaonrails/ai-jail — ou declare `jail = false` no worker em workers.toml (.hx/ ou .ai/), permitido só a workers sem run_command: as ferramentas de arquivo passam a rodar sem imposição de kernel, só com a política em código)";

/** Gateway de rede de uma execução: diretório (mapeado no jail) e socket unix dentro dele. */
export interface JailGateway {
  dir: string;
  sock: string;
}

export interface JailNetOptions {
  /** Chamado a cada conexão negada pelo gateway (vira o evento `network_denied`). */
  onDenied?: (denial: NetworkDenial) => void;
  /** Injeção de resolver/dial (testes). */
  deps?: Partial<GatewayDeps>;
}

function mountPath(root: string, path: string): string {
  const prefix = path.split("*")[0]?.replace(/\/$/, "") || ".";
  return resolve(root, prefix);
}

// ---------------------------------------------------------------------------
// SPEC-0013 Q31 — git em worktree dentro do jail (ADR-0014, ADR-0009 adendo 2026-10-03).
//
// O `.git` de um worktree é um ARQUIVO (`gitdir: <principal>/.git/worktrees/<nome>`): sem o
// repositório principal montado, todo comando git sai 128. `git rev-parse --git-common-dir`
// (rodado no host, fora do jail) diz onde ele está. Como o `.git` comum contém o que o git
// EXECUTA no host (`hooks/`, `config` com `core.fsmonitor`/`core.sshCommand`...), ele nunca é
// montado inteiro com escrita: cada entrada vai só-leitura, e só ganha escrita o que
// `add`/`commit` gravam de fato. O ai-jail 1.21 ignora `--map`/`--rw-map` sob `--lockdown`
// (e descarta rw-map aninhado em map ro), então: o orquestrador usa este plano por entrada;
// o worker em lockdown usa `--worktree` do próprio ai-jail, que monta tudo só-leitura.
// ---------------------------------------------------------------------------

export interface GitMountPlan {
  /** A raiz é um worktree vinculado cujo `.git` comum fica fora dela. */
  linked: boolean;
  /** Caminhos montados só-leitura (`--map`): cada entrada do `.git` comum, exceto as rw. */
  ro: string[];
  /** Caminhos montados com escrita (`--rw-map`): o que `git add`/`commit` gravam. */
  rw: string[];
}

const NO_GIT: GitMountPlan = { linked: false, ro: [], rw: [] };

/** `objects` (blobs/árvores/commits novos) e `refs/heads` + `logs` (a branch e o reflog);
 *  o gitdir do próprio worktree (`index`, `HEAD`, `COMMIT_EDITMSG`, locks) entra à parte. */
const COMMON_RW = ["objects", "logs", join("refs", "heads")];

function expandReadOnly(dir: string, rw: string[], skip: Set<string>, ro: string[]): void {
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (skip.has(path) || rw.includes(path)) continue;
    // Ancestral de um caminho rw: expande (um map ro ancestral faria o ai-jail descartar o rw).
    if (rw.some((r) => r.startsWith(path + sep))) expandReadOnly(path, rw, skip, ro);
    else ro.push(path);
  }
}

/** Plano de montagem do git para `root`. Falha fechada: qualquer dúvida → plano vazio
 *  (o git dentro do jail responde 128 e o chamador — ex.: `changedFiles` — trata como
 *  indisponível). */
export function gitMountPlan(root: string): GitMountPlan {
  try {
    const env = { ...process.env };
    for (const k of ["GIT_DIR", "GIT_WORK_TREE", "GIT_COMMON_DIR", "GIT_INDEX_FILE"]) delete env[k];
    const p = Bun.spawnSync(
      ["git", "-C", root, "rev-parse", "--path-format=absolute", "--git-common-dir", "--git-dir"],
      { stdout: "pipe", stderr: "ignore", env, timeout: 5000, windowsHide: true },
    );
    if (p.exitCode !== 0) return NO_GIT;
    const [commonRaw, gitdirRaw] = p.stdout.toString().trim().split("\n");
    if (!commonRaw || !gitdirRaw) return NO_GIT;
    const common = realpathSync(commonRaw);
    const gitdir = realpathSync(gitdirRaw);
    const top = realpathSync(root);
    // `.git` dentro da raiz (repo comum): já montado junto com ela.
    if (common === top || common.startsWith(top + sep)) return NO_GIT;
    // Só worktree vinculado: `<comum>/worktrees/<nome>`.
    const worktrees = join(common, "worktrees");
    if (dirname(gitdir) !== worktrees) return NO_GIT;

    const rw = [...COMMON_RW.map((r) => join(common, r)).filter(existsSync), gitdir];
    // Metadados de OUTROS worktrees não são necessários: ficam fora do jail.
    const skip = new Set(
      readdirSync(worktrees)
        .filter((n) => n !== basename(gitdir))
        .map((n) => join(worktrees, n)),
    );
    const ro: string[] = [];
    expandReadOnly(common, rw, skip, ro);
    return { linked: true, ro, rw };
  } catch {
    return NO_GIT;
  }
}

// ---------------------------------------------------------------------------
// SPEC-0011 F31 / SPEC-0013 Q44 — jail por caminho para workers.
//
// O `--lockdown` do ai-jail 1.21 monta o projeto inteiro SÓ-LEITURA e DESCARTA `--map` e
// `--rw-map` (medido com `--dry-run -v`): um worker nunca escrevia nem em seus write_paths, e
// lia tudo (`.env` incluso). Fora do lockdown o ai-jail honra `--map`/`--rw-map`/`--mask` e
// só monta o que se pede, então o worker usa ESTE modo, com o resto do endurecimento explícito
// (`--no-network`, `--no-inherit-env`, sem GPU/docker/display/ssh/agent-state, seccomp,
// Landlock, rlimits, HOME neutro):
//   - leitura: só os `readPaths` (ro) e `writePaths` (rw) existem no jail; o resto some;
//   - escrita: só os `writePaths` (bind rw). Um `--rw-map` DENTRO de um `--map` ro é descartado
//     pelo ai-jail ("overlaps a read-only map destination"), então o ro é fatiado em irmãos
//     (`carve`) para nunca conter um rw. Os diretórios-pai que o bwrap sintetiza são tmpfs: uma
//     escrita na raiz "funciona" dentro do jail e NÃO chega ao host (provado em teste);
//   - segredos (`secrets.ts`) existentes dentro das áreas montadas são mascarados (`--mask`:
//     o arquivo vira vazio), inclusive o `.git` e os logs de run;
//   - o diretório de trabalho do processo é um scratch descartável (o ai-jail sempre monta o cwd
//     em escrita) e o HOME é vazio: o `~/.ai-jail` do operador (que manda montar o próprio
//     repositório do hx e o ~/.bun) não vale para workers.
// ---------------------------------------------------------------------------

export interface ScopedMounts {
  /** Montagens só-leitura (`--map`), já fatiadas para não conter nenhum rw. */
  ro: string[];
  /** Montagens com escrita (`--rw-map`). */
  rw: string[];
  /** Segredos a mascarar (`--mask`). */
  mask: string[];
}

function within(path: string, dir: string): boolean {
  return path === dir || path.startsWith(dir + sep);
}

/** Descarta o que já está dentro de outro caminho da lista (e duplicatas). */
function outermost(paths: string[]): string[] {
  const unique = [...new Set(paths)];
  return unique.filter((p) => !unique.some((o) => o !== p && within(p, o)));
}

/** Entradas de `dir` que não contêm nem são um caminho de `rw` (recursivo nos ancestrais). */
function carve(dir: string, rw: string[], out: string[]): void {
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return;
  }
  for (const entry of entries) {
    const path = join(dir, entry);
    if (rw.includes(path)) continue;
    if (rw.some((w) => within(w, path))) carve(path, rw, out);
    else out.push(path);
  }
}

/**
 * Caminho montável SEM sair da raiz: um symlink cujo destino real fica fora dela é descartado
 * (um `--map` o resolveria e exporia o alvo). Inexistente passa: o ai-jail o ignora com aviso.
 */
function mountable(rootReal: string, path: string): boolean {
  try {
    if (!lstatSync(path).isSymbolicLink()) return true;
    return within(realpathSync(path), rootReal);
  } catch {
    return true;
  }
}

/**
 * Plano de montagem do worker: função de `root`, dos caminhos efetivos e do disco (listagem
 * para fatiar e varredura de segredos). Sem acesso ao disco (raiz inexistente) devolve os
 * caminhos pedidos, sem fatiar nem máscaras — o ai-jail ignora o que não existe.
 */
export function scopedMountPlan(
  root: string,
  caps: Pick<JailCapabilities, "readPaths" | "writePaths" | "git">,
  git: GitMountPlan = NO_GIT,
): ScopedMounts {
  const rootAbs = resolve(root);
  let rootReal = rootAbs;
  try {
    rootReal = realpathSync(rootAbs);
  } catch {
    // raiz inexistente: segue só com o texto dos caminhos
  }
  const keep = (p: string) => mountable(rootReal, p);
  const rw = outermost(caps.writePaths.map((p) => mountPath(rootAbs, p))).filter(keep);
  const wanted = caps.git ? [rootAbs] : caps.readPaths.map((p) => mountPath(rootAbs, p));
  // ro: nada que o rw já cubra; o que contém um rw é fatiado em irmãos.
  const ro: string[] = [];
  for (const dir of outermost(wanted).filter(keep)) {
    if (rw.some((w) => within(dir, w))) continue;
    if (rw.some((w) => within(w, dir))) carve(dir, rw, ro);
    else ro.push(dir);
  }
  // Os segredos se procuram só na árvore do projeto (não em objects/ do repositório principal).
  const mask = findSecretPaths([...ro, ...rw], { keepGit: caps.git === true });
  if (caps.git && git.linked) {
    // o repositório principal de um worktree vinculado: tudo só-leitura, menos a config
    for (const p of [...git.ro, ...git.rw]) if (!basename(p).startsWith("config")) ro.push(p);
  }
  return { ro: [...new Set(ro)], rw, mask };
}

/** Endurecimento explícito do jail do worker: o que o `--lockdown` impunha sem descartar os mounts. */
const HARDEN_FLAGS = [
  "--no-network",
  "--no-inherit-env",
  "--no-mise",
  "--no-gpu",
  "--no-docker",
  "--no-display",
  "--no-tailscale",
  "--no-ssh",
  "--no-browser",
  "--no-agent-state",
  "--private-home",
  "--seccomp",
  "--landlock",
  "--rlimits",
  // o que o `--lockdown` escondia de /sys (identificação de hardware e interfaces de rede)
  "--mask",
  "/sys/module",
  "--mask",
  "/sys/devices/virtual/dmi",
  "--mask",
  "/sys/class/net",
];

/** Diretório de trabalho e HOME descartáveis de uma execução do worker. */
interface Scratch {
  cwd: string;
  home: string;
  cleanup(): void;
}

function makeScratch(): Scratch {
  const base = mkdtempSync(join(tmpdir(), "hx-jail-"));
  const cwd = join(base, "cwd");
  const home = join(base, "home");
  mkdirSync(cwd);
  mkdirSync(home);
  return { cwd, home, cleanup: () => rmSync(base, { recursive: true, force: true }) };
}

export class JailOperations implements Operations {
  readonly root: string;
  private readonly timeoutS: number;
  private readonly capabilities?: JailCapabilities;
  private readonly net?: JailNetOptions;
  private git?: GitMountPlan;
  /** ADR-0038: só o setup das dependências (comando do config, rodado pelo harness) tem rede. */
  private openNetwork = false;

  constructor(root: string, timeoutS = 30, capabilities?: JailCapabilities, net?: JailNetOptions) {
    this.root = root;
    this.timeoutS = timeoutS;
    this.capabilities = capabilities;
    this.net = net;
  }

  forWorker(capabilities: JailCapabilities, net?: JailNetOptions): JailOperations {
    // Valida e normaliza a allowlist já aqui: falha fechado antes de qualquer execução.
    const network = parseNetworkAllowlist(capabilities.network ?? []);
    const worker = new JailOperations(
      this.root,
      this.timeoutS,
      { ...capabilities, network },
      net ?? this.net,
    );
    worker.git = this.git;
    return worker;
  }

  /**
   * ADR-0038: cópia no modo do orquestrador com `--network` (o ai-jail 1.21 não tem meio-termo
   * para gerenciadores de pacote, que não falam SOCKS). Só o setup das dependências usa: comando
   * fixo do `[setup]`, rodado pelo harness; agentes, portões e workers seguem sem rede.
   */
  withNetwork(): JailOperations {
    if (this.capabilities) throw new Error("withNetwork: só no modo do orquestrador (sem worker)");
    const net = new JailOperations(this.root, this.timeoutS);
    net.openNetwork = true;
    return net;
  }

  /** Plano de montagem do git, descoberto uma vez por instância (a raiz não muda). */
  private gitPlan(): GitMountPlan {
    this.git ??= gitMountPlan(this.root);
    return this.git;
  }

  // --- Construção de comando: pura, pública, testável sem ai-jail. ---

  // argv do processo local (`ai-jail -- sh -c <cmd>`). `gateway` (só `run()` com
  // allowlist de rede) mapeia o socket do gateway e exporta o proxy SOCKS5 — o jail
  // continua sem rede (`--no-network` em HARDEN_FLAGS; não-lockdown, A18): a única saída
  // é esse socket unix.
  jailArgv(shellCommand: string, gateway?: JailGateway): string[] {
    let command = shellCommand;
    // `--no-save-config`: sem isso o ai-jail grava `.ai-jail` na raiz montada — arquivo que
    // aparece como não rastreado e entraria num `git add -A` do agente (Q31).
    // PATH primeiro ("ai-jail"); sem ele, a cópia do `hx setup --sandbox` pelo caminho absoluto.
    const args = [aiJailCommand() ?? "ai-jail", "--no-save-config"];
    const git = this.gitPlan();
    if (this.capabilities) {
      // Jail por caminho (ver `scopedMountPlan`): o lockdown do ai-jail descarta --map/--rw-map.
      args.push(...HARDEN_FLAGS);
      if (gateway) {
        assertSafeGatewayPath(gateway.dir);
        assertSafeGatewayPath(gateway.sock);
        args.push("--map", gateway.dir);
        // `--env NAME=VALUE` é descartado pelo ai-jail 1.21 no lockdown (verificado:
        // nem `--inherit-env` passa variáveis); o proxy vai no próprio comando.
        const proxy = shQuote(`socks5h://localhost${gateway.sock}`);
        command = `export ALL_PROXY=${proxy} all_proxy=${proxy}; ${command}`;
      }
      const plan = scopedMountPlan(this.root, this.capabilities, git);
      for (const path of plan.ro) args.push("--map", path);
      for (const path of plan.rw) args.push("--rw-map", path);
      for (const mount of this.capabilities.mounts) args.push("--map", mount);
      for (const path of plan.mask) args.push("--mask", path);
      for (const name of this.capabilities.envAllowlist) args.push("--env", name);
    } else {
      // Sem rede também no modo do orquestrador (run_command de todo perfil e portões): sem a
      // flag explícita o `~/.ai-jail` do operador (`network = true`) vencia. A internet de um
      // perfil com `network: open` é `web_fetch`/`web_search`, no processo do hx e registrada.
      // Exceção única (ADR-0038): a cópia de `withNetwork()`, do setup das dependências.
      args.push(this.openNetwork ? "--network" : "--no-network");
      for (const path of git.ro) args.push("--map", path);
      for (const path of git.rw) args.push("--rw-map", path);
    }
    return [...args, "--", "sh", "-c", command];
  }

  // cwd do processo `ai-jail`: o jail monta o diretório em que é chamado, então
  // precisa ser o root — senão, com --root ≠ cwd do hx, o projeto fica fora dele.
  spawnCwd(): string {
    return this.root;
  }

  // O comando exato que `run()` roda dentro do jail.
  runJailedCmd(command: string): string {
    // Worker sem nenhum read/write path: a raiz nem existe no jail (só se monta o que se pede).
    // O comando segue no scratch em vez de morrer num `cd` — ele só enxerga o que foi concedido.
    if (this.capabilities) return `cd ${shQuote(this.root)} 2>/dev/null; ${command}`;
    return `cd ${shQuote(this.root)} && ${command}`;
  }

  // Ambiente do processo `ai-jail`. Com capacidades de worker, o pai só repassa
  // PATH/HOME (para localizar e configurar o próprio ai-jail) e a allowlist —
  // defesa em profundidade além de `--no-inherit-env` (SPEC-0011 F31).
  // `home`: HOME neutro do worker (o ai-jail lê `~/.ai-jail` do HOME e montaria o que o operador
  // configurou para si — o repositório do hx e o ~/.bun).
  spawnEnv(home?: string): Record<string, string | undefined> {
    if (!this.capabilities) return process.env;
    const env: Record<string, string | undefined> = {};
    for (const name of ["PATH", "HOME", ...this.capabilities.envAllowlist]) {
      if (process.env[name] !== undefined) env[name] = process.env[name];
    }
    if (home !== undefined) env.HOME = home;
    return env;
  }

  /**
   * Diretórios `dir/**` de escrita precisam existir no host para virar bind rw; um que falta
   * seria sintetizado como tmpfs pelo bwrap e a escrita "funcionaria" sem chegar ao disco.
   * Só cria se o ancestral existente mais próximo está dentro da raiz real (sem symlink para fora).
   */
  private ensureWriteDirs(): void {
    if (!this.capabilities) return;
    let rootReal: string;
    try {
      rootReal = realpathSync(this.root);
    } catch {
      return;
    }
    for (const pattern of this.capabilities.writePaths) {
      if (!pattern.endsWith("/**")) continue;
      const dir = mountPath(this.root, pattern);
      let probe = dir;
      while (!existsSync(probe) && dirname(probe) !== probe) probe = dirname(probe);
      try {
        if (within(realpathSync(probe), rootReal)) mkdirSync(dir, { recursive: true });
      } catch {
        // sem permissão ou caminho estranho: o ai-jail ignora a montagem ausente
      }
    }
  }

  /** cwd, ambiente e limpeza de UMA execução: scratch descartável no modo worker. */
  private launch(): { cwd: string; env: Record<string, string | undefined>; cleanup(): void } {
    if (!this.capabilities) {
      return { cwd: this.spawnCwd(), env: this.spawnEnv(), cleanup: () => undefined };
    }
    this.ensureWriteDirs();
    const scratch = makeScratch();
    return { cwd: scratch.cwd, env: this.spawnEnv(scratch.home), cleanup: scratch.cleanup };
  }

  // O comando exato que `writeText()` roda dentro do jail.
  writeJailedCmd(path: string): string {
    const parent = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : ".";
    return `mkdir -p ${shQuote(parent)} && cat > ${shQuote(path)}`;
  }

  protected jailSync(command: string, input?: string): RunResult {
    const launch = this.launch();
    let argv: string[];
    try {
      argv = this.jailArgv(command);
    } catch (e) {
      launch.cleanup();
      // plano de montagem recusado (ex.: varredura de segredos estourou): falha fechado, com o motivo
      return {
        exitCode: -1,
        stdout: "",
        stderr: e instanceof Error ? e.message : String(e),
        timedOut: false,
      };
    }
    try {
      const p = spawnAsOomVictim(() =>
        Bun.spawnSync(argv, {
          stdin: input === undefined ? "ignore" : new TextEncoder().encode(input),
          stdout: "pipe",
          stderr: "pipe",
          timeout: this.timeoutS * 1000,
          killSignal: "SIGKILL",
          env: launch.env,
          cwd: launch.cwd,
          windowsHide: true,
        }),
      );
      if (p.exitedDueToTimeout) {
        return {
          exitCode: -1,
          stdout: "",
          stderr: `timeout de ${this.timeoutS}s excedido`,
          timedOut: true,
        };
      }
      return {
        exitCode: p.exitCode,
        stdout: Buffer.from(p.stdout).toString(),
        stderr: Buffer.from(p.stderr).toString(),
        timedOut: false,
      };
    } catch (e) {
      return {
        exitCode: -1,
        stdout: "",
        stderr: `ai-jail não encontrado no PATH local: ${String(e)}`,
        timedOut: false,
      };
    } finally {
      launch.cleanup();
    }
  }

  readText(path: string): string {
    const r = this.jailSync(`cat ${shQuote(path)}`);
    if (r.exitCode !== 0) throw new Error(r.stderr.trim() || `falha ao ler ${path} via ai-jail`);
    return r.stdout;
  }

  writeText(path: string, content: string): void {
    const r = this.jailSync(this.writeJailedCmd(path), content);
    if (r.exitCode !== 0)
      throw new Error(r.stderr.trim() || `falha ao escrever ${path} via ai-jail`);
  }

  exists(path: string): boolean {
    return this.jailSync(`test -e ${shQuote(path)}`).exitCode === 0;
  }

  isDir(path: string): boolean {
    return this.jailSync(`test -d ${shQuote(path)}`).exitCode === 0;
  }

  listEntries(path: string): [string, boolean][] {
    return parseEntries(this.jailSync(listEntriesCmd(path)).stdout);
  }

  async run(command: string, timeoutS: number, signal?: AbortSignal): Promise<RunResult> {
    if (signal?.aborted) return abortedResult();
    const hosts = this.capabilities?.network ?? [];
    if (hosts.length === 0) {
      return this.spawnJailed(() => this.jailArgv(this.runJailedCmd(command)), timeoutS, signal);
    }
    // Rede por allowlist (Q38): um gateway por execução, vivo só enquanto o jail roda.
    // Só `run()` recebe rede: as operações síncronas (`jailSync`) bloqueariam o event
    // loop em que o gateway roda, e `cat`/`test` não precisam dela.
    let dir: string | undefined;
    let gateway: NetGateway | undefined;
    try {
      // Fora do projeto: o diretório do socket não pode cair numa área mascarada nem sujar a árvore.
      dir = mkdtempSync(join(tmpdir(), "hx-net-"));
      gateway = await startNetGateway({
        path: join(dir, "s"),
        hosts,
        onDenied: this.net?.onDenied,
        deps: this.net?.deps,
      });
      const gw = { dir, sock: gateway.path };
      return await this.spawnJailed(
        () => this.jailArgv(this.runJailedCmd(command), gw),
        timeoutS,
        signal,
      );
    } catch (e) {
      return {
        exitCode: -1,
        stdout: "",
        stderr: `gateway de rede indisponível: ${String(e)}`,
        timedOut: false,
      };
    } finally {
      await gateway?.close();
      if (dir) rmSync(dir, { recursive: true, force: true });
    }
  }

  private async spawnJailed(
    argv: () => string[],
    timeoutS: number,
    signal?: AbortSignal,
  ): Promise<RunResult> {
    const launch = this.launch();
    try {
      // Q48: o jail e o que roda nele nascem vítimas preferidas do OOM, não o hx.
      const proc = spawnAsOomVictim(() =>
        Bun.spawn(argv(), {
          stdout: "pipe",
          stderr: "pipe",
          env: launch.env,
          cwd: launch.cwd,
          detached: true,
          windowsHide: true,
        }),
      );
      return await awaitProc(proc, timeoutS, () => killGroup(proc), signal);
    } finally {
      launch.cleanup();
    }
  }
}

// ---------------------------------------------------------------------------
// SPEC-0013 Q38 — rede por allowlist de domínio.
//
// `ai-jail` 1.21 só oferece `--no-network` (netns vazio) ou `--network` irrestrito;
// `--allow-tcp-port` está desativado e, no lockdown, o Landlock nega até TCP em
// loopback. A ponte é um gateway SOCKS5 no HOST, escutando num socket unix (que
// atravessa o netns). O jail segue sem rede; o cliente (curl via ALL_PROXY
// `socks5h://localhost/<socket>`) pede CONNECT por nome e o gateway só aceita:
//   - comando CONNECT, endereço por NOME (literal de IP é recusado);
//   - host na allowlist, comparação exata (sem subdomínio/curinga), porta 443;
//   - todos os endereços resolvidos públicos (anti-rebinding/SSRF), e a conexão
//     vai ao IP já validado — nunca re-resolve.
// Risco residual: túnel TLS opaco (SNI/Host não inspecionados; domain fronting em
// CDN compartilhada) e exfiltração por qualquer host permitido (ex.: github.com).
// ---------------------------------------------------------------------------

export interface NetworkDenial {
  host: string;
  port: number;
  reason:
    | "host_not_allowed"
    | "port_not_allowed"
    | "address_type_not_supported"
    | "command_not_supported"
    | "private_address";
}

export interface GatewayDeps {
  resolve(host: string): Promise<string[]>;
  /** `ip` já validado como público; deve conectar nele, sem nova resolução. */
  dial(ip: string, port: number): Socket;
}

export interface GatewayOptions {
  /** Caminho do socket unix (≤ 100 bytes). */
  path: string;
  hosts: string[];
  onDenied?: (denial: NetworkDenial) => void;
  deps?: Partial<GatewayDeps>;
}

export interface NetGateway {
  path: string;
  close(): Promise<void>;
}

const GATEWAY_PORT = 443;
const MAX_SOCK_PATH = 100; // sun_path tem 108 bytes
const MAX_HANDSHAKE = 600; // saudação (≤ 257) + pedido (≤ 262)
const MAX_CONNECTIONS = 64;
const HANDSHAKE_TIMEOUT_MS = 10_000;
const DIAL_TIMEOUT_MS = 10_000;
const IDLE_TIMEOUT_MS = 300_000;

const HOST_LABEL = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;

/** Valida e normaliza a allowlist: hostnames exatos (≥ 2 rótulos), minúsculos, sem ponto final. */
export function parseNetworkAllowlist(entries: string[]): string[] {
  const hosts: string[] = [];
  for (const raw of entries) {
    if (raw.startsWith("loopback:")) {
      throw new Error(
        `rede solicitada (network=${raw}), mas ai-jail só suporta --network irrestrito; entradas loopback não são representáveis (use hosts exatos)`,
      );
    }
    const host = raw.toLowerCase().replace(/\.$/, "");
    const labels = host.split(".");
    const valid =
      host.length <= 253 &&
      labels.length >= 2 &&
      isIP(host) === 0 &&
      labels.every((l) => HOST_LABEL.test(l)) &&
      !/^[0-9]+$/.test(labels[labels.length - 1] ?? "");
    if (!valid) {
      throw new Error(
        `rede inválida na allowlist: '${raw}' (esperado hostname exato, ex.: registry.npmjs.org; sem esquema, porta, curinga ou IP)`,
      );
    }
    if (!hosts.includes(host)) hosts.push(host);
  }
  return hosts;
}

function isPublicV4(ip: string): boolean {
  const [a = 0, b = 0, c = 0] = ip.split(".").map(Number);
  if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
  if (a === 100 && b >= 64 && b <= 127) return false; // CGNAT
  if (a === 169 && b === 254) return false; // link-local / metadata
  if (a === 172 && b >= 16 && b <= 31) return false;
  if (a === 192 && b === 168) return false;
  if (a === 192 && b === 0 && c === 0) return false;
  if (a === 198 && (b === 18 || b === 19)) return false;
  return true;
}

function expandV6(ip: string): number[] | null {
  let text = ip.toLowerCase();
  const zone = text.indexOf("%");
  if (zone >= 0) text = text.slice(0, zone);
  const v4 = text.match(/(\d+\.\d+\.\d+\.\d+)$/);
  if (v4?.[1]) {
    const [p0 = 0, p1 = 0, p2 = 0, p3 = 0] = v4[1].split(".").map(Number);
    const hi = ((p0 << 8) | p1).toString(16);
    const lo = ((p2 << 8) | p3).toString(16);
    text = `${text.slice(0, -v4[1].length)}${hi}:${lo}`;
  }
  const halves = text.split("::");
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(":") : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const fill = halves.length === 2 ? 8 - head.length - tail.length : 0;
  if (fill < 0 || (halves.length === 1 && head.length !== 8)) return null;
  const groups = [...head, ...Array<string>(fill).fill("0"), ...tail].map((g) =>
    Number.parseInt(g, 16),
  );
  return groups.length === 8 && groups.every((g) => Number.isInteger(g) && g >= 0 && g <= 0xffff)
    ? groups
    : null;
}

/** Só endereços de unicast global; tudo que dá acesso a rede interna é recusado. */
export function isPublicAddress(ip: string): boolean {
  const kind = isIP(ip);
  if (kind === 4) return isPublicV4(ip);
  if (kind !== 6) return false;
  const g = expandV6(ip);
  if (!g) return false;
  // ::ffff:a.b.c.d (IPv4-mapeado): vale a regra do IPv4 embutido.
  if (g.slice(0, 5).every((x) => x === 0) && g[5] === 0xffff) {
    const hi = g[6] ?? 0;
    const lo = g[7] ?? 0;
    return isPublicV4(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`);
  }
  const first = g[0] ?? 0;
  if (first < 0x2000 || first > 0x3fff) return false; // fora de 2000::/3
  if (first === 0x2002) return false; // 6to4 embute IPv4 arbitrário
  if (first === 0x2001 && (g[1] === 0x0db8 || g[1] === 0)) return false; // documentação, Teredo
  return true;
}

function assertSafeGatewayPath(path: string): void {
  // Entra numa URL de proxy e numa flag do ai-jail: sem espaço, %, ?, # etc.
  if (!/^\/[A-Za-z0-9_./-]+$/.test(path) || path.includes("..")) {
    throw new Error(`caminho do gateway de rede não suportado (use [A-Za-z0-9_./-]): ${path}`);
  }
}

const defaultDeps: GatewayDeps = {
  resolve: async (host) => (await lookup(host, { all: true })).map((a) => a.address),
  dial: (ip, port) => connect({ host: ip, port }),
};

function printable(text: string): string {
  return text.replace(/[^\x21-\x7e]/g, "?").slice(0, 253);
}

/** Sobe o gateway SOCKS5 num socket unix. Cada conexão do cliente é validada e depois só repassa bytes. */
export async function startNetGateway(opts: GatewayOptions): Promise<NetGateway> {
  if (Buffer.byteLength(opts.path) > MAX_SOCK_PATH) {
    throw new Error(`caminho do socket do gateway excede ${MAX_SOCK_PATH} bytes: ${opts.path}`);
  }
  const hosts = new Set(parseNetworkAllowlist(opts.hosts));
  const deps: GatewayDeps = { ...defaultDeps, ...opts.deps };
  const live = new Set<Socket>();

  const track = (s: Socket): void => {
    live.add(s);
    s.once("close", () => live.delete(s));
  };

  const handle = (client: Socket): void => {
    track(client);
    client.on("error", () => client.destroy());
    client.setTimeout(HANDSHAKE_TIMEOUT_MS, () => client.destroy());
    let buf: Buffer = Buffer.alloc(0);
    let stage: "greeting" | "request" = "greeting";

    const reply = (rep: number, end: boolean): void => {
      const msg = Buffer.from([5, rep, 0, 1, 0, 0, 0, 0, 0, 0]);
      if (end) client.end(msg);
      else client.write(msg);
    };
    const deny = (rep: number, host: string, port: number, reason: NetworkDenial["reason"]) => {
      try {
        opts.onDenied?.({ host: printable(host), port, reason });
      } catch {
        // observador com defeito não pode afrouxar a negação
      }
      reply(rep, true);
    };

    const request = async (
      cmd: number,
      atyp: number,
      host: string,
      port: number,
      rest: Buffer,
    ): Promise<void> => {
      if (cmd !== 1) return deny(7, host, port, "command_not_supported");
      if (atyp !== 3) return deny(8, host, port, "address_type_not_supported");
      const name = host.toLowerCase().replace(/\.$/, "");
      if (!hosts.has(name)) return deny(2, host, port, "host_not_allowed");
      if (port !== GATEWAY_PORT) return deny(2, name, port, "port_not_allowed");
      let addrs: string[];
      try {
        addrs = await deps.resolve(name);
      } catch {
        return reply(4, true);
      }
      const ip = addrs[0];
      if (ip === undefined) return reply(4, true);
      if (!addrs.every(isPublicAddress)) return deny(2, name, port, "private_address");
      if (client.destroyed) return;
      const up = deps.dial(ip, port);
      track(up);
      up.on("error", () => {
        if (up.connecting) reply(5, true);
        up.destroy();
        client.destroy();
      });
      up.setTimeout(DIAL_TIMEOUT_MS, () => {
        if (up.connecting) reply(4, true);
        up.destroy();
      });
      up.once("connect", () => {
        up.setTimeout(IDLE_TIMEOUT_MS, () => up.destroy());
        client.setTimeout(IDLE_TIMEOUT_MS, () => client.destroy());
        reply(0, false);
        if (rest.length > 0) up.write(rest);
        client.pipe(up);
        up.pipe(client);
        client.once("close", () => up.destroy());
        up.once("close", () => client.destroy());
      });
    };

    const onData = (chunk: Buffer): void => {
      buf = Buffer.concat([buf, chunk]);
      if (buf.length > MAX_HANDSHAKE) return void client.destroy();
      if (stage === "greeting") {
        if (buf.length < 2) return;
        if (buf[0] !== 5) return void client.destroy();
        const n = buf[1] ?? 0;
        if (buf.length < 2 + n) return;
        const offered = buf.subarray(2, 2 + n);
        buf = buf.subarray(2 + n);
        if (!offered.includes(0)) return void client.end(Buffer.from([5, 0xff]));
        client.write(Buffer.from([5, 0]));
        stage = "request";
      }
      if (buf.length < 4) return;
      if (buf[0] !== 5) return void client.destroy();
      const cmd = buf[1] ?? 0;
      const atyp = buf[3] ?? 0;
      let addrLen: number;
      let hostOffset = 4;
      if (atyp === 1) addrLen = 4;
      else if (atyp === 4) addrLen = 16;
      else if (atyp === 3) {
        if (buf.length < 5) return;
        addrLen = buf[4] ?? 0;
        hostOffset = 5;
      } else return void deny(8, "", 0, "address_type_not_supported");
      const total = hostOffset + addrLen + 2;
      if (buf.length < total) return;
      const raw = buf.subarray(hostOffset, hostOffset + addrLen);
      const host =
        atyp === 3
          ? raw.toString("latin1")
          : atyp === 1
            ? [...raw].join(".")
            : Array.from({ length: 8 }, (_, i) => raw.readUInt16BE(i * 2).toString(16)).join(":");
      const port = buf.readUInt16BE(hostOffset + addrLen);
      const rest = Buffer.from(buf.subarray(total));
      client.off("data", onData);
      client.pause();
      client.setTimeout(0);
      void request(cmd, atyp, host, port, rest).catch(() => client.destroy());
    };
    client.on("data", onData);
  };

  const server = createServer(handle);
  server.maxConnections = MAX_CONNECTIONS;
  await new Promise<void>((res, rej) => {
    server.once("error", rej);
    server.listen(opts.path, () => res());
  });
  chmodSync(opts.path, 0o600);
  return {
    path: opts.path,
    close: () =>
      new Promise<void>((res) => {
        for (const s of live) s.destroy();
        server.close(() => res());
      }),
  };
}
