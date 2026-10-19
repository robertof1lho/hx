// Normaliza padrões JSON Schema que o endpoint de function-calling da OpenAI
// não aceita.  Claude Code usa propriedades Unicode (\p{Cc}, etc.) nos schemas
// de algumas tools; o CLIProxy as repassa ao GPT, cujo validador rejeita a regex.

const unicodeProperty = /\\+p\{([A-Za-z]{2})\}/g;

function normalizePattern(pattern: string): string | undefined {
  let unsupported = false;
  const normalized = pattern.replace(unicodeProperty, (_all, property: string) => {
    switch (property) {
      // Caracteres de controle têm equivalente ASCII preciso e portátil.
      case "Cc":
        return "\\x00-\\x1F\\x7F";
      // Não há equivalente curto e portável em regex ECMAScript/OpenAI para
      // format e separadores Unicode. Removê-los amplia a validação local,
      // mas não altera o contrato JSON da tool.
      case "Cf":
      case "Zl":
      case "Zp":
        return "";
      default:
        unsupported = true;
        return "";
    }
  });

  // Se restou qualquer propriedade Unicode (inclusive escrita com escapes
  // adicionais), omitir o pattern é preferível a rejeitar toda a tool call.
  return unsupported || /\\+p\{/.test(normalized) ? undefined : normalized;
}

function normalizeValue(value: unknown): void {
  if (Array.isArray(value)) {
    for (const item of value) normalizeValue(item);
    return;
  }
  if (value === null || typeof value !== "object") return;

  const schema = value as Record<string, unknown>;
  if (typeof schema.pattern === "string") {
    const pattern = normalizePattern(schema.pattern);
    if (pattern === undefined) Reflect.deleteProperty(schema, "pattern");
    else schema.pattern = pattern;
  }
  for (const child of Object.values(schema)) normalizeValue(child);
}

/** Mutates only tool parameter schemas in an already OpenAI-shaped request. */
export function normalizeOpenAIToolSchemas(request: {
  tools?: Array<{ function?: { parameters?: Record<string, unknown> } }>;
}): void {
  for (const tool of request.tools ?? []) {
    if (tool.function?.parameters) normalizeValue(tool.function.parameters);
  }
}
