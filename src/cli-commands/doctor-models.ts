// `hx doctor`: problemas em português simples, cada um com UMA ação concreta, e a disponibilidade
// dos modelos em uso (sondagem). A forma técnica (chave de config, status HTTP) fica no `--json`
// e no `--verbose`; a linha simples é a que o operador lê.
import { reloginCommand } from "../kernel/cooldown.ts";
import { endpointName } from "../kernel/endpoint.ts";
import type { FamilyGuardMode } from "../kernel/model-family.ts";
import { type ChainAdvice, type ModelProbe, formatReset } from "../kernel/model-probe.ts";
import type { BlockedJudge } from "../kernel/preflight.ts";

/** Uma falha do doctor: a linha simples (stderr) e a técnica (`--json`, `--verbose`). */
export interface DoctorProblem {
  simples: string;
  tecnico: string;
}

export const ACAO_MODELO = "rode `hx onboard` ou troque o modelo em .hx/config.toml";

/** `detected`: portões que o `detectStack` já enxerga no projeto; com eles a linha diz o que pôr. */
export function gatesProblem(
  detected: readonly { name: string; cmd: string }[] = [],
): DoctorProblem {
  if (detected.length > 0) {
    const cmds = detected.map((g) => `\`${g.cmd}\``).join(", ");
    const toml = detected
      .map(
        (g) =>
          `[[validation.gates]] name = ${JSON.stringify(g.name)} cmd = ${JSON.stringify(g.cmd)}`,
      )
      .join(" ");
    return {
      simples: `verificação: nenhum comando configurado para conferir o trabalho — o hx detectou ${cmds}: rode \`hx onboard\` ou acrescente em .hx/config.toml ${toml}`,
      tecnico: `portões: nenhum em [validation].gates; detectados ${cmds} — declare ${toml} ou [validation] allow_no_gates = true`,
    };
  }
  return {
    simples:
      "verificação: nenhum comando configurado para conferir o trabalho (ex.: os testes) — rode `hx onboard` para configurar automaticamente",
    tecnico:
      "portões: nenhum em [validation].gates — declare [[validation.gates]] (ex.: o comando de teste) ou [validation] allow_no_gates = true",
  };
}

export function keyProblem(apiKeyEnv: string, baseUrl: string): DoctorProblem {
  return {
    simples: `chave do LLM: a variável $${apiKeyEnv} está vazia — coloque nela a chave do endpoint de LLM (${baseUrl.replace(/\/+$/, "")}) (por exemplo no arquivo .env) ou troque a variável em [llm].api_key_env, e rode de novo`,
    tecnico: `chave do LLM: $${apiKeyEnv} vazia — exporte a variável ou ajuste [llm].api_key_env`,
  };
}

/** `host:porta` de um endpoint nesta máquina (127.0.0.1, localhost, ::1); null para os de rede. */
export function localAddress(baseUrl: string): string | null {
  try {
    const u = new URL(baseUrl);
    if (!["127.0.0.1", "localhost", "[::1]", "0.0.0.0"].includes(u.hostname)) return null;
    const port = u.port || (u.protocol === "https:" ? "443" : "80");
    return `${u.hostname}:${port}`;
  } catch {
    return null;
  }
}

/** Falha do `GET /models` (mensagem técnica do `listModels`) em português simples. */
export function proxyProblem(
  failureClass: "config" | "provider",
  message: string,
  apiKeyEnv: string,
  baseUrl: string,
): DoctorProblem {
  const tecnico = `llm: ${message}`;
  const quem = endpointName(baseUrl);
  if (failureClass === "config") {
    return {
      simples: `llm: ${quem} recusou a chave em $${apiKeyEnv} — confira o valor da variável ([llm].api_key_env) e, se o provedor usa outro cabeçalho, [llm].auth_header`,
      tecnico,
    };
  }
  if (/inacessível/.test(message)) {
    const local = localAddress(baseUrl);
    return {
      simples: local
        ? `llm: nada escuta em ${local}, onde está ${quem} — o servidor do endpoint não está rodando: suba-o (ou declare o comando que o sobe em [llm].start_cmd, e o hx o sobe sozinho) e rode \`hx doctor\` de novo`
        : `llm: ${quem} não respondeu — confira [llm].base_url e se o endpoint está no ar, e rode \`hx doctor\` de novo`,
      tecnico,
    };
  }
  return {
    simples: `llm: ${quem} respondeu com erro — tente de novo em alguns minutos; se persistir, confira o endpoint e [llm].base_url`,
    tecnico,
  };
}

export function bunProblem(tecnico: string, current: string, min: string): DoctorProblem {
  return {
    simples: `bun: versão ${current} abaixo da mínima ${min} — rode \`bun upgrade\``,
    tecnico: `bun: ${tecnico}`,
  };
}

