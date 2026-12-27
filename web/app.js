'use strict';
const $ = (s) => document.querySelector(s);
const send = (op, id = 0, text = '', extra = {}) =>
  window.ipc.postMessage(JSON.stringify({ op, id, text, ...extra }));
const esc = (x) =>
  String(x ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  );
const icon = (name, cls = '') =>
  icons[name].replace('<svg ', `<svg class="${cls}" aria-hidden="true" `);
const logos = {
  codex:
    '<rect x="2.5" y="4" width="27" height="24" rx="8" fill="#72b0ff"/><path d="m9 11 5 5-5 5m8 0h6" fill="none" stroke="#0e233c" stroke-width="2.7" stroke-linejoin="round" stroke-linecap="round"/>',
  claude:
    Array.from(
      { length: 12 },
      (_, i) =>
        `<path d="M14.3 15.8 14.9 ${i % 3 ? 1.3 : 3} 18.4 2.1 17.7 16.4Z" transform="rotate(${i * 30 + 6} 16 16)" fill="#ef926b"/>`,
    ).join('') + '<circle cx="16" cy="16" r="4" fill="#ef926b"/>',
  agy: '<path d="M2 25Q6 24 10 13T16 5Q20 4 23 13T30 25" stroke="url(#sky)" stroke-width="4.7" stroke-linecap="round" fill="none"/>',
};
function logo(name) {
  const id = 'c' + ++counter;
  return `<svg class="logo" aria-hidden="true" viewBox="0 0 32 32">${name === 'agy' ? `<defs><linearGradient id="${id}"><stop stop-color="#80c6ff"/><stop offset=".47" stop-color="#907bff"/><stop offset=".8" stop-color="#de87e0"/><stop offset="1" stop-color="#ffb680"/></linearGradient></defs>` : ''}${logos[name].replace('#sky', '#' + id)}</svg>`;
}
let counter = 0;
const tool = (n, op, title, id = 0, cls = '') =>
  `<button class="tool ${cls}" data-action="${op}" data-id="${id}" title="${esc(title)}" aria-label="${esc(title)}">${icon(n)}</button>`;
const rail = $('nav'),
  dialog = $('dialog'),
  intro = $('#intro'),
  tabs = $('#tabs'),
  panels = $('#panels'),
  finder = $('#finder'),
  search = $('#finder input');
document.querySelectorAll('[data-icon]').forEach((el) => {
  el.innerHTML = icon(el.dataset.icon);
  if (el.title) el.ariaLabel = el.title;
});
let agents = [],
  projects = [],
  current = 0,
  font = 15,
  claudeBell = false,
  notices = false,
  edit = false,
  toastTimer,
  modal = '',
  busy = false,
  memoryScope = null;
const sessions = new Map(),
  layouts = new Map();
const project = (id = current) => projects.find((x) => x.id === id);
const agent = (id) => agents.find((x) => x.id === id);
const list = (id = current) => Array.from(sessions.values()).filter((t) => t.id === id);
function layout(id = current) {
  if (!layouts.has(id)) layouts.set(id, { focus: 0, split: true });
  return layouts.get(id);
}
const active = () => sessions.get(grid.length ? gridFocus : layout().focus);
function focusTerm() {
  if (!dialog.open && finder.hidden && !$('#desk').hidden && !writingOrder()) active()?.term.focus();
}
function notify(s) {
  let n = $('#notice');
  clearTimeout(toastTimer);
  n.textContent = s;
  n.hidden = false;
  toastTimer = setTimeout(() => (n.hidden = true), 5200);
}
function modalBox(kind, title, html) {
  modal = kind;
  dialog.dataset.kind = kind;
  dialog.innerHTML = `<div class="flex title"><h2>${esc(title)}</h2>${tool('X', 'dismiss', 'Fechar', 0, 'end')}</div>${html}`;
  dialog.setAttribute('aria-label', title);
  if (!dialog.open) dialog.showModal();
  // Sem isto o foco cai no botão Fechar, e um Enter repetido fecha a janela.
  dialog.focus();
}
function dismiss() {
  if (modal === 'handoff') dialog.replaceChildren();
  if (modal === 'quota') {
    if (meter) {
      endMeter();
      quotaStatus.delete('claude');
    }
    dialog.replaceChildren();
    if (returnToMap) {
      const dest = returnToMap;
      returnToMap = false;
      if (dest === 'suggest') suggestionSheet();
      else {
        refreshAdvice();
        renderMap();
      }
      return;
    }
  }
  if (modal === 'suggest' || modal === 'team') {
    suggestionForm = null;
    dialog.replaceChildren();
  }
  if (backupModal()) closeBackup();
  if (modal === 'policy') cancelLaunch();
  if (modal === 'colab') leaveColab();
  if (modal === 'scan') send('cancel_scan');
  if (modal === 'library' || modal === 'loading') send('claude_cancel');
  if (modal === 'brief') $('#brief').value = '';
  if (modal === 'draft' || modal === 'pass') $('#summary').value = '';
  if (modal === 'library' || modal === 'pass' || modal === 'draft' || modal === 'brief')
    dialog.replaceChildren();
  modal = '';
  dialog.close();
  focusTerm();
}
dialog.addEventListener('cancel', (e) => {
  e.preventDefault();
  dismiss();
});
dialog.onclick = (e) => {
  if (e.target === dialog) {
    let r = dialog.getBoundingClientRect();
    if (e.clientX < r.x || e.clientX > r.right || e.clientY < r.y || e.clientY > r.bottom)
      dismiss();
  }
};
let groups = [],
  sidebarWidth = 0,
  scanning = false;
