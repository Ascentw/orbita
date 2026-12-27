'use strict';
// Próxima ação da tarefa: no máximo uma, com motivo curto. Só entra o que o app viu ou a
// pessoa informou. Conflito de edição não aparece aqui: a segunda edição já é recusada.
function nextAction(id = current) {
  const task = taskOf(id);
  if (!task) return null;
  const open = list(id).filter(taskLinkOf),
    name = (t) => agent(t.agent).name;
  let t = open.find((t) => t.need === 'failed');
  if (t) return { text: `${name(t)} terminou com erro`, why: `Código ${t.exit} · ${ago(t.needAt)}`, go: 'Ver', action: 'attention-go', id: t.sid };
  t = open.find((t) => t.need === 'called');
  if (t) return { text: `${name(t)} chamou você`, why: ago(t.needAt), go: 'Ver', action: 'attention-go', id: t.sid };
  t = open.find((t) => t.draft);
  if (t) return { text: `Rascunho para ${name(t)}`, why: 'Preparado, ainda não foi inserido', go: 'Conferir', action: 'draft', id: t.sid };
  t = open.find((t) => t.follow && !t.follow.enter);
  if (t) return { text: `Texto inserido em ${name(t)}`, why: 'Você ainda não enviou', go: 'Ver', action: 'attention-go', id: t.sid };
  const run = currentRun(project(id));
  if (run && !run.live && project(id).team?.stage === 'decision')
    return { text: 'Falta registrar o teste', why: 'As etapas terminaram', go: 'Registrar', action: 'test-check' };
  const owner = open.find((t) => !t.done && taskLinkOf(t).id === task.owner);
  if (owner && dry(owner.agent) && agents.some((a) => a.exe && a.id !== owner.agent && !blockedBy(a.id, id) && !dry(a.id)))
    return { text: `${name(owner)} está sem cota`, why: 'A CLI mostrou o limite zerado', go: 'Passar', action: 'pass', id: owner.sid };
  return null;
}
/// Sem cota só quando todas as contas da CLI mostraram zero e a hora de voltar não chegou.
const dry = (id) =>
  Object.keys(quotaAccounts[id]).every((prefix) => {
    const wait = quotaWaits.get(id + prefix);
    return wait && !wait.due;
  });
const nextKey = (n) => `${n.action} ${n.id || ''}`;
/// `far`: na visão geral, o botão leva antes ao projeto da tarefa.
function nextRow(id = current, far) {
  const n = nextAction(id);
  const target = n && (far ? `data-action="home-next" data-id="${id}" data-key="${nextKey(n)}"` : `data-action="${n.action}" ${n.id ? `data-id="${n.id}"` : ''}`);
  return n
    ? `<div class="task-next"><span><b class="cut">${esc(n.text)}</b><small>${esc(n.why)}</small></span><button class="secondary" ${target}>${n.go}</button></div>`
    : '';
}
const nextSlot = () => `<div data-next>${nextRow()}</div>`;
/// Troca só a sugestão. Redesenhar a janela tiraria o foco de quem está nela.
function showNext() {
  if (home) showHome();
  for (const slot of document.querySelectorAll('[data-next]')) {
    const row = nextRow();
    if (slot.innerHTML === row) continue;
    const kept = slot.contains(document.activeElement);
    slot.innerHTML = row;
    if (kept) slot.querySelector('button')?.focus();
  }
  const button = $('.task-button');
  if (button) button.outerHTML = taskButton();
}
