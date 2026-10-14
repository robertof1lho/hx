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
    "hx setup [--llm-url <url>] [--llm-key-env <VAR>] [--model <id>] [--judge-model <id>] [--global] [--sandbox|--no-sandbox] [--yes]",
  ],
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
  ["memory", "hx memory sessions [--json] | hx memory prune [--yes]"],
  ["authorizations", "hx authorizations [--run <id>] [--json]"],
  ["mcp", "hx mcp"],
  [
    "cc",
    "hx cc statusline | hx cc hook | hx cc install [--otel [--otel-port N]] [--root <projeto>]",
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
  2. hx setup             guiado: endpoint de LLM (dialeto OpenAI), chave, modelo do implementador
                          e dos juízes (de preferência de outra família) e o sandbox; roda o doctor.
                          Sem terminal: hx setup --llm-url <url> --llm-key-env <VAR> --model <id>
                          --judge-model <id>. As mesmas flags valem no hx init.
                          Sem nada disso vale o endpoint padrão (http://127.0.0.1:8317/v1, chave
                          em $HX_PROXY_KEY); dá para editar [llm] e [models] no .hx/config.toml.
  3. hx doctor            confere chave, endpoint, modelos e juízes
  4. hx run "<tarefa>"    implementa, valida nos portões e revisa
`;
}
