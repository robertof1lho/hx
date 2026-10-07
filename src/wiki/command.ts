// `hx wiki <init|orient|new|ingest|index|log|lint>` (ADR-0019). Devolve o exit code; a
// saída vai por `out` para os testes não dependerem do console.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { type AiMemoryIngestOptions, AiMemoryUsageError, ingestAiMemory } from "./ai-memory.ts";
import { loadDocs } from "./docs.ts";
import { checkFeature, writeFeature } from "./feature.ts";
import { INDEX_PATH, renderIndex } from "./index-gen.ts";
import { type Finding, lintWiki } from "./lint.ts";
import { LOG_OPS, appendLog, readLogTail } from "./log.ts";
import { createDoc, ingestRaw, initWiki, isNewKind } from "./scaffold.ts";

const USAGE = `uso: hx wiki <comando>
  init                      cria o esqueleto (não sobrescreve)
  orient                    resumo de sessão: páginas, propostas, lint, log
  new <tipo> "<título>"     tipo: adr | spec | research | concept
  ingest <arq> [--url U] [--name N]   fonte bruta imutável com sha256
  ingest <arq> --from-ai-memory (--workspace W --project P | --url ai-memory://...) [--page P] [--name N]
                            exportação do ai-memory como fonte bruta não confiável
  index [--check]           regenera (ou confere) docs/index.md
  feature <SPEC-NNNN> [--check]   gera (ou confere) docs/features/SPEC-NNNN-<slug>.md
  log <op> "<mensagem>"     op: ${LOG_OPS.join(" | ")}
  lint [--strict] [--json]  saúde da wiki`;

const VALUE_FLAGS = new Set(["--url", "--name", "--workspace", "--project", "--page"]);

function flagValue(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}

function positionals(args: string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i] ?? "";
    if (a.startsWith("--")) {
      if (VALUE_FLAGS.has(a)) i += 1;
      continue;
    }
    out.push(a);
  }
  return out;
}

function countBy(findings: Finding[]): { errors: number; warnings: number } {
  const errors = findings.filter((f) => f.severity === "error").length;
  return { errors, warnings: findings.length - errors };
}

function orient(root: string, now: Date): string[] {
  const docs = loadDocs(root);
  const kinds = new Map<string, number>();
  for (const d of docs) kinds.set(d.kind, (kinds.get(d.kind) ?? 0) + 1);
  const open = docs.filter(
    (d) => (d.statusKey === "proposta" || d.statusKey === "rascunho") && d.kind !== "raw",
  );
  const { errors, warnings } = countBy(lintWiki({ root, now }));
  const lines = [
    `wiki (docs/): ${docs.length} páginas — ${[...kinds].map(([k, n]) => `${n} ${k}`).join(" · ") || "vazia"}`,
    "esquema: docs/WIKI.md · catálogo: docs/index.md",
    `lint: ${errors} erro(s), ${warnings} aviso(s) (rode \`hx wiki lint\`)`,
  ];
  if (open.length > 0) {
    lines.push("propostas em aberto:");
    for (const d of open)
      lines.push(`  ${d.id ?? d.path} (${d.date ?? "sem data"}) ${d.title ?? ""}`.trimEnd());
  }
  const tail = readLogTail(root, 20);
  if (tail.length > 0) {
    lines.push("log recente:");
    for (const e of tail) lines.push(`  ${e.date} ${e.op} | ${e.message}`);
  }
  return lines;
}

