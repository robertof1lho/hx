"""Portões determinísticos. Custam ~0 e rodam ANTES de qualquer revisão por LLM."""
from __future__ import annotations

import subprocess
from dataclasses import dataclass
from pathlib import Path

MAX_OUTPUT = 6_000


@dataclass
class GateResult:
    name: str
    passed: bool
    exit_code: int
    output: str
    skipped: bool = False


@dataclass
class ValidationReport:
    results: list[GateResult]

    @property
    def passed(self) -> bool:
        return all(r.passed or r.skipped for r in self.results)

    @property
    def first_failure(self) -> GateResult | None:
        return next((r for r in self.results if not r.passed and not r.skipped), None)

    def feedback(self) -> str:
        f = self.first_failure
        if f is None:
            return "todas as validações passaram"
        return (f"O portão '{f.name}' falhou (exit={f.exit_code}).\n"
                f"Comando: corrija a causa raiz, não o sintoma.\n\n{f.output}")

    def summary(self) -> str:
        return " | ".join(
            f"{r.name}={'skip' if r.skipped else ('ok' if r.passed else 'FALHOU')}"
            for r in self.results)


def run_gates(gates: list[dict], cwd: Path, timeout: int = 300,
              stop_on_first_failure: bool = True) -> ValidationReport:
    results: list[GateResult] = []
    for gate in gates:
        name, cmd = gate["name"], gate["cmd"]
        if not gate.get("enabled", True):
            results.append(GateResult(name, True, 0, "", skipped=True))
            continue
        try:
            r = subprocess.run(cmd, shell=True, cwd=cwd, timeout=timeout,
                               capture_output=True, text=True, check=False)
            out = ((r.stdout or "") + (r.stderr or ""))[:MAX_OUTPUT]
            results.append(GateResult(name, r.returncode == 0, r.returncode, out.strip()))
        except subprocess.TimeoutExpired:
            results.append(GateResult(name, False, -1, f"timeout de {timeout}s"))
        if stop_on_first_failure and not results[-1].passed:
            break
    return ValidationReport(results)
