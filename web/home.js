'use strict';
// Onde parei: as tarefas de todos os projetos numa tela só, e as conversas delas na lateral.
// Só lê o que o app já sabe. Abrir, retomar e passar continuam sendo cliques da pessoa.
let home = false,
  booted = false,
  arrival = null,
  homeOrder = [];
const hasTasks = () => Object.keys(taskBoard.items).length > 0;

/// Na abertura do app, sem terminal aberto, começa pela visão geral. Depois disso, só por clique.
function firstScreen() {
  if (booted) return;
  booted = true;
  home = hasTasks() && !sessions.size;
}
function goHome() {
  if (!hasTasks()) return;
  grid = [];
  finder.hidden = true;
  search.value = '';
  arrival = null;
  home = true;
  draw();
}
/// Vai ao projeto e só então age. A resposta da troca redesenha janelas como a do teste,
/// então a ação espera por ela.
function whenHere(id, run) {
  if (select(id)) arrival = { id, run };
  else run();
}
function arrived() {
  const a = arrival;
  if (!a || a.id !== current) return;
  arrival = null;
  if (!dialog.open && project()) a.run();
}

/// O app deixa de informar o vínculo quando o processo termina. Guardar aqui evita que a
/// conversa apareça como encerrada e também como fechada.
function taskLinkOf(t) {
  const task = taskOf(t.id);
  if (!task) return;
  if (!t.done || taskLinks[t.sid]) t.lastLink = taskLinks[t.sid];
  return task.links.find((l) => l.id === t.lastLink);
}
/// A sessão desta conversa. Uma em execução vale mais que a encerrada.
function sessionOf(link, id) {
  const mine = list(id).filter((t) => taskLinkOf(t) === link);
  return mine.find((t) => !t.done) || mine.at(-1);
}
/// Por que esta conversa não pode ser retomada agora. Vazio quando pode.
function resumeBlock(link, id) {
  if (!agent(link.agent)?.exe) return 'CLI não encontrada.';
  if (blockedBy(link.agent, id)) return blockedText(link.agent, id) + '.';
  if (!link.native && link.agent !== 'codex')
    return 'A CLI não informou o número desta conversa. Abra uma nova sessão.';
  if (shielded(link.native) && !canCopy(link.agent)) return shieldedAgy;
  if (copyGone(link)) return copyGone(link);
  if (list(id).length >= 4) return 'Feche um dos quatro terminais deste projeto.';
  return busy ? 'Aguarde a sessão que está abrindo.' : '';
}

/// Última coisa que o app viu nesta tarefa: abertura, saída do terminal ou chamado.
function lastSeen(id) {
  const task = taskOf(id),
    seen = list(id).filter(taskLinkOf).flatMap((t) => [t.lastOutput || 0, t.needAt || 0]);
  return Math.max(0, ...task.links.map((l) => l.at), ...seen);
}
function homeItems() {
  const items = Object.keys(taskBoard.items)
    .map(Number)
    .filter((id) => project(id))
    .map((id) => ({
      id,
      next: nextAction(id),
      open: list(id).filter((t) => !t.done && taskLinkOf(t)).length,
      at: lastSeen(id),
    }));
  const box = $('.home-list'),
    held = box && (box.matches(':hover') || box.contains(document.activeElement));
  const place = (x) => (homeOrder.includes(x.id) ? homeOrder.indexOf(x.id) : homeOrder.length);
  items.sort((a, b) =>
    // Quem está com o mouse ou o teclado na lista não pode clicar na linha errada.
    held
      ? place(a) - place(b)
      : Number(!!b.next) - Number(!!a.next) ||
        Number(!!b.open) - Number(!!a.open) ||
        (b.at || taskOf(b.id).created) - (a.at || taskOf(a.id).created),
  );
  homeOrder = items.map((x) => x.id);
  return items;
}
function homeRow({ id, next, open, at }) {
  const task = taskOf(id),
    owner = task.links.find((l) => l.id === task.owner);
  const facts = [
    owner ? agent(owner.agent)?.name || owner.agent : 'Sem responsável',
    at ? 'atividade ' + ago(at) : 'criada ' + ago(task.created),
  ];
  const count = open ? (open === 1 ? '1 sessão aberta' : open + ' sessões abertas') : 'Nenhuma sessão aberta';
  return `<li class="home-row"><button class="home-go" data-action="select" data-id="${id}" title="Ir para ${esc(project(id).name)}">
 ${owner && logos[owner.agent] ? logo(owner.agent) : icon('CircleDot', 'no-owner')}
 <span class="home-text"><b class="home-title cut">${esc(task.title)}</b><small class="cut">${esc(project(id).name)}</small></span>
 <span class="home-facts"><small>${esc(facts.join(' · '))}</small><small class="${open ? 'accent' : ''}">${count}</small></span></button>${next ? nextRow(id, true) : ''}</li>`;
}
/// Também roda com a tela aberta, então guarda o foco e a rolagem de quem está nela.
function showHome() {
  const items = homeItems(),
    asks = items.filter((x) => x.next).length,
    at = intro.contains(document.activeElement) && document.activeElement.dataset,
    scroll = intro.scrollTop;
  intro.innerHTML = `<div class="home-page"><h1>Onde parei</h1><p>${items.length === 1 ? '1 tarefa' : items.length + ' tarefas'}${asks ? ` · ${asks} com próxima ação` : ''}</p><ul class="home-list">${items.map(homeRow).join('')}</ul></div>`;
  intro.scrollTop = scroll;
  if (at) intro.querySelector(`[data-action="${at.action}"][data-id="${at.id}"]`)?.focus();
}
setInterval(() => {
  if (home && !document.hidden) showHome();
}, 15000);

