// Servidor falso da API do GitHub Releases para os testes de init/upgrade.
// Nenhum teste acessa a rede real (R6): HX_RELEASES_API aponta para cá.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export interface FakeReleases {
  url: string;
  /** Força um status de erro na API (404, 403, 429). */
  failWith: number | null;
  /** Publica um checksum que não confere com o tarball. */
  badChecksum: boolean;
  /** Repo privado: browser_download_url dá 404; só a URL de API do asset serve. */
  privateRepo: boolean;
  /** tag_name devolvido por /releases/latest. */
  latest: string;
  requests: string[];
  /** Cabeçalho Authorization de cada requisição (null quando ausente), na ordem de `requests`. */
  auth: (string | null)[];
  stop: () => void;
}

/** tar.gz do harness com bin/, lib/{core,skills,agents} e VERSION — gerado no teste. */
export async function buildHarnessTarball(version: string): Promise<Uint8Array> {
  const dir = mkdtempSync(join(tmpdir(), "hx-fixture-"));
  try {
    for (const d of ["bin", "lib/core", "lib/skills", "lib/agents"]) {
      mkdirSync(join(dir, "src", d), { recursive: true });
    }
    writeFileSync(join(dir, "src", "VERSION"), `${version}\n`);
    writeFileSync(join(dir, "src", "lib", "core", "harness.txt"), `harness ${version}\n`);
    // ADR-0036: um perfil da release, copiado para .ai/agents pelo init e atualizado pelo upgrade.
    writeFileSync(
      join(dir, "src", "lib", "agents", "release-agent.md"),
      `---\nname: release-agent\ndescription: release ${version}\n---\nr\n`,
    );
    // Um tarball não pode sobrescrever a política do projeto.
    writeFileSync(join(dir, "src", "config.toml"), "# do tarball\n");
    writeFileSync(join(dir, "src", "workers.toml"), "# do tarball\n");
    const out = join(dir, "h.tar.gz");
    const p = Bun.spawn(["tar", "-czf", out, "-C", join(dir, "src"), "."]);
    if ((await p.exited) !== 0) throw new Error("tar falhou ao gerar fixture");
    return new Uint8Array(readFileSync(out));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function sha256(data: Uint8Array): string {
  return new Bun.CryptoHasher("sha256").update(data).digest("hex");
}

export function startFakeReleases(): FakeReleases {
  const cache = new Map<string, Uint8Array>();
  const tarball = async (tag: string): Promise<Uint8Array> => {
    let t = cache.get(tag);
    if (!t) {
      t = await buildHarnessTarball(tag);
      cache.set(tag, t);
    }
    return t;
  };

  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const { pathname } = new URL(req.url);
      state.requests.push(pathname);
      state.auth.push(req.headers.get("authorization"));
      if (pathname.startsWith("/repos/") && state.failWith !== null) {
        const headers: Record<string, string> =
          state.failWith === 403 ? { "x-ratelimit-remaining": "0" } : {};
        return new Response(JSON.stringify({ message: "falha simulada" }), {
          status: state.failWith,
          headers,
        });
      }
      if (pathname === "/repos/robertof1lho/hx-releases/releases/latest") {
        return Response.json({ tag_name: state.latest });
      }
      const m = pathname.match(/^\/repos\/robertof1lho\/hx-releases\/releases\/tags\/(.+)$/);
      if (m?.[1]) {
        const tag = decodeURIComponent(m[1]);
        const ver = tag.replace(/^v/, "");
        // Como o GitHub: `url` é a URL de API do asset (exige Accept octet-stream);
        // `browser_download_url` não aceita token e dá 404 em repo privado.
        const asset = (name: string) => ({
          name,
          url: `${state.url}/repos/robertof1lho/hx-releases/releases/assets/${encodeURIComponent(tag)}/${encodeURIComponent(name)}`,
          browser_download_url: `${state.url}/download/${tag}/${name}`,
        });
        return Response.json({
          tag_name: tag,
          assets: [
            asset("hx-linux-x64"),
            asset(`hx-harness-${tag}.tar.gz`),
            asset(`CHECKSUMS-${ver}.txt`),
          ],
        });
      }
      const api = pathname.match(
        /^\/repos\/robertof1lho\/hx-releases\/releases\/assets\/([^/]+)\/(.+)$/,
      );
      if (api?.[1] && api[2] && req.headers.get("accept") !== "application/octet-stream") {
        return Response.json({ name: decodeURIComponent(api[2]) }); // metadados, não o binário
      }
      const d = api ?? (state.privateRepo ? null : pathname.match(/^\/download\/([^/]+)\/(.+)$/));
      if (d?.[1] && d[2]) {
        const tag = decodeURIComponent(d[1]);
        const name = decodeURIComponent(d[2]);
        const tb = await tarball(tag);
        if (name === `hx-harness-${tag}.tar.gz`) return new Response(tb);
        if (name.startsWith("CHECKSUMS-")) {
          const hash = state.badChecksum ? "0".repeat(64) : sha256(tb);
          return new Response(
            `${hash}  hx-harness-${tag}.tar.gz\n${"a".repeat(64)}  hx-linux-x64\n`,
          );
        }
      }
      return new Response("not found", { status: 404 });
    },
  });

  const state: FakeReleases = {
    url: `http://127.0.0.1:${server.port}`,
    failWith: null,
    badChecksum: false,
    privateRepo: false,
    latest: "v1.0.0",
    requests: [],
    auth: [],
    stop: () => server.stop(true),
  };
  return state;
}

/** Sobe o servidor falso e aponta HX_RELEASES_API para ele; devolve o restaurador. */
export function useFakeReleases(): { fake: FakeReleases; restore: () => void } {
  const fake = startFakeReleases();
  const prev = process.env.HX_RELEASES_API;
  process.env.HX_RELEASES_API = fake.url;
  return {
    fake,
    restore: () => {
      fake.stop();
      // biome-ignore lint/performance/noDelete: remover a env var, não vazá-la como "undefined"
      if (prev === undefined) delete process.env.HX_RELEASES_API;
      else process.env.HX_RELEASES_API = prev;
    },
  };
}
