'use strict';
let chats = [],
  showArchived = false,
  showLibrary = false;

const chatDate = (c) =>
  c.at
    ? new Date(c.at)
        .toLocaleDateString('pt-BR', { day: '2-digit', month: 'short' })
        .replace(' de ', ' ')
    : '';
const liveChat = (c) => list(c.project).find((t) => !t.done && t.agent === 'claude' && t.original === c.uuid);

// Resolve just the parents within the current selection. Invalid or missing
// links remain roots. A depth bound prevents malformed metadata from recursing.
function forest(items, q, render, order) {
  const map = new Map(items.map((c) => [c.uuid, c])),
    children = new Map();
  for (const c of items) {
    let p = map.get(c.parent),
      ptr = p;
    for (let i = 0; ptr; i++) {
      if (ptr === c || i >= 12) {
        p = null;
        break;
      }
      ptr = map.get(ptr.parent);
    }
    const id = p?.uuid || '';
    if (!children.has(id)) children.set(id, []);
    children.get(id).push(c);
  }
  if (order) for (const [id, rows] of children) order(id, rows);
  function tree(id, depth, all) {
    return (children.get(id) || [])
      .map((c) => {
        const hit =
          all ||
          normalize(
            [
              c.title,
              c.originalTitle,
              c.path || project(c.project)?.path,
              project(c.project)?.name,
            ].join(' '),
          ).includes(q);
        const sub = tree(c.uuid, depth + 1, hit);
        return hit || sub ? render(c, depth, sub) : '';
      })
      .join('');
  }
  return tree('', 0, !q);
}
let treeItems = [],
  treeById = new Map(),
  revealNode = '';
