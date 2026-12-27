'use strict';
// Cópias separadas: outra pasta, com ramo próprio, para uma segunda IA editar ao mesmo tempo.
// A tela mostra e pergunta. Quem confere, cria, traz e retira é src/copies*.rs.
let copyBoard = { items: [], busy: false, limit: 3 },
  copyRequest = 0,
  copyWait = null;
const copyChecks = new Map();
const copiesOf = (id = current) => copyBoard.items.filter((c) => c.project === id);
const copyById = (n) => copyBoard.items.find((c) => c.id === n);
const copyName = (n) => `Cópia ${n}`;
/// Alguém edita esta pasta? Cada cópia tem a sua, e a do projeto é a zero.
const editing = (id = current, apart = 0) => list(id).some((t) => t.edit && !t.done && (t.apart || 0) === apart);
const apartMark = (n) => (n ? `<small class="apart" title="Trabalha em ${copyName(n)}, fora da pasta do projeto">cópia separada</small>` : '');
const some = (names, max = 8) =>
  `<ul class="copy-names">${names.slice(0, max).map((n) => `<li class="cut" title="${esc(n)}">${esc(n)}</li>`).join('')}${names.length > max ? `<li>e mais ${names.length - max}</li>` : ''}</ul>`;
function askCopy(op, id, copy, extra) {
  copyWait = { request: ++copyRequest, op, id, copy };
  send(op, id, '', { copy, request: copyRequest, ...extra });
}

/// Só aparece quando a pasta do projeto já tem um editor.
function apartOffer() {
  return `<div data-apart>${apartRow()}</div>`;
}
function apartRow() {
  if (!editing()) return '';
  const known = copyChecks.get(current);
  // A resposta vale por um tempo: a pessoa pode terminar uma junção ou salvar no Git.
  if (!known || (!known.loading && Date.now() - known.at > 15000)) checkCopy(current);
  const { seen, error } = copyChecks.get(current);
  if (seen) return `<button class="secondary" data-action="apart-new">${icon('Copy')}Editar numa cópia separada</button>`;
  return error ? `<p class="fine">Sem cópia separada: ${esc(error)}</p>` : '';
}
function checkCopy(id) {
  const request = ++copyRequest;
  copyChecks.set(id, { ...copyChecks.get(id), loading: true, request });
  send('copy_check', id, '', { request });
}
function showApart() {
  for (const slot of document.querySelectorAll('[data-apart]')) {
    const row = apartRow();
    if (slot.innerHTML !== row) slot.innerHTML = row;
  }
}
const apartAgents = (id) => agents.filter((a) => a.exe && agentOk(a.id, id));
const agentPick = (id) =>
  `<fieldset class="copy-agents"><legend>Quem trabalha nela</legend>${apartAgents(id)
    .map((a, i) => `<label class="balance-choice"><input type="radio" name="apart-agent" value="${a.id}" ${i ? '' : 'checked'}>${logo(a.id)}<b>${a.name}</b></label>`)
    .join('') || '<p class="warn">Nenhuma IA liberada neste projeto.</p>'}</fieldset>`;
const pickedAgent = () => $('[name=apart-agent]:checked')?.value;