/// A tarefa e as conversas dela na lateral. `listed`: conversas que a busca já mostra embaixo.
function taskTree(p, q, all, listed, row) {
  const task = taskOf(p.id);
  if (!task) return '';
  const hit = all || normalize(task.title).includes(q);
  const items = taskRows(task)
    .map((link) => ({ link, t: sessionOf(link, p.id) }))
    .map((x) => ({ ...x, name: x.t?.label || linkTitle(x.link, p.id) }))
    .filter((x) => !(x.link.agent === 'claude' && listed.has(x.link.native)))
    .filter((x) => hit || normalize(x.name + ' ' + agent(x.link.agent)?.name).includes(q))
    .sort(
      (a, b) =>
        Number(!!b.t?.pinned) - Number(!!a.t?.pinned) ||
        (p.sort_sessions ? naturalTitle.compare(a.name, b.name) : Number(!!b.t) - Number(!!a.t)),
    );
  if (!hit && !items.length) return '';
  // Uma tarefa guarda até 24 conversas. As abertas sempre aparecem.
  let room = q ? items.length : Math.max(0, 6 - items.filter((x) => x.t).length);
  const shown = items.filter((x) => x.t || room-- > 0),
    more = items.length - shown.length;
  const closed = ({ link, name }) => {
    const why = resumeBlock(link, p.id),
      mode = link.edit ? 'Edição' : 'Revisão';
    const hint = [name, agent(link.agent)?.name, `Fechada, usada ${ago(link.at)} em ${mode.toLowerCase()}`, why || (!link.native ? 'Escolher no histórico do Codex' : oneClick(link) ? 'Retomar em revisão' : shielded(link.native) ? 'Continuar numa cópia' : 'Escolher como continuar')];
    return `<div class="task closed"><button class="sub" data-action="task-resume" data-project="${p.id}" data-link="${link.id}" title="${esc(hint.filter(Boolean).join(' · '))}">${logos[link.agent] ? logo(link.agent) : ''}<span class="cut">${esc(name)}</span><small>${mode}</small></button></div>`;
  };
  return `<div class="task-line"><button class="task-title" data-action="select" data-id="${p.id}" title="Tarefa · ${esc(task.title)}">${icon('CircleDot')}<span class="cut">${esc(task.title)}</span></button>${tool('Ellipsis', 'task-open', 'Abrir tarefa', p.id)}</div>
 ${shown.length ? `<div class="nested">${shown.map((x) => (x.t ? row(x.t, true) : closed(x))).join('')}${more ? `<button class="more-links quiet" data-action="task-open" data-id="${p.id}">Ver mais ${more}</button>` : ''}</div>` : ''}`;
}

const homeActions = {
  'go-home': goHome,
  'home-next': (id, b) => {
    const n = nextAction(id);
    // Mudou entre o desenho e o clique: mostra a atual em vez de fazer outra coisa.
    if (!n || nextKey(n) !== b.dataset.key) return showHome();
    if (n.action === 'attention-go') return actions[n.action](n.id);
    if (n.id) layout(id).focus = n.id;
    whenHere(id, () => actions[n.action](n.id || 0));
  },
  'task-open': (id) => whenHere(id, () => actions.task()),
  'task-resume': (_, b) => {
    const id = Number(b.dataset.project),
      link = taskOf(id)?.links.find((l) => l.id === Number(b.dataset.link));
    if (!link) return;
    const why = resumeBlock(link, id);
    if (why) return notify(why);
    select(id);
    edit = false;
    actions['task-go'](link.id);
  },
};
