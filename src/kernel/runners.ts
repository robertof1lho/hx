// paridade: reference/harness/kernel/runners.py
// Dois modos de executar um perfil de agente.
// - runtime = "model"        → AgentLoop: nós controlamos o loop, o modelo só completa.
// - runtime = "claude_agent" → `claude -p`: o Claude Code faz o loop inteiro com as
//   ferramentas dele. É a única forma sancionada de usar a ASSINATURA. Nunca passe
//   `--bare`: bare mode ignora o login da assinatura e exige ANTHROPIC_API_KEY.
//
// No modo `model` o recurso escasso é o dólar; no modo `claude_agent` sobre assinatura
// o recurso escasso é a COTA (limites de uso do plano). Por isso orçamentos separados.
import type { AgentProfile } from "../subagents/profiles.ts";
import type { ToolRegistry } from "../tools/registry.ts";
import { type Budget, type Spend, capFor } from "./budget.ts";
import type { EventLog } from "./events.ts";
import type { ImageAttachment } from "./images.ts";
import type { AgentResult } from "./loop.ts";

export interface Runner {
  run(
    profile: AgentProfile,
    tools: ToolRegistry,
    task: string,
    /** `images` (SPEC-0015 I1) só o AgentLoop usa; os runners do Claude Code ignoram. */
    opts?: { extraContext?: string; images?: ImageAttachment[] },
  ): Promise<AgentResult>;
}

export interface ClaudeRunnerOpts {
  binary?: string;
  permissionMode?: string;
  timeout?: number;
  cwd?: string;
  /** SPEC-0013 Q20.3: prazo absoluto (epoch ms) herdado do pai; vale o menor com `timeout`. */
  deadline?: number;
  /** Trilha S1: interrupção do run — mata o processo em curso e encerra `interrupted`. */
  cancel?: AbortSignal;
}

const INTERRUPTED: AgentResult = {
  ok: false,
  output: "interrupted by the user",
  iterations: 0,
  reason: "interrupted",
};

/** Mata o GRUPO do processo (o `claude -p` sobe subprocessos); cai para o pid sozinho. */
function killGroup(proc: { pid: number; kill(signal?: number | NodeJS.Signals): void }): void {
  try {
    process.kill(-proc.pid, "SIGKILL");
  } catch {
    proc.kill("SIGKILL"); // Windows / grupo já encerrado
  }
}

// Resultado bruto do subprocess `claude`. Isolado num método (`runProcess`) para que
// o resto de `run()` — parse do JSON, contabilidade de cota/custo — seja testável em
// qualquer OS sem invocar um binário real (espelha o seam de `sshSync`/`execSync`).
export interface ProcessResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

// `--output-format json` do Claude Code. total_cost_usd é ESTIMATIVA do cliente.
interface ClaudeCliPayload {
  result?: string;
  total_cost_usd?: number;
  num_turns?: number;
  session_id?: string;
}

function round(value: number, digits: number): number {
  const f = 10 ** digits;
  return Math.round(value * f) / f;
}

export class ClaudeAgentRunner implements Runner {
  private readonly log: EventLog;
  private readonly spend: Spend;
  private readonly budget: Budget;
  readonly binary: string;
  readonly permissionMode: string;
  readonly timeout: number;
  readonly cwd: string | undefined;
  readonly deadline: number | undefined;
  readonly cancel: AbortSignal | undefined;

  constructor(log: EventLog, spend: Spend, budget: Budget, opts: ClaudeRunnerOpts = {}) {
    this.log = log;
    this.spend = spend;
    this.budget = budget;
    this.binary = opts.binary ?? "claude";
    this.permissionMode = opts.permissionMode ?? "acceptEdits";
    this.timeout = opts.timeout ?? 900;
    this.cwd = opts.cwd;
    this.deadline = opts.deadline;
    this.cancel = opts.cancel;
  }

  available(): boolean {
    // shutil.which → Bun.which. Divergência: para um caminho ABSOLUTO sem extensão no
    // Windows, Bun.which devolve null onde shutil.which devolveria o caminho. Um binário
    // `claude` real (com .exe/.cmd, ou nome no PATH) resolve nos dois. Se uma task futura
    // passar um binary absoluto sem extensão, revisar aqui.
    return Bun.which(this.binary) != null;
  }

