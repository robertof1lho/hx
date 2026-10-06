// Coletor: roda o script por ssh (injetável), interpreta, redige e classifica o estado. Nunca lança.
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseProbe } from "./parse.ts";
import { redactDeep } from "./redact.ts";
import { buildScript } from "./script.ts";
import type { SshResult, SshRunner, VmConfig, VmEstado, VmResult, VmSnapshot } from "./types.ts";

export type { SshRunner } from "./types.ts";

export const SSH_TIMEOUT_MS = 15_000;

// Implementação real: `ssh` com o script como argumento único e multiplexação de conexão.
export const realSsh: SshRunner = async (host, script) => {
  try {
    const proc = Bun.spawn(
      [
        "ssh",
        "-o",
        "BatchMode=yes",
        "-o",
        "ConnectTimeout=5",
        "-o",
        "ControlMaster=auto",
        "-o",
        "ControlPersist=60",
        "-o",
        `ControlPath=${join(tmpdir(), "obs-ssh-%C")}`,
        "--",
        host,
        script,
      ],
      { stdin: "ignore", stdout: "pipe", stderr: "pipe" },
    );
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      proc.kill();
    }, SSH_TIMEOUT_MS);
    try {
      const [stdout, stderr, code] = await Promise.all([
        new Response(proc.stdout).text(),
        new Response(proc.stderr).text(),
        proc.exited,
      ]);
      return { code, stdout, stderr, timedOut };
    } finally {
      clearTimeout(timer);
    }
  } catch (e) {
    return { code: 255, stdout: "", stderr: e instanceof Error ? e.message : String(e) };
  }
};

function firstLine(s: string): string {
  return (s.split("\n").find((l) => l.trim() !== "") ?? "").trim().slice(0, 200);
}

export function classify(snapshot: VmSnapshot): { estado: VmEstado; motivo: string } {
  const reasons: string[] = [];
  for (const p of snapshot.projects) if (p.estado === "degradada") reasons.push(`${p.name}: ${p.motivo}`);
  for (const c of snapshot.containers) {
    if (c.state === "exited" || c.state === "dead") reasons.push(`contêiner ${c.name} ${c.state}`);
    else if (c.health === "unhealthy") reasons.push(`contêiner ${c.name} unhealthy`);
  }
  if (snapshot.mem !== null && snapshot.mem.total > 0 && snapshot.mem.available / snapshot.mem.total < 0.1) {
    reasons.push("memória disponível < 10%");
  }
  if (snapshot.disk !== null && snapshot.disk.pct > 90) reasons.push(`disco em ${snapshot.disk.pct}%`);
  return reasons.length === 0
    ? { estado: "ok", motivo: "tudo em ordem" }
    : { estado: "degradada", motivo: reasons.join("; ").slice(0, 300) };
}

// Nome de unidade systemd (`user@1000.service`): identificador, não texto livre; nunca é redigido.
const UNIT_RE = /^[A-Za-z0-9@:._\\-]+\.(service|socket|timer|mount|scope|slice|target|path|swap|device)$/;

// A redação vale para logs, rótulos e demais textos livres; nomes de unidade ficam como vieram.
export function redactSnapshot(raw: VmSnapshot): VmSnapshot {
  const out = redactDeep(raw);
  out.runningUnits = raw.runningUnits.map((u, i) => (UNIT_RE.test(u) ? u : (out.runningUnits[i] ?? "")));
  const keepName = <T extends { name: string }>(orig: T | undefined, red: T): T =>
    orig !== undefined && UNIT_RE.test(orig.name) ? { ...red, name: orig.name } : red;
  out.services = out.services.map((s, i) => keepName(raw.services[i], s));
  out.projects = out.projects.map((p, i) => {
    const unit = p.unit;
    const orig = raw.projects[i]?.unit;
    return unit === null || orig === null || orig === undefined ? p : { ...p, unit: keepName(orig, unit) };
  });
  return out;
}

export function interpret(vm: VmConfig, res: SshResult, t: number): VmResult {
  const base = { name: vm.name, t, coletadoEm: new Date(t).toISOString(), snapshot: null };
  if (res.timedOut === true) return { ...base, estado: "inacessível", motivo: "timeout na conexão ssh" };
  if (res.code === 255 && /permission denied/i.test(res.stderr)) {
    return { ...base, estado: "erro de autenticação", motivo: "ssh: permission denied" };
  }
  if (res.code !== 0) {
    const why = firstLine(res.stderr);
    return {
      ...base,
      estado: "inacessível",
      motivo: `ssh saiu com código ${res.code}${why !== "" ? `: ${why}` : ""}`.slice(0, 250),
    };
  }
  const snapshot = redactSnapshot(parseProbe(res.stdout, vm.projects));
  const { estado, motivo } = classify(snapshot);
  return { ...base, estado, motivo, snapshot };
}

export async function collectVm(vm: VmConfig, ssh: SshRunner, now: () => number): Promise<VmResult> {
  const t = now();
  try {
    return interpret(vm, await ssh(vm.ssh, buildScript(vm.projects)), t);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return {
      name: vm.name,
      t,
      coletadoEm: new Date(t).toISOString(),
      snapshot: null,
      estado: "inacessível",
      motivo: `falha ao executar ssh: ${msg}`.slice(0, 250),
    };
  }
}
