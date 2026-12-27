'use strict';
// Uma tarefa por projeto, com conversas das três IAs. A tela mostra e pede;
// quem guarda e confere é src/tasks.rs. Nenhum texto de conversa passa por aqui.
let taskBoard = { broken: false, items: {} };
const excludedTasks = new Map();
const excludesTask = () => excludedTasks.get(current) === taskOf()?.created && excludedTasks.has(current);
function taskSource(id, link) {
  if (link) return { created: taskOf(id).created, link: link.id };
}
function currentSource(id, source) {
  const task = taskOf(id);
  return task && task.created === source.created && task.links.some((l) => l.id === source.link);
}
const taskLinks = {};
const taskOf = (id = current) => taskBoard.items[id];
const linkOf = (t) => taskOf(t.id)?.links.find((l) => l.id === taskLinks[t.sid]);
const linkSession = (link) => list().find((t) => !t.done && taskLinks[t.sid] === link.id);
function ago(at) {
  const minutes = Math.floor((Date.now() - at) / 60000);
  if (minutes < 1) return 'agora há pouco';
  if (minutes < 60) return `há ${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `há ${hours} h`;
  const days = Math.floor(hours / 24);
  return days === 1 ? 'há 1 dia' : `há ${days} dias`;
}
/// Só Claude e Codex têm comando para abrir uma cópia. Conferido na ajuda de cada CLI.
const copyGone = (link) => (link.copy && copyById(link.copy)?.state !== 'ok' ? 'A cópia separada desta conversa não está mais no lugar. Abra uma nova sessão e use Passar.' : '');
const canCopy = (id) => id === 'claude' || id === 'codex';
const noCopy = 'O Antigravity não tem comando para abrir uma cópia. Só dá para continuar a original.';
/// Quem recusa é src/opening.rs. Aqui a tela só deixa de oferecer o que seria recusado.
let shield = true;
const isBorn = (native) => !!taskBoard.born?.includes(native);
const shielded = (native) => shield && !!native && !isBorn(native);
const oneClick = (link) => isBorn(link.native) || (!shield && link.direct);
const shieldLimit = 'Dentro do terminal ainda dá para usar /resume da própria CLI, e o Órbita não controla isso.';
const shieldedAgy = 'Conversa antiga protegida. O Antigravity não tem comando de cópia. Abra uma nova sessão e use Passar.';
/// Retomar grava na conversa. A cópia vem primeiro, e a original só com escolha explícita.
/// Com a proteção ligada, a original nem aparece.
function continueOptions(a, isOpen, original, native) {
  if (shielded(native))
    return `<input type="hidden" name="resume" value="fork"><p>Abre uma cópia: conversa nova com o contexto desta. A original está protegida e fica como está.</p><p class="fine">${shieldLimit}</p>`;
  if (!canCopy(a)) return `<p>${noCopy}</p><p class="fine">O que você escrever entra na própria conversa.</p>`;
  return `<label class="choice"><input name="resume" value="fork" type="radio" ${original && !isOpen ? '' : 'checked'}><span>Continuar numa cópia <em>Recomendado</em><small>Abre uma conversa nova com o contexto desta. A original fica como está.</small></span></label>
 <label class="choice"><input name="resume" value="original" type="radio" ${isOpen ? 'disabled' : original ? 'checked' : ''}><span>Continuar a original<small>${isOpen ? 'Ela já está aberta no Órbita.' : 'O que você escrever entra na própria conversa. Feche-a em outros aplicativos antes.'}</small></span></label>`;
}
const wantsCopy = () => $('input[name=resume]:checked, input[name=resume][type=hidden]')?.value === 'fork';
function linkTitle(link, id = current) {
  const chat = link.agent === 'claude' && treeById.get(link.from || link.native),
    title = (chat && chat.project === id && chat.title) || agent(link.agent)?.name || link.agent;
  return link.from ? 'Cópia · ' + title : title;
}
/// Primeira vez numa conversa que não nasceu no Órbita, ou que não dá para saber.
function continueLink(link, write) {
  const locked = editing(current, link.copy);
  modalBox(
    'continue',
    'Como continuar?',
    `<div class="chat-name flex">${logo(link.agent)}<b>${esc(linkTitle(link))}</b></div>
 ${continueOptions(link.agent, false, false, link.native)}
 <label class="choice"><input id="write-chat" type="checkbox" ${write && !locked ? 'checked' : ''} ${locked ? 'disabled' : ''}><span>Permitir edição<small>${locked ? 'Já existe uma sessão de edição aberta.' : 'Desmarcado, abre em revisão.'}</small></span></label>
 <div class="ops flex"><button data-action="dismiss">Cancelar</button><button class="primary" id="resume-chat">${shielded(link.native) ? 'Continuar numa cópia' : canCopy(link.agent) ? 'Continuar' : 'Continuar a original'}</button></div>`,
  );
  $('#resume-chat').onclick = () => openLink(link, { fork: wantsCopy(), edit: $('#write-chat').checked });
}
function openLink(link, extra) {
  if (busy || list().length >= 4) return;
  dismiss();
  busy = true;
  launch(current, link.agent, { link: link.id, ...extra });
}
/// A responsável primeiro. Depois, a aberta por último.
function taskRows(task) {
  const first = (l) => Number(l.id === task.owner);
  return [...task.links].sort((a, b) => first(b) - first(a) || b.at - a.at);
}
function taskRow(link, task, full) {
  const open = linkSession(link),
    a = agent(link.agent),
    owner = link.id === task.owner;
  const lost = !link.native && link.agent !== 'codex',
    closed = shielded(link.native) && !canCopy(link.agent);
  const stop = !a?.exe
    ? 'CLI não encontrada'
    : blockedText(link.agent) ||
      (lost ? 'A CLI não informou o número desta conversa. Abra uma nova sessão.' : '') ||
      (closed ? shieldedAgy : '') ||
      copyGone(link) ||
      (list().length >= 4 ? 'Feche um dos quatro terminais deste projeto.' : '');
  const why = open ? '' : stop;
  const hint =
    why ||
    (!open && !link.native
      ? `O Codex vai mostrar as conversas desta pasta para você escolher.${shield ? ' A escolhida abre como cópia.' : ''}`
      : open
        ? 'Mostrar o terminal'
        : shielded(link.native)
          ? 'Continuar numa cópia'
          : 'Abrir a mesma conversa na CLI');
  const facts = [
    owner && 'Responsável',
    open ? 'Aberta' : ago(link.at),
    link.edit ? 'Edição' : 'Revisão',
    link.copy && 'cópia separada',
    lost && !open && 'sem número',
  ].filter(Boolean);
  return `<div class="task-row ${owner ? 'owner' : ''}">${logo(link.agent)}<span class="cut"><b>${esc(linkTitle(link))}</b><small>${facts.join(' · ')}</small></span>
 ${full && !owner ? `<button class="quiet" data-action="task-own" data-id="${link.id}" title="Esta conversa passa a responder pela tarefa">Tornar responsável</button>` : ''}
 ${full && link.native && canCopy(link.agent) ? `<button class="quiet" data-action="task-copy" data-id="${link.id}" title="${esc(stop || 'Abre uma conversa nova com o contexto desta. A original fica como está.')}" ${stop || busy ? 'disabled' : ''}>Abrir cópia</button>` : ''}
 <button class="secondary" data-action="task-go" data-id="${link.id}" title="${esc(hint)}" ${why || busy ? 'disabled' : ''}>${open ? 'Ir para ela' : closed ? 'Protegida' : link.native ? 'Retomar' : lost ? 'Sem número' : 'Histórico'}</button>
 ${full ? tool('X', 'task-drop', 'Retirar da tarefa', link.id) : ''}</div>`;
}
function taskCard() {
  if (taskBoard.broken)
    return `<section class="task-card"><p>Não deu para ler as tarefas salvas. O arquivo ficou como está.</p><button data-action="task-reset" title="O arquivo atual fica guardado com outro nome">Começar de novo</button></section>`;
  const task = taskOf();
  if (!task)
    return `<button class="quiet task-new" data-action="task" title="Reúne conversas do Claude, do Codex e do Antigravity no mesmo trabalho">${icon('CirclePlus')}Criar tarefa</button>`;
  const rows = taskRows(task),
    more = rows.length - 3;
  return `<section class="task-card" aria-label="Tarefa"><div class="flex"><h2 class="cut" title="${esc(task.title)}">${esc(task.title)}</h2><button class="quiet end" data-action="task">${more > 0 ? `Ver mais ${more}` : 'Abrir tarefa'}</button></div>
 ${nextSlot()}
 ${rows
   .slice(0, 3)
   .map((l) => taskRow(l, task))
   .join('')}
 ${rows.length && !task.owner ? '<p class="fine warn">Sem responsável. Escolha em Abrir tarefa.</p>' : ''}
 ${rows.length ? '' : '<p class="fine">Nenhuma conversa ainda. A primeira IA que abrir fica responsável.</p>'}
 ${orderButton()}</section>`;
}
function taskChoice() {
  const task = taskOf();
  if (!task) return '';
  return `<label class="task-include"><input type="checkbox" name="task-include" ${excludesTask() ? '' : 'checked'}><span class="cut">Incluir a nova sessão em “${esc(task.title)}”</span></label>`;
}
document.addEventListener('change', (e) => {
  if (e.target.name !== 'task-include' || !taskOf()) return;
  if (e.target.checked) excludedTasks.delete(current);
  else excludedTasks.set(current, taskOf().created);
});
/// Indefinido quando o projeto não tem tarefa: o pedido segue igual ao de sempre.
function joinsTask() {
  const task = taskOf();
  if (!task) return undefined;
  // Lista cheia recusa a abertura. No repasse isso perderia o texto já revisado,
  // então a sessão abre fora da tarefa e o aviso vem ao inserir.
  if (pendingPass) return !!pendingPass.task && task.links.length < 24;
  return !excludesTask();
}
function taskButton() {
  if (taskBoard.broken) return '';
  const title = taskOf()?.title,
    next = nextAction(),
    hint = title ? ['Tarefa', title, next?.text].filter(Boolean).join(' · ') : 'Criar uma tarefa com as sessões abertas';
  return `<button class="toolbar task-button" data-action="task" title="${esc(hint)}">${icon('CircleDot')}<span class="cut">${esc(title || 'Tarefa')}</span>${next ? '<i class="accent dot" aria-label="Há uma próxima ação"></i>' : ''}</button>`;
}
function markOwner(t) {
  const mark = t.pane.querySelector('.owner-mark'),
    link = linkOf(t);
  mark.hidden = !link || link.id !== taskOf(t.id).owner;
}
function newTask() {
  const open = list().filter((t) => !t.done);
  // A primeira assume. Uma cópia só responde pela tarefa se a pessoa escolher depois.
  open.sort((a, b) => Number(!!a.copy) - Number(!!b.copy) || Number(b === active()) - Number(a === active()));
  modalBox(
    'task-new',
    'Criar tarefa',
    `<form><p>Um nome curto para o trabalho. As conversas continuam em cada CLI.</p><input id="task-title" aria-label="Nome da tarefa" maxlength="65" required placeholder="Ex.: Filtros do portal">
 ${open.length ? `<p class="fine">Sessões abertas que entram agora. A primeira marcada fica responsável${open.some((t) => t.copy) ? ', e cópia não assume sozinha' : ''}.</p>${open.map((t) => `<label class="balance-choice"><input type="checkbox" name="task-sid" value="${t.sid}" checked>${logo(t.agent)}<b class="cut">${esc(t.label)}</b></label>`).join('')}` : ''}
 <p class="fine">Fica só neste PC: o nome, as datas e o número de cada conversa. Nenhum texto dela.</p>
 <div class="ops flex"><button type="button" data-action="dismiss">Cancelar</button><button class="primary" id="task-save" type="submit">Criar</button></div></form>`,
  );
  const id = current,
    input = $('#task-title');
  dialog.querySelector('form').onsubmit = (e) => {
    e.preventDefault();
    const text = redact(input.value).slice(0, 65).trim();
    if (!text) return;
    const sids = [...dialog.querySelectorAll('[name=task-sid]:checked')].map((n) => +n.value);
    dismiss();
    send('task_create', id, text, { sids });
  };
  input.focus();
}
function taskSheet() {
  const task = taskOf();
  if (!task) return newTask();
  const rows = taskRows(task),
    loose = list().filter((t) => !t.done && !linkOf(t)),
    locked = editing(),
    write = !locked && $('#task-edit')?.checked;
  modalBox(
    'task',
    task.title,
    `<p>${esc(project().name)} · ${rows.length === 1 ? '1 conversa' : rows.length + ' conversas'} · criada ${ago(task.created)}</p>
 ${nextSlot()}
 <div class="task-list">${rows.map((l) => taskRow(l, task, true)).join('') || '<p class="fine">Nenhuma conversa ainda. A primeira IA que abrir fica responsável.</p>'}</div>
 ${loose.map((t) => `<div class="task-row loose">${logo(t.agent)}<span class="cut"><b>${esc(t.label)}</b><small>Aberta fora da tarefa</small></span><button class="secondary" data-action="task-join" data-id="${t.sid}">Incluir</button></div>`).join('')}
 <label class="choice"><input type="checkbox" id="task-edit" ${write ? 'checked' : ''} ${locked ? 'disabled' : ''}><span>Abrir com permissão de edição<small>${locked ? 'Já existe uma sessão de edição aberta.' : 'Vale para retomar e para a cópia. Desmarcado, abre em revisão.'}</small></span></label>
 <p class="fine">${shield ? 'Retomar continua a mesma conversa na própria CLI. A que não nasceu no Órbita só abre como cópia, e a original fica como está. ' + shieldLimit + ' ' : 'Retomar continua a conversa original na própria CLI. Abrir cópia cria outra e deixa a original como está. '}${rows.some((l) => l.agent === 'agy') ? (shield ? 'O Antigravity não tem comando para abrir uma cópia. ' : noCopy + ' ') : ''}Histórico permite escolher no Codex em revisão. Nada é reenviado. Para levar o contexto a outra IA, use Passar e revise o texto.</p>
 <div class="ops flex"><button data-action="task-rename">Renomear</button><button data-action="task-finish">Concluir tarefa</button>${orderButton()}<button class="primary" data-action="new" ${list().length >= 4 ? 'disabled' : ''}>Nova sessão</button></div>`,
  );
}
function receiveTasks(m) {
  taskBoard = m.tasks;
  for (const sid of Object.keys(taskLinks)) delete taskLinks[sid];
  Object.assign(taskLinks, m.links);
  if (m.warning) notify(m.warning);
  draw();
  if (modal !== 'task') return;
  if (taskOf()) taskSheet();
  else dismiss();
}
const taskActions = {
  task: taskSheet,
  'task-go': (id) => {
    const link = taskOf()?.links.find((l) => l.id === id);
    if (!link) return;
    const open = linkSession(link),
      write = modal === 'task' ? $('#task-edit').checked : edit;
    if (open) {
      dismiss();
      return tab(open.sid);
    }
    if (busy || list().length >= 4) return;
    if (link.native && !oneClick(link)) return continueLink(link, write);
    openLink(link, { edit: !!link.native && write });
  },
  'task-copy': (id) => {
    const link = taskOf()?.links.find((l) => l.id === id);
    if (link) openLink(link, { fork: true, edit: $('#task-edit').checked });
  },
  'task-own': (link) => send('task_assign', current, '', { link }),
  'task-drop': (link) => send('task_unlink', current, '', { link }),
  'task-join': (sid) => send('task_join', current, '', { sids: [sid] }),
  'task-chat': (_, b) => {
    dismiss();
    send('task_chat', Number(b.dataset.id), b.dataset.chat);
  },
  'task-rename': () => {
    const id = current;
    renameItem('Renomear tarefa', 'O nome fica só neste PC.', taskOf().title, (v) =>
      send('task_rename', id, redact(v).slice(0, 65)),
    );
  },
  'task-finish': () =>
    modalBox(
      'task-finish',
      'Concluir a tarefa?',
      `<p>A lista de conversas de “${esc(taskOf().title)}” sai do Órbita. As conversas continuam em cada CLI, e os terminais abertos seguem abertos.</p><div class="ops flex"><button data-action="task">Voltar</button><button class="primary" data-action="task-finish-yes">Concluir</button></div>`,
    ),
  'task-finish-yes': () => {
    dismiss();
    send('task_finish', current);
  },
  'task-reset': () => send('task_reset'),
};
