// Cliente de GitHub Releases para `hx init` e `hx upgrade`.
//
// Contrato com .github/workflows/release.yml: cada release publica os binários
// `hx-<os>-<arch>` (`hx-windows-x64.exe` no Windows), `CHECKSUMS-<versão>.txt` (formato `sha256sum`) e
// `manifest-<versão>.json`. O harness `.hx/` é procurado como
// `hx-harness-<tag>.tar.gz` (gerado por scripts/package-harness.mjs); numa
// release sem ele, o fallback é o binário da plataforma em `.hx/bin/hx` (`hx.exe` no Windows). Em ambos os casos o SHA-256 é
// conferido contra o CHECKSUMS antes de qualquer arquivo tocar `.hx/`.

import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const RELEASES_REPO = "robertof1lho/hx";

/** Arquivos de política do projeto: nunca vêm do release, nunca são apagados. */
export const PROJECT_FILES: readonly string[] = ["config.toml", "workers.toml"];

/** Erro voltado ao usuário: a mensagem já diz o que fazer, sem stack. */
export class ReleaseError extends Error {
  override name = "ReleaseError";
}

interface ReleaseAsset {
  name: string;
  url: string;
}

export function releasesApiBase(): string {
  return (process.env.HX_RELEASES_API || "https://api.github.com").replace(/\/+$/, "");
}

export function normalizeTag(version: string): string {
  return version.startsWith("v") ? version : `v${version}`;
}

/** Token da API do GitHub: `GITHUB_TOKEN` (Actions) ou `GH_TOKEN` (o mesmo que o `gh` usa). */
export function githubToken(): string | undefined {
  return process.env.GITHUB_TOKEN || process.env.GH_TOKEN || undefined;
}

function headers(accept: string): Record<string, string> {
  const h: Record<string, string> = { Accept: accept, "User-Agent": "hx-cli" };
  const token = githubToken();
  if (token) h.Authorization = `Bearer ${token}`;
  return h;
}

async function request(url: string, what: string, accept: string): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(url, { headers: headers(accept) });
  } catch {
    throw new ReleaseError(
      `Sem conexão com ${new URL(url).host} ao buscar ${what}. Verifique a rede (ou HX_RELEASES_API) e tente de novo.`,
    );
  }
  if (res.ok) return res;
  if (res.status === 404) {
    // O GitHub responde 404 (e não 401/403) a quem não tem acesso a um repo privado: sem token,
    // "não encontrada" quase sempre quer dizer "faltou autenticar".
    const hint = githubToken()
      ? " Se o repositório for privado, confira se o token em GITHUB_TOKEN/GH_TOKEN tem acesso de leitura a ele."
      : " Se o repositório for privado, exporte GITHUB_TOKEN (ou GH_TOKEN) com acesso de leitura e tente de novo.";
    throw new ReleaseError(
      `${what} não encontrada em github.com/${RELEASES_REPO}/releases (HTTP 404). Confira a versão ou use --version com uma tag publicada.${hint}`,
    );
  }
  if (
    res.status === 429 ||
    (res.status === 403 && res.headers.get("x-ratelimit-remaining") === "0")
  ) {
    throw new ReleaseError(
      `Limite de requisições da API do GitHub atingido (HTTP ${res.status}) ao buscar ${what}. Aguarde alguns minutos ou exporte GITHUB_TOKEN (ou GH_TOKEN) para um limite maior.`,
    );
  }
  if (res.status === 403) {
    throw new ReleaseError(
      `Acesso negado pela API do GitHub (HTTP 403) ao buscar ${what}. Pode ser limite de requisições: exporte GITHUB_TOKEN (ou GH_TOKEN) e tente de novo.`,
    );
  }
  throw new ReleaseError(`Falha ao buscar ${what}: HTTP ${res.status}.`);
}

async function getJson(path: string, what: string): Promise<Record<string, unknown>> {
  const res = await request(`${releasesApiBase()}${path}`, what, "application/vnd.github+json");
  const body: unknown = await res.json().catch(() => null);
  if (typeof body !== "object" || body === null) {
    throw new ReleaseError(`Resposta inválida da API do GitHub ao buscar ${what}.`);
  }
  return body as Record<string, unknown>;
}

/** `GET /repos/{repo}/releases/latest` → `tag_name`. */
export async function getLatestVersion(): Promise<string> {
  const body = await getJson(`/repos/${RELEASES_REPO}/releases/latest`, "Release mais recente");
  const tag = body.tag_name;
  if (typeof tag !== "string" || !tag) {
    throw new ReleaseError("Release mais recente sem tag_name na resposta da API do GitHub.");
  }
  return tag;
}

