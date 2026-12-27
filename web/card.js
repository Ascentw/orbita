'use strict';
// Cartão de continuidade. O último de cada pasta e tarefa fica só na memória, já filtrado,
// e some ao fechar o Órbita. Nada daqui vai para src/ nem para o disco.
const cards = new Map(),
  cardFields = ['goal', 'decision', 'result', 'evidence', 'pending'];
/// Pela pasta e pela tarefa: outra tarefa no mesmo projeto não herda o objetivo desta.
const cardKey = (id) => JSON.stringify([project(id).path, taskOf(id)?.created || 0]);
const savedCard = (id) => cards.get(cardKey(id));
const forgetCard = (id) => cards.delete(cardKey(id));
function cleanCard(fields) {
  return Object.fromEntries(cardFields.map((k) => [k, redact(fields[k] || '')]));
}
function keepCard(id, fields) {
  cards.set(cardKey(id), { fields, at: Date.now() });
}
/// O que o app já sabe, para o primeiro cartão não começar vazio. Só o que a pessoa informou,
/// e só teste do último dia: um antigo passaria por evidência atual.
function knownCard(id) {
  const last = currentRun(project(id))?.checks.at(-1),
    c = last && Date.now() - last.at < 86400000 ? last : null;
  return {
    goal: taskOf(id)?.title || '',
    evidence: c
      ? `Último teste informado ${ago(c.at)}: ${countText(c)}, ${c.approved ? 'aprovado' : 'ajuste pedido'}. A pasta pode ter mudado depois.`
      : '',
  };
}
/// Quatro fatos separados: preparado é o rascunho; inserido, o app viu; enviado e avançou,
/// só a pessoa confirma. Apertar Enter não prova envio, então apenas libera a pergunta.
function inserted(t, draft) {
  if (draft.card)
    t.received =
      draft.card.text === draft.text
        ? { fields: draft.card.fields, at: Date.now(), enter: false, sent: false }
        : null;
  if (!draft.exchange) return;
  t.follow = { enter: false };
  followBar(t);
}
function followBar(t) {
  if (!t.follow || t.draft) return;
  showNext();
  if (t.follow.enter) {
    if (t.follow.ask) return askExchange(t, ...t.follow.ask);
    return void (t.pane.querySelector('.draft').hidden = true);
  }
  const bar = t.pane.querySelector('.draft');
  bar.hidden = false;
  bar.innerHTML = `${icon('FilePenLine')}<span class="cut">Inserido, sem enviar. Confira e aperte Enter no terminal.</span>${tool('X', 'discard', 'Dispensar', t.sid, 'end')}`;
}
/// Só a tecla Enter sozinha. Alt+Enter e texto colado também trazem \r e não enviam.
function sawEnter(t, data) {
  if (data !== '\r') return;
  if (t.received) t.received.enter = true;
  if (!t.follow || t.follow.enter) return;
  t.follow.enter = true;
  followBar(t);
}
function deltaText({ at, enter, sent }) {
  if (sent)
    return `Você confirmou que o cartão de ${ago(at)} chegou. Desmarque se limpou a conversa.`;
  return enter
    ? `Você apertou Enter depois de inserir o cartão de ${ago(at)}. Marque se ele foi enviado.`
    : `O último cartão foi inserido ${ago(at)}, mas não sei se você enviou. Marque se já enviou.`;
}
