// A versão do ai-jail decide a postura de segurança real: na 2.x, padrões como agent-state
// (credencial do harness montada rw) e egress filtrado para registries passaram a vir ligados
// (README 2.6.x). O hx valida a 1.21.0; outra versão é aviso no doctor e no run.
import { expect, test } from "bun:test";
import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  VALIDATED_AI_JAIL,
  aiJailVersion,
  jailVersionStatus,
  parseAiJailVersion,
} from "../../src/operations/jail.ts";

function fakeJail(output: string): string {
  const bin = mkdtempSync(join(tmpdir(), "hx-fakejail-"));
  const p = join(bin, "ai-jail");
  writeFileSync(p, `#!/bin/sh\necho "${output}"\n`);
  chmodSync(p, 0o755);
  return bin;
}

// ADR-0027 / SPEC-0014 W6: the fake binary is a shebang script, which Windows cannot execute.
test.skipIf(process.platform === "win32")("JV.1: lê a versão do `ai-jail --version`", () => {
  expect(parseAiJailVersion("ai-jail 1.21.0\n")).toBe("1.21.0");
  expect(parseAiJailVersion("ai-jail v2.6.4")).toBe("2.6.4");
  expect(parseAiJailVersion("lixo")).toBeNull();
  expect(aiJailVersion(fakeJail("ai-jail 2.6.4"))).toBe("2.6.4");
  expect(aiJailVersion(mkdtempSync(join(tmpdir(), "hx-semjail-")))).toBeNull();
});

test("JV.2: a validada é 1.21.0; outra versão vira aviso que explica o risco", () => {
  expect(VALIDATED_AI_JAIL).toBe("1.21.0");
  expect(jailVersionStatus("1.21.0")).toEqual({ version: "1.21.0", validated: true });
  const outra = jailVersionStatus("2.6.4");
  expect(outra.validated).toBe(false);
  expect(outra.warning).toContain("1.21.0");
  expect(outra.warning).toContain("2.6.4");
  expect(jailVersionStatus(null).validated).toBe(false);
});
