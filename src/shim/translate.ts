import { providerFamily } from "./tokenizer.ts";
// Anthropic Messages API  <->  OpenAI chat.completions. Funções puras.
import { isObj, mapStopReason, num, safeJson } from "./util.ts";

// ---------- shapes OpenAI que a gente monta / lê ----------

interface OpenAIToolCall {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
}

type OpenAIUserPart =
  | { type: "text"; text: string }
  | { type: "image_url"; image_url: { url: string } };

interface OpenAIMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string | OpenAIUserPart[] | null;
  tool_calls?: OpenAIToolCall[];
  tool_call_id?: string;
}

interface OpenAITool {
  type: "function";
  function: { name: string; description: string; parameters: Record<string, unknown> };
}

type OpenAIToolChoice =
  | "auto"
  | "required"
  | "none"
  | { type: "function"; function: { name: string } };

export interface OpenAIRequest {
  model: string;
  messages: OpenAIMessage[];
  max_tokens?: number;
  temperature?: number;
  top_p?: number;
  stop?: string[];
  stream?: boolean;
  stream_options?: { include_usage: true };
  tools?: OpenAITool[];
  tool_choice?: OpenAIToolChoice;
  user?: string;
  prompt_cache_key?: string;
  reasoning_effort?: "minimal" | "low" | "medium" | "high" | "xhigh";
  thinking_level?: "minimal" | "low" | "medium" | "high";
}

/** Removes effort controls unsupported by the resolved upstream family. */
export function normalizeOpenAIEffort(request: Record<string, unknown>): Record<string, unknown> {
  const out = { ...request };
  if (providerFamily(String(out.model ?? "")) !== "openai")
    Reflect.deleteProperty(out, "reasoning_effort");
  return out;
}

// ---------- helpers ----------

export function mapModel(name: string, map: Record<string, string>): string {
  if (name.startsWith("claude-gateway-")) return name.slice("claude-gateway-".length);
  return map[name] ?? name;
}

/**
 * Nome legível para os modelos Claude no seletor do Claude Code.
 *
 * O CLIProxy usa IDs estáveis, por exemplo `claude-opus-4-5-20251101`.
 * Datas de lançamento não ajudam na escolha, portanto são omitidas; sufixos
 * semânticos, como `thinking`, permanecem. IDs de outros provedores são
 * intencionalmente preservados: `gpt-5.6-terra` continua sendo esse nome.
 */
export function normalizedModelDisplayName(id: string): string {
  const parts = id.split("-");
  if (parts.length < 3 || parts[0]?.toLowerCase() !== "claude") return id;

  const family = parts[1]?.toLowerCase();
  if (!family || !["opus", "sonnet", "haiku", "fable"].includes(family)) return id;

  const major = parts[2];
  if (!major || !/^\d{1,2}$/.test(major)) return id;

  let index = 3;
  let version = major;
  const minor = parts[index];
  if (minor && /^\d{1,2}$/.test(minor)) {
    version += `.${minor}`;
    index += 1;
  }

  const suffix = parts
    .slice(index)
    .filter((part) => !/^\d{8}$/.test(part))
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
  const label = family.charAt(0).toUpperCase() + family.slice(1);
  return suffix ? `${label} ${version} ${suffix}` : `${label} ${version}`;
}

function systemText(sys: unknown): string {
  if (typeof sys === "string") return sys;
  if (Array.isArray(sys)) {
    return sys
      .filter(isObj)
      .filter((b) => b.type === "text")
      .map((b) => String(b.text ?? ""))
      .join("\n");
  }
  return "";
}

function toolResultText(c: unknown): string {
  if (typeof c === "string") return c;
  if (Array.isArray(c)) {
    return c
      .filter(isObj)
      .map((b) => (b.type === "text" ? String(b.text ?? "") : JSON.stringify(b)))
      .join("\n");
  }
  return c === undefined || c === null ? "" : JSON.stringify(c);
}

// ---------- request: Anthropic -> OpenAI ----------