function newCopySheet() {
  const id = current;
  copyWait = { op: 'new', id };
  modalBox('apart', 'Editar numa cópia separada', '<p class="fine">Conferindo o projeto…</p>');
  checkCopy(id);
}
function newCopyPreview(id, { seen, error }) {
  if (error)
    return modalBox('apart', 'Editar numa cópia separada', `<p class="warn">${esc(error)}</p><div class="ops flex"><button class="primary" data-action="dismiss">Fechar</button></div>`);
  const out = [
    seen.unsaved.length && `<b>Mudanças ainda não salvas no Git</b>${some(seen.unsaved)}`,
    seen.ignored.length && `<b>Arquivos ignorados pelo Git</b>${some(seen.ignored)}`,
    seen.submodules.length && `<b>Submódulos</b>${some(seen.submodules)}`,
    seen.above.length && `<b>Instruções para IAs em pastas acima</b>${some(seen.above)}`,
  ].filter(Boolean);
  modalBox(
    'apart',
    'Editar numa cópia separada',
    `<p>A outra IA continua na pasta do projeto. Esta trabalha em outra pasta, e nada entra no projeto sem você aprovar.</p>
 <div class="row"><span>Pasta</span><code class="end">${esc(seen.folder)}</code></div>
 <div class="row"><span>Parte de</span><code class="end">${esc([seen.from, seen.short].filter(Boolean).join(' · '))}</code></div>
 <p class="fine">Última versão salva: ${esc(seen.subject || 'sem descrição')}. Ramo novo: ${esc(seen.branch)}.</p>
 ${out.length ? `<div class="copy-out"><p>Não vai junto:</p>${out.join('')}</div>` : '<p class="fine">Tudo o que está no projeto vai junto.</p>'}
 ${agentPick(id)}
 <p class="fine">A CLI pode perguntar se você confia na pasta nova.</p>
 <div class="ops flex"><button data-action="dismiss">Cancelar</button><button class="primary" id="copy-create" ${apartAgents(id).length ? '' : 'disabled'}>Criar cópia e abrir</button></div>`,
  );
  $('#copy-create').onclick = () => {
    const agent = pickedAgent();
    if (!agent || busy || list(id).length >= 4) return;
    const task = current === id ? joinsTask() : undefined;
    dismiss();
    askCopy('copy_create', id, 0, { token: seen.token, confirmed: true });
    Object.assign(copyWait, { agent, task });
    busy = true;
    notify('Criando a cópia separada…');
    draw();
  };
}

const copyState = {
  missing: 'A pasta sumiu ou foi movida',
  moved: 'A pasta não é mais a que o Órbita criou',
  unfinished: 'A criação não terminou',
  leaving: 'A retirada não terminou',
};
function copyFacts(c) {
  if (c.state !== 'ok') return copyState[c.state];
  const open = list(c.project).filter((t) => !t.done && t.apart === c.id).length;
  return [
    c.pending == null ? '' : c.pending ? (c.pending === 1 ? '1 arquivo para trazer' : `${c.pending} arquivos para trazer`) : 'Nada para trazer',
    open && (open === 1 ? '1 sessão aberta' : `${open} sessões abertas`),
    'criada ' + ago(c.at),
  ].filter(Boolean).join(' · ');
}
function copyRow(c) {
  const off = copyBoard.busy ? 'disabled' : '',
    buttons =
      c.state === 'ok'
        ? `<button class="quiet" data-action="copy-session" data-id="${c.id}" ${off || (list().length >= 4 ? 'disabled' : '')}>Nova sessão</button><button class="quiet" data-action="copy-look" data-id="${c.id}" ${off}>Retirar</button><button class="secondary" data-action="copy-changes" data-id="${c.id}">Ver e trazer</button>`
        : c.state === 'leaving'
          ? `<button class="secondary" data-action="copy-finish" data-id="${c.id}" ${off}>Terminar</button>`
          : `<button class="quiet" data-action="copy-forget" data-id="${c.id}" title="Só tira da lista. Pasta e ramo ficam como estão." ${off}>Tirar da lista</button>`;
  return `<div class="task-row"><span class="cut"><b>${copyName(c.id)}</b><small class="${c.state === 'ok' ? '' : 'warn'}" title="${esc(c.folder)}">${esc(copyFacts(c))}</small></span>${c.state === 'ok' ? tool('Folder', 'copy-open', 'Abrir no Explorador', c.id) : ''}${buttons}</div>`;
}
function copiesSheet() {
  const rows = copiesOf();
  modalBox(
    'copies',
    'Cópias separadas',
    `<p>Cada cópia é outra pasta, com ramo próprio. O que a IA faz nela só entra no projeto quando você traz.</p>
 <div class="task-list">${rows.map(copyRow).join('') || '<p class="fine">Nenhuma cópia neste projeto.</p>'}</div>`,
  );
}
function copiesButton(p) {
  const n = copiesOf(p.id).length;
  return n ? `<button class="toolbar" data-action="copies" title="Cópias separadas deste projeto" aria-label="Cópias">${icon('Copy')}<span>${n === 1 ? '1 cópia' : n + ' cópias'}</span></button>` : '';
}
/// Na lateral, para uma cópia esquecida aparecer sem abrir o projeto.
function copyMark(id) {
  const mine = copiesOf(id),
    odd = mine.some((c) => c.state !== 'ok'),
    waiting = mine.some((c) => c.pending);
  if (!mine.length) return '';
  const why = odd ? 'Uma cópia separada precisa de atenção' : waiting ? 'Uma cópia separada tem mudanças para trazer' : 'Tem cópia separada';
  return `<small class="copy-mark ${odd ? 'warn' : ''}" title="${why}">${mine.length === 1 ? 'cópia' : mine.length + ' cópias'}</small>`;
}

