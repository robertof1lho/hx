// SPEC-0015 I1 (D7): imagens anexadas à tarefa de um run. Carrega e valida (formato pelos bytes
// mágicos, teto de tamanho) ANTES de qualquer chamada ao modelo, monta a parte `image_url` do
// dialeto OpenAI (data URL base64) e tira os dados da imagem do payload gravado em eventos.
import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import type { ContentPart, Message, MessageContent } from "./llm.ts";

/** Teto padrão por imagem (`[llm] max_image_bytes`). */
export const DEFAULT_MAX_IMAGE_BYTES = 5 * 1024 * 1024;

export interface ImageAttachment {
  /** Caminho como o operador deu (para mensagens e eventos). */
  path: string;
  mime: string;
  bytes: number;
  sha256: string;
  /** `data:<mime>;base64,<...>` — vai no corpo do pedido, nunca em evento. */
  dataUrl: string;
}

/** Imagem recusada (formato, ausência, tamanho): o run não começa. */
export class ImageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ImageError";
  }
}

/** Formato pelos bytes mágicos — a extensão não decide nada. */
function sniffMime(b: Uint8Array): string | null {
  const at = (i: number, ...xs: number[]) => xs.every((x, k) => b[i + k] === x);
  if (at(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return "image/png";
  if (at(0, 0xff, 0xd8, 0xff)) return "image/jpeg";
  if (at(0, 0x47, 0x49, 0x46, 0x38) && (b[4] === 0x37 || b[4] === 0x39) && b[5] === 0x61)
    return "image/gif";
  if (at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50)) return "image/webp";
  return null;
}

/** Lê e valida uma imagem; `cwd` resolve caminho relativo. Lança `ImageError`. */
export function loadImage(
  path: string,
  opts: { cwd?: string; maxBytes?: number } = {},
): ImageAttachment {
  const max = opts.maxBytes ?? DEFAULT_MAX_IMAGE_BYTES;
  const full = resolve(opts.cwd ?? process.cwd(), path);
  let size: number;
  try {
    const st = statSync(full);
    if (!st.isFile()) throw new ImageError(`imagem '${path}' não é um arquivo`);
    size = st.size;
  } catch (e) {
    if (e instanceof ImageError) throw e;
    throw new ImageError(`imagem '${path}' não encontrada`);
  }
  if (size > max) {
    throw new ImageError(
      `imagem '${path}' tem ${size} bytes, acima do teto de ${max} ([llm] max_image_bytes)`,
    );
  }
  const data = readFileSync(full);
  const mime = sniffMime(data);
  if (!mime) {
    throw new ImageError(`imagem '${path}' não é PNG, JPEG, WebP nem GIF (formato não suportado)`);
  }
  return {
    path,
    mime,
    bytes: data.length,
    sha256: createHash("sha256").update(data).digest("hex"),
    dataUrl: `data:${mime};base64,${data.toString("base64")}`,
  };
}

export function loadImages(
  paths: readonly string[],
  opts: { cwd?: string; maxBytes?: number } = {},
): ImageAttachment[] {
  return paths.map((p) => loadImage(p, opts));
}

/** Conteúdo da 1ª mensagem do usuário: texto puro sem imagens; com elas, texto + partes. */
export function userContent(text: string, images: readonly ImageAttachment[] = []): MessageContent {
  if (images.length === 0) return text;
  return [
    { type: "text", text },
    ...images.map((img): ContentPart => ({ type: "image_url", image_url: { url: img.dataUrl } })),
  ];
}

/** Metadados de uma imagem para evento (sem dados nem caminho absoluto). */
export function imageMeta(img: ImageAttachment): Record<string, unknown> {
  return { path: img.path, mime: img.mime, bytes: img.bytes, sha256: img.sha256 };
}

const DATA_URL_RE = /^data:([^;,]+);base64,(.*)$/s;

function partForPayload(part: ContentPart): unknown {
  if (part.type !== "image_url") return part;
  const m = DATA_URL_RE.exec(part.image_url.url);
  if (!m) return part; // URL remota: não há dado a esconder
  const data = Buffer.from(m[2] ?? "", "base64");
  return {
    type: "image_url",
    image_url: {
      mime: m[1],
      bytes: data.length,
      sha256: createHash("sha256").update(data).digest("hex"),
    },
  };
}

/**
 * Mensagens para payload gravado (eventos, history da compactação, Langfuse): cada imagem em data
 * URL vira `{mime, bytes, sha256}` (SPEC-0015 I1). Mensagens só de texto passam intactas.
 */
export function payloadMessages(messages: readonly Message[]): Record<string, unknown>[] {
  return messages.map((m) =>
    Array.isArray(m.content) ? { ...m, content: m.content.map(partForPayload) } : m,
  );
}
