// SPEC-0017 / ADR-0029: enquadramento `Content-Length` do cliente LSP.
import { expect, test } from "bun:test";
import { MessageReader, encodeMessage, serverFor } from "../../src/lsp/client.ts";

const bytes = (s: string): Uint8Array => new TextEncoder().encode(s);

test("encodeMessage conta o tamanho em bytes (UTF-8), não em caracteres", () => {
  const text = new TextDecoder().decode(encodeMessage({ msg: "ação" }));
  const body = JSON.stringify({ msg: "ação" });
  expect(text).toBe(`Content-Length: ${bytes(body).length}\r\n\r\n${body}`);
});

test("MessageReader junta pedaços e separa mensagens coladas", () => {
  const reader = new MessageReader();
  const one = encodeMessage({ id: 1, result: "é" });
  const two = encodeMessage({ id: 2, result: null });
  const all = new Uint8Array([...one, ...two]);
  const out: unknown[] = [];
  // byte a byte: cabeçalho e corpo partidos em qualquer ponto
  for (let i = 0; i < all.length; i++) out.push(...reader.push(all.slice(i, i + 1)));
  expect(out).toEqual([
    { id: 1, result: "é" },
    { id: 2, result: null },
  ]);
  expect(reader.push(new Uint8Array([...one, ...two]))).toHaveLength(2);
});

test("MessageReader ignora corpo que não é JSON e segue lendo", () => {
  const reader = new MessageReader();
  const junk = bytes("Content-Length: 3\r\n\r\nxyz");
  expect(reader.push(new Uint8Array([...junk, ...encodeMessage({ ok: true })]))).toEqual([
    { ok: true },
  ]);
});

test("serverFor casa por extensão ou languageId, primeiro servidor vence", () => {
  const base = { command: "x", args: [], env: {}, timeoutS: 1 };
  const servers = [
    { ...base, name: "ts", languages: [".ts"] },
    { ...base, name: "py", languages: ["python"] },
  ];
  expect(serverFor(servers, "src/a.TS")?.name).toBe("ts");
  expect(serverFor(servers, "m.py")?.name).toBe("py");
  expect(serverFor(servers, "a.go")).toBeUndefined();
  expect(serverFor(servers, "Makefile")).toBeUndefined();
});
