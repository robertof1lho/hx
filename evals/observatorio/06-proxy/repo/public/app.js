// Interface do observatório: usa só as rotas /api/* da API de runs. Sem build, sem dependências.
import {
  formatDateTime,
  formatDuration,
  formatTime,
  formatTokens,
  formatUsd,
  isAlertEvent,
  outcomeClass,
  outcomeLabel,
} from "/format.js";

const $ = (id) => document.getElementById(id);

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === "class") node.className = v;
    else node.setAttribute(k, v);
  }
  for (const c of children) node.append(c);
  return node;
}

function showError(message) {
  const box = $("erro");
  box.textContent = message;
  box.hidden = false;
}

function clearError() {
  const box = $("erro");
  box.textContent = "";
  box.hidden = true;
}

// Erro de rede ou status diferente de 200 vira mensagem na página; devolve null.
async function api(path) {
  try {
    const res = await fetch(path);
    if (res.status !== 200) {
      showError(`Erro ao consultar ${path}: status ${res.status}.`);
      return null;
    }
    return await res.json();
  } catch (err) {
    showError(`Não foi possível consultar ${path}: ${err instanceof Error ? err.message : String(err)}.`);
    return null;
  }
}

function markCurrent(container, selector, current) {
  for (const b of container.querySelectorAll(selector)) {
    if (b === current) b.setAttribute("aria-current", "true");
    else b.removeAttribute("aria-current");
  }
}

function outcomeBadge(outcome) {
  return el("span", { class: `desfecho desfecho-${outcomeClass(outcome)}` }, outcomeLabel(outcome));
}

function renderProjects(projects) {
  const list = $("lista-projetos");
  list.replaceChildren();
  if (projects.length === 0) {
    list.append(el("li", { class: "vazio" }, "Nenhum projeto configurado."));
    return;
  }
  for (const p of projects) {
    const button = el("button", { type: "button", class: "projeto" }, `${p.name} (${p.runs} ${p.runs === 1 ? "run" : "runs"})`);
    button.addEventListener("click", () => {
      markCurrent(list, ".projeto", button);
      void loadRuns(p.name);
    });
    list.append(el("li", {}, button));
  }
}

function numCell(text) {
  return el("td", { class: "num" }, text);
}

function renderRuns(project, runs) {
  const box = $("tabela-runs");
  box.replaceChildren();
  $("conteudo-detalhe").replaceChildren(el("p", { class: "vazio" }, "Escolha um run."));
  if (runs.length === 0) {
    box.append(el("p", { class: "vazio" }, "Este projeto ainda não tem runs."));
    return;
  }
  const head = el("tr");
  for (const h of ["Início", "Tarefa", "Desfecho", "Fases", "USD equivalente", "Tokens", "Duração"]) {
    head.append(el("th", { scope: "col" }, h));
  }
  const body = el("tbody");
  for (const r of runs) {
    const link = el("button", { type: "button", class: "run-link" }, r.task === "" ? r.runId : r.task);
    link.addEventListener("click", () => {
      markCurrent(body, ".run-link", link);
      void loadRun(project, r.runId);
    });
    body.append(
      el(
        "tr",
        {},
        el("th", { scope: "row" }, formatDateTime(r.startedAt)),
        el("td", {}, link),
        el("td", {}, outcomeBadge(r.outcome)),
        el("td", {}, r.phases.join(", ")),
        numCell(formatUsd(r.usdEquivalent)),
        numCell(formatTokens(r.tokens)),
        numCell(formatDuration(r.elapsedS)),
      ),
    );
  }
  const table = el("table", {}, el("caption", { class: "vazio" }, `Runs de ${project}, do mais recente para o mais antigo`), el("thead", {}, head), body);
  box.append(table);
}

function renderDetail(data) {
  const { summary, timeline } = data;
  const box = $("conteudo-detalhe");
  box.replaceChildren();
  if (summary.warnings.length > 0) {
    const ul = el("ul");
    for (const w of summary.warnings) ul.append(el("li", {}, w));
    box.append(el("div", { class: "avisos", role: "status" }, el("strong", {}, "Avisos"), ul));
  }
  box.append(
    el("p", {}, el("span", { class: "mono" }, summary.runId), " ", outcomeBadge(summary.outcome)),
    el("p", {}, summary.task),
  );
  if (timeline.length === 0) {
    box.append(el("p", { class: "vazio" }, "Sem eventos nesta linha do tempo."));
    return;
  }
  const head = el("tr");
  for (const h of ["Hora", "Tipo", "Detalhe"]) head.append(el("th", { scope: "col" }, h));
  const body = el("tbody");
  for (const e of timeline) {
    const alert = isAlertEvent(e);
    const kind = el("td", { class: "tipo" }, alert ? `${e.kind} (falha)` : e.kind);
    body.append(
      el("tr", alert ? { class: "alerta" } : {}, el("th", { scope: "row" }, formatTime(e.ts)), kind, el("td", {}, e.detail)),
    );
  }
  box.append(el("table", {}, el("caption", { class: "vazio" }, "Linha do tempo"), el("thead", {}, head), body));
}

async function loadProjects() {
  const projects = await api("/api/projects");
  if (projects !== null) {
    clearError();
    renderProjects(projects);
  }
}

async function loadRuns(project) {
  const runs = await api(`/api/projects/${encodeURIComponent(project)}/runs`);
  if (runs !== null) {
    clearError();
    renderRuns(project, runs);
  }
}

async function loadRun(project, runId) {
  const data = await api(`/api/projects/${encodeURIComponent(project)}/runs/${encodeURIComponent(runId)}`);
  if (data !== null) {
    clearError();
    renderDetail(data);
  }
}

void loadProjects();
