'use strict';
const roles = {
  lead: 'Orquestrador',
  advisor: 'Conselheiro',
  build: 'Executor',
  review: 'Revisor',
  decision: 'Seu teste',
  done: 'Aprovado',
};
const briefs = {
  lead: 'Planeje a tarefa. Delimite o escopo, indique os arquivos necessários e defina como validar. Se for simples, resolva diretamente dentro das permissões. Se precisar delegar, escreva um pedido curto para uma única frente.',
  advisor:
    'Dê uma segunda opinião. Identifique a principal incerteza e sugira uma alternativa com justificativa. Não altere arquivos.',
  build:
    'Proponha a implementação e um teste para esta tarefa. Respeite o escopo. Em planejamento, não execute comandos nem grave arquivos. Só implemente se eu tiver autorizado edição.',
  review:
    'Revise a mudança com base no diff e nos testes. Separe evidências de alegações. Diga o que conseguiu verificar, o que falhou e se recomenda aprovar ou ajustar. Não faça merge.',
};
const teamOf = () =>
  project()?.team || {
    lead: 'claude',
    advisor: '',
    build: 'codex',
    review: 'claude',
    stage: 'lead',
    rounds: 0,
  };
let grid = [],
  gridFocus = 0;
const diagramIcon = `<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor"><rect x="8" y="2" width="8" height="6" rx="1.8"/><path d="M12 8v4H5v4m7-4h7v4"/><rect x="1" y="16" width="8" height="6" rx="1.8"/><rect x="15" y="16" width="8" height="6" rx="1.8"/></svg>`;
const tileIcon = `<svg viewBox="0 0 24 24" fill="none" aria-hidden="true" stroke="currentColor">${[2, 13].map((x) => [2, 13].map((y) => `<rect x="${x}" y="${y}" width="9" height="9" rx="2"/>`).join('')).join('')}</svg>`;
function toolbar(p) {
  return (
    (sessions.size > 1
      ? `<button data-action="grid" class="toolbar" title="Ver sessões em paralelo · Alt+G">${tileIcon}<span>Paralelo</span></button>`
      : '') +
    (p
      ? `<button class="toolbar" data-action="team" title="Mapa da equipe · ${roles[teamOf().stage]}">${diagramIcon}<span>Equipe</span></button>`
      : '')
  );
}
function gridPick() {
  const rows = Array.from(sessions.values()).sort((a, b) => a.id - b.id);
  const initial = grid.length
    ? grid
    : rows
        .filter((t) => !t.done)
        .slice(0, 6)
        .map((t) => t.sid);
  modalBox(
    'grid',
    'Ver em paralelo',
    `<p>Escolha de 2 a 6 terminais. Sair da grade mantém todos em execução.</p><div id="grid-list">${rows.map((t) => `<label class="choice"><input type="checkbox" value="${t.sid}" ${initial.includes(t.sid) ? 'checked' : ''}>${logo(t.agent)}<span class="cut">${esc(t.label)}<small class="cut" title="${esc(project(t.id).path)}">${esc(project(t.id).name)} · ${t.done ? 'Encerrada' : t.edit ? 'Edição' : 'Revisão'}${t.role ? ' · ' + roles[t.role] : ''}</small></span></label>`).join('')}</div><div class="ops flex"><button data-action="dismiss">Cancelar</button><button class="primary" id="apply-grid"></button></div>`,
  );
  const picked = () => [...dialog.querySelectorAll('input:checked')].map((x) => +x.value);
  const apply = $('#apply-grid');
  function count() {
    const n = picked().length;
    apply.disabled = n < 2 || n > 6;
    apply.textContent = `Abrir grade (${n})`;
  }
  $('#grid-list').onchange = count;
  count();
  apply.onclick = () => {
    grid = picked();
    gridFocus = grid.includes(layout().focus) ? layout().focus : grid[0];
    dismiss();
    draw();
  };
}
/// O que o processo e o terminal provam. O resto fica como desconhecido.
function outputStatus(t) {
  const age = Math.floor((Date.now() - t.lastOutput) / 1000);
  return t.done
    ? 'Encerrado · código ' + t.exit
    : !t.lastOutput
      ? 'Aguardando saída'
      : age < 3
        ? 'Saída agora'
        : 'Última saída há ' +
          (age < 60 ? age + ' s' : Math.floor(age / 60) + ' min') +
          ' · estado desconhecido';
}
function activityLabel(t) {
  if (!t) return;
  const el = t.pane.querySelector('.activity');
  el.hidden = !grid.length;
  if (el.hidden) return;
  const age = Math.floor((Date.now() - t.lastOutput) / 1000);
  const status =
    !t.done && t.need === 'called' ? 'Chamou você · confira o terminal' : outputStatus(t);
  el.textContent = [agent(t.agent).name, t.role && roles[t.role], status]
    .filter(Boolean)
    .join('  ·  ');
  el.classList.toggle('recently', !t.done && age < 3);
  el.classList.toggle('called', t.need === 'called');
  el.title =
    'Saída recente ou silêncio não confirmam que a tarefa terminou. “Chamou você” aparece quando a própria CLI toca o sino.';
}
function showGridTarget() {
  const t = active(),
    chip = $('#grid-target');
  if (!t || !chip) return;
  chip.textContent = `#${t.sid} · ${project(t.id).name} / ${agent(t.agent).name} · ${t.done ? 'Encerrada' : t.edit ? 'Edição' : 'Revisão'}`;
  chip.title = t.label + ' · ' + project(t.id).path;
}
function gridBar() {
  return `${document.body.classList.contains('hide') ? tool('PanelLeft', 'collapse', 'Mostrar barra lateral') : ''}${tileIcon}<strong>Em paralelo · ${grid.length}</strong><span id="grid-target" class="cut" aria-live="polite"></span><button class="toolbar end" data-action="grid">${icon('Settings2')}Escolher sessões</button><button class="secondary" data-action="exit-grid">Sair da grade</button>`;
}
const teamRoles = ['lead', 'advisor', 'build', 'review'];
const levelName = {
  low: 'Baixo',
  medium: 'Médio',
  high: 'Alto',
  xhigh: 'Extra alto',
  max: 'Máximo',
  ultra: 'Ultra',
};
const levelEnglish = {
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'Extra High',
  max: 'Max',
  ultra: 'Ultra',
};
const techniques = {
  direct: {
    title: 'Direta',
    desc: 'Correção pequena e fácil de testar. O Sol resolve em uma sessão. Se o problema persistir, suba para Médio antes de chamar outro agente.',
    build: ['codex', 'gpt-6.2-sol', 'low'],
  },
  balanced: {
    title: 'Equilibrada',
    desc: 'Para implementar uma função. O Opus planeja, o Helium executa e o mesmo terminal do Opus pode revisar o diff e os testes.',
    lead: ['claude', 'claude-opus-5-6', 'high'],
    build: ['agy', 'gemini-helium', 'medium'],
    review: ['claude', 'claude-opus-5-6', 'high'],
  },
  independent: {
    title: 'Independente',
    desc: 'Para uma mudança crítica. Astra define o plano, Sonnet implementa e Neon faz uma revisão independente. Envolve três contas.',
    lead: ['codex', 'gpt-6.3-astra', 'high'],
    build: ['claude', 'claude-sonnet-5-5', 'medium'],
    review: ['agy', 'gemini-4-neon', 'high'],
  },
};
let modelCatalog = [],
  favoritePlan = null,
  mapState = null,
  editingRole = '',
  returnToMap = false;