let sortChats = false;
const naturalTitle = new Intl.Collator('pt-BR', { numeric: true, sensitivity: 'base' });
function orderedBranch(id) {
  let n = treeById.get(id);
  for (let i = 0; n && i <= 12; i++) {
    if (typeof n.sort === 'boolean') return n.sort;
    n = treeById.get(n.parent);
  }
  return sortChats;
}
function sortRows(id, rows) {
  const byName = orderedBranch(id);
  rows.sort(
    (a, b) =>
      Number(!!b.pin) - Number(!!a.pin) || (byName ? naturalTitle.compare(a.title, b.title) : 0),
  );
}
function loadTree(store) {
  sortChats = !!store.sort_chats;
  const raw = store.chats || [],
    byId = new Map(raw.map((c, i) => [c.uuid, i]));
  const nodes = store.library || raw.map((c) => ({ id: c.uuid, parent: c.parent || '' }));
  chats = raw.map((c) => ({ ...c, originalTitle: c.title }));
  treeItems = nodes.map((n, index) => {
    const i = byId.get(n.id),
      c = chats[i];
    const entry = {
      ...n,
      uuid: n.id,
      i,
      index,
      group: !c,
      title: n.alias || c?.title || '',
      project: c?.project,
      originalTitle: c?.title,
    };
    if (c) {
      c.title = entry.title;
      c.sourceArchived = !!c.archived;
      c.archived = c.sourceArchived || !!n.archived_here;
    }
    return entry;
  });
  treeById = new Map(treeItems.map((n) => [n.uuid, n]));
}
function arrange(action, key = '', value = '') {
  if (dialog.open) dismiss();
  if (
    [
      'create',
      'collect',
      'move',
      'before',
      'after',
      'pin',
      'rename',
      'original',
      'reveal',
    ].includes(action)
  ) {
    revealNode = action === 'create' ? 'new' : key;
    search.value = '';
    finder.hidden = true;
    showLibrary = true;
  }
  send('library', 0, key, { action, value });
}
function revealArranged() {
  if (!revealNode) return;
  const row = treeById.get(revealNode) || (revealNode === 'new' ? treeItems[0] : null);
  revealNode = '';
  if (row)
    rail.querySelector(`.chatline[data-node="${row.index}"]`)?.scrollIntoView({ block: 'nearest' });
}
function chatPath(n) {
  const a = [];
  while (n && a.length <= 12 && !a.includes(n)) {
    a.unshift(n);
    n = treeById.get(n.parent);
  }
  return a;
}
function visibleChats() {
  if (showArchived) return treeItems;
  const hidden = new Set(chats.filter((c) => c.archived && !liveChat(c)).map((c) => c.uuid));
  if (!hidden.size) return treeItems;
  return treeItems
    .filter((n) => !hidden.has(n.uuid))
    .map((n) => {
      let parent = n.parent;
      for (let depth = 0; depth < 13 && hidden.has(parent); depth++)
        parent = treeById.get(parent)?.parent || '';
      return parent === n.parent ? n : { ...n, parent };
    });
}
function libraryRows(q) {
  const visible = visibleChats();
  const count = visible.filter((n) => !n.group).length;
  if (!treeItems.length) showLibrary = false;
  const btn = $('#library');
  btn.innerHTML = showLibrary
    ? `${icon('Folders')}Voltar aos projetos`
    : `${logo('claude')}${treeItems.length ? 'Conversas do Claude' : 'Importar do Claude'}${chats.length ? `<small class="end">${count}</small>` : ''}`;
  $('#nav-title').textContent = showLibrary ? 'Claude Code' : 'Projetos';
  $('.project-head [data-action=group-new]').hidden = showLibrary;
  $('#manage-chats').hidden = $('#new-chat-group').hidden = !showLibrary;
  $('#sync-chats').hidden = !showLibrary || !chats.length;
  if (!showLibrary && !q) return '';
  const html = forest(
    visible,
    q,
    (n, depth, sub) => {
      const c = chats[n.i],
        live = c && liveChat(c),
        open = !!q || !n.collapsed;
      const title = n.group ? n.title : `${n.title} · ${project(c.project)?.path} · ${chatDate(c)}`;
      const mark = n.group
        ? icon(open ? 'FolderOpen' : 'Folder', 'folder-mark')
        : depth === 0
          ? logo('claude')
          : '';
      return `<div class="chatline ${live && live === active() ? 'current' : ''} ${n.group ? 'chat-group' : ''}" data-kind="chat" data-node="${n.index}">
      ${sub ? `<button class="twist" data-action="fold" data-id="${n.index}" aria-expanded="${open}" aria-label="${open ? 'Recolher' : 'Expandir'}">${icon(open ? 'ChevronDown' : 'ChevronRight')}</button>` : '<i class="twig"></i>'}
      <button draggable="true" data-action="${n.group ? (sub ? 'fold' : 'chat-menu') : 'chat'}" class="sub" data-id="${n.group ? n.index : n.i}" title="${esc(title)}">${mark}<span class="cut">${esc(n.title)}</span>${n.pin ? icon('Pin', 'fixed-chat') : ''}${live ? '<i class="end dot"></i>' : c?.archived ? '<small class="end">arq.</small>' : ''}</button>
      ${tool('Ellipsis', 'chat-menu', n.group ? 'Opções do grupo' : 'Organizar conversa', n.index)}</div>${sub && open ? `<div class="nested">${sub}</div>` : ''}`;
    },
    sortRows,
  );
  const toggle =
    showLibrary && !q && chats.some((c) => c.archived)
      ? `<button class="archive-toggle quiet" data-action="toggle-archived">${showArchived ? 'Ocultar' : 'Mostrar'} arquivadas (${chats.filter((c) => c.archived).length})</button>`
      : '';
  return html && !showLibrary
    ? `<div class="section result-label">Claude Code</div>${html}`
    : html + toggle;
}
function newChatGroup(key = '') {
  renameItem(
    'Criar grupo de conversas',
    'Arraste conversas para este grupo. As pastas do projeto continuam iguais.',
    '',
    (v) => arrange('create', key, v),
  );
}
function chatMenu(index) {
  const n = treeItems[index];
  if (!n) return;
  const siblings = orderedBranch(n.parent)
      ? []
      : treeItems.filter((x) => x.parent === n.parent && !!x.pin === !!n.pin),
    i = siblings.indexOf(n);
  const options = [
    ...(!n.group
      ? [
          ['copy', 'Copy', 'Continuar numa cópia'],
          ['handoff', 'ArrowRight', 'Continuar com outra IA'],
        ]
      : []),
    ...(!n.group && (n.archived_here || !chats[n.i].sourceArchived)
      ? [['archive', 'Folder', n.archived_here ? 'Desarquivar no Órbita' : 'Arquivar no Órbita']]
      : []),
    ...(btwRows(n).length > 1
      ? [['batch', 'Folders', `Arquivar os btw deste nível (${btwRows(n).length})`]]
      : []),
    ['pin', n.pin ? 'PinOff' : 'Pin', n.pin ? 'Desafixar' : 'Fixar no topo deste nível'],
    ['name', 'Pencil', 'Renomear no Órbita'],
    ...(!n.group && n.alias ? [['original', 'RotateCw', 'Restaurar nome do Claude']] : []),
    ['move', 'ArrowRight', 'Mover para…'],
    ...(n.group || treeItems.some((x) => x.parent === n.uuid)
      ? [
          [
            'sort',
            'Settings2',
            orderedBranch(n.uuid)
              ? 'Voltar à ordem manual neste ramo'
              : 'Ordenar este ramo de A a Z',
          ],
        ]
      : []),
    ...(chats.length ? [['collect', 'Folders', 'Trazer conversas para cá']] : []),
    ...(i > 0 ? [['up', 'ChevronRight', 'Subir uma posição']] : []),
    ...(i < siblings.length - 1 ? [['down', 'ChevronDown', 'Descer uma posição']] : []),
    ['create', 'FolderPlus', 'Criar subgrupo'],
    ['remove', 'Trash2', n.group ? 'Desfazer grupo' : 'Retirar atalho'],
  ];
  modalBox(
    'chat-options',
    n.title,
    `<p>${n.group ? 'Grupo local' : esc(project(n.project)?.name)} · Só muda no Órbita.</p><div class="chat-options">${options.map(([op, s, label]) => `<button class="spread ${op === 'remove' ? 'danger' : ''}" data-organize="${op}">${icon(s)}${label}</button>`).join('')}</div>`,
  );
  $('.chat-options').onclick = (e) => {
    const op = e.target.closest('button')?.dataset.organize;
    if (!op) return;
    const key = n.uuid;
    if (op === 'copy') return openChat(n.i, true);
    if (op === 'handoff') return continueChat(n);
    if (op === 'batch') return archiveBtw(btwRows(n));
    if (op === 'archive') {
      if (n.archived_here && chats[n.i].sourceArchived)
        notify('O atalho continua arquivado no Claude.');
      else if (!n.archived_here && liveChat(chats[n.i]))
        notify('O atalho ficará oculto ao encerrar a sessão.');
      return arrange(n.archived_here ? 'unarchive' : 'archive', '', [key]);
    }
    if (op === 'name')
      return renameItem(
        n.group ? 'Renomear grupo' : 'Renomear conversa',
        'O nome muda apenas no Órbita.',
        n.title,
        (v) => arrange('rename', key, v),
      );
    if (op === 'move') return moveChat(n);
    if (op === 'sort') return arrange('sort', key, orderedBranch(key) ? 'manual' : 'az');
    if (op === 'collect') return collectChats(n);
    if (op === 'up') return arrange('before', key, siblings[i - 1].uuid);
    if (op === 'down') return arrange('after', key, siblings[i + 1].uuid);
    if (op === 'create') return newChatGroup(key);
    if (op === 'remove') {
      modalBox(
        'remove-chat',
        n.group ? 'Desfazer grupo?' : 'Retirar atalho?',
        `<p>${esc(n.title)} sairá da lista. Os itens dentro dele sobem um nível. O histórico no Claude e as sessões abertas ficam como estão.</p><div class="ops flex"><button data-action="dismiss">Cancelar</button><button class="secondary danger" id="confirm-unlink">${n.group ? 'Desfazer grupo' : 'Retirar atalho'}</button></div>`,
      );
      $('#confirm-unlink').onclick = () => {
        dismiss();
        if (n.group) arrange('ungroup', key);
        else send('claude_forget', 0, key);
      };
      return;
    }
    arrange(op, key);
  };
}
function btwRows(node) {
  return treeItems.filter(
    (n) =>
      !n.group &&
      !chats[n.i].archived &&
      /^\s*\/?btw\s*[:：]/i.test(n.originalTitle) &&
      (!node || (n.parent === node.parent && /^\s*\/?btw\s*[:：]/i.test(node.originalTitle))),
  );
}
function archiveBtw(items) {
  modalBox(
    'batch-archive',
    'Arquivar conversas btw?',
    `<p>Confira os atalhos. Isso só muda a lista do Órbita. Sessões abertas continuam visíveis até serem encerradas.</p>
     <div class="destinations">${items.map((n, i) => `<label class="balance-choice"><input type="checkbox" value="${i}" checked><span class="cut" title="${esc(n.title)}">${esc(n.title)}</span><small class="end">${esc(project(n.project)?.name)}</small></label>`).join('')}</div>
     <div class="ops flex"><button data-action="dismiss">Cancelar</button><button id="archive-confirm" class="primary"></button></div>`,
  );
  const selected = () =>
    [...dialog.querySelectorAll('input:checked')].map((el) => items[+el.value].uuid);
  const b = $('#archive-confirm');
  const update = () => {
    b.disabled = !selected().length;
    b.textContent = `Arquivar (${selected().length})`;
  };
  $('.destinations').onchange = update;
  b.onclick = () => arrange('archive', '', selected());
  update();
}
function moveChat(node) {
  const choices = treeItems
    .filter((n) => !chatPath(n).includes(node))
    .map((n) => ({
      ...n,
      path: chatPath(n)
        .map((x) => x.title)
        .join(' / '),
    }))
    .sort((a, b) => Number(b.group) - Number(a.group) || a.path.localeCompare(b.path, 'pt-BR'));
  choices.unshift({ uuid: '', group: true, path: 'Na raiz das conversas' });
  modalBox(
    'move',
    'Mover conversa ou grupo',
    `<p>${esc(node.title)} · Leva junto todos os itens dentro dele.</p><input id="filter-chat" type="search" placeholder="Buscar grupo ou conversa" aria-label="Buscar destino"><div class="destinations"></div>`,
  );
  const render = () => {
    const q = normalize($('#filter-chat').value.trim());
    $('dialog .destinations').innerHTML =
      choices
        .map((n, i) =>
          normalize(n.path).includes(q)
            ? `<button class="spread" data-dest="${i}" title="${esc(n.path)}" ${n.uuid === node.parent ? 'disabled' : ''}>${n.group ? icon('Folder') : logo('claude')}<span class="cut">${esc(n.path)}</span>${n.uuid === node.parent ? icon('Check', 'end') : ''}</button>`
            : '',
        )
        .join('') || '<p>Nenhum destino encontrado.</p>';
  };
  $('#filter-chat').oninput = render;
  $('dialog .destinations').onclick = (e) => {
    const b = e.target.closest('[data-dest]');
    if (b && !b.disabled) arrange('move', node.uuid, choices[+b.dataset.dest].uuid);
  };
  render();
  $('#filter-chat').focus();
}
function chatTarget(e) {
  const row = e.target.closest('.chatline,.project-head'),
    item = treeItems[dragged.id];
  if (!row || !item) return null;
  if (row === rootDrop) return { row, action: 'move', dest: '' };
  const dest = treeItems[+row.dataset.node];
  if (!dest || chatPath(dest).includes(item)) return null;
  const rect = row.getBoundingClientRect(),
    ratio = (e.clientY - rect.top) / rect.height;
  const action = ratio < 0.28 ? 'before' : ratio > 0.72 ? 'after' : 'move';
  if (action !== 'move' && (orderedBranch(dest.parent) || !!item.pin !== !!dest.pin)) return null;
  return { row, action, dest: dest.uuid };
}

