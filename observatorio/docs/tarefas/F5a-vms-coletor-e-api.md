# Tarefa F5a: VMs da Oracle — coletor por SSH e API

## Objetivo
O observatório passa a acompanhar as **VMs da Oracle** do operador: os **projetos** que rodam
nelas (serviços systemd com seus processos, portas, logs e versão), os **containers**
(Docker/Podman) e os **recursos** da máquina. Esta tarefa entrega a coleta e a API; a tela da TUI
é a F5b.

## Contexto
- VM atual: alias SSH `planner` (`~/.ssh/config`; Ubuntu, x86_64, 2 vCPU, **954 MB de RAM**).
  Projetos nela hoje: `os-study-planner` (serviço `os-study-planner`, `~/os-study-planner`, porta
  `127.0.0.1:3001`, não é repositório git) e `cliproxy` (serviço `cliproxy`, `~/cliproxy`, porta
  `127.0.0.1:8317`). Ainda **sem Docker/Podman** instalado; outra VM (`oficina`, ARM) virá depois.
- Por causa da memória da VM, **nada roda nela além de comandos de leitura**: o coletor roda na
  máquina do operador e faz **uma** chamada `ssh` por atualização, com um script fixo de leitura.
- Saídas reais em `test/fixtures/vm/` (colocadas pelo operador; não inventar outras):
  - `planner-probe.txt` — saída de um script de leitura na VM real, em seções `### <nome>`:
    `host`, `loadavg`, `meminfo`, `uptime`, `df`, `services`, `show` (`systemctl show`),
    `ports` (`ss -ltnpH`), `containers` (vazia: sem runtime), `journal <serviço>`
    (`journalctl -o short-iso`). E-mail e caminhos de credencial já redigidos.
  - `docker-ps-langfuse.jsonl` e `docker-stats-langfuse.jsonl` — `docker ps -a --format
    '{{json .}}'` e `docker stats --no-stream --format '{{json .}}'` reais (Langfuse local, 6
    containers de um compose), para o formato dos containers.
- Arquitetura do observatório: `src/config.ts` (lê `observatorio.toml`), `src/server.ts` (rotas
  `/api/...`), `src/sources/` (leitores puros). Bun puro, sem dependência nova, TS estrito sem `any`.

## Escopo
- Crie: `src/vms/` (script de leitura, parser puro, coletor com `ssh` injetável, redação),
  `test/vms.test.ts`.
- Altere: `src/config.ts` (seção `[[vms]]`), `src/server.ts` (rotas novas), `observatorio.toml`
  (a VM `planner` com os dois projetos), `docs/PRODUTO.md` (fonte de dados nova, só a tabela).
- Permanece: `tui/**`, `public/**`, `src/sources/**`, `test/fixtures/**`.

## Contrato
1. **Configuração** em `observatorio.toml`:
   ```toml
   [[vms]]
   name = "planner"
   ssh = "planner"            # alias do ~/.ssh/config
   [[vms.projects]]
   name = "os-study-planner"
   service = "os-study-planner"
   dir = "~/os-study-planner"
   health = "http://127.0.0.1:3001/"   # opcional; consultado DE DENTRO da VM
   ```
   Contêineres não são configurados: todos os do runtime aparecem, agrupados pelo rótulo
   `com.docker.compose.project` quando houver.
2. **Script de leitura fixo**, enviado como argumento único do `ssh` (`-o BatchMode=yes -o
   ConnectTimeout=5`, `ControlMaster=auto`/`ControlPersist=60`), produzindo as seções do
   `planner-probe.txt` mais, por projeto, `git -C <dir> log -1 --format=%h%x09%cI%x09%s` (quando
   for repositório) e o código HTTP de `curl -s -o /dev/null -w '%{http_code}' -m 3 <health>`.
   Contêineres: `docker` ou `podman` (o que existir), `ps -a` e `stats --no-stream` em JSON.
   Para as séries do painel (F5b): a linha `cpu` de `/proc/stat` e `/proc/net/dev`; CPU % e
   rede (bytes/s por interface) saem da **diferença entre duas coletas** (a primeira coleta não
   tem taxa).
   **Só leitura:** o script não contém `sudo`, `restart`, `stop`, `start`, `kill`, `rm`, `exec`
   nem redirecionamento para arquivo — e um teste garante isso.
