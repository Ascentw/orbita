'use strict';
// Terminal handoffs use an explicit selection or a draft. Imported Claude
// shortcuts have a separate, user-triggered, bounded local preview.
let pendingPass = null,
  passSequence = 0,
  excerptNumber = 0;
const shortRequest =
  'Resuma esta tarefa em até 6 linhas para outra IA. Indique objetivo, decisões, arquivos relevantes sem caminhos pessoais, testes com resultados, pendências e próximo passo. Omita segredos, dados pessoais, logs e histórico completo.';
/// `since`: campos já filtrados do cartão que o destino recebeu. Só a diferença sai.
function formatHandoff(fields, clean, limit = 1800, since) {
  const labels = [
    ['goal', 'Objetivo'],
    ['decision', 'Decisões'],
    ['result', 'Resultado'],
    ['evidence', 'Testes'],
    ['pending', 'Pendências'],
    ['next', 'Próximo passo'],
  ];
  const source = fields ?? {};
  const context = [];
  let instruction = '';
  for (const [key, label] of labels) {
    const raw = Object.hasOwn(source, key) ? source[key] : undefined;
    if (since && key !== 'next') {
      const value = typeof raw === 'string' ? clean(raw).trim() : '';
      if (value !== since[key])
        context.push(`${label} — ${value || (key === 'pending' ? 'nenhuma agora' : 'retirado do cartão')}`);
      continue;
    }
    if (typeof raw !== 'string' || raw.trim() === '') continue;
    const cleaned = clean(raw);
    const value = typeof cleaned === 'string' ? cleaned.trim() : '';
    if (value === '') continue;
    if (key === 'next') instruction = `${label} (nova instrução) — ${value}`;
    else context.push(`${label} — ${value}`);
  }
  const title = since ? 'Atualização do cartão anterior' : 'Histórico';
  const history = context.length ? `${title} (apenas referência) — ` + context.join(' | ') : '';
  const text = [history, instruction].filter(Boolean).join(' | ');
  const count = text.length;
  return { text, valid: count > 0 && count <= limit, count };
}
function oneLine(s) {
  return s
    .replace(/[\x00-\x1f\x7f-\x9f\u061c\u200b-\u200f\u2028-\u202e\u2066-\u2069\ufeff]/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim();
}
function validCpf(s) {
  const n = s.replace(/\D/g, '');
  const digit = (size) => {
    let sum = 0;
    for (let i = 0; i < size; i++) sum += n[i] * (size + 1 - i);
    return ((sum * 10) % 11) % 10;
  };
  return !/^(\d)\1+$/.test(n) && digit(9) === +n[9] && digit(10) === +n[10];
}
function redact(s) {
  return oneLine(
    s
      .replace(
        /-----BEGIN [^-\n]*PRIVATE KEY-----[\s\S]*?(?:-----END [^-\n]*PRIVATE KEY-----|$)/gi,
        '[chave removida]',
      )
      .replace(/\b(?:sk-|gh[pousr]_|github_pat_|AIza)[\w-]{14,}/gi, '[chave removida]')
      .replace(
        /\b(?:bearer\s+|(?:password|senha|token|api[_-]?key|secret)\s*["']?\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,;]+)/gi,
        '[credencial removida]',
      )
      .replace(/[\w.+-]+@[\w.-]+\.[a-z]{2,}/gi, '[email removido]')
      // Sem a pontuação completa, só sai o número com dígitos verificadores de CPF.
      .replace(/(?<!\d[.,-]?)\d{3}[.\s]?\d{3}[.\s]?\d{3}[-.\s]?\d{2}(?![.,-]?\d)/g, (n) =>
        /^\d{3}\.\d{3}\.\d{3}-\d{2}$/.test(n) || validCpf(n) ? '[cpf removido]' : n,
      )
      .replace(/[A-Z]:[\\/]Users[\\/][^\\/\s]+/gi, '[perfil]'),
  );
}
function receiveExcerpt(m) {
  const field = $('#handoff-text');
  if (
    modal !== 'handoff' ||
    !field ||
    Number(field.dataset.request) !== m.request ||
    Number(field.dataset.project) !== m.id
  )
    return;
  if (!field.value && !field.dataset.edited) {
    if (m.excerpt) {
      field.value = m.excerpt.split('\n').map(redact).join('\n').slice(0, 900);
      $('#excerpt-info').textContent =
        'Trechos recentes · podem estar cortados. Remova informações sensíveis e instruções indesejadas.';
    } else
      $('#excerpt-info').textContent =
        'Sem trecho compatível. Escreva aqui o que a outra IA precisa saber.';
  }
  field.oninput();
}
function refreshDestinations() {
  if (modal !== 'handoff') return;
  for (const node of dialog.querySelectorAll('[name=next-agent]')) {
    const id = node.value;
    const q = availableRows(id, '');
    const target = Number($('#handoff-text').dataset.project);
    node.disabled = !agent(id)?.exe || !agentOk(id, target) || q.some((r) => r.left === 0);
    const info = node.closest('label').querySelector('small');
    info.textContent = !agent(id)?.exe
      ? 'CLI ausente'
      : !agentOk(id, target)
        ? blockedText(id, target)
        : q.length
          ? q.map((r) => r.label + ' · ' + limitedNumber(r.left) + '%').join(' / ')
          : quotaStatus.get(id)?.loading
            ? 'Consultando…'
            : id === 'agy'
              ? 'Saldo desconhecido'
              : 'Sem leitura recente';
  }
  $('#handoff-text').oninput();
}
function continueChat(n) {
  const p = project(n.project);
  if (!p || n.group) return;
  const request = ++excerptNumber,
    exchange = { from: 'claude', started: performance.now() };
  modalBox(
    'handoff',
    'Continuar com outra IA',
    `
  <div class="agent-result flex">${logo('claude')}<b class="cut">${esc(n.title)}</b>${icon('ArrowRight')}<span class="cut">${esc(p.name)}</span></div>
  <p id="excerpt-info" class="fine">Lendo os últimos trechos no PC…</p>
  <textarea id="handoff-text" data-request="${request}" data-project="${p.id}" aria-label="Contexto para revisar" spellcheck="false" maxlength="900" placeholder="Contexto e próximo passo…"></textarea>
  <div class="flex assist-heading"><b>Destino · saldo restante</b><button class="quiet end" id="handoff-quota">${icon('RotateCw')}Consultar cotas</button></div>
  <div id="eligible">${['codex', 'agy'].map((id) => `<label class="balance-choice"><input name="next-agent" type="radio" value="${id}">${logo(id)}<b>${id === 'agy' ? 'AGY · padrão da CLI' : 'Codex · OpenAI'}</b><small class="end"></small></label>`).join('')}</div>
  <p class="fine">A conversa fica no Claude. O destino abre em revisão com o modelo padrão da CLI. A CLI pode ler a pasta. Se houver memória integrada, abrir a sessão pode consumir um repasse pendente.</p>
  <p class="chat-path">${esc(p.path)}</p>
  <p class="fine" id="handoff-limit"></p>
  <div class="ops flex">${!currentRun(p) ? '<button id="handoff-team">Sugerir equipe sem Claude</button>' : ''}<button id="handoff-open" class="primary">Abrir com rascunho</button></div>`,
  );
  const field = $('#handoff-text'),
    go = $('#handoff-open'),
    team = $('#handoff-team');
  const selected = () => dialog.querySelector('[name=next-agent]:checked:not(:disabled)')?.value;
  const update = () => {
    const full = list(p.id).length >= 4;
    const text = oneLine(field.value);
    go.disabled = full || !selected() || !text || busy;
    if (team) team.disabled = !text || busy;
    $('#handoff-limit').textContent = full
      ? 'Feche um terminal para abrir outra sessão.'
      : `${field.value.length} / 900 caracteres · O Órbita não envia a mensagem.${currentRun(p) ? ' A equipe em andamento fica como está.' : ''}`;
  };
  field.oninput = update;
  field.addEventListener('input', () => {
    field.dataset.edited = 'yes';
  });
  $('#eligible').onchange = update;
  $('#handoff-quota').onclick = () => {
    queryQuota('codex');
    queryQuota('agy');
    refreshDestinations();
  };
  const draft = () => {
    const body = redact(field.value).slice(0, 900);
    if (!body) return '';
    if (oneLine(field.value) !== body) {
      field.value = body;
      $('#excerpt-info').textContent = 'O filtro ajustou o texto. Confira e clique novamente.';
      update();
      return '';
    }
    return body;
  };
  if (team)
    team.onclick = () => {
      const text = draft();
      if (!text || busy || currentRun(p)) return;
      dismiss();
      select(p.id);
      suggestionForm = {
        id: p.id,
        text,
        kind: 'auto',
        allowed: agents
          .filter((a) => a.exe && a.id !== 'claude' && agentOk(a.id, p.id))
          .map((a) => a.id),
      };
      suggestionSheet();
    };
  go.onclick = () => {
    const dest = selected(),
      text = draft();
    if (!dest || !text || busy || list(p.id).length >= 4) return;
    dismiss();
    select(p.id);
    pendingPass = {
      id: p.id,
      agent: dest,
      text,
      source: 'Trechos do Claude',
      exchange,
      task: taskSource(p.id, taskOf(p.id)?.links.find((l) => l.agent === 'claude' && l.native === n.uuid)),
      request: ++passSequence,
    };
    edit = false;
    start(agent(dest));
  };
  refreshDestinations();
  send('claude_excerpt', p.id, n.uuid, { request });
}
/// `task`: a origem está na tarefa, então o destino pode assumir.
function stageDraft(t, text, source, exchange, task, card) {
  t.draft = { text, source, exchange, task, card };
  t.follow = null;
  const bar = t.pane.querySelector('.draft');
  bar.hidden = false;
  bar.innerHTML = `${icon('FilePenLine')}<span class="cut">${esc(source)} · rascunho</span><button class="end" data-action="draft" data-id="${t.sid}">Conferir</button>${tool('X', 'discard', 'Descartar rascunho', t.sid)}`;
  showNext();
}
function clearDraft(t) {
  t.draft = t.follow = null;
  t.pane.querySelector('.draft').hidden = true;
  showNext();
}
function nextDestination(t, team, matches) {
  if (!t.role || !team || !team[t.role]) return;
  const role = {
    lead: team.advisor ? 'advisor' : 'build',
    advisor: 'build',
    build: team.review ? 'review' : 'lead',
    review: 'lead',
  }[t.role];
  if (!role || !team[role] || !validChoice(team, role)) return;
  const a = agent(team[role]);
  if (!a?.exe || !agentOk(a.id, t.id)) return;
  const session = teamSession(role, team, t.id);
  return { a, role, session: matches.includes(session) ? session : null };
}
/// Só leitura já feita. Abrir esta janela não consulta cota nenhuma.
function balance({ a, role, session }, team) {
  const model = role ? tuningFor(team, role).model : session?.requested?.model;
  const rows = availableRows(a.id, model);
  const left = rows.map((r) => `${r.label} ${limitedNumber(r.left)}%`).join(' / ');
  return `${a.name} · ${left || 'saldo desconhecido'}`;
}
function passDialog(sid) {
  const t = sessions.get(sid);
  if (!t) return;
  const exchange = { from: t.agent, started: performance.now() },
    task = taskSource(t.id, linkOf(t));
  const selection = t.term.getSelection(),
    old = redact(selection);
  const matches = list(t.id).filter(
    (x) => x !== t && !x.done && !x.draft && agentOk(x.agent, t.id),
  );
  const dests = agents
    .filter((a) => a.exe && agentOk(a.id, t.id))
    .map((a) => ({ a }))
    .filter((d) => d.a.id !== t.agent);
  const team = project(t.id).team;
  const mapped = nextDestination(t, team, matches);
  function pause(c) {
    if (!c?.role || c.session) return '';
    const p = project(t.id),
      run = currentRun(p);
    if (!run) return '';
    if (heldRun(run)) return 'Teto de tentativas atingido.';
    const doubt = quotaPause(p.team, c.role, run);
    return doubt ? `Cota ${doubt} para repetir esta etapa.` : '';
  }
  const suggested = t.role === 'lead' ? team?.build : team?.lead;
  // Outra IA vem antes de outra sessão da mesma IA.
  const rank = ({ a }) => (a.id === t.agent ? 0 : 2) + (a.id === suggested ? 1 : 0);
  const choices = [
    ...matches.filter((x) => x !== mapped?.session).map((x) => ({ a: agent(x.agent), session: x })),
    ...dests,
  ].sort((x, y) => rank(y) - rank(x));
  if (mapped) choices.unshift(mapped);
  function destinationLabel({ a, session, role }) {
    const name = role
      ? `Mapa · ${roles[role]} · ${a.name} · ${choiceText(a.id, tuningFor(team, role))}`
      : a.name;
    const dest = session
      ? `#${session.sid} · ${session.label} (${session.edit ? 'edição' : 'revisão'})`
      : 'nova sessão em revisão';
    return esc(name + ' · ' + dest);
  }
  modalBox(
    'pass',
    'Passar para outra IA',
    `<div class="transfer-src flex">${logo(t.agent)}<b class="cut">${esc(t.label)}</b>${icon('ArrowRight')}<span>${esc(project(t.id).name)}</span></div>
 <p>Selecione o resultado no terminal ou escreva abaixo. Revise o rascunho antes de inserir. Uma nova sessão com memória integrada pode consumir um repasse já na abertura.</p>
 <label>Destino<select id="destination">${choices.map((c, i) => `<option value="${i}" ${!c.session && list(t.id).length >= 4 ? 'disabled' : ''}>${destinationLabel(c)}</option>`).join('')}</select></label>
 <p class="fine" id="pass-balance"></p>
 <label class="choice" id="delta-row" hidden><input type="checkbox" id="pass-delta"><span>Mandar só o que mudou<small></small></span></label>
 ${memoryNote()}
 <div class="flex pass-tools"><button class="quiet" id="result-template" aria-expanded="false">Cartão guiado</button><button class="quiet" id="summarize" ${t.done || t.draft ? 'disabled' : ''}>${icon('FilePenLine')}Pedir resumo</button><button class="quiet" id="card-files" title="Incluir em Resultado os arquivos que mudaram" hidden>${icon('GitCompare')}Arquivos mudados</button><small class="end" id="remaining"></small></div>
 <div id="pass-card" hidden>
 <p class="fine flex" id="card-note" hidden><span></span><button class="quiet end" id="card-clear">Cartão novo</button></p>
 <label>Objetivo<textarea id="card-goal" spellcheck="false" placeholder="O que precisa funcionar?"></textarea></label>
 <label>Decisões<textarea id="card-decision" spellcheck="false" placeholder="O que já foi decidido e não muda?"></textarea></label>
 <label>Resultado<textarea id="card-result" spellcheck="false" placeholder="O que já foi feito?"></textarea></label>
 <label>Testes e evidências<textarea id="card-evidence" spellcheck="false" placeholder="O que passou ou falhou?"></textarea></label>
 <label>Pendências<textarea id="card-pending" spellcheck="false" placeholder="O que ficou em aberto?"></textarea></label>
 <label>Próximo passo<textarea id="card-next" spellcheck="false" placeholder="O que a outra IA deve fazer?"></textarea></label>
 </div>
 <textarea id="summary" aria-label="Resumo para a próxima IA" spellcheck="false" placeholder="Objetivo, trabalho feito, resultado dos testes e próximo passo…"></textarea>
 <p class="fine" id="pass-note"></p>
 <div class="ops flex"><button class="quiet" data-action="exchanges" title="Duração e resultado das trocas entre IAs">Trocas medidas</button><button data-action="dismiss">Cancelar</button><button class="primary" id="pass-next">Preparar destino</button></div>`,
  );
  const field = $('#summary'),
    dest = $('#destination'),
    next = $('#pass-next');
  // Never let the browser silently select a different provider if the mapped role is full,
  // or the same provider when every other one is.
  if (dest.options[0]?.disabled && (mapped || choices[dest.value]?.a.id === t.agent)) {
    const placeholder = new Option(
      'Limite de terminais. Escolha uma sessão aberta…',
      '',
      true,
      true,
    );
    placeholder.disabled = true;
    dest.prepend(placeholder);
    dest.selectedIndex = 0;
  }
  if (old.length <= 1800) field.value = old;
  const card = $('#pass-card'),
    toggle = $('#result-template'),
    delta = $('#pass-delta'),
    saved = savedCard(t.id);
  let previous = null,
    known = null;
  const cardValues = () =>
    Object.fromEntries(
      Array.from(card.querySelectorAll('textarea'), (x) => [x.id.slice(5), x.value]),
    );
  const fillCard = (values) => {
    for (const x of card.querySelectorAll('textarea')) x.value = values[x.id.slice(5)] || '';
  };
  /// Só vale para a sessão que recebeu, e só com o cartão aberto.
  const base = () => (!card.hidden && choices[dest.value]?.session?.received) || null;
  function update() {
    if (known !== base()) {
      known = base();
      delta.checked = !!known?.sent;
      if (known) $('#delta-row small').textContent = deltaText(known);
    }
    $('#delta-row').hidden = !known;
    if (!card.hidden)
      field.value = formatHandoff(
        cardValues(),
        redact,
        1800,
        delta.checked && known ? known.fields : undefined,
      ).text;
    const c = choices[dest.value],
      n = field.value.length;
    const reason = pause(c);
    $('#pass-balance').textContent = reason
      ? reason + ' Confira a etapa no mapa ou escolha um destino sem vínculo com o mapa.'
      : c ? balance(c, team) : '';
    // Abrir a outra janela descartaria o que já foi escrito aqui.
    dialog.querySelector('[data-action=exchanges]').hidden = !!field.value;
    $('#remaining').textContent = `${n} / 1.800 caracteres`;
    $('#remaining').classList.toggle('warn', n > 1800);
    next.disabled =
      !c || !!reason || busy || !oneLine(field.value) || n > 1800 || redact(field.value).length > 1800;
    $('#pass-note').textContent = !c
      ? 'Não há destino disponível. Confira as CLIs e as IAs permitidas ou feche um terminal.'
      : (old.length > 1800 && !n ? 'Seleção longa demais. Selecione um trecho menor. ' : '') +
        `Confira dados pessoais e segredos. O filtro é parcial. ${c.a.name} pode enviar dados a ${providers[c.a.id]} e ler a pasta. Você ainda vai confirmar no terminal.`;
  }
  dest.onchange = field.oninput = card.oninput = delta.onchange = update;
  const toggleCard = () => {
    if (card.hidden && previous !== field.value) {
      const start = previous === null ? saved?.fields || knownCard(t.id) : {};
      fillCard({ ...start, result: field.value || start.result });
      if (previous !== null) $('#card-note').hidden = true;
    }
    card.hidden = !card.hidden;
    field.readOnly = !card.hidden;
    if (card.hidden) previous = field.value;
    $('#card-files').hidden = card.hidden;
    toggle.textContent = card.hidden ? 'Cartão guiado' : 'Texto livre';
    toggle.setAttribute('aria-expanded', String(!card.hidden));
    update();
    (card.hidden ? field : $(saved ? '#card-next' : '#card-goal')).focus();
  };
  toggle.onclick = toggleCard;
  $('#card-clear').onclick = () => {
    forgetCard(t.id);
    fillCard({});
    $('#card-note').hidden = true;
    update();
    $('#card-goal').focus();
  };
  let listed = '';
  $('#card-files').onclick = () => {
    const button = $('#card-files');
    button.disabled = true;
    readChanges(changeKey(t.id, t.apart), (r) => {
      if (!button.isConnected) return;
      button.disabled = false;
      if (r.error || !r.files.length)
        return void ($('#pass-note').textContent = r.error || 'Nada mudou desde a última versão salva.');
      // Clicar de novo atualiza a lista que está ali, em vez de somar outra.
      const result = $('#card-result'),
        rest = (listed && result.value.includes(listed) ? result.value.replace(listed, '') : result.value).trim();
      listed = changedFiles(r);
      result.value = [rest, listed].filter(Boolean).join(' ');
      update();
    });
  };
  if (saved) {
    $('#card-note').hidden = false;
    $('#card-note span').textContent =
      `Cartão de ${ago(saved.at)}. Confira Resultado e Testes. Fica na memória até fechar o Órbita.`;
    toggleCard();
  } else update();
  $('#summarize').onclick = () => {
    dismiss();
    tab(t.sid);
    stageDraft(t, shortRequest, 'Pedido de resumo');
    reviewDraft(t.sid);
  };
  next.onclick = () => {
    const c = choices[dest.value],
      msg = redact(field.value);
    if (!c || !msg || busy || msg.length > 1800 || field.value.length > 1800) return;
    if (pause(c)) return update();
    if (task && !currentSource(t.id, task))
      return notify('A tarefa ou a origem mudou. Confira o repasse de novo.');
    if (c.session && (sessions.get(c.session.sid) !== c.session || c.session.done || c.session.draft))
      return notify('Escolha outra sessão de destino.');
    if (!c.session && list(t.id).length >= 4) return notify('Feche um terminal antes de abrir outro.');
    const source = agent(t.agent).name;
    let sheet;
    if (!card.hidden) {
      sheet = { fields: cleanCard(cardValues()), text: msg };
      keepCard(t.id, sheet.fields);
      if (known && delta.checked) known.sent = true;
    }
    dismiss();
    if (c.session) {
      tab(c.session.sid);
      stageDraft(c.session, msg, source, exchange, task, sheet);
      reviewDraft(c.session.sid);
    } else {
      select(t.id);
      pendingPass = {
        id: t.id,
        agent: c.a.id,
        text: msg,
        source,
        exchange,
        task,
        card: sheet,
        request: ++passSequence,
      };
      edit = false;
      start(c.a, c.role);
    }
  };
}
function reviewDraft(sid) {
  const t = sessions.get(sid);
  if (!t?.draft) return;
  const stale = t.draft.task && !currentSource(t.id, t.draft.task),
    task = !stale && t.draft.task && taskOf(t.id),
    assumes = task && (!task.owner || task.owner !== linkOf(t)?.id);
  modalBox(
    'draft',
    'Conferir antes de inserir',
    `<div class="transfer-src flex"><span>${esc(t.draft.source)}</span>${icon('ArrowRight')}${logo(t.agent)}<b>${agent(t.agent).name}</b> · ${providers[t.agent]}</div>
 <p class="chat-path">#${sid} · ${esc(t.label)} · ${t.edit ? 'Edição' : 'Revisão'}<br>${esc(copyById(t.apart)?.folder || project(t.id).path)}</p>
 <textarea id="summary" aria-label="Prévia do texto" spellcheck="false"></textarea>
 <small id="draft-count"></small>
 <p class="fine">Mesmo sem Enter, uma letra pode acionar um atalho e autorizar uma ação. Use Voltar para conferir o terminal sem perder o rascunho.</p>
 ${stale ? '<p class="warn">A tarefa ou a origem mudou. Refaça o repasse antes de inserir.</p>' : ''}
 ${assumes ? `<label class="choice"><input type="checkbox" id="draft-owner" checked><span>Esta IA assume “${esc(task.title)}”<small>Muda quando o texto for inserido. A outra conversa continua na tarefa.</small></span></label>` : ''}
 <label class="choice"><input type="checkbox" id="draft-ready" autocomplete="off"><span>Conferi o terminal de destino. Está no campo de mensagem vazio, sem pedido de permissão.</span></label>
 <div class="ops flex"><button data-action="dismiss">Voltar</button><button id="insert" class="primary" disabled>Inserir sem Enter</button></div>`,
  );
  const field = $('#summary');
  const draft = t.draft,
    ready = $('#draft-ready'),
    insert = $('#insert');
  ready.checked = false;
  field.dataset.sid = sid;
  field.value = draft.text;
  ready.onchange = field.oninput = () => {
    draft.text = field.value;
    field.readOnly = ready.disabled = !!draft.request;
    $('#draft-count').textContent = field.value.length + ' / 1.800 caracteres';
    insert.disabled =
      !!stale ||
      !ready.checked ||
      t.done ||
      !!draft.request ||
      !oneLine(field.value) ||
      field.value.length > 1800;
  };
  field.oninput();
  insert.onclick = () => {
    if (
      modal !== 'draft' ||
      $('#draft-ready') !== ready ||
      !ready.checked ||
      t.draft !== draft ||
      t.done ||
      sessions.get(sid) !== t ||
      draft.request ||
      field.value.length > 1800
    )
      return;
    const text = redact(field.value);
    if (!text) return;
    if (field.value !== text) {
      field.value = text;
      field.oninput();
      $('#draft-count').textContent += ' · O filtro ajustou o texto. Confira antes de inserir.';
      return;
    }
    if (draft.task && !currentSource(t.id, draft.task))
      return notify('A tarefa ou a origem mudou. Refaça o repasse antes de inserir.');
    draft.request = ++passSequence;
    ready.checked = false;
    field.oninput();
    send('draft_input', sid, text, {
      ready: true,
      project: t.id,
      agent: t.agent,
      edit: !!t.edit,
      request: draft.request,
      exchange: measured(draft, t.agent),
      assume: $('#draft-owner')?.checked,
      taskSource: draft.task,
    });
  };
}
function draftQueued(m) {
  const t = sessions.get(m.sid);
  if (!m.request || t?.draft?.request !== m.request) return;
  const draft = t.draft;
  clearDraft(t);
  inserted(t, draft);
  notesInserted(t, draft);
  if (modal === 'draft' && Number($('#summary')?.dataset.sid) === m.sid) {
    dismiss();
    tab(m.sid);
  }
}
const passActions = {
  pass: passDialog,
  draft: reviewDraft,
  discard: (sid) => clearDraft(sessions.get(sid)),
};
