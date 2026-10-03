// Política de segredos de arquivo (SPEC-0013 Q44, SPEC-0011 F31). Uma só fonte para as duas
// camadas do worker: as ferramentas de arquivo (que negam o caminho, `Sandbox`) e o shell sob
// ai-jail (que mascara o arquivo com `--mask`, imposição de kernel). Nenhum dos dois consulta o
// conteúdo: a decisão é só pelo nome/caminho, e vale MESMO dentro de `read_paths`.
import { type Dirent, existsSync, lstatSync, readdirSync } from "node:fs";
import { join } from "node:path";

/** Nomes de arquivo que carregam credencial (comparação pelo nome base, minúsculo). */
const SECRET_FILES = new Set([
  ".netrc",
  ".npmrc",
  ".pgpass",
  ".pypirc",
  ".git-credentials",
  ".htpasswd",
  ".dockercfg",
  "credentials",
  "credentials.json",
  "id_rsa",
  "id_dsa",
  "id_ecdsa",
  "id_ed25519",
]);

/** Extensões de chave/certificado privado. */
const SECRET_EXT = [".pem", ".key", ".p12", ".pfx", ".jks", ".keystore", ".kdbx"];

/** `.env.example` & cia. são modelos sem valor: ficam legíveis. */
const ENV_TEMPLATES = new Set(["example", "sample", "template", "dist", "defaults"]);

/** Diretórios cujo conteúdo inteiro é credencial. */
const SECRET_DIRS = new Set([".ssh", ".gnupg", ".aws", ".kube", ".azure"]);

/** Pares `pai/filho` de diretórios de log de run: conteúdo de prompts e I/O de agentes sem
 *  restrição, que pode ter visto um segredo (por isso sensível, embora não seja credencial). */
const RUN_LOG_DIRS = [
  [".ai", "runs"],
  [".hx", "runs"],
] as const;

/** Pastas que nunca entram numa varredura (volumosas e sem segredo do projeto). */
const WALK_SKIP = new Set(["node_modules", ".git", "__pycache__", ".venv"]);

function segments(rel: string): string[] {
  return rel
    .replace(/\\/g, "/")
    .split("/")
    .filter((s) => s !== "" && s !== ".");
}

function secretName(name: string): boolean {
  const n = name.toLowerCase();
  if (SECRET_FILES.has(n)) return true;
  if (n === ".env") return true;
  if (n.startsWith(".env.")) return !ENV_TEMPLATES.has(n.slice(5));
  if (n.endsWith(".pub")) return false; // chave pública
  if (/^id_(rsa|dsa|ecdsa|ed25519)/.test(n)) return true;
  return SECRET_EXT.some((ext) => n.endsWith(ext));
}

/**
 * Por que `rel` (caminho relativo à raiz do projeto) é negado a um worker, ou `null` se não é
 * segredo. Cobre: arquivos de ambiente e credencial, chaves privadas, diretórios `.ssh`/`.aws`…,
 * o `.git` inteiro (a config pode ter token em URL de remote) e os logs de run.
 */
export function secretReason(rel: string): string | null {
  const parts = segments(rel);
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i] ?? "";
    if (part === ".git") return "diretório .git (config e credenciais do repositório)";
    if (SECRET_DIRS.has(part)) return `diretório de credenciais ${part}`;
    const next = parts[i + 1];
    if (next !== undefined && RUN_LOG_DIRS.some(([a, b]) => a === part && b === next)) {
      return `logs de run (${part}/${next}) podem conter segredos vistos por outros agentes`;
    }
  }
  const last = parts[parts.length - 1];
  if (last !== undefined && secretName(last)) return `arquivo de segredo (${last})`;
  return null;
}

export function isSecretPath(rel: string): boolean {
  return secretReason(rel) !== null;
}

/**
 * Segredos existentes sob `dirs` (caminhos absolutos): arquivos de segredo e diretórios de
 * credencial/log de run, para o `--mask` do jail. Não segue symlink, pula `node_modules`,
 * trata o `.git` à parte (`keepGit`) e limita o trabalho (`maxEntries`) — estourar o limite falha FECHADO: lança, em vez
 * de deixar um segredo sem máscara.
 */
export function findSecretPaths(
  dirs: string[],
  opts: { keepGit?: boolean; maxEntries?: number } = {},
): string[] {
  const maxEntries = opts.maxEntries ?? 200_000;
  const found: string[] = [];
  let visited = 0;
  const walk = (abs: string): void => {
    let entries: Dirent[];
    try {
      entries = readdirSync(abs, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (++visited > maxEntries) {
        throw new Error(
          `varredura de segredos excedeu ${maxEntries} entradas em ${abs}; reduza read_paths/write_paths do worker`,
        );
      }
      const path = join(abs, entry.name);
      if (entry.name === ".git") {
        // `keepGit`: o shell tem `git`, então o .git fica visível, menos a config (remotes com
        // token). Sem ele, o .git inteiro é mascarado.
        if (!opts.keepGit) found.push(path);
        else if (entry.isDirectory() && existsSync(join(path, "config")))
          found.push(join(path, "config"));
        continue;
      }
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        if (SECRET_DIRS.has(entry.name)) found.push(path);
        else if (RUN_LOG_DIRS.some(([, b]) => b === entry.name) && isRunLogDir(path))
          found.push(path);
        else if (!WALK_SKIP.has(entry.name)) walk(path);
      } else if (secretName(entry.name)) {
        found.push(path);
      }
    }
  };
  for (const dir of dirs) {
    let isDir = false;
    try {
      isDir = lstatSync(dir).isDirectory();
    } catch {
      // caminho ausente: nada a mascarar
    }
    if (isDir) walk(dir);
  }
  return found;
}

function isRunLogDir(path: string): boolean {
  const parts = segments(path);
  const n = parts.length;
  return RUN_LOG_DIRS.some(([a, b]) => parts[n - 2] === a && parts[n - 1] === b);
}