export function runWikiCommand(
  args: string[],
  rootArg: string,
  out: (line: string) => void = console.log,
  now: Date = new Date(),
): number {
  const root = resolve(rootArg);
  const [sub, ...rest] = args;
  const pos = positionals(rest);
  const fail = (msg: string): number => {
    out(msg);
    return 2;
  };

  try {
    switch (sub) {
      case "init": {
        const { created, skipped } = initWiki(root);
        for (const p of created) out(`criado  ${p}`);
        for (const p of skipped) out(`já existe  ${p}`);
        return 0;
      }
      case "orient": {
        for (const line of orient(root, now)) out(line);
        return 0;
      }
      case "new": {
        const [kind, ...title] = pos;
        if (!kind || !isNewKind(kind)) return fail(`tipo inválido. ${USAGE}`);
        if (title.length === 0) return fail('faltou o título: hx wiki new <tipo> "<título>"');
        out(createDoc(root, kind, title.join(" "), now));
        return 0;
      }
      case "ingest": {
        const [source] = pos;
        if (!source) return fail("faltou o arquivo: hx wiki ingest <arquivo> [--url U]");
        if (rest.includes("--from-ai-memory")) {
          // SPEC-0013 Q46: o operador exporta do ai-memory e ingere; o curador destila à mão.
          const opts: AiMemoryIngestOptions = {};
          for (const k of ["url", "workspace", "project", "page", "name"] as const) {
            const v = flagValue(rest, `--${k}`);
            if (v !== undefined) opts[k] = v;
          }
          try {
            const r = ingestAiMemory(root, resolve(source), opts, now);
            out(r.created ? r.rel : `${r.rel} (já ingerida, mesmo sha256)`);
            return 0;
          } catch (e) {
            if (e instanceof AiMemoryUsageError) return fail(e.message);
            throw e;
          }
        }
        out(
          ingestRaw(
            root,
            resolve(source),
            { url: flagValue(rest, "--url"), name: flagValue(rest, "--name") },
            now,
          ),
        );
        return 0;
      }
      case "index": {
        const fresh = renderIndex(loadDocs(root));
        const path = join(root, INDEX_PATH);
        if (rest.includes("--check")) {
          const ok = existsSync(path) && readFileSync(path, "utf-8") === fresh;
          out(ok ? "índice em dia" : "índice desatualizado; rode `hx wiki index`");
          return ok ? 0 : 1;
        }
        writeFileSync(path, fresh);
        out(`atualizado ${INDEX_PATH}`);
        return 0;
      }
      case "feature": {
        // SPEC-0016 L3: blocos gerados dos runs e do histórico; `--check` como o `index --check`.
        const [spec] = pos;
        if (!spec) return fail("faltou a spec: hx wiki feature <SPEC-NNNN> [--check]");
        if (rest.includes("--check")) {
          const r = checkFeature(root, spec, { now });
          out(
            r.ok
              ? `feature em dia: ${r.path}`
              : `feature desatualizada (${r.stale.join(", ")}): ${r.path}; rode \`hx wiki feature ${spec}\``,
          );
          return r.ok ? 0 : 1;
        }
        const r = writeFeature(root, spec, { now });
        out(`${r.created ? "criado" : "atualizado"} ${r.path}`);
        return 0;
      }
      case "log": {
        const [op, ...message] = pos;
        if (!op || message.length === 0) return fail('uso: hx wiki log <op> "<mensagem>"');
        if (!(LOG_OPS as readonly string[]).includes(op))
          return fail(`operação inválida '${op}'. Use: ${LOG_OPS.join(", ")}`);
        appendLog(root, op, message.join(" "), now);
        out(`registrado: ${op} | ${message.join(" ")}`);
        return 0;
      }
      case "lint": {
        const findings = lintWiki({ root, now });
        const { errors, warnings } = countBy(findings);
        if (rest.includes("--json")) {
          out(JSON.stringify(findings, null, 2));
        } else {
          for (const f of findings) {
            out(
              `${f.severity === "error" ? "erro " : "aviso"}  ${f.path}  [${f.rule}] ${f.message}`,
            );
          }
          out(`${errors} erro(s), ${warnings} aviso(s)`);
        }
        return errors > 0 || (rest.includes("--strict") && warnings > 0) ? 1 : 0;
      }
      default:
        return fail(USAGE);
    }
  } catch (e) {
    out(`Erro: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}
