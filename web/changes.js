'use strict';
// Revisar antes de aprovar: o que mudou desde a última versão salva no Git, só para ler. Os
// comentários ficam na memória e viram um rascunho comum, que a pessoa confere e envia. Ver,
// comentar e mandar nunca aprovam a entrega.
const reviews = new Map();
let changeRequest = 0;
function reviewOf(id) {
  if (!reviews.has(id)) reviews.set(id, { files: null, notes: [], open: new Set(), request: 0 });
  return reviews.get(id);
}
/// O painel dá um número positivo a cada arquivo. O negativo do projeto é a aba Mudanças.
const changesTab = (id) => -id;
/// Cada cópia separada tem a própria aba. O projeto é o próprio número, e a cópia soma um milhão.
const changeKey = (id, copy = 0) => id + copy * 1e6;
const keyProject = (key) => key % 1e6;
const keyCopy = (key) => Math.floor(key / 1e6);
/// A aba de mudanças que está à vista.
const shownChanges = () => (opened.get(current) < 0 ? -opened.get(current) : current);
const changesFrame = (id) => documents.get(changesTab(id))?.frame;
function changesButton(p) {
  const shown = opened.get(p.id) === changesTab(p.id);
  return `<button class="toolbar ${shown ? 'accent' : ''}" data-action="changes" title="${shown ? 'Ocultar mudanças' : 'Ver o que mudou nos arquivos'}" aria-label="Mudanças" aria-pressed="${shown}">${icon('GitCompare')}<span>Mudanças</span></button>`;
}
function openChanges(id) {
  const token = changesTab(id);
  if (!documents.has(token)) {
    const frame = document.createElement('div');
    frame.className = 'changes';
    frame.innerHTML = '<div class="changes-body"></div><div class="changes-foot"></div>';
    frame.addEventListener('keydown', changeKeys);
    $('#pages').append(frame);
    const copy = keyCopy(id);
    documents.set(token, {
      id: keyProject(id),
      name: copy ? copyName(copy) : 'Mudanças',
      frame,
      note: copy ? 'Comparado com a versão de que a cópia partiu · somente leitura' : 'Comparado com a última versão salva no Git · somente leitura',
    });
  }
  opened.set(keyProject(id), token);
  readChanges(id);
}
/// `after` recebe a leitura nova, já com os comentários reencontrados.
function readChanges(id, after) {
  const r = reviewOf(id);
  Object.assign(r, { request: ++changeRequest, after, loading: true });
  drawChanges(id);
  send('changes', keyProject(id), '', { request: r.request, copy: keyCopy(id) || undefined });
}
function receiveChanges(m) {
  const r = reviews.get(m.id);
  if (!r || r.request !== m.request) return;
  const first = !r.files,
    after = r.after;
  Object.assign(r, { loading: false, after: null, error: m.error || '' });
  // Uma leitura que falhou não apaga a anterior nem os comentários.
  if (!m.error) {
    const line = r.writing && r.files.find((f) => f.name === r.writing.file)?.rows[r.writing.row];
    Object.assign(r, { at: Date.now(), files: m.seen.files, more: m.seen.more });
    if (first && r.files.length <= 3) for (const f of r.files) r.open.add(f.name);
    r.notes.forEach((n) => findNote(r, n));
    // Quem está escrevendo não perde o texto: a caixa acompanha a linha ou fecha com aviso.
    if (line) {
      const at = r.files.find((f) => f.name === r.writing.file)?.rows.findIndex((row) => row[2] === line[2] && (row[1] === null) === (line[1] === null));
      if (at >= 0) r.writing.row = at;
      else {
        r.writing = null;
        notify('A linha que você comentava mudou. Escolha outra.');
      }
    }
  }
  drawChanges(m.id);
  after?.(r);
}
/// Reencontra a linha comentada pelo texto, na posição mais próxima. Sem ela, avisa.
function findNote(r, note) {
  const near = (row) => Math.abs((row[1] ?? row[0]) - note.line);
  const found = (r.files.find((f) => f.name === note.file)?.rows || [])
    .filter((row) => (row[1] ?? row[0]) !== null && (row[1] === null) === note.gone && row[2] === note.text)
    .sort((a, b) => near(a) - near(b))[0];
  note.lost = !found;
  if (found) note.line = found[1] ?? found[0];
}
const changeWhy = {
  binary: 'Arquivo binário. Não há linhas para mostrar.',
  secret: 'O nome parece de arquivo com segredo. O conteúdo não é mostrado.',
  unseen: 'O conteúdo não é mostrado aqui.',
  cut: 'Arquivo grande. Só o começo aparece aqui.',
};
const changeState = { new: 'Novo', gone: 'Apagado', changed: 'Alterado', type: 'Tipo mudou', conflict: 'Em conflito' };
/// Inserido é o que o app viu entrar no terminal. Se a linha mudou depois, vale conferir.
function noteRow(n, at) {
  const state = n.sent
    ? n.lost
      ? 'Inserido, e a linha já mudou. Confira se resolveu.'
      : `Inserido às ${clock(n.sent)}. A linha continua igual.`
    : n.lost
      ? 'A linha mudou depois do comentário.'
      : '';
  return `<div class="note ${n.sent ? 'sent' : ''}"><p>${state ? `<small class="${n.lost ? 'warn' : ''}">${state}</small>` : ''}${n.lost ? `<q>${esc(n.text.trim().slice(0, 90))}</q>` : ''}${esc(n.body)}</p>${tool('X', 'change-drop', 'Apagar comentário', at + 1)}</div>`;
}
const clock = (at) => new Date(at).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
const noteForm = (line) =>
  `<form class="note-form"><textarea id="note-text" maxlength="400" aria-label="Comentário na linha ${line}" placeholder="O que ajustar aqui?"></textarea><div class="flex"><small>Ctrl Enter guarda</small><button type="button" class="quiet end" data-action="change-cancel">Cancelar</button><button class="secondary" type="submit">Guardar</button></div></form>`;
