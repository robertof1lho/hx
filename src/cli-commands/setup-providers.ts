// decisão: ADR-0045 (o hx setup gerencia o CLIProxy), ADR-0046 (o shim mora no hx)
// O menu de provedores do `hx setup` e o caminho gerenciado: OpenAI, Claude e Gemini entram por
// login OAuth no CLIProxy; OpenRouter e NVIDIA NIM, por chave, como provedores extras do shim.
// Em todos os casos o hx fala com o shim (`127.0.0.1:8788/openai/v1`, `$HX_PROXY_KEY`). "Outro
// endpoint OpenAI-compatível" devolve null: o setup segue o fluxo direto de antes (URL, chave).
import type { Asker, SelectOption } from "./asker.ts";
import {
  PROVIDERS,
  PROXY_KEY_ENV,
  type Provider,
  type ProviderId,
  type ProxyDeps,
  connectedProviders,
  ensureProxy,
  loginProvider,
  providerOf,
  proxyKeyWorks,
  proxyPaths,
} from "./cliproxy.ts";
import {
  enableExtraProvider,
  ensureShim,
  findUpstreamKey,
  shimBaseUrl,
  shimPaths,
} from "./shim-service.ts";

export type Choice = ProviderId | "openrouter" | "nvidia" | "direct";

/** `--provider`: os do menu e os do submenu "Outro provedor". */
export function choiceOf(name: string): Choice | null {
  const n = name.trim().toLowerCase();
  if (n === "openrouter" || n === "nvidia") return n;
  if (n === "other" || n === "outro" || n === "direct") return "direct";
  return providerOf(n)?.id ?? null;
}

/** Família de modelo de cada provedor de login (para sugerir main e juiz). */
export const FAMILY_OF: Record<ProviderId, string> = {
  openai: "openai",
  claude: "anthropic",
  gemini: "google",
};

function pickNumber(answer: string, n: number, dflt: number): number {
  const k = Number(answer.trim());
  return Number.isInteger(k) && k >= 1 && k <= n ? k : dflt;
}

/**
 * Uma escolha numa lista: com a TUI, setas (`select`); sem ela, as opções numeradas e o número
 * digitado. Devolve o índice (0-based); Enter vazio = `dflt`.
 */
export async function choose(
  asker: Asker,
  out: (l: string) => void,
  title: string,
  options: readonly SelectOption[],
  dflt: number,
): Promise<number> {
  if (asker.select) {
    const a = await asker.select(title, options, { initial: dflt });
    return "index" in a ? a.index : dflt;
  }
  out(title);
  options.forEach((o, i) => out(`  ${i + 1}. ${o.label}${o.hint ? `   ${o.hint}` : ""}`));
  return pickNumber(await asker.ask(`escolha [${dflt + 1}]: `), options.length, dflt + 1) - 1;
}

/** "✓ 1 conta" / "— sem login", ao lado de cada provedor. */
export function accountHint(n: number | undefined): string | undefined {
  if (n === undefined) return undefined;
  return n ? `✓ ${n} conta${n > 1 ? "s" : ""}` : "— sem login";
}

/**
 * O menu do `hx setup`, e o submenu de "Outro provedor". `connected`: contas no CLIProxy por
 * provedor, para mostrar ao lado (ausente = sem dica).
 */
export async function askChoice(
  asker: Asker,
  out: (l: string) => void,
  connected?: Record<ProviderId, number>,
): Promise<Choice> {
  const k = await choose(
    asker,
    out,
    "Qual provedor de LLM?",
    [
      ...PROVIDERS.map((p) => {
        const hint = accountHint(connected?.[p.id]);
        return hint ? { label: p.label, hint } : { label: p.label };
      }),
      { label: "Outro provedor", hint: "OpenRouter, NVIDIA NIM ou um endpoint OpenAI-compatível" },
    ],
    0,
  );
  const provider = PROVIDERS[k];
  if (provider) return provider.id;
  const o = await choose(
    asker,
    out,
    "Outro provedor:",
    [
      { label: "OpenRouter", hint: "só modelos :free, pelo shim" },
      { label: "NVIDIA NIM", hint: "pelo shim" },
      { label: "Outro endpoint OpenAI-compatível", hint: "direto, sem shim" },
    ],
    2,
  );
  return o === 0 ? "openrouter" : o === 1 ? "nvidia" : "direct";
}

export interface ManagedDeps {
  proxy: ProxyDeps;
  hxHome: string;
  hx: readonly string[];
  /** Ausente = sem perguntas (flags/`--yes`): nada de segundo provedor nem de refazer login. */
  asker?: Asker;
  askSecret: (prompt: string) => Promise<string>;
  out: (line: string) => void;
  err: (line: string) => void;
}

