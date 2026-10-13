// Fixture do ai-jail para os testes do `hx setup --sandbox`: um tar.gz montado na hora com um
// `ai-jail` falso (responde a versão validada), o SHA-256 dele e um fetch que só serve o release.
import { expect } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AI_JAIL_ASSET, aiJailUrl } from "../../src/cli-commands/sandbox-install.ts";

/** Fixture: um tar.gz com um `ai-jail` falso (responde a versão validada) e o SHA-256 dele. */
export function fixture(): { tarball: Uint8Array; sha: string } {
  const dir = mkdtempSync(join(tmpdir(), "hx-jail-fx-"));
  const pkg = join(dir, "ai-jail-1.21.0");
  mkdirSync(pkg);
  writeFileSync(join(pkg, "ai-jail"), '#!/bin/sh\necho "ai-jail 1.21.0"\n');
  chmodSync(join(pkg, "ai-jail"), 0o755);
  const tgz = join(dir, AI_JAIL_ASSET);
  const r = Bun.spawnSync(["tar", "-czf", tgz, "-C", dir, "ai-jail-1.21.0"]);
  expect(r.exitCode).toBe(0);
  const tarball = new Uint8Array(readFileSync(tgz));
  return { tarball, sha: new Bun.CryptoHasher("sha256").update(tarball).digest("hex") };
}

/** fetch falso: só responde as duas URLs do release; registra o que foi pedido. */
export function fakeFetch(tarball: Uint8Array, shaText: string) {
  const asked: string[] = [];
  const fetch = async (url: string): Promise<Response> => {
    asked.push(url);
    if (url === aiJailUrl()) return new Response(tarball);
    if (url === `${aiJailUrl()}.sha256`) return new Response(shaText);
    return new Response("not found", { status: 404 });
  };
  return { fetch, asked };
}
