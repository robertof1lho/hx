// Funções puras de formatação da interface. Sem acesso ao DOM: importadas pela página e pelos testes.

const pad = (n) => String(n).padStart(2, "0");

/** Data e hora locais: `04/10/2026 14:30:05`. Entrada ISO inválida ou ausente vira `—`. */
export function formatDateTime(iso) {
  if (typeof iso !== "string") return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

/** Hora local: `14:30:05`. */
export function formatTime(iso) {
  if (typeof iso !== "string") return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

/** Duração em segundos: `5 s`, `2 min 5 s`, `1 h 2 min 5 s`. */
export function formatDuration(seconds) {
  if (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds < 0) return "—";
  const total = Math.round(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const parts = [];
  if (h > 0) parts.push(`${h} h`);
  if (h > 0 || m > 0) parts.push(`${m} min`);
  if (s > 0 || parts.length === 0) parts.push(`${s} s`);
  return parts.join(" ");
}

/** USD equivalente com 4 casas: `US$ 0,1235`. */
export function formatUsd(value) {
  if (typeof value !== "number" || !Number.isFinite(value)) return "—";
  return `US$ ${value.toFixed(4).replace(".", ",")}`;
}

/** Tokens com separador de milhar (ponto): `1.234.567`. */
export function formatTokens(value) {
  if (typeof value !== "number" || !Number.isFinite(value)) return "—";
  return String(Math.round(value)).replace(/\B(?=(\d{3})+(?!\d))/g, ".");
}

/** Classe do desfecho: `completed` | `failed` | `running` | `empty` | `unknown`. */
export function outcomeClass(outcome) {
  if (outcome === "completed" || outcome === "completed_unreviewed") return "completed";
  if (typeof outcome === "string" && (outcome.startsWith("halted_") || outcome.startsWith("failed_"))) return "failed";
  if (outcome === "running") return "running";
  if (outcome === "empty") return "empty";
  return "unknown";
}

const LABELS = {
  completed: "Concluído",
  failed: "Falhou",
  running: "Em andamento",
  empty: "Vazio",
};

/** Rótulo em texto do desfecho (nunca só cor). Desfecho desconhecido mostra o valor cru. */
export function outcomeLabel(outcome) {
  const cls = outcomeClass(outcome);
  if (cls === "unknown") return typeof outcome === "string" && outcome !== "" ? outcome : "Desconhecido";
  return LABELS[cls];
}

/** Evento da linha do tempo que merece destaque: fase com falha, review reprovado, ERROR:/BLOCKED:. */
export function isAlertEvent(event) {
  if (typeof event !== "object" || event === null) return false;
  const detail = typeof event.detail === "string" ? event.detail : "";
  if (event.kind === "phase_done") return /\bok=false\b/.test(detail);
  if (event.kind === "review") return /\bapproved=false\b/.test(detail);
  return /^(?:[^:]*: )?(?:ERROR|BLOCKED):/.test(detail);
}
