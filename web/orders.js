'use strict';
// Rodada com mandante. Quem decide, guarda e escreve no terminal é src/orders*.rs.
// Esta tela mostra, pergunta e confere se o terminal de destino está mesmo pronto.
let round = null,
  orderWarning = '',
  orderHint = '',
  orderAt = 0,
  orderStopping = false,
  orderNeed = '';
const orderLow = new Set();
const orderBox = document.querySelector('#orders');
const writingOrder = () => orderBox.contains(document.activeElement) && document.activeElement.matches('textarea');
const orderName = (n) => (n ? `Executora ${round.members.length > 2 ? n + ' ' : ''}` : 'Mandante ').trim();
const orderStates = {
  free: 'livre',
  working: 'trabalhando',
  sending: 'recebendo',
  doubt: 'confira o terminal',
  closed: 'fechada',
};
const orderButton = () =>
  round || taskBoard.broken
    ? ''
    : `<button class="secondary" data-action="order-new" title="Uma IA coordena, uma ou duas executam, e o Órbita leva as mensagens">Trabalhar com mandante</button>`;

/// Linhas visíveis no fim do terminal, com as células que têm texto de verdade.
function orderLines(term) {
  const b = term.buffer.active,
    rows = [];
  for (let y = 0; y < term.rows; y++) {
    const line = b.getLine(b.baseY + y);
    if (line) rows.push({ y, line, text: line.translateToString(true) });
  }
  while (rows.length && !rows.at(-1).text.trim()) rows.pop();
  return rows;
}
/// O campo de mensagem vazio. Sugestão apagada da CLI não conta como texto.
function emptyPrompt(term, { y, line, text }) {
  const mark = text.match(/^[\s│┃|▌]*[❯›>](?=\s|$)/);
  if (!mark) return false;
  const rest = text.slice(mark[0].length).replace(/[│┃|\s]+$/, '');
  if (!rest.trim()) return true;
  // Opção de menu também começa com a seta.
  if (/^\s*(\d+[.)]|yes\b|no\b|sim\b|não\b)/i.test(rest)) return false;
  // O Antigravity escreve a dica em cinza. Só vale com o cursor parado no começo do campo.
  const b = term.buffer.active,
    start = b.cursorY === y && b.cursorX <= mark[0].length + 1;
  const hint = (cell) => cell.isDim() || cell.isInverse() || (start && cell.isFgPalette() && cell.getFgColor() === 8);
  for (let x = mark[0].length; x < line.length; x++) {
    const cell = line.getCell(x),
      char = cell?.getChars().trim();
    if (char && !/[│┃|]/.test(char) && !hint(cell)) return false;
  }
  return true;
}
const orderQuestion =
  /enter (to )?(confirm|select|submit|continue)|esc to (cancel|exit)|\(y\/n\)|\[y\/n\]|do you (want|trust)|trust (this|the|these) (folder|files|workspace|contents)|press enter|^\W*[❯›>●]\s*\d+[.)]\s/im;
const orderBusy = /(esc|ctrl\s?\+\s?c) to (interrupt|stop)/i;
/// O fim da tela em texto. O Antigravity trabalhando mostra "esc to cancel" no rodapé, junto do
/// modelo. Isso é interromper, não uma pergunta.
const orderTail = (rows) =>
  rows.slice(-16).map((r) => r.text.replace(/^(\s*esc to) cancel(?=\s{3,}\S)/i, '$1 stop')).join('\n');