const byGroup = (id) => groups.find((g) => g.id === id);
const normalize = (s) => String(s).normalize('NFD').replace(/\p{M}/gu, '').toLocaleLowerCase();
function chain(id) {
  const a = [];
  for (let g = byGroup(id); g && !a.includes(g); g = byGroup(g.parent)) a.unshift(g);
  return a;
}
function crumb(p) {
  const names = chain(p?.group).map((g) => g.name);
  if (!names.length) return '';
  return `<span class="trail cut" title="${esc(names.join(' / '))}">${esc(names.join('  /  '))}</span>${icon('ChevronRight', 'mini crumb-arrow')}`;
}
function sidebar() {
  const q = normalize(search.value.trim()),
    selected = home ? [] : chain(project()?.group);
  const here = (p) => !home && p.id === current;
  const links = libraryRows(q);
  // A busca também lista as conversas importadas. O número diz quais já estão à vista.
  const listed = new Set(
    Array.from(links.matchAll(/data-action="chat" class="sub" data-id="(\d+)"/g), (m) => chats[m[1]].uuid),
  );
  $('#go-home').hidden = !hasTasks();
  if (home) $('#go-home').setAttribute('aria-current', 'page');
  else $('#go-home').removeAttribute('aria-current');
  const sessionRow = (t, mode) => {
    const kind = t.edit ? 'Edição' : 'Revisão';
    return `<div class="task ${t.sid === layout(t.id).focus && t.id === current && !home ? 'active' : ''}">
   <button class="sub" data-action="tab" data-id="${t.sid}" title="${esc(t.label)} · ${agent(t.agent).name} · ${t.done ? 'Encerrada' : kind}">${logo(t.agent)}<span class="cut">${esc(t.label)}</span>${t.pinned ? icon('Pin', 'fixed-chat') : ''}${t.done ? '<small>fim</small>' : mode ? `<small>${kind}</small>` : ''}${apartMark(t.apart)}${needMark(t)}</button>
   ${tool('Ellipsis', 'session-options', 'Opções da sessão', t.sid)}</div>`;
  };
  const scroll = rail.scrollTop;
  function projectRows(p, all) {
    const ts = list(p.id).sort(
        (a, b) =>
          Number(!!b.pinned) - Number(!!a.pinned) ||
          (p.sort_sessions ? naturalTitle.compare(a.label, b.label) : 0),
      ),
      hit = all || normalize(p.name + ' ' + p.path).includes(q);
    const tree = taskTree(p, q, hit, listed, sessionRow),
      loose = ts.filter((t) => !taskLinkOf(t));
    const visible = hit
      ? loose
      : loose.filter((t) => normalize(t.label + ' ' + agent(t.agent).name).includes(q));
    if (!hit && !visible.length && !tree) return '';
    const count = ts.filter((t) => !t.done).length,
      open = !!q || !p.collapsed;
    return (
      `<div class="entry ${here(p) ? 'selected' : ''}" data-kind="project" data-node="${p.id}">
   <button class="leaf" data-action="select" data-id="${p.id}" draggable="true" ${here(p) ? 'aria-current="page"' : ''} title="${esc(p.path)}">
   ${icon(p.pin ? 'Star' : here(p) ? 'FolderOpen' : 'Folder', 'p-icon')}<span class="cut">${esc(p.name)}</span>
   ${count ? `<span class="dot end" title="${count} em execução"></span>` : ''}${copyMark(p.id)}</button>
   ${tree || visible.length ? `<button data-action="toggle-project" data-id="${p.id}" class="twist" aria-expanded="${open}" title="${open ? 'Recolher' : 'Mostrar'} sessões">${icon(open ? 'ChevronDown' : 'ChevronRight')}</button>` : ''}
   ${tool('Ellipsis', 'menu', 'Opções do projeto', p.id)}</div>` +
      (open && (tree || visible.length)
        ? `<div class="nested sessions">${tree}${visible.map((t) => sessionRow(t)).join('')}</div>`
        : '')
    );
  }
  function branch(parent, all) {
    const subgroups = groups
      .filter((g) => g.parent === parent)
      .map((g) => {
        const match = all || normalize(g.name).includes(q);
        const children = branch(g.id, match);
        if (!match && !children) return '';
        const open = !!q || !g.collapsed;
        return `<div class="cluster"><div class="group-line ${selected.includes(g) ? 'here' : ''}" data-kind="group" data-node="${g.id}" data-drop="${g.id}">
    <button data-action="toggle-group" data-id="${g.id}" aria-expanded="${open}" draggable="true" title="${esc(g.name)}">
    ${icon(open ? 'ChevronDown' : 'ChevronRight', 'chev')}${icon('Folders', 'groupicon')}<span class="cut">${esc(g.name)}</span></button>
    ${tool('Ellipsis', 'group-menu', 'Opções do grupo', g.id)}</div>
    ${open ? `<div class="nested">${children || `<button class="empty-add" data-action="add" data-id="${g.id}">${icon('Plus')}Adicionar projeto</button>`}</div>` : ''}</div>`;
      })
      .join('');
    const leaves = projects
      .filter((p) => (p.group || 0) === parent)
      .sort((a, b) => Number(b.pin) - Number(a.pin))
      .map((p) => projectRows(p, all))
      .join('');
    return subgroups + leaves;
  }
  rail.innerHTML =
    (showLibrary && !q ? '' : branch(0, !q)) + links ||
    `<p class="none">${q ? 'Nenhum resultado.' : 'Suas pastas aparecerão aqui.'}</p>`;
  rail.scrollTop = scroll;
  $('#connect').innerHTML = agents
    .map(
      (a) =>
        `<button data-action="details" title="${a.name} · ${a.exe ? 'CLI encontrada. Ver detalhes.' : 'CLI não encontrada'}">${logo(a.id)}<span>${a.name}</span><span class="dot end ${a.exe ? '' : 'off'}"></span></button>`,
    )
    .join('');
}
function revealActive() {
  rail.querySelector('.task.active,.entry.selected')?.scrollIntoView({ block: 'nearest' });
}
const separator = $('#resize');
function resizeRail(value, commit = false) {
  const w = Math.min(480, Math.max(220, Math.round(value || 284)));
  sidebarWidth = w;
  document.documentElement.style.setProperty('--rail-size', w + 'px');
  separator.setAttribute('aria-valuenow', w);
  if (commit) send('width', w);
}
separator.onpointerdown = (e) => {
  if (e.button === 0) {
    separator.setPointerCapture(e.pointerId);
    separator.classList.add('dragging');
  }
};
separator.onpointermove = (e) => {
  if (separator.hasPointerCapture(e.pointerId)) resizeRail(e.clientX);
};
separator.onlostpointercapture = () => {
  separator.classList.remove('dragging');
  resizeRail(sidebarWidth, true);
};
separator.ondblclick = () => resizeRail(284, true);
separator.onkeydown = (e) => {
  if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
    e.preventDefault();
    resizeRail(sidebarWidth + (e.key === 'ArrowLeft' ? -16 : 16), true);
  }
};
let dragged = null;
const rootDrop = $('.project-head');
rootDrop.dataset.drop = '0';
function clearDrag() {
  dragged = null;
  document.body.classList.remove('drag-node');
  document
    .querySelectorAll('.target')
    .forEach((n) => n.classList.remove('target', 'before', 'after'));
}
rail.addEventListener('dragstart', (e) => {
  const row = e.target.closest('[data-kind]');
  if (!row || !e.target.closest('[draggable]')) return e.preventDefault();
  dragged = { kind: row.dataset.kind, id: +row.dataset.node };
  e.dataTransfer.effectAllowed = 'move';
  e.dataTransfer.setData('text/plain', 'Órbita');
  document.body.classList.add('drag-node');
});
document.addEventListener('dragend', clearDrag);
document.addEventListener('dragover', (e) => {
  e.preventDefault();
  if (!dragged) return;
  const target = e.target.closest('[data-drop]');
  document
    .querySelectorAll('.target')
    .forEach((n) => n.classList.remove('target', 'before', 'after'));
  if (dragged.kind === 'chat') {
    const choice = chatTarget(e);
    e.dataTransfer.dropEffect = choice ? 'move' : 'none';
    if (choice)
      choice.row.classList.add('target', choice.action === 'move' ? 'target' : choice.action);
  } else if (
    target &&
    !(dragged.kind === 'group' && chain(+target.dataset.drop).some((g) => g.id === dragged.id))
  ) {
    target.classList.add('target');
    e.dataTransfer.dropEffect = 'move';
  } else e.dataTransfer.dropEffect = 'none';
  if (rail.contains(e.target)) {
    const rect = rail.getBoundingClientRect();
    if (e.clientY < rect.top + 22) rail.scrollTop -= 15;
    else if (e.clientY > rect.bottom - 22) rail.scrollTop += 15;
  }
});
document.addEventListener('drop', (e) => {
  e.preventDefault();
  if (dragged?.kind === 'chat') {
    const choice = chatTarget(e);
    if (choice) arrange(choice.action, treeItems[dragged.id].uuid, choice.dest);
    clearDrag();
    return;
  }
  const dest = e.target.closest('[data-drop].target');
  if (dragged && dest) send('move_' + dragged.kind, dragged.id, '', { parent: +dest.dataset.drop });
  clearDrag();
});
rail.addEventListener('contextmenu', (e) => {
  const row = e.target.closest('.entry,.group-line,.task,.chatline');
  if (row) {
    e.preventDefault();
    row.querySelector('.tool')?.click();
  }
});
function renameItem(title, desc, name, save) {
  modalBox(
    'name',
    title,
    `<form><p>${esc(desc)}</p><input aria-label="Nome" maxlength="65" value="${esc(name)}" required><div class="ops flex"><button type="button" data-action="dismiss">Cancelar</button><button class="primary" type="submit">Salvar</button></div></form>`,
  );
  const input = $('dialog input');
  $('dialog form').onsubmit = (e) => {
    e.preventDefault();
    const value = input.value.trim();
    if (value) {
      dismiss();
      save(value);
    }
  };
  input.select();
}
function moveDialog(kind, id) {
  const g = kind === 'group',
    item = g ? byGroup(id) : project(id),
    old = (g ? item.parent : item.group) || 0;
  const choices = groups
    .filter((x) => !g || !chain(x.id).includes(item))
    .map((x) => ({
      id: x.id,
      name: chain(x.id)
        .map((y) => y.name)
        .join('  /  '),
    }));
  choices.unshift({ id: 0, name: 'Sem grupo' });
  modalBox(
    'move',
    'Mover no painel',
    `<p>${esc(item.name)} · Os arquivos permanecem no disco.</p><div class="destinations">${choices.map((x) => `<button class="spread" title="${esc(x.name)}" ${old === x.id ? 'disabled' : ''} data-to="${x.id}">${icon(x.id ? 'Folders' : 'Folder')}<span class="cut">${esc(x.name)}</span>${old === x.id ? icon('Check', 'end') : ''}</button>`).join('')}</div>${!groups.length ? '<p>Crie um grupo para organizar o projeto.</p>' : ''}`,
  );
  $('dialog .destinations').onclick = (e) => {
    const b = e.target.closest('[data-to]');
    if (b && !b.disabled) {
      dismiss();
      send('move_' + kind, id, '', { parent: +b.dataset.to });
    }
  };
}
function preview(scan) {
  const existing = scan.items.some((i) => i.existing) || scan.rootExisting;
  const previous = project(scan.rootExisting)?.name;
  const rootName = !previous || previous === scan.name ? 'Master' : previous;
  modalBox(
    'scan',
    'Importar subprojetos',
    `<p class="src-path" title="${esc(scan.path)}">${icon('FolderOpen')}<span class="cut">${esc(scan.path)}</span></p>
 <label class="scan-name">Nome do grupo<input maxlength="65" id="group-name" value="${esc(scan.name)}"></label><small id="group-match" class="accent" hidden>O grupo existente será reutilizado.</small>
 <div class="flex scan-title"><strong>Subpastas</strong><button class="end quiet" data-action="scan-all">Marcar todas</button></div>
 ${scan.items.length > 9 ? '<input type="search" placeholder="Filtrar subpastas" id="scan-filter" aria-label="Filtrar subpastas">' : ''}
 <div class="scan-list">${scan.items.map((i) => `<label><input type="checkbox" data-index="${i.index}" ${i.existing ? 'checked' : ''}>${icon('Folder')}<span class="cut" title="${esc(i.name)}">${esc(i.name)}</span>${i.existing ? '<small class="end">Já cadastrado</small>' : ''}</label>`).join('') || '<p>Nenhuma subpasta disponível.</p>'}</div>
 <label class="root-choice"><input type="checkbox" id="scan-root" ${scan.rootExisting ? 'checked' : ''}><span>Incluir a pasta principal como <b>${esc(rootName)}</b><small>Uma sessão na pasta principal poderá acessar todas as subpastas.</small></span></label>
 <p class="fine">${existing ? 'Projetos já cadastrados serão agrupados sem duplicação. ' : ''}Nenhum arquivo será movido ou enviado a uma IA.</p>
 <div class="ops flex"><button data-action="dismiss">Cancelar</button><button class="primary" data-action="import-projects" data-id="${scan.id}">Importar</button></div>`,
  );
  const form = dialog.querySelector('#group-name'),
    filter = $('#scan-filter');
  function update() {
    const count = dialog.querySelectorAll('input:checked').length,
      submit = dialog.querySelector('[data-action=import-projects]');
    submit.disabled = !count || !form.value.trim();
    $('#group-match').hidden = !groups.some(
      (g) => g.parent === scan.id && g.name === form.value.trim(),
    );
    submit.textContent = count ? 'Importar (' + count + ')' : 'Importar';
    const visible = [...dialog.querySelectorAll('label:not([hidden]) [data-index]')];
    const all = dialog.querySelector('[data-action=scan-all]');
    all.disabled = !visible.length;
    all.textContent = visible.every((el) => el.checked) ? 'Desmarcar todas' : 'Marcar todas';
  }
  if (filter)
    filter.oninput = () => {
      dialog.querySelectorAll('.scan-list label').forEach((el) => {
        el.hidden = !normalize(el.textContent).includes(normalize(filter.value));
      });
      update();
    };
  dialog.querySelectorAll('input').forEach((el) => el.addEventListener('input', update));
  update();
}
function buttons(id, opts) {
  return opts
    .map(
      ([op, s, label]) =>
        `<button data-action="${op}" data-id="${id}" class="spread ${op.includes('remove') ? 'danger' : ''}">${icon(s)}${label}</button>`,
    )
    .join('');
}
const groupActions = {
  'group-new': (parent) =>
    renameItem(
      parent ? 'Criar subgrupo' : 'Criar grupo',
      parent ? 'Dentro de ' + byGroup(parent).name : 'Organize projetos sem mover pastas no disco.',
      '',
      (name) => send('group_add', parent, name),
    ),
  'toggle-group': (id) => {
    if (search.value.trim()) {
      search.value = '';
      finder.hidden = true;
      if (!byGroup(id).collapsed) {
        sidebar();
        return;
      }
    }
    send('group_toggle', id);
  },
  'toggle-project': (id) => {
    if (search.value.trim()) {
      search.value = '';
      finder.hidden = true;
      if (!project(id).collapsed) {
        sidebar();
        return;
      }
    }
    send('project_toggle', id);
  },
  'group-menu': (id) => {
    const g = byGroup(id);
    modalBox(
      'group-menu',
      g.name,
      buttons(id, [
        ['add', 'FolderPlus', 'Adicionar projeto aqui'],
        ...(chain(id).length < 6
          ? [
              ['scan', 'Folders', 'Importar subprojetos'],
              ['group-new', 'Plus', 'Criar subgrupo'],
            ]
          : []),
        ['group-rename', 'Pencil', 'Renomear grupo'],
        ['move-group', 'ArrowRight', 'Mover grupo'],
        ['group-remove', 'Trash2', 'Desfazer grupo'],
      ]),
    );
  },
  'group-rename': (id) =>
    renameItem('Renomear grupo', 'O nome muda apenas no Órbita.', byGroup(id).name, (v) =>
      send('group_rename', id, v),
    ),
  'move-group': (id) => moveDialog('group', id),
  'move-project': (id) => moveDialog('project', id),
  'group-remove': (id) =>
    modalBox(
      'ungroup',
      'Desfazer grupo?',
      `<p>Os projetos e subgrupos de ${esc(byGroup(id).name)} ficarão um nível acima. As sessões continuam abertas.</p><div class="ops flex"><button data-action="dismiss">Cancelar</button><button class="secondary danger" data-action="ungroup" data-id="${id}">Desfazer grupo</button></div>`,
    ),
  ungroup: (id) => {
    dismiss();
    send('group_remove', id);
  },
  scan: (id) => {
    if (scanning) return;
    dismiss();
    scanning = true;
    finder.hidden = true;
    search.value = '';
    sidebar();
    send('scan', id);
  },
  'scan-all': () => {
    const opts = [...dialog.querySelectorAll('label:not([hidden]) [data-index]')];
    const checked = opts.some((o) => !o.checked);
    for (const o of opts) o.checked = checked;
    opts[0]?.dispatchEvent(new Event('input'));
  },
  'import-projects': (id) => {
    const indices = [...dialog.querySelectorAll('[data-index]:checked')].map((n) =>
      Number(n.dataset.index),
    );
    send('import', id, $('#group-name').value.trim(), { indices, root: $('#scan-root').checked });
    modal = '';
    dismiss();
  },
  'session-options': (sid) => {
    const t = sessions.get(sid);
    modalBox(
      'session',
      t.label,
      `<p>${agent(t.agent).name} · ${esc(project(t.id).name)} · ${t.done ? 'Encerrada' : t.edit ? 'Edição' : 'Revisão'}</p>` +
        buttons(sid, [
          ['session-rename', 'Pencil', 'Renomear sessão'],
          [
            'session-pin',
            t.pinned ? 'PinOff' : 'Pin',
            t.pinned ? 'Desafixar sessão' : 'Fixar no topo do projeto',
          ],
          ['session-focus', 'Maximize2', 'Focar nesta sessão'],
          ['session-close', 'X', 'Fechar sessão'],
        ]),
    );
  },
  'session-pin': (sid) => {
    const t = sessions.get(sid);
    if (t) {
      t.pinned = !t.pinned;
      draw();
    }
    dismiss();
  },
  'session-close': (sid) => {
    dismiss();
    actions.close(sid);
  },
  'session-focus': (sid) => {
    dismiss();
    layout(sessions.get(sid).id).split = false;
    tab(sid);
  },
  'session-rename': (sid) => {
    const t = sessions.get(sid);
    renameItem(
      'Renomear sessão',
      'Este nome vale enquanto o terminal estiver aberto.',
      t.label,
      (v) => {
        if (!sessions.has(sid)) return;
        t.label = v;
        t.customLabel = true;
        t.pane.querySelector('.top .cut').textContent = v;
        t.pane.querySelector('.top .cut').title = v;
        draw();
      },
    );
  },
};

