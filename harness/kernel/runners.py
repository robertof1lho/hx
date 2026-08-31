"""Dois modos de executar um perfil de agente.

- `runtime = "model"`      → AgentLoop: nós controlamos o loop, o modelo só completa.
                              Usado com modelos open-weights via API (LiteLLM).
- `runtime = "claude_agent"` → `claude -p`: o Claude Code faz o loop inteiro com as
                              ferramentas dele. É a única forma sancionada de usar a
                              ASSINATURA. Nunca passe `--bare`: bare mode ignora o
                              login da assinatura e exige ANTHROPIC_API_KEY.

A distinção que importa: no modo `model` o recurso escasso é o dólar; no modo
`claude_agent` sobre assinatura o recurso escasso é a COTA (limites de uso do plano,
compartilhados com o seu Claude Code interativo). Por isso são orçamentos separados.
"""
from __future__ import annotations

import json
import shutil
import subprocess

from .llm import Usage
from .loop import AgentResult


class ClaudeAgentRunner:
    """Delega uma tarefa inteira ao Claude Code em modo não-interativo."""

    def __init__(self, log, spend, budget, binary: str = "claude",
                 permission_mode: str = "acceptEdits", timeout: int = 900,
                 cwd=None):
        self.log, self.spend, self.budget = log, spend, budget
        self.binary, self.permission_mode = binary, permission_mode
        self.timeout, self.cwd = timeout, cwd

    def available(self) -> bool:
        return shutil.which(self.binary) is not None

    def run(self, profile, tools, task: str, extra_context: str = "") -> AgentResult:
        cap = self.budget.cap_for("claude")
        if cap is not None and self.spend.subscription_for("claude") >= cap:
            self.log.emit("subscription_quota_stop", agent=profile.name,
                          calls=self.spend.subscription_for("claude"))
            return AgentResult(False, "cota de chamadas à assinatura esgotada", 0,
                               "subscription_quota_exceeded")
        if not self.available():
            return AgentResult(False, f"binário '{self.binary}' não encontrado no PATH", 0,
                               "claude_cli_missing")

        prompt = (extra_context + "\n\n" if extra_context else "") + task
        cmd = [self.binary, "-p", prompt, "--output-format", "json",
               "--permission-mode", self.permission_mode]
        if profile.system_prompt:
            cmd += ["--append-system-prompt", profile.system_prompt]
        if profile.tools:
            cmd += ["--allowedTools", ",".join(profile.tools)]
        if profile.model:
            cmd += ["--model", profile.model]

        self.log.emit("claude_agent_start", agent=profile.name,
                      allowed_tools=profile.tools, model=profile.model)
        try:
            proc = subprocess.run(cmd, capture_output=True, text=True, check=False,
                                  timeout=self.timeout, cwd=self.cwd)
        except subprocess.TimeoutExpired:
            return AgentResult(False, f"timeout de {self.timeout}s", 0, "timeout")

        self.spend.bump_subscription("claude")
        try:
            payload = json.loads(proc.stdout or "{}")
        except json.JSONDecodeError:
            self.log.emit("claude_agent_bad_output", exit=proc.returncode,
                          stderr=(proc.stderr or "")[:300])
            return AgentResult(False, (proc.stdout or proc.stderr or "")[:2000], 0,
                               "invalid_json")

        output = payload.get("result", "")
        # total_cost_usd é ESTIMATIVA do cliente. Sobre assinatura você não é cobrado
        # por token, então isso é referência de grandeza, não fatura: fica fora de max_usd.
        cost = float(payload.get("total_cost_usd") or 0.0)
        self.spend.usd_equivalent += cost
        self.log.emit("claude_agent_done", agent=profile.name, exit=proc.returncode,
                      usd_equivalent=round(cost, 4), turns=payload.get("num_turns"),
                      session=payload.get("session_id"))
        return AgentResult(proc.returncode == 0, output,
                           int(payload.get("num_turns") or 1),
                           "completed" if proc.returncode == 0 else "claude_cli_error")


class ApiClaudeRunner:
    """Mesma coisa, mas cobrando por token no Claude Platform (ANTHROPIC_API_KEY).
    Existe para tornar a troca assinatura↔API uma linha de config — a política de
    faturamento da Anthropic já mudou uma vez e está explicitamente 'pausada'."""

    def __init__(self, log, spend, budget, **kw):
        self._inner = ClaudeAgentRunner(log, spend, budget, **kw)
        self.log, self.spend = log, spend

    def available(self) -> bool:
        return self._inner.available()

    def run(self, profile, tools, task: str, extra_context: str = "") -> AgentResult:
        res = self._inner.run(profile, tools, task, extra_context)
        # aqui o custo É fatura: move de usd_equivalent para usd.
        with self.spend._lock:
            moved, self.spend.usd_equivalent = self.spend.usd_equivalent, 0.0
        self.spend.add_llm(Usage(0, 0, moved))
        self.spend.bump_subscription("claude", -1)
        return res