/// Rodapé da aba de mudanças da cópia.
function bringRow(copy) {
  const c = copyById(copy);
  if (!c) return '<p class="warn">Esta cópia não existe mais.</p>';
  const held = editing(c.project);
  return `<div class="flex"><span class="fine">${held ? 'Encerre a edição na pasta do projeto para trazer.' : 'Entra no projeto como mudança não salva.'}</span><button class="primary end" data-action="copy-plan" data-id="${copy}" ${held || copyBoard.busy || c.state !== 'ok' ? 'disabled' : ''}>Trazer para o projeto</button></div>`;
}
function planSheet(id, copy, plan) {
  const word = { new: 'novo', gone: 'apagado', changed: 'alterado' },
    n = plan.files.length,
    left = plan.left.length ? `<div class="copy-out"><p>Fica só na cópia:</p>${some(plan.left)}</div>` : '';
  if (plan.clash.length)
    return modalBox(
      'bring',
      'Não dá para trazer ainda',
      `<p>Nada foi alterado. Resolva estes arquivos no projeto ou na cópia e tente de novo.</p>
 <ul class="copy-names">${plan.clash.map((c) => `<li><b>${esc(c.name)}</b> <span class="warn">${esc(c.why)}</span></li>`).join('')}</ul>
 <div class="ops flex"><button class="primary" data-action="dismiss">Fechar</button></div>`,
    );
  if (!n)
    return modalBox('bring', 'Nada para trazer', `<p>O projeto já tem o que está na cópia.</p>${left}<div class="ops flex"><button class="primary" data-action="dismiss">Fechar</button></div>`);
  modalBox(
    'bring',
    'Trazer para o projeto?',
    `<p>${n === 1 ? '1 arquivo entra' : n + ' arquivos entram'} como mudança não salva. O Órbita não grava versão nem troca o ramo. Se algo falhar, tudo volta ao que era.</p>
 <ul class="copy-names">${plan.files.map((f) => `<li class="cut" title="${esc(f.name)}">${esc(f.name)} <small>${word[f.state]}</small></li>`).join('')}</ul>${left}
 <div class="ops flex"><button data-action="dismiss">Cancelar</button><button class="primary" id="copy-bring">Trazer</button></div>`,
  );
  $('#copy-bring').onclick = () => {
    dismiss();
    askCopy('copy_bring', id, copy, { token: plan.token, confirmed: true });
  };
}
function leaveSheet(id, copy, seen) {
  const open = tool('Folder', 'copy-open', 'Abrir no Explorador', copy),
    kept = seen.commits ? `<p class="fine">A IA gravou ${seen.commits === 1 ? '1 versão' : seen.commits + ' versões'} no ramo ${esc(copyById(copy)?.branch)}. O ramo continua no projeto.</p>` : '';
  if (seen.doubts.length)
    return modalBox(
      'leave',
      'Esta cópia precisa de você',
      `<p>O Órbita não sabe explicar estes itens e por isso não apaga a cópia.</p>${some(seen.doubts, 12)}<p class="fine">Confira na pasta ${open} e tire o que não for mais preciso.</p><div class="ops flex"><button class="primary" data-action="dismiss">Fechar</button></div>`,
    );
  const lost = [
    seen.pending.length && `<b>Mudanças que não foram trazidas</b>${some(seen.pending, 30)}`,
    seen.ignored.length && `<b>Arquivos ignorados pelo Git</b>${some(seen.ignored, 30)}`,
  ].filter(Boolean);
  modalBox(
    'leave',
    `Retirar ${copyName(copy)}?`,
    `${lost.length ? `<p class="warn">Isto será apagado e não dá para desfazer:</p><div class="copy-out">${lost.join('')}</div>` : '<p>Tudo o que mudou nela já está no projeto. A pasta da cópia será apagada.</p>'}${kept}
 <p class="fine">As conversas desta cópia não poderão ser retomadas.</p>
 ${lost.length ? '<label class="choice"><input type="checkbox" id="copy-lose"><span>Pode apagar o que está na lista</span></label>' : ''}
 <div class="ops flex"><button data-action="dismiss">Manter</button><button class="danger" id="copy-leave" ${lost.length ? 'disabled' : ''}>Retirar</button></div>`,
  );
  if (lost.length) $('#copy-lose').onchange = (e) => ($('#copy-leave').disabled = !e.target.checked);
  $('#copy-leave').onclick = () => {
    dismiss();
    askCopy('copy_leave', id, copy, { token: seen.token, confirmed: lost.length > 0 });
  };
}

