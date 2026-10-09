// `hx doctor`: problemas em português simples, cada um com UMA ação concreta, e a disponibilidade
// dos modelos em uso (sondagem). A forma técnica (chave de config, status HTTP) fica no `--json`
// e no `--verbose`; a linha simples é a que o operador lê.
import { type ChainAdvice, type ModelProbe, formatReset } from "../kernel/model-probe.ts";

/** Uma falha do doctor: a linha simples (stderr) e a técnica (`--json`, `--verbose`). */
export interface DoctorProblem {
  simples: string;
  tecnico: string;
}

export const ACAO_MODELO = "rode `hx onboard` ou troque o modelo em .hx/config.toml";

export function gatesProblem(): DoctorProblem {
  return {
    simples:
      "verificação: nenhum comando configurado para conferir o trabalho (ex.: os testes) — rode `hx onboard` para configurar automaticamente",
    tecnico:
      "portões: nenhum em [validation].gates — declare [[validation.gates]] (ex.: o comando de teste) ou [validation] allow_no_gates = true",
  };
}

export function keyProblem(apiKeyEnv: string): DoctorProblem {
  return {
    simples: `chave do proxy: a variável $${apiKeyEnv} está vazia — coloque nela a chave do CLIProxy (por exemplo no arquivo .env) e rode de novo`,
    tecnico: `chave do LLM: $${apiKeyEnv} vazia — exporte a variável ou ajuste [llm].api_key_env`,
  };
}

/** Falha do `GET /models` (mensagem técnica do `listModels`) em português simples. */
export function proxyProblem(
  failureClass: "config" | "provider",
  message: string,
  apiKeyEnv: string,
): DoctorProblem {
  const tecnico = `proxy: ${message}`;
  if (failureClass === "config") {
    return {
      simples: `proxy: o CLIProxy recusou a chave — confira o valor de $${apiKeyEnv} (o mesmo de api-keys no config do proxy)`,
      tecnico,
    };
  }
  if (/inacessível/.test(message)) {
    return {
      simples: "proxy: o CLIProxy não respondeu — suba o CLIProxy e rode `hx doctor` de novo",
      tecnico,
    };
  }
  return {
    simples:
      "proxy: o CLIProxy respondeu com erro — tente de novo em alguns minutos; se persistir, reinicie o CLIProxy",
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
    simples: `modelo: o proxy não oferece nenhum modelo de ${ownerName(owner)} (${models.join(", ")}) — ${ACAO_MODELO}`,
    tecnico: `modelo: ${tecnico}`,
  };
}

/** Estado de um modelo em palavras: `ok`, `sem cota até 31/10/2026 08:41`, `não servido`… */
export function probeText(p: ModelProbe, verbose = false): string {
  const base =
    p.status === "sem cota"
      ? `sem cota${p.resetAt !== undefined ? ` até ${formatReset(p.resetAt)}` : ""}`
      : p.status === "não servido"
        ? "não servido pelo proxy"
        : p.status === "erro"
          ? `erro (${/^sem resposta|^falha de conexão/.test(p.detail) ? p.detail : "o proxy respondeu com falha"})`
          : "ok";
  return verbose && p.status !== "ok" ? `${base} [${p.detail}]` : base;
}

/** ADR-0030: a marca de um juiz servido pela família do implementador (`prefer`). */
export const SEM_INDEPENDENCIA = "julgamento sem independência de família";

/** `[models] family_guard` em português simples, para a linha `juízes:` do doctor. */
export function familyGuardText(mode: "strict" | "prefer"): string {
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
