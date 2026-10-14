import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildString, checkoutBuild } from "../src/build-id.ts";
import type { Config } from "../src/config.ts";
import { createServer } from "../src/server.ts";

const config: Config = { port: 0, projects: [] };

describe("/api/version", () => {
  test("devolve versão, commit e pid do processo que serve", async () => {
    const h = createServer(config, undefined, { build: { version: "0.4.2", commit: "abc1234" } });
    const res = await h.fetch(new Request("http://localhost/api/version"));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ version: "0.4.2", commit: "abc1234", pid: process.pid });
  });

  test("sem build injetado: a do checkout (package.json da raiz do hx + commit)", async () => {
    const res = await createServer(config).fetch(new Request("http://localhost/api/version"));
    const body = (await res.json()) as Record<string, unknown>;
    expect(typeof body.version).toBe("string");
    expect(body.version).not.toBe("dev");
    expect(typeof body.commit).toBe("string");
    expect(body.pid).toBe(process.pid);
  });
});

describe("checkoutBuild", () => {
  test("versão do package.json e commit do HEAD; sem repositório, commit dev; sem package.json, versão dev", () => {
    const root = mkdtempSync(join(tmpdir(), "obs-build-"));
    try {
      writeFileSync(join(root, "package.json"), JSON.stringify({ version: "9.9.9" }));
      expect(checkoutBuild(root, () => "deadbee")).toEqual({ version: "9.9.9", commit: "deadbee" });
      expect(checkoutBuild(root, () => null)).toEqual({ version: "9.9.9", commit: "dev" });
      expect(checkoutBuild(join(root, "nada"), () => null)).toEqual({ version: "dev", commit: "dev" });
      expect(buildString({ version: "0.4.2", commit: "abc" })).toBe("0.4.2+abc");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