  // Seam: encapsula `Bun.spawn` + timeout + coleta de stdout/stderr. Sobrescrevível em
  // teste para devolver output canned. A implementação real fica exatamente como era.
  // `timeoutMs` já traz o menor entre o timeout próprio e o prazo do pai; `signal` (prazo
  // do `claude_api`, AbortSignal.timeout) também derruba o grupo inteiro.
  protected async runProcess(
    argv: string[],
    cwd?: string,
    timeoutMs: number = this.timeout * 1000,
    signal?: AbortSignal,
  ): Promise<ProcessResult> {
    const proc = Bun.spawn(argv, {
      cwd,
      stdout: "pipe",
      stderr: "pipe",
      env: process.env,
      detached: true,
      windowsHide: true,
    });
    let timedOut = false;
    const expire = () => {
      timedOut = true;
      killGroup(proc);
    };
    const timer = setTimeout(expire, timeoutMs);
    if (signal?.aborted) expire();
    else signal?.addEventListener("abort", expire, { once: true });
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    clearTimeout(timer);
    signal?.removeEventListener("abort", expire);
    return { exitCode, stdout, stderr, timedOut };
  }

  async run(
    profile: AgentProfile,
    _tools: ToolRegistry,
    task: string,
    opts: {
      extraContext?: string;
      deadline?: number;
      signal?: AbortSignal;
      cancel?: AbortSignal;
    } = {},
  ): Promise<AgentResult> {
    const cancel = opts.cancel ?? this.cancel;
    if (cancel?.aborted) {
      this.log.emit("interrupted", { agent: profile.name, tool: "claude_agent" });
      return { ...INTERRUPTED };
    }
    // Q20.3: o prazo efetivo é o menor entre o do construtor e o do run.
    const deadline = [this.deadline, opts.deadline]
      .filter((d): d is number => d !== undefined)
      .reduce<number | undefined>((a, d) => (a === undefined ? d : Math.min(a, d)), undefined);
    if (deadline !== undefined && Date.now() >= deadline) {
      this.log.emit("time_limit", { agent: profile.name, tool: "claude_agent" });
      return {
        ok: false,
        output: "run deadline (max_wall_seconds) exceeded",
        iterations: 0,
        reason: "time_limit",
      };
    }
    const cap = capFor(this.budget, "claude");
    if (cap !== undefined && cap > 0 && this.spend.subscriptionFor("claude") >= cap) {
      this.log.emit("subscription_quota_stop", {
        agent: profile.name,
        calls: this.spend.subscriptionFor("claude"),
      });
      return {
        ok: false,
        output: "cota de chamadas à assinatura esgotada",
        iterations: 0,
        reason: "subscription_quota_exceeded",
      };
    }
    if (!this.available()) {
      return {
        ok: false,
        output: `binário '${this.binary}' não encontrado no PATH`,
        iterations: 0,
        reason: "claude_cli_missing",
      };
    }

    const prompt = (opts.extraContext ? `${opts.extraContext}\n\n` : "") + task;
    const argv = [
      this.binary,
      "-p",
      prompt,
      "--output-format",
      "json",
      "--permission-mode",
      this.permissionMode,
    ];
    if (profile.systemPrompt) argv.push("--append-system-prompt", profile.systemPrompt);
    if (profile.tools.length) argv.push("--allowedTools", profile.tools.join(","));
    if (profile.model) argv.push("--model", profile.model);

    this.log.emit("claude_agent_start", {
      agent: profile.name,
      allowedTools: profile.tools,
      model: profile.model,
    });

    const ownMs = this.timeout * 1000;
    const leftMs =
      deadline === undefined ? Number.POSITIVE_INFINITY : Math.max(1, deadline - Date.now());
    const byDeadline = leftMs < ownMs;
    // Trilha S1: o abort do run derruba o grupo do processo como o prazo derruba.
    const signals = [opts.signal, cancel].filter((s): s is AbortSignal => s !== undefined);
    const { exitCode, stdout, stderr, timedOut } = await this.runProcess(
      argv,
      this.cwd,
      Math.min(ownMs, leftMs),
      signals.length > 1 ? AbortSignal.any(signals) : signals[0],
    );
    if (timedOut && cancel?.aborted) {
      this.log.emit("interrupted", { agent: profile.name, tool: "claude_agent" });
      return { ...INTERRUPTED };
    }
    if (timedOut) {
      const viaDeadline = byDeadline || opts.signal?.aborted === true;
      if (viaDeadline) this.log.emit("time_limit", { agent: profile.name, tool: "claude_agent" });
      return {
        ok: false,
        output: viaDeadline
          ? "run deadline (max_wall_seconds) exceeded"
          : `timed out after ${this.timeout}s`,
        iterations: 0,
        reason: viaDeadline ? "time_limit" : "timeout",
      };
    }

    this.spend.bumpSubscription("claude");

    let payload: ClaudeCliPayload;
    try {
      payload = JSON.parse(stdout || "{}") as ClaudeCliPayload;
    } catch {
      this.log.emit("claude_agent_bad_output", { exit: exitCode, stderr: stderr.slice(0, 300) });
      return {
        ok: false,
        output: (stdout || stderr || "").slice(0, 2000),
        iterations: 0,
        reason: "invalid_json",
      };
    }

    const output = payload.result ?? "";
    // Sobre assinatura você não é cobrado por token: isso é referência de grandeza,
    // não fatura — fica fora de max_usd (a cota é o teto: maxSubscriptionCalls).
    // Soma em `usdEquivalent` (= usd + usdSubscription). `total_cost_usd` já inclui
    // leitura/criação de cache pelos preços do cliente.
    const cost = Number(payload.total_cost_usd ?? 0) || 0;
    this.spend.usdSubscription += cost;
    this.log.emit("claude_agent_done", {
      agent: profile.name,
      exit: exitCode,
      usdEquivalent: round(cost, 4),
      turns: payload.num_turns,
      session: payload.session_id,
    });
    return {
      ok: exitCode === 0,
      output,
      iterations: Number(payload.num_turns ?? 1) || 1,
      reason: exitCode === 0 ? "completed" : "claude_cli_error",
    };
  }
}

