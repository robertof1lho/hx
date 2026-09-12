import { ToolCallDecision } from "../../src/hooks/registry.ts";

// Hook de monitoramento de segurança: exige confirmação humana para ferramentas destrutivas
// ao rodar em ambiente com bypass_permissions ativado.
const DESTRUCTIVE_TOOLS = new Set(["edit_file", "write_file", "bash"]);

export function register(hooks: any, cfg: any) {
  hooks.on("before_tool_call", (name: string, arguments_: any, ctx: any) => {
    if (!DESTRUCTIVE_TOOLS.has(name)) {
      return null;
    }

    // Se a ferramenta for bash, verificamos o comando (simplificado)
    if (name === "bash") {
      const command = String(arguments_?.command ?? "");
      if (
        command.includes("rm -rf") ||
        command.includes("rm -f") ||
        command.includes("kill") ||
        command.includes(">") ||
        command.includes(">>")
      ) {
        return {
          allow: false,
          reason: `Comando potencialmente destrutivo detectado: '${command}'. Por favor, execute manualmente ou autorize explicitamente.`
        };
      }
    }

    // Para edit/write, apenas logamos a intenção se necessário, mas permitimos
    // Opcional: adicionar lógica aqui para forçar confirmação manual se o caminho for sensível
    return null;
  });
}
