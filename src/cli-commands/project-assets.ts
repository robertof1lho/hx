// decisão: ADR-0036 (perfis e skills como arquivos do projeto, com manifesto de hashes)
// Perfis e skills padrão como arquivos reais do projeto: `hx init` copia o conjunto efetivo
// (piso embutido sobreposto pela release em `.hx/lib`) para `.ai/agents/` e `.ai/skills/`, e
// `hx upgrade` o mantém atual sem pisar nas edições do usuário. O manifesto
// `.ai/.hx-manifest.json` guarda o SHA-256 de cada arquivo como o hx o entregou: arquivo com o
// mesmo hash está intocado e pode ser atualizado; hash diferente é edição do usuário.
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { builtinFloor } from "../config/builtin-floor.ts";
import { globalConfigDir } from "../config/index.ts";

/** Caminho do manifesto, relativo à raiz do projeto. */
export const MANIFEST_PATH = ".ai/.hx-manifest.json";
/** Sufixo da versão nova gravada ao lado de um arquivo editado pelo usuário. */
export const NEW_SUFFIX = ".hx-new";

/** Caminho relativo a `.ai/` (`agents/main.md`, `skills/tdd/SKILL.md`) → conteúdo. */
export type AssetSet = Map<string, string>;

export interface AssetManifest {
  /** Formato do arquivo; muda só com mudança incompatível. */
  format: 1;
  /** De onde veio a última entrega: a tag da release ou "piso embutido". */
  source: string;
  /** Caminho relativo a `.ai/` → SHA-256 do conteúdo que o hx gravou. */
  files: Record<string, string>;
}

export function sha256(text: string): string {
  return new Bun.CryptoHasher("sha256").update(text).digest("hex");
}

/** Arquivos sob `dir`, relativos a ele com `/`, em ordem estável. Diretório ausente → []. */
function walk(dir: string, prefix = ""): string[] {
  let entries: import("node:fs").Dirent[];
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const out: string[] = [];
  for (const e of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const rel = prefix ? `${prefix}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...walk(join(dir, e.name), rel));
    else if (e.isFile()) out.push(rel);
  }
  return out;
}

function isDir(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/**
 * O conjunto efetivo de perfis e skills padrão para o projeto: o piso embutido, sobreposto pela
 * release fixada em `.hx/lib` com a mesma regra da resolução (ADR-0026): a release vence por
 * nome — um perfil por arquivo, uma skill pela pasta inteira (com `references/` e anexos).
 */
export function collectAssets(projectRoot: string, home: string = globalConfigDir()): AssetSet {
  const abs = resolve(projectRoot);
  const out: AssetSet = new Map();
  const layers = [
    builtinFloor(abs, home),
    { agents: join(abs, ".hx/lib/agents"), skills: join(abs, ".hx/lib/skills") },
  ];
  for (const layer of layers) {
    if (!layer) continue;
    for (const rel of walk(layer.agents)) {
      if (rel.endsWith(".md") && !rel.includes("/")) {
        out.set(`agents/${rel}`, readFileSync(join(layer.agents, rel), "utf8"));
      }
    }
    if (!isDir(layer.skills)) continue;
    for (const skill of readdirSync(layer.skills).sort()) {
      const dir = join(layer.skills, skill);
      if (!existsSync(join(dir, "SKILL.md"))) continue;
      for (const key of [...out.keys()]) if (key.startsWith(`skills/${skill}/`)) out.delete(key);
      for (const rel of walk(dir)) {
        out.set(`skills/${skill}/${rel}`, readFileSync(join(dir, rel), "utf8"));
      }
    }
  }
  return out;
}

/** Nomes de perfis e de skills num conjunto (para as contagens do init). */
export function countAssets(paths: Iterable<string>): { agents: number; skills: number } {
  let agents = 0;
  const skills = new Set<string>();
  for (const p of paths) {
    if (p.startsWith("agents/")) agents++;
    else if (p.startsWith("skills/")) skills.add(p.split("/")[1] ?? "");
  }
  return { agents, skills: skills.size };
}

export function readManifest(projectRoot: string): AssetManifest {
  const empty: AssetManifest = { format: 1, source: "", files: {} };
  const path = join(projectRoot, MANIFEST_PATH);
  if (!existsSync(path)) return empty;
  try {
    const raw = JSON.parse(readFileSync(path, "utf8")) as Partial<AssetManifest>;
    const files: Record<string, string> = {};
    for (const [k, v] of Object.entries(raw.files ?? {})) if (typeof v === "string") files[k] = v;
    return { format: 1, source: typeof raw.source === "string" ? raw.source : "", files };
  } catch {
    throw new Error(
      `${MANIFEST_PATH} ilegível (JSON inválido). Corrija ou apague o arquivo: sem ele, todo arquivo de .ai/ diferente do hx conta como editado.`,
    );
  }
}

function writeManifest(projectRoot: string, manifest: AssetManifest): void {
  const sorted = Object.fromEntries(
    Object.entries(manifest.files).sort(([a], [b]) => (a < b ? -1 : 1)),
  );
  const path = join(projectRoot, MANIFEST_PATH);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify({ ...manifest, files: sorted }, null, 2)}\n`);
}

