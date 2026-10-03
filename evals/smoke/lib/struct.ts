// CLI das checagens estruturais, chamada pelo lib.sh dos oráculos (E1.1).
//   bun struct.ts <check> <arquivo> [flags]
//   primary      --exactly N | --at-least N | --at-most N | --not-primary RE | --must-exist RE
//                (os dois últimos repetíveis)
//   progressbars --min N
//   table | list | current | status | alert | catch | focus | secondary
// Exit 0 = ok. Imprime uma linha de detalhe. Sem LLM.
import { readFileSync } from "node:fs";
import {
  type Check,
  checkAriaCurrent,
  checkButtonSecondary,
  checkFocusVisible,
  checkList,
  checkLiveRegion,
  checkNoSwallowedCatch,
  checkPrimaryButtons,
  checkProgressbars,
  checkTable,
} from "../../../src/eval/struct.ts";

function all(args: string[], flag: string): string[] {
  const out: string[] = [];
  args.forEach((a, i) => {
    const v = args[i + 1];
    if (a === flag && v !== undefined) out.push(v);
  });
  return out;
}

function num(args: string[], flag: string): number | undefined {
  const v = all(args, flag)[0];
  return v === undefined ? undefined : Number(v);
}

export function run(argv: string[]): Check {
  const [check, file, ...flags] = argv;
  if (!check || !file) return { ok: false, detail: "uso: struct.ts <check> <arquivo> [flags]" };
  let src: string;
  try {
    src = readFileSync(file, "utf8");
  } catch {
    return { ok: false, detail: `arquivo ausente: ${file}` };
  }
  switch (check) {
    case "primary":
      return checkPrimaryButtons(src, {
        exactly: num(flags, "--exactly"),
        atLeast: num(flags, "--at-least"),
        atMost: num(flags, "--at-most"),
        notPrimary: all(flags, "--not-primary"),
        mustExist: all(flags, "--must-exist"),
      });
    case "progressbars":
      return checkProgressbars(src, num(flags, "--min") ?? 1);
    case "table":
      return checkTable(src);
    case "list":
      return checkList(src);
    case "current":
      return checkAriaCurrent(src);
    case "status":
      return checkLiveRegion(src, "status");
    case "alert":
      return checkLiveRegion(src, "alert");
    case "catch":
      return checkNoSwallowedCatch(src);
    case "focus":
      return checkFocusVisible(src);
    case "secondary":
      return checkButtonSecondary(src);
    default:
      return { ok: false, detail: `checagem desconhecida: ${check}` };
  }
}

if (import.meta.main) {
  const r = run(process.argv.slice(2));
  console.log(r.detail);
  process.exit(r.ok ? 0 : 1);
}
