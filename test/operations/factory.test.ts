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

test("backend jail → JailOperations; root padrão é o projeto", () => {
  expect(buildOperations("/tmp/proj", { ...base, backend: "jail" })).toBeInstanceOf(JailOperations);
  expect(buildOperations("/tmp/proj", { ...base, backend: "jail" }).root).toBe("/tmp/proj");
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