export function anthropicToOpenAIRequest(
  body: Record<string, unknown>,
  modelMap: Record<string, string>,
): OpenAIRequest {
  const messages: OpenAIMessage[] = [];

  const sys = systemText(body.system);
  if (sys.length > 0) messages.push({ role: "system", content: sys });

  const inMsgs = Array.isArray(body.messages) ? body.messages : [];
  for (const raw of inMsgs) {
    if (!isObj(raw)) continue;
    const role = raw.role === "assistant" ? "assistant" : "user";
    const content = raw.content;

    if (typeof content === "string") {
      messages.push({ role, content });
      continue;
    }
    if (!Array.isArray(content)) continue;

    if (role === "assistant") {
      let text = "";
      const toolCalls: OpenAIToolCall[] = [];
      for (const b of content) {
        if (!isObj(b)) continue;
        if (b.type === "text") {
          text += String(b.text ?? "");
        } else if (b.type === "tool_use") {
          toolCalls.push({
            id: String(b.id ?? ""),
            type: "function",
            function: {
              name: String(b.name ?? ""),
              arguments: JSON.stringify(b.input ?? {}),
            },
          });
        }
        // thinking / redacted_thinking: descartados — upstreams não-Claude não entendem
      }
      const msg: OpenAIMessage = { role: "assistant", content: text.length > 0 ? text : null };
      if (toolCalls.length > 0) msg.tool_calls = toolCalls;
      messages.push(msg);
    } else {
      // user: tool_result -> mensagens role:"tool"; text/image -> mensagem role:"user"
      const parts: OpenAIUserPart[] = [];
      for (const b of content) {
        if (!isObj(b)) continue;
        if (b.type === "tool_result") {
          const toolUseId = String(b.tool_use_id ?? "").trim();
          // Validação: tool_result DEVE ter tool_use_id válido (não vazio)
          if (!toolUseId) {
            // Log de erro sem falhar — o upstream que enviou uma mensagem malformada
            console.error("[anthropic-shim] tool_result com tool_use_id vazio/inválido; pulando", {
              tool_result: b,
            });
            continue;
          }
          const body_ = toolResultText(b.content);
          messages.push({
            role: "tool",
            tool_call_id: toolUseId,
            content: b.is_error === true ? `[erro da ferramenta]\n${body_}` : body_,
          });
        } else if (b.type === "text") {
          parts.push({ type: "text", text: String(b.text ?? "") });
        } else if (b.type === "image" && isObj(b.source)) {
          const s = b.source;
          const mt = String(s.media_type ?? "image/png");
          const data = String(s.data ?? "");
          parts.push({ type: "image_url", image_url: { url: `data:${mt};base64,${data}` } });
        }
      }
      if (parts.length === 1 && parts[0]?.type === "text") {
        messages.push({ role: "user", content: parts[0].text });
      } else if (parts.length > 0) {
        messages.push({ role: "user", content: parts });
      }
    }
  }

  const out: OpenAIRequest = { model: mapModel(String(body.model ?? ""), modelMap), messages };

  if (typeof body.max_tokens === "number") out.max_tokens = body.max_tokens;
  if (typeof body.temperature === "number") out.temperature = body.temperature;
  if (typeof body.top_p === "number") out.top_p = body.top_p;
  if (Array.isArray(body.stop_sequences)) out.stop = body.stop_sequences.map(String);
  if (body.stream === true) {
    out.stream = true;
    out.stream_options = { include_usage: true };
  }

  if (Array.isArray(body.tools)) {
    const tools = body.tools.filter(isObj).map<OpenAITool>((t) => ({
      type: "function",
      function: {
        name: String(t.name ?? ""),
        description: String(t.description ?? ""),
        parameters: isObj(t.input_schema)
          ? (t.input_schema as Record<string, unknown>)
          : { type: "object", properties: {} },
      },
    }));
    if (tools.length > 0) out.tools = tools;
  }

  const tc = body.tool_choice;
  if (isObj(tc)) {
    if (tc.type === "auto") out.tool_choice = "auto";
    else if (tc.type === "any") out.tool_choice = "required";
    else if (tc.type === "none") out.tool_choice = "none";
    else if (tc.type === "tool" && typeof tc.name === "string")
      out.tool_choice = { type: "function", function: { name: tc.name } };
  }

  if (isObj(body.metadata) && typeof body.metadata.user_id === "string")
    out.user = body.metadata.user_id;

  const effort = thinkingEffort(body.thinking, body.output_config);
  if (effort) {
    switch (providerFamily(out.model)) {
      case "openai":
        out.reasoning_effort = effort;
        break;
      case "gemini":
        out.thinking_level = effort === "xhigh" ? "high" : effort;
        break;
      // Anthropic recebe `thinking` no payload original; outros upstreams
      // OpenAI-compatible não têm um parâmetro portátil para nível de esforço.
    }
  }

  // OpenAI oferece chave explícita de afinidade do prefix cache. Claude/Gemini
  // e NIM usam cache automático ou não expõem um campo compatível nesta API.
  if (providerFamily(out.model) === "openai") {
    out.prompt_cache_key = stableHash(JSON.stringify({ system: sys, tools: out.tools ?? [] }));
  }

  return out;
}

function thinkingEffort(
  thinking: unknown,
  outputConfig: unknown,
): "minimal" | "low" | "medium" | "high" | "xhigh" | undefined {
  const configured = isObj(outputConfig) ? outputConfig.effort : undefined;
  if (
    configured === "minimal" ||
    configured === "low" ||
    configured === "medium" ||
    configured === "high" ||
    configured === "xhigh"
  ) {
    return configured;
  }
  if (!isObj(thinking)) return undefined;
  const effort = thinking.effort;
  if (
    effort === "minimal" ||
    effort === "low" ||
    effort === "medium" ||
    effort === "high" ||
    effort === "xhigh"
  ) {
    return effort;
  }
  // Compatibilidade com a forma legada do Messages API.
  if (thinking.type === "enabled") return "high";
  return undefined;
}

