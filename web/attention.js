'use strict';
// Quem precisa de você. Só entra o que foi provado: a CLI tocou o sino ou mandou um
// aviso, ou o processo terminou. Silêncio nunca vira "pronto" nem "esperando".
const needs = {
  called: 'Chamou você',
  failed: 'Terminou com erro',
  ended: 'Terminou',
};
const watching = (t) => document.hasFocus() && !dialog.open && !t.pane.hidden && active() === t;
function attend(t, kind) {
  if (kind === 'called') markCall(t);
  if (watching(t)) return;
  // Um chamado já aberto não repete.
  if (t.need !== kind) tellWindows(kind, t.agent, { sid: t.sid });
  t.need = kind;
  t.needAt = Date.now();
  showNeeds();
}
/// Quem está em outro programa só vê o aviso do Windows. A frase diz a IA e o que houve,
/// sem projeto nem conversa, porque pode aparecer com a tela compartilhada.
let noticeSequence = 0, pendingNotice = null;
function tellWindows(kind, source, target) {
  if (document.hasFocus()) return;
  if (!notices) return send('ring');
  const id = ++noticeSequence;
  pendingNotice = { id, ...target };
  send('ring', id, '', { kind, source });
}
function noticeClicked(id) {
  if (!notices || !pendingNotice || pendingNotice.id !== id) return;
  const target = pendingNotice;
  pendingNotice = null;
  if (dialog.open) return;
  if (target.waits) return checkDueQuotas(target.waits);
  const t = sessions.get(target.sid);
  if (t) goToCall(t);
}
/// Guarda onde a CLI chamou. Fica só na memória e acompanha a rolagem do terminal.
/// Programas em tela cheia não têm linha fixa, então o xterm não devolve marca.
function markCall(t) {
  const b = t.term.buffer.active,
    mark = t.term.registerMarker(0);
  const read = () => {
    const from = mark?.line ?? b.baseY + b.cursorY;
    const near = [0, 1, 2, -1].map((n) => b.getLine(from + n)?.translateToString(true).trim());
    return near.find(Boolean) || '';
  };
  t.call?.mark?.dispose();
  const call = (t.call = { at: Date.now(), line: '', mark });
  // O terminal do Windows entrega o sino antes do texto que a CLI escreveu junto.
  setTimeout(() => {
    if (t.call !== call || mark?.isDisposed) return;
    call.line = read();
    if (modal === 'attention') showNeedRows();
  }, 200);
}
function answered(t) {
  if (!t.call) return;
  t.call.mark?.dispose();
  delete t.call;
}
function attended(t) {
  if (!t.need) return;
  delete t.need;
  showNeeds();
}
const needMark = (t) =>
  t.need
    ? `<i class="need ${t.need}" role="img" aria-label="${needs[t.need]}" title="${needs[t.need]}"></i>`
    : '';
function needButton() {
  const n = [...sessions.values()].filter((t) => t.need).length;
  return n
    ? `<button data-action="attention" title="Ir para a próxima sessão que precisa de você">${n} ${n === 1 ? 'pede' : 'pedem'} atenção</button>`
    : '';
}
/// Atualiza só as marcas. Redesenhar tudo mudaria o foco de quem está digitando.
function showNeeds() {
  for (const t of sessions.values()) {
    for (const b of document.querySelectorAll(
      `.tab [data-action=tab][data-id="${t.sid}"], .sub[data-id="${t.sid}"]`,
    )) {
      b.querySelector('.need')?.remove();
      b.insertAdjacentHTML('beforeend', needMark(t));
    }
    activityLabel(t);
  }
  $('#needs').innerHTML = needButton();
  if (modal === 'attention') showNeedRows();
  showNext();
}
function needRow(t) {
  const where = [project(t.id).name, linkOf(t) && taskOf(t.id).title].filter(Boolean).join(' · ');
  const state =
    t.need === 'called'
      ? `${needs.called} ${ago(t.needAt)}`
      : t.need === 'failed'
        ? `${needs.failed} · código ${t.exit} · ${ago(t.needAt)}`
        : t.need === 'ended'
          ? `${needs.ended} ${ago(t.needAt)}`
          : t.call && !t.done
            ? `Chamou você ${ago(t.call.at)} · visto, sem resposta sua`
            : outputStatus(t);
  const line = t.call && !t.done ? redact(t.call.line).slice(0, 160).trim() : '';
  return `<div class="need-row">${needMark(t) || '<i class="need none"></i>'}${logo(t.agent)}<span class="cut"><b class="cut">${esc(t.label)}</b><small class="cut">${esc(where)}</small><small class="need-state">${esc(state)}</small>${line ? `<q class="cut" title="Linha do terminal quando a CLI chamou">${esc(line)}</q>` : ''}</span><button class="secondary" data-action="attention-go" data-id="${t.sid}">Ir</button></div>`;
}
function showNeedRows() {
  const order = ['called', 'failed', 'asked', 'ended', undefined];
  const rank = (t) => order.indexOf(t.need || (t.call && !t.done ? 'asked' : undefined));
  const since = (t) => t.needAt || t.call?.at || 0;
  const rows = [...sessions.values()].sort((a, b) => rank(a) - rank(b) || since(a) - since(b));
  const kept = dialog.contains(document.activeElement) && document.activeElement.dataset.id;
  $('#need-rows').innerHTML = rows.map(needRow).join('');
  if (kept) dialog.querySelector(`[data-action=attention-go][data-id="${kept}"]`)?.focus();
}
function needSheet() {
  modalBox(
    'attention',
    'O que espera por você',
    `<div id="need-rows"></div><p class="fine">“Chamou você” só aparece quando a própria CLI toca o sino ou manda um aviso. Silêncio não prova que terminou.</p>`,
  );
  showNeedRows();
}
/// Volta ao terminal e à linha em que a CLI chamou, se ela já saiu da tela.
function goToCall(t) {
  const mark = t.call?.mark;
  dismiss();
  if (grid.includes(t.sid)) {
    finder.hidden = true;
    search.value = '';
    gridFocus = t.sid;
    draw();
  } else tab(t.sid);
  attended(t);
  // Depois do ajuste de tamanho feito por draw(), que pode mudar as linhas.
  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      const { term } = t;
      term.scrollToBottom();
      if (mark && !mark.isDisposed && mark.line < term.buffer.active.baseY)
        term.scrollToLine(Math.max(0, mark.line - Math.floor(term.rows / 2)));
    }),
  );
}
function watchCalls(t) {
  t.term.onBell(() => attend(t, 'called'));
  // OSC 9 com "4;" é barra de progresso, não aviso.
  t.term.parser.registerOscHandler(9, (text) => {
    if (!/^\d+(;|$)/.test(text)) attend(t, 'called');
    return true;
  });
  t.host.addEventListener('focusin', () => attended(t));
  // Olhar não é responder. Só tecla de verdade conta, porque o terminal também
  // manda respostas automáticas pelo mesmo canal do texto digitado.
  t.term.onKey(() => answered(t));
}
// Ao voltar para a janela, a sessão em foco já está à vista.
window.addEventListener('focus', () => {
  const t = active();
  if (t && watching(t)) attended(t);
});
const attentionActions = {
  attention: () => {
    const order = Object.keys(needs);
    const [t] = [...sessions.values()]
      .filter((t) => t.need)
      .sort((a, b) => order.indexOf(a.need) - order.indexOf(b.need) || a.needAt - b.needAt);
    if (t) goToCall(t);
  },
  'attention-list': needSheet,
  'attention-go': (sid) => {
    const t = sessions.get(sid);
    if (t) goToCall(t);
  },
};