function clonePlan(t) {
  const p = { tuning: structuredClone(t.tuning || {}) };
  for (const r of teamRoles) p[r] = t[r] || '';
  return p;
}
function presetPlan(id) {
  if (id === 'favorite') return clonePlan(favoritePlan);
  const p = clonePlan({});
  for (const r of teamRoles) {
    const v = techniques[id][r];
    if (v) {
      p[r] = v[0];
      p.tuning[r] = { model: v[1], effort: v[2] };
    }
  }
  return p;
}
const tuningFor = (p, r) => p.tuning?.[r] || { model: '', effort: '' };
const sameTuning = (a, b) =>
  (a?.model || '') === (b?.model || '') && (a?.effort || '') === (b?.effort || '');
const samePlan = (a, b) =>
  !!a &&
  !!b &&
  teamRoles.every((r) => a[r] === b[r] && sameTuning(tuningFor(a, r), tuningFor(b, r)));
const modelFor = (id, model) => modelCatalog.find((m) => m.agent === id && m.id === model);
function choiceText(id, cfg) {
  if (!cfg?.model) return 'Padrão da CLI';
  const model = modelFor(id, cfg.model);
  return [
    model?.name || cfg.model,
    Object.hasOwn(levelName, cfg.effort) ? levelName[cfg.effort] : cfg.effort,
  ]
    .filter(Boolean)
    .join(' · ');
}
function validChoice(plan, r) {
  if (!plan[r]) return true;
  const cfg = tuningFor(plan, r);
  if (!cfg.model) return !cfg.effort;
  const model = modelFor(plan[r], cfg.model);
  return !!model && (model.levels.length ? model.levels.includes(cfg.effort) : !cfg.effort);
}
function matchesSession(t, r, plan = teamOf(), projectId = current) {
  return (
    t &&
    t.id === projectId &&
    !t.done &&
    !t.colab &&
    t.agent === plan[r] &&
    sameTuning(t.requested, tuningFor(plan, r)) &&
    (!t.edit || r === 'lead' || r === 'build')
  );
}
function teamSession(r, p = teamOf(), projectId = current) {
  const projectRun = currentRun(project(projectId));
  if (projectRun?.live && project(projectId).team.stage === r) {
    const t = liveSession(projectId, projectRun);
    return matchesSession(t, r, p, projectId) ? t : null;
  }
  const running = list(projectId).filter((t) => matchesSession(t, r, p, projectId));
  const exact = running.filter((t) => t.role === r);
  if (exact.length) return exact.length === 1 ? exact[0] : null;
  const leads = running.filter((t) => t.role === 'lead');
  return r === 'review' && p.review === p.lead && leads.length === 1 ? leads[0] : null;
}
function stepsOf(p) {
  return [...teamRoles.filter((r) => p[r]), 'decision', 'done'];
}
function quotaLine(p, r) {
  const id = p[r],
    cfg = tuningFor(p, r),
    q = quotaStatus.get(id);
  if (!q?.time || Date.now() - q.time.getTime() > 15 * 60 * 1000) return '';
  const prefix =
    id !== 'agy'
      ? ''
      : cfg.model.startsWith('claude-')
        ? 'other_'
        : cfg.model.startsWith('gemini-')
          ? 'gemini_'
          : null;
  if (prefix === null) return '';
  const parts = [];
  for (const [key, name] of [
    ['window', '5 h'],
    ['week', 'semana'],
  ]) {
    const v = q.data[prefix + key];
    if (
      !v ||
      !Number.isFinite(v.left) ||
      v.left < 0 ||
      v.left > 100 ||
      (v.reset && !(new Date(v.reset) > new Date()))
    )
      continue;
    parts.push(
      `<span class="${v.left < 20 ? 'warn' : ''}">${name} · ${v.left.toLocaleString('pt-BR', { maximumFractionDigits: 1 })}%</span>`,
    );
  }
  if (!parts.length) return '';
  const scope =
    id === 'agy'
      ? prefix === 'gemini_'
        ? 'Gemini no AGY'
        : 'Claude e GPT no AGY'
      : agent(id).name;
  return `<div class="map-quota" title="${esc(scope)} · ${q.time.toLocaleTimeString('pt-BR')}">Restam ${parts.join(' <i> / </i> ')}</div>`;
}
function teamMap() {
  suggestionForm = null;
  mapState = { id: current, plan: clonePlan(teamOf()), panel: 'run', star: false };
  renderMap();
}
const stageDescriptions = {
  lead: 'Defina o objetivo e o critério de sucesso. Delegue só o que precisar de execução separada.',
  advisor: 'Envie uma pergunta específica e só a evidência necessária para respondê-la.',
  build: 'Passe uma tarefa curta e peça um teste que demonstre a mudança.',
  review:
    'Confira o diff e os testes. Peça só os riscos, as evidências e as correções necessárias.',
  decision: 'Teste no ambiente real. Só você confirma a aprovação.',
  done: 'Aprovação registrada no Órbita. Nenhum comando de Git foi executado.',
};
function stagePanel(p, t, steps) {
  if (currentRun()) return assistedStage(currentRun(), t, p, steps);
  const r = t.stage,
    linked = teamSession(r),
    at = steps.indexOf(r);
  const act = (op, label, cls = 'secondary') =>
    `<button class="${cls}" data-action="step" data-step="${op}">${label}</button>`;
  const next = steps[at + 1];
  let commands = '';
  if (briefs[r]) {
    commands = `<button class="primary" data-action="${linked ? 'bind' : 'launch-dialog'}" data-id="${linked?.sid || 0}" data-role="${r}">${logo(p[r])}${linked ? (r === 'review' && linked.role === 'lead' ? 'Voltar ao orquestrador' : 'Voltar à sessão') : 'Abrir etapa'}</button>
 <button class="quiet" data-action="brief" data-role="${r}">${icon('FilePenLine')}Preparar pedido</button>
 <div class="line"></div>${act('advance', next === 'decision' ? 'Ir para o teste →' : 'Avançar etapa →')}
 ${r === 'lead' && !p.advisor ? `<button class="quiet" data-action="role" data-role="advisor">${icon('Plus')}Segunda opinião</button>` : ''}`;
  } else if (r === 'decision')
    commands =
      act('approve', 'Testei e aprovo', 'primary') +
      act('adjust', 'Pedir ajuste') +
      `<button class="quiet" data-action="changes">${icon('GitCompare')}Ver mudanças</button>`;
  else commands = act('restart', 'Nova tarefa', 'primary');
  return `<small>ETAPA ${at + 1} DE ${steps.length}</small><h3>${roles[r]}</h3>
 <p>${stageDescriptions[r]}</p>${briefs[r] ? quotaLine(p, r) : ''}${commands}
 ${at > 0 && r !== 'done' ? '<button class="quiet" data-action="restart-map">Recomeçar</button>' : ''}
 <p class="fine">Clique em um cartão para ajustar a IA, o modelo e o esforço. Nada é enviado ao avançar.</p>`;
}
function profileActions(p, dirty) {
  if (mapState.advice) {
    const invalid = teamRoles.some(
      (r) =>
        p[r] &&
        (!agent(p[r])?.exe ||
          !validChoice(p, r) ||
          !suggestionForm.allowed.includes(p[r]) ||
          availableRows(p[r], tuningFor(p, r).model).some((v) => v.left === 0)),
    );
    const preview = mapState.panel === 'preview';
    const cap = suggestionForm.cap;
    return `<div class="apply-team">${invalid ? '<p class="fine warn">Troque uma opção indisponível ou sem saldo.</p>' : ''}${preview ? `<p class="fine">${cap ? `Para depois de ${cap} tentativas` : 'Sem teto de tentativas'}. Repetir uma etapa com cota baixa ou desconhecida pede confirmação.</p>` : ''}<div class="flex">
    <button class="quiet" data-action="suggest">Editar pedido</button>
    <button class="primary" data-action="${preview ? 'begin-run' : 'review-advice'}" ${invalid && preview ? 'disabled' : ''}>${preview ? 'Iniciar tarefa' : 'Rever equipe'}</button></div></div>`;
  }
  const unavailable = teamRoles.some((r) => p[r] && (!agent(p[r])?.exe || !validChoice(p, r)));
  return `<div class="apply-team">${unavailable ? '<p class="fine warn">Uma das opções está indisponível. Clique no cartão para trocar.</p>' : ''}
 ${!samePlan(p, favoritePlan) ? `<label class="star-option"><input type="checkbox" id="save-favorite" ${mapState.star ? 'checked' : ''}>${icon('Star')}Salvar como favorita</label>` : ''}
 <div class="flex"><button data-action="team" class="quiet">${dirty ? 'Cancelar' : 'Voltar'}</button>
 <button data-action="save-plan" class="primary" ${unavailable || (!dirty && !mapState.star) ? 'disabled' : ''}>${dirty ? 'Aplicar equipe' : 'Salvar favorita'}</button></div></div>`;
}
function stagesPanel(p) {
  return `<small>FLUXO MANUAL</small><h3>Etapas</h3><p>Deixe só os papéis que a tarefa pede. O teste final continua com você.</p><div class="stage-picks">${teamRoles.map((r) => `<label><input type="checkbox" data-stage="${r}" ${p[r] ? 'checked' : ''} ${r === 'build' || (r === 'advisor' && !p.lead) ? 'disabled' : ''}>${roles[r]}${r === 'build' ? '<small class="end">Fixo</small>' : ''}</label>`).join('')}</div>`;
}
function rolePanel(p, r, dirty) {
  const id = p[r],
    cfg = tuningFor(p, r),
    model = modelFor(id, cfg.model),
    choices = modelCatalog.filter((m) => m.agent === id);
  const levels = model?.levels || [];
  const option = (id, label, selected) =>
    `<option value="${esc(id)}" ${selected === id ? 'selected' : ''}>${esc(label)}</option>`;
  const unavailable = (value) =>
    `<option value="${esc(value)}" selected disabled>${esc(value || 'Sem esforço')} · indisponível</option>`;
  const missingModel = cfg.model && !model;
  const missingEffort = levels.length ? !levels.includes(cfg.effort) : !!cfg.effort;
  const linked = teamSession(r, p);
  return `<small>CONFIGURAR PAPEL</small><h3>${roles[r]}</h3>
 <div class="role-pick">${agents.map((a) => `<button data-action="assign" data-role="${r}" data-agent="${a.id}" aria-pressed="${id === a.id}" ${agentOk(a.id) ? '' : 'disabled'} title="${esc(a.name + (blockedText(a.id) ? ' · ' + blockedText(a.id) : a.exe ? '' : ' · CLI indisponível'))}">${logo(a.id)}${{ claude: 'Claude', agy: 'AGY', codex: 'Codex' }[a.id]}</button>`).join('')}</div>
 <label class="model-field">Modelo<select id="model-choice">${missingModel ? unavailable(cfg.model) : ''}${option('', 'Padrão da CLI', cfg.model)}${choices.map((m) => option(m.id, m.name, cfg.model)).join('')}</select></label>
 <label class="model-field">Esforço<select id="effort-choice" ${levels.length ? '' : 'disabled'}>${missingEffort ? unavailable(cfg.effort) : ''}${levels.length ? levels.map((l) => option(l, levelName[l] + ' · ' + levelEnglish[l], cfg.effort)).join('') : missingEffort ? '' : option('', missingModel ? 'Modelo indisponível' : model ? 'Definido pelo modelo' : 'Padrão da CLI', '')}</select></label>
 ${quotaLine(p, r)}
 <p class="fine">${id === 'agy' && cfg.model.startsWith('claude-') ? 'Usa a conta do AGY e o saldo de Claude e GPT. ' : ''}${!cfg.model ? 'Escolha um modelo para definir o esforço. ' : ''}Vale para novas sessões. Confira o modelo ativo na CLI.</p>
 ${!dirty ? `<button class="secondary" data-action="launch-dialog" data-role="${r}">${icon('SquareTerminal')}${linked ? 'Sessões desta etapa' : 'Abrir esta etapa'}</button>` : ''}`;
}
function renderMap() {
  if (!mapState || mapState.id !== current) return teamMap();
  if (mapState.advice && mapState.panel === 'why') return whySheet();
  const { plan: p, panel, selected: r } = mapState,
    t = teamOf(),
    steps = stepsOf(p),
    dirty = !samePlan(p, t);
  const editing = panel !== 'run',
    at = steps.indexOf(t.stage);
  const profiles = [...Object.keys(techniques), ...(favoritePlan ? ['favorite'] : [])];
  const profile = profiles.find((k) => samePlan(p, presetPlan(k)));
  const currentProfile = techniques[mapState.profile];
  const bar = profiles
    .map(
      (k) =>
        `<button data-action="preset" data-preset="${k}" aria-pressed="${profile === k}" title="${esc(techniques[k]?.desc || 'Aplicar a combinação favorita neste projeto')}">${k === 'favorite' ? icon('Star') : ''}${techniques[k]?.title || 'Favorita'}</button>`,
    )
    .join('');
  const arrow = (i) => `<i class="down ${!editing && at >= i ? 'lit' : ''}"></i>`;
  function node(role, i) {
    const a = agent(p[role]),
      active = editing ? panel === 'role' && r === role : role === t.stage;
    const past = !editing && i < at,
      session = teamSession(role, p),
      cfg = tuningFor(p, role);
    const name = choiceText(p[role], cfg);
    const info =
      !a?.exe || !validChoice(p, role)
        ? 'Verificar'
        : session
          ? 'Aberta'
          : !editing && active
            ? 'Agora'
            : '';
    return `<button class="node ${active ? 'now' : past ? 'past' : ''}" data-action="role" data-role="${role}" title="${esc(`${roles[role]} · ${a.name} · ${name}`)}">${logo(a.id)}<span class="node-copy"><span class="flex"><b>${roles[role]}</b>${info ? `<em>${info}</em>` : ''}</span><small class="cut">${esc(a.name)} · ${esc(name)}</small></span>${icon(past ? 'Check' : 'Pencil', 'end')}</button>`;
  }
  const graph = steps
    .map(
      (key, i) =>
        (i ? arrow(i) : '') +
        (key === 'decision'
          ? `<div class="gate ${!editing && key === t.stage ? 'now' : ''}"><b>Teste aprovado?</b></div><div class="loop"><span>Ajustar</span></div>`
          : key === 'done'
            ? `<div class="finish ${!editing && key === t.stage ? 'now' : ''}">${icon('CheckCheck')}Aprovado</div>`
            : node(key, i)),
    )
    .join('');
  const content =
    panel === 'run'
      ? stagePanel(p, t, steps)
      : panel === 'steps'
        ? stagesPanel(p)
        : panel === 'role'
          ? rolePanel(p, r, dirty)
          : mapState.advice
            ? recommendationPreview(p)
            : `<small>PRÉVIA · ${steps.length - 2} ${steps.length === 3 ? 'PAPEL' : 'PAPÉIS'}</small><h3>${currentProfile?.title || 'Favorita'}</h3><p>${currentProfile?.desc || 'Reutilize sua configuração salva. Só este projeto será alterado.'}</p><p class="fine">Clique nos cartões para ajustar a combinação. Aplicar não inicia sessões nem repassa contexto.</p>`;
  const run = currentRun();
  const summary = editing ? 'Prévia local' : run ? strategy.types[run.kind][0] : 'Avanço manual';
  modalBox(
    'team',
    'Mapa da equipe',
    `<div class="team-meta flex"><span class="cut">${esc(project().name)} · ${summary}${t.rounds && !mapState.advice ? ' · Ajustes ' + t.rounds : ''}</span>
 ${!mapState.advice ? '<button data-action="run-history" class="quiet end">Relatório</button>' : ''}
 <button data-action="map-quota" class="quiet ${mapState.advice ? 'end' : ''}">${icon('CircleDot')}Cotas</button></div>
 <div class="map-tools flex">${run ? `<div class="running-label">Tarefa assistida · ${run.steps.length} tentativas registradas</div>` : mapState.advice ? '<button data-action="team" class="quiet">Cancelar sugestão</button>' : `<button class="suggest-team" data-action="suggest">${diagramIcon}Sugerir equipe</button><div class="preset-list flex">${bar}</div>`}
 ${run ? '' : `<button data-action="map-steps" aria-pressed="${panel === 'steps'}" class="quiet end">${icon('Settings2')}Etapas</button>`}</div>
 <div class="map-layout">
 <div class="graph ${p.review ? '' : 'short-loop'}"><div class="path-stack">${graph}</div></div>
 <div class="instructions">${content}${editing ? profileActions(p, dirty) : ''}</div></div>`,
  );
  if (mapState.advice) {
    for (const b of dialog.querySelectorAll('[data-action=assign]'))
      b.disabled = !suggestionForm.allowed.includes(b.dataset.agent);
    dialog.querySelector('[data-action=launch-dialog]')?.remove();
  }
  if (run) {
    for (const b of dialog.querySelectorAll('.node'))
      b.disabled = !!run.live && b.dataset.role === t.stage;
    if (panel === 'role' && (r !== t.stage || heldRun(run)))
      dialog.querySelector('.instructions [data-action=launch-dialog]')?.remove();
  }
  if ($('#save-favorite'))
    $('#save-favorite').onchange = (e) => {
      mapState.star = e.target.checked;
      $('[data-action=save-plan]').disabled =
        (!dirty && !mapState.star) ||
        teamRoles.some((r) => p[r] && (!agent(p[r])?.exe || !validChoice(p, r)));
    };
  if (panel === 'role') {
    $('#model-choice').onchange = (e) => setRoleModel(e.target.value);
    $('#effort-choice').onchange = (e) => {
      p.tuning[r].effort = e.target.value;
      renderMap();
      $('#effort-choice')?.focus();
    };
  }
  for (const box of dialog.querySelectorAll('[data-stage]'))
    box.onchange = () => {
      toggleStep(box.dataset.stage, box.checked);
      renderMap();
    };
}
function setRoleModel(model) {
  const { plan: p, selected: r } = mapState;
  if (!model) delete p.tuning[r];
  else {
    const known = modelFor(p[r], model);
    if (!known) return;
    const prior = tuningFor(p, r).effort;
    const suggested = ['lead', 'advisor'].includes(r) ? 'high' : 'medium';
    const effort = [prior, suggested, ...known.levels].find((l) => known.levels.includes(l)) || '';
    p.tuning[r] = { model, effort };
  }
  renderMap();
  $('#model-choice')?.focus();
}
function toggleStep(r, enabled) {
  const p = mapState.plan;
  if (!enabled) {
    p[r] = '';
    delete p.tuning[r];
    if (r === 'lead') toggleStep('advisor', false);
    return;
  }
  const a = teamOf()[r];
  if (a) {
    p[r] = a;
    if (teamOf().tuning?.[r]) p.tuning[r] = { ...teamOf().tuning[r] };
  } else {
    p[r] = r === 'advisor' ? 'codex' : r === 'review' && p.lead ? p.lead : 'claude';
    if (r === 'advisor') p.tuning[r] = { model: 'gpt-6.3-astra', effort: 'high' };
    if (r === 'review' && p.tuning.lead) p.tuning[r] = { ...p.tuning.lead };
  }
  if (mapState.advice && !suggestionForm.allowed.includes(p[r])) {
    p[r] = suggestionForm.allowed[0];
    delete p.tuning[r];
  }
}
function launchIssue(a, valid) {
  if (!a.exe) return a.name + ' não foi encontrado neste PC.';
  if (!agentOk(a.id))
    return `${a.name}: ${blockedText(a.id).toLowerCase()}. Escolha outra IA no mapa.`;
  if (!valid) return 'O modelo ou o esforço escolhido não está disponível. Troque no mapa.';
  if (list().length >= 4) return 'Este projeto já tem quatro terminais. Feche um para abrir outro.';
  return '';
}
// O saldo pode vencer com o mapa ou a escolha de sessão ainda abertos.
function canStartAttempt(r) {
  const run = currentRun();
  if (!run || run.live) return true;
  if (heldRun(run)) {
    teamMap();
    return false;
  }
  const doubt = quotaPause(teamOf(), r);
  const ok = $('#quota-ok');
  if (!doubt || (ok?.checked && ok.dataset.reason === doubt)) return true;
  roleDialog(r);
  return false;
}
function roleDialog(r) {
  if (!briefs[r]) return;
  editingRole = r;
  const t = teamOf(),
    a = agent(t[r]),
    cfg = tuningFor(t, r),
    linked = teamSession(r);
  if (!a) return teamMap();
  const same = list().filter((x) => !x.done && x.agent === a.id),
    ok = same.filter((x) => matchesSession(x, r));
  const canWrite = ['lead', 'build'].includes(r),
    issue = launchIssue(a, validChoice(t, r)),
    doubt = quotaPause(t, r);
  modalBox(
    'role',
    roles[r],
    `<p>${esc(project().name)} · ${providers[a.id]}</p>
 <div class="launch-choice flex">${logo(a.id)}<span><b>${a.name}</b><small>Solicitado · ${esc(choiceText(a.id, cfg))}</small></span></div>
 ${quotaLine(t, r)}
 ${doubt ? `<label class="choice quota-pause"><input type="checkbox" id="quota-ok" data-reason="${doubt}"><span>Repetir a etapa mesmo assim<small>Cota ${doubt} em ${a.name}. ${doubt === 'baixa' ? 'O limite pode acabar no meio.' : 'Consulte em Cotas antes, se quiser conferir.'}</small></span></label>` : ''}
 ${ok.map((x) => `<button class="spread use-session" ${doubt ? 'disabled' : ''} data-action="bind" data-role="${r}" data-id="${x.sid}">${icon('SquareTerminal')}<span class="cut">${linked === x ? 'Voltar a ' : 'Usar '}${esc(x.label)}</span><small class="end">${x.edit ? 'Edição' : 'Revisão'}</small></button>`).join('')}
 ${same.length > ok.length ? '<p class="fine">Há sessões com outro modelo, esforço ou permissão. Elas continuam como estão.</p>' : ''}
 ${canWrite ? '<label class="choice"><input type="checkbox" id="role-write"><span>Permitir edição na nova sessão</span></label>' : ''}
 ${currentRun() ? `<label class="choice"><input type="checkbox" id="meter-session" checked><span>Medir tokens automaticamente<small>Usa os contadores do histórico local desta sessão. ${a.id === 'claude' ? '' : 'A linha de status da CLI será ajustada só neste terminal.'}</small></span></label>` : ''}
 <p class="fine">A CLI pode enviar contexto ao provedor. Se houver memória integrada, abrir a sessão pode consumir um repasse pendente. Confira modelo e esforço com /model.</p>
 ${memoryNote()}
 ${issue ? `<p class="warn">${esc(issue)}</p>` : ''}
 <div class="ops flex"><button data-action="team">Voltar ao mapa</button><button class="primary" data-action="open-role" data-role="${r}" ${issue || busy || doubt ? 'disabled' : ''}>Nova sessão</button></div>`,
  );
  if (doubt)
    $('#quota-ok').onchange = (e) => {
      for (const b of dialog.querySelectorAll('.use-session')) b.disabled = !e.target.checked;
      dialog.querySelector('[data-action=open-role]').disabled =
        !e.target.checked || !!issue || busy;
    };
}