function recent(p) {
  const top = chats
    .filter((c) => c.project === p.id && (showArchived || !c.archived || liveChat(c)))
    .slice(0, 3);
  if (!top.length) return '';
  return `<div class="recent"><div class="flex"><b>Recentes no Claude Code</b><button class="end quiet" data-action="refresh-chats" data-id="${p.id}">${icon('RotateCw')}Atualizar</button></div>${top.map((c) => `<button data-action="chat" data-id="${chats.indexOf(c)}" title="${esc(c.title)}">${logo('claude')}<span class="cut">${esc(c.title)}</span><small class="end">${liveChat(c) ? 'Aberta' : chatDate(c)}</small></button>`).join('')}</div>`;
}
function importChats(scan) {
  const items = scan.items.map((c, i) => ({ ...c, i })),
    old = new Set(chats.map((c) => c.uuid)),
    sel = new Set();
  const archived = items.filter((c) => c.archived).length;
  modalBox(
    'library',
    'Importar do Claude Code',
    `<p class="src-path" title="${esc(scan.root)}">${icon('FolderOpen')}<span class="cut">${esc(scan.root)}</span></p>
 <p>Escolha conversas do aplicativo Claude. O Órbita guarda atalhos e cadastra as pastas correspondentes. As mensagens ficam com o Claude.</p>
 ${
   items.length
     ? `<input type="search" id="qchat" aria-label="Filtrar por nome ou pasta" placeholder="Filtrar por nome ou pasta">
 <div class="chat-tools flex"><label><input type="checkbox" id="archived" ${archived ? '' : 'disabled'}> Arquivadas (${archived})</label><button class="end quiet" id="mark"></button></div>
 <div id="preview-tree"></div>`
     : '<p class="empty-library">Nenhuma conversa compatível nesta pasta. Tente outra pasta ou use /resume no terminal do Claude Code.</p>'
 }
 <p class="fine">${scan.unavailable ? `${scan.unavailable} com pasta ou histórico indisponível. ` : ''}Reimportar atualiza os itens marcados. Nada é enviado a uma IA.</p>
 <div class="ops flex"><button data-action="dismiss">Cancelar</button><button class="primary" disabled id="link">Importar</button></div>`,
  );
  if (!items.length) return;
  const tree = $('#preview-tree'),
    submit = $('#link'),
    mark = $('#mark'),
    q = $('#qchat'),
    archive = $('#archived');
  function boxes() {
    return [...tree.querySelectorAll('input')];
  }
  function count() {
    const all = boxes();
    mark.disabled = !all.length;
    mark.textContent =
      all.length && all.every((b) => b.checked) ? 'Desmarcar visíveis' : 'Marcar visíveis';
    submit.disabled = !sel.size;
    submit.textContent = sel.size ? `Importar (${sel.size})` : 'Importar';
  }
  function update() {
    tree.innerHTML =
      forest(
        items.filter((c) => archive.checked || !c.archived),
        normalize(q.value.trim()),
        (c, d, sub) => {
          const folder = c.path.split(/[\\/]/).pop();
          return `<label title="${esc(c.title + ' · ' + c.path)}" style="padding-left:${10 + 14 * Math.min(d, 7)}px"><input type="checkbox" value="${c.i}" ${sel.has(c.i) ? 'checked' : ''}>${d ? icon('CornerDownLeft', 'elbow') : logo('claude')}<span class="cut">${esc(c.title)}</span><small class="end cut">${c.archived ? 'Arq. · ' : ''}${old.has(c.uuid) ? '✓ ' : ''}${esc(folder)}</small></label>${sub}`;
        },
      ) || '<p class="none">Sem resultados neste filtro.</p>';
    count();
  }
  tree.onchange = (e) => {
    const b = e.target;
    sel[b.checked ? 'add' : 'delete'](+b.value);
    count();
  };
  mark.onclick = () => {
    const rows = boxes(),
      wanted = rows.some((b) => !b.checked);
    for (const b of rows) {
      b.checked = wanted;
      sel[wanted ? 'add' : 'delete'](+b.value);
    }
    count();
  };
  q.oninput = update;
  archive.onchange = () => {
    if (!archive.checked) for (const c of items) if (c.archived) sel.delete(c.i);
    update();
  };
  submit.onclick = () => {
    modal = '';
    dismiss();
    dialog.replaceChildren();
    showLibrary = true;

    search.value = '';
    finder.hidden = true;
    rail.scrollTop = 0;
    if (items.some((c) => c.archived && sel.has(c.i))) showArchived = true;
    send('claude_import', 0, '', { indices: [...sel] });
  };
  update();
}
/// `copy` vem do menu da conversa: abre a escolha mesmo com a original aberta.
function openChat(i, copy) {
  const c = chats[i];
  if (!c) return;
  if (
    chatPath(treeById.get(c.uuid))
      .slice(0, -1)
      .some((n) => n.collapsed)
  )
    send('library', 0, c.uuid, { action: 'reveal' });
  const t = liveChat(c);
  if (t && copy !== true) {
    dismiss();
    tab(t.sid);
    return;
  }
  const p = project(c.project),
    a = agent('claude'),
    known = taskOf(p.id)?.links.find((l) => l.agent === 'claude' && l.native === c.uuid);
  modalBox(
    'continue',
    'Continuar no Claude Code',
    `<div class="chat-name flex">${logo('claude')}<b>${esc(c.title)}</b></div>
 <p class="chat-path">${esc(p.path)}</p>
 ${continueOptions('claude', !!t, (isBorn(c.uuid) || known?.direct) && copy !== true, c.uuid)}
 <label class="choice"><input id="write-chat" type="checkbox"><span>Permitir edição<small>Desmarcado inicia em planejamento.</small></span></label>
 <p class="fine">A CLI pode enviar contexto à Anthropic. O Órbita não repassa a conversa para outras IAs.</p>
 ${!a?.exe ? '<p class="warn">Claude Code não encontrado.</p>' : !agentOk('claude', p.id) ? `<p class="warn">${esc(blockedText('claude', p.id))}.</p>` : list(p.id).length >= 4 ? '<p class="warn">Feche um dos quatro terminais desse projeto.</p>' : ''}
 <div class="ops flex"><button class="danger" data-action="forget-chat" data-id="${i}">Retirar atalho</button>${taskOf(p.id) && !known ? `<button data-action="task-chat" data-id="${p.id}" data-chat="${c.uuid}" title="${esc(taskOf(p.id).title)}">Incluir na tarefa</button>` : ''}<button class="primary" id="resume-chat" ${!a?.exe || !agentOk('claude', p.id) || list(p.id).length >= 4 || busy ? 'disabled' : ''}>Continuar</button></div>`,
  );
  $('#resume-chat').onclick = () => {
    if (busy) return;
    const fork = wantsCopy(),
      write = $('#write-chat').checked;
    dismiss();
    select(p.id);
    busy = true;
    launch(p.id, 'claude', { resume: c.uuid, fork, edit: write });
  };
}
const libraryActions = {
  library: () => {
    if (!treeItems.length) return send('claude_scan');
    showLibrary = !showLibrary;
    finder.hidden = true;
    search.value = '';
    sidebar();
    rail.scrollTop = 0;
  },
  'manage-chats': () =>
    modalBox(
      'links',
      'Conversas do Claude',
      `<p>Arraste para o centro de um item para colocar dentro dele, ou para a borda para reordenar. Use os três pontos para fixar, renomear ou mover. Só muda no Órbita.</p>
  <button class="spread" data-action="chat-group">${icon('FolderPlus')}Criar grupo</button>
  ${btwRows().length ? `<button class="spread" data-action="archive-btw">${icon('Folders')}Arquivar conversas btw… (${btwRows().length})</button>` : ''}
  <button class="spread" data-action="sort-chats">${icon('Settings2')}${sortChats ? 'Voltar à ordem manual em toda a árvore' : 'Ordenar toda a árvore de A a Z'}</button>
  <button class="spread" data-action="collapse-chats">${icon('ChevronRight')}Recolher tudo</button>
  <button class="spread" data-action="expand-chats">${icon('ChevronDown')}Expandir tudo</button>
 <button class="spread" data-action="sync-chats" ${chats.length ? '' : 'disabled'}>${icon('RotateCw')}Atualizar do Claude</button>
  ${chats.some((c) => c.archived) ? `<button class="spread" data-action="toggle-archived">${icon('Eye')}${showArchived ? 'Ocultar' : 'Mostrar'} arquivadas</button>` : ''}
 <button class="spread" data-action="refresh-chats">${icon('RotateCw')}Importar ou atualizar por pasta</button>
 <button class="spread danger" data-action="clear-chats">${icon('Trash2')}Retirar todos os atalhos</button>`,
    ),
  'archive-btw': () => archiveBtw(btwRows()),
  'sync-chats': () => {
    dismiss();
    send('claude_refresh');
  },
  'toggle-archived': () => {
    dismiss();
    showArchived = !showArchived;
    sidebar();
  },
  'refresh-chats': (id) => {
    dismiss();
    send('claude_scan', id);
  },
  'clear-chats': () =>
    modalBox(
      'clear',
      'Retirar todos os atalhos?',
      `<p>Os grupos de conversas, nomes locais e atalhos serão removidos do Órbita. Os históricos no Claude, os projetos e os terminais abertos serão mantidos.</p><div class="ops flex"><button data-action="dismiss">Cancelar</button><button class="secondary danger" data-action="forget-all">Retirar atalhos</button></div>`,
    ),
  'forget-all': () => {
    dismiss();
    send('claude_forget');
  },
  'forget-chat': (i) => {
    dismiss();
    send('claude_forget', 0, chats[i].uuid);
  },
  fold: (i) => {
    search.value = '';
    arrange('fold', treeItems[i].uuid);
  },
  'chat-menu': chatMenu,
  'sort-chats': () => arrange('sort', '', sortChats ? 'manual' : 'az'),
  'chat-group': () => newChatGroup(),
  'collapse-chats': () => arrange('collapse'),
  'expand-chats': () => arrange('expand'),
  chat: openChat,
};

