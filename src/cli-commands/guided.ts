// Cadeia guiada (ADR-0037): os primeiros comandos sem a pessoa digitar `hx init`, `hx onboard` e
// `hx run` à mão. `hx init` termina oferecendo o onboarding; `hx` sem argumentos numa pasta sem
// `.hx/` oferece a configuração inteira; o fim do onboarding entrega ao Claude Code.
// Sem terminal interativo nada é perguntado: `--yes` (ou a confirmação no `--answers`) segue, o
// resto imprime o próximo comando.
import { existsSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import type { Asker } from "./asker.ts";

export interface ChainDeps {
  /** Terminal interativo (stdin e stdout). */
  tty: boolean;
  /** Respostas: o terminal ou o arquivo de `--answers`. */
  asker: Asker;
  print?: (s: string) => void;
  /** Roda o `hx onboard` no diretório, no mesmo processo; devolve o código de saída. */
  onboard(dir: string): Promise<number>;
}

export interface AfterInitOptions {
  /** `--yes`: segue para o onboarding sem perguntar. */
  yes?: boolean;
  /** `--no-onboard`: só imprime o próximo comando. */
  noOnboard?: boolean;
  /** Veio um arquivo de `--answers`: a confirmação `onboard` dele decide. */
  answers?: boolean;
}

function nextCommand(dir: string): string {
  const abs = resolve(dir);
  const rel = relative(process.cwd(), abs);
  if (!rel || rel === ".") return "hx onboard";
  return `cd ${rel.startsWith("..") ? abs : rel} && hx onboard`;
}

/** Fim do `hx init`: pergunta (TTY), segue (`--yes`/`--answers`) ou imprime o próximo comando. */
export async function afterInit(
  dir: string,
  opts: AfterInitOptions,
  deps: ChainDeps,
): Promise<number> {
  const print = deps.print ?? ((s: string) => console.log(s));
  const later = (): number => {
    print(
      `\n   Próximo passo: ${nextCommand(dir)}  (o hx lê o projeto, faz algumas perguntas e deixa tudo configurado)`,
    );
    return 0;
  };
  if (opts.noOnboard) return later();
  let go = opts.yes === true;
  if (!go && (deps.tty || opts.answers)) {
    go = await deps.asker.confirm(
      "onboard",
      "\nQuer que eu entenda o projeto e configure tudo agora? [S/n]",
      true,
    );
  }
  if (!go) return later();
  return deps.onboard(dir);
}

/** O diretório ainda não usa o hx (sem `.hx/config.toml` nem `config.toml` na raiz). */
export function needsSetup(root: string): boolean {
  return !existsSync(join(root, ".hx", "config.toml")) && !existsSync(join(root, "config.toml"));
}

/**
 * `hx` sem argumentos numa pasta sem hx: oferece configurar tudo (init + onboarding). Devolve
 * null quando não se aplica (o chamador segue para a TUI, como antes).
 */
export async function offerSetup(
  root: string,
  deps: ChainDeps & { init(dir: string): Promise<void> },
): Promise<number | null> {
  if (!deps.tty || !needsSetup(root)) return null;
  const print = deps.print ?? ((s: string) => console.log(s));
  const yes = await deps.asker.confirm(
    "setup",
    "Este projeto ainda não usa o hx. Configurar agora? [S/n]",
    true,
  );
  if (!yes) {
    print("Tudo bem. Quando quiser: hx init");
    return 0;
  }
  await deps.init(root);
  return deps.onboard(root);
}
