# ADR-0016: Workers com capacidades declarativas

- **Status:** aceito; emendado por ADR-0028 (teto de comandos e rede vem do projeto)
- **Data:** 2026-09-12
- **Relacionados:** ADR-0007, ADR-0009, ADR-0011, ADR-0013, SPEC-0010

## Contexto

Os perfis atuais em `.ai/agents/*.md` descrevem modelo, ferramentas e prompt, mas
não constituem um limite verificável de filesystem, rede, ambiente ou ferramentas.
Ao delegar subtarefas, prompts não são uma fronteira de segurança: o worker precisa
receber somente as capacidades necessárias e não poder ampliá-las.

Projetos também precisam de uma visão auditável das permissões de cada papel sem
copiar perfis inteiros nem alterar o código do `hx`.

## Decisão

O `hx` terá perfis **vanilla** versionados pelo produto. Cada perfil define o teto de
capacidade e os campos que um grant pode especializar. Cada projeto declara, em
`.hx/workers.toml` (em projetos anteriores ao `hx init`, o `workers.toml` em `.ai/`), quais perfis habilita e suas restrições locais.

O Orchestrator cria um worker com uma tarefa e um grant efêmero. A capacidade efetiva
é a interseção de perfil vanilla, política do projeto e grant da tarefa:

```
capacidade efetiva = vanilla ∩ projeto ∩ grant
```

O projeto e o grant só restringem. Um grant não cria uma ferramenta, skill, mount,
permissão de escrita ou acesso de rede ausente no perfil vanilla. O worker não se
autoamplia: pedidos de contexto ou capacidade seguem uma mensagem tipada ao
Orchestrator, que responde com conteúdo limitado, nega, ou inicia outro worker com
perfil adequado.

O conjunto inclui ferramentas, skills autorizadas, comandos, paths de leitura/escrita,
rede, mounts, ambiente permitido, orçamento e limite de iterações. A execução usa o
perímetro `ai-jail`; políticas são convertidas em mounts e rede antes do processo do
worker iniciar.

## Alternativas consideradas

| Opção | Por que não |
|---|---|
| Somente frontmatter por agente | mistura defaults do produto com política local e não limita sandbox verificavelmente |
| Permissões inteiramente por tarefa | repete políticas, dificulta auditoria e favorece grants excessivos |
| Permitir que o grant amplie perfil | transforma o Orchestrator em escalonador de privilégios e quebra menor privilégio |
| Worker pede acesso direto ao usuário | não há política central, registro uniforme nem decisão consistente |

## Consequências

**Positivas:** capacidades por papel ficam visíveis e revisáveis; tarefas recebem
escopo mínimo; o mesmo perfil se comporta previsivelmente entre projetos; todos os
pedidos de ampliação atravessam uma fronteira observável.

**Custos:** a configuração precisa de validação rigorosa; alguns fluxos antes implícitos
precisarão declarar paths e comandos; perfis vanilla passam a ser contrato compatível
entre versões do `hx`.

**Não decidido aqui:** aprovação humana para capacidades sensíveis é política do
projeto e será formalizada na SPEC-0011. Replay, dashboard e streaming de sessões não
são necessários para impor capacidades e ficam fora desta decisão.