function receiveCopies(board) {
  copyBoard = board;
  if (dialog.open && modal === 'copies') copiesSheet();
}
function copyDone(m) {
  if (m.kind === 'changes') return receiveChanges({ id: changeKey(m.id, m.copy), request: m.request, seen: m.seen, error: m.error });
  if (m.kind === 'check') {
    const known = copyChecks.get(m.id);
    if (known?.request !== m.request) return;
    copyChecks.set(m.id, { at: Date.now(), seen: m.seen, error: m.error });
    if (modal === 'apart' && copyWait?.op === 'new' && copyWait.id === m.id) {
      copyWait = null;
      newCopyPreview(m.id, m);
    }
    return showApart();
  }
  const wait = copyWait?.request === m.request ? copyWait : null;
  if (wait) copyWait = null;
  copyChecks.delete(m.id);
  if (m.kind === 'make') {
    busy = false;
    if (!m.error && wait?.agent) {
      busy = true;
      launch(m.id, wait.agent, { edit: true, apart: m.copy, task: wait.task });
    }
    draw();
  }
  if (m.error) {
    if (['apart', 'bring', 'leave'].includes(modal)) dismiss();
    return notify(m.error);
  }
  if (m.kind === 'plan' && wait) planSheet(m.id, m.copy, m.seen);
  if (m.kind === 'look' && wait) leaveSheet(m.id, m.copy, m.seen);
  if (m.kind === 'bring') {
    notify(m.seen === 1 ? '1 arquivo entrou no projeto. Confira em Mudanças.' : `${m.seen} arquivos entraram no projeto. Confira em Mudanças.`);
    for (const key of [m.id, changeKey(m.id, m.copy)]) if (reviews.has(key)) readChanges(key);
  }
  if (m.kind === 'leave') {
    const token = changesTab(changeKey(m.id, m.copy));
    if (documents.has(token)) reportActions['close-file'](token);
    notify('Cópia retirada.');
  }
  if (m.kind !== 'plan' && m.kind !== 'look') draw();
}
/// A resposta do app a um pedido recusado antes de começar.
function copyRefused() {
  copyWait = null;
  for (const [id, known] of copyChecks) if (known.loading) copyChecks.delete(id);
}
const copyActions = {
  'apart-new': newCopySheet,
  // A IA pode estar trabalhando na cópia agora. A lista conta de novo ao abrir.
  copies: () => {
    copiesSheet();
    send('copy_count', current);
  },
  'copy-changes': (n) => {
    dismiss();
    expanded.delete(current);
    openChanges(changeKey(current, n));
    draw();
  },
  'copy-session': (n) => {
    const id = current;
    modalBox(
      'copy-session',
      `Nova sessão em ${copyName(n)}`,
      `${agentPick(id)}<label class="choice"><input type="checkbox" id="copy-edit" ${editing(id, n) ? 'disabled' : 'checked'}><span>Permitir edição<small>${editing(id, n) ? 'Já existe uma sessão editando esta cópia.' : 'Desmarcado, abre em revisão.'}</small></span></label>
 <div class="ops flex"><button data-action="dismiss">Cancelar</button><button class="primary" id="copy-go" ${apartAgents(id).length ? '' : 'disabled'}>Abrir</button></div>`,
    );
    $('#copy-go').onclick = () => {
      const agent = pickedAgent(),
        write = $('#copy-edit').checked;
      if (!agent || busy || list(id).length >= 4) return;
      const task = joinsTask();
      dismiss();
      busy = true;
      launch(id, agent, { edit: write, apart: n, task });
    };
  },
  'copy-plan': (n) => askCopy('copy_plan', current, n),
  'copy-look': (n) => {
    if (list().some((t) => !t.done && t.apart === n)) return notify('Encerre as sessões desta cópia antes de retirar.');
    askCopy('copy_look', current, n);
  },
  'copy-finish': (n) => askCopy('copy_leave', current, n, { token: '', confirmed: false }),
  'copy-forget': (n) => send('copy_forget', current, '', { copy: n }),
  'copy-open': (n) => send('copy_open', current, '', { copy: n }),
};