/// Vazio quando dá para escrever. Senão, o motivo em português. Na dúvida, não está pronto.
function orderBlocked(t) {
  const who = agent(t.agent).name;
  if (t.done) return `O terminal de ${who} fechou.`;
  if (t.draft) return `Há um rascunho esperando em ${who}. Insira ou descarte.`;
  const tail = orderLines(t.term).slice(-16),
    text = orderTail(tail);
  if (orderQuestion.test(text)) return `${who} está perguntando algo. Responda no terminal.`;
  if (orderBusy.test(text) || Date.now() - (t.lastOutput || Date.now()) < 900) return `Esperando ${who} ficar livre.`;
  if (!tail.some((r) => emptyPrompt(t.term, r))) return `Esperando o campo de mensagem de ${who} ficar vazio.`;
  return '';
}
/// Antes do Enter, o texto precisa estar na tela. Colado, as CLIs mostram só um resumo.
function orderTyped(t, code) {
  const rows = orderLines(t.term),
    text = rows.map((r) => r.text).join('\n');
  if (orderQuestion.test(orderTail(rows))) return false;
  return text.replace(/[\s│┃|]/g, '').includes(code) || /\[Pasted (text|content)/i.test(text);
}
function orderTarget(t) {
  return { project: t.id, agent: t.agent, edit: !!t.edit, card: round.write.card, ready: true };
}
/// Avisa uma vez por rodada e por IA. Quem retomar sabendo disso não é parado de novo.
function orderDry(m) {
  const key = round.id + m.agent;
  if (orderLow.has(key)) return false;
  const model = sessions.get(m.sid)?.requested?.model;
  if (!dry(m.agent) && !availableRows(m.agent, model).some((v) => v.left <= 0)) return false;
  orderLow.add(key);
  send('order_low', round.id, m.agent);
  return true;
}
/// Uma IA que para numa pergunta no meio do trabalho. Só avisa: a resposta é da pessoa.
function orderAsking() {
  for (const m of round.members) {
    const t = m.state === 'working' && sessions.get(m.sid);
    if (!t || t.done) continue;
    const text = orderTail(orderLines(t.term));
    if (orderQuestion.test(text)) return `${agent(m.agent).name} está perguntando algo. Responda no terminal.`;
  }
  return '';
}
function orderTick() {
  if (!round || round.paused || round.done || orderStopping) return setOrderHint('');
  const w = round.write,
    now = Date.now();
  if (!w) {
    setOrderHint(orderAsking());
    const c = round.card;
    if (round.left === null || !c || c.approved || round.wait || now - orderAt < 1500) return;
    orderAt = now;
    if (orderDry(round.members[c.to])) return;
    return send('order_send', c.id, redact(c.text), { auto: true });
  }
  const t = sessions.get(w.sid);
  if (!t) return;
  if (w.typed) {
    if (now - orderAt < 700 || !orderTyped(t, w.code)) return;
    orderAt = now;
    return send('order_enter', w.sid, '', orderTarget(t));
  }
  if (now - orderAt < 1500) return;
  const why = orderBlocked(t);
  setOrderHint(why);
  if (why || orderDry(round.members.find((m) => m.sid === w.sid))) return;
  orderAt = now;
  send('order_write', w.sid, '', { ...orderTarget(t), paste: !!t.term.modes.bracketedPasteMode });
}
setInterval(orderTick, 400);
function setOrderHint(s) {
  orderHint = s;
  const el = $('#order-hint');
  const text = s || orderWarning;
  if (el && el.textContent !== text) el.textContent = text;
  orderTurn();
}
/// A vez é da pessoa: a rodada espera por ela, ou uma IA parou numa pergunta no terminal.
function orderTurn() {
  orderBox.classList.toggle('turn', !!orderNeeds() || orderHint.includes(' está perguntando algo.'));
}
/// O terminal aberto pela rodada não toma o foco nem a tela de quem está em outro lugar.
function orderStarted(t) {
  draw();
  // Fora da vista ninguém mede o painel. Sem isto a tela lida aqui não bate com a da CLI.
  if (t.pane.hidden) t.term.resize(88, 27);
}
function receiveOrders(m) {
  round = m.orders;
  orderStopping = false;
  orderWarning = m.warning || '';
  if (m.warning && (!round || dialog.open)) notify(m.warning);
  if (modal === 'task') taskSheet();
  const needs = orderNeeds();
  if (needs && needs !== orderNeed) {
    const lead = round.members[0];
    tellWindows('called', lead.agent, { sid: lead.sid });
  }
  orderNeed = needs;
  draw();
}
/// O que espera a pessoa agora, ou vazio.
function orderNeeds() {
  if (!round) return '';
  if (round.paused) return 'paused ' + round.id;
  if (round.done) return 'done ' + round.id;
  if (round.asking) return 'asking ' + round.used;
  return round.left === null && round.card && !round.card.approved && !round.wait ? 'card ' + round.card.id : '';
}
const orderField = (key, label, text = '') =>
  `<textarea data-key="${key}" aria-label="${label}" maxlength="1800" rows="3">${esc(text)}</textarea>`;
function orderBody() {
  const r = round,
    c = r.card;
  if (r.paused)
    return `<p class="warn">${esc(r.paused)}</p><div class="flex"><button class="primary" data-action="order-resume">Retomar</button><button data-action="order-end">Encerrar rodada</button><small>Ao retomar, cada envio volta a pedir sua confirmação.</small></div>`;
  if (r.done)
    return `<p><b>Resultado da mandante</b></p><p class="order-text">${esc(r.conclusion || 'O texto está na conversa da mandante. O Órbita não guarda mensagens ao fechar.')}</p>
 <details><summary>Pedir ajuste</summary>${orderField('adjust', 'O que falta')}<button class="secondary" data-action="order-reply">Enviar ajuste</button></details>
 <div class="flex"><button class="primary" data-action="order-approve">Aprovar</button><small>Confira os arquivos antes. Aprovar encerra a rodada.</small></div>`;
  if (r.asking)
    return `<p><b>A mandante pergunta a você</b></p><p class="order-text">${esc(r.asking)}</p>${orderField('ask' + r.used, 'Sua resposta')}<div class="flex"><button class="primary" data-action="order-reply">Responder</button></div>`;
  if (orderCard()) {
    const what = `${orderName(c.from)} → ${orderName(c.to)}${c.kind === 'request' ? (c.edit ? ' · Edição' : ' · Revisão') : ''}`;
    return `<p><b>${esc(c.title)}</b> <small>${what}</small></p>${orderField('card' + c.id, 'Mensagem', c.text)}
 <div class="flex"><button class="primary" data-action="order-send" data-id="${c.id}" ${r.wait ? 'disabled' : ''}>Enviar ao ${esc(agent(r.members[c.to].agent)?.name || 'terminal')}</button><small>${esc(r.wait || '')}</small>${orderHintBox()}</div>`;
  }
  return '';
}
const orderHintBox = () => `<small id="order-hint" role="status">${esc(orderHint || orderWarning)}</small>`;
/// Mensagem que só sai com o clique da pessoa.
const orderCard = () => !round.paused && !round.done && !round.asking && round.card && !round.card.approved && round.left === null;
/// Sem nada para a pessoa, o andamento cabe na própria linha.
function orderDoing() {
  const r = round;
  if (r.paused || r.done || r.asking || orderCard()) return '';
  const doing = r.wait || (r.card?.approved || r.write ? 'Enviando a próxima mensagem.' : '');
  return `<span class="order-doing"><small>${esc(doing)}</small> ${orderHintBox()}</span>`;
}
function orderHistory() {
  if (!round.log.length) return '';
  const rows = round.log.map(
    (c) =>
      `<li><b>${esc(c.title)}</b> <small>${c.kind === 'finish' ? 'Mandante' : c.kind === 'open' || c.kind === 'person' || c.kind === 'lost' ? 'Para a mandante' : `${orderName(c.from)} → ${orderName(c.to)}`}${c.edit ? ' · Edição' : ''}</small><p>${esc(c.text)}</p></li>`,
  );
  return `<details class="order-log"><summary>Histórico · ${round.log.length}</summary><ol>${rows.join('')}</ol></details>`;
}
/// Redesenha só quando algo mudou e devolve o que a pessoa estava escrevendo.
function showOrders() {
  orderBox.hidden = !round;
  if (!round) return orderBox.replaceChildren();
  const r = round,
    running = !r.paused && !r.done;
  const people = r.members
    .map(
      (m, i) =>
        `<button class="order-ai ${m.state}" data-action="order-see" data-id="${m.sid || 0}" title="${agent(m.agent)?.name || ''}. ${m.sid ? 'Mostrar o terminal' : 'O terminal abre quando precisar'}">${logo(m.agent)}<b>${orderName(i)}</b><small>${orderStates[m.state]}</small></button>`,
    )
    .join('');
  const rhythm = !running
    ? ''
    : r.left === null
      ? '<button class="quiet" data-action="order-rhythm" title="Hoje você confirma cada envio">Deixar conversar</button>'
      : `<small>${r.left === 1 ? 'Resta 1 envio' : `Restam ${r.left} envios`}</small><button class="quiet" data-action="order-confirm">Confirmar cada um</button>`;
  const html = `<div class="order-head flex">${r.project === current && !home ? '' : `<small class="cut">${esc(project(r.project)?.name || '')}</small>`}${people}<b class="order-you">Aguardando você</b>${orderDoing()}<span class="end flex">${rhythm}${running ? '<button class="danger" data-action="order-stop" title="Nada mais é enviado. Os terminais continuam abertos">Parar</button>' : ''}</span>${orderHistory()}</div>
 ${orderBody()}`;
  orderTurn();
  if (orderBox.dataset.html === html) return;
  const old = new Map([...orderBox.querySelectorAll('textarea')].map((n) => [n.dataset.key, n])),
    focused = document.activeElement;
  const opened = [...orderBox.querySelectorAll('details[open] > summary')].map((n) => n.textContent.split(' ·')[0]);
  orderBox.dataset.html = html;
  orderBox.innerHTML = html;
  for (const d of orderBox.querySelectorAll('details')) d.open = opened.includes(d.firstChild.textContent.split(' ·')[0]);
  for (const n of orderBox.querySelectorAll('textarea')) {
    const was = old.get(n.dataset.key);
    if (!was) continue;
    n.value = was.value;
    if (was !== focused) continue;
    n.focus();
    n.setSelectionRange(was.selectionStart, was.selectionEnd);
  }
}
/// Texto pronto para sair, ou vazio quando o filtro mudou algo que a pessoa precisa ver.
function orderText(field) {
  const text = redact(field.value);
  if (text && oneLine(field.value) === text) return text;
  field.value = text;
  notify(text ? 'O filtro ajustou o texto. Confira e envie de novo.' : 'Escreva a mensagem.');
  field.focus();
  return '';
}
function newOrder() {
  if (round) return;
  if (policies[current]?.pending.length) return policyDialog(current);
  const usable = agents.filter((a) => a.exe && agentOk(a.id)),
    team = teamOf();
  if (!usable.length) return notify('Nenhuma IA liberada e instalada neste projeto.');
  const options = (picked, none) =>
    (none ? '<option value="">Nenhuma</option>' : '') +
    usable.map((a) => `<option value="${a.id}" ${a.id === picked ? 'selected' : ''}>${esc(a.name)}</option>`).join('');
  const ok = (id) => usable.some((a) => a.id === id),
    lead = ok(team.lead) ? team.lead : usable[0].id,
    helper = ok(team.build) ? team.build : (usable.find((a) => a.id !== lead) || usable[0]).id;
  modalBox(
    'order',
    'Trabalhar com mandante',
    `<form><p>Uma IA divide o trabalho e confere. As outras executam. O Órbita leva as mensagens, e a aprovação final é sua.</p>
 <div class="order-pick"><label>Mandante<select id="order-lead">${options(lead)}</select></label><label>Executora<select id="order-one">${options(helper)}</select></label><label>Outra executora<select id="order-two">${options('', true)}</select></label></div>
 <label for="order-goal">Objetivo</label><textarea id="order-goal" maxlength="1500" rows="4" required placeholder="O que precisa ficar pronto e como saber que deu certo"></textarea>
 <label class="choice"><input type="radio" name="rhythm" value="ask" checked><span>Eu confirmo cada envio<small>A mensagem aparece pronta, com um botão.</small></span></label>
 <label class="choice"><input type="radio" name="rhythm" value="alone"><span>Podem conversar sozinhas até <input id="order-cap" type="number" min="1" max="20" value="6" aria-label="Número de envios"> envios<small>Você pode parar a qualquer momento. Cada mensagem gasta a cota das IAs.</small></span></label>
 <p class="fine">A mandante só lê. Uma executora pode alterar arquivos quando o pedido for de edição, uma de cada vez.</p>
 <div class="ops flex"><button type="button" data-action="dismiss">Cancelar</button><button class="primary" type="submit">Começar</button></div></form>`,
  );
  const id = current;
  $('#order-cap').onfocus = () => ($('[name=rhythm][value=alone]').checked = true);
  dialog.querySelector('form').onsubmit = (e) => {
    e.preventDefault();
    const goal = orderText($('#order-goal'));
    if (!goal) return;
    // O papel do mapa traz modelo e esforço. Sem papel dessa IA no mapa, vale o padrão da CLI.
    const roleFor = (a, wanted) => [...wanted, 'lead', 'build', 'review', 'advisor'].find((r) => team[r] === a);
    const members = [
      [$('#order-lead').value, ['lead']],
      [$('#order-one').value, ['build', 'review', 'advisor']],
      [$('#order-two').value, ['review', 'advisor', 'build']],
    ];
    const alone = $('[name=rhythm]:checked').value === 'alone' ? $('#order-cap').valueAsNumber : null;
    dismiss();
    send('order_begin', id, goal, {
      members: members.filter(([a]) => a).map(([a, wanted]) => ({ agent: a, role: roleFor(a, wanted) })),
      alone,
    });
  };
  $('#order-goal').focus();
}
const orderActions = {
  'order-new': newOrder,
  'order-send': (id) => {
    const text = orderText(orderBox.querySelector('textarea'));
    if (!text) return;
    const c = round.card;
    if (orderDry(round.members[c.to])) return;
    send('order_send', id, text);
  },
  'order-reply': () => {
    const text = orderText(orderBox.querySelector('textarea'));
    if (text) send('order_reply', round.id, text);
  },
  // O clique vale na hora. O núcleo também recusa o que chegar depois.
  'order-stop': () => {
    orderStopping = true;
    send('order_stop', round.id);
  },
  'order-resume': () => send('order_resume', round.id),
  'order-end': () => send('order_end', round.id),
  'order-approve': () => {
    send('order_end', round.id);
    notify('Resultado aprovado. Os terminais continuam abertos.');
  },
  'order-confirm': () => send('order_rhythm', round.id, '', { alone: null }),
  'order-rhythm': () => {
    modalBox(
      'order-rhythm',
      'Deixar conversar',
      `<form><p>As mensagens passam a sair sem a sua confirmação, até o limite. Parar continua valendo.</p><label>Até <input id="order-cap" type="number" min="1" max="20" value="6" aria-label="Número de envios"> envios</label><div class="ops flex"><button type="button" data-action="dismiss">Cancelar</button><button class="primary" type="submit">Deixar conversar</button></div></form>`,
    );
    dialog.querySelector('form').onsubmit = (e) => {
      e.preventDefault();
      const alone = $('#order-cap').valueAsNumber;
      dismiss();
      if (round) send('order_rhythm', round.id, '', { alone });
    };
  },
  'order-see': (sid) => {
    if (sessions.has(sid)) tab(sid);
  },
};