/// Lido do marcador mais próximo. O que a CLI faz com a memória é com ela.
function memoryNote(advise) {
  if (!memoryScope || !project()) return '';
  const { state, folder, workspace, project: name } = memoryScope;
  const scope = [workspace, name].filter(Boolean).join(' / ') || 'sem nome no marcador';
  const above = String(folder).split(/[\\/]/).filter(Boolean).at(-1);
  const text = {
    own: `Memória desta pasta · ${scope}`,
    inherited: `Memória herdada de ${above} · ${scope}`,
    none: 'Sem marcador de memória nesta pasta',
    unknown: 'Não deu para conferir a memória desta pasta',
  }[state];
  const hint = {
    own: 'Ao abrir, a CLI pode ler essa memória e receber o repasse ou o resumo de outra tarefa desta pasta.',
    inherited: `Marcador em ${folder}. Ao abrir, a CLI pode ler essa memória e receber o repasse ou o resumo de outra tarefa dela. Para separar, crie um marcador nesta pasta.`,
    none: 'Nenhum .ai-memory.toml vale para esta pasta. O ai-memory, se instalado, usa o nome do repositório ou da pasta.',
    unknown: 'O arquivo .ai-memory.toml não pôde ser lido. Confira antes de abrir uma IA.',
  }[state];
  return `<p class="memory-note cut ${['inherited', 'unknown'].includes(state) ? 'warn' : ''}" title="${esc(hint)}">${esc(text)}</p>${
    advise && state === 'inherited'
      ? `<p class="memory-todo">O que for conversado aqui pode ir para essa memória. Para um teste, use uma pasta fora de ${esc(above)}.</p>`
      : ''
  }`;
}
function picker(isDialog) {
  const locked = editing();
  if (locked) edit = false;
  const p = project();
  return `<div class="pick">${isDialog ? '' : `${icon('FolderOpen', 'folder')}<h1 class="cut">${esc(p.name)}</h1><p class="where cut" title="${esc(p.path)}">${esc(p.path)}</p>`}
 ${memoryNote(true)}
 ${isDialog ? '' : taskCard()}
 ${!isDialog && lostAttempt(p) ? `<button class="recover-notice" data-action="recover">${icon('RotateCw')} ${roles[p.team.stage]} · Sessão encerrada <b>Recuperar etapa</b></button>` : ''}
 <div class="switch"><button data-action="review" class="${!edit ? 'chosen' : ''}">${icon('Eye')}Revisão</button>
 <button data-action="edit" class="edit ${edit ? 'chosen' : ''}" ${locked ? 'disabled' : ''}>${icon('FilePenLine')}Edição</button></div>
 ${taskChoice()}
 <p class="start-hint">${esc(pendingText() || 'Escolha uma IA e digite sua tarefa no terminal.')}</p><div class="cards">${agents
   .map(
     (
       a,
       i,
     ) => `<button class="card" data-action="start" aria-label="Abrir terminal ${a.name}" data-agent="${a.id}" ${!a.exe || busy || !agentOk(a.id) ? 'disabled' : ''} title="${esc(blockedText(a.id) || a.exe || 'CLI não encontrada')}"><span class="flex">${logo(a.id)}<kbd class="end">Alt ${i + 1}</kbd></span>${a.name}<small>${blockedText(a.id) ? esc(blockedText(a.id)) : a.exe ? (pendingText() ? 'Falta liberar' : providers[a.id]) + ' · ' + (edit ? 'editar' : a.id === 'codex' ? 'leitura' : 'plano') : 'Não detectada'}
</small></button>`,
   )
   .join('')}</div>
 ${agent('codex')?.exe && !edit && agentOk('codex') ? `<button data-action="codex-history" class="quiet codex-history" title="Escolher uma conversa na pasta atual, em revisão${shield ? '. Ela abre como cópia' : ''}">${icon('RotateCw')}${shield ? 'Copiar conversa do Codex' : 'Retomar no Codex'}</button>` : ''}
 <p class="explain">${locked ? '<span class="warn">Já existe uma sessão de edição aberta.</span><br>' : ''}${edit ? 'A IA poderá alterar arquivos. Confira as permissões na CLI.' : 'O Codex inicia em leitura e as outras IAs em planejamento.'}<br>A CLI pode enviar contexto ao provedor. <button class="inline-privacy" data-action="privacy">Privacidade</button></p>${apartOffer()}</div>`;
}
function draw() {
  grid = grid.filter((id) => sessions.has(id));
  if (grid.length < 2) grid = [];
  if (grid.length && !grid.includes(gridFocus)) gridFocus = grid[0];
  if (grid.length || !hasTasks()) home = false;
  // Na visão geral nenhum projeto está à vista, e os terminais seguem rodando.
  const group = home ? [] : list(),
    p = home ? undefined : project(),
    l = layout();
  if (!active() && group.length) l.focus = group[0].sid;
  sidebar();
  const split = l.split && group.length > 1;
  $('header').innerHTML = grid.length
    ? gridBar()
    : `${document.body.classList.contains('hide') ? tool('PanelLeft', 'collapse', 'Mostrar barra lateral · Ctrl+B') : ''}${p ? `${crumb(p)}${icon('FolderOpen')}<strong class="cut" title="${esc(p.path)}">${esc(p.name)}</strong>${tool('Folder', 'open', 'Abrir no Explorador', p.id)}` : home ? `${icon('CircleDot')}<strong>Onde parei</strong>` : `${icon('Folders')}<strong>Área de trabalho</strong>`}
 <div class="end"></div>${toolbar(p)}${group.length ? taskButton() : ''}${p ? copiesButton(p) + changesButton(p) + reportButton(p) : ''}${group.length > 1 ? tool(split ? 'Maximize2' : 'Columns2', 'split', split ? 'Focar sessão · Alt+F' : 'Lado a lado · Alt+F') : ''}
 ${group.length ? `<button class="primary" data-action="new" title="Nova sessão · Ctrl+T">${icon('Plus')}Nova sessão</button>` : ''}${tool('Keyboard', 'help', 'Atalhos de teclado')}${tool('ShieldCheck', 'privacy', 'Privacidade e permissões')}`;
  panels.hidden = !grid.length && !group.length;
  if (grid.length) showGridTarget();
  showReports();
  tabs.hidden = !!grid.length || !group.length;
  intro.hidden = !!grid.length || !!group.length;
  if (home) showHome();
  else if (!group.length) {
    intro.innerHTML = p
      ? picker(false).replace(/<\/div>$/, recent(p) + '</div>')
      : `<div class="home"><img class="planet" alt="" src="planet.svg"><h1>Por onde começamos?</h1><p>Escolha uma pasta para trabalhar com suas IAs lado a lado.</p><button class="primary" data-action="add">${icon('FolderPlus')}Abrir primeiro projeto <kbd>Ctrl O</kbd></button></div>`;
  }
  tabs.innerHTML =
    group
      .map(
        (t) =>
          `<div class="tab ${t.sid === l.focus ? 'on' : ''}"><button data-action="tab" data-id="${t.sid}">${logo(t.agent)}<span class="cut" title="${esc(t.label)}">${esc(t.label)}</span>${t.done ? ' · fim' : ''}${needMark(t)}</button>${tool('X', 'close', 'Fechar sessão', t.sid)}</div>`,
      )
      .join('') + tool('Plus', 'new', 'Nova sessão');
  const visible = grid.length
    ? grid.map((sid) => sessions.get(sid))
    : split
      ? group
      : [!home && active()].filter(Boolean);
  for (const t of sessions.values()) {
    t.pane.hidden = !visible.includes(t);
    activityLabel(t);
    markOwner(t);
    const tExpand = t.pane.querySelector('.zoom');
    tExpand.hidden = !grid.length && group.length < 2;
    const title = t.pane.querySelector('.top .cut');
    const display = (grid.length ? project(t.id).name + ' / ' : '') + t.label;
    title.textContent = display;
    title.title =
      display +
      ' · ' +
      (copyById(t.apart)?.folder || project(t.id).path) +
      (t.requested ? ' · Solicitado · ' + choiceText(t.agent, t.requested) : '');
    t.pane.style.order = grid.length ? String(grid.indexOf(t.sid)) : '';
    t.pane.classList.toggle('grid-focus', !!grid.length && gridFocus === t.sid);
    tExpand.innerHTML = icon(grid.length || split ? 'Maximize2' : 'Minimize2');
    tExpand.title = grid.length || split ? 'Focar este terminal' : 'Ver lado a lado';
  }
  showOrders();
  panels.style.display = grid.length || split ? 'grid' : 'flex';
  panels.classList.toggle('multi', grid.length >= 5);
  panels.classList.toggle('trio', visible.length === 3);
  panels.classList.toggle('duo', visible.length === 2);
  visible.forEach((t, i) => t.pane.classList.toggle('third', i === 2));
  $('footer').innerHTML =
    `<span class="accent dot"></span> ${sessions.size ? `${[...sessions.values()].filter((s) => !s.done).length} em execução` : 'Local'} <span id="needs" role="status">${needButton()}</span>${sessions.size > 1 ? '<button data-action="attention-list" title="Ver todas as sessões e o que cada uma espera">Pendências</button>' : ''}<span class="end"></span>${group.length ? `<button data-action="minus" title="Diminuir fonte">${icon('Minus')}</button>${font}px<button data-action="plus" title="Aumentar fonte">${icon('Plus')}</button>` : ''}<span id="colab-live">${colabChip()}</span><span id="quota-back" role="status">${quotaButton()}</span><button data-action="privacy">${icon('LockKeyhole')}Privacidade</button>`;
  // A barra foi recriada e o foco caiu com ela. Esperar o próximo quadro perderia teclas.
  focusTerm();
  requestAnimationFrame(() => {
    visible.forEach(fit);
    focusTerm();
  });
}
/// Devolve se pediu a troca ao app, que responde redesenhando tudo.
function select(id) {
  home = false;
  arrival = null;
  grid = [];
  finder.hidden = true;
  search.value = '';
  const reveal = chain(project(id)?.group).some((g) => g.collapsed);
  const asked = current !== id || reveal;
  if (asked) {
    edit = false;
    current = id;
    send('select', id);
  }
  draw();
  revealActive();
  return asked;
}
function tab(sid) {
  const t = sessions.get(sid);
  if (!t) return;
  if (project(t.id)?.collapsed) send('project_toggle', t.id);
  layout(t.id).focus = sid;
  select(t.id);
}
function fit(t) {
  if (!t.pane.hidden && t.host.clientWidth > 40 && t.host.clientHeight > 40) {
    t.fit.fit();
    const cols = t.term.cols,
      rows = t.term.rows;
    if (t.dims !== `${cols}x${rows}`) {
      t.dims = `${cols}x${rows}`;
      send('size', t.sid, '', { cols, rows });
    }
  }
}
const ro = new ResizeObserver((entries) => {
  for (const e of entries) {
    const t = sessions.get(+e.target.dataset.sid);
    if (t) fit(t);
  }
});
/// Endereço que a CLI pôs no terminal. A pessoa vê para onde vai antes; quem abre é src/main.rs.
function linkDialog(text) {
  let url;
  try {
    url = new URL(text);
  } catch {}
  if (
    !['http:', 'https:'].includes(url?.protocol) ||
    url.username ||
    url.password ||
    url.href.length > 2048
  )
    return notify('Este endereço não pode ser aberto pelo Órbita.');
  modalBox(
    'link',
    'Abrir no navegador?',
    `<p>O terminal mostrou este link. Confira o site antes de abrir.</p>
 <p class="link-site">${esc(url.host)}</p><p class="link-address">${esc(url.href)}</p>
 <div class="ops flex"><button data-action="dismiss">Cancelar</button><button class="primary" id="link-open">Abrir</button></div>`,
  );
  $('#link-open').onclick = () => {
    dismiss();
    send('link', 0, url.href);
  };
}
function started(info) {
  const { id, sid } = info;
  const t = {
    ...info,
    term: new Terminal({
      fontFamily: '"Cascadia Mono",Consolas,monospace',
      fontSize: font,
      lineHeight: 1.13,
      cursorBlink: true,
      scrollback: 5000,
      allowProposedApi: false,
      linkHandler: { activate: (_, text) => linkDialog(text) },
      theme: {
        background: '#0e1014',
        foreground: '#e0e3e8',
        cursor: '#82eacb',
        selectionBackground: '#375b55',
        blue: '#78aafa',
        brightBlue: '#91bdff',
        green: '#74dcae',
        cyan: '#75dbe2',
        magenta: '#cea4ff',
        yellow: '#edc57e',
        red: '#fa8385',
      },
    }),
    fit: new FitAddon.FitAddon(),
  };
  const existing = list(id).filter((o) => o.agent === t.agent);
  const num = 1 + Math.max(0, ...existing.map((o) => o.num));
  t.num = num;
  // A rodada abre sessões sozinha. Quem está usando a tela continua onde estava.
  if (!info.order) {
    grid = [];
    if (id === current) home = false;
  }
  t.label =
    info.label ||
    (t.role ? roles[t.role] + ' · ' : '') + agent(t.agent).name + (num === 1 ? '' : ' ' + num);
  if (project(id)?.collapsed) send('project_toggle', id);
  t.pane = document.createElement('div');
  t.pane.className = 'pane';
  t.pane.innerHTML = `<div class="top">${logo(t.agent)}<span class="cut" title="${esc(t.label)}">${esc(t.label)}</span><small title="Modo solicitado na abertura" class="${t.edit ? 'warn' : ''}">${t.edit ? 'Edição' : 'Revisão'}</small>${apartMark(t.apart)}<small class="owner-mark" title="Responde pela tarefa deste projeto" hidden>Responsável</small>
 <button class="pass end" data-action="pass" title="Passar para outra IA" data-id="${sid}">${icon('ArrowRight')}<span>Passar</span></button>${tool('Copy', 'copy', 'Copiar seleção ou texto visível', sid)}${tool('Maximize2', 'zoom', 'Focar', sid, 'zoom')}${tool('X', 'close', 'Encerrar sessão', sid)}</div>
 <div class="draft flex" hidden></div>
 <div class="term" data-sid="${sid}"></div><div class="ended flex" hidden></div>`;
  if (t.requested?.model) {
    const line = document.createElement('small');
    line.className = 'asked-model cut';
    line.title = 'Solicitado na abertura. Confira na CLI com /model.';
    line.textContent = 'Pedido · ' + choiceText(t.agent, t.requested);
    t.pane.querySelector('.top small').after(line);
  }
  if (t.blocked) {
    const shield = document.createElement('i');
    shield.className = 'blocked-session';
    shield.title = 'Bloqueio de telemetria solicitado ao iniciar esta sessão';
    shield.innerHTML = icon('ShieldCheck');
    t.pane.querySelector('.top small').after(shield);
  }
  colabMark(t);
  t.pane.querySelector('.top .cut').ondblclick = () => groupActions['session-rename'](sid);
  panels.append(t.pane);
  const activity = document.createElement('div');
  activity.className = 'activity';
  activity.hidden = !grid.length;
  t.pane.querySelector('.top').after(activity);
  t.host = t.pane.querySelector('.term');
  sessions.set(sid, t);
  if (t.role && !pendingPass && !t.order) stageDraft(t, roleRequest(t), roles[t.role]);
  if (
    pendingPass?.id === id &&
    pendingPass.agent === t.agent &&
    pendingPass.request === info.handoff &&
    !t.edit
  )
    stageDraft(
      t,
      pendingPass.text,
      pendingPass.source,
      pendingPass.exchange,
      pendingPass.task,
      pendingPass.card,
    );
  if (!t.order) pendingPass = null;
  if (t.role && !t.order) linkRun(t, t.role, true);
  const l = layout(id);
  if (!t.order || !sessions.has(l.focus)) l.focus = sid;
  l.split = true;
  t.term.loadAddon(t.fit);
  t.term.open(t.host);
  watchCalls(t);
  t.term.onData((s) => {
    if (t.done) return;
    send('input', sid, s);
    sawEnter(t, s);
  });
  t.term.attachCustomKeyEventHandler((e) => {
    if (t.done || dialog.open || !finder.hidden || t.pane.hidden || active()?.sid !== sid)
      return false;
    if (e.ctrlKey && e.shiftKey && e.code === 'KeyC') {
      if (e.type === 'keydown') copy(t);
      return false;
    }
    if (e.ctrlKey && e.code === 'KeyV') return false;
    return !(e.altKey && ['Digit1', 'Digit2', 'Digit3', 'KeyF', 'KeyG', hasTasks() && 'KeyH'].includes(e.code));
  });
  t.host.addEventListener('focusin', () => {
    if (grid.length) {
      gridFocus = sid;
      showGridTarget();
      for (const v of sessions.values()) v.pane.classList.toggle('grid-focus', v.sid === sid);
      return;
    }
    if (l.focus !== sid) {
      l.focus = sid;
      sidebar();
      tabs
        .querySelectorAll('.tab')
        .forEach((el) => el.classList.toggle('on', +el.firstChild.dataset.id === sid));
    }
  });
  ro.observe(t.host);
  if (t.order) return orderStarted(t);
  edit = false;
  busy = false;
  draw();
  revealActive();
}
function copy(t) {
  let data = t.term.getSelection();
  if (!data) {
    let b = t.term.buffer.active;
    data = Array.from(
      { length: t.term.rows },
      (_, i) => b.getLine(b.viewportY + i)?.translateToString(true) || '',
    )
      .join('\n')
      .trimEnd();
  }
  if (!data) return notify('Nada para copiar.');
  const tmp = document.createElement('textarea');
  tmp.value = data;
  document.body.append(tmp);
  tmp.select();
  const ok = document.execCommand('copy');
  tmp.remove();
  t.term.focus();
  notify(ok ? 'Texto copiado.' : 'Selecione o texto e use Ctrl + Shift + C.');
}
function ended({ sid, code }) {
  const t = sessions.get(sid);
  if (!t) return;
  t.done = true;
  t.exit = code;
  attend(t, code ? 'failed' : 'ended');
  if (t.draft) clearDraft(t);
  const end = t.pane.querySelector('.ended');
  end.hidden = false;
  end.innerHTML = `${t.halted ? esc(t.halted) : code ? `Saiu com código ${code}` : 'Sessão encerrada'}<button class="secondary end" data-action="again" data-id="${sid}">Nova sessão</button>`;
  draw();
}
function removeSession(sid) {
  const t = sessions.get(sid);
  if (!t) return;
  if (!t.done) send('stop', sid);
  ro.unobserve(t.host);
  t.term.dispose();
  t.pane.remove();
  sessions.delete(sid);
  draw();
}
function choose() {
  if (home) {
    home = false;
    draw();
  }
  if (grid.length) actions['exit-grid']();
  if (!project()) return send('add');
  if (list().length >= 4)
    return notify('Até quatro terminais por projeto. Feche um para abrir outro.');
  edit = false;
  if (list().length) modalBox('pick', 'Nova sessão', picker(true));
  else draw();
}
function start(a, role) {
  if (!a?.exe || busy || !project() || list().length >= 4) return;
  busy = true;
  launch(current, a.id, {
    edit,
    role,
    measure: $('#meter-session')?.checked,
    handoff: pendingPass?.request,
    taskSource: pendingPass?.task,
    task: joinsTask(),
  });
  dismiss();
}
function settings() {
  const refocus = document.activeElement?.getAttribute('role') === 'switch' && document.activeElement.dataset.action;
  const toggle = (action, name, on, hint) =>
    `<div class="policy"><div class="policy-label"><b>${name}</b><span id="${action}-hint">${hint}</span></div>
 <button data-action="${action}" class="block end" role="switch" aria-checked="${on}" aria-label="${name}" aria-describedby="${action}-hint"><span>${on ? 'Ligado' : 'Desligado'}</span><i></i></button></div>`;
  if (modal !== 'settings') askBackup('info');
  modalBox(
    'settings',
    'Configurações',
    `<div class="row">Fonte do terminal${tool('Minus', 'minus', 'Diminuir', 0, 'end')}${font} px${tool('Plus', 'plus', 'Aumentar')}</div>
 ${toggle('notices', 'Avisos do Windows', notices, 'Ao ativar, o Windows pode mostrar o nome da IA e o evento mesmo em tela compartilhada. Projeto e conversa ficam de fora. O modo Não incomodar pode ocultar o aviso. A barra de tarefas continua sinalizando com a opção desligada.')}
 ${toggle('claude-bell', 'Sino do Claude Code', claudeBell, 'Pede um aviso pelo terminal apenas nas novas sessões. Desligado, mantém o comportamento da CLI.')}
 ${toggle('protect', 'Proteger conversas originais', shield, `Conversa que não nasceu no Órbita só abre como cópia. ${shieldLimit}`)}
 <div class="flex"><h3>Agentes instalados</h3><button data-action="detect" class="end quiet">${icon('RotateCw')}Verificar</button></div>
 <p>A detecção verifica o executável, sem consultar a conta.</p>
 ${agents.map((a) => `<div class="row">${logo(a.id)}<div><label>${a.name}</label><code>${esc(a.exe || 'Não encontrado nos locais conhecidos')}</code></div></div>`).join('')}
 <div class="line"></div>${backupSection()}
 <div class="line"></div><button class="spread" data-action="privacy">${icon('ShieldCheck')}Privacidade e permissões</button><button class="spread" data-action="exchanges">${icon('ArrowRight')}Trocas entre IAs</button><button class="spread" data-action="colab">${icon('Power')}Modelo no Colab</button><button class="spread" data-action="help">${icon('Keyboard')}Atalhos de teclado</button>`,
  );
  if (refocus) dialog.querySelector(`[data-action="${refocus}"]`)?.focus();
}
const providers = { codex: 'OpenAI', claude: 'Anthropic', agy: 'Google' };
let restrictions = {},
  checks = null;
