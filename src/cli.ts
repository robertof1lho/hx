#!/usr/bin/env bun
import { existsSync } from "node:fs";
import { join } from "node:path";
import { authorizationsCommand } from "./cli-commands/authorizations.ts";
import { deliverAfterRun, fixCiCommand, issueSeed, prCommand } from "./cli-commands/github.ts";
import { initProject } from "./cli-commands/init.ts";
import { withInterruptTrap } from "./cli-commands/interrupt.ts";
import { statsCommand } from "./cli-commands/stats.ts";
import { showHarnessVersion, upgradeHarness } from "./cli-commands/upgrade.ts";
import {
  type Config,
  globalConfigDir,
  loadConfig,
  memoryActive,
  modelsWithoutFallback,
  parsePermissionMode,
} from "./config/index.ts";
import { loadDesignContract } from "./design/contract.ts";
import type { PrWriterInput } from "./github/pr-text.ts";
import { waitForDeclarativeHooks } from "./hooks/declarative.ts";
import { type ImageAttachment, loadImages } from "./kernel/images.ts";
import { PRICE_CATALOG_DATE, unpricedModels } from "./kernel/models.ts";
import {
  EXIT_RESOURCES,
  type ResourceGuard,
  cgroupProbe,
  govern,
  readPressure,
  runLockPath,
} from "./kernel/resources.ts";
import { SNAPSHOT_DIR, listCheckpoints, revertSnapshot } from "./kernel/snapshot.ts";
import { missingLspCommands } from "./lsp/client.ts";
import { runMcpServer } from "./mcp/server.ts";
import { resolveHookContract } from "./memory/client.ts";
import { buildOperations } from "./operations/factory.ts";
import { aiJailVersion, jailAvailable, jailVersionStatus } from "./operations/jail.ts";
// paridade: reference/harness/cli.py (subconjunto Fase 1 — sem TUI)
// hx init <dir> · hx run "<task>" [--ui] [--yolo --unsafe-yolo] · hx run --revert <id> [--dry-run] · hx resume <id> [--force]
// hx run "<task>" [--ui] [--plan] [--root .] [--budget-usd N] · hx upgrade v1.2.3 · hx version · hx check · hx doctor · hx wiki <cmd> · hx stats
// hx memory sessions [--json] · hx memory prune [--yes]
// hx run "<task>" [--permission-mode strict|auto] · hx authorizations [--run <id>] [--json]
// hx pause <runId> · hx continue <runId> · hx runs rm <runId> [--force] · hx runs rename <runId> "<nome>"
// hx observatorio [serve]
// hx projects rm <raiz> [--runs] [--force] · hx projects show <raiz>
import { selectShell } from "./operations/local.ts";
import { Orchestrator } from "./orchestrator/machine.ts";
import type { AgenticSummary } from "./orchestrator/types.ts";
import type { PermissionMode } from "./permissions/mode.ts";
import { missingEagerSkills } from "./skills/loader.ts";
import { runTui } from "./tui/run.ts";
import { runGates } from "./validation/gates.ts";
import { showVersion } from "./version.ts";
import { runWikiCommand } from "./wiki/command.ts";
import { loadDocs } from "./wiki/docs.ts";
import { loadWorkerPolicies, workersPolicyPath } from "./workers/config.ts";
import { assertRunId, isAgenticRunDir } from "./workflows/runner.ts";

/**
 * SPEC-0014 R3: erro não tratado (config inválido, `Orchestrator.create` que falha) sai com
 * uma linha no stderr e código ≠ 0 — nunca o stack trace cru. `HX_DEBUG=1` mostra o stack.
 */
function failLoud(error: unknown): never {
  const message = error instanceof Error ? error.message : String(error);
  const line = message.split("\n").find((l) => l.trim() !== "") ?? "erro desconhecido";
  process.stderr.write(`hx: ${line.trim()}\n`);
  if (process.env.HX_DEBUG && error instanceof Error && error.stack) {
    process.stderr.write(`${error.stack}\n`);
  }
  process.exit(1);
}
process.on("uncaughtException", failLoud);
process.on("unhandledRejection", failLoud);

const args = process.argv.slice(2);
const rootIndex = args.indexOf("--root");
const root = rootIndex >= 0 ? (args[rootIndex + 1] ?? ".") : ".";
const commandArgs =
  rootIndex >= 0 ? [...args.slice(0, rootIndex), ...args.slice(rootIndex + 2)] : args;
const [cmd, ...rest] = commandArgs;

const VALUE_FLAGS = new Set([
  "--version",
  "--budget-usd",
  "--spec",
  "--workflow",
  "--revert",
  "--permission-mode",
  "--run-id",
  "--image",
  "--to",
  "--issue",
  "--answers",
  "--mode",
  "--llm-url",
  "--llm-key-env",
  "--model",
  "--judge-model",
]);

function flag(name: string): string | undefined {
  const i = rest.indexOf(name);
  return i >= 0 ? rest[i + 1] : undefined;
}

/** Todos os valores de uma flag repetível (`--image a.png --image b.png`). */
function flagAll(name: string): string[] {
  const out: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const v = rest[i + 1];
    if (rest[i] === name && v !== undefined) {
      out.push(v);
      i += 1;
    }
  }
  return out;
}

/** Teto da espera pelo fechamento da sessão do ai-memory: memória lenta não segura a saída. */
const MEMORY_FLUSH_MS = 15_000;

/**
 * SPEC-0013 Q49: o `session-end`, o aceite do handoff e o registro da sessão saem depois do
 * `run_end`; sem esperar, o `process.exit` os cortava. Melhor esforço com teto.
 */
async function flushMemory(orch: Orchestrator): Promise<void> {
  // SPEC-0015 H1: hooks declarativos do fim do run (`run_end`) também não podem ser cortados.
  await waitForDeclarativeHooks(MEMORY_FLUSH_MS);
  const pending = orch.memoryExporter?.waitForPending();
  if (!pending) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    pending,
    new Promise<void>((done) => {
      timer = setTimeout(done, MEMORY_FLUSH_MS);
    }),
  ]);
  clearTimeout(timer);
}

/** Shell do backend local para o `hx doctor` (ADR-0027). */
function shellLine(): string {
  const sh = selectShell();
  return sh.kind === "cmd"
    ? `cmd.exe (${sh.path}); instale o Git for Windows para rodar os comandos por bash`
    : `${sh.kind} (${sh.path})`;
}

// primeiro argumento posicional, pulando flags E o valor das flags que têm valor.
function positional(): string | undefined {
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a === undefined) continue;
    if (a.startsWith("--")) {
      if (VALUE_FLAGS.has(a)) i += 1;
      continue;
    }
    return a;
  }
  return undefined;
}

// SPEC-0013 Q28: `--yolo` (desliga a allowlist de comandos) só com `--unsafe-yolo`
// explícito; o report do run grava `warnings: ["yolo"]`.
function yoloOrExit(): boolean {
  if (!rest.includes("--yolo")) return false;
  if (!rest.includes("--unsafe-yolo")) {
    console.error("--yolo desliga a allowlist de comandos; confirme com --unsafe-yolo");
    process.exit(2);
  }
  return true;
}

// SPEC-0013 Q55: `--permission-mode strict|auto` sobrepõe `[permissions].mode` neste run.
function permissionModeOrExit(): PermissionMode | undefined {
  if (!rest.includes("--permission-mode")) return undefined;
  try {
    return parsePermissionMode(flag("--permission-mode"));
  } catch {
    console.error("--permission-mode aceita strict ou auto");
    process.exit(2);
  }
}

// SPEC-0013 Q48: comandos pesados (run, resume, check, eval) passam pelo governo de recursos —
// trava de um por máquina e scope com teto. doctor, wiki, version e os demais não passam.
function governOrExit(cfg: Config, command: string): ResourceGuard {
  return governWithRelease(cfg, command).guard;
}

/** Como `governOrExit`, devolvendo também como soltar a trava antes do fim do processo. */
function governWithRelease(
  cfg: Config,
  command: string,
): { guard: ResourceGuard; release: () => void } {
  const governed = govern(cfg.resources, command, cfg.projectRoot);
  if (!governed.ok) {
    console.error(`hx: ${governed.message}`);
    process.exit(governed.exitCode);
  }
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    governed.release();
  };
  process.on("exit", release);
  return { guard: governed.guard, release };
}

// check/eval não têm diretório de run: a admissão e a falta de teto vão ao stderr.
function admitOrExit(guard: ResourceGuard): void {
  const admission = guard.admission();
  if (!admission.ok) {
    console.error(`hx: ${admission.message}`);
    process.exit(EXIT_RESOURCES);
  }
  if (!guard.report.cgroup) {
    console.error(`hx: sem teto de memória/CPU (${guard.report.reason})`);
  }
}

/** Comandos conhecidos; um token solto fora desta lista é erro de digitação (SPEC-0014 R4). */
const COMMANDS = [
  "init",
  "onboard",
  "version",
  "upgrade",
  "wiki",
  "eval",
  "stats",
  "memory",
  "authorizations",
  "mcp",
  "check",
  "doctor",
  "resume",
  "pause",
  "continue",
  "runs",
  "projects",
  "worktrees",
  "observatorio",
  "prices",
  "cc",
  "run",
  "pr",
  "fix-ci",
  "review",
  "checkpoints",
  "setup",
  "proxy",
  "shim",
  "help",
] as const;

