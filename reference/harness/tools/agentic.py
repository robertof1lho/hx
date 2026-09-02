"""Ferramentas do modo agêntico. Duas delas carregam a ÚNICA garantia que continua
sendo código no modo agent-as-orchestrator: validação determinística sempre roda
antes de qualquer commit. O modelo decide QUANDO chamar `commit`; o que acontece
DENTRO da ferramenta não é decisão dele."""
from __future__ import annotations

import subprocess

from ..validation.gates import run_gates

MAX_OUTPUT = 4_000


def make_tools(cfg, log):
    from . import Tool

    def run_validation() -> str:
        """Só relata. Nunca commita. O gerente pode chamar quantas vezes quiser,
        a qualquer momento — é assim que ele decide 'quando validar', que no modo
        determinístico era uma transição fixa da máquina de estados."""
        report = run_gates(cfg.gates, cfg.project_root, stop_on_first_failure=False)
        log.emit("validation", summary=report.summary(), passed=report.passed)
        if report.passed:
            return f"ok: {report.summary()}"
        return f"REPROVADO: {report.summary()}\n\n{report.feedback()}"

    def commit(message: str) -> str:
        """A ÚNICA porta de saída do trabalho. Roda os portões primeiro; se algum
        falhar, RECUSA o commit e devolve o motivo — não existe caminho no código
        que permita commitar sem os portões verdes, mesmo que o modelo tente."""
        report = run_gates(cfg.gates, cfg.project_root, stop_on_first_failure=True)
        log.emit("commit_attempt", summary=report.summary(), passed=report.passed)
        if not report.passed:
            return (f"RECUSADO: a validação determinística falhou, commit bloqueado.\n"
                    f"{report.feedback()}\nCorrija e chame commit novamente.")
        try:
            subprocess.run(["git", "add", "-A"], cwd=cfg.project_root, check=True,
                           capture_output=True, text=True, timeout=60)
            r = subprocess.run(["git", "commit", "-m", message], cwd=cfg.project_root,
                               check=False, capture_output=True, text=True, timeout=60)
        except (subprocess.TimeoutExpired, OSError) as exc:
            return f"ERRO ao commitar: {exc}"
        if r.returncode != 0:
            out = ((r.stdout or "") + (r.stderr or ""))[:MAX_OUTPUT]
            return f"ERRO no git commit (exit={r.returncode}):\n{out}"
        log.emit("commit_done", message=message[:120])
        return f"ok: commit realizado — {report.summary()}"

    return [
        Tool("run_validation",
             "Roda os portões determinísticos (build, lint, tipos, testes) e relata "
             "o resultado, sem commitar. Use para saber se o estado atual está bom "
             "antes de decidir o próximo passo.",
             {"type": "object", "properties": {}}, run_validation),
        Tool("commit",
             "Registra o trabalho no git. SEMPRE roda a validação determinística "
             "primeiro e RECUSA o commit se algo falhar — não há como contornar "
             "isso. Esta é a única forma válida de encerrar uma entrega.",
             {"type": "object", "properties": {"message": {"type": "string"}},
              "required": ["message"]},
             commit, mutates=True),
    ]