function refreshChecks() {
  send('check_telemetry');
}
function privacy() {
  function option(a) {
    const check = checks?.[a.id];
    const enabled = !!restrictions['block_' + a.id];
    const state =
      {
        on: 'Ativada na configuração',
        off: 'Desativada na configuração',
        default: 'CLI sem preferência explícita',
        unknown: 'Não foi possível confirmar',
        account: 'Verifique na conta do Google',
      }[check?.metrics] || 'Verificando…';
    const title =
      a.id === 'codex'
        ? 'Métricas e exportadores do Codex'
        : 'Métricas e relatórios de erro do Claude Code';
    return `<div class="policy">
 ${logo(a.id)}<div class="policy-label"><b>${a.name}</b><span>${esc(state)}</span>
 ${check?.extra ? '<small class="warn">Há exportação adicional configurada.</small>' : ''}
 </div>${a.id === 'agy' ? '<code class="end">/config</code>' : `<button data-action="block" data-agent="${a.id}" class="block end" role="switch" aria-checked="${enabled}" aria-label="Bloquear telemetria de ${a.name}" title="${title}"><span>${enabled ? 'Bloqueio ligado' : 'Bloqueio desligado'}</span><i></i></button>`}
 </div>`;
  }
  const pos = dialog.open && modal === 'privacy' ? dialog.scrollTop : 0;
  modalBox(
    'privacy',
    'Privacidade',
    `
 <div class="privacy-heading flex"><h3>Bloquear telemetria nas novas sessões</h3>${tool('RotateCw', 'check', 'Verificar configuração local', 0, 'end')}</div>
 <p><b>Ligado pede à CLI que desative as métricas.</b> O bloqueio do Codex vem ligado em instalações novas. Ao atualizar da versão 0.7, mantemos sua escolha.</p>
 <div class="policies">${agents.map(option).join('')}</div>
 <p class="fine">Desligado mantém a preferência da CLI. O texto abaixo do nome mostra a configuração local. As sessões abertas continuam como estavam. Políticas e perfis podem mudar o resultado.</p>
 <div class="privacy-heading"><h3>Uso dos dados para treinamento</h3></div>
 <p>O bloqueio acima não altera o uso de conversas para treinamento. Clique para conferir a preferência na sua conta ou abrir o guia do AGY.</p>
 <div class="training">${[
   ['codex', 'ChatGPT pessoal', 'Controles de dados → desative “Melhorar o modelo para todos”.'],
   [
     'claude',
     'Claude pessoal',
     'Privacidade → desative o uso de conversas para melhorar o Claude.',
   ],
   [
     'agy',
     'Antigravity',
     'Na CLI, use /config e deixe Enable Telemetry em Off. A preferência fica na conta.',
   ],
 ]
   .map(
     ([key, name, explain]) =>
       `<button class="spread" data-action="privacy-link" data-agent="${key}" title="${key === 'agy' ? 'Abrir guia do Google' : 'Abrir configurações da conta no navegador'}"><span><b>${name}</b><small>${explain}</small></span>${icon('ArrowUpRight', 'end')}</button>`,
   )
   .join('')}</div>
 <details><summary>Dados locais e permissões</summary>
 <p>A medição opcional lê contadores nos registros da sessão vinculada. Continuar com outra IA lê trechos da conversa escolhida para revisão. O Órbita não guarda esses textos no relatório.</p>
 <p>Com ai-memory configurado, uma conversa nova pode receber o trabalho de outra tarefa da mesma pasta, mesmo de outra IA. O Órbita pede ao Claude e ao Codex que não deixem repasse ao fechar, sem parar a gravação. Uma conversa ainda aberta ou interrompida pode aparecer como recuperação. Subpastas da sua pasta de usuário ou do mesmo Git herdam a memória de cima. Telemetria e memória são independentes.</p>
 <p>O Órbita protege o cadastro e as preferências com a conta do Windows (DPAPI). Guarda só metadados das conversas importadas, como títulos, datas e vínculos. O backup, só quando você pede, guarda as conversas cifradas na pasta escolhida. O terminal guarda até 5.000 linhas de rolagem em memória. A verificação examina as configurações globais e as variáveis de telemetria conhecidas.</p>
 <p>Revisão pede leitura ao Codex e planejamento ao Claude e ao AGY. A trava de edição cobre o modo inicial dentro do painel. Permissões alteradas na CLI não são monitoradas. Desativar telemetria pode afetar recursos como controle remoto do Claude.</p></details>
 <p class="fine warn">As CLIs podem ler arquivos, salvar histórico e enviar contexto mesmo com a telemetria bloqueada. Use uma cópia sem segredos.</p>`,
  );
  dialog.scrollTop = pos;
}

