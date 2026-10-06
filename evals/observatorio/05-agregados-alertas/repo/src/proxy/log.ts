// Parser puro do log do CLIProxyAPI (journal short-iso). Nunca lança: linha ilegível = null.
//
// Linha gin:   `<iso> <host> <proc>[pid]: [data] [id] [nível] [gin_logger.go:N] 200 | 3.346s | <ip> | POST "/v1/messages"`
// Falha upstream: `… [conductor_execution.go:N] upstream execution failed: provider=<p> model=<m> auth=… duration=<d> err=<texto>`
//
// LIMITAÇÃO: o gin loga a requisição só quando ela termina. Requisições longas ainda em curso
// (gerações de minutos) não aparecem no log e, portanto, não entram em nenhum agregado.
import { redact } from "../vms/redact.ts";
import type { GinEntry, LogEvent, UpstreamFailure } from "./types.ts";

const LINE_RE = /^(\S+)\s+\S+\s+[^\s[]+\[\d+\]:\s+(.*)$/;
const GIN_RE = /\[gin_logger\.go:\d+\]\s+(\d{3})\s+\|\s*(\S+)\s*\|\s*\S+\s*\|\s*([A-Z]+)\s+"([^"]*)"/;
const UPSTREAM_RE =
  /\[[A-Za-z_]+\.go:\d+\]\s+upstream execution failed:\s+provider=(\S+)\s+model=(\S+)\s.*?\bduration=(\S+)\s+err=(.*)$/;
const IPV4_RE = /\b\d{1,3}(?:\.\d{1,3}){3}\b/g;
const IPV6_RE = /\b(?:[0-9A-Fa-f]{1,4}:){3,7}[0-9A-Fa-f]{1,4}\b/g;
const AUTH_FILE_RE = /\bauth_file=\S+/g;
const CRED_PATH_RE = /(?:\/[\w.@%+-]+)*\/auth\/\S+|\S+\.json\b/g;

export const ERR_MAX = 200;

// `0s`, `2ms`, `3.346s`, `1m38s`, `2m57s`, `1h2m3s` → ms. Sem unidade reconhecida = null.
export function parseDurationMs(s: string): number | null {
  const re = /(\d+(?:\.\d+)?)(ms|µs|us|ns|h|m|s)/g;
  const unit: Record<string, number> = { h: 3_600_000, m: 60_000, s: 1000, ms: 1, µs: 0.001, us: 0.001, ns: 0.000001 };
  let total = 0;
  let matched = 0;
  for (const m of s.matchAll(re)) {
    const mult = unit[m[2] ?? ""];
    if (mult === undefined) return null;
    total += Number(m[1]) * mult;
    matched += m[0].length;
  }
  return matched === s.length && matched > 0 ? Math.round(total) : null;
}

// `2026-10-05T13:54:53-0300` (systemd antigo) e `…-03:00` (novo).
export function parseIso(s: string): number | null {
  const t = Date.parse(s.replace(/([+-]\d{2})(\d{2})$/, "$1:$2"));
  return Number.isNaN(t) ? null : t;
}

// IPs, e-mails, caminhos de credencial e segredos fora; curto.
export function redactErr(err: string): string {
  return redact(err.replace(AUTH_FILE_RE, "auth_file=<redigido>").replace(CRED_PATH_RE, "<redigido>"))
    .replace(IPV6_RE, "<ip>")
    .replace(IPV4_RE, "<ip>")
    .trim()
    .slice(0, ERR_MAX);
}

export function parseLine(line: string): LogEvent | null {
  const head = LINE_RE.exec(line);
  if (head === null || head[1] === undefined || head[2] === undefined) return null;
  const t = parseIso(head[1]);
  if (t === null) return null;
  const msg = head[2];

  const g = GIN_RE.exec(msg);
  if (g !== null) {
    const latencyMs = parseDurationMs(g[2] ?? "");
    if (latencyMs === null) return null;
    const entry: GinEntry = {
      t,
      status: Number(g[1]),
      latencyMs,
      method: g[3] ?? "",
      route: (g[4] ?? "").split("?")[0] ?? "",
    };
    return { kind: "gin", entry };
  }

  const u = UPSTREAM_RE.exec(msg);
  if (u !== null) {
    const failure: UpstreamFailure = {
      t,
      provider: u[1] ?? "",
      model: u[2] ?? "",
      durationMs: parseDurationMs(u[3] ?? ""),
      erro: redactErr(u[4] ?? ""),
    };
    return { kind: "upstream", failure };
  }
  return null;
}

export function parseLog(text: string): LogEvent[] {
  const out: LogEvent[] = [];
  for (const raw of text.split("\n")) {
    const ev = parseLine(raw.replace(/\r$/, ""));
    if (ev !== null) out.push(ev);
  }
  return out;
}