export interface ManagedResult {
  llmUrl: string;
  llmKeyEnv: string;
  /** A chave do hx no shim (vai para o `.env` do projeto). */
  key: string;
  /** Famílias conectadas, a do provedor escolhido primeiro (main), as outras para os juízes. */
  families: string[];
}

/**
 * Configura CLIProxy (se o provedor pede login) e shim e devolve o endpoint do hx. null = falhou
 * (as linhas já foram impressas).
 */
export async function setupManaged(
  choice: Exclude<Choice, "direct">,
  deps: ManagedDeps,
): Promise<ManagedResult | null> {
  const { out, err, proxy } = deps;
  const paths = proxyPaths(proxy);
  const shim = shimPaths(deps.hxHome, proxy.homeDir);
  const families: string[] = [];
  let upstreamKey = "";

  if (choice === "openrouter" || choice === "nvidia") {
    const label = choice === "openrouter" ? "OpenRouter" : "NVIDIA NIM";
    const key = (await deps.askSecret(`chave da API do ${label} (fica em ${shim.env}): `)).trim();
    if (!key) {
      err(`hx setup: sem a chave do ${label} não há o que configurar`);
      return null;
    }
    enableExtraProvider(shim, choice, key);
    out(`✓ ${label} ligado no shim`);
    // O CLIProxy de antes (se houver) segue como upstream: a chave dele só é achada, nunca pedida.
    upstreamKey = await findUpstreamKey(proxy, shim);
  } else {
    const ensured = await ensureProxy(proxy, paths);
    for (const l of ensured.lines) out(l);
    if (!ensured.ok) return null;
    upstreamKey = await findUpstreamKey(proxy, shim, ensured.key);
    if (!upstreamKey) {
      const typed = (
        await deps.askSecret("chave do CLIProxy (a de api-keys no config.yaml dele): ")
      ).trim();
      if (!(await proxyKeyWorks(proxy, typed))) {
        err("hx setup: essa chave não abre o /v1/models do CLIProxy");
        return null;
      }
      upstreamKey = typed;
    }
    const queue: Provider[] = PROVIDERS.filter((p) => p.id === choice);
    while (queue.length) {
      const provider = queue.shift() as Provider;
      const connected = connectedProviders(paths.authDir)[provider.id] > 0;
      const redo =
        connected && deps.asker
          ? await deps.asker.confirm(
              "setup",
              `${provider.label} já está conectado. Refazer o login? [s/N]`,
              false,
            )
          : false;
      if (!connected || redo) {
        // O login usa o terminal: o asker do setup o solta depois das instruções e o retoma no fim.
        const a = deps.asker;
        const r = await loginProvider(proxy, paths, provider, {
          managed: ensured.managed,
          out,
          ...(a?.note ? { note: (t: string, l: readonly string[]) => a.note?.(t, l) } : {}),
          ...(a?.pause ? { pause: () => a.pause?.() } : {}),
          ...(a?.resume ? { resume: () => a.resume?.() } : {}),
        });
        (r.ok ? out : err)(`${r.ok ? "✓" : "✗"} ${r.message}`);
        if (!r.ok) return null;
      } else out(`✓ ${provider.label} já conectado`);
      families.push(FAMILY_OF[provider.id]);
      // Juízes de outra família (ADR-0030): oferece um segundo provedor quando só há um.
      const now = connectedProviders(paths.authDir);
      const others = PROVIDERS.filter((p) => p.id !== choice && now[p.id] === 0);
      const anyOther = PROVIDERS.some((p) => p.id !== choice && now[p.id] > 0);
      if (provider.id === choice && !anyOther && others.length && deps.asker) {
        const k = await choose(
          deps.asker,
          out,
          "Os juízes revisam melhor com um modelo de outra família. Conectar mais um provedor?",
          [
            ...others.map((p) => ({ label: p.label })),
            { label: `Não, seguir só com ${provider.label}` },
          ],
          others.length,
        );
        const extra = others[k];
        if (extra) queue.push(extra);
      }
    }
    const now = connectedProviders(paths.authDir);
    for (const p of PROVIDERS)
      if (now[p.id] > 0 && !families.includes(FAMILY_OF[p.id])) families.push(FAMILY_OF[p.id]);
  }

  const s = await ensureShim(proxy, shim, { hx: deps.hx, hxHome: deps.hxHome, upstreamKey });
  for (const l of s.lines) out(l);
  if (!s.ok) return null;
  return { llmUrl: shimBaseUrl(), llmKeyEnv: PROXY_KEY_ENV, key: s.key, families };
}