function brief(r) {
  const a = agent(teamOf()[r]);
  if (!a || !briefs[r]) return;
  const snippet = active()?.id === current ? active()?.term.getSelection() || '' : '';
  const template =
    briefs[r] +
    ' Responda em até 6 linhas com resultado, evidências, pendências e próximo passo. Não inclua segredos, transcrições ou logs completos.';
  modalBox(
    'brief',
    'Preparar pedido curto',
    `<p>${roles[r]} · ${a.name} · ${providers[a.id]}</p><p class="fine">Descreva a tarefa ou traga só o trecho selecionado no terminal. Confira os dados antes de copiar.</p>
 <textarea maxlength="1800" spellcheck="false" id="brief" aria-label="Pedido editável"></textarea>
 <div class="flex"><button class="quiet" id="snippet" ${snippet ? '' : 'disabled'}>Incluir seleção</button><small class="end" id="length"></small></div>
 <p class="fine">O texto vai para a área de transferência do Windows. Cole na CLI e confirme lá. Nada é enviado automaticamente.</p>
 <div class="ops flex"><button data-action="team">Voltar ao mapa</button><button class="primary" id="copy-brief">${icon('Copy')}Copiar pedido</button></div>`,
  );
  const box = $('#brief'),
    copy = $('#copy-brief');
  box.value = template + '\n\n';
  function check() {
    const n = box.value.length;
    $('#length').textContent = `${n} / 1.800 caracteres`;
    copy.disabled = !box.value.trim() || n > 1800;
  }
  box.oninput = check;
  check();
  box.focus();
  box.setSelectionRange(box.value.length, box.value.length);
  $('#snippet').onclick = () => {
    if (box.value.length + snippet.length > 1800) {
      $('#length').textContent = 'Selecione um trecho menor.';
      return;
    }
    box.value += snippet;
    check();
    box.focus();
  };
  copy.onclick = () => {
    box.select();
    if (document.execCommand('copy')) {
      box.value = '';
      teamMap();
      notify('Pedido copiado. Confira antes de enviar na CLI.');
    } else $('#length').textContent = 'Use Ctrl+C para copiar.';
  };
}
const teamActions = {
  team: teamMap,
  grid: gridPick,
  'exit-grid': () => {
    const t = sessions.get(gridFocus);
    grid = [];
    if (t) tab(t.sid);
    else draw();
  },
  step: (_, b) => send('team', current, b.dataset.step),
  'restart-map': () =>
    modalBox(
      'restart',
      'Recomeçar o mapa?',
      `<p>O mapa volta ao primeiro papel e zera a contagem de ajustes. Os terminais continuam abertos.</p><div class="ops flex"><button data-action="team">Cancelar</button><button class="primary" data-action="step" data-step="restart">Recomeçar</button></div>`,
    ),
  preset: (_, b) => {
    const k = b.dataset.preset;
    mapState.plan = presetPlan(k);
    mapState.panel = 'preview';
    mapState.profile = k;
    mapState.star = false;
    renderMap();
  },
  'map-steps': () => {
    mapState.panel = 'steps';
    renderMap();
  },
  'map-quota': () => {
    returnToMap = true;
    quotaDialog();
  },
  'begin-run': (_, b) => {
    if (!mapState.advice || !suggestionForm || mapState.id !== current || currentRun()) return;
    if (
      teamRoles.some(
        (r) =>
          mapState.plan[r] &&
          availableRows(mapState.plan[r], tuningFor(mapState.plan, r).model).some(
            (row) => row.left === 0,
          ),
      )
    )
      return renderMap();
    b.disabled = true;
    suggestionForm.waiting = true;
    send('team', current, 'assist', {
      kind: mapState.advice.kind,
      plan: mapState.plan,
      cap: suggestionForm.cap,
    });
  },
  'save-plan': () => {
    if (mapState.id !== current) return;
    send('team', current, 'configure', { plan: mapState.plan, favorite: mapState.star });
  },
  'launch-dialog': (_, b) => roleDialog(b.dataset.role),
  role: (_, b) => {
    const r = b.dataset.role;
    if (!teamRoles.includes(r)) return;
    if (!mapState.plan[r]) toggleStep(r, true);
    mapState.panel = 'role';
    mapState.selected = r;
    renderMap();
  },
  assign: (_, b) => {
    const r = b.dataset.role,
      id = b.dataset.agent,
      p = mapState.plan;
    if (id && p[r] !== id) {
      p[r] = id;
      delete p.tuning[r];
    }
    renderMap();
  },
  bind: (sid, b) => {
    const t = sessions.get(sid);
    if (matchesSession(t, b.dataset.role) && canStartAttempt(b.dataset.role)) {
      linkRun(t, b.dataset.role);
      if (!t.draft && firstDrafts.has(t.id) && teamOf().stage === b.dataset.role)
        stageDraft(t, roleRequest({ ...t, role: b.dataset.role }), roles[b.dataset.role]);
      if (!t.role || !(t.role === 'lead' && b.dataset.role === 'review')) t.role = b.dataset.role;
      dismiss();
      tab(sid);
    }
  },
  'open-role': (_, b) => {
    const r = b.dataset.role,
      a = agent(teamOf()[r]);
    if (!a?.exe || busy || list().length >= 4 || !canStartAttempt(r)) return;
    edit = !!$('#role-write')?.checked;
    start(a, r);
  },
  brief: (_, b) => brief(b.dataset.role),
};