3. **Parser puro** (`parseProbe(text) → VmSnapshot`): host, arquitetura, núcleos, carga 1/5/15,
   memória total/disponível, swap, uptime, disco `/`; por serviço: estado, subestado, desde
   quando, reinícios, memória, CPU acumulada, diretório; portas com o processo e o pid; por
   projeto: serviço + portas do pid principal + últimas linhas do log + commit + saúde HTTP;
   contêineres com nome, imagem, estado, saúde, status, CPU %, memória, rede, projeto compose.
4. **Redação** antes de sair do coletor (logs e rótulos): e-mails, caminhos sob `auth/`,
   `Bearer …`, `sk-…`, e valores de `*key*`/`*token*`/`*secret*`/`*password*` viram `<redigido>`.
5. **Estados da VM**: `ok`, `degradada` (serviço de projeto `failed`/inativo, contêiner
   `exited`/`unhealthy`, saúde HTTP ≠ 2xx/3xx, memória disponível < 10%, disco > 90%),
   `inacessível` (ssh: conexão/timeout) e `erro de autenticação` (ssh exit 255 com
   `Permission denied`) — com a mensagem curta. Nunca uma exceção na API.
6. **API**: `GET /api/vms` → lista com nome, estado, motivo, recursos resumidos, contagem de
   projetos e contêineres por estado, `coletadoEm`; `GET /api/vms/:name` → snapshot completo
   (logs limitados a 20 linhas por serviço). Cache de 10 s por VM (o `ssh` não é refeito a cada
   requisição); VMs coletadas em paralelo.
7. **Histórico em memória** para as séries do painel: o servidor guarda as últimas 360 coletas por
   VM (1 h a 10 s) — CPU %, memória usada, carga 1, rede rx/tx, e CPU %/memória por contêiner —
   e as devolve em `GET /api/vms/:name/series` (`{ t[], cpu[], mem[], load1[], rx[], tx[],
   containers: { <nome>: { cpu[], mem[] } } }`).

## Critérios
| # | Critério | Como se verifica |
|---|---|---|
| 1 | `[[vms]]` e `[[vms.projects]]` lidos do `observatorio.toml`; ausentes = lista vazia; malformados = aviso, sem derrubar | teste de `loadConfig` |
| 2 | `parseProbe` extrai recursos, serviços, portas e logs do `planner-probe.txt` real: `os-study-planner` ativo com porta 3001 e pid 30994, `cliproxy` com 8317, 954 MB de RAM total | teste com a fixture |
| 3 | Contêineres do `docker-ps/stats-langfuse.jsonl`: 6 contêineres no projeto compose `langfuse-local`, com saúde (`healthy`/`none`), CPU % e memória | teste com as fixtures |
| 4 | Script de leitura sem comando de escrita (lista do contrato item 2) | teste sobre o texto do script |
| 5 | Redação: nenhum e-mail, caminho `auth/` ou valor de segredo sai do coletor | teste com linhas reais do journal do `cliproxy` (fixture) e casos de `Bearer`/`sk-` |
| 6 | Estados `ok`/`degradada`/`inacessível`/`erro de autenticação` com motivo, com `ssh` injetável (saída da fixture, exit 255, timeout) | teste do coletor |
| 7 | `GET /api/vms` e `GET /api/vms/:name` com cache de 10 s (duas requisições = um `ssh`); VM desconhecida → 404 | teste do servidor com `ssh` injetável |
| 8 | CPU % e rede/s a partir de duas coletas (`/proc/stat`, `/proc/net/dev`); primeira coleta sem taxa; `GET /api/vms/:name/series` limitado a 360 pontos | teste com duas saídas do probe (a fixture e uma cópia com contadores avançados) |
| 9 | Portões verdes | `bun test`, `bun run typecheck`, `bun run tui:vet`, `bun run tui:test` |

## Pronto quando
Os 9 critérios verificados com teste e os portões verdes. Nenhum teste faz `ssh` de verdade.

## Relatório
Tabela critério → estado → evidência (arquivo:linha); arquivos criados/alterados; suposições.
