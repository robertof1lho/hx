// Integração REAL do backend container (ADR-0009) — só roda com HX_CONTAINER_E2E=1;
// na CI, pelo .github/workflows/e2e.yml (SPEC-0014 R9). Sobe `docker run -d <imagem> sleep 600`
// antes e derruba depois:
//   docker run -d --name hx-s1a-alpine alpine:3 sleep 600
//   HX_CONTAINER_E2E=1 HX_CONTAINER_E2E_NAMES=hx-s1a-alpine,hx-s1a-debian \
//     bun test test/operations/container.e2e.test.ts
// `HX_CONTAINER_E2E_NAMES` é uma lista de containers separados por vírgula
// (o validado foi alpine/busybox e debian/coreutils).
import { expect, test } from "bun:test";
import { ContainerOperations } from "../../src/operations/container.ts";
import { symlinkScenario } from "./realpath-scenario.ts";

const on = process.env.HX_CONTAINER_E2E === "1";
const names = (process.env.HX_CONTAINER_E2E_NAMES ?? "").split(",").filter(Boolean);

for (const name of names.length ? names : ["(sem HX_CONTAINER_E2E_NAMES)"]) {
  test.skipIf(!on || !names.length)(
    `container real (${name}): S1a — realpath dentro do container e contenção de symlink`,
    async () => {
      await symlinkScenario((root) => new ContainerOperations(root, name, 20));
    },
    60_000,
  );

  test.skipIf(!on || !names.length)(
    `container real (${name}): listEntries e I/O básicos seguem funcionando`,
    async () => {
      const root = `/tmp/hx-s1a-io-${Date.now()}`;
      const ops = new ContainerOperations(root, name, 20);
      ops.writeText(`${root}/a.txt`, "olá\n");
      ops.writeText(`${root}/.oculto`, "x");
      expect(ops.readText(`${root}/a.txt`)).toBe("olá\n");
      expect(ops.listEntries(root).sort()).toEqual([
        [".oculto", false],
        ["a.txt", false],
      ]);
      await ops.run(`rm -rf ${root}`, 10);
    },
    30_000,
  );
}
