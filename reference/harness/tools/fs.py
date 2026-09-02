"""Ferramentas de arquivo, com o backend de execução abstraído via Operations
(local/SSH/container — ver harness/operations/). Sandbox faz a contenção de
caminho com string pura (posixpath), sem tocar o sistema de arquivos: funciona
igual para os três backends, inclusive quando 'root' é remoto."""
from __future__ import annotations

import posixpath

from ..operations.local import LocalOperations

MAX_READ_CHARS = 40_000
SKIP_NAMES = {".git", "__pycache__", ".venv", "node_modules"}


class Sandbox:
    def __init__(self, root_or_ops):
        """Aceita um Path/str (auto-envolve em LocalOperations — comportamento de
        sempre, sem mudança) ou já uma instância de Operations (SSH/container)."""
        if hasattr(root_or_ops, "read_text") and hasattr(root_or_ops, "run"):
            self.ops = root_or_ops
        else:
            self.ops = LocalOperations(str(root_or_ops))
        self.root = self.ops.root

    def resolve(self, rel: str) -> str:
        """Normaliza e garante que o caminho não escapa da raiz — string pura,
        não `Path.resolve()`, porque para SSH/container a raiz nem existe no
        disco local."""
        candidate = posixpath.normpath(posixpath.join(self.root, rel))
        root_norm = posixpath.normpath(self.root)
        if candidate != root_norm and not candidate.startswith(root_norm + "/"):
            raise ValueError(f"caminho fora do sandbox: {rel}")
        return candidate

    def relative(self, absolute: str) -> str:
        return posixpath.relpath(absolute, self.root)


def make_tools(sandbox: Sandbox):
    from . import Tool
    ops = sandbox.ops

    def read_file(path: str, start: int = 1, limit: int = 400) -> str:
        p = sandbox.resolve(path)
        if not ops.exists(p) or ops.is_dir(p):
            return f"ERRO: arquivo não encontrado: {path}"
        lines = ops.read_text(p).splitlines()
        chunk = lines[max(0, start - 1): max(0, start - 1) + limit]
        body = "\n".join(f"{i}\t{l}" for i, l in enumerate(chunk, start=start))
        head = f"# {path} (linhas {start}-{start + len(chunk) - 1} de {len(lines)})\n"
        return head + body[:MAX_READ_CHARS]

    def write_file(path: str, content: str) -> str:
        p = sandbox.resolve(path)
        ops.write_text(p, content)
        return f"ok: {path} gravado ({len(content)} chars, {content.count(chr(10)) + 1} linhas)"

    def edit_file(path: str, old: str, new: str) -> str:
        p = sandbox.resolve(path)
        if not ops.exists(p):
            return f"ERRO: arquivo não encontrado: {path}"
        src = ops.read_text(p)
        n = src.count(old)
        if n == 0:
            return "ERRO: 'old' não encontrado. Leia o arquivo antes de editar."
        if n > 1:
            return f"ERRO: 'old' aparece {n} vezes; inclua mais contexto para torná-lo único."
        ops.write_text(p, src.replace(old, new, 1))
        return f"ok: {path} editado"

    def list_dir(path: str = ".") -> str:
        p = sandbox.resolve(path)
        if not ops.is_dir(p):
            return f"ERRO: não é diretório: {path}"
        entries = [(name, is_dir) for name, is_dir in ops.list_entries(p)
                  if name not in SKIP_NAMES]
        out = [f"{'d' if is_dir else '-'} {sandbox.relative(posixpath.join(p, name))}"
              for name, is_dir in sorted(entries)]
        return "\n".join(out) or "(vazio)"

    return [
        Tool("read_file", "Lê um trecho de um arquivo do projeto, com números de linha.",
             {"type": "object", "properties": {
                 "path": {"type": "string"}, "start": {"type": "integer"},
                 "limit": {"type": "integer"}}, "required": ["path"]},
             read_file),
        Tool("write_file", "Cria ou sobrescreve um arquivo inteiro. Prefira edit_file em arquivos existentes.",
             {"type": "object", "properties": {
                 "path": {"type": "string"}, "content": {"type": "string"}},
              "required": ["path", "content"]},
             write_file, mutates=True),
        Tool("edit_file", "Substitui um trecho único e exato de um arquivo existente.",
             {"type": "object", "properties": {
                 "path": {"type": "string"}, "old": {"type": "string"}, "new": {"type": "string"}},
              "required": ["path", "old", "new"]},
             edit_file, mutates=True),
        Tool("list_dir", "Lista o conteúdo de um diretório do projeto.",
             {"type": "object", "properties": {"path": {"type": "string"}}},
             list_dir),
    ]
