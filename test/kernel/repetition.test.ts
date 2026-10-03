import { expect, test } from "bun:test";
import { DEFAULT_REPETITION, RepetitionDetector } from "../../src/kernel/repetition.ts";

test("Q16.1: 3 repetições → aviso; 5ª → repetition_limit", () => {
  const d = new RepetitionDetector();
  expect(DEFAULT_REPETITION).toEqual({ warnAfter: 3, stopAfter: 5 });
  expect(d.observe("run_command", '{"cmd":"x"}')).toBe("ok");
  expect(d.observe("run_command", '{"cmd":"x"}')).toBe("ok");
  expect(d.observe("run_command", '{"cmd":"x"}')).toBe("warn");
  expect(d.observe("run_command", '{"cmd":"x"}')).toBe("ok");
  expect(d.observe("run_command", '{"cmd":"x"}')).toBe("stop");
});

test("Q16.1: argumentos equivalentes contam igual; chamada diferente zera", () => {
  const d = new RepetitionDetector({ warnAfter: 2, stopAfter: 3 });
  expect(d.observe("edit_file", '{"a":1,"b":2}')).toBe("ok");
  expect(d.observe("edit_file", '{ "b": 2, "a": 1 }')).toBe("warn");
  expect(d.observe("read_file", "{}")).toBe("ok");
  expect(d.observe("edit_file", '{"a":1,"b":2}')).toBe("ok");
  expect(d.count).toBe(1);
});

test("Q16.1: limiar 0 desliga", () => {
  const d = new RepetitionDetector({ warnAfter: 0, stopAfter: 0 });
  for (let k = 0; k < 10; k++) expect(d.observe("x", "{}")).toBe("ok");
});