/** `perfil reviewer` → `reviewer`; `[models].main` → `main`. */
export function ownerName(owner: string): string {
  return owner.replace(/^perfil /, "").replace(/^\[models\]\./, "");
}

export function missingChainProblem(owner: string, models: readonly string[], tecnico: string) {
  return {
    simples: `modelo: o endpoint de LLM não oferece nenhum modelo de ${ownerName(owner)} (${models.join(", ")}) — ${ACAO_MODELO}`,
    tecnico: `modelo: ${tecnico}`,
  };
}

/** Estado de um modelo em palavras: `ok`, `sem cota até 31/10/2026 08:41`, `não servido`… */
export function probeText(p: ModelProbe, verbose = false): string {
  const base =
    p.status === "sem cota"
      ? `sem cota${p.resetAt !== undefined ? ` até ${formatReset(p.resetAt)}` : ""}`
      : p.status === "sem login"
        ? `login da conta venceu no CLIProxy — rode \`${reloginCommand(p.model)}\``
        : p.status === "não servido"
          ? "não servido pelo endpoint"
          : p.status === "erro"
            ? `erro (${/^sem resposta|^falha de conexão/.test(p.detail) ? p.detail : "o endpoint respondeu com falha"})`
            : "ok";
  return verbose && p.status !== "ok" ? `${base} [${p.detail}]` : base;
}

/** ADR-0030: a marca de um juiz servido pela família do implementador (`prefer`). */
export const SEM_INDEPENDENCIA = "julgamento sem independência de família";

/** `[models] family_guard` em português simples, para a linha `juízes:` do doctor. */
export function familyGuardText(mode: FamilyGuardMode): string {
  if (mode === "model")
    return 'seguem a cadeia de modelos na ordem e nunca usam o modelo do main; juiz da mesma família do main fica marcado como "julgamento sem independência de família" e a revisão ganha o painel de outra família (family_guard = "model")';
  return mode === "prefer"
    ? 'preferem outra família de modelo; se nenhuma responder, usam um modelo diferente da família do main e o run fica marcado como "julgamento sem independência de família" (family_guard = "prefer")'
    : 'só julgam com outra família de modelo; se nenhuma responder, o juiz falha e o run para (family_guard = "strict")';
}

/** Linha de um primário inutilizável: a reserva que o hx vai usar, ou a ação. */
export function adviceText(a: ChainAdvice): string {
  const quem = a.owners.map(ownerName).join(", ");
  const tail = a.fallback
    ? `o hx vai usar ${a.fallback}${a.degraded ? ` (${SEM_INDEPENDENCIA})` : ""}`
    : `sem alternativa — ${ACAO_MODELO}`;
  return `${a.model} (${quem}) ${probeText(a.probe)}; ${tail}`;
}

export function adviceProblem(a: ChainAdvice): DoctorProblem {
  return {
    simples: `modelo: ${adviceText(a)}`,
    tecnico: `modelo: nenhum modelo da cadeia de ${a.owners.join(", ")} respondeu à sondagem (${a.model}: ${a.probe.detail})`,
  };
}

/**
 * ADR-0030: juízes (`avoid_family: implementer`) sem modelo que a guarda de família aceite — o
 * run morreria no REVIEW (`BLOCKED: agente 'reviewer' … sem modelo permitido`). Uma linha só,
 * com os perfis, o porquê e as três saídas.
 */
export function judgesProblem(
  blocked: readonly BlockedJudge[],
  mainModel: string,
  familyGuard: FamilyGuardMode,
): DoctorProblem {
  const nomes = blocked.map((b) => b.profile).join(", ");
  const familiaDesconhecida = blocked.some((b) => b.reason === "implementer_family_unknown");
  const porque = familiaDesconhecida
    ? `a família de ${mainModel} (main) é desconhecida, então nenhum juiz prova independência`
    : familyGuard === "strict"
      ? `com family_guard = "strict" o juiz precisa de um modelo de outra família que não a de ${mainModel} (main)`
      : familyGuard === "model"
        ? `com family_guard = "model" o juiz precisa de um modelo de família conhecida diferente de ${mainModel} (main)`
        : `o juiz precisa de um modelo diferente de ${mainModel} (main), de preferência de outra família`;
  const exemplo = blocked[0]?.profile ?? "reviewer";
  return {
    simples: `juízes: ${nomes} sem modelo permitido — ${porque}; mapeie-os em [models.profiles] (ex.: ${exemplo} = "<outro modelo>"), declare famílias em [model_families] ou desligue a revisão (hx run --no-review ou [validation] review_enabled = false)`,
    tecnico: `juízes: ${blocked.map((b) => `${b.profile} (${b.models.join(" → ")}: ${b.reason})`).join("; ")} — nenhum candidato passa pela guarda de família (ADR-0030, family_guard = "${familyGuard}", main = ${mainModel})`,
  };
}