function help() {
  modalBox(
    'help',
    'Atalhos de teclado',
    Object.entries({
      'Adicionar projeto': 'Ctrl O',
      'Buscar grupos, projetos e sessões': 'Ctrl K',
      'Mostrar ou recolher a barra': 'Ctrl B',
      'Nova sessão': 'Ctrl T',
      'Escolher IA no seletor': 'Alt 1 / 2 / 3',
      'Alternar foco e divisão': 'Alt F',
      'Grade entre projetos': 'Alt G',
      ...(hasTasks() ? { 'Onde parei': 'Alt H' } : {}),
      'Copiar seleção ou tela': 'Ctrl Shift C',
      'Colar no terminal': 'Ctrl V',
      'Ajustar fonte': 'Ctrl + / −',
    })
      .map(([k, v]) => `<div class="row">${k}<kbd>${v}</kbd></div>`)
      .join('') +
      '<h3>Troca de projeto</h3><p>Os terminais continuam em execução até você fechar a sessão ou sair do aplicativo.</p>',
  );
}
const actions = {
  ...groupActions,
  ...libraryActions,
  ...reportActions,
  ...changeActions,
  ...copyActions,
  ...passActions,
  ...exchangeActions,
  ...taskActions,
  ...homeActions,
  ...attentionActions,
  ...teamActions,
  ...assistActions,
  ...backupActions,
  ...orderActions,
  ...colabActions,
  add: (id = 0) => {
    dismiss();
    finder.hidden = true;
    search.value = '';
    sidebar();
    send('add', id);
  },
  collapse: () => {
    document.body.classList.toggle('hide');
    draw();
  },
  search: () => {
    document.body.classList.remove('hide');
    finder.hidden = !finder.hidden;
    search.value = '';
    draw();
    if (!finder.hidden) search.focus();
    else focusTerm();
  },
  select,
  tab,
  open: (id) => {
    dismiss();
    send('open', id);
  },
  help,
  settings,
  privacy: () => {
    checks = null;
    privacy();
    refreshChecks();
  },
  check: refreshChecks,
  block: (_, b) => {
    b.disabled = true;
    send('telemetry', 0, b.dataset.agent, { blocked: b.getAttribute('aria-checked') !== 'true' });
  },
  'privacy-link': (_, b) => send('privacy_link', 0, b.dataset.agent),
  details: settings,
  quota: quotaDialog,
  ...meterActions,
  dismiss,
  policy: policyDialog,
  detect: () => send('detect'),
  new: choose,
  start: (_, b) => start(agent(b.dataset.agent)),
  'codex-history': () => {
    if (busy || !project() || list().length >= 4 || !agent('codex')?.exe) return;
    busy = true;
    edit = false;
    launch(current, 'codex', { picker: true, edit: false, task: joinsTask() });
    dismiss();
  },
  split: () => {
    if (grid.length) return actions['session-focus'](gridFocus);
    layout().split = !layout().split;
    draw();
  },
  zoom: (sid) => {
    if (grid.length) return actions['session-focus'](sid);
    layout().focus = sid;
    actions.split();
  },
  edit: () => {
    edit = true;
    modal === 'pick' ? chooseMode() : draw();
  },
  review: () => {
    edit = false;
    modal === 'pick' ? chooseMode() : draw();
  },
  notices: () => send('notices', 0, '', { enabled: !notices }),
  'claude-bell': () => send('claude_bell', 0, '', { enabled: !claudeBell }),
  protect: () => {
    if (!shield) return send('protect', 0, '', { enabled: true });
    modalBox(
      'protect-off',
      'Desligar a proteção?',
      `<p>O Órbita volta a oferecer Continuar a original. O que você escrever entra na própria conversa antiga, mesmo em revisão, e isso não dá para desfazer.</p><p class="fine">Conversas em que você já escolheu a original voltam a abrir com um clique. Dá para ligar de novo quando quiser.</p>
 <div class="ops flex"><button class="primary" data-action="settings">Manter ligada</button><button class="danger" data-action="protect-off">Desligar</button></div>`,
    );
  },
  'protect-off': () => {
    send('protect', 0, '', { enabled: false, confirmed: true });
    dismiss();
  },
  minus: () => send('font', font - 1),
  plus: () => send('font', font + 1),
  copy: (sid) => copy(sessions.get(sid)),
  close: (sid) => {
    const t = sessions.get(sid);
    if (!t) return;
    if (t.done) return removeSession(sid);
    const p = project(t.id);
    const stage = liveSession(p.id, currentRun(p)) === t ? roles[p.team.stage] : '';
    modalBox(
      'stop',
      'Encerrar ' + t.label + '?',
      `<p>O processo será interrompido. Alterações já feitas nos arquivos serão mantidas.</p>${stage ? `<p class="warn">A etapa ${stage} está em andamento neste terminal. Se encerrar, use Recuperar etapa para continuar.</p>` : ''}<div class="ops flex"><button data-action="dismiss">Cancelar</button><button class="secondary danger" data-action="stop" data-id="${sid}">Encerrar sessão</button></div>`,
    );
  },
  stop: (sid) => {
    dismiss();
    removeSession(sid);
  },
  again: (sid) => {
    removeSession(sid);
    choose();
  },
  menu: (id) => {
    const p = project(id);
    modalBox(
      'menu',
      p.name,
      `<p style="overflow-wrap:anywhere;user-select:text">${esc(p.path)}</p>` +
        [
          ['open', 'FolderOpen', 'Abrir no Explorador'],
          ['refresh-chats', 'BookOpen', 'Importar conversas do Claude'],
          ['move-project', 'ArrowRight', 'Mover para grupo'],
          [
            'sort-sessions',
            'Settings2',
            p.sort_sessions ? 'Sessões por ordem de abertura' : 'Ordenar sessões de A a Z',
          ],
          ['pin', p.pin ? 'PinOff' : 'Pin', p.pin ? 'Desafixar' : 'Fixar no topo'],
          ['policy', 'ShieldCheck', 'IAs permitidas'],
          ['rename', 'Pencil', 'Renomear no painel'],
          ['remove', 'Trash2', 'Remover da lista'],
        ]
          .map(
            ([op, s, label]) =>
              `<button data-action="${op}" data-id="${id}" class="spread ${op === 'remove' ? 'danger' : ''}">${icon(s)}${label}</button>`,
          )
          .join(''),
    );
  },
  'sort-sessions': (id) => {
    dismiss();
    send('sort_sessions', id);
  },
  pin: (id) => {
    dismiss();
    send('pin', id);
  },
  rename: (id) => {
    modalBox(
      'rename',
      'Renomear no painel',
      `<p>O nome da pasta no disco continua igual.</p><input maxlength="65" aria-label="Nome" value="${esc(project(id).name)}"><div class="ops flex"><button class="primary" data-action="save" data-id="${id}">Salvar</button></div>`,
    );
    $('dialog input').select();
  },
  save: (id) => {
    let v = $('dialog input').value.trim();
    if (v) {
      send('rename', id, v);
      dismiss();
    }
  },
  remove: (id) => {
    if (list(id).length) {
      dismiss();
      return notify('Feche os terminais do projeto antes de removê-lo.');
    }
    modalBox(
      'remove',
      'Remover da lista?',
      `<p>Os arquivos continuarão no disco.</p><div class="ops flex"><button data-action="dismiss">Cancelar</button><button data-action="forget" data-id="${id}" class="secondary danger">Remover</button></div>`,
    );
  },
  forget: (id) => {
    dismiss();
    layouts.delete(id);
    send('remove', id);
  },
};
function chooseMode() {
  modalBox('pick', 'Nova sessão', picker(true));
}
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-action]');
  if (b && !b.disabled) actions[b.dataset.action]?.(Number(b.dataset.id) || 0, b);
});
search.oninput = sidebar;
document.addEventListener(
  'keydown',
  (e) => {
    const key = e.key.toLowerCase();
    if (dialog.open && modal !== 'pick') {
      if (key === 'enter' && modal === 'rename' && e.target.tagName === 'INPUT')
        $('dialog [data-action=save]').click();
      return;
    }
    if (e.altKey && ['1', '2', '3'].includes(key) && (modal === 'pick' || (!intro.hidden && !home))) {
      e.preventDefault();
      start(agents[+key - 1]);
      return;
    }
    if (dialog.open) return;
    if (e.altKey && key === 'g' && sessions.size >= 2) {
      e.preventDefault();
      grid.length ? actions['exit-grid']() : gridPick();
      return;
    }
    if (e.altKey && !e.ctrlKey && key === 'h' && hasTasks()) {
      e.preventDefault();
      goHome();
      return;
    }
    if (!finder.hidden && key === 'escape') {
      actions.search();
      return;
    }
    if (e.target === search && key === 'enter') {
      // Sem isto, o mesmo Enter aciona o botão Fechar da janela que o clique abre.
      e.preventDefault();
      // Conversa fechada fica de fora: buscar só navega, e retomar pede um clique.
      const rows = [...rail.querySelectorAll('[data-action=select], .sub:not([data-link])')];
      const hit = rows.find((el) =>
        normalize(el.textContent).includes(normalize(search.value.trim())),
      );
      (hit || rows[0])?.click();
      return;
    }
    const op =
      e.ctrlKey && key === '+'
        ? 'plus'
        : e.ctrlKey && !e.shiftKey
          ? { o: 'add', k: 'search', t: 'new', b: 'collapse', '=': 'plus', '-': 'minus' }[key]
          : e.altKey && key === 'f' && !home
            ? 'split'
            : null;
    if (op) {
      e.preventDefault();
      e.stopPropagation();
      actions[op]();
    }
  },
  true,
);
window.terminalBytes = (sid, data) => {
  const t = sessions.get(sid);
  if (!t) return;
  t.lastOutput = Date.now();
  t.term.write(
    new Uint8Array(data),
    t.agent === 'codex' && (t.metering || t.check || linkOf(t)) ? () => codexFooter(t) : undefined,
  );
};
setInterval(() => {
  if (grid.length) for (const sid of grid) activityLabel(sessions.get(sid));
}, 1500);
window.receive = (m) => {
  if (m.type === 'draft_queued') return draftQueued(m);
  if (m.type === 'draft_failed') {
    const draft = sessions.get(m.sid)?.draft;
    if (draft && m.request && draft.request === m.request) {
      delete draft.request;
      if (modal === 'draft' && Number($('#summary')?.dataset.sid) === m.sid)
        $('#summary').oninput();
      notify(m.text);
    }
    return;
  }
  if (m.type === 'colab' || m.type === 'colab_login') return receiveColab(m);
  if (m.type === 'version') return receiveVersion(m);
  if (m.type === 'changes') return receiveChanges(m);
  if (m.type.startsWith('backup')) return receiveBackup(m);
  if (m.type === 'copies') {
    receiveCopies(m.copies);
    return draw();
  }
  if (m.type === 'copy_done') return copyDone(m);
  if (m.type === 'copy_note') return notify(m.text);
  if (m.type === 'exchanges') return receiveExchanges(m);
  if (m.type === 'tasks') return receiveTasks(m);
  if (m.type === 'orders') return receiveOrders(m);
  if (m.type === 'orders_close') return removeSession(m.sid);
  if (m.type === 'counted') return receiveCount(m);
  if (m.type === 'excerpt') return receiveExcerpt(m);
  if (m.type === 'meter_dir') {
    if (meter?.id === m.id) meter.path = m.path;
    return;
  }
  if (m.type === 'meter' || m.type === 'meter_done') return meterEvent(m);
  if (m.type === 'quota') {
    if (m.agent === 'claude') {
      if (!meter || m.token !== meter.id) return;
      endMeter();
    }
    quotaUpdate(m.agent, m.data, m.error);
    return;
  }
  if (m.type === 'report') return renderReport(m);
  if (m.type === 'claude_refreshed') {
    if (modal === 'loading') {
      modal = '';
      dismiss();
    }
    showArchived = false;
    draw();
    notify(
      `${m.found} de ${chats.length} conversas verificadas · ${m.changed} com alteração no arquivamento. ${m.found < chats.length ? 'Atalhos não encontrados foram mantidos.' : 'Grupos e nomes locais preservados.'}`,
    );
    return;
  }
  if (m.type === 'claude_loading') {
    modalBox('loading', 'Claude Code', '<p>Buscando conversas locais…</p>');
    return;
  }
  if (m.type === 'claude_preview') {
    if (modal === 'loading') importChats(m.scan);
    return;
  }
  if (m.type === 'telemetry_status') {
    checks = m.status;
    if (modal === 'privacy') privacy();
    return;
  }
  if (m.type === 'scan' || m.type === 'scan_cancelled') {
    scanning = false;
    if (m.type === 'scan') preview(m);
    return;
  }
  if (m.type === 'started') {
    started(m);
    if (showLibrary && m.original)
      rail.querySelector('.chatline.current')?.scrollIntoView({ block: 'nearest' });
    return;
  }
  if (m.type === 'notice') {
    noticeClicked(m.id);
    return;
  }
  if (m.type === 'halted') {
    const t = sessions.get(m.sid);
    if (t) t.halted = m.text;
    notify(m.text);
    return;
  }
  if (m.type === 'done') {
    ended(m);
    return;
  }
  if (m.type === 'error') {
    if (suggestionForm) suggestionForm.waiting = false;
    returnToMap = false;
    revealNode = '';
    pendingPass = waitingLaunch = arrival = null;
    copyRefused();
    scanning = false;
    busy = false;
    dismiss();
    notify(m.text);
    draw();
    return;
  }
  if (m.type === 'state') {
    document.querySelector('#edition').hidden = !m.beta;
    const changed = current !== m.store.last || projects.length !== m.store.projects.length;
    groups = m.store.groups || [];
    loadTree(m.store);
    for (const t of sessions.values()) {
      const n = treeById.get(t.original);
      if (t.agent === 'claude' && n && n.project === t.id && !t.customLabel && t.label !== n.title) {
        t.label = n.title;
        const title = t.pane.querySelector('.top .cut');
        if (title) title.textContent = title.title = t.label;
      }
    }
    resizeRail(m.store.width || 284);
    restrictions = { block_codex: !!m.store.block_codex, block_claude: !!m.store.block_claude };
    projects = m.store.projects;
    policies = m.policy || {};
    memoryScope = m.memory || null;
    exchanges = m.exchanges;
    if (m.tasks) taskBoard = m.tasks;
    if (m.copies) receiveCopies(m.copies);
    if ('orders' in m) round = m.orders;
    discardReports();
    discardReviews();
    agents = m.agents;
    modelCatalog = m.models || [];
    favoritePlan = m.store.favorite || null;
    if (current !== m.store.last) edit = home = false;
    current = m.store.last;
    firstScreen();
    syncDrafts();
    font = m.store.font || 15;
    claudeBell = m.store.claude_bell === true;
    notices = m.store.windows_notices === true;
    shield = m.store.open_originals !== true;
    if (!notices) pendingNotice = null;
    for (const t of sessions.values())
      if (t.term.options.fontSize !== font) t.term.options.fontSize = font;
    draw();
    if (changed) revealActive();
    revealArranged();
    if (modal === 'privacy') privacy();
    if (modal === 'settings') settings();
    if (modal === 'forget-runs') runReport();
    if (['measure', 'check', 'cancel-run', 'recover'].includes(modal)) {
      if (modal === 'check' && teamOf().stage === 'done') runReport();
      else teamMap();
    } else if (
      (modal === 'team' && (!mapState?.advice || !suggestionForm || changed)) ||
      modal === 'restart'
    )
      teamMap();
    if (modal === 'role') roleDialog(editingRole);
    resumeLaunch();
    arrived();
  }
};
send('ready');
