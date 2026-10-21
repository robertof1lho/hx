// `hx help` / `hx --help` / `hx -h`: uso em texto puro (stdout, saída 0, sem TUI). Uma linha por
// comando, copiada dos `uso:` de cada comando (cli.ts e cli-commands/*); flag nova num comando
// entra aqui também — o teste confere que todo comando conhecido aparece.

/** Comando → linha(s) de uso, na ordem em que um usuário novo encontra os comandos. */
export const USAGE_LINES: ReadonlyArray<readonly [command: string, usage: string]> = [
  [
    "init",
    "hx init [dir] [--version v1.2.3] [--offline] [--dry-run] [--force] [--yes|--no-onboard] [--answers <arquivo>] [--llm-url <url>] [--llm-key-env <VAR>] [--model <id>] [--judge-model <id>]",
  ],
  [
    "onboard",
    "hx onboard [--mode existing|new] [--answers <arquivo>] [--gates] [--handoff] [--verbose]",
  ],
  [
    "setup",
    "hx setup [--provider openai|claude|gemini|openrouter|nvidia|other] [--llm-url <url>] [--llm-key-env <VAR>] [--model <id>] [--judge-model <id>] [--global] [--sandbox|--no-sandbox] [--yes]",
  ],
  [
    "proxy",
    "hx proxy login [openai|claude|gemini] | status | up | down | restart | logs | install",
  ],
  ["shim", "hx shim serve"],
  ["doctor", "hx doctor [--json] [--verbose] [--no-probe|--offline]"],
  [
    "run",
    'hx run "<tarefa>" [--plan] [--ui] [--spec SPEC-NNNN] [--workflow <nome>] [--agentic] [--no-review] [--budget-usd N] [--image <arquivo>] [--permission-mode strict|auto] [--yolo --unsafe-yolo] [--issue <n>] [--pr [--close]] [--integrate]',
  ],
  ["run", "hx run --revert <runId> [--to <n>] [--dry-run]"],
  ["resume", "hx resume <runId> [--force]"],
  ["checkpoints", "hx checkpoints <runId> [--json]"],
  ["pause", "hx pause <runId>"],
  ["continue", "hx continue <runId>"],
  ["runs", "hx runs rm <runId> [--force]"],
  ["runs", 'hx runs rename <runId> "<nome>"'],
  ["projects", "hx projects rm <raiz> [--runs] [--force] · hx projects show <raiz>"],
  ["worktrees", "hx worktrees clean [--dry-run]"],
  ["check", "hx check"],
  [
    "review",
    "hx review [--diff <base>..<head> | --pr <n>] [--task <texto>] [--comment] [--verdict-as-review]",
  ],
  ["pr", "hx pr <runId> [--base <branch>] [--issue <n> [--close]]"],
  ["fix-ci", "hx fix-ci --pr <n> | --branch <b> [--max-attempts N]"],
  ["upgrade", "hx upgrade [v1.2.3] [--dry-run] [--no-test] [--force]"],
  ["version", "hx version"],
  ["wiki", "hx wiki <init|orient|new|ingest|index|feature|log|lint>"],
  ["eval", "hx eval <suite> [--repeat k] [--check-oracles] | hx eval --compare A B"],
  ["stats", "hx stats [--json] [--keep-rate [--since 30d]]"],
  [
    "memory",
    "hx memory sessions [--json] | hx memory prune [--yes] | hx memory status | hx memory manutencao [--instalar] [--keep N]",
  ],
  ["prices", "hx prices update [--instalar] | hx prices status [--json]"],
  ["authorizations", "hx authorizations [--run <id>] [--json]"],
  ["mcp", "hx mcp"],
  [
    "cc",
    "hx cc statusline | hx cc hook | hx cc install [--otel [--otel-port N]] [--root <projeto>] | hx cc user-statusline [--remove]",
  ],
  ["observatorio", "hx observatorio [serve [observatorio.toml]]"],
  ["help", "hx help"],
];

export function helpText(): string {
  return `hx — harness de agentes de código

uso:
  hx                      abre a TUI (hx "<pedido>" abre já com o pedido)
${USAGE_LINES.map(([, usage]) => `  ${usage}`).join("\n")}

Todo comando aceita --root <dir> (padrão: a pasta atual).

Primeiros passos:
  1. hx init              prepara o projeto (.hx/, AGENTS.md, wiki)
  2. hx setup             guiado: escolha OpenAI, Claude (Anthropic), Gemini ou outro provedor.
                          Os três primeiros: o hx instala e configura o CLIProxy e o shim, mostra o
                          link do login (OAuth) e aponta o hx para o shim (127.0.0.1:8788/openai/v1).
                          Outro: OpenRouter ou NVIDIA NIM (chave, pelo shim) ou um endpoint
                          OpenAI-compatível direto. Depois: modelo do implementador e dos juízes
                          (de preferência de outra família), o sandbox, a statusline do Claude Code
                          (opcional) e o doctor. Sem terminal: hx setup --provider <p> ou
                          --llm-url <url> --llm-key-env <VAR> --model <id> --judge-model <id>.
                          Refazer o login de uma conta: hx proxy login (menu) ou hx proxy login <provedor>;
                          numa sessão SSH ele mostra o túnel ou usa o login por código.
                          No terminal o setup é uma TUI (setas, filtro); HX_PLAIN=1 usa perguntas de linha.
  3. hx doctor            confere chave, endpoint, modelos e juízes
  4. hx run "<tarefa>"    implementa, valida nos portões e revisa
`;
}
