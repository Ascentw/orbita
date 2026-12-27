'use strict';
// Task text stays in this view until the first draft. Rust only receives
// the task category, the checked plan and measurements approved by the user.
const firstDrafts = new Map();
const runSessions = new Map();
let readSequence = 0;
// Only inspect the fixed thread-id field in the Codex footer of opted-in sessions.
// Never scan conversation text for a count, or search for the newest session.
// In a narrow pane the footer wraps. It ends at the prompt or its border, so stop there.
function codexFooter(t) {
  const term = t.term,
    buf = term.buffer.active;
  for (let y = term.rows - 1; y >= Math.max(0, term.rows - 5); y--) {
    const row = buf.getLine(buf.baseY + y)?.translateToString(true) || '';
    if (/^\s*(›|[─━]{5})/.test(row)) break;
    const id = row.match(
      /^\s*([0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[0-9a-f]{4}-[0-9a-f]{12})(?=\s|$|[·│])/i,
    )?.[1];
    if (!id) continue;
    if (id !== t.meterThread) {
      t.meterThread = id;
      send('codex_thread', t.sid, id);
    }
    break;
  }
}
function liveSession(projectId, run) {
  const item = runSessions.get(projectId);
  return run?.live && item?.start === run.start && item.index === run.steps.length
    ? sessions.get(item.sid)
    : null;
}
let suggestionForm = null;
function currentRun(p = project()) {
  const run = p?.runs?.at(-1);
  return run && !run.end ? run : null;
}
function limitedNumber(n) {
  return n.toLocaleString('pt-BR', { maximumFractionDigits: 1 });
}
const familyName = (id) => (id === 'agy' ? 'Gemini no AGY' : agent(id).name);
function availableRows(id, model) {
  return strategy.quota(quotaStatus.get(id), id, model);
}
/// Saldo por janela e família. Sem leitura válida diz qual é o caso, nunca zero.
function balanceText(id, model, scope = false) {
  const { state, rows } = strategy.balance(quotaStatus.get(id), id, model);
  if (state !== 'read')
    return quotaStatus.get(id)?.loading
      ? 'Consultando…'
      : { none: 'Saldo não consultado', expired: 'Leitura vencida', family: 'Saldo depende do modelo' }[state];
  const parts = rows.map((v) => `${v.label} ${limitedNumber(v.left)}%`);
  for (const [key, label] of [['window', '5 h'], ['week', 'semana']])
    if (!rows.some((v) => v.key === key)) parts.push(`${label} não consultado`);
  const family = scope && id === 'agy' ? (model.startsWith('claude-') ? 'Claude e GPT no AGY · ' : 'Gemini no AGY · ') : '';
  return family + parts.join(' · ');
}
function currentSuggestion(form) {
  return strategy.propose({
    kind: form.kind === 'auto' ? strategy.classify(form.text) : form.kind,
    allowed: form.allowed,
    catalog: modelCatalog,
    status: quotaStatus,
    runs: project().runs,
    current: teamOf(),
    blocked: Object.fromEntries(
      agents.filter((a) => !agentOk(a.id)).map((a) => [a.id, blockedText(a.id)]),
    ),
    missing: agents.filter((a) => !a.exe).map((a) => a.id),
  });
}
function refreshAdvice() {
  // Uma leitura nova refaz a sugestão. A equipe escolhida só muda por pedido da pessoa.
  if (!mapState?.advice || !suggestionForm || mapState.id !== current) return;
  const fresh = currentSuggestion(suggestionForm);
  if (!fresh.error) mapState.advice = fresh;
}
function suggestionSheet() {
  if (!suggestionForm || suggestionForm.id !== current)
    suggestionForm = {
      id: current,
      text: '',
      kind: 'auto',
      cap: 8,
      allowed: agents.filter((a) => a.exe && agentOk(a.id)).map((a) => a.id),
    };
  const f = suggestionForm;
  const options = Object.entries(strategy.types)
    .map(([id, [label]]) => `<option value="${id}">${label}</option>`)
    .join('');
  const balances = agents
    .map((a) => {
      return `<label class="balance-choice"><input type="checkbox" data-allowed="${a.id}" ${f.allowed.includes(a.id) ? 'checked' : ''} ${a.exe && agentOk(a.id) ? '' : 'disabled'}>${logo(a.id)}<b>${familyName(a.id)}</b><small class="end">${!a.exe ? 'CLI ausente' : !agentOk(a.id) ? esc(blockedText(a.id)) : balanceText(a.id, a.id === 'agy' ? 'gemini-helium' : '')}</small></label>`;
    })
    .join('');
  modalBox(
    'suggest',
    'Sugerir equipe',
    `<p class="fine">${esc(project().name)} · Análise local por palavras-chave. O pedido fica na memória até o primeiro rascunho.</p>
 <label class="model-field">Qual é a tarefa?
 <textarea id="task-text" rows="3" maxlength="900" spellcheck="false" placeholder="Ex. Criar um filtro por período e testar os limites do mês."></textarea></label>
 <label class="model-field">Tipo de tarefa<select id="task-kind"><option value="auto">Detectar pelo pedido</option>${options}</select></label>
 <label class="model-field">Parar para eu conferir<select id="task-cap">${[
   [4, 'Depois de 4 tentativas'],
   [8, 'Depois de 8 tentativas'],
   [12, 'Depois de 12 tentativas'],
   ['', 'Sem teto'],
 ]
   .map(([n, label]) => `<option value="${n}">${label}</option>`)
   .join('')}</select></label>
 <div class="flex assist-heading"><b>IAs para a sugestão</b><button class="quiet end" data-action="suggest-quota">${icon('CircleDot')}Consultar cotas</button></div>
 <div id="eligible">${balances}</div>
 <p class="fine">As cotas mostram o saldo restante. Leituras com mais de 15 minutos ficam de fora. Sem leitura, o Órbita usa o tipo de tarefa e o histórico deste projeto.</p>
 <p id="suggest-error" class="warn" role="status"></p>
 <div class="ops flex"><button data-action="team">Voltar</button><button class="primary" id="suggest-preview">Ver sugestão ${icon('ArrowRight')}</button></div>`,
  );
  const task = $('#task-text'),
    kind = $('#task-kind'),
    cap = $('#task-cap'),
    preview = $('#suggest-preview');
  task.value = f.text;
  kind.value = f.kind;
  cap.value = f.cap ?? '';
  function update() {
    f.text = task.value;
    f.kind = kind.value;
    f.cap = cap.value ? Number(cap.value) : null;
    f.allowed = [...dialog.querySelectorAll('[data-allowed]:checked')].map(
      (n) => n.dataset.allowed,
    );
    preview.disabled = !f.allowed.length || !f.text.trim();
    $('#suggest-error').textContent = '';
  }
  task.oninput = kind.onchange = cap.onchange = update;
  for (const b of dialog.querySelectorAll('[data-allowed]')) b.onchange = update;
  update();
  task.focus();
  preview.onclick = () => {
    const result = currentSuggestion(f);
    if (result.error) {
      const reasons = Object.values(result.excluded).flat().map((x) => `${agent(x.id).name}: ${x.text}.`);
      $('#suggest-error').textContent = [result.error, ...new Set(reasons)].join(' ');
      return;
    }
    mapState = {
      id: current,
      // O perfil atual fica. Se um filtro o barra, a prévia parte da sugestão e diz o motivo.
      plan: clonePlan(result.issues.length ? result.plan : teamOf()),
      panel: 'preview',
      selected: '',
      star: false,
      advice: result,
    };
    renderMap();
  };
}
const taskCount = (n) => `${n} ${n === 1 ? 'tarefa' : 'tarefas'}`;
/// O que a comparação permite dizer. Sem base dos dois lados, é hipótese.
function versusNote(a) {
  const c = a.compare,
    keep = 'O perfil atual fica até você pedir a troca.';
  if (a.issues.length) {
    const why = a.issues.map((x) => `${agent(x.id).name}: ${x.text}.`);
    return `O perfil atual não pode ser usado agora. ${[...new Set(why)].join(' ')}`;
  }
  if (samePlan(a.plan, teamOf())) return 'A sugestão é igual ao perfil atual.';
  if (c.state === 'same') return `O executor é o mesmo. A sugestão muda outras etapas. ${keep}`;
  if (c.state === 'unpinned')
    return `É uma hipótese. O executor atual usa o padrão da CLI, sem modelo definido para comparar. ${keep}`;
  if (c.state === 'few')
    return `É uma hipótese. A comparação pede ${strategy.ENOUGH} tarefas testadas de cada lado. ${keep}`;
  const rate = (s) => `${s.group.ok} de ${s.n}`,
    now = rate(c.current),
    next = rate(c.suggested);
  const parts = [
    c.approval === 'tie'
      ? `Sem diferença clara: ${now} de primeira no perfil atual e ${next} na sugestão.`
      : c.approval === 'suggested'
        ? `A sugestão teve ${next} aprovadas de primeira, contra ${now} do perfil atual.`
        : `O perfil atual teve ${now} aprovadas de primeira, contra ${next} da sugestão.`,
  ];
  for (const [key, label] of [['time', 'Tempo'], ['tokens', 'Tokens']]) {
    if (c[key] === 'short') parts.push(`${label} sem medição suficiente.`);
    else if (c[key] !== 'tie')
      parts.push(`${label}: mediana menor ${c[key] === 'suggested' ? 'na sugestão' : 'no perfil atual'}.`);
  }
  return `${parts.join(' ')} ${keep}`;
}
function planDoubt(p) {
  const doubts = teamRoles.filter((r) => p[r]).map((r) => quotaDoubt(p, r));
  return [
    doubts.includes('desconhecida') && 'Há saldo não consultado.',
    doubts.includes('vencida') && 'Há leitura de saldo vencida.',
    doubts.includes('baixa') && 'Há uma cota abaixo de 20% na equipe.',
  ].filter(Boolean);
}
function recommendationPreview(p) {
  const a = mapState.advice,
    suggested = samePlan(p, a.plan),
    kept = samePlan(p, teamOf());
  const side = (title, s, on) =>
    `<div class="${on ? 'on' : ''}"><small>${title}</small><b>${logo(s.agent)}<span>${esc(choiceText(s.agent, s.choice))}</span></b><small>${s.n ? `${taskCount(s.n)} · ${s.group.ok} de primeira` : 'Sem tarefas comparáveis'}</small></div>`;
  const warnings = suggested ? a.warnings : planDoubt(p);
  return `<small>${kept ? 'PERFIL ATUAL' : suggested ? 'SUGESTÃO LOCAL' : 'EQUIPE AJUSTADA'}</small><h3>${strategy.types[a.kind][0]}</h3>
 <div class="versus">${side('Perfil atual', a.compare.current, kept)}${side('Sugestão', a.compare.suggested, suggested)}</div>
 <p class="versus-note">${esc(versusNote(a))}</p>
 <div class="versus-ops flex">${!suggested ? '<button class="secondary" data-action="use-advice">Usar a sugestão</button>' : ''}${!kept && !a.issues.length ? '<button class="secondary" data-action="keep-team">Voltar ao perfil atual</button>' : ''}<button class="quiet" data-action="why-advice">Ver por quê</button></div>
 ${warnings.length ? `<p class="fine warn">${esc(warnings.join(' '))}</p>` : ''}
 <p class="fine">Ajuste nos cartões. Iniciar zera o avanço do mapa. Nenhuma IA abre sozinha.</p>`;
}
/// Tokens de tentativas perdidas. O que não foi medido aparece como tal.
function lostText(m) {
  if (!m.n) return 'Nenhuma';
  if (!m.measured) return `${m.n} · sem medição`;
  return `${m.n} · ${limitedNumber(m.tokens)} tokens${m.partial ? '<small>medição parcial</small>' : ''}`;
}
const comboRows = [
  ['Tarefas comparáveis', (g) => g.n + (g.mixed ? `<small>${g.mixed} com troca de executor</small>` : '')],
  ['Aprovadas de primeira', (g) => `${g.ok} de ${g.n}`],
  ['Aproveitadas por inteiro', (g) => rated(g, g.use.used)],
  ['Aproveitadas em parte', (g) => rated(g, g.use.partial)],
  ['Descartadas', (g) => rated(g, lostText(g.discarded))],
  ['Uso sem avaliação', (g) => g.use.unknown],
  ['Mediana de tempo', (g) => middle(g.elapsed, g.n, elapsed)],
  ['Mediana de tokens', (g) => middle(g.totals, g.n, limitedNumber)],
  ['Ajustes por entrega', (g) => `${limitedNumber(g.adjusts / g.n)}<small>${g.adjusts} em ${taskCount(g.n)}</small>`],
];
const lostRows = [
  ['Tentativas travadas', (g) => lostText(g.blocked)],
  ['Tentativas interrompidas', (g) => lostText(g.interrupted)],
];
const rated = (g, value) =>
  g.use.used + g.use.partial + g.use.discarded ? value : 'Sem avaliação';
const middle = (values, n, show) =>
  values.length
    ? `${show(strategy.median(values))}<small>${values.length} de ${n} medidas</small>`
    : 'Sem medição';
/// Uma coluna por combinação. A janela da sugestão e o relatório usam esta mesma tabela.
function comboTable(columns, top = '') {
  const cells = (rows, empty) =>
    rows
      .map(
        ([label, show]) =>
          `<tr><th scope="row">${label}</th>${columns.map(({ group: g }) => `<td>${empty(g) ? '—' : show(g)}</td>`).join('')}</tr>`,
      )
      .join('');
  return `<table class="combos"><thead><tr><td></td>${columns.map((c) => `<th scope="col">${c.title}</th>`).join('')}</tr></thead><tbody>${top}${cells(comboRows, (g) => !g?.n)}${cells(lostRows, (g) => !g)}</tbody></table>`;
}
function comboTables(groups) {
  const out = [];
  for (let i = 0; i < groups.length; i += 3)
    out.push(
      comboTable(
        groups.slice(i, i + 3).map((group) => ({
          group,
          title: `${logo(group.agent)}${esc(choiceText(group.agent, group.choice))}`,
        })),
      ),
    );
  return out.join('');
}
function comparisonNotes(runs, kind) {
  const out = strategy.leftOut(runs, kind);
  const notes = [
    out.untested &&
      `${taskCount(out.untested)} sem teste registrado: fora da comparação, e não conta como economia.`,
    out.switched && `${taskCount(out.switched)} em que outro modelo respondeu: fora da comparação.`,
    out.unpinned && `${taskCount(out.unpinned)} com executor sem modelo definido: fora da comparação.`,
    'Mesmo projeto e mesmo tipo de tarefa, pelo primeiro executor que concluiu. Tempo e tokens somam todas as etapas das entregas aprovadas, com ajustes e espera.',
    'Tentativas travadas e interrompidas ficam com quem as fez, em qualquer papel. O descarte conta a tarefa inteira. Não some os dois. Tokens não representam preço nem cota.',
  ];
  return notes.filter(Boolean).map((s) => `<p class="fine">${s}</p>`).join('');
}
/// O detalhe da sugestão. Fica na janela do mapa para acompanhar uma leitura nova de cota.
function whySheet() {
  const a = mapState.advice,
    now = teamOf(),
    runs = project().runs || [],
    c = a.compare,
    scroll = dialog.querySelector('.why') ? dialog.scrollTop : 0;
  const pick = (p, r) => {
    const cfg = tuningFor(p, r);
    return p[r]
      ? `${logo(p[r])}${esc(choiceText(p[r], cfg))}<small>${esc(balanceText(p[r], cfg.model, true))}</small>`
      : 'Sem esta etapa';
  };
  const team = teamRoles
    .filter((r) => now[r] || a.plan[r])
    .map((r) => `<tr><th scope="row">${roles[r]}</th><td>${pick(now, r)}</td><td>${pick(a.plan, r)}</td></tr>`)
    .join('');
  const used = [c.current.group, c.suggested.group],
    others = strategy.stats(runs, a.kind).filter(
      (g) => !used.some((u) => u && u.agent === g.agent && sameTuning(u.choice, g.choice)),
    );
  const history = (best) =>
    !best.sample
      ? 'Sem histórico desta combinação aqui.'
      : `${best.sample.ok} de ${best.sample.n} aprovadas de primeira aqui. ${best.sample.n < strategy.ENOUGH ? 'É pouco para pesar.' : best.effect > 0 ? 'Pesou a favor.' : best.effect < 0 ? 'Pesou contra, e ainda assim ficou à frente.' : 'Não mudou a ordem.'}`;
  const choices = teamRoles
    .filter((r) => a.plan[r])
    .map(
      (r) => `<section><p><b>${roles[r]} · ${esc(choiceText(a.plan[r], a.plan.tuning[r]))}</b> ${r === 'build' ? history(a.explanations[r]) : ''}</p>
 <ul>${a.excluded[r]
   .map(
     (x) =>
       `<li><span>${logo(x.id)}${esc(choiceText(x.id, { model: x.model, effort: x.level }))}</span><span class="${x.out ? 'warn' : ''}"><b>${strategy.filters[x.filter]}</b> ${esc(x.text)}</span></li>`,
   )
   .join('')}</ul></section>`,
    )
    .join('');
  modalBox(
    'team',
    'Por que esta sugestão',
    `<div class="why"><p>${esc(versusNote(a))}</p>
 ${comboTable([{ title: 'Perfil atual', group: c.current.group }, { title: 'Sugestão', group: c.suggested.group }], team)}
 ${comparisonNotes(runs, a.kind)}
 ${others.length ? `<h3>Outras combinações neste tipo de tarefa</h3>${comboTables(others)}` : ''}
 <h3>Como cada escolha foi feita</h3>
 <p class="fine">Tipo: ${strategy.types[a.kind][0]}. Filtros, nesta ordem: ${Object.values(strategy.filters).join(' → ')}. Os três primeiros tiram a opção, em amarelo. Os outros só ordenam. O percentual de cada conta tem medida própria e nunca é somado.</p>
 ${choices}</div>
 <div class="ops flex"><button class="primary" data-action="review-advice">Voltar à sugestão</button></div>`,
  );
  dialog.scrollTop = scroll;
}
function lostAttempt(p = project()) {
  const r = currentRun(p);
  if (!r?.live) return false;
  const session = liveSession(p.id, r);
  return !session || session.done;
}
function recoverStage() {
  if (!lostAttempt()) return;
  const p = project(),
    run = currentRun(),
    role = p.team.stage,
    id = p.team[role];
  const picker = id === 'claude' || id === 'codex';
  modalBox(
    'recover',
    'Recuperar etapa',
    `
    <div class="agent-result flex">${logo(id)}<b>${roles[role]}</b> · ${agent(id).name} · ${esc(choiceText(id, tuningFor(p.team, role)))}</div>
    <p class="chat-path">${esc(p.path)}<br>Tentativa iniciada em ${new Date(run.live).toLocaleString('pt-BR')}</p>
    <p>O terminal fechou antes do registro do resultado. A tarefa continua nesta etapa. Confira o que ficou salvo antes de repetir o trabalho.</p>
    ${
      picker
        ? `<button id="recover-history" class="secondary" ${busy || !agent(id)?.exe || !agentOk(id) || list().length >= 4 ? 'disabled' : ''}>${icon('RotateCw')}Escolher conversa no ${agent(id).name}</button>
    <p class="fine">Abre o histórico da CLI em revisão, sem vincular uma conversa nem enviar o pedido.${shield ? ' A conversa escolhida abre como cópia.' : ''} Se houver memória integrada, ela pode agir ao iniciar. Depois, volte ao mapa.</p>`
        : '<p class="fine">Confira o histórico no Antigravity. A conversa anterior não foi identificada com segurança.</p>'
    }
    <div class="line"></div>
    <p class="fine">Se não tiver um resultado, marque a interrupção. O consumo ficará desconhecido e você poderá repetir a etapa.</p>
    <div class="ops flex"><button id="mark-interrupted">Marcar interrupção</button><button class="primary" data-action="measure">Registrar resultado</button></div>`,
  );
  $('#mark-interrupted').onclick = () => {
    if (currentRun() === run && lostAttempt()) runAction('interrupt');
  };
  if (picker)
    $('#recover-history').onclick = () => {
      if (busy || currentRun() !== run || !lostAttempt() || list().length >= 4) return;
      busy = true;
      edit = false;
      dismiss();
      launch(p.id, id, { picker: true, edit: false });
    };
}
const heldRun = (run) => !!run?.cap && run.steps.length >= run.cap;
/// Por que o saldo não garante outra rodada. Vazio quando a leitura é recente e sobra.
function quotaDoubt(p, r) {
  const id = p[r],
    rows = availableRows(id, tuningFor(p, r).model),
    time = quotaStatus.get(id)?.time;
  if (rows.length) return Math.min(...rows.map((v) => v.left)) < 20 ? 'baixa' : '';
  return time && Date.now() - time.getTime() > 15 * 60 * 1000 ? 'vencida' : 'desconhecida';
}
/// A primeira tentativa de uma etapa segue direto. Repetir é que pede a pausa.
function quotaPause(p, r, run = currentRun()) {
  const again = run?.steps.some((s) => s.role === r);
  return again ? quotaDoubt(p, r) : '';
}
function heldStage(run, r, steps) {
  return `<small>ETAPA ${steps.indexOf(r) + 1} DE ${steps.length} · ASSISTIDA</small><h3>Teto de ${run.cap} tentativas</h3>
 <p>Pausa para você conferir. Veja o que já foi feito antes de gastar mais uso.</p>
 <button class="primary" data-action="extend-run">Liberar mais 2 tentativas</button>
 <button class="quiet" data-action="run-history">Ver relatório</button>
 <p class="fine">Liberar não abre sessão. Os terminais abertos e os arquivos ficam como estão.</p>
 <button class="quiet" data-action="quit-run">Encerrar sem aprovar</button>`;
}
function assistedStage(run, t, p, steps) {
  const r = t.stage,
    linked = teamSession(r);
  if (r !== 'decision' && !run.live && heldRun(run)) return heldStage(run, r, steps);
  // Repetir a etapa numa sessão já aberta também gasta cota.
  const ask = linked && !run.live && quotaPause(p, r);
  const interrupted = lostAttempt() && r !== 'decision';
  const button =
    r === 'decision'
      ? `<button class="primary" data-action="test-check">Registrar teste</button>
 <button class="quiet" data-action="changes">${icon('GitCompare')}Ver mudanças</button>`
      : `<button class="primary" data-action="${interrupted ? 'recover' : linked && !ask ? 'bind' : 'launch-dialog'}" data-id="${linked?.sid || 0}" data-role="${r}">${logo(p[r])}${interrupted ? 'Recuperar etapa' : linked ? (run.live ? 'Voltar à sessão' : 'Vincular sessão') : 'Abrir etapa'}</button>
 <button class="quiet" data-action="brief" data-role="${r}">${icon('FilePenLine')}Preparar pedido</button>
 ${r === 'review' ? `<button class="quiet" data-action="changes">${icon('GitCompare')}Ver mudanças</button>` : ''}
 <div class="line"></div><button class="secondary" data-action="measure" ${run.live ? '' : 'disabled'}>Registrar resultado ${icon('ArrowRight')}</button>`;
  return `<small>ETAPA ${steps.indexOf(r) + 1} DE ${steps.length} · ASSISTIDA</small><h3>${roles[r]}</h3>
 <p>${stageDescriptions[r]}</p>${briefs[r] ? quotaLine(p, r) : ''}${button}
 <p class="fine">${r === 'decision' ? 'Informe o que passou e o que falhou. A decisão final é sua.' : interrupted ? 'O terminal fechou. Confira o resultado ou registre a interrupção.' : run.live ? 'A etapa está vinculada. Registre o resultado quando terminar.' : 'Abra ou vincule uma sessão para começar a medir esta etapa.'}${run.cap ? ` ${run.steps.length} de ${run.cap} tentativas registradas.` : ''}</p>
 <button class="quiet" data-action="quit-run">Encerrar sem aprovar</button>`;
}
function syncDrafts() {
  if (modal === 'history' && $('#pick-run')) {
    const runs = project()?.runs || [];
    const shown = runs[+$('#pick-run').value];
    checkVersion(shown);
    if (shown?.end && $('#run-useful')) {
      $('#run-useful').value = shown.useful || '';
      $('.run-learn').outerHTML = assessment(shown, runs);
    }
  }
  for (const [id, draft] of firstDrafts) {
    const r = currentRun(project(id));
    if (!r || r.start !== draft.start || r.steps.length) firstDrafts.delete(id);
  }
  if (suggestionForm?.waiting && current === suggestionForm.id && currentRun()) {
    firstDrafts.set(current, { text: suggestionForm.text.trim(), start: currentRun().start });
    suggestionForm = null;
  }
}
function roleRequest(t) {
  const first = firstDrafts.get(t.id);
  const task = first && project(t.id).team.stage === t.role ? first.text : '';
  if (task) firstDrafts.delete(t.id);
  return (
    briefs[t.role] +
    ' Limite o retorno a resultado, evidências e pendências. ' +
    (task || 'Tarefa a definir.')
  );
}
function linkRun(t, role, fresh = false) {
  const p = project(t.id),
    r = currentRun(p);
  if (!r || r.live || p.team.stage !== role || !role) return;
  markEvidence(t, r, fresh);
  runSessions.set(t.id, { start: r.start, index: r.steps.length, sid: t.sid });
  send('team', t.id, 'attach', { run: r.start, role, sid: t.sid });
}
function runAction(op, extra = {}) {
  const r = currentRun();
  if (!r) return;
  send('team', current, op, { run: r.start, index: r.steps.length + r.checks.length, ...extra });
}
function numericInput(id, label, placeholder, max = 1000000) {
  return `<label class="model-field">${label}<input id="${id}" type="number" inputmode="numeric" min="0" max="${max}" step="1" placeholder="${placeholder}"></label>`;
}
function readCount(el, optional = false) {
  if (el.validity.badInput || !el.validity.valid) return undefined;
  if (!el.value) return optional ? null : undefined;
  return /^\d+$/.test(el.value) ? Number(el.value) : undefined;
}
/// O que se sabe da origem de um número. O que a CLI não gravou aparece como desconhecido.
function provenance(id, e) {
  if (!e) return '';
  const n = e.responses,
    helpers = e.subagents || 0;
  return [
    `${agent(id).name} ${e.cli || '· versão desconhecida'}`,
    `${n} ${n === 1 ? 'resposta' : 'respostas'}` +
      (helpers ? ` + ${helpers} ${helpers === 1 ? 'subagente' : 'subagentes'}` : ''),
    e.models.join(' → ') || 'modelo não informado',
  ].join(' · ');
}
function provenanceWarnings(e) {
  return [
    e?.partial && 'A medição é parcial. O total real pode ser maior.',
    e?.models.length > 1 && 'O modelo mudou durante a etapa.',
  ].filter(Boolean);
}
function measureStage() {
  const run = currentRun(),
    team = teamOf(),
    r = team.stage;
  if (!run?.live || !briefs[r]) return;
  const term = liveSession(current, run);
  modalBox(
    'measure',
    'Resultado da etapa',
    `
 <div class="agent-result flex">${logo(team[r])}<b>${roles[r]}</b><span>${esc(choiceText(team[r], tuningFor(team, r)))}</span></div>
 <div class="flex assist-heading"><b>Consumo desta tentativa</b><button class="quiet end" id="read-again">${icon('RotateCw')}Atualizar</button></div>
 <div class="meter-box" id="token-status" role="status"></div>
 ${numericInput('run-tokens', 'Total de tokens · editável', 'Sem medição', 1000000000)}
 ${term ? '<button class="quiet" id="read-selection">Usar número selecionado no terminal</button>' : ''}
 <p class="fine">Entrada inclui cache. O total mede a sessão vinculada durante a etapa. Não representa preço nem saldo da conta.</p>
 <p>Se a etapa travou, registre a tentativa. O mapa permanece aqui para ajustar e tentar de novo.</p>
 <div class="ops flex"><button data-action="team">Voltar</button><button id="run-blocked">Travou</button><button id="run-next" class="primary">Concluir etapa</button></div>`,
  );
  const tokens = $('#run-tokens'),
    status = $('#token-status'),
    refresh = $('#read-again');
  let ticket = null,
    waiting = false;
  const check = () => {
    refresh.disabled = waiting;
    $('#run-next').disabled = $('#run-blocked').disabled =
      waiting || readCount(tokens, true) === undefined;
  };
  tokens.oninput = () => {
    tokens.oncount = null;
    ticket = null;
    waiting = false;
    status.textContent = tokens.value
      ? 'Valor manual · substitui a leitura da CLI.'
      : 'Sem medição · você pode continuar.';
    check();
  };
  function read() {
    const request = ++readSequence;
    waiting = true;
    ticket = null;
    tokens.value = '';
    check();
    status.textContent = 'Consultando o registro local da sessão…';
    tokens.oncount = (m) => {
      if (m.request !== request || m.id !== current) return;
      tokens.oncount = null;
      waiting = false;
      const v = m.counts;
      if (v) {
        ticket = m.ticket;
        tokens.value = v.input + v.output;
        status.innerHTML = `<b>${icon('Check')}Leitura automática · ${agent(team[r]).name}</b><span>${limitedNumber(v.input)} de entrada + ${limitedNumber(v.output)} de saída</span><small>${limitedNumber(v.cached)} de cache já incluídos</small>${m.evidence ? `<small>${esc(provenance(team[r], m.evidence))}</small>` : ''}${provenanceWarnings(
          m.evidence,
        )
          .map((s) => `<small class="warn">${s}</small>`)
          .join('')}`;
      } else
        status.textContent =
          'Sem leitura confiável. Se a resposta terminou agora, clique em Atualizar. Pode concluir sem preencher.';
      check();
    };
    if (term?.metering && term.agent === 'codex') codexFooter(term);
    send('count_tokens', current, '', { run: run.start, live: run.live, request });
    setTimeout(() => tokens.oncount?.({ id: current, request }), 6000);
  }
  refresh.onclick = read;
  read();
  if (term)
    $('#read-selection').onclick = () => {
      const n = term.term.getSelection().trim();
      if (!/^\d{1,10}$/.test(n) || Number(n) > 1000000000) {
        tokens.placeholder = 'Selecione só os dígitos do total';
        tokens.focus();
        return;
      }
      tokens.value = n;
      tokens.oninput();
    };
  const finish = (action) => {
    if (waiting) return;
    waiting = true;
    check();
    runAction(action, { tokens: readCount(tokens, true), ticket });
  };
  $('#run-next').onclick = () => finish('record');
  $('#run-blocked').onclick = () => finish('blocked');
}
function receiveCount(m) {
  if (modal === 'measure') $('#run-tokens')?.oncount?.(m);
}
function testCheck() {
  const results = seenResults();
  modalBox(
    'check',
    'Como foi o teste?',
    `
 <p>Registre a bateria que você conferiu nesta rodada. A recomendação de equipe nunca aprova uma entrega.</p>
 <div class="check-counts">${numericInput('run-passed', 'Passaram', 'Ex. 8')}${numericInput('run-failed', 'Falharam', 'Ex. 0')}</div>
 ${seenChoice(results)}
 <label class="choice"><input type="checkbox" id="run-confirm">Conferi os resultados e aprovo esta entrega.</label>
 <p class="fine" id="test-detail"></p>
 <div class="ops flex"><button data-action="team">Voltar</button><button id="run-adjust">Pedir ajuste</button><button class="primary" id="run-approve">Aprovar entrega</button></div>`,
  );
  const passed = $('#run-passed'),
    failed = $('#run-failed'),
    confirmed = $('#run-confirm');
  const picked = () => {
    const value = dialog.querySelector('[name=seen]:checked')?.value;
    return value ? results[value] : null;
  };
  function update() {
    const a = readCount(passed),
      b = readCount(failed),
      seen = picked(),
      ok = a > 0 && b === 0 && !seen?.failed;
    confirmed.disabled = !ok;
    if (!ok) confirmed.checked = false;
    $('#run-approve').disabled = !confirmed.checked;
    $('#run-adjust').disabled = a === undefined || b === undefined;
    $('#test-detail').textContent =
      (a !== undefined && b !== undefined && differs({ passed: a, failed: b }, seen)
        ? 'O informado e o visto no terminal não batem. '
        : '') +
      (b > 0 || seen?.failed
        ? 'Há falhas. Peça um ajuste e repita os testes.'
        : ok
          ? 'A aprovação encerra a tarefa e preserva as tentativas.'
          : 'A aprovação exige pelo menos um teste aprovado e nenhuma falha.');
  }
  function verdict(approved) {
    const seen = picked();
    runAction('verdict', {
      seen: seen && { agent: seen.agent, passed: seen.passed, failed: seen.failed },
      approved,
      confirmed: confirmed.checked,
      passed: readCount(passed),
      failed: readCount(failed),
    });
  }
  const manual = new Set();
  passed.oninput = failed.oninput = (e) => {
    if (e.target.value || e.target.validity.badInput) manual.add(e.target);
    else manual.delete(e.target);
    confirmed.checked = false;
    update();
  };
  confirmed.onchange = update;
  for (const option of dialog.querySelectorAll('[name=seen]'))
    option.onchange = () => {
      const seen = picked();
      confirmed.checked = false;
      if (!manual.has(passed)) passed.value = seen?.passed ?? '';
      if (!manual.has(failed)) failed.value = seen?.failed ?? '';
      update();
    };
  $('#run-approve').onclick = () => verdict(true);
  $('#run-adjust').onclick = () => verdict(false);
  update();
  passed.focus();
}
function elapsed(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  return s < 60
    ? s + ' s'
    : s < 3600
      ? Math.floor(s / 60) + ' min ' + (s % 60) + ' s'
      : Math.floor(s / 3600) + ' h ' + Math.floor((s / 60) % 60) + ' min';
}
function resultFor(r) {
  return !r.end ? 'Em andamento' : r.approved ? 'Aprovada' : 'Interrompida';
}
function assessment(run, runs) {
  const parts = [];
  const attempts = run.steps.filter((s) => s.blocked).length;
  const failed = run.checks.filter((c) => !c.approved).length;
  if (attempts)
    parts.push(
      `${attempts} ${attempts === 1 ? 'tentativa bloqueada' : 'tentativas bloqueadas'}. Confira permissões e dependências antes de gastar mais esforço.`,
    );
  if (failed)
    parts.push(
      run.checks.some((c) => c.failed > 0)
        ? 'Houve retrabalho. Inclua o teste que falhou e o resultado esperado no próximo pedido ao executor.'
        : 'Houve ajuste sem falha registrada. Confira se o pedido inicial deixava claro como validar a entrega.',
    );
  const use = strategy.deliveryUse(runs, run.kind);
  if (use.used + use.partial + use.discarded + use.unknown) {
    const cost = use.discarded
      ? ' · Tokens em descartes ' +
        (use.measured
          ? limitedNumber(use.tokens) + (use.incomplete ? ' (parcial)' : '')
          : 'indisponíveis')
      : '';
    parts.push(
      `Uso das entregas · Aproveitado ${use.used} · Em parte ${use.partial} · Descartado ${use.discarded} · Sem avaliação ${use.unknown}${cost}`,
    );
  }
  const groups = strategy.stats(runs, run.kind),
    compared = groups.filter((g) => g.n);
  for (const g of compared.slice(0, 4)) {
    const effect = strategy.insight(g);
    const reason =
      g.n < strategy.ENOUGH
        ? `Faltam ${strategy.ENOUGH - g.n} para influenciar sugestões.`
        : effect < 0
          ? 'Vale testar outro executor ou esforço.'
          : effect > 0
            ? 'Preferência leve nas próximas sugestões.'
            : 'Sem mudança de preferência.';
    parts.push(
      `${agent(g.agent).name} · ${choiceText(g.agent, g.choice)} · ${g.ok}/${g.n} de primeira. ${reason}`,
    );
  }
  if (!compared.length)
    parts.push(
      'Ainda não há entregas comparáveis. Uma tarefa encerrada sem registrar teste fica fora da comparação.',
    );
  return `<section class="run-learn"><b>Como melhorar · ${strategy.types[run.kind][0]}</b>${parts.map((s) => `<p>${esc(s)}</p>`).join('')}<p class="fine">Mesmo projeto e tipo de tarefa, por executor inicial. A partir de 3 tarefas testadas, a taxa de aprovação inicial pode influenciar a sugestão.</p>
  ${groups.length ? `<details><summary>Comparar por IA, modelo e esforço</summary>${comboTables(groups)}${comparisonNotes(runs, run.kind)}</details>` : ''}</section>`;
}
function runReport(index) {
  const runs = project().runs || [],
    i = index ?? runs.length - 1,
    r = runs[i];
  const top = `<p class="fine">${esc(project().name)} · Últimas 30 tarefas assistidas deste projeto</p>`;
  if (!r) {
    modalBox(
      'history',
      'Relatório de execução',
      top +
        `<p>Use Sugerir equipe e inicie a tarefa para registrar as etapas. O histórico guarda contagens e modelos, sem o texto da tarefa.</p><div class="ops flex"><button data-action="team">Voltar ao mapa</button><button class="primary" data-action="suggest">Sugerir equipe</button></div>`,
    );
    return;
  }
  const total = strategy.meter(r.steps);
  const fmt = (date) =>
    new Date(date).toLocaleString('pt-BR', {
      day: '2-digit',
      month: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  const options = runs
    .map(
      (x, n) =>
        `<option value="${n}" ${n === i ? 'selected' : ''}>${fmt(x.start)} · ${strategy.types[x.kind][0]} · ${resultFor(x)}</option>`,
    )
    .reverse()
    .join('');
  const stat = (name, value) => `<div><small>${name}</small><b>${value}</b></div>`;
  const rows = r.steps
    .map(
      (s, n) =>
        `<tr><td>${n + 1} · ${roles[s.role]}${s.interrupted ? '<small class="warn">Interrompida</small>' : s.blocked ? '<small class="warn">Bloqueada</small>' : ''}</td><td><div class="flex">${logo(s.agent)}<span>${agent(s.agent).name}<small>${esc(choiceText(s.agent, s.choice))}</small></span></div></td><td>${s.interrupted ? '—' : elapsed(s.end - s.start)}</td><td>${s.tokens === null ? '—' : limitedNumber(s.tokens)}${s.measured ? `<small class="auto-count" title="Entrada ${limitedNumber(s.measured.input)} · Saída ${limitedNumber(s.measured.output)} · Cache incluído ${limitedNumber(s.measured.cached)}${s.evidence ? '\n' + esc([provenance(s.agent, s.evidence), ...provenanceWarnings(s.evidence)].join('\n')) : ''}">CLI · auto</small>${s.evidence?.partial ? '<small class="warn">medição parcial</small>' : ''}${s.evidence?.models.length > 1 ? '<small class="warn">modelo mudou</small>' : ''}` : s.tokens !== null ? '<small>Manual</small>' : ''}</td></tr>`,
    )
    .join('');
  const useful = Object.entries({
    '': 'Ainda não sei',
    used: 'Aproveitado',
    partial: 'Em parte',
    discarded: 'Descartado',
  })
    .map(
      ([k, v]) => `<option value="${k}" ${k === (r.useful || '') ? 'selected' : ''}>${v}</option>`,
    )
    .join('');
  // Só o último teste fala do código de hoje.
  const freshness = (c, n) =>
    n !== r.checks.length - 1
      ? ''
      : `<p class="fine" id="tested-version" data-project="${current}" data-run="${esc(r.start)}" data-at="${esc(c.at)}">${c.version ? 'Conferindo a pasta…' : versionText.unknown}</p>`;
  const checks = r.checks
    .map((c, n) => `<div class="proof">${proofRow(c, n)}${freshness(c, n)}</div>`)
    .join('');
  modalBox(
    'history',
    'Relatório de execução',
    `${top}
 <select aria-label="Tarefa" id="pick-run">${options}</select>
 ${r.end ? `<label class="run-useful">O que aconteceu com a entrega<select id="run-useful">${useful}</select></label>` : ''}
 <div class="run-stats">${stat('Tempo total', elapsed((r.end || Date.now()) - r.start))}${stat('Tentativas', r.steps.length)}${stat('Ajustes', r.checks.filter((c) => !c.approved).length)}${stat(total.partial ? 'Tokens · parcial' : 'Tokens', total.measured ? limitedNumber(total.tokens) : '—')}</div>
 ${rows ? `<table class="run-rows"><thead><tr><th>Etapa</th><th>IA e modelo pedido</th><th>Tempo</th><th>Tokens</th></tr></thead><tbody>${rows}</tbody></table>` : ''}
 ${!r.end ? `<p class="fine">Agora · ${roles[teamOf().stage]} ${lostAttempt() ? '· sessão encerrada' : r.live ? '· sessão vinculada' : ''}</p>` : ''}
 <p class="fine">Medição em ${total.measured} de ${total.n} tentativas. “—” indica uso desconhecido. Os tempos incluem esperas.</p>
 ${
   total.measured
     ? `<div class="totals-by-agent">${agents
         .map((a) => {
           const m = strategy.meter(r.steps.filter((s) => s.agent === a.id));
           return m.n
             ? `<div>${logo(a.id)}${a.name}<b>${m.measured ? limitedNumber(m.tokens) : '—'}</b>${m.partial ? '<small>parcial</small>' : ''}</div>`
             : '';
         })
         .join('')}</div>`
     : ''
 }
 <div class="run-checks">${checks || 'Nenhum teste registrado.'}</div>${assessment(r, runs)}
 <div class="ops flex">${runs.some((x) => x.end) ? '<button class="quiet" data-action="forget-runs">Limpar histórico</button>' : ''}<button class="secondary end" data-action="team">Voltar ao mapa</button></div>`,
  );
  $('#pick-run').onchange = (e) => runReport(+e.target.value);
  if (r.end)
    $('#run-useful').onchange = (e) =>
      send('team', current, 'useful', { run: r.start, useful: e.target.value || null });
  checkVersion(r);
}
let versionRequest = 0;
function checkVersion(run) {
  const note = $('#tested-version');
  const check = run?.checks.at(-1);
  if (
    !note || note.dataset.request || !check?.version ||
    +note.dataset.project !== current ||
    +note.dataset.run !== run.start ||
    +note.dataset.at !== check.at
  ) return;
  const request = ++versionRequest;
  note.dataset.request = request;
  note.dataset.version = check.version;
  note.textContent = 'Conferindo a pasta…';
  send('version', current, '', { request, run: run.start, at: check.at });
}
const versionText = {
  same: 'Sem mudanças detectadas desde o registro do veredito.',
  changed: 'A pasta difere da referência salva com o veredito. Teste de novo antes de confiar.',
  unknown: 'Sem como conferir se algo mudou desde o registro do veredito.',
};
function receiveVersion(m) {
  const note = $('#tested-version'),
    tested = note?.dataset.version;
  if (
    modal !== 'history' || !tested || m.id !== current ||
    m.id !== +note.dataset.project || m.run !== +note.dataset.run ||
    m.at !== +note.dataset.at || m.request !== +note.dataset.request ||
    note.dataset.done
  ) return;
  note.dataset.done = '1';
  const state = !m.value ? 'unknown' : m.value === tested ? 'same' : 'changed';
  note.textContent = versionText[state];
  if (state !== 'unknown')
    note.textContent +=
      ' A comparação usa nomes, tamanhos e datas, ignora algumas pastas e não verifica o conteúdo.';
  if (state === 'changed' && m.files?.length) {
    const files = m.files.slice(0, 5).map((name) => name.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ''));
    note.textContent += ' Arquivos recentes · ' + files.join(' · ') +
      '. A lista usa a data de modificação e pode deixar mudanças de fora.';
  }
  note.classList.toggle('warn', state === 'changed');
  if (state === 'changed') note.previousElementSibling.querySelector('strong').className = 'warn';
}
const assistActions = {
  'extend-run': (_, b) => {
    b.disabled = true;
    runAction('extend', { cap: currentRun().cap });
  },
  recover: recoverStage,
  suggest: () => suggestionSheet(),
  'suggest-quota': () => {
    returnToMap = 'suggest';
    quotaDialog();
    meterActions['fetch-quota']();
  },
  'why-advice': () => {
    mapState.panel = 'why';
    renderMap();
  },
  'use-advice': () => {
    mapState.plan = clonePlan(mapState.advice.plan);
    renderMap();
  },
  'keep-team': () => {
    mapState.plan = clonePlan(teamOf());
    renderMap();
  },
  'review-advice': () => {
    mapState.panel = 'preview';
    renderMap();
  },
  'run-history': () => runReport(),
  measure: measureStage,
  'test-check': testCheck,
  'quit-run': () =>
    modalBox(
      'cancel-run',
      'Encerrar sem aprovar?',
      `<p>As tentativas ficam no relatório. O mapa volta ao início e os terminais permanecem abertos.</p><div class="ops flex"><button data-action="team">Voltar</button><button class="secondary" data-action="confirm-quit">Encerrar sem aprovar</button></div>`,
    ),
  'confirm-quit': () => runAction('abandon'),
  'forget-runs': () =>
    modalBox(
      'forget-runs',
      'Limpar o histórico deste projeto?',
      `<p>Apaga as tarefas encerradas e remove a influência delas nas sugestões deste projeto. A tarefa em andamento fica preservada.</p><div class="ops flex"><button data-action="run-history">Cancelar</button><button class="secondary" data-action="confirm-forget">Limpar histórico</button></div>`,
    ),
  'confirm-forget': () => send('team', current, 'clear-runs'),
};
