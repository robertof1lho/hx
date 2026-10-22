// `hx setup --sandbox`: baixa o ai-jail da versão validada (`VALIDATED_AI_JAIL`), confere o
// SHA-256 contra o `.sha256` publicado ao lado e instala em `$HX_HOME/bin/ai-jail` (0755). Só há
// build para Linux x86_64. Falha de rede ou de checksum: nada é instalado. O ai-jail precisa do
// bubblewrap (`bwrap`) no PATH para isolar; sem ele, instala mas avisa e não liga o backend.
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hxBinDir } from "../operations/ai-jail-bin.ts";
import { VALIDATED_AI_JAIL } from "../operations/jail.ts";

export const AI_JAIL_ASSET = "ai-jail-linux-x86_64.tar.gz";

export function aiJailUrl(version: string = VALIDATED_AI_JAIL): string {
  return `https://github.com/akitaonrails/ai-jail/releases/download/v${version}/${AI_JAIL_ASSET}`;
}

export const BWRAP_HINT =
  "instale o bubblewrap (bwrap): sudo apt install bubblewrap · sudo dnf install bubblewrap · sudo pacman -S bubblewrap";

export interface SandboxDeps {
  /** Busca HTTP (injetada nos testes; nada vai à rede neles). */
  fetch: (url: string) => Promise<Response>;
  platform: NodeJS.Platform;
  arch: string;
  /** Acha um binário no PATH (o `bwrap`). */
  which: (bin: string) => string | null;
  /** Onde instalar; padrão `$HX_HOME/bin`. */
  binDir?: string;
  version?: string;
}

export type SandboxResult =
  | { ok: true; path: string; bwrap: boolean }
  | { ok: false; unsupported?: boolean; message: string };

/** Só Linux x86_64 tem build do ai-jail. */
export function sandboxSupported(platform: NodeJS.Platform, arch: string): boolean {
  return platform === "linux" && arch === "x64";
}

/** Primeiro hash hexadecimal de 64 dígitos do `.sha256` (`<hash>  <arquivo>`), ou null. */
export function parseSha256(text: string): string | null {
  return /\b([0-9a-f]{64})\b/i.exec(text)?.[1]?.toLowerCase() ?? null;
}

function sha256Hex(bytes: Uint8Array): string {
  return new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
}

/** Primeiro arquivo chamado `ai-jail` sob `dir`. */
function findBinary(dir: string): string | null {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    const st = statSync(path);
    if (st.isDirectory()) {
      const inner = findBinary(path);
      if (inner) return inner;
    } else if (name === "ai-jail" && st.isFile()) return path;
  }
  return null;
}

async function download(deps: SandboxDeps, url: string): Promise<Uint8Array> {
  let response: Response;
  try {
    response = await deps.fetch(url);
  } catch (e) {
    throw new Error(`falha ao baixar ${url}: ${e instanceof Error ? e.message : String(e)}`);
  }
  if (!response.ok) throw new Error(`falha ao baixar ${url}: HTTP ${response.status}`);
  return new Uint8Array(await response.arrayBuffer());
}

/** Baixa, confere e instala o ai-jail. Nunca lança: o erro volta como `{ ok: false }`. */
export async function installAiJail(deps: SandboxDeps): Promise<SandboxResult> {
  if (!sandboxSupported(deps.platform, deps.arch)) {
    return {
      ok: false,
      unsupported: true,
      message: `o download do sandbox (ai-jail) só existe para Linux x86_64; aqui é ${deps.platform}/${deps.arch}: o backend continua "local" (sem sandbox)`,
    };
  }
  const url = aiJailUrl(deps.version);
  const binDir = deps.binDir ?? hxBinDir();
  let work: string | null = null;
  try {
    const [tarball, shaText] = await Promise.all([
      download(deps, url),
      download(deps, `${url}.sha256`).then((b) => new TextDecoder().decode(b)),
    ]);
    const expected = parseSha256(shaText);
    if (!expected) throw new Error(`${url}.sha256 sem um SHA-256 legível`);
    const got = sha256Hex(tarball);
    if (got !== expected) {
      throw new Error(
        `checksum do ai-jail não confere (esperado ${expected}, veio ${got}): nada instalado`,
      );
    }
    work = mkdtempSync(join(tmpdir(), "hx-ai-jail-"));
    const archive = join(work, AI_JAIL_ASSET);
    await Bun.write(archive, tarball);
    const out = join(work, "x");
    mkdirSync(out);
    const tar = Bun.spawnSync(["tar", "-xzf", archive, "-C", out], {
      stdout: "pipe",
      stderr: "pipe",
      windowsHide: true,
    });
    if (tar.exitCode !== 0) {
      throw new Error(`não consegui extrair ${AI_JAIL_ASSET}: ${tar.stderr.toString().trim()}`);
    }
    const bin = findBinary(out);
    if (!bin) throw new Error(`${AI_JAIL_ASSET} não traz um arquivo ai-jail`);
    mkdirSync(binDir, { recursive: true });
    const dest = join(binDir, "ai-jail");
    const tmp = `${dest}.tmp-${process.pid}`;
    await Bun.write(tmp, Bun.file(bin));
    chmodSync(tmp, 0o755);
    renameSync(tmp, dest);
    return { ok: true, path: dest, bwrap: deps.which("bwrap") !== null };
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : String(e) };
  } finally {
    if (work) rmSync(work, { recursive: true, force: true });
  }
}
