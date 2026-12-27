'use strict';
// Trocas entre IAs. A duração vai de Passar até a inserção; se avançou, só o humano diz.
let exchanges = null;
const outcomes = { direct: 'Avançou direto', explained: 'Precisei explicar', failed: 'Não serviu' };
function duration(s) {
  const min = Math.floor(s / 60);
  return [min ? min + ' min' : '', s % 60 || !min ? String(s % 60).replace('.', ',') + ' s' : '']
    .filter(Boolean)
    .join(' ');
}
/// Só número e nome da IA de origem saem da tela.
function measured(draft, to) {
  const x = draft.exchange;
  if (!x || x.from === to) return;
  return { from: x.from, seconds: Math.round((performance.now() - x.started) / 1000) };
}
function askExchange(t, id, from) {
  const bar = t.pane.querySelector('.draft');
  bar.hidden = false;
  bar.innerHTML = `<span class="cut">Opcional · Troca de ${agent(from).name} · Avançou sem reexplicar?</span><button class="end" data-exchange="direct">Sim</button><button data-exchange="explained">Não</button>${tool('X', 'discard', 'Deixar sem avaliação', t.sid)}`;
  for (const b of bar.querySelectorAll('[data-exchange]'))
    b.onclick = () => {
      send('exchange_judge', id, b.dataset.exchange);
      // Quem diz se avançou também diz que o texto chegou.
      if (t.received) t.received.sent = true;
      clearDraft(t);
      t.term.focus();
    };
}
function receiveExchanges(m) {
  exchanges = m.exchanges;
  if (modal === 'exchanges') exchangeDialog();
  if (m.warning) notify(m.warning);
  const t = sessions.get(m.asked?.sid);
  if (!t?.follow || t.draft) return;
  t.follow.ask = [m.asked.exchange, m.asked.from];
  followBar(t);
}
function exchangeDialog() {
  const { items, summary: s } = exchanges;
  const { orbita, native, directions } = s.sample;
  const gaps = directions
    .filter((d) => d.required > d.matched)
    .map((d) => `${agent(d.from).name} → ${agent(d.to).name} (${d.required - d.matched})`)
    .join(', ');
  const side = (name, x) =>
    `<div class="exchange-side"><b>${name}</b><strong>${x.median === null ? 'Sem medição' : duration(x.median)}</strong><small>${
      x.total
        ? `mediana de ${x.total} ${x.total === 1 ? 'troca' : 'trocas'}<br>${x.judged ? `${x.direct} de ${x.judged} avançaram direto` : 'nenhuma avaliada'}`
        : 'nenhuma troca na amostra'
    }</small></div>`;
  const pilot = s.broken
    ? 'Não foi possível ler o registro. Nada será medido até você apagá-lo.'
    : {
        missing: `${s.missing === 1 ? 'Falta 1 troca avaliada' : `Faltam ${s.missing} trocas avaliadas`} no Órbita para comparar.`,
        no_baseline: `Falta medir trocas feitas nas CLIs com duração positiva e avaliação. Pendências por direção — ${gaps}.`,
        passed: 'Critério atingido para a preparação. Pelo menos 8 em 10 foram diretas e a mediana caiu 30% ou mais.',
        failed: 'Ainda não atingiu a meta de 8 diretas em 10 e mediana de preparação pelo menos 30% menor.',
      }[s.pilot];
  const choice = (id, first, list, value = '') =>
    `<select ${id}><option value="">${first}</option>${Object.entries(list)
      .map(([k, v]) => `<option value="${k}" ${k === value ? 'selected' : ''}>${v}</option>`)
      .join('')}</select>`;
  const names = Object.fromEntries(agents.map((a) => [a.id, a.name]));
  modalBox(
    'exchanges',
    'Trocas entre IAs',
    `<p>Medimos só a preparação, de Passar até a inserção do texto, sem contar a resposta. Os dados ficam neste PC, sem texto nem nome de projeto.</p>
 <p class="fine">Comparamos as últimas 10 trocas avaliadas do Órbita com as 10 referências avaliadas mais recentes das CLIs com tempo positivo, na mesma proporção por direção. Confira se as tarefas são equivalentes.</p>
 <div class="exchange-sides">${side('No Órbita', orbita)}${side('Direto nas CLIs', native)}</div>
 <p class="${s.broken || s.pilot === 'failed' ? 'warn' : ''}">${pilot}</p>
 ${items.length ? '<h3>Trocas recentes</h3>' : ''}
 ${items
   .map(
     (x) =>
       `<div class="exchange-row flex">${logo(x.from)}${icon('ArrowRight')}${logo(x.to)}<span>${duration(x.seconds)}${x.native ? ' · nas CLIs' : ''}</span><small>${new Date(x.at).toLocaleDateString('pt-BR')}</small>${choice(`class="end" aria-label="Resultado da troca" data-judge="${x.id}"`, 'Sem avaliação', outcomes, x.outcome || '')}${tool('Trash2', 'exchange-remove', 'Remover', x.id)}</div>`,
   )
   .join('')}
 <h3>Registrar troca feita nas CLIs</h3>
 <p class="fine">Conte do momento em que decidiu trocar até o texto estar na outra IA.</p>
 <div class="exchange-native">
 ${choice('id="native-from" aria-label="Origem"', 'Origem', names)}
 ${choice('id="native-to" aria-label="Destino"', 'Destino', names)}
 <input id="native-minutes" inputmode="decimal" placeholder="Minutos" aria-label="Minutos">
 ${choice('id="native-outcome" aria-label="Resultado"', 'Resultado', outcomes)}
 <button id="native-save" class="primary">Registrar</button></div>
 ${items.length || s.broken ? '<div class="ops flex"><button id="exchanges-clear" class="secondary danger">Apagar registro</button></div>' : ''}`,
  );
  for (const el of dialog.querySelectorAll('[data-judge]')) {
    el.options[0].disabled = true;
    el.onchange = () => send('exchange_judge', Number(el.dataset.judge), el.value);
  }
  const [from, to, minutes, outcome, save] = ['from', 'to', 'minutes', 'outcome', 'save'].map((x) =>
    $('#native-' + x),
  );
  const seconds = () => {
    const text = minutes.value.trim().replace(',', '.');
    return /^\d{1,4}(\.\d+)?$/.test(text) ? Math.round(text * 60) : 0;
  };
  const update = () => {
    save.disabled =
      s.broken ||
      !from.value ||
      !to.value ||
      from.value === to.value ||
      !outcome.value ||
      !seconds() ||
      seconds() > 86400;
  };
  $('.exchange-native').oninput = update;
  update();
  save.onclick = () =>
    send('exchange_native', 0, to.value, {
      from: from.value,
      seconds: seconds(),
      outcome: outcome.value,
    });
  const clear = $('#exchanges-clear');
  if (clear)
    clear.onclick = () => {
      if (clear.dataset.sure) return send('exchanges_clear');
      clear.dataset.sure = 'yes';
      clear.textContent = 'Confirmar: apagar tudo';
    };
}
const exchangeActions = {
  exchanges: exchangeDialog,
  'exchange-remove': (id) => send('exchange_remove', id),
};
