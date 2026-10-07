# ADR-0027: Executável para Windows além de Linux

- **Status:** aceito
- **Data:** 2026-10-06
- **Relacionados:** ADR-0023 (emendado), ADR-0009, ADR-0018, ADR-0026, SPEC-0014
- **Emenda:** ADR-0023

## Contexto

O ADR-0023 restringiu o hx a Ubuntu. Em 2026-10-06 o operador decidiu: "o projeto também
precisa ter executável válido para Windows". O sandbox padrão (ai-jail, bubblewrap) só existe no
Linux, e o governo de recursos usa cgroup/systemd e `/proc`. O `LocalOperations` já roda comandos
pelo `bash` do Git for Windows quando ele está no PATH e cai em `cmd /c` sem ele
(`src/operations/local.ts:122`). macOS continua fora: o pedido foi Windows.

## Decisão

1. **Plataformas:** Linux x64/arm64 (primária, ADR-0023) e **Windows x64**. A release publica
   `hx-windows-x64.exe`, compilado com `bun build --compile --target=bun-windows-x64`, sem
   exigir Bun na máquina.
2. **"Executável válido" no Windows** quer dizer que, num `windows-latest` limpo, funcionam:
   `hx version`, `hx doctor`, `hx init` (com o padrão de repositório), `hx wiki
   orient|index|lint`, `hx check`, e `hx run` com backend `local` ou `container` (Docker
   Desktop). A CI verifica isso a cada push.
3. **Sandbox:** sem ai-jail no Windows, o backend `jail` continua falhando fechado com uma
   mensagem que manda declarar `local` ou `container`. `hx init` no Windows grava `backend =
   "local"` e o opt-in dos workers sem jail (SPEC-0014 D7) explicitamente, com comentário,
   como já faz no Linux quando falta o ai-jail. O report marca `unsandboxed_run`.
4. **Shell:** comandos de agente e portões rodam pelo `bash` do Git for Windows quando
   presente; sem ele, por `cmd.exe`. O `<run_context>` e o `hx doctor` dizem qual shell vale, e o
   doctor recomenda o Git for Windows.
5. **Caminhos:** o hx aceita `\` e `/`, compara caminhos sem diferenciar maiúsculas no
   Windows e devolve caminhos com `/` nas saídas de ferramenta.
6. **Recursos:** sem cgroup/systemd/`/proc`, o governo de recursos degrada para o teto por
   processo já existente; a trava de um run por máquina continua.

## Alternativas consideradas
| Alternativa | Por que não |
|---|---|
| Exigir WSL e tratar Windows como Linux | Não é um executável Windows; o operador pediu `.exe` válido |
| Sandbox nativo do Windows (AppContainer, Windows Sandbox) | Custo alto e sem caminho em Bun; `container` via Docker Desktop cobre quem precisa de isolamento |
| PowerShell como shell padrão | Os portões e prompts são escritos em sintaxe POSIX; Git Bash cobre o caso comum e `cmd` fica de reserva |

## Consequências

- A CI ganha uma perna `windows-latest` (custo de runner) e o código precisa evitar
  suposições POSIX (`setsid`, `/proc`, `cp -a`, separador `/`).
- Runs no Windows são sem sandbox por padrão; a defesa é o opt-in explícito, a marca no report
  e o modo `strict` de permissões.
- Gatilho para revisar: pedido real de macOS, ou de sandbox nativo no Windows.