async function getAssets(tag: string): Promise<ReleaseAsset[]> {
  const body = await getJson(
    `/repos/${RELEASES_REPO}/releases/tags/${encodeURIComponent(tag)}`,
    `Release ${tag}`,
  );
  const raw = Array.isArray(body.assets) ? body.assets : [];
  const assets: ReleaseAsset[] = [];
  for (const a of raw as unknown[]) {
    if (typeof a !== "object" || a === null) continue;
    // `url` é a URL de API do asset: com `Accept: application/octet-stream` (e o
    // GITHUB_TOKEN, se houver) devolve o binário em repo público E privado. O
    // `browser_download_url` não aceita token e dá 404 em repo privado — achado
    // no primeiro release real (v0.1.0-rc1). Fica só como fallback.
    const { name, url: apiUrl, browser_download_url: browserUrl } = a as Record<string, unknown>;
    const url = typeof apiUrl === "string" ? apiUrl : browserUrl;
    if (typeof name === "string" && typeof url === "string") assets.push({ name, url });
  }
  return assets;
}

async function download(asset: ReleaseAsset): Promise<Uint8Array> {
  const res = await request(asset.url, `o asset ${asset.name}`, "application/octet-stream");
  return new Uint8Array(await res.arrayBuffer());
}

/** Lê o hash de `name` num arquivo no formato de `sha256sum` (`<hash>  <nome>`). */
export function checksumFor(checksums: string, name: string): string | null {
  for (const line of checksums.split("\n")) {
    const m = line.trim().match(/^([0-9a-fA-F]{64})\s+\*?(.+)$/);
    if (m?.[1] && m[2]?.trim() === name) return m[1].toLowerCase();
  }
  return null;
}

/** Binário publicado para esta máquina (ADR-0027): Linux x64/arm64 e Windows x64. */
export function platformBinary(
  platform: string = process.platform,
  arch: string = process.arch,
): string {
  if (platform === "win32") return "hx-windows-x64.exe";
  return `hx-linux-${arch === "arm64" ? "arm64" : "x64"}`;
}

async function extractTarGz(archive: string, dest: string): Promise<void> {
  const p = Bun.spawn(["tar", "-xzf", archive, "-C", dest], { stdout: "ignore", stderr: "pipe" });
  const code = await p.exited;
  if (code !== 0) {
    const err = (await new Response(p.stderr).text()).trim();
    throw new ReleaseError(`Falha ao desempacotar o harness (tar saiu com ${code}): ${err}`);
  }
}

/**
 * Baixa o harness da release `version`, confere o SHA-256 e instala em `hxPath`.
 * Substitui o conteúdo anterior de `.hx/`, exceto `config.toml` e `workers.toml`.
 * Checksum divergente lança antes de qualquer escrita em `hxPath`.
 */
export async function installHarness(hxPath: string, version: string): Promise<void> {
  const tag = normalizeTag(version);
  const assets = await getAssets(tag);
  const find = (pred: (n: string) => boolean) => assets.find((a) => pred(a.name));

  const tarball = find((n) => n === `hx-harness-${tag}.tar.gz`);
  const binary = find((n) => n === platformBinary());
  const target = tarball ?? binary;
  if (!target) {
    throw new ReleaseError(
      `Release ${tag} não publica hx-harness-${tag}.tar.gz nem ${platformBinary()}; nada a instalar.`,
    );
  }
  const sums = find((n) => /^CHECKSUMS.*\.txt$/.test(n));
  if (!sums) {
    throw new ReleaseError(
      `Release ${tag} não publica CHECKSUMS-*.txt; recusando instalar sem verificar.`,
    );
  }

  const data = await download(target);
  const expected = checksumFor(new TextDecoder().decode(await download(sums)), target.name);
  if (!expected) {
    throw new ReleaseError(
      `${sums.name} não lista ${target.name}; recusando instalar sem verificar.`,
    );
  }
  const actual = new Bun.CryptoHasher("sha256").update(data).digest("hex");
  if (actual !== expected) {
    throw new ReleaseError(
      `Checksum SHA-256 não confere para ${target.name} (esperado ${expected}, obtido ${actual}). Download corrompido ou adulterado; nada foi instalado.`,
    );
  }

  const staging = mkdtempSync(join(tmpdir(), "hx-harness-"));
  try {
    const tree = join(staging, "tree");
    mkdirSync(tree);
    if (target === tarball) {
      const archive = join(staging, target.name);
      writeFileSync(archive, data);
      await extractTarGz(archive, tree);
    } else {
      const exe = process.platform === "win32" ? "hx.exe" : "hx";
      mkdirSync(join(tree, "bin"));
      writeFileSync(join(tree, "bin", exe), data);
      chmodSync(join(tree, "bin", exe), 0o755);
    }
    writeFileSync(join(tree, "VERSION"), `${tag}\n`);

    mkdirSync(hxPath, { recursive: true });
    for (const entry of readdirSync(hxPath)) {
      if (!PROJECT_FILES.includes(entry))
        rmSync(join(hxPath, entry), { recursive: true, force: true });
    }
    for (const entry of readdirSync(tree)) {
      if (PROJECT_FILES.includes(entry)) continue;
      cpSync(join(tree, entry), join(hxPath, entry), { recursive: true, force: true });
    }
  } finally {
    if (existsSync(staging)) rmSync(staging, { recursive: true, force: true });
  }
}