function changeRows(r, f) {
  if (!r.open.has(f.name)) return '';
  let reachable = 0;
  const rows = f.rows
    .map((row, i) => {
      const [old, now, text] = row,
        line = now ?? old;
      if (line === null) return '<div class="skip" aria-hidden="true">⋯</div>';
      const kind = old === null ? 'in' : now === null ? 'out' : '',
        gone = kind === 'out',
        notes = r.notes.map((n, at) => (!n.lost && n.file === f.name && n.line === line && n.gone === gone ? noteRow(n, at) : '')).join('');
      return `<div class="row-line ${kind}"><button data-action="change-line" data-file="${esc(f.name)}" data-row="${i}" ${reachable++ ? 'tabindex="-1"' : ''} aria-label="Comentar a linha ${line}${gone ? ', removida' : ''}" title="Comentar esta linha">${line}</button><i>${{ in: '+', out: '−' }[kind] || ''}</i><code>${esc(text)}</code></div>${notes}${r.writing?.file === f.name && r.writing.row === i ? noteForm(line) : ''}`;
    })
    .join('');
  const why = f.note === 'cut' && !rows ? 'Arquivo grande demais para mostrar aqui.' : changeWhy[f.note] || (rows ? '' : 'Só o nome, a permissão ou um arquivo vazio mudou.');
  return `<div class="lines">${rows}${why ? `<p class="fine">${why}</p>` : ''}</div>`;
}
function changeFile(r, f) {
  const folder = f.name.split('/').slice(0, -1).join('/'),
    open = r.open.has(f.name),
    n = r.notes.filter((x) => x.file === f.name && !x.sent).length;
  return `<section class="change"><button class="change-file" data-action="change-file" data-file="${esc(f.name)}" aria-expanded="${open}" title="${esc(f.name)}">${icon(open ? 'ChevronDown' : 'ChevronRight')}<span class="cut"><b>${esc(f.name.split('/').at(-1))}</b>${folder ? ` <small>${esc(folder)}</small>` : ''}</span>${n ? `<span class="badge" title="Comentários para mandar">${n}</span>` : ''}<small class="state ${f.state === 'conflict' ? 'warn' : ''}">${changeState[f.state]}</small>${f.added || f.removed ? `<span class="plus">+${f.added}</span><span class="minus">−${f.removed}</span>` : ''}</button>${changeRows(r, f)}</section>`;
}
function drawChanges(id) {
  const body = changesFrame(id)?.firstChild,
    r = reviewOf(id);
  if (!body) return;
  const typed = body.querySelector('#note-text')?.value,
    writing = document.activeElement?.id === 'note-text',
    scroll = body.scrollTop,
    kept = body.contains(document.activeElement) && document.activeElement.dataset.action ? { ...document.activeElement.dataset } : null;
  const files = r.files || [],
    sum = (key) => files.reduce((n, f) => n + f[key], 0);
  const head = [
    r.error && `<p class="warn">${esc(r.error)}</p>`,
    !r.files
      ? !r.error && '<p class="fine">Lendo as mudanças…</p>'
      : files.length
        ? `<p><b>${files.length === 1 ? '1 arquivo' : files.length + ' arquivos'}</b> · <span class="plus">+${sum('added')}</span> <span class="minus">−${sum('removed')}</span> · ${r.loading ? 'lendo de novo…' : 'lido às ' + clock(r.at)}</p>`
        : `<p>${keyCopy(id) ? 'Nada mudou nesta cópia.' : 'Nada mudou desde a última versão salva.'} ${r.loading ? '' : `<small>Lido às ${clock(r.at)}.</small>`}</p>`,
  ];
  const lost = r.notes.map((n, at) => (n.lost ? `<b class="cut">${esc(n.file)}</b>${noteRow(n, at)}` : '')).join('');
  body.innerHTML = `<div class="changes-head">${head.filter(Boolean).join('')}${lost}</div>${files.map((f) => changeFile(r, f)).join('')}${r.more ? `<p class="fine">Mais ${r.more} arquivos não couberam aqui. Confira no Git.</p>` : ''}`;
  const field = body.querySelector('#note-text');
  if (field) {
    if (typed) field.value = typed;
    if (writing) field.focus({ preventScroll: true });
    field.form.onsubmit = (e) => {
      e.preventDefault();
      keepNote(id, field.value);
    };
  }
  body.scrollTop = scroll;
  if (kept) [...body.querySelectorAll(`[data-action="${kept.action}"]`)].find((b) => b.dataset.file === kept.file && b.dataset.row === kept.row)?.focus({ preventScroll: true });
  footChanges(id);
}
/// Evidência técnica de um lado, decisão da pessoa do outro. Redesenha sozinho quando uma
/// sessão abre ou fecha, sem mexer na lista nem no comentário que está sendo escrito.
function footChanges(id) {
  const foot = changesFrame(id)?.lastChild,
    r = reviewOf(id);
  if (!foot) return;
  const run = keyCopy(id) ? null : currentRun(project(id)),
    last = run?.checks.at(-1),
    open = list(keyProject(id)).filter((t) => !t.done && (t.apart || 0) === keyCopy(id)),
    chosen = +foot.querySelector('#note-to')?.value,
    // Quem corrige é quem edita. Sem ninguém em edição, a sessão que está na frente.
    to = open.find((t) => t.sid === chosen) || open.find((t) => t.edit) || open.find((t) => t === active()) || open[0],
    n = r.notes.filter((x) => !x.sent).length,
    ask = run && !run.live && project(id).team?.stage === 'decision';
  const parts = [
    last && `<p class="fine">Último teste informado ${ago(last.at)} · ${countText(last)}</p>`,
    n
      ? `<div class="flex"><b>${n === 1 ? '1 comentário' : n + ' comentários'}</b>${open.length ? `<select id="note-to" aria-label="Sessão que recebe">${open.map((t) => `<option value="${t.sid}" ${t === to ? 'selected' : ''}>${esc(t.label)} · ${t.edit ? 'edição' : 'revisão'}</option>`).join('')}</select>` : '<span class="fine">Abra uma sessão para mandar.</span>'}<button class="primary end" data-action="change-send" ${open.length && !r.loading ? '' : 'disabled'}>Preparar rascunho</button></div>`
      : r.files?.some((f) => f.rows.length) && '<p class="fine">Clique no número de uma linha para comentar.</p>',
    keyCopy(id) && bringRow(keyCopy(id)),
    ask && '<div class="flex"><span class="fine">Ver e comentar não aprova nada.</span><button class="secondary end" data-action="test-check">Registrar teste</button></div>',
  ].filter(Boolean);
  const html = parts.join('');
  if (foot.dataset.now !== html) {
    foot.innerHTML = html;
    foot.dataset.now = html;
  }
  foot.hidden = !html;
}
/// Setas andam pelas linhas. Só a primeira de cada arquivo entra no Tab, para ele não
/// atravessar milhares de números até sair do painel.
function changeKeys(e) {
  if (e.target.id === 'note-text') {
    if (e.key === 'Escape') {
      e.stopPropagation();
      e.preventDefault();
      changeActions['change-cancel']();
    } else if (e.key === 'Enter' && e.ctrlKey) e.target.form.requestSubmit();
    return;
  }
  const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
  if (!step || !['change-line', 'change-file'].includes(e.target.dataset.action)) return;
  e.preventDefault();
  const stops = [...e.currentTarget.querySelectorAll('[data-action=change-line],[data-action=change-file]')];
  stops[stops.indexOf(e.target) + step]?.focus();
}
function keepNote(id, value) {
  const r = reviewOf(id),
    back = r.writing,
    row = back && r.files.find((f) => f.name === back.file)?.rows[back.row],
    body = redact(value);
  if (!row || !body) return;
  r.notes.push({ file: back.file, line: row[1] ?? row[0], gone: row[1] === null, text: row[2], body });
  r.writing = null;
  drawChanges(id);
  focusLine(id, back);
}
const focusLine = (id, at) =>
  [...changesFrame(id).querySelectorAll('[data-action=change-line]')].find((b) => b.dataset.file === at.file && +b.dataset.row === at.row)?.focus({ preventScroll: true });
