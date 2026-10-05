// Script de leitura enviado por ssh (argumento único). Só leitura: nada de escrita, nada de
// controle de serviços. Os nomes vêm do config e são validados antes de entrar no texto.
import type { VmProjectConfig } from "./types.ts";

export const NAME_RE = /^[A-Za-z0-9@._-]+$/;

// Aspas simples seguras para o shell.
export function shq(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

// `~/resto` → `"$HOME"/'resto'`; `~` → `"$HOME"`; o resto fica entre aspas simples.
export function dirExpr(dir: string): string {
  if (dir === "~") return '"$HOME"';
  if (dir.startsWith("~/")) return `"$HOME"/${shq(dir.slice(2))}`;
  return shq(dir);
}

// Pedido do trecho do journal de um proxy (ex.: `cliproxy`) desde a última coleta.
export interface ProxyLogRequest {
  unit: string;
  scope: "user" | "system";
  // Instante (ms) a partir do qual ler.
  sinceMs: number;
}

// Seção `### proxy-journal <unit>`: journal em short-iso desde `sinceMs` (UTC). Unidade inválida = vazio.
export function proxyJournalSection(req: ProxyLogRequest): string {
  if (!NAME_RE.test(req.unit)) return "";
  const since = `${new Date(req.sinceMs).toISOString().slice(0, 19).replace("T", " ")} UTC`;
  const user = req.scope === "user" ? "--user " : "";
  return `echo ${shq(`### proxy-journal ${req.unit}`)}; journalctl ${user}-u ${shq(req.unit)} -o short-iso --since ${shq(since)} --no-pager 2>/dev/null\n`;
}

// Script enxuto só com o journal do proxy (coleta do proxy de VM pelo ssh injetável).
export function buildProxyScript(req: ProxyLogRequest): string {
  return `export LC_ALL=C\n${proxyJournalSection(req)}true\n`;
}

export function buildScript(projects: VmProjectConfig[], proxyLogs: ProxyLogRequest[] = []): string {
  const valid = projects.filter((p) => NAME_RE.test(p.name) && NAME_RE.test(p.service));
  const units = [...new Set(valid.map((p) => p.service))];
  const L: string[] = [];
  L.push("export LC_ALL=C");
  L.push("echo '### host'; hostname; uname -m; nproc");
  L.push("echo '### loadavg'; cat /proc/loadavg");
  L.push("echo '### meminfo'; grep -E '^(MemTotal|MemAvailable|SwapTotal|SwapFree):' /proc/meminfo");
  L.push("echo '### uptime'; cat /proc/uptime");
  L.push("echo '### df'; df -B1 / 2>/dev/null | tail -n 1");
  L.push(
    "echo '### services'; systemctl list-units --type=service --state=running --no-legend --plain --no-pager 2>/dev/null | awk '{print $1}'",
  );
  if (units.length > 0) {
    L.push(
      `echo '### show'; TZ=UTC systemctl show --no-pager -p Id -p LoadState -p ActiveState -p SubState -p ActiveEnterTimestamp -p NRestarts -p MemoryCurrent -p CPUUsageNSec -p WorkingDirectory -p MainPID ${units.map(shq).join(" ")} 2>/dev/null`,
    );
  } else {
    L.push("echo '### show'");
  }
  L.push("echo '### ports'; ss -ltnpH 2>/dev/null");
  L.push("D=$(command -v docker 2>/dev/null || command -v podman 2>/dev/null)");
  L.push("echo '### containers'");
  L.push(`if [ -n "$D" ]; then "$D" ps -a --format '{{json .}}' 2>/dev/null; fi`);
  L.push("echo '### container-stats'");
  L.push(`if [ -n "$D" ]; then "$D" stats --no-stream --format '{{json .}}' 2>/dev/null; fi`);
  for (const p of valid) {
    L.push(`echo ${shq(`### journal ${p.service}`)}; journalctl -u ${shq(p.service)} -n 50 -o short-iso --no-pager 2>/dev/null`);
  }
  for (const req of proxyLogs) {
    const section = proxyJournalSection(req);
    if (section !== "") L.push(section.trimEnd());
  }
  for (const p of valid) {
    if (p.dir !== undefined && p.dir.trim() !== "") {
      const d = dirExpr(p.dir);
      L.push(
        `if git -C ${d} rev-parse --git-dir >/dev/null 2>/dev/null; then echo ${shq(`### git ${p.name}`)}; git -C ${d} log -1 --format=%h%x09%cI%x09%s 2>/dev/null; fi`,
      );
    }
    if (p.health !== undefined && p.health.trim() !== "") {
      L.push(
        `echo ${shq(`### health ${p.name}`)}; curl -s -o /dev/null -w '%{http_code}' -m 3 ${shq(p.health)} 2>/dev/null; echo`,
      );
    }
  }
  L.push("echo '### stat'; head -1 /proc/stat");
  L.push("echo '### netdev'; cat /proc/net/dev");
  L.push("true");
  return L.join("\n") + "\n";
}