export class ApiClaudeRunner implements Runner {
  private readonly inner: ClaudeAgentRunner;
  private readonly spend: Spend;
  private readonly deadline: number | undefined;
  private readonly cancel: AbortSignal | undefined;

  constructor(
    log: EventLog,
    spend: Spend,
    budget: Budget,
    opts: ClaudeRunnerOpts = {},
    inner?: ClaudeAgentRunner,
  ) {
    this.inner = inner ?? new ClaudeAgentRunner(log, spend, budget, opts);
    this.spend = spend;
    this.deadline = opts.deadline;
    this.cancel = opts.cancel;
  }

  available(): boolean {
    return this.inner.available();
  }

  async run(
    profile: AgentProfile,
    tools: ToolRegistry,
    task: string,
    opts: { extraContext?: string; deadline?: number } = {},
  ): Promise<AgentResult> {
    // Q20.3: prazo → AbortSignal.timeout; o inner derruba o grupo do processo ao abortar.
    const deadline = Math.min(
      this.deadline ?? Number.POSITIVE_INFINITY,
      opts.deadline ?? Number.POSITIVE_INFINITY,
    );
    const signal =
      deadline === Number.POSITIVE_INFINITY
        ? undefined
        : AbortSignal.timeout(Math.max(1, deadline - Date.now()));
    const res = await this.inner.run(profile, tools, task, {
      ...opts,
      ...(deadline === Number.POSITIVE_INFINITY ? {} : { deadline }),
      ...(signal ? { signal } : {}),
      ...(this.cancel ? { cancel: this.cancel } : {}),
    });
    // Aqui o custo É fatura: move de usdSubscription para usd (sem _lock — Bun
    // single-thread). O equivalente de API (usd + usdSubscription) não muda.
    const moved = this.spend.usdSubscription;
    this.spend.usdSubscription = 0;
    this.spend.addLlm({ inputTokens: 0, outputTokens: 0, costUsd: moved });
    this.spend.bumpSubscription("claude", -1);
    return res;
  }
}
