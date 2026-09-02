"""A máquina de estados. É código determinístico — nenhum LLM decide o fluxo.

  IMPLEMENT → VALIDATE → (falhou? CORRECT ↺) → REVIEW → (reprovou? CORRECT ↺) → REPORT
"""
from __future__ import annotations

import json
import os
import uuid
from dataclasses import dataclass, field
from datetime import UTC, datetime
from pathlib import Path

from ..config import Config
from ..hooks.loader import load_hooks
from ..kernel.budget import Budget, BudgetExceeded, Spend
from ..kernel.events import EventLog
from ..kernel.llm import LLMClient
from ..kernel.loop import AgentLoop
from ..kernel.runners import ApiClaudeRunner, ClaudeAgentRunner
from ..operations.factory import build_operations
from ..skills.loader import catalog, load_skills
from ..skills.loader import make_tools as skill_tools
from ..subagents.profiles import AgentProfile, load_profiles
from ..tools import ToolRegistry
from ..tools import agentic as agentic_tools
from ..tools import fs as fs_tools
from ..tools import notes as note_tools
from ..tools import search as search_tools
from ..tools import shell as shell_tools
from ..tools import subagent as subagent_tools
from ..tools import team as team_tools
from ..validation.gates import run_gates
from .session import AgentSession, Channel


@dataclass
class RunState:
    run_id: str
    task: str
    phase: str = "IMPLEMENT"
    correction_loops: int = 0
    escalations: int = 0
    history: list[dict] = field(default_factory=list)

    def checkpoint(self, run_dir: Path, spend: Spend) -> None:
        (run_dir / "state.json").write_text(
            json.dumps({**self.__dict__, "spend": spend.to_dict()},
                       ensure_ascii=False, indent=2), encoding="utf-8")


