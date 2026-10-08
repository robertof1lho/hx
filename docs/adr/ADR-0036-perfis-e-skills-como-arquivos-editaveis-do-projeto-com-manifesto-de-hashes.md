# ADR-0036: Perfis e skills como arquivos editáveis do projeto, com manifesto de hashes

- **Status:** aceito
- **Data:** 2026-10-08
- **Relacionados:** ADR-0018 (executável portável, `hx upgrade`), ADR-0026 (piso embutido e padrão de repositório do `hx init`), ADR-0033 (como as skills chegam aos agentes)

## Contexto

Com o ADR-0026, todo projeto resolve os perfis e as skills padrão pelo piso embutido no binário
(gravado em `$HX_HOME/builtin/<hash>/`) ou pela release fixada em `.hx/lib`. O `hx doctor`
listava os 16 perfis e as 24 skills, mas o projeto criado por `hx init --offline` não tinha
nenhum deles em `.ai/agents/` nem em `.ai/skills/`: só dois `.gitkeep`. O operador não tinha o
que ler, editar ou versionar, e uma edição feita em `$HX_HOME/builtin/` sumia na build seguinte.
Copiar os arquivos para o projeto resolve isso, mas cria outro problema: um `hx upgrade`
ingênuo apagaria as edições, e um que nunca toca nos arquivos deixaria o projeto preso à
versão do dia do init.

## Decisão

1. **O init copia os arquivos.** `hx init` (com ou sem `--offline`) grava em `.ai/agents/` e
   `.ai/skills/` o conjunto efetivo de perfis e skills: o piso embutido sobreposto pela release
   em `.hx/lib`, com a mesma regra da resolução (perfil por arquivo, skill pela pasta inteira,
   com `references/` e anexos). Arquivo existente nunca é sobrescrito. A saída diz quantos
   perfis e skills foram gravados.
2. **Manifesto de hashes.** `.hx-manifest.json` em `.ai/` (versionado) guarda, por caminho relativo a
   `.ai/`, o SHA-256 do conteúdo que o hx gravou, mais `source` (a tag da release ou
   `piso embutido`) e `format: 1`. Arquivo com o hash do manifesto está intocado; hash
   diferente é edição do usuário. Arquivo que já existia antes do init e difere do hx fica fora
   do manifesto: é do projeto. O `.hx.lock` continua sendo só a tag da release.
3. **O upgrade respeita edições.** `hx upgrade <versão>` (depois de instalar a release) e
   `hx upgrade` sem versão (só o piso deste hx mais a release já fixada) atualizam os arquivos
   intocados e adicionam os novos. Um editado fica como está; se o hx mudou o arquivo desde a
   entrega, a versão nova vai para
   `<arquivo>.hx-new`, com uma lista em pt-BR para a mescla à mão; o hash antigo fica no
   manifesto, então ele continua editado no próximo upgrade. Um arquivo entregue e apagado pelo
   usuário continua apagado e é listado. Arquivo idêntico à versão nova só tem o hash
   atualizado (cobre a mescla manual).
4. **`--force` sobrescreve tudo.** No `hx upgrade`, `--force` lista os editados e apagados que
   serão sobrescritos e então grava a versão do hx em todos. O mesmo `--force` continua
   confirmando a troca de major version.
5. **Resolução inalterada.** O `.ai/` do projeto vence o piso, como no ADR-0026; o piso continua
   como fallback (por exemplo, `hx doctor` fora de um projeto ou um perfil apagado).
6. **O doctor mostra a origem.** `hx doctor` agrupa perfis e skills por origem (`projeto`,
   `global`, `release`, `piso`), e o `--json` traz `origens.agentes` e `origens.skills`.

## Alternativas consideradas
| Alternativa | Por que não |
|---|---|
| Continuar só com o piso embutido | O projeto não tem o que ler nem editar; edição em `$HX_HOME/builtin/` se perde na próxima build |
| Upgrade que sobrescreve `.ai/` | Apaga as edições do usuário sem aviso |
| Upgrade que nunca toca em `.ai/` | O projeto fica preso à versão do init; perfis e skills novos do hx não chegam |
| Hashes no `.hx.lock` | O `.hx.lock` é lido como uma tag (`hx version`, `hx upgrade`); misturar os formatos quebra quem o lê |
| Mescla automática de três vias | Exige guardar a base de cada arquivo e resolver conflito em prompt; o `.hx-new` com mescla à mão é previsível e suficiente para arquivos de prompt |
| Flag nova (`--overwrite`) em vez de reusar `--force` | O operador decidiu `--force`; o `hx upgrade` já lista o que sobrescreve antes de gravar |

## Consequências

- O projeto passa a versionar os perfis e skills que usa, e uma edição local vence o padrão sem
  depender de `.agents/`.
- `hx upgrade` é o único caminho que atualiza `.ai/`; quem usa só o binário novo, sem rodar
  `hx upgrade`, continua com os arquivos do init (o piso só preenche nomes ausentes).
- Arquivos `*.hx-new` aparecem no `git status` até o usuário mesclar e apagá-los. Eles não
  entram na resolução: perfis são `*.md` e skills são `SKILL.md`.
- `--force` faz duas coisas (major version e sobrescrita de `.ai/`). Gatilho para revisar: se
  alguém perder edições ao confirmar um major, separar as flags.