/** Distância de edição (Levenshtein) — base da sugestão do comando mais próximo. */
function editDistance(a: string, b: string): number {
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      cur.push(Math.min((prev[j] ?? 0) + 1, (cur[j - 1] ?? 0) + 1, (prev[j - 1] ?? 0) + cost));
    }
    prev = cur;
  }
  return prev[b.length] ?? 0;
}

/** SPEC-0014 R4: o comando conhecido mais próximo de `typed` (só se for parecido o bastante). */
function closestCommand(typed: string): string | undefined {
  let best: { name: string; d: number } | undefined;
  for (const name of COMMANDS) {
    const d = editDistance(typed.toLowerCase(), name);
    if (!best || d < best.d) best = { name, d };
  }
  return best && best.d <= Math.max(2, Math.floor(typed.length / 2)) ? best.name : undefined;
}

/** SPEC-0014 R4: `--budget-usd` precisa ser número finito > 0; validado antes de qualquer efeito. */
function budgetUsdOrExit(): number | undefined {
  if (!rest.includes("--budget-usd")) return undefined;
  const raw = flag("--budget-usd");
  const value = raw === undefined || raw.trim() === "" ? Number.NaN : Number(raw);
  if (!Number.isFinite(value) || value <= 0) {
    console.error(`hx: --budget-usd espera um número > 0 (recebido: ${raw ?? "nada"})`);
    process.exit(2);
  }
  return value;
}

/**
 * ADR-0046 (emenda 2026-10-22): endpoint de LLM fora do ar antes do run/doctor → o hx sobe o
 * `[llm].start_cmd` ou, sem systemd, o shim e o CLIProxy que instalou (endpoint-start.ts).
 * `--offline` e `HX_NO_AUTOSTART=1` pulam; nunca falha o comando (o preflight diz o que faltou).
 */
async function endpointUp(cfg: Config): Promise<void> {
  if (rest.includes("--offline")) return;
  const { ensureEndpointUp } = await import("./cli-commands/endpoint-start.ts");
  const { realProxyDeps } = await import("./cli-commands/proxy.ts");
  const { selfCommand } = await import("./cli-commands/upgrade.ts");
  // A sonda leva a chave como as chamadas do run (só no Bearer; outro cabeçalho vai sem chave).
  const apiKey = cfg.llm.authHeader === "bearer" ? (process.env[cfg.llm.apiKeyEnv] ?? "") : "";
  await ensureEndpointUp(
    { ...cfg.llm, apiKey },
    {
      proxy: realProxyDeps(),
      hxHome: globalConfigDir(),
      hx: selfCommand(),
      err: (l) => console.error(l),
    },
  );
}

/** Desfecho do run → código de saída: recurso esgotado é 75 (tente de novo depois). */
function outcomeExit(outcome: string): number {
  if (outcome === "completed") return 0;
  return outcome === "halted_resources" ? EXIT_RESOURCES : 1;
}

/**
 * ADR-0037: `hx onboard` no diretório `dir`, no mesmo processo (comando, fim do `hx init` e `hx`
 * sem argumentos). Um orquestrador por run; a trava de recursos só no primeiro run, solta antes de
 * abrir o Claude Code (os runs que ele começa pelo `hx_start` precisam dela).
 */
async function runOnboard(
  dir: string,
  opts: import("./cli-commands/onboard.ts").OnboardOptions,
  asker?: import("./cli-commands/asker.ts").Asker,
): Promise<number> {
  const { onboardCommand } = await import("./cli-commands/onboard.ts");
  const setup = await import("./cli-commands/onboard-setup.ts");
  const cfg = await loadConfig(dir);
  let resources: { guard: ResourceGuard; release: () => void } | undefined;
  let last: Orchestrator | undefined;
  const orchestrator = async ({ echo }: { echo: boolean }): Promise<Orchestrator> => {
    resources ??= governWithRelease(cfg, "run");
    last = await Orchestrator.create(cfg, { resources: resources.guard, echo });
    return last;
  };
  const probe =
    process.env.HX_NO_PREFLIGHT === "1" || opts.handoff ? undefined : setup.httpModelProbe(cfg);
  return onboardCommand(cfg, opts, {
    runner: orchestrator,
    afterRun: async () => {
      if (last) await flushMemory(last);
    },
    ...(asker ? { asker } : {}),
    ...(probe ? { probeModel: probe, listModels: () => setup.availableModels(cfg) } : {}),
    // Fim do onboarding: o terminal passa ao Claude Code (`claude "<prompt>"` na pasta).
    claude: {
      find: () => Bun.which("claude"),
      launch: async (bin, args, cwd) => {
        resources?.release();
        process.stdin.pause();
        // Ctrl+C é do Claude Code enquanto ele roda; o hx só espera ele sair.
        const ignore = () => undefined;
        process.on("SIGINT", ignore);
        try {
          const child = Bun.spawn([bin, ...args], {
            cwd,
            stdin: "inherit",
            stdout: "inherit",
            stderr: "inherit",
            windowsHide: true,
          });
          return await child.exited;
        } finally {
          process.off("SIGINT", ignore);
        }
      },
    },
  });
}