class Orchestrator:
    def __init__(self, cfg: Config, yolo: bool = False, echo: bool = True):
        self.cfg = cfg
        self.run_id = datetime.now(UTC).strftime("%Y%m%dT%H%M%S") + "-" + uuid.uuid4().hex[:6]
        self.run_dir = cfg.path(cfg.runs_dir) / self.run_id
        subscribers = []
        if cfg.observability.get("enabled"):
            from ..observability.langfuse import LangfuseExporter
            subscribers.append(LangfuseExporter.from_config(cfg))
        self.log = EventLog(self.run_dir, echo=echo, subscribers=subscribers)
        self.spend = Spend()
        self.budget: Budget = cfg.budget
        self.llm = LLMClient(
            base_url=cfg.llm["base_url"],
            api_key=os.environ.get(cfg.llm["api_key_env"], ""),
            default_model=cfg.models.get("main", "gpt-5.5"),
            prices=cfg.prices,
            quota_map=cfg.quota,
        )
        self.yolo = yolo

        self.skills = load_skills([cfg.path(d) for d in cfg.skills_dirs])
        self.profiles = load_profiles(cfg.path(cfg.agents_dir))
        self.hooks = load_hooks(cfg.path(cfg.hooks_dir), cfg, enabled=cfg.hooks_enabled)
        self.registry = self._build_registry()

    # ---------- fiação ----------
    def with_eager_skills(self, profile: AgentProfile) -> AgentProfile:
        """Concatena o corpo das eager_skills ao system prompt. Funciona para os dois
        runtimes: para 'model' é o mesmo caminho do skill_open, adiantado; para
        'claude_agent' é a ÚNICA forma de entregar uma skill nossa, porque esse
        runtime não tem acesso ao tool skill_open (as ferramentas ali são do
        Claude Code, não as nossas)."""
        if not profile.eager_skills:
            return profile
        blocks = []
        for name in profile.eager_skills:
            skill = self.skills.get(name)
            if skill is None:
                self.log.emit("eager_skill_missing", agent=profile.name, skill=name)
                continue
            blocks.append(f"<skill nome=\"{skill.name}\">\n{skill.body}\n</skill>")
        if not blocks:
            return profile
        prompt = profile.system_prompt + "\n\n" + "\n\n".join(blocks)
        return AgentProfile(**{**profile.__dict__, "system_prompt": prompt})

    def runner_for(self, profile, depth: int = 0, fraction: float | None = None,
                   budget: Budget | None = None):
        """Um perfil declara COMO é executado. O orquestrador não sabe de modelos.
        `budget` explícito tem prioridade — é como o modo agêntico troca o orçamento
        de governança pela rede de segurança (ver run_agentic)."""
        if budget is None:
            budget = self.budget if fraction is None else self.budget.child(fraction)
        if profile.runtime == "claude_agent":
            return ClaudeAgentRunner(self.log, self.spend, budget,
                                     cwd=self.cfg.project_root)
        if profile.runtime == "claude_api":
            return ApiClaudeRunner(self.log, self.spend, budget,
                                   cwd=self.cfg.project_root)
        return AgentLoop(self.llm, self.log, self.spend, budget, depth=depth,
                         compaction=self.cfg.compaction, hooks=self.hooks)

    def _build_registry(self) -> ToolRegistry:
        ops = build_operations(self.cfg.project_root, self.cfg.operations)
        sandbox = fs_tools.Sandbox(ops)
        reg = ToolRegistry()
        for t in fs_tools.make_tools(sandbox):
            reg.add(t)
        for t in search_tools.make_tools(sandbox):
            reg.add(t)
        for t in shell_tools.make_tools(sandbox, self.cfg.allow_commands, yolo=self.yolo):
            reg.add(t)
        for t in note_tools.make_tools(self.run_dir):
            reg.add(t)
        self._skill_tools = skill_tools(self.skills)
        for t in self._skill_tools:
            reg.add(t)
        for t in subagent_tools.make_tools(
            llm=self.llm, log=self.log, spend=self.spend, budget=self.budget, depth=0,
            profiles=self.profiles, tool_registry=reg, skills_tools=self._skill_tools,
            runner_factory=self.runner_for, with_eager_skills=self.with_eager_skills,
        ):
            reg.add(t)
        # Ferramentas do modo agêntico: disponíveis no registry sempre, mas só
        # entregues a um perfil se ele as listar em `tools` — mesmo princípio de
        # least privilege dos demais tools.
        for t in agentic_tools.make_tools(self.cfg, self.log):
            reg.add(t)
        for t in team_tools.make_tools(
            log=self.log, budget=self.budget, depth=0, profiles=self.profiles,
            tool_registry=reg, skills_tools=self._skill_tools,
            runner_factory=self.runner_for, with_eager_skills=self.with_eager_skills,
        ):
            reg.add(t)
        return reg

    def _context_block(self) -> str:
        parts = []
        inst = self.cfg.path(self.cfg.project_instructions)
        if inst.is_file():
            parts.append(f"<instrucoes_do_projeto>\n{inst.read_text(encoding='utf-8')}\n</instrucoes_do_projeto>")
        parts.append(f"<skills_disponiveis>\n{catalog(self.skills)}\n</skills_disponiveis>")
        parts.append("<portoes_de_validacao>\n"
                     + "\n".join(f"- {g['name']}: {g['cmd']}" for g in self.cfg.gates)
                     + "\n</portoes_de_validacao>")
        return "\n\n".join(parts)

    def _main_profile(self) -> AgentProfile:
        p = self.profiles.get("main")
        if p is None:
            raise FileNotFoundError(
                f"perfil 'main' não encontrado em {self.cfg.path(self.cfg.agents_dir)}/main.md")
        return p

    # ---------- máquina de estados ----------
    def run(self, task: str) -> dict:
        st = RunState(run_id=self.run_id, task=task)
        main = self.with_eager_skills(self._main_profile())
        runner = self.runner_for(main)
        tools = (self.registry.subset(main.tools)
                 if main.tools and main.runtime == "model" else self.registry)
        context = self._context_block()
        instruction = task
        report = None

        self.log.emit("run_start", run_id=self.run_id, task=task, budget=self.budget.__dict__)

        while True:
            try:
                if st.phase in ("IMPLEMENT", "CORRECT"):
                    result = runner.run(main, tools, instruction, extra_context=context)
                    st.history.append({"phase": st.phase, "ok": result.ok,
                                       "reason": result.reason})
                    if not result.ok and result.reason == "budget_exceeded":
                        return self._finish(st, "halted_budget")
                    st.phase = "VALIDATE"

                elif st.phase == "VALIDATE":
                    report = run_gates(self.cfg.gates, self.cfg.project_root)
                    self.log.emit("validation", summary=report.summary(), passed=report.passed)
                    if report.passed:
                        st.phase = "REVIEW" if self.cfg.review_enabled else "DONE"
                    else:
                        st.phase = "CORRECT_CHECK"
                        instruction = (f"A implementação falhou na validação determinística.\n\n"
                                       f"{report.feedback()}\n\nCorrija e reexecute os portões.")

                elif st.phase == "CORRECT_CHECK":
                    if st.correction_loops >= self.budget.max_correction_loops:
                        if st.escalations < self.budget.max_model_escalations:
                            st.escalations += 1
                            st.correction_loops = 0
                            strong = self.cfg.models.get("strong")
                            if strong:
                                main = AgentProfile(**{**main.__dict__, "model": strong})
                                runner = self.runner_for(main)
                                self.log.emit("escalate_model", model=strong)
                            st.phase = "CORRECT"
                        else:
                            return self._finish(st, "halted_max_corrections", report)
                    else:
                        st.correction_loops += 1
                        self.log.emit("correction_loop", n=st.correction_loops)
                        st.phase = "CORRECT"

                elif st.phase == "REVIEW":
                    verdict = self._review(task)
                    if verdict["approved"]:
                        st.phase = "DONE"
                    else:
                        instruction = ("Um revisor independente reprovou a mudança:\n\n"
                                       + verdict["notes"] + "\n\nCorrija os pontos apontados.")
                        st.phase = "CORRECT_CHECK"

                elif st.phase == "DONE":
                    return self._finish(st, "completed", report)

            except BudgetExceeded as exc:
                self.log.emit("budget_stop", limit=exc.limit)
                return self._finish(st, "halted_budget", report)
            finally:
                st.checkpoint(self.run_dir, self.spend)

    def run_agentic(self, task: str) -> dict:
        """Modo orquestrador-é-o-modelo. Sem máquina de estados: um loop só (o
        'gerente'), que decide sozinho quando pesquisar, delegar, validar, revisar
        e commitar. A ÚNICA garantia que continua em código é a que o `commit`
        tool impõe por construção — ver ADR-0006. `Budget` aqui é uma rede de
        segurança de último recurso (`[budget_agentic]` no config), não governança
        de fluxo: ela para o gerente de estourar de verdade, não dita a ordem dele."""
        manager = self.with_eager_skills(self.profiles.get("manager"))
        if manager is None:
            raise FileNotFoundError(
                f"perfil 'manager' não encontrado em {self.cfg.path(self.cfg.agents_dir)}/manager.md")
        budget = self.cfg.budget_agentic
        runner = self.runner_for(manager, depth=0, budget=budget)
        tools = self.registry.subset(manager.tools) if manager.tools else self.registry
        context = self._context_block()

        self.log.emit("agentic_run_start", run_id=self.run_id, task=task,
                      safety_net=budget.__dict__)
        result = runner.run(manager, tools, task, extra_context=context)
        summary = {
            "run_id": self.run_id,
            "outcome": "completed" if result.ok else result.reason,
            "manager_iterations": result.iterations,
            "spend": self.spend.to_dict(),
            "run_dir": str(self.run_dir),
        }
        (self.run_dir / "report.json").write_text(
            json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8")
        self.log.emit("agentic_run_end", **summary)
        return summary

    def open_session(self) -> tuple[AgentSession, Channel]:
        """Sessão interativa: o loop do 'manager' fica vivo entre os inputs do
        usuário. Reaproveita registry, with_eager_skills e runner_for."""
        manager = self.with_eager_skills(self.profiles.get("manager"))
        if manager is None:
            raise FileNotFoundError(
                f"perfil 'manager' não encontrado em {self.cfg.path(self.cfg.agents_dir)}/manager.md")
        tools = self.registry.subset(manager.tools) if manager.tools else self.registry
        channel = Channel()
        self.log.subscribers.append(lambda rec: channel.put_event(rec))

        def loop_factory(cancel, on_chunk, steering):
            return AgentLoop(self.llm, self.log, self.spend, self.cfg.budget_agentic,
                             depth=0, compaction=self.cfg.compaction, hooks=self.hooks,
                             cancel=cancel, on_chunk=on_chunk, steering=steering)

        session = AgentSession(
            loop_factory, self.cfg.gates, self.cfg.project_root, channel,
            system_prompt=manager.system_prompt,
            context=self._context_block(),
            max_corrections=self.cfg.budget.max_correction_loops,
        )
        session._profile, session._tools = manager, tools
        self.log.emit("session_open", run_id=self.run_id, manager=manager.name)
        return session, channel

    def _review(self, task: str) -> dict:
        """Revisor de FAMÍLIA DIFERENTE do coder — mitigação de self-preference bias."""
        profile = self.profiles.get("reviewer")
        if profile is None:
            return {"approved": True, "notes": "(sem perfil de revisor configurado)"}
        model = self.cfg.models.get("reviewer") or profile.model
        profile = self.with_eager_skills(AgentProfile(**{**profile.__dict__, "model": model}))
        child = self.runner_for(profile, depth=1, fraction=0.5)
        subset = (self.registry.subset(profile.tools)
                  if profile.tools and profile.runtime == "model" else self.registry)
        res = child.run(profile, subset,
                        f"Tarefa original:\n{task}\n\nRevise o diff atual do repositório. "
                        "Responda com APROVADO ou REPROVADO na primeira linha e a justificativa abaixo.")
        first = res.output.strip().splitlines()[0].upper() if res.output.strip() else ""

        # Um revisor que não terminou de forma limpa (estourou o próprio orçamento,
        # bateu no limite de iterações, foi interrompido) NÃO reprovou — ele não
        # concluiu. Alimentar essa string de erro ao coder como "corrija os pontos
        # apontados" faz o coder rat-hole atrás de um problema que não existe. Os
        # portões determinísticos já passaram: revisão inconclusiva não barra.
        if not res.ok or res.reason in ("budget_exceeded", "max_iterations", "interrupted"):
            self.log.emit("review_inconclusive", reason=res.reason, notes=res.output[:300])
            return {"approved": True,
                    "notes": f"(revisão inconclusiva: {res.reason}; portões determinísticos passaram)"}
        if not first.startswith(("APROVADO", "REPROVADO")):
            self.log.emit("review_sem_veredito", notes=res.output[:300])
            return {"approved": True,
                    "notes": "(revisor não emitiu APROVADO/REPROVADO; portões passaram)"}

        approved = first.startswith("APROVADO")
        self.log.emit("review", approved=approved, notes=res.output[:400])
        return {"approved": approved, "notes": res.output}

    def _finish(self, st: RunState, outcome: str, report=None) -> dict:
        summary = {
            "run_id": self.run_id,
            "outcome": outcome,
            "phase": st.phase,
            "correction_loops": st.correction_loops,
            "escalations": st.escalations,
            "validation": report.summary() if report else None,
            "spend": self.spend.to_dict(),
            "run_dir": str(self.run_dir),
        }
        (self.run_dir / "report.json").write_text(
            json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8")
        self.log.emit("run_end", **summary)
        return summary
