// paridade: reference/harness/skills/loader.py::_parse_frontmatter
// Frontmatter mínimo `chave: valor`, sem dependência de YAML.

export function parseFrontmatter(text: string): { meta: Record<string, string>; body: string } {
  if (!text.startsWith("---")) return { meta: {}, body: text };
  const end = text.indexOf("\n---", 3);
  if (end === -1) return { meta: {}, body: text };
  const head = text.slice(3, end);
  let body = text.slice(end + 4);
  const meta: Record<string, string> = {};
  for (const line of head.split("\n")) {
    if (line.includes(":") && !line.trim().startsWith("#")) {
      const idx = line.indexOf(":");
      const k = line.slice(0, idx).trim();
      const v = line
        .slice(idx + 1)
        .trim()
        .replace(/^["']|["']$/g, "");
      meta[k] = v;
    }
  }
  body = body.replace(/^\n+/, "");
  return { meta, body };
}
