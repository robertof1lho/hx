# ADR-0028: Teto de comandos e rede dos workers vem do projeto

- **Status:** aceito
- **Data:** 2026-10-06
- **Relacionados:** ADR-0016 (emendado), SPEC-0011, SPEC-0014
- **Emenda:** ADR-0016

## Contexto

No ADR-0016 a capacidade de um worker é perfil vanilla ∩ política do projeto ∩ grant, e o
projeto só restringe. Os perfis vanilla fixam comandos Bun (`bun test`, `bun run tsc --noEmit`,
`bun run lint`, `src/workers/profiles.ts:97,131,148`) e `network: ["loopback:8317"]`, que o
parser recusa (`src/operations/jail.ts:669`). Resultado: num projeto Python, Go ou Rust o
code-writer não roda os testes, e nenhum projeto consegue liberar um host a um worker
(SPEC-0014 §1).

## Decisão

1. Os perfis vanilla deixam de fixar comandos e rede. O teto de comandos de um worker é a
   união dos comandos dos portões do projeto (`[[validation.gates]]`) com o `allow_commands`
   declarado na política dele; o teto de rede é o que a política declara.
2. O que continua do ADR-0016: ferramentas, caminhos de leitura e escrita e skills seguem como
   interseção com o vanilla; grants por tarefa só restringem; o jail sem rede e o piso do modo
   `auto` (ADR-0024) continuam valendo por cima.
3. `hx init` gera os portões e o `allow_commands` a partir da pilha detectada.

## Alternativas consideradas
| Alternativa | Por que não |
|---|---|
| Perfis vanilla por linguagem (python-writer, go-writer…) | Multiplica perfis e ainda não cobre pilhas fora da lista |
| Manter vanilla fixo e deixar o projeto ampliar livremente | Perde o teto: qualquer comando entraria pela política |

## Consequências

- O teto passa a ser auditável num lugar só: o `config.toml` e o `workers.toml` do projeto, que
  são versionados e revisados.
- Um portão mal escrito amplia o que o worker pode rodar; a defesa é a revisão da política e o
  jail.