function writeAsset(projectRoot: string, rel: string, body: string): void {
  const path = join(projectRoot, ".ai", rel);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, body);
}

function readAsset(projectRoot: string, rel: string): string | null {
  const path = join(projectRoot, ".ai", rel);
  return existsSync(path) ? readFileSync(path, "utf8") : null;
}

export interface InstallResult {
  written: string[];
  /** Já existiam: nunca são sobrescritos. */
  kept: string[];
}

/**
 * `hx init`: grava em `.ai/` cada arquivo do conjunto que ainda não existe e registra o hash no
 * manifesto. Arquivo existente nunca é sobrescrito; se tiver o mesmo conteúdo do hx, entra no
 * manifesto como intocado (o upgrade pode atualizá-lo), senão fica de fora (é do projeto).
 */
export function installAssets(
  projectRoot: string,
  assets: AssetSet,
  source: string,
): InstallResult {
  const manifest = readManifest(projectRoot);
  const result: InstallResult = { written: [], kept: [] };
  for (const [rel, body] of assets) {
    const current = readAsset(projectRoot, rel);
    if (current === null) {
      writeAsset(projectRoot, rel, body);
      manifest.files[rel] = sha256(body);
      result.written.push(rel);
    } else {
      if (current === body && manifest.files[rel] === undefined) manifest.files[rel] = sha256(body);
      result.kept.push(rel);
    }
  }
  if (assets.size > 0) writeManifest(projectRoot, { ...manifest, source });
  return result;
}

export interface SyncResult {
  /** Novos no hx: gravados. */
  added: string[];
  /** Intocados pelo usuário e diferentes no hx: atualizados. */
  updated: string[];
  /** Editados pelo usuário: mantidos, versão nova em `<arquivo>.hx-new`. */
  edited: string[];
  /** Apagados pelo usuário depois de entregues: continuam apagados. */
  deleted: string[];
  /** Só com `force`: editados ou apagados que foram sobrescritos/restaurados. */
  overwritten: string[];
}

export interface SyncOptions {
  /** Sobrescreve também os editados e restaura os apagados (depois de listá-los). */
  force?: boolean;
  /** Só calcula; não grava nada. */
  dry?: boolean;
}

/**
 * `hx upgrade`: leva `.ai/` ao conjunto novo sem pisar nas edições. Intocado (hash igual ao do
 * manifesto) é atualizado; ausente e nunca entregue é adicionado; editado fica como está e ganha
 * `<arquivo>.hx-new`; entregue e apagado continua apagado. `force` sobrescreve tudo.
 */
