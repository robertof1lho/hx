// paridade: reference/tests/test_operations.py
import { expect, test } from "bun:test";
import { ContainerOperations } from "../../src/operations/container.ts";
import { type OperationsConfig, buildOperations } from "../../src/operations/factory.ts";
import { JailOperations } from "../../src/operations/jail.ts";
import { LocalOperations } from "../../src/operations/local.ts";
import { SSHOperations } from "../../src/operations/ssh.ts";

const base: OperationsConfig = {
  backend: "local",
  root: "",
  sshHost: "",
  sshOpts: [],
  containerName: "",
  timeout: 30,
};

test("backend local → LocalOperations", () => {
  expect(buildOperations("/tmp/proj", base)).toBeInstanceOf(LocalOperations);
});

const withJail = () => "/usr/bin/ai-jail";
const noJail = () => null;

test("backend jail → JailOperations; root padrão é o projeto", () => {
  const cfg = { ...base, backend: "jail" as const };
  expect(buildOperations("/tmp/proj", cfg, withJail)).toBeInstanceOf(JailOperations);
  expect(buildOperations("/tmp/proj", cfg, withJail).root).toBe("/tmp/proj");
});

test("Q31.4 backend jail sem ai-jail no PATH falha fechado, com mensagem acionável", () => {
  const cfg = { ...base, backend: "jail" as const };
  expect(() => buildOperations("/tmp/proj", cfg, noJail)).toThrow(/ai-jail/);
  expect(() => buildOperations("/tmp/proj", cfg, noJail)).toThrow(/backend = "local"/);
  expect(() => buildOperations("/tmp/proj", cfg, noJail)).toThrow(/instale/i);
});

test("Q31.4 padrão implícito (backend não declarado) sem ai-jail: erro diz que o padrão é jail", () => {
  const cfg = { ...base, backend: "jail" as const, backendDefaulted: true };
  expect(() => buildOperations("/tmp/proj", cfg, noJail)).toThrow(/não declarado/);
  expect(() => buildOperations("/tmp/proj", cfg, noJail)).toThrow(/backend = "local"/);
  // com ai-jail, o padrão implícito sobe o jail
  expect(buildOperations("/tmp/proj", cfg, withJail)).toBeInstanceOf(JailOperations);
});

test("Q31.4 backend local declarado nunca consulta o ai-jail", () => {
  const boom = () => {
    throw new Error("não deveria procurar o ai-jail");
  };
  expect(buildOperations("/tmp/proj", base, boom)).toBeInstanceOf(LocalOperations);
});

test("backend ssh → SSHOperations; exige ssh_host e root", () => {
  expect(() => buildOperations("/x", { ...base, backend: "ssh" })).toThrow(/exige ssh_host/);
  expect(() => buildOperations("/x", { ...base, backend: "ssh", sshHost: "h" })).toThrow(
    /exige root/,
  );
  expect(
    buildOperations("/x", { ...base, backend: "ssh", sshHost: "h", root: "/remoto" }),
  ).toBeInstanceOf(SSHOperations);
});

test("backend container → ContainerOperations; exige container_name e root", () => {
  expect(() => buildOperations("/x", { ...base, backend: "container" })).toThrow(
    /exige container_name/,
  );
  expect(
    buildOperations("/x", { ...base, backend: "container", containerName: "c", root: "/app" }),
  ).toBeInstanceOf(ContainerOperations);
});

test("backend desconhecido → erro claro", () => {
  expect(() =>
    buildOperations("/x", { ...base, backend: "wat" as unknown as OperationsConfig["backend"] }),
  ).toThrow(/backend desconhecido: 'wat'/);
});