export function cacheStrategyFor(model: string): string {
  switch (providerFamily(model)) {
    case "openai":
      return "openai-prompt-cache-key";
    case "anthropic":
      return "provider-prefix-cache";
    case "gemini":
      return "provider-implicit-cache";
    case "nvidia":
      return "stable-prefix-only";
    case "openrouter":
      return "provider-implicit-cache";
    default:
      return "none";
  }
}

function stableHash(value: string): string {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return `hx-${(hash >>> 0).toString(16)}`;
}

// ---------- response não-stream: OpenAI -> Anthropic ----------

export function openAIToAnthropicResponse(
  oai: Record<string, unknown>,
  requestedModel: string,
): Record<string, unknown> {
  const choices = Array.isArray(oai.choices) ? oai.choices : [];
  const choice = isObj(choices[0]) ? choices[0] : {};
  const message = isObj(choice.message) ? choice.message : {};

  const content: unknown[] = [];
  if (typeof message.content === "string" && message.content.length > 0) {
    content.push({ type: "text", text: message.content });
  }
  if (Array.isArray(message.tool_calls)) {
    for (const tcRaw of message.tool_calls) {
      if (!isObj(tcRaw) || !isObj(tcRaw.function)) continue;
      const toolId = String(tcRaw.id ?? "").trim();
      // Validação: tool_call DEVE ter ID válido
      if (!toolId) {
        console.error("[anthropic-shim] OpenAI tool_call sem ID válido; pulando", {
          tool_call: tcRaw,
        });
        continue;
      }
      content.push({
        type: "tool_use",
        id: toolId,
        name: String(tcRaw.function.name ?? ""),
        input: safeJson(String(tcRaw.function.arguments ?? "")),
      });
    }
  }

  const usage = isObj(oai.usage) ? oai.usage : {};
  const rawId = String(oai.id ?? crypto.randomUUID());
  return {
    id: rawId.startsWith("msg_") ? rawId : `msg_${rawId}`,
    type: "message",
    role: "assistant",
    model: requestedModel,
    content,
    stop_reason: mapStopReason(choice.finish_reason),
    stop_sequence: null,
    usage: {
      input_tokens: num(usage.prompt_tokens),
      output_tokens: num(usage.completion_tokens),
    },
  };
}

// ---------- GET /v1/models: OpenAI list -> Anthropic list ----------

/**
 * Converte a lista de modelos do CLIProxy para o formato Anthropic,
 * injetando aliases definidos em config.toml como entradas extras.
 * Cada alias aparece com display_name "alias → <target>" para ficar legível no /model picker.
 */
export function openAIModelsToAnthropic(
  oai: Record<string, unknown>,
  aliases: Record<string, string> = {},
  exposeGatewayAliases = false,
): Record<string, unknown> {
  const data = Array.isArray(oai.data) ? oai.data : [];

  // modelos nativos do upstream (CLIProxy)
  const nativeIds = new Set<string>();
  const native = data.filter(isObj).flatMap((m) => {
    const id = String(m.id ?? "");
    if (!id || nativeIds.has(id)) return [];
    nativeIds.add(id);
    return [
      {
        type: "model",
        id,
        display_name: normalizedModelDisplayName(id),
        created_at: new Date(
          (num(m.created) || Math.floor(Date.now() / 1000)) * 1000,
        ).toISOString(),
      },
    ];
  });

  // conjunto de IDs nativos para evitar duplicatas

  // aliases definidos pelo usuário — aparecem antes dos nativos para ficarem no topo
  const aliasEntries = Object.entries(aliases)
    .filter(([alias]) => !nativeIds.has(alias)) // só se o alias não colide com ID nativo
    .map(([alias, target]) => ({
      type: "model",
      id: alias,
      display_name: `${alias} → ${target}`,
      created_at: new Date().toISOString(),
    }));

  const gatewayEntries = exposeGatewayAliases
    ? native
        .filter((model) => !/^(claude|anthropic)(?:[-_]|$)/i.test(model.id))
        .map((model) => ({
          type: "model",
          id: `claude-gateway-${model.id}`,
          display_name: model.display_name,
          created_at: model.created_at,
        }))
    : [];
  const models = [...aliasEntries, ...gatewayEntries, ...native];
  return {
    data: models,
    has_more: false,
    first_id: models[0]?.id ?? null,
    last_id: models.length > 0 ? (models[models.length - 1]?.id ?? null) : null,
  };
}