export function syncAssets(
  projectRoot: string,
  assets: AssetSet,
  source: string,
  opts: SyncOptions = {},
): SyncResult {
  const manifest = readManifest(projectRoot);
  const r: SyncResult = { added: [], updated: [], edited: [], deleted: [], overwritten: [] };
  const write = (rel: string, body: string) => {
    if (opts.dry) return;
    writeAsset(projectRoot, rel, body);
  };
  for (const [rel, body] of assets) {
    const hash = sha256(body);
    const known = manifest.files[rel];
    const current = readAsset(projectRoot, rel);
    if (current === null) {
      if (known !== undefined && !opts.force) {
        r.deleted.push(rel);
        continue;
      }
      write(rel, body);
      manifest.files[rel] = hash;
      (known !== undefined ? r.overwritten : r.added).push(rel);
      continue;
    }
    if (current === body) {
      manifest.files[rel] = hash; // já igual ao hx (inclusive quando o usuário mesclou à mão)
      continue;
    }
    if (known !== undefined && sha256(current) === known) {
      write(rel, body);
      manifest.files[rel] = hash;
      r.updated.push(rel);
      continue;
    }
    // Editado, mas o hx não mudou o arquivo desde a entrega: nada a mesclar.
    if (known === hash && !opts.force) continue;
    if (opts.force) {
      write(rel, body);
      manifest.files[rel] = hash;
      r.overwritten.push(rel);
      continue;
    }
    // Editado (ou anterior ao manifesto): a versão do hx vai ao lado, o hash antigo fica.
    write(`${rel}${NEW_SUFFIX}`, body);
    r.edited.push(rel);
  }
  if (!opts.dry && assets.size > 0) writeManifest(projectRoot, { ...manifest, source });
  return r;
}

/** Relatório pt-BR do `syncAssets`, uma linha por grupo e uma por arquivo que pede ação. */
export function formatSync(r: SyncResult, opts: { force?: boolean } = {}): string[] {
  const at = (rel: string) => `.ai/${rel}`;
  const lines = [
    `   ✓ .ai/: ${r.added.length} arquivo(s) novo(s), ${r.updated.length} atualizado(s)`,
  ];
  if (r.overwritten.length) {
    lines.push(
      `   ⚠ --force: ${r.overwritten.length} arquivo(s) editado(s) ou apagado(s) sobrescrito(s) pela versão do hx:`,
      ...r.overwritten.map((rel) => `     - ${at(rel)}`),
    );
  }
  if (r.edited.length) {
    lines.push(
      `   ⚠ ${r.edited.length} arquivo(s) editado(s) por você foram mantidos; a versão nova está ao lado, mescle à mão e apague o ${NEW_SUFFIX}:`,
      ...r.edited.map((rel) => `     - ${at(rel)} → ${at(rel)}${NEW_SUFFIX}`),
    );
  }
  if (r.deleted.length) {
    lines.push(
      `   ⚠ ${r.deleted.length} arquivo(s) apagado(s) por você continuam apagados${opts.force ? "" : " (hx upgrade --force os restaura)"}:`,
      ...r.deleted.map((rel) => `     - ${at(rel)}`),
    );
  }
  return lines;
}

/** De onde vem um perfil ou uma skill resolvida (`hx doctor`). */
export type AssetOrigin = "projeto" | "release" | "global" | "piso";

/** Classifica uma camada de `agentsDirs`/`skillsDirs` pela posição no disco. */
export function originOf(dir: string, projectRoot: string, home: string): AssetOrigin {
  const inside = (base: string) => {
    const rel = relative(resolve(base), resolve(dir));
    return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
  };
  const root = resolve(projectRoot);
  if (inside(join(root, ".ai")) || inside(join(root, ".agents"))) return "projeto";
  if (inside(join(root, ".hx", "lib"))) return "release";
  if (inside(join(home, "builtin"))) return "piso";
  if (inside(home)) return "global";
  return "piso";
}

