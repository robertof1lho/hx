// `hx setup --sandbox`: o ai-jail validado é baixado (fetch injetado, nada vai à rede), conferido
// contra o `.sha256` e instalado em `$HX_HOME/bin/ai-jail`; o hx o acha lá (jailAvailable,
// versão, doctor) sem mexer no PATH. Checksum errado ou rede fora: nada instalado.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  AI_JAIL_ASSET,
  aiJailUrl,
  installAiJail,
  parseSha256,
} from "../../src/cli-commands/sandbox-install.ts";
import { aiJailCommand, homeAiJail, hxBinDir } from "../../src/operations/ai-jail-bin.ts";
import { aiJailVersion, jailAvailable } from "../../src/operations/jail.ts";
import { fakeFetch, fixture } from "./fake-ai-jail.ts";

let prevHome: string | undefined;
let prevPath: string | undefined;
beforeEach(() => {
  prevHome = process.env.HX_HOME;
  prevPath = process.env.PATH;
  process.env.HX_HOME = mkdtempSync(join(tmpdir(), "hx-home-jail-"));
});
afterEach(() => {
  process.env.HX_HOME = prevHome;
  process.env.PATH = prevPath;
});

const linux = { platform: "linux" as const, arch: "x64", which: () => "/usr/bin/bwrap" };

test("Q7: checksum confere → instala em $HX_HOME/bin (0755) e o hx o acha sem PATH", async () => {
  const { tarball, sha } = fixture();
  const { fetch, asked } = fakeFetch(tarball, `${sha}  ${AI_JAIL_ASSET}\n`);
  const r = await installAiJail({ ...linux, fetch });
  expect(r).toEqual({ ok: true, path: join(hxBinDir(), "ai-jail"), bwrap: true });
  expect(asked.sort()).toEqual([aiJailUrl(), `${aiJailUrl()}.sha256`].sort());
  expect(aiJailUrl()).toBe(
    "https://github.com/akitaonrails/ai-jail/releases/download/v1.21.0/ai-jail-linux-x86_64.tar.gz",
  );
  expect(homeAiJail()).toBe(join(process.env.HX_HOME ?? "", "bin", "ai-jail"));
  // PATH sem ai-jail: a cópia de $HX_HOME/bin vale, pelo caminho absoluto
  process.env.PATH = "/nenhum";
  expect(jailAvailable()).toBe(true);
  expect(aiJailCommand("/nenhum")).toBe(join(process.env.HX_HOME ?? "", "bin", "ai-jail"));
  expect(aiJailVersion("/nenhum")).toBe("1.21.0");
});

test("Q7: checksum errado → nada instalado, erro claro", async () => {
  const { tarball } = fixture();
  const { fetch } = fakeFetch(tarball, `${"0".repeat(64)}  ${AI_JAIL_ASSET}\n`);
  const r = await installAiJail({ ...linux, fetch });
  expect(r.ok).toBe(false);
  if (r.ok) return;
  expect(r.message).toContain("checksum do ai-jail não confere");
  expect(existsSync(join(hxBinDir(), "ai-jail"))).toBe(false);
  expect(homeAiJail()).toBeNull();
});

test("Q7: rede fora → nada instalado; .sha256 ilegível também recusa", async () => {
  const fora = await installAiJail({
    ...linux,
    fetch: async () => {
      throw new Error("ECONNREFUSED");
    },
  });
  expect(fora.ok).toBe(false);
  if (!fora.ok) expect(fora.message).toContain("falha ao baixar");
  const { tarball } = fixture();
  const lixo = await installAiJail({ ...linux, fetch: fakeFetch(tarball, "nada aqui").fetch });
  expect(lixo.ok).toBe(false);
  expect(existsSync(join(hxBinDir(), "ai-jail"))).toBe(false);
});

test("Q7: fora de Linux x86_64 o download não existe e nada é pedido à rede", async () => {
  for (const [platform, arch] of [
    ["darwin", "arm64"],
    ["linux", "arm64"],
    ["win32", "x64"],
  ] as const) {
    const { fetch, asked } = fakeFetch(new Uint8Array(), "");
    const r = await installAiJail({ platform, arch, which: () => null, fetch });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.unsupported).toBe(true);
      expect(r.message).toContain("só existe para Linux x86_64");
    }
    expect(asked).toEqual([]);
  }
});

test("parseSha256 lê o formato do sha256sum", () => {
  const h = "a".repeat(64);
  expect(parseSha256(`${h}  arquivo.tar.gz\n`)).toBe(h);
  expect(parseSha256(h.toUpperCase())).toBe(h);
  expect(parseSha256("sem hash")).toBeNull();
});