function notesText(notes) {
  const items = notes.map((n, i) => {
    const quote = n.text.trim().slice(0, 60);
    return `${i + 1}) ${n.file}, linha ${n.line}${n.gone ? ' da versão anterior' : ''}${quote ? ` “${quote}”` : ''}: ${n.body}`;
  });
  return redact('Revisei as mudanças. Ajuste estes pontos e diga o que mudou em cada um. ' + items.join(' '));
}
/// Lê de novo antes de preparar: comentário em linha que já mudou confunde a IA.
function sendNotes(id, sid) {
  readChanges(id, (r) => {
    const t = sessions.get(sid),
      notes = r.notes.filter((n) => !n.sent),
      text = notesText(notes);
    if (r.error || !notes.length) return;
    if (notes.some((n) => n.lost)) return notify('Uma linha comentada mudou. Confira os comentários antes de mandar.');
    if (!t || t.done || changeKey(t.id, t.apart) !== id) return notify('Essa sessão foi encerrada. Escolha outra.');
    if (t.draft) return notify('Essa sessão já tem um rascunho. Confira ou descarte antes.');
    if (text.length > 1800) return notify('Os comentários passaram de 1.800 caracteres. Apague alguns e mande em partes.');
    stageDraft(t, text, 'Comentários da revisão');
    t.draft.notes = notes;
    tab(sid);
    reviewDraft(sid);
  });
}
/// Fato observado pelo app, para o cartão de passagem. Só nomes e contagem, nunca conteúdo.
function changedFiles(r) {
  const label = { new: 'novo', gone: 'apagado', conflict: 'em conflito', type: 'tipo mudou' };
  const some = r.files.slice(0, 10).map((f) => `${f.name} (${label[f.state] || `+${f.added} −${f.removed}`})`);
  const rest = r.files.length - some.length + r.more;
  return `Arquivos mudados desde a última versão salva: ${some.join(', ')}${rest ? ` e mais ${rest}` : ''}.`;
}
/// Só conta como inserido quando o app viu a inserção. Descartar o rascunho não perde nada.
function notesInserted(t, draft) {
  if (!draft.notes) return;
  for (const n of draft.notes) n.sent = Date.now();
  drawChanges(changeKey(t.id, t.apart));
}
function discardReviews() {
  for (const id of reviews.keys()) if (!project(keyProject(id))) reviews.delete(id);
}
const changeActions = {
  changes: () => {
    const shown = opened.get(current) === changesTab(current);
    if (shown && !modal) {
      opened.delete(current);
      expanded.delete(current);
    } else openChanges(current);
    if (modal) dismiss();
    draw();
  },
  'change-file': (_, b) => {
    const { open } = reviewOf(shownChanges());
    if (!open.delete(b.dataset.file)) open.add(b.dataset.file);
    drawChanges(shownChanges());
  },
  'change-line': (_, b) => {
    reviewOf(shownChanges()).writing = { file: b.dataset.file, row: +b.dataset.row };
    drawChanges(shownChanges());
    $('#note-text').focus();
  },
  'change-cancel': () => {
    const r = reviewOf(shownChanges()),
      back = r.writing;
    r.writing = null;
    drawChanges(shownChanges());
    if (back) focusLine(shownChanges(), back);
  },
  'change-drop': (at) => {
    reviewOf(shownChanges()).notes.splice(at - 1, 1);
    drawChanges(shownChanges());
  },
  'change-send': () => sendNotes(shownChanges(), +$('#note-to').value),
};