/**
 * Origem efetiva de cada perfil e skill: a camada que define o nome por último vence, a mesma
 * regra de `loadProfiles`/`loadSkills`.
 */
export function assetOrigins(
  cfg: { projectRoot: string; agentsDirs: string[] },
  skillPaths: Record<string, string>,
  skillsDirs: string[],
  home: string = globalConfigDir(),
): { agentes: Record<string, AssetOrigin>; skills: Record<string, AssetOrigin> } {
  const agentes: Record<string, AssetOrigin> = {};
  for (const dir of cfg.agentsDirs) {
    if (!isDir(dir)) continue;
    for (const rel of [...new Bun.Glob("*.md").scanSync(dir)].sort()) {
      agentes[rel.replace(/\.md$/, "")] = originOf(dir, cfg.projectRoot, home);
    }
  }
  const skills: Record<string, AssetOrigin> = {};
  for (const [name, path] of Object.entries(skillPaths)) {
    // a camada mais específica que contém o arquivo da skill
    const layer = [...skillsDirs]
      .reverse()
      .find((d) => !relative(resolve(d), resolve(path)).startsWith(".."));
    skills[name] = originOf(layer ?? dirname(path), cfg.projectRoot, home);
  }
  return { agentes, skills };
}

/** Agrupa nomes por origem: `projeto: a, b · piso: c`. */
export function formatOrigins(origins: Record<string, AssetOrigin>): string {
  const groups = new Map<AssetOrigin, string[]>();
  for (const [name, origin] of Object.entries(origins).sort(([a], [b]) => a.localeCompare(b))) {
    groups.set(origin, [...(groups.get(origin) ?? []), name]);
  }
  const order: AssetOrigin[] = ["projeto", "global", "release", "piso"];
  return order
    .filter((o) => groups.has(o))
    .map((o) => `${o}: ${(groups.get(o) ?? []).join(", ")}`)
    .join(" · ");
}

/** Rótulo da entrega: a release fixada (`.hx.lock`) ou o piso embutido no hx. */
export function assetSource(projectRoot: string): string {
  const lock = join(projectRoot, ".hx.lock");
  const tag = existsSync(lock) ? readFileSync(lock, "utf8").trim() : "";
  return tag || "piso embutido";
}

/** Passo do `hx init`: copia os perfis e skills efetivos para `.ai/` e diz quantos. */
export function initProjectAssets(projectRoot: string): InstallResult {
  const assets = collectAssets(projectRoot);
  const r = installAssets(projectRoot, assets, assetSource(projectRoot));
  const n = countAssets(r.written);
  console.log(
    `   ✓ .ai/: ${n.agents} perfil(is) e ${n.skills} skill(s) gravados como arquivos editáveis${r.kept.length ? `, ${r.kept.length} arquivo(s) já existia(m) e foram mantidos` : ""} (${MANIFEST_PATH} guarda o hash de cada um)`,
  );
  return r;
}

/**
 * Passo do `hx upgrade`: leva `.ai/` ao conjunto efetivo atual (piso deste hx + release em
 * `.hx/lib`). Com `force`, lista primeiro o que será sobrescrito e só então grava.
 */
export function upgradeAssets(projectRoot: string, opts: SyncOptions = {}): SyncResult {
  const assets = collectAssets(projectRoot);
  const source = assetSource(projectRoot);
  if (opts.force && !opts.dry) {
    const plan = syncAssets(projectRoot, assets, source, { force: true, dry: true });
    if (plan.overwritten.length) {
      console.log(
        `   --force: ${plan.overwritten.length} arquivo(s) editado(s) ou apagado(s) serão sobrescritos:`,
      );
      for (const rel of plan.overwritten) console.log(`     - .ai/${rel}`);
    }
  }
  const r = syncAssets(projectRoot, assets, source, opts);
  for (const line of formatSync(r, opts)) {
    console.log(opts.dry ? line.replace("✓", "[DRY RUN]") : line);
  }
  return r;
}