function collectChats(target) {
  const chain = chatPath(target);
  const candidates = treeItems.filter(
    (n) => !n.group && !chain.includes(n) && n.parent !== target.uuid,
  );
  const selected = new Set();
  modalBox(
    'collect',
    'Trazer conversas para cá',
    `<p>Destino · <strong>${esc(target.title)}</strong><br>Cada conversa leva seus subchats junto. As pastas continuam iguais.</p>
  ${candidates.length ? `<input type="search" id="batch-filter" aria-label="Filtrar conversas" placeholder="Filtrar conversas ou projetos"><div class="chat-tools flex"><small id="batch-count"></small><button id="batch-mark" class="quiet end"></button></div><div id="preview-tree"></div>` : '<p>Nenhuma outra conversa disponível para mover.</p>'}
  <div class="ops flex"><button data-action="dismiss">Cancelar</button><button class="primary" id="batch-go" disabled>Mover</button></div>`,
  );
  if (!candidates.length) return;
  const filter = $('#batch-filter'),
    preview = $('#preview-tree'),
    submit = $('#batch-go'),
    mark = $('#batch-mark');
  let showing = [];
  const update = () => {
    submit.disabled = !selected.size;
    submit.textContent = selected.size ? `Mover (${selected.size})` : 'Mover';
    $('#batch-count').textContent = `${showing.length} no filtro`;
    mark.textContent =
      showing.length && showing.every((n) => selected.has(n.uuid))
        ? 'Desmarcar visíveis'
        : 'Marcar visíveis';
    mark.disabled = !showing.length;
  };
  const render = () => {
    const q = normalize(filter.value.trim());
    showing = candidates.filter((n) =>
      normalize([n.title, n.originalTitle, project(n.project)?.name].join(' ')).includes(q),
    );
    preview.innerHTML =
      showing
        .map(
          (n) =>
            `<label title="${esc(
              chatPath(n)
                .map((x) => x.title)
                .join(' / '),
            )}"><input type="checkbox" value="${n.index}" ${selected.has(n.uuid) ? 'checked' : ''}>${logo('claude')}<span class="cut">${esc(n.title)}</span><small class="end cut">${esc(project(n.project)?.name)}</small></label>`,
        )
        .join('') || '<p class="none">Sem resultados neste filtro.</p>';
    update();
  };
  preview.onchange = (e) => {
    const n = treeItems[+e.target.value];
    selected[e.target.checked ? 'add' : 'delete'](n.uuid);
    update();
  };
  filter.oninput = render;
  mark.onclick = () => {
    const clear = showing.every((n) => selected.has(n.uuid));
    for (const n of showing) selected[clear ? 'delete' : 'add'](n.uuid);
    render();
  };
  submit.onclick = () => arrange('collect', target.uuid, [...selected]);
  render();
  filter.focus();
}