if (cmd === "help" || cmd === "--help" || cmd === "-h") {
  // hx help · hx --help · hx -h — uso em texto puro, sem abrir a TUI.
  const { helpText } = await import("./cli-commands/help.ts");
  process.stdout.write(helpText());
  process.exit(0);
} else if (cmd === "setup") {
  // hx setup [--llm-url <url>] [--llm-key-env <VAR>] [--model <id>] [--judge-model <id>]
  // [--global] [--sandbox|--no-sandbox] [--yes] — liga o endpoint de LLM (e o sandbox) guiado.
  const st = await import("./cli-commands/setup.ts");
  const parsed = st.parseSetupArgs(rest);
  if (typeof parsed === "string") {
    console.error(`hx setup: ${parsed}`);
    console.error(st.SETUP_USAGE);
    process.exit(2);
  }
  const { isInteractive, stdinAsker } = await import("./cli-commands/asker.ts");
  const { listModels } = await import("./kernel/preflight.ts");
  const { selfCommand } = await import("./cli-commands/upgrade.ts");
  const tty = isInteractive();
  // Com terminal, a TUI (ink); `HX_PLAIN=1` volta às perguntas de linha.
  const asker = tty
    ? process.env.HX_PLAIN === "1"
      ? stdinAsker()
      : (await import("./tui/setup-ui.tsx")).inkAsker("hx setup")
    : undefined;
  const say = (l: string) => (asker?.out ? asker.out(l) : console.log(l));
  /** Pergunta sem eco no terminal (`stty -echo`); a chave nunca aparece na tela. */
  const askSecret = async (prompt: string): Promise<string> => {
    const stty = (arg: string) =>
      Bun.spawnSync(["stty", arg], {
        stdin: "inherit",
        stdout: "ignore",
        stderr: "ignore",
        windowsHide: true,
      });
    stty("-echo");
    try {
      return (await asker?.ask(prompt)) ?? "";
    } finally {
      stty("echo");
      process.stdout.write("\n");
    }
  };
  const code = await st.setupCommand(parsed, {
    root,
    home: globalConfigDir(),
    tty,
    ...(asker ? { asker, askSecret } : {}),
    out: say,
    err: (l) => (asker?.out ? asker.out(l.startsWith("✗") ? l : `✗ ${l}`) : console.error(l)),
    env: process.env,
    listModels: async (baseUrl, apiKey, apiKeyEnv) => {
      const r = await listModels({ baseUrl, apiKey, apiKeyEnv, timeoutMs: 5_000 });
      return r.ok ? r.ids : null;
    },
    sandbox: {
      fetch: (url) => fetch(url, { signal: AbortSignal.timeout(60_000) }),
      platform: process.platform,
      arch: process.arch,
      which: (bin) => Bun.which(bin),
    },
    // ADR-0045/0046: menu de provedores — CLIProxy e shim gerenciados por este hx
    managed: {
      proxy: (await import("./cli-commands/proxy.ts")).realProxyDeps(),
      hxHome: globalConfigDir(),
      hx: selfCommand(),
    },
    // ADR-0045: a pergunta da statusline do Claude Code (com o mesmo comando do `hx cc install`)
    statusline: await (async () => {
      const cc = await import("./cli-commands/cc.ts");
      const { currentHxHost, hxCommand } = await import("./cli-commands/onboard-handoff.ts");
      return {
        settingsPath: cc.userSettingsPath(),
        home: globalConfigDir(),
        command: cc.ccCommandLine(hxCommand(currentHxHost()), "statusline"),
      };
    })(),
    // o mesmo `hx doctor` do comando, num processo filho deste hx
    doctor: async (dir, env) => {
      await asker?.pause?.(); // o doctor escreve direto no terminal
      const child = Bun.spawn([...selfCommand(), "doctor", "--root", dir], {
        stdout: "inherit",
        stderr: "inherit",
        env: { ...process.env, ...env },
        windowsHide: true,
      });
      return child.exited;
    },
  });
  await asker?.pause?.();
  asker?.close?.();
  process.exit(code);
} else if (cmd === "proxy") {
  // hx proxy <login [openai|claude|gemini] | status | up | down | restart | logs | install>
  // — CLIProxy e shim do operador, no estilo do `stack` (ADR-0045/0046).
  const { proxyCommand, realProxyDeps } = await import("./cli-commands/proxy.ts");
  const { selfCommand } = await import("./cli-commands/upgrade.ts");
  const { isInteractive, stdinAsker } = await import("./cli-commands/asker.ts");
  // Só o `login` pergunta: com terminal, a TUI (ink); `HX_PLAIN=1`, a pergunta de linha.
  const asker =
    rest[0] === "login" && isInteractive()
      ? process.env.HX_PLAIN === "1"
        ? stdinAsker()
        : (await import("./tui/setup-ui.tsx")).inkAsker("hx proxy login")
      : undefined;
  const code = await proxyCommand(rest, {
    proxy: realProxyDeps(),
    hxHome: globalConfigDir(),
    hx: selfCommand(),
    out: (l) => (asker?.out ? asker.out(l) : console.log(l)),
    err: (l) => (asker?.out ? asker.out(l) : console.error(l)),
    ...(asker ? { asker } : {}),
  });
  await asker?.pause?.();
  asker?.close?.();
  process.exit(code);
} else if (cmd === "shim") {
  // hx shim serve — o shim (Anthropic + OpenAI na frente, CLIProxy atrás), ADR-0046. É o que a
  // unit hx-shim.service roda; config em $HX_HOME/shim.toml, chaves em $HX_HOME/shim.env.
  if (rest[0] !== "serve") {
    console.error("uso: hx shim serve");
    process.exit(2);
  }
  const { envFromFile, startShim } = await import("./shim/server.ts");
  const home = globalConfigDir();
  const env: Record<string, string | undefined> = {
    ...process.env,
    ...envFromFile(join(home, "shim.env")),
  };
  await startShim({
    configPath: process.env.SHIM_CONFIG ?? join(home, "shim.toml"),
    env,
    stateDir: join(home, "shim"),
  });
} else if (cmd === "init") {
  // hx init <dir> [--version v1.2.3] [--offline] [--dry-run] [--force] [--yes|--no-onboard]
  // [--answers <arquivo>] [--llm-url <url>] [--llm-key-env <VAR>] [--model <id>]
  // [--judge-model <id>] — ADR-0037: no fim, oferece o hx onboard (TTY), segue (--yes) ou
  // imprime o próximo comando. As flags de provedor geram [llm] e [models] para quem não usa o
  // CLIProxy local.
  const dir = positional() || ".";
  const versionFlag = flag("--version");
  const provider = {
    ...(flag("--llm-url") !== undefined ? { llmUrl: flag("--llm-url") } : {}),
    ...(flag("--llm-key-env") !== undefined ? { llmKeyEnv: flag("--llm-key-env") } : {}),
    ...(flag("--model") !== undefined ? { model: flag("--model") } : {}),
    ...(flag("--judge-model") !== undefined ? { judgeModel: flag("--judge-model") } : {}),
  };
  for (const name of ["--llm-url", "--llm-key-env", "--model", "--judge-model"]) {
    const value = flag(name);
    if (rest.includes(name) && (value === undefined || value.startsWith("--"))) {
      console.error(`hx init: ${name} espera um valor`);
      process.exit(2);
    }
  }
  const opts = {
    version: versionFlag ?? undefined,
    dry: rest.includes("--dry-run"),
    force: rest.includes("--force"),
    offline: rest.includes("--offline"),
    provider,
  };
  try {
    await initProject(dir, opts);
  } catch (e) {
    console.error(`Erro: ${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  }
  if (opts.dry) process.exit(0);
  // ADR-0037: o gancho fica no fim do init, depois de tudo que o initProject faz.
  const { afterInit } = await import("./cli-commands/guided.ts");
  const { fileAsker, isInteractive, stdinAsker } = await import("./cli-commands/asker.ts");
  const answersFile = flag("--answers");
  const asker = answersFile
    ? fileAsker((await import("node:fs")).readFileSync(answersFile, "utf8"))
    : stdinAsker();
  const code = await afterInit(
    dir,
    {
      yes: rest.includes("--yes"),
      noOnboard: rest.includes("--no-onboard"),
      answers: answersFile !== undefined,
    },
    { tty: isInteractive(), asker, onboard: (d) => runOnboard(d, {}, asker) },
  );
  asker.close?.();
  process.exit(code);
} else if (cmd === "onboard") {
  // hx onboard [--mode existing|new] [--answers <arquivo>] [--gates] [--handoff] [--verbose] —
  // ADR-0037.
  const { parseOnboardArgs } = await import("./cli-commands/onboard.ts");
  const opts = parseOnboardArgs(rest);
  if (typeof opts === "string") {
    console.error(`hx onboard: ${opts}`);
    console.error(
      "uso: hx onboard [--mode existing|new] [--answers <arquivo>] [--gates] [--handoff] [--verbose]",
    );
    process.exit(2);
  }
  process.exit(await runOnboard(root, opts));
} else if (cmd === "pr") {
  // hx pr <runId> [--base <b>] [--issue <n> [--close]] — SPEC-0015 G2: PR rascunho de um run concluído.
  process.exit(await prCommand(rest, await loadConfig(root)));
} else if (cmd === "fix-ci") {
  // hx fix-ci --pr <n> | --branch <b> [--max-attempts N] — SPEC-0015 G4: laço de correção da CI.
  const cfg = await loadConfig(root);
  // O governo de recursos (trava de um run por máquina) só entra quando há o que corrigir.
  let resources: ResourceGuard | undefined;
  const implement = async (task: string): Promise<{ outcome: string; runId?: string }> => {
    resources ??= governOrExit(cfg, "run");
    const orch = await Orchestrator.create(cfg, { resources });
    const summary = await orch.run(task, { workflow: "implement" });
    console.log(JSON.stringify(summary, null, 2));
    await flushMemory(orch);
    return { outcome: summary.outcome, runId: summary.runId };
  };
  process.exit(await fixCiCommand(rest, cfg, { implement }));
} else if (cmd === "version" || cmd === "--version" || cmd === "-v") {
  // hx version — versão do BINÁRIO sempre; a do harness do projeto se houver.
  // Os dois eixos são independentes: um executável portátil pode rodar fora de
  // qualquer projeto inicializado, então a ausência de .hx.lock não é erro.
  try {
    showVersion();
    showHarnessVersion(root);
    process.exit(0);
  } catch (e) {
    console.error(`Erro: ${e}`);
    process.exit(1);
  }
} else if (cmd === "upgrade") {
  // hx upgrade [v1.2.3] [--dry-run] [--no-test] [--force]. Sem versão, só leva os perfis e
  // skills de .ai/ ao piso deste hx (+ a release já fixada), sem pisar nas edições (ADR-0036).
  const version = positional();
  const opts = {
    dry: rest.includes("--dry-run"),
    noTest: rest.includes("--no-test"),
    force: rest.includes("--force"),
  };
  try {
    if (!version) {
      const { upgradeAssets } = await import("./cli-commands/project-assets.ts");
      console.log(`🔄 Atualizando perfis e skills de .ai/ em ${root}`);
      upgradeAssets(root, { dry: opts.dry, force: opts.force });
      process.exit(0);
    }
    await upgradeHarness(root, version, opts);
    process.exit(0);
  } catch (e) {
    console.error(`Erro: ${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  }
} else if (cmd === "review") {
  // hx review [--diff a..b | --pr <n>] [--comment] [--verdict-as-review] — SPEC-0015 G5.
  const { runReviewCli } = await import("./cli-commands/review.ts");
  process.exit(await runReviewCli(rest, root));
} else if (cmd === "wiki") {
  // hx wiki <init|orient|new|ingest|index|log|lint> — wiki de conhecimento (ADR-0019)
  process.exit(runWikiCommand(rest, root));
} else if (cmd === "eval") {
  // hx eval smoke --repeat 3 [--only ids] [--baseline f] · hx eval --compare A B (SPEC-0013 Q11)
  if (!rest.includes("--compare")) admitOrExit(governOrExit(await loadConfig(root), "eval"));
  const { evalCommand } = await import("./cli-commands/eval.ts");
  process.exit(await evalCommand(rest));
} else if (cmd === "stats") {
  // hx stats [--json] [--keep-rate [--since 30d]] — SPEC-0013 Q14/Q39 (sem LLM).
  const cfg = await loadConfig(root);
  process.exit(statsCommand(rest, cfg));
} else if (cmd === "memory") {
  // hx memory sessions [--json] | prune [--yes] — SPEC-0013 Q49 (prune só com consentimento);
  // status | manutencao [--instalar] [--keep N] — ADR-0022 (backup, relatório, compact; não apaga).
  const { memoryCommand, realMemorySystem } = await import("./cli-commands/memory.ts");
  const { selfCommand } = await import("./cli-commands/upgrade.ts");
  process.exit(
    await memoryCommand(rest, await loadConfig(root), {
      system: realMemorySystem(globalConfigDir(), selfCommand()),
    }),
  );
} else if (cmd === "prices") {
  // hx prices update [--instalar] | status [--json] — ADR-0048: preços do catálogo do LiteLLM.
  const { pricesCommand, realPricesSystem } = await import("./cli-commands/prices.ts");
  const { selfCommand } = await import("./cli-commands/upgrade.ts");
  process.exit(
    await pricesCommand(rest, () => loadConfig(root), {
      system: realPricesSystem(globalConfigDir(), selfCommand()),
    }),
  );
} else if (cmd === "authorizations") {
  // hx authorizations [--run <id>] [--json] — SPEC-0013 Q55: auditoria do modo auto.
  process.exit(authorizationsCommand(rest, await loadConfig(root)));
} else if (cmd === "mcp") {
  await runMcpServer(await loadConfig(root));
} else if (cmd === "check") {
  const cfg = await loadConfig(root);
  const guard = governOrExit(cfg, "check");
  admitOrExit(guard);
  // ADR-0038: com `[setup]`, as dependências entram (com rede) antes dos portões.
  const { describeSetupEvent, envSetupFor } = await import("./validation/setup.ts");
  const setup = envSetupFor(cfg, (kind, fields) => {
    const line = describeSetupEvent(kind, fields);
    if (line) console.log(line);
  });
  const rep = await runGates(cfg.gates, cfg.projectRoot, {
    stopOnFirstFailure: false,
    ops: buildOperations(cfg.projectRoot, cfg.operations),
    ...(setup ? { setup } : {}),
  });
  console.log(rep.summary());
  if (guard.oomKilled()) {
    console.error(
      `hx: o OOM do cgroup matou um processo dos portões (teto ${guard.report.maxMemoryMb} MB, [resources].max_memory_mb)`,
    );
    process.exit(EXIT_RESOURCES);
  }
  process.exit(rep.passed ? 0 : 1);
} else if (cmd === "doctor") {
  const cfg = await loadConfig(root);
  // A2.1: backend jail sem ai-jail faz o Orchestrator lançar; o doctor captura, avisa
  // (saída ≠ 0) e segue listando o restante do diagnóstico.
  let orchError: string | null = null;
  let orchOrNull: Orchestrator | null = null;
  try {
    orchOrNull = await Orchestrator.create(cfg, { echo: false });
  } catch (e) {
    orchError = e instanceof Error ? e.message : String(e);
  }
  const jailAusente = orchOrNull === null && cfg.operations.backend === "jail" && !jailAvailable();
  const JAIL_LINE = 'ai-jail: ausente — instale ou declare [operations].backend = "local"';
  // Versão do ai-jail em uso contra a validada (os padrões de rede/credencial mudam entre versões).
  const jailStatus = jailAusente ? null : jailVersionStatus(aiJailVersion());
  const jailPresente = jailStatus !== null && jailStatus.version !== null;
  if (orchOrNull === null && !jailAusente) {
    // Falha que não é o jail: não esconder.
    throw new Error(orchError ?? "falha ao montar o orquestrador");
  }
  const orch = {
    profiles: orchOrNull?.profiles ?? {},
    skills: orchOrNull?.skills ?? {},
    registry: { names: () => orchOrNull?.registry.names() ?? [] },
    workflows: { names: () => orchOrNull?.workflows.names() ?? [] },
  };
  if (jailAusente) process.exitCode = 1;
  const useJson = rest.includes("--json");
  const workersPath = workersPolicyPath(cfg.projectRoot);
  const workers = workersPath ? await loadWorkerPolicies(cfg.projectRoot) : {};
  const workerSummary = {
    configured: workersPath !== null,
    profiles: Object.values(workers)
      .filter((worker) => worker.enabled)
      .map((worker) => ({
        name: worker.name,
        base: worker.base,
        readPaths: worker.readPaths,
        writePaths: worker.writePaths,
        tools: worker.tools,
        allowCommands: worker.allowCommands,
        skills: worker.skills,
        network: worker.network,
        networkAccess: worker.networkAccess,
        maxIterations: worker.maxIterations,
      })),
  };

  // NET: rede é permissão do perfil — quem recebe web_fetch/web_search; o shell nunca tem rede.
  const networkSummary = {
    agentes: Object.fromEntries(
      Object.entries(orch.profiles)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([name, p]) => [name, p.network ?? "none"]),
    ),
    workers: Object.fromEntries(workerSummary.profiles.map((w) => [w.name, w.networkAccess])),
    shell:
      cfg.operations.backend === "jail"
        ? "run_command e portões no ai-jail com --no-network"
        : `backend ${cfg.operations.backend}: run_command e portões sem restrição de rede do hx`,
  };
  const openNames = (m: Record<string, string>) =>
    Object.keys(m).filter((name) => m[name] === "open");

  // SPEC-0012 F40: só título/resumo/diagnósticos — nunca o corpo do contrato.
  const contract = loadDesignContract(cfg.projectRoot);
  const designSummary = {
    present: contract !== null,
    title: contract?.title ?? null,
    summary: contract?.summary ?? null,
    diagnostics: contract ? [...contract.diagnostics] : [],
  };

  // ADR-0020: a wiki só atua com docs/index.md e ops no mesmo sistema de arquivos.
  const wikiBackendOk = cfg.operations.backend === "local" || cfg.operations.backend === "jail";
  const wikiHasIndex = existsSync(join(cfg.projectRoot, "docs", "index.md"));
  const wikiActive = cfg.wiki.enabled && wikiBackendOk && wikiHasIndex;
  const wikiSummary = {
    active: wikiActive,
    reason: !cfg.wiki.enabled
      ? "desligada em [wiki]"
      : !wikiBackendOk
        ? "ops remotas"
        : !wikiHasIndex
          ? "sem docs/index.md (rode `hx wiki init`)"
          : null,
    pages: wikiActive ? loadDocs(cfg.projectRoot).length : 0,
  };

  // SPEC-0013 Q06: modelos configurados (papéis, pools, fallbacks) sem preço.
  const configuredModels = [
    ...Object.values(cfg.models),
    ...Object.values(cfg.modelPools).flat(),
    ...Object.entries(cfg.fallbackModels).flatMap(([k, v]) => [k, ...v]),
  ];
  // ADR-0048: o cache (`pricing.json`) conta como fonte; ausente ou velho, o doctor avisa.
  const { effectivePrices } = await import("./pricing/resolve.ts");
  const { pricingCacheWarning } = await import("./cli-commands/prices.ts");
  const priceSummary = {
    catalogo: PRICE_CATALOG_DATE,
    cache: cfg.pricingCache?.fetchedAt ?? null,
    avisoCache: pricingCacheWarning(cfg.pricingCache, new Date()),
    semPreco: unpricedModels(configuredModels, effectivePrices(configuredModels, cfg)),
  };
  // SPEC-0013 Q54.7: modelo de papel ou de perfil sem cadeia de fallback morre no 1º 429 de cota.
  const semFallback = modelsWithoutFallback(
    [...Object.values(cfg.models), ...Object.values(orch.profiles).map((p) => p.model ?? "")],
    cfg.fallbackModels,
  );

  // ADR-0036: de onde vem cada perfil e skill (projeto, global, release ou piso embutido).
  const { assetOrigins, formatOrigins } = await import("./cli-commands/project-assets.ts");
  const origens = assetOrigins(
    cfg,
    Object.fromEntries(Object.entries(orch.skills).map(([name, sk]) => [name, sk.path])),
    cfg.skillsDirs,
  );
  origens.agentes = Object.fromEntries(
    Object.entries(origens.agentes).filter(([name]) => name in orch.profiles),
  );

  // SPEC-0013 Q10: eager skills ausentes por perfil (exit ≠ 0) e .ai/runs no git.
  const eagerAusentes = missingEagerSkills(orch.profiles, orch.skills);
  // Sem `git` no PATH o spawn lança ENOENT: o doctor segue e só não sabe responder isto.
  let runsRastreado = false;
  try {
    const lsRuns = Bun.spawnSync(["git", "ls-files", "--", ".ai/runs"], {
      cwd: cfg.projectRoot,
      stdout: "pipe",
      stderr: "pipe",
      windowsHide: true,
    });
    runsRastreado = lsRuns.exitCode === 0 && lsRuns.stdout.toString().trim() !== "";
  } catch {
    runsRastreado = false;
  }

  // SPEC-0014 R2: o doctor reprova (saída ≠ 0) a máquina que não está pronta, uma linha
  // acionável por falha. Import dinâmico: a mudança fica contida neste ramo.
  const { blockedJudges, bunVersionProblem, listModels, missingChains, modelChains } = await import(
    "./kernel/preflight.ts"
  );
  const { HX_SOURCE_ROOT } = await import("./config/builtin-floor.ts");
  const { readFileSync } = await import("node:fs");
  const dm = await import("./cli-commands/doctor-models.ts");
  const { chainAdvice, probeModels } = await import("./kernel/model-probe.ts");
  const { familyOf } = await import("./kernel/model-family.ts");
  const { DEFAULT_MAIN_MODEL } = await import("./kernel/models.ts");
  // Linha simples (stderr) e técnica (--json, --verbose) de cada falha.
  const problemas: import("./cli-commands/doctor-models.ts").DoctorProblem[] = [];
  const verbose = rest.includes("--verbose");
  const llmKey = process.env[cfg.llm.apiKeyEnv] ?? "";
  await endpointUp(cfg);
  // Coleta de dados compartilhada (G5: mesmo cabeçalho de autenticação das chamadas reais)
  const listing = await listModels({
    baseUrl: cfg.llm.baseUrl,
    apiKey: llmKey,
    apiKeyEnv: cfg.llm.apiKeyEnv,
    authHeader: cfg.llm.authHeader,
    extraHeaders: cfg.llm.extraHeaders,
    timeoutMs: 2000,
  });
  const proxyReachable = listing.ok;
  const proxyError: string | null = listing.ok ? null : listing.message;
  // `[validation] allow_no_gates` chega por outra frente (SPEC-0014 R1): lido com tolerância.
  const allowNoGates = (() => {
    const c = cfg as unknown as {
      allowNoGates?: unknown;
      validation?: { allowNoGates?: unknown; allow_no_gates?: unknown };
    };
    if (c.allowNoGates === true || c.validation?.allowNoGates === true) return true;
    for (const file of ["config.toml", join(".hx", "config.toml")]) {
      try {
        const text = readFileSync(join(cfg.projectRoot, file), "utf8");
        const raw = Bun.TOML.parse(text) as { validation?: { allow_no_gates?: unknown } };
        if (raw.validation?.allow_no_gates === true) return true;
      } catch {
        // arquivo ausente ou TOML inválido (o loadConfig já teria reprovado)
      }
    }
    return false;
  })();
  if (cfg.gates.length === 0 && !allowNoGates) {
    const { detectStack } = await import("./cli-commands/project-template.ts");
    problemas.push(dm.gatesProblem(detectStack(cfg.projectRoot).gates));
  }
  // ADR-0038: pilha, setup das dependências e ambiente pronto.
  const ambiente = (await import("./cli-commands/doctor-env.ts")).environmentReport(cfg);
  problemas.push(...ambiente.problems);
  if (!llmKey) problemas.push(dm.keyProblem(cfg.llm.apiKeyEnv, cfg.llm.baseUrl));
  // Variável vazia: o 401 do endpoint é consequência dela, e a linha dele só desviaria o operador.
  if (!listing.ok && !(listing.failureClass === "config" && !llmKey)) {
    problemas.push(
      dm.proxyProblem(listing.failureClass, listing.message, cfg.llm.apiKeyEnv, cfg.llm.baseUrl),
    );
  }
  // G4: cada papel e perfil precisa de ao menos um modelo publicado na cadeia.
  const mainModel = cfg.models.main || DEFAULT_MAIN_MODEL;
  const cadeias = modelChains({
    profiles: orch.profiles,
    models: cfg.models,
    fallbackModels: cfg.fallbackModels,
    defaultModel: mainModel,
    overrides: cfg.models.reviewer ? { reviewer: cfg.models.reviewer } : {},
  });
  const cadeiasAusentes =
    listing.ok && listing.ids
      ? cadeias.filter((c) => missingChains([c], listing.ids ?? []).length > 0)
      : [];
  const modelosAusentes = missingChains(cadeiasAusentes, listing.ok ? (listing.ids ?? []) : []);
  for (const c of cadeiasAusentes) {
    const tecnico = missingChains([c], listing.ok ? (listing.ids ?? []) : [])[0] ?? "";
    const p = dm.missingChainProblem(c.owner, c.models, tecnico);
    if (!problemas.some((x) => x.simples === p.simples)) problemas.push(p);
  }

  // Sondagem: uma chamada mínima por modelo em uso (papéis, perfis e reservas na ordem do
  // fallback), em paralelo. Diz quem está sem cota agora e qual reserva vai responder.
  // `--no-probe`/`--offline` pulam; sem chave ou proxy fora não há o que sondar.
  const probeSkip = rest.includes("--no-probe")
    ? "--no-probe"
    : rest.includes("--offline")
      ? "--offline"
      : !llmKey
        ? "sem chave do LLM"
        : !listing.ok
          ? "endpoint de LLM inacessível"
          : null;
  const probeStarted = performance.now();
  const probes =
    probeSkip === null
      ? await probeModels(
          {
            baseUrl: cfg.llm.baseUrl,
            apiKey: llmKey,
            authHeader: cfg.llm.authHeader,
            extraHeaders: cfg.llm.extraHeaders,
          },
          cadeias.flatMap((c) => c.models),
        )
      : [];
  const probeMs = Math.round(performance.now() - probeStarted);
  const probeMap = new Map(probes.map((p) => [p.model, p]));
  // ADR-0030: juiz só usa reserva de família conhecida e diferente da do main.
  const mainFamily = familyOf(mainModel, cfg.modelFamilies);
  // ADR-0030 `model` (emenda 2026-10-14): a cadeia na ordem, menos o main; da família dele, marcado.
  const modoModelo = cfg.familyGuard === "model";
  const conselhos = chainAdvice(
    cadeias.filter((c) => !cadeiasAusentes.includes(c)),
    probeMap,
    (m) => {
      const f = familyOf(m, cfg.modelFamilies);
      if (modoModelo) return f !== null && mainFamily !== null && m !== mainModel;
      return f !== null && f !== mainFamily;
    },
    // ADR-0030 `prefer`: sem outra família, um modelo da família do main que não é o main.
    cfg.familyGuard === "prefer"
      ? (m) => m !== mainModel && familyOf(m, cfg.modelFamilies) === mainFamily
      : undefined,
    modoModelo ? (m) => familyOf(m, cfg.modelFamilies) === mainFamily : undefined,
  );
  for (const a of conselhos) if (a.fallback === null) problemas.push(dm.adviceProblem(a));
  // ADR-0030: juiz sem nenhum modelo que a guarda de família aceite morre no REVIEW; o doctor
  // avisa antes. Com a revisão desligada, os juízes não entram no run.
  const juizesBloqueados = cfg.reviewEnabled
    ? blockedJudges({
        profiles: orch.profiles,
        fallbackModels: cfg.fallbackModels,
        mainModel,
        familyGuard: cfg.familyGuard,
        modelFamilies: cfg.modelFamilies,
        overrides: cfg.models.reviewer ? { reviewer: cfg.models.reviewer } : {},
      })
    : [];
  if (juizesBloqueados.length) {
    problemas.push(dm.judgesProblem(juizesBloqueados, mainModel, cfg.familyGuard));
  }
  // Só do código-fonte: o binário compilado traz o próprio Bun (e não tem `.bun-version`).
  const bunVersionFile = join(HX_SOURCE_ROOT, ".bun-version");
  if (existsSync(bunVersionFile)) {
    const minimo = readFileSync(bunVersionFile, "utf8");
    const problema = bunVersionProblem(Bun.version, minimo);
    if (problema) problemas.push(dm.bunProblem(problema, Bun.version, minimo.trim()));
  }

  const falhas = problemas.map((p) => p.tecnico);
  const sondagem = {
    feita: probeSkip === null,
    motivo: probeSkip,
    ms: probeMs,
    modelos: probes.map((p) => ({
      ...p,
      ...(p.resetAt !== undefined ? { resetAt: new Date(p.resetAt).toISOString() } : {}),
    })),
    avisos: conselhos.map((a) => ({
      modelo: a.model,
      donos: a.owners,
      status: a.probe.status,
      usa: a.fallback,
      ...(a.degraded ? { semIndependencia: true } : {}),
    })),
  };

  // SPEC-0013 Q43: o exportador do ai-memory falha em silêncio por desenho (nunca derruba a
  // run); o doctor é onde se vê, antes da run, se o servidor responde e se o token existe.
  const memorySummary: {
    enabled: boolean;
    url: string;
    project: string;
    projectExplicit: boolean;
    /** Q49.5: as runs só falam com o ai-memory com `enabled` e projeto explícito. */
    active: boolean;
    profile: string;
    reachable: boolean | null;
    error: string | null;
    contrato: { route: string; events: readonly string[] } | null;
    tokenEnv: string;
    tokenPresent: boolean;
    avisos: string[];
  } = {
    enabled: cfg.memory.enabled,
    url: cfg.memory.url,
    project: cfg.memory.project,
    projectExplicit: cfg.memory.projectExplicit,
    active: memoryActive(cfg.memory),
    profile: cfg.memory.profile,
    reachable: null,
    error: null,
    contrato: null,
    tokenEnv: cfg.memory.tokenEnv,
    tokenPresent: (process.env[cfg.memory.tokenEnv] ?? "") !== "",
    avisos: [],
  };
  if (cfg.memory.enabled) {
    // Q43.5: sem [memory].project o hx cai em basename(root) — num worktree, o nome do worktree.
    if (!cfg.memory.projectExplicit) {
      memorySummary.avisos.push(
        `[memory].project ausente: memória DESLIGADA nas runs (o hx não exporta nem consulta o ai-memory); o nome da pasta ("${cfg.memory.project}") é instável em worktree e misturaria repositórios (ADR-0022). Defina [memory].project`,
      );
    }
    // M2: observações vão pelo contrato real do servidor (POST /hook, eventos de ciclo de vida);
    // o doctor mostra a rota resolvida e a alcançabilidade (GET /healthz).
    const contract = await resolveHookContract(cfg.memory.url);
    memorySummary.contrato = { route: contract.route, events: contract.events };
    memorySummary.reachable = contract.reachable;
    memorySummary.error = contract.error;
    if (!contract.reachable) {
      memorySummary.avisos.push(
        `ai-memory inalcançável em ${cfg.memory.url}/healthz: as observações não serão gravadas (cada run emite memory_export_failed)`,
      );
    }
  }

  // SPEC-0017 D8: language server declarado e ausente do PATH é aviso (saída inalterada).
  const lspSummary = {
    servers: (cfg.lsp.servers ?? []).map((sv) => ({
      name: sv.name,
      command: sv.command,
      languages: sv.languages,
    })),
    avisos: missingLspCommands(cfg.lsp.servers ?? []),
  };

  // SPEC-0013 Q48: teto efetivo que um run teria e se o cgroup está disponível aqui.
  const cgroupError = cgroupProbe();
  const pressure = readPressure();
  const resourcesSummary = {
    ...cfg.resources,
    swapMaxMb: 0,
    cgroup: cgroupError === null,
    reason: cgroupError,
    availableMb: pressure.availableMb,
    load1: pressure.load1,
    lock: runLockPath(),
  };

  if (useJson) {
    const output = {
      modelos: cfg.models,
      precos: priceSummary,
      fallback: { semCadeia: semFallback },
      llm: {
        baseUrl: cfg.llm.baseUrl,
        apiKeyEnv: cfg.llm.apiKeyEnv,
      },
      agentes: Object.keys(orch.profiles).sort(),
      skills: Object.keys(orch.skills).sort(),
      origens,
      tools: orch.registry.names(),
      gates: cfg.gates.map((g) => g.name),
      workflows: orch.workflows.names(),
      mcp: cfg.mcp,
      lsp: lspSummary,
      operations: cfg.operations,
      observabilidade: {
        provider: cfg.observability.provider,
        enabled: cfg.observability.enabled,
        hostEnv: cfg.observability.hostEnv,
      },
      cota: cfg.quota,
      workers: workerSummary,
      rede: networkSummary,
      design: designSummary,
      wiki: wikiSummary,
      memoria: memorySummary,
      recursos: resourcesSummary,
      // SPEC-0013 Q55: modo de permissão.
      permissoes: cfg.permissions,
      // SPEC-0013 Q51: tempo de parede e limite ocioso lado a lado.
      orcamento: { budget: cfg.budget, budgetAgentic: cfg.budgetAgentic },
      ...(jailAusente ? { aiJail: { presente: false, aviso: JAIL_LINE } } : {}),
      ...(jailPresente && jailStatus
        ? {
            aiJail: {
              presente: true,
              versao: jailStatus.version,
              validada: jailStatus.validated,
              ...(jailStatus.warning ? { aviso: jailStatus.warning } : {}),
            },
          }
        : {}),
      eagerAusentes,
      runsRastreado,
      proxy: {
        reachable: proxyReachable,
        error: proxyError,
      },
      modelosAusentes,
      familyGuard: cfg.familyGuard,
      ambiente: { pilha: ambiente.stack, setup: ambiente.setup, pronto: ambiente.ready },
      sondagem,
      falhas,
      problemas: problemas.map((p) => p.simples),
    };
    console.log(JSON.stringify(output));
  } else {
    console.log(`projeto:   ${cfg.projectRoot}`);
    if (jailAusente) console.log(JAIL_LINE);
    console.log(`modelos:  ${JSON.stringify(cfg.models)}`);
    console.log(`juízes:    ${dm.familyGuardText(cfg.familyGuard)}`);
    console.log(
      `preços:    catálogo ${priceSummary.catalogo}${priceSummary.cache ? `, pricing.json de ${priceSummary.cache}` : ""}${priceSummary.semPreco.length ? `; sem preço: ${priceSummary.semPreco.join(", ")} (custo marcado como desconhecido)` : "; todos os modelos com preço"}`,
    );
    if (priceSummary.avisoCache) console.log(`  aviso: ${priceSummary.avisoCache}`);
    console.log(
      `fallback:  ${semFallback.length ? `sem cadeia: ${semFallback.join(", ")} (um 429/5xx nesses modelos não tem reserva; [fallback_models])` : "todos os modelos em uso têm cadeia"}`,
    );
    if (probeSkip !== null) {
      console.log(`sondagem:  pulada (${probeSkip})`);
    } else {
      console.log(
        `sondagem:  ${probes.length} modelos em ${(probeMs / 1000).toLocaleString("pt-BR", { maximumFractionDigits: 1 })} s (pule com --no-probe)`,
      );
      const largura = Math.max(...probes.map((p) => p.model.length));
      for (const p of probes)
        console.log(`  ${p.model.padEnd(largura)}  ${dm.probeText(p, verbose)}`);
      for (const a of conselhos) {
        if (a.fallback !== null) console.log(`  aviso: ${dm.adviceText(a)}`);
      }
    }
    console.log(`orçamento: maxUsd=${cfg.budget.maxUsd} maxTokens=${cfg.budget.maxTokens}`);
    // SPEC-0013 Q51: parede (total) e ociosidade (sem evento), em segundos; 0 = desligado.
    const tempo = (b: typeof cfg.budget) =>
      `max_wall_seconds=${b.maxWallSeconds} max_idle_seconds=${b.maxIdleSeconds}`;
    console.log(`tempo:     ${tempo(cfg.budget)} · agêntico ${tempo(cfg.budgetAgentic)}`);
    const r = resourcesSummary;
    console.log(
      `recursos:  teto ${r.maxMemoryMb || "∞"} MB (sem swap) · CPU ${r.cpuQuotaPct || "∞"}% · tarefas ${r.maxTasks || "∞"} · admissão ≥${r.minAvailableMb} MB livres e load ≤${r.maxLoad || "∞"} · ${r.allowParallel ? "runs em paralelo permitidos" : "1 run pesado por vez"}`,
    );
    console.log(
      `  cgroup: ${r.cgroup ? "disponível (systemd --user)" : `indisponível — ${r.reason}; o run segue sem teto (resources_unbounded)`}; agora ${r.availableMb ?? "?"} MB livres, load ${r.load1 ?? "?"}`,
    );
    if (jailPresente && jailStatus) {
      console.log(
        `ai-jail:   ${jailStatus.version}${jailStatus.validated ? " (validada)" : ` — aviso: ${jailStatus.warning}`}`,
      );
    }
    console.log(`agentes:   ${formatOrigins(origens.agentes) || "(nenhum)"}`);
    console.log(`skills:    ${formatOrigins(origens.skills) || "(nenhuma)"}`);
    console.log(`tools:     ${orch.registry.names().join(", ")}`);
    console.log(`gates:     ${cfg.gates.map((g) => g.name).join(", ")}`);
    for (const l of ambiente.lines) console.log(l);
    console.log(`workflows: ${orch.workflows.names().join(", ") || "(nenhum)"}`);
    console.log(
      `workers:   ${workerSummary.configured ? workerSummary.profiles.map((worker) => worker.name).join(", ") || "(nenhum habilitado)" : "(não configurados)"}`,
    );
    console.log(
      `rede:      internet (web_fetch/web_search) → agentes: ${openNames(networkSummary.agentes).join(", ") || "(nenhum)"}; workers: ${openNames(networkSummary.workers).join(", ") || "(nenhum)"}; ${networkSummary.shell}`,
    );
    console.log(
      `design:    ${contract ? `${contract.summary || "(sem título)"}${contract.diagnostics.length ? "" : "  (ok)"}` : "(ausente)"}`,
    );
    console.log(
      `wiki:      ${wikiSummary.active ? `ativa (${wikiSummary.pages} páginas)` : `inativa — ${wikiSummary.reason}`}`,
    );
    console.log(
      `ai-memory: ${
        !memorySummary.enabled
          ? "desligada em [memory]"
          : `${memorySummary.url} projeto=${memorySummary.project}${
              memorySummary.active ? "" : " (DESLIGADA: sem [memory].project)"
            } perfil=${memorySummary.profile} — ${
              memorySummary.reachable ? "alcançável" : `inalcançável (${memorySummary.error})`
            }; token $${memorySummary.tokenEnv} ${memorySummary.tokenPresent ? "presente" : "AUSENTE"}${
              cfg.operations.backend === "jail"
                ? "; sob ai-jail, libere loopback e repasse a variável do token"
                : ""
            }`
      }`,
    );
    if (memorySummary.contrato) {
      console.log(
        `  contrato: ${memorySummary.contrato.route} (eventos: ${memorySummary.contrato.events.join(", ")}; texto só em user-prompt/notification)`,
      );
    }
    for (const aviso of memorySummary.avisos) {
      console.log(`  aviso: ${aviso}`);
    }
    for (const d of designSummary.diagnostics) {
      console.log(`  ${d.code}${d.line ? `:${d.line}` : ""} — ${d.message}`);
    }
    console.log(
      `mcp:       maxSessionUsd=${cfg.mcp.maxSessionUsd} maxSessionTokens=${cfg.mcp.maxSessionTokens} maxWorkflowCalls=${cfg.mcp.maxWorkflowCalls}`,
    );
    // SPEC-0015 M1: servidores MCP de terceiros declarados e os que subiram (fora do jail).
    console.log(
      `mcp clientes: ${(cfg.mcp.servers ?? []).map((sv) => `${sv.name} (${sv.url ? `http ${sv.url}` : `stdio ${sv.command}`}) ${orchOrNull?.mcpHub?.servers.some((h) => h.config.name === sv.name) ? `ok, ${orch.registry.names().filter((n) => n.startsWith(`mcp__${sv.name}__`)).length} ferramentas` : "FALHOU (mcp_server_failed)"}`).join("; ") || "(nenhum)"} — fora do jail; só para perfis que listam mcp__<servidor>__…`,
    );
    // SPEC-0017: language servers das ferramentas lsp_* (sob demanda, fora do jail).
    console.log(
      `lsp:       ${lspSummary.servers.map((sv) => `${sv.name} (${sv.command}; ${sv.languages.join(" ")})`).join("; ") || "(nenhum)"}${lspSummary.servers.length ? " — sobem na 1ª chamada, fora do jail; só para perfis que listam lsp_*" : ""}`,
    );
    for (const aviso of lspSummary.avisos) console.log(`  aviso: ${aviso}`);
    // SPEC-0013 Q56 (A57): o servidor só controla runs; quem executa ferramentas é o run, pelo
    // backend do projeto (jail por padrão). Registrar: `claude mcp add -s user hx -- bun
    // --env-file=<hx>/.env <hx>/src/cli.ts mcp` (sem ai-jail na frente).
    console.log(
      `mcp server: fora do jail (plano de controle, Q56); comandos rodam pelo backend de cada run (operations: backend=${cfg.operations.backend})`,
    );
    console.log(
      "mcp runs: destacados (hx_start) — sobrevivem à sessão; hx_status/hx_wait/hx_report/hx_interrupt/hx_pause/hx_continue/hx_delete_run/hx_forget_project",
    );
    console.log(
      `operations: backend=${cfg.operations.backend} root=${cfg.operations.root || cfg.projectRoot}`,
    );
    // ADR-0027/SPEC-0014 W4: por onde `run_command` e os portões rodam no backend local.
    console.log(`shell:     ${shellLine()}`);
    // SPEC-0013 Q55
    console.log(
      `permissões: mode=${cfg.permissions.mode}${cfg.permissions.mode === "auto" ? ` · sem aprovação humana: piso rígido + ${cfg.operations.backend === "jail" ? "ai-jail" : `backend ${cfg.operations.backend} SEM jail (auto_without_jail)`}; destrutivo só com autoridade ou autorização do gerente (hx authorizations)` : " · allowlist e hooks negam"}`,
    );
    console.log(`llm:       ${cfg.llm.baseUrl}  (chave via $${cfg.llm.apiKeyEnv})`);
    const obs = cfg.observability;
    console.log(
      `observabilidade: ${obs.provider} (${obs.enabled ? `ligada → $${obs.hostEnv}` : "desligada"})`,
    );
    console.log(
      `cota:      ${
        Object.entries(cfg.quota)
          .map(([g, p]) => `${g}→${p}`)
          .join(", ") || "(nenhuma)"
      }`,
    );
    console.log(`endpoint:  ${proxyReachable ? "OK" : `inacessível — ${proxyError}`}`);
    console.log(
      `eager ausentes: ${eagerAusentes.map((m) => `${m.agent} → ${m.skill}`).join(", ") || "(nenhuma)"}`,
    );
    if (runsRastreado) {
      console.log("aviso:     .ai/runs rastreado pelo git — adicione-o ao .gitignore");
    }
  }
  // SPEC-0014 R2: uma linha acionável por falha, no stderr (o --json segue legível no stdout).
  for (const p of problemas) {
    console.error(`hx doctor: ${p.simples}`);
    if (verbose) console.error(`  detalhe: ${p.tecnico}`);
  }
  if (problemas.length) process.exitCode = 1;
  if (eagerAusentes.length) process.exit(1);
} else if (cmd === "pause" || cmd === "continue" || cmd === "runs") {
  // hx pause <runId> · hx continue <runId> · hx runs rm <runId> [--force] — congelar/descongelar e
  // apagar um run de fora dele (src/observability/run-admin.ts; o MCP e o observatório usam o mesmo).
  const { runsAdminCommand } = await import("./cli-commands/runs-admin.ts");
  process.exit(await runsAdminCommand(cmd, rest, root, { home: globalConfigDir() }));
} else if (cmd === "worktrees") {
  // hx worktrees clean [--dry-run] — ADR-0044: remove os worktrees já integrados no alvo.
  const { worktreesCommand } = await import("./cli-commands/worktrees.ts");
  process.exit(await worktreesCommand(rest, await loadConfig(root)));
} else if (cmd === "projects") {
  // hx projects rm <raiz> [--runs] [--force] · hx projects show <raiz> — esquecer/mostrar um projeto
  // no observatório e, com --runs, apagar só os .ai/runs/<id> dele (src/observability/project-admin.ts).
  const { projectsAdminCommand } = await import("./cli-commands/runs-admin.ts");
  process.exit(await projectsAdminCommand(rest, { home: globalConfigDir() }));
} else if (cmd === "cc") {
  // hx cc statusline | hook | install [--root] — ADR-0040: metadados da sessão do Claude Code.
  const { ccCommand } = await import("./cli-commands/cc.ts");
  const { currentHxHost, hxCommand } = await import("./cli-commands/onboard-handoff.ts");
  const { resolve } = await import("node:path");
  process.exit(
    await ccCommand(rest, resolve(root), {
      home: globalConfigDir(),
      hx: hxCommand(currentHxHost()),
    }),
  );
} else if (cmd === "observatorio") {
  // hx observatorio — TUI + API do observatório (do checkout, ou a TUI embutida no binário);
  // hx observatorio serve [observatorio.toml] — só a API, neste processo.
  const m = await import("./cli-commands/runs-admin.ts");
  if (args[1] === "serve") process.exit(await m.observatorioServe(args.slice(2)));
  process.exit(await m.observatorioCommand(join(import.meta.dir, "..")));
} else if (cmd === "resume") {
  // hx resume <runId> [--force] — SPEC-0013 Q24: reabre o run no início da fase gravada.
  // Trilha S4: `--force` segue mesmo com o HEAD diferente do gravado no run de origem.
  const origin = positional();
  if (!origin) {
    console.error("uso: hx resume <runId> [--force]");
    process.exit(2);
  }
  const yolo = yoloOrExit();
  const permissionMode = permissionModeOrExit();
  const cfg = await loadConfig(root);
  await endpointUp(cfg);
  const resources = governOrExit(cfg, "resume");
  const orch = await Orchestrator.create(cfg, {
    yolo,
    resources,
    ...(permissionMode ? { permissionMode } : {}),
  });
  const code = await withInterruptTrap(orch, async (trap) => {
    let summary: Awaited<ReturnType<typeof orch.resume>> | AgenticSummary;
    try {
      const force = rest.includes("--force");
      assertRunId(origin);
      // Emenda Q48/OOM: run `--agentic` (state.json `mode: "agentic"`) relança o gerente.
      summary = isAgenticRunDir(join(cfg.runsDir, origin))
        ? await orch.resumeAgentic(origin, { force })
        : await orch.resume(origin, { force });
    } catch (e) {
      console.error(`Erro: ${e instanceof Error ? e.message : String(e)}`);
      await flushMemory(orch);
      return trap.exitCode(1);
    }
    console.log(`\n${JSON.stringify(summary, null, 2)}`);
    await flushMemory(orch);
    return trap.exitCode(outcomeExit(summary.outcome));
  });
  process.exit(code);
} else if (cmd === "checkpoints") {
  // hx checkpoints <runId> [--json] — SPEC-0015 C1: checkpoints por fase do snapshot sombra.
  const id = positional();
  if (!id) {
    console.error("uso: hx checkpoints <runId> [--json]");
    process.exit(2);
  }
  try {
    assertRunId(id);
  } catch (e) {
    console.error((e as Error).message);
    process.exit(2);
  }
  const cfg = await loadConfig(root);
  const gitDir = join(cfg.runsDir, id, SNAPSHOT_DIR);
  if (!existsSync(gitDir)) {
    console.error(`run ${id} sem snapshot (${gitDir})`);
    process.exit(1);
  }
  try {
    const cps = listCheckpoints(cfg.projectRoot, gitDir);
    if (rest.includes("--json")) {
      console.log(
        JSON.stringify(cps.map(({ n, phase, time, changed }) => ({ n, phase, time, changed }))),
      );
    } else if (!cps.length) {
      console.log("nenhum checkpoint neste run");
    } else {
      for (const c of cps) {
        const when = new Date(c.time * 1000).toISOString();
        console.log(`${c.n}\t${c.phase}\t${when}\t${c.changed} caminho(s)`);
      }
    }
    process.exit(0);
  } catch (e) {
    console.error(`Erro: ${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  }
} else if (cmd === "run" && rest.includes("--revert")) {
  // hx run --revert <runId> [--to <n>] [--dry-run] — SPEC-0013 Q25: desfaz só o que o run
  // mutou (snapshot → selo do fim do run); o que o usuário mudou depois é preservado.
  // SPEC-0015 C1: `--to <n>` volta ao checkpoint n (só o que mudou depois dele).
  const id = flag("--revert");
  if (!id) {
    console.error("uso: hx run --revert <runId> [--to <n>] [--dry-run]");
    process.exit(2);
  }
  try {
    assertRunId(id); // auditoria R7: o id vira caminho sob .ai/runs/
  } catch (e) {
    console.error((e as Error).message);
    process.exit(2);
  }
  const toRaw = flag("--to");
  const to = toRaw === undefined ? undefined : Number(toRaw);
  if (to !== undefined && !(Number.isInteger(to) && to > 0)) {
    console.error("uso: --to <n> com n inteiro ≥ 1 (veja hx checkpoints <runId>)");
    process.exit(2);
  }
  const dryRun = rest.includes("--dry-run");
  const cfg = await loadConfig(root);
  const gitDir = join(cfg.runsDir, id, SNAPSHOT_DIR);
  if (!existsSync(gitDir)) {
    console.error(`run ${id} sem snapshot (${gitDir})`);
    process.exit(1);
  }
  try {
    const plan = revertSnapshot(cfg.projectRoot, gitDir, {
      dryRun,
      ...(to !== undefined ? { to } : {}),
    });
    const head = dryRun ? "seriam restaurados (--dry-run)" : "restaurados";
    console.log(
      plan.reverted.length ? `${head}:\n${plan.reverted.join("\n")}` : "nada a restaurar",
    );
    if (plan.conflicts.length) {
      console.error(
        `alterados depois do run, preservados (não restaurados):\n${plan.conflicts.join("\n")}`,
      );
    }
    process.exit(plan.conflicts.length ? 1 : 0);
  } catch (e) {
    console.error(`Erro: ${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  }
} else if (cmd === "run" || cmd === "--headless" || rest.includes("--headless")) {
  const typedTask = cmd === "run" || cmd === "--headless" ? positional() : (cmd ?? positional());
  // SPEC-0015 G3: `--issue <n>` monta a tarefa TAREFA a partir da issue (pelo `gh`), antes de
  // qualquer efeito; `--pr` abre o PR rascunho depois do run; `--close` põe `Closes #n` no PR.
  let seed: Awaited<ReturnType<typeof issueSeed>>;
  try {
    seed = await issueSeed(rest, root);
  } catch (e) {
    console.error(`hx: ${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  }
  const task = seed
    ? typedTask
      ? `${seed.task}\n\n## Operator note\n${typedTask}`
      : seed.task
    : typedTask;
  if (!task) {
    console.error('uso: hx run "<tarefa>"  (ou: hx --headless "<tarefa>")');
    process.exit(2);
  }
  const yolo = yoloOrExit();
  const permissionMode = permissionModeOrExit();
  const budgetUsd = budgetUsdOrExit();
  const cfg = await loadConfig(root);
  // ADR-0048 sem timer: pricing.json ausente ou velho é renovado em segundo plano, sem esperar
  // (vale para o próximo run; a falha fica muda e segura a próxima tentativa por 6 h).
  void import("./cli-commands/prices.ts").then((p) =>
    p.refreshPricesIfStale({
      hxHome: globalConfigDir(),
      fetch: (url, init) => fetch(url, init),
      offline: rest.includes("--offline"),
    }),
  );
  if (budgetUsd !== undefined) (cfg.budget as { maxUsd: number }).maxUsd = budgetUsd;
  if (rest.includes("--no-review")) (cfg as { reviewEnabled: boolean }).reviewEnabled = false;
  // ADR-0044: `--integrate` liga `[integrate]` para este run; a fotografia do repositório sai
  // antes de qualquer edição (só o que aparecer depois é trabalho do run).
  if (rest.includes("--integrate")) cfg.integrate.enabled = true;
  const integrateModule = cfg.integrate.enabled
    ? await import("./orchestrator/integrate.ts")
    : undefined;
  const baseline = integrateModule ? await integrateModule.runBaseline(cfg.projectRoot) : undefined;
  // SPEC-0015 I1: imagens validadas (formato, existência, teto) antes de qualquer chamada ao modelo.
  let images: ImageAttachment[] = [];
  try {
    images = loadImages(flagAll("--image"), { maxBytes: cfg.llm.maxImageBytes });
  } catch (e) {
    console.error(`hx: ${e instanceof Error ? e.message : String(e)}`);
    process.exit(2);
  }
  await endpointUp(cfg);
  const resources = governOrExit(cfg, "run");
  // SPEC-0013 Q56: o `hx_start` do MCP escolhe o runId antes de lançar este processo.
  const runIdFlag = flag("--run-id");
  const orch = await Orchestrator.create(cfg, {
    yolo,
    resources,
    ...(permissionMode ? { permissionMode } : {}),
    ...(runIdFlag ? { runId: runIdFlag } : {}),
  });
  // ADR-0020: --spec SPEC-NNNN (implement: fecha a spec; spec: revisa a existente) e
  // --workflow <nome> (ex.: spec). O modo agêntico não passa por workflows.
  const specFlag = flag("--spec");
  const workflowFlag = flag("--workflow");
  if (rest.includes("--agentic") && (specFlag || workflowFlag)) {
    console.error("--spec e --workflow não se aplicam a --agentic");
    process.exit(2);
  }
  // SPEC-0013 Q36: --plan põe a fase PLAN antes do IMPLEMENT (só no workflow implement).
  const planFlag = rest.includes("--plan");
  if (planFlag && (rest.includes("--agentic") || (workflowFlag && workflowFlag !== "implement"))) {
    console.error(
      "--plan só se aplica ao workflow implement (não a --agentic nem a --workflow spec)",
    );
    process.exit(2);
  }
  if (workflowFlag && !orch.workflows.names().includes(workflowFlag)) {
    console.error(
      `workflow '${workflowFlag}' não existe. Disponíveis: ${orch.workflows.names().join(", ")}`,
    );
    process.exit(2);
  }
  // SPEC-0012: --ui marca a tarefa como de UI (carrega .ai/design.md inteiro).
  const code = await withInterruptTrap(orch, async (trap) => {
    let summary: Awaited<ReturnType<typeof orch.run>> | Awaited<ReturnType<typeof orch.runAgentic>>;
    try {
      summary = rest.includes("--agentic")
        ? await orch.runAgentic(task, { images })
        : await orch.run(task, {
            ui: rest.includes("--ui"),
            spec: specFlag,
            workflow: workflowFlag,
            images,
            ...(planFlag ? { plan: true } : {}),
          });
    } catch (e) {
      console.error(`Erro: ${e instanceof Error ? e.message : String(e)}`);
      await flushMemory(orch);
      return trap.exitCode(1);
    }
    console.log(`\n${JSON.stringify(summary, null, 2)}`);
    // Wait for observability exporters to flush before exiting
    const orchWithExporter = orch as { exporter?: { waitForPending(): Promise<void> } };
    if (orchWithExporter.exporter?.waitForPending) {
      await orchWithExporter.exporter.waitForPending();
    }
    await flushMemory(orch);
    // ADR-0044 (emenda 2026-10-21): o `pr-writer` escreve o texto do PR e do corpo do merge.
    const writer = (input: PrWriterInput) => orch.writePr(input);
    // SPEC-0015 G1: PR só depois do run, com o report dele; recusa (portões, branch) sai ≠ 0.
    // Com `[integrate] delivery = "pr"` o PR sai pela integração (um só PR, mesmas checagens).
    const prByIntegration = integrateModule !== undefined && cfg.integrate.delivery === "pr";
    if (rest.includes("--pr") && !prByIntegration) {
      const delivered = await deliverAfterRun(summary, {
        cwd: cfg.projectRoot,
        task,
        writer,
        ...(seed ? { seed } : {}),
      });
      if (delivered !== 0) return trap.exitCode(outcomeExit(summary.outcome) || delivered);
    }
    // ADR-0044: integração determinística (merge --no-ff, portões, push, limpeza) só com
    // `[integrate] enabled` ou `--integrate`; recusa ou falha sai ≠ 0 com o motivo.
    if (integrateModule && baseline) {
      const integration = await integrateModule.integrateRun({
        cfg,
        report: summary,
        baseline,
        log: orch.log,
        task,
        ...(seed ? { issue: seed.ref } : {}),
        deps: { writer },
      });
      const where = `${integration.branch ?? "?"} → ${integration.remote}/${integration.target}`;
      const warned = integration.warnings?.length
        ? ` [aviso: ${integration.warnings.join(", ")}]`
        : "";
      if (integration.status === "integrated") {
        console.log(
          `integrado: ${where} (merge ${integration.mergeCommit?.slice(0, 12)})${warned}`,
        );
      } else if (integration.status === "pr_opened") {
        const kind = integration.pr?.draft ? "PR rascunho aberto" : "PR aberto";
        console.log(`${kind}: ${integration.pr?.url} (${where})${warned}`);
      } else {
        console.error(
          `hx: integração ${integration.status} (${integration.reason}): ${integration.detail ?? ""} [${where}]`,
        );
        return trap.exitCode(outcomeExit(summary.outcome) || 1);
      }
    }
    return trap.exitCode(outcomeExit(summary.outcome));
  });
  process.exit(code);
} else {
  // SPEC-0014 R4: palavra solta que não é comando (`hx rnu`) é erro de digitação, não semente
  // da TUI; texto com espaço (`hx "corrige o bug"`) continua abrindo a TUI com o pedido.
  if (cmd && !cmd.startsWith("-") && !/\s/.test(cmd)) {
    const near = closestCommand(cmd);
    console.error(
      `hx: comando desconhecido '${cmd}'.${near ? ` Você quis dizer 'hx ${near}'?` : ""} Comandos: ${COMMANDS.join(", ")}. Uso de cada um: hx help`,
    );
    process.exit(2);
  }
  // ADR-0037: `hx` sem argumentos numa pasta sem hx oferece init + onboarding (só com TTY).
  if (!cmd) {
    const { needsSetup, offerSetup } = await import("./cli-commands/guided.ts");
    const { isInteractive, stdinAsker } = await import("./cli-commands/asker.ts");
    if (isInteractive() && needsSetup(root)) {
      const asker = stdinAsker();
      const code = await offerSetup(root, {
        tty: true,
        asker,
        init: (d) => initProject(d, {}),
        onboard: (d) => runOnboard(d, {}, asker),
      });
      asker.close?.();
      if (code !== null) process.exit(code);
    }
  }
  const seed = cmd && !cmd.startsWith("--") ? cmd : undefined;
  const cfg = await loadConfig(root);
  process.exit(await runTui(cfg, seed));
}
