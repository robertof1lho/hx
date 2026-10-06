// Regras de alerta do observatório: função pura sobre runs, VMs, proxies e gasto do dia.
import type { RunStat } from "./index";

export type NivelAlerta = "critico" | "atencao";

export interface Alerta {
  nivel: NivelAlerta;
  tipo: string;
  alvo: string;
  motivo: string;
  /** ISO 8601 do momento em que a condição começou (ou do instante da avaliação quando desconhecido). */
  desde: string;
}

export interface AlertConta {
  conta: string;
  status: string;
  mensagem: string;
  indisponivel: boolean;
}

export interface AlertInput {
  runs: RunStat[];
  vms: { name: string; estado: string; motivo: string }[];
  proxies: { name: string; estado: string; motivo: string; contas?: AlertConta[] }[];
  usdHoje: number;
  usdDia: number;
  now: number;
}

export const RUN_PARADO_MS = 30 * 60_000;
export const RUN_FALHOU_JANELA_MS = 24 * 3_600_000;

function iso(ms: number): string {
  return new Date(ms).toISOString();
}

export function computeAlerts(input: AlertInput): Alerta[] {
  const { now } = input;
  const out: Alerta[] = [];

  for (const r of input.runs) {
    const last = r.lastEventAt;
    if (last === null) continue;
    const alvo = `${r.projeto}/${r.runId}`;
    if (!r.ended && now - last > RUN_PARADO_MS) {
      out.push({
        nivel: "atencao",
        tipo: "run_parado",
        alvo,
        motivo: `sem eventos há ${Math.floor((now - last) / 60_000)} min`,
        desde: iso(last),
      });
    }
    if (r.outcome !== null && (r.outcome.startsWith("halted_") || r.outcome.startsWith("failed_")) && now - last <= RUN_FALHOU_JANELA_MS) {
      out.push({
        nivel: "critico",
        tipo: "run_falhou",
        alvo,
        motivo: `${r.outcome}${r.failureClass !== null ? ` (${r.failureClass})` : ""}`,
        desde: iso(last),
      });
    }
  }

  for (const p of input.proxies) {
    if (p.estado === "fora" || p.estado === "chave recusada" || p.estado === "degradado") {
      out.push({
        nivel: p.estado === "degradado" ? "atencao" : "critico",
        tipo: "proxy",
        alvo: p.name,
        motivo: p.motivo !== "" ? `${p.estado}: ${p.motivo}` : p.estado,
        desde: iso(now),
      });
    }
    for (const c of p.contas ?? []) {
      if (c.status.includes("usage_limit_reached") || c.mensagem.includes("usage_limit_reached")) {
        out.push({
          nivel: "atencao",
          tipo: "proxy_conta",
          alvo: `${p.name}/${c.conta}`,
          motivo: "usage_limit_reached",
          desde: iso(now),
        });
      }
    }
  }

  for (const v of input.vms) {
    if (v.estado === "inacessível" || v.estado === "degradada") {
      out.push({
        nivel: v.estado === "degradada" ? "atencao" : "critico",
        tipo: "vm",
        alvo: v.name,
        motivo: v.motivo !== "" ? `${v.estado}: ${v.motivo}` : v.estado,
        desde: iso(now),
      });
    }
  }

  if (input.usdHoje > input.usdDia) {
    out.push({
      nivel: "atencao",
      tipo: "gasto_dia",
      alvo: "gasto",
      motivo: `US$ ${input.usdHoje.toFixed(2)} hoje, acima do limite de US$ ${input.usdDia.toFixed(2)}`,
      desde: iso(now),
    });
  }

  const rank = (a: Alerta): number => (a.nivel === "critico" ? 0 : 1);
  return out.sort((a, b) => rank(a) - rank(b) || a.desde.localeCompare(b.desde));
}
