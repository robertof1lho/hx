// Regras de alerta do observatório: função pura sobre runs, VMs, proxies e gasto do dia.
import { nomeConta } from "../proxy/nome.ts";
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
// Falha alerta por 6 h; depois é histórico (tela de runs). Com 24 h o selo mostrava tentativas
// já resolvidas por outros meios (2026-10-05).
export const RUN_FALHOU_JANELA_MS = 6 * 3_600_000;
export const RUN_ABANDONADO_MS = 24 * 3_600_000;

function iso(ms: number): string {
  return new Date(ms).toISOString();
}

/** `until` ISO → "AAAA-MM-DD HH:MM UTC"; texto que não é data passa como veio. */
function ateUtc(until: string): string {
  const ms = Date.parse(until);
  return Number.isFinite(ms) ? `${iso(ms).slice(0, 16).replace("T", " ")} UTC` : until;
}

function motivoDegradacao(d: NonNullable<RunStat["degradacao"]>): string {
  const fora = d.unusable.map((u) => (u.ate !== null ? `${u.model} até ${ateUtc(u.ate)}` : u.model));
  return `revisão sem independência de família: pediu ${d.requested}, usou ${d.model}${
    fora.length > 0 ? `; indisponíveis: ${fora.join(", ")}` : ""
  }`;
}

function textoSinal(s: NonNullable<RunStat["semProgresso"]>[number]): string {
  switch (s.sinal) {
    case "correct_sem_mudanca":
      return `CORRECT sem mudança (checkpoint ${s.detalhe}, changed=0)`;
    case "escalonamento_pulado":
      return `escalonamento pulado: nenhum modelo mais forte que ${s.detalhe}`;
    case "reprovacoes_seguidas":
      return "2 revisões seguidas reprovadas";
  }
}

/** Até quantos caminhos bloqueados o motivo cita (o resto vira "+N"). */
export const BLOQUEADOS_MAX = 5;

/** Emenda ADR-0024 do hx: os caminhos bloqueados primeiro, para caberem na linha da TUI. */
function motivoAutoridade(bloqueados: string[]): string {
  if (bloqueados.length === 0) {
    return ": a correção precisa de autoridade (gerente ou operador); veja needsAuthority no report";
  }
  const shown = bloqueados.slice(0, BLOQUEADOS_MAX).join(", ");
  const mais = bloqueados.length > BLOQUEADOS_MAX ? ` +${bloqueados.length - BLOQUEADOS_MAX}` : "";
  return `: bloqueado sem autoridade: ${shown}${mais} (precisa do gerente ou do operador)`;
}

export function computeAlerts(input: AlertInput): Alerta[] {
  const { now } = input;
  const out: Alerta[] = [];

  // Falha "refeita": um run posterior da mesma tarefa, no mesmo projeto, terminou `completed`.
  const refeitaDepois = (r: RunStat): boolean =>
    r.tarefa !== "" &&
    input.runs.some(
      (o) =>
        o.projeto === r.projeto &&
        o.tarefa === r.tarefa &&
        o.outcome === "completed" &&
        (o.startedAt ?? 0) > (r.startedAt ?? 0),
    );

  for (const r of input.runs) {
    const last = r.lastEventAt;
    if (last === null) continue;
    const alvo = `${r.projeto}/${r.runId}`;
    // Pausado por `hx pause`: o silêncio é o esperado (processo congelado, vivo).
    if (r.paused === true && !r.ended) {
      // sem alerta de parado/abandonado
    } else if (!r.ended && now - last > RUN_ABANDONADO_MS) {
      // Mudo há mais de um dia sem run_end: o processo morreu. Um aviso só, não "parado" para sempre.
      out.push({
        nivel: "atencao",
        tipo: "run_abandonado",
        alvo,
        motivo: `sem run_end e sem eventos há ${Math.floor((now - last) / 3_600_000)} h (processo morto?)`,
        desde: iso(last),
      });
    } else if (!r.ended && now - last > RUN_PARADO_MS) {
      out.push({
        nivel: "atencao",
        tipo: "run_parado",
        alvo,
        motivo: `sem eventos há ${Math.floor((now - last) / 60_000)} min`,
        desde: iso(last),
      });
    }
    if (
      r.outcome !== null &&
      (r.outcome.startsWith("halted_") || r.outcome.startsWith("failed_")) &&
      r.outcome !== "halted_user" && // parada pedida pelo operador, não falha
      now - last <= RUN_FALHOU_JANELA_MS &&
      !refeitaDepois(r)
    ) {
      out.push({
        nivel: "critico",
        tipo: "run_falhou",
        alvo,
        motivo: `${r.outcome}${r.failureClass !== null ? ` (${r.failureClass})` : ""}${
          // emenda ADR-0024: o laço de correção parou por bloqueio, não por erro do agente
          r.outcome === "halted_needs_authority" ? motivoAutoridade(r.bloqueados ?? []) : ""
        }`,
        desde: iso(last),
      });
    }
    // Revisão degradada e correção sem progresso: mesma janela das falhas (6 h desde o último evento).
    if (now - last <= RUN_FALHOU_JANELA_MS) {
      if (r.degradacao !== undefined) {
        out.push({
          nivel: "atencao",
          tipo: "revisao_degradada",
          alvo,
          motivo: motivoDegradacao(r.degradacao),
          desde: iso(r.degradacao.desde ?? last),
        });
      }
      const sinais = r.semProgresso ?? [];
      if (sinais.length > 0) {
        const primeiro = sinais.reduce<number | null>((m, s) => (s.ts !== null && (m === null || s.ts < m) ? s.ts : m), null);
        out.push({
          nivel: "atencao",
          tipo: "correcao_sem_progresso",
          alvo,
          motivo: `${sinais.map(textoSinal).join("; ")} — desfecho: ${r.outcome ?? (r.ended ? "desconhecido" : "em andamento")}`,
          desde: iso(primeiro ?? last),
        });
      }
    }
  }

  for (const p of input.proxies) {
    const semCota = (p.contas ?? []).filter(
      (c) => c.status.includes("usage_limit_reached") || c.mensagem.includes("usage_limit_reached"),
    );
    if (p.estado === "fora" || p.estado === "chave recusada" || p.estado === "degradado") {
      // A conta sem cota costuma ser o próprio motivo do "degradado": um alerta só, com o motivo junto.
      const cota =
        semCota.length > 0 && !p.motivo.includes("sem cota")
          ? ` — sem cota (usage_limit_reached): ${semCota.map((c) => nomeConta(c.conta, p.contas ?? [])).join(", ")}` : "";
      out.push({
        nivel: p.estado === "degradado" ? "atencao" : "critico",
        tipo: "proxy",
        alvo: p.name,
        motivo: `${p.motivo !== "" ? `${p.estado}: ${p.motivo}` : p.estado}${cota}`,
        desde: iso(now),
      });
      continue;
    }
    for (const c of semCota) {
      {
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
