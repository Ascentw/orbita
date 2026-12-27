'use strict';
// A separate xterm decodes screen updates from Claude's interactive /usage.
// There is no keyboard bridge. Only the user's explicit trust action can send Enter.
const quotaProviders = ['codex', 'claude', 'agy'];
const quotaStatus = new Map();
let meter = null,
  meterId = 0;
function meterScreen(term, visible = false, above = 0) {
  const b = term.buffer.active;
  let lines = [];
  const first = visible ? b.viewportY : b.baseY;
  for (let i = Math.max(0, first - above); i < first + term.rows; i++) {
    const line = b.getLine(i),
      text = line?.translateToString(true) || '';
    if (line?.isWrapped && lines.length) lines[lines.length - 1] += text;
    else lines.push(text);
  }
  return lines.join('\n').trim();
}
function claudeRows(screen) {
  const rows = {};
  let key = '',
    limit = 0;
  for (const raw of screen.split(/\r?\n/)) {
    const line = raw.replace(/^[\s│┃╭─┌╰▏]+|[│┃\s]+$/gu, '').replace(/\s+/g, ' ');
    if (!line) continue;
    const heading = line.match(
      /^(current session|current week|5[- ]hours?(?: limit)?|weekly limit|sessão atual|semana atual)(?:\s*\(([^)]+)\))?/iu,
    );
    if (heading) {
      const model = heading[2] || '';
      if (!model || /^(all models|todos os modelos|5h|5 hours)$/i.test(model)) {
        key = /week|semana/i.test(heading[1]) ? 'week' : 'window';
      } else if (/week|semana/i.test(heading[1]) && /^(sonnet|opus|haiku)( only)?$/i.test(model))
        key = model.toLowerCase().split(' ')[0];
      else key = '';
      limit = 4;
    } else if (
      /^(extra usage|usage credits|current |session cost|daily |weekly |monthly )/i.test(line)
    )
      key = '';
    if (!key || --limit < 0) continue;
    const percentage = line.match(
      /(?:^|[^\d.,-])(\d{1,3}(?:[.,]\d+)?)\s*%\s*(used|left|remaining|usado[s]?|restante[s]?)\b/i,
    );
    if (percentage && !rows[key]) {
      const v = Number(percentage[1].replace(',', '.'));
      if (v <= 100) rows[key] = { left: /^(used|usado)/i.test(percentage[2]) ? 100 - v : v };
    }
    // Retain no account, cost, identifiers or other terminal text.
    const reset = line.match(
      /(?:^|\s)(?:Resets?|Renova(?: em)?|Redefine(?: em)?)\s+([a-zá-ú\d][\p{L}\d :,./_()+-]{0,76})$/iu,
    );
    if (reset && rows[key] && /\d/.test(reset[1])) {
      rows[key].label = reset[1].trim();
      key = '';
    }
  }
  return Object.keys(rows).length ? rows : null;
}
/// A página de cotas pode ser mais alta que o terminal. Com ela ainda aberta, lê também o que
/// rolou para cima, sempre pelo quadro mais novo.
function claudeOpenRows(term) {
  const here = meterScreen(term, true),
    rows = claudeRows(here);
  if (rows || !/esc to close\s*$/i.test(here)) return rows;
  const all = meterScreen(term, true, 200);
  return claudeRows(all.slice(Math.max(0, all.search(/current session(?![\s\S]*current session)/i))));
}
function endMeter() {
  if (!meter) return;
  const tmp = meter;
  meter = null;
  clearTimeout(tmp.timer);
  clearTimeout(tmp.quiet);

  tmp.term.dispose();
  send('quota_stop', tmp.id);
}
function finishMeter(data, error) {
  endMeter();
  quotaUpdate('claude', data, error);
}
function watchMeter(delay = 18000) {
  const q = meter;
  clearTimeout(q.timer);
  q.timer = setTimeout(() => {
    if (meter !== q) return;
    const screen = meterScreen(q.term);
    finishMeter(
      claudeRows(screen) || q.rows,
      q.trust
        ? 'Confirmação expirada. Consulte novamente quando quiser.'
        : 'Sem limites reconhecidos em /usage. Confira o login e o plano do Claude Code.',
    );
  }, delay);
}
function readMeter(id) {
  const q = meter;
  if (!q || q.id !== id) return;
  const screen = meterScreen(q.term);
  const trust = /trust this folder|trust the files in this folder|confia nesta pasta/i.test(screen);
  const rows = claudeRows(screen);
  if (trust && !q.accepted) {
    if (!q.trust) {
      q.trust = true;
      watchMeter(80000);
      quotaRender();
    }
    if (q.revealed && $('#trust-screen')) {
      $('#trust-screen').textContent = screen;
      $('#trust-choice').innerHTML = trustButtons(q);
    }
    return;
  }
  clearTimeout(q.quiet);
  // Limites já lidos continuam valendo se uma lista comprida os empurrar para fora da tela.
  if (rows) q.rows = rows;
  if (q.rows)
    q.quiet = setTimeout(() => {
      if (meter === q) finishMeter(q.rows);
    }, 500);
  else if (
    !q.trust &&
    /please run \/login|not logged in|please log in|requires a subscription|failed to load usage/i.test(
      screen,
    )
  )
    finishMeter(null, 'O Claude não retornou os limites. Confira o login e o plano em /usage.');
}
function meterEvent(m) {
  if (!meter || meter.id !== m.id) return;
  if (m.type === 'meter') meter.term.write(new Uint8Array(m.bytes), () => readMeter(m.id));
  else {
    const q = meter;
    q.term.write('', () => {
      if (meter === q)
        finishMeter(
          claudeRows(meterScreen(q.term)) || q.rows,
          'O Claude encerrou a consulta sem informar limites. Confira /usage.',
        );
    });
  }
}
/// Aviso de volta. Só vale para limite que a CLI mostrou zerado e com horário claro.
/// Nada é consultado daqui: o aviso diz que a hora chegou, e o clique confere.
const quotaAccounts = {
  codex: { '': 'Codex' },
  claude: { '': 'Claude Code' },
  agy: { gemini_: 'Gemini no AGY', other_: 'Claude e GPT no AGY' },
};
const quotaWaits = new Map();
// O Claude só mostra texto. Outro fuso, data que não existe ou prazo impossível ficam sem aviso.
function claudeReset(label, key, now = Date.now()) {
  const m = label.match(
    /^(?:([a-z]{3}) (\d{1,2})(?:,| at) )?(\d{1,2})(?::([0-5]\d))?([ap])m(?: \(([^)]+)\))?$/i,
  );
  if (!m || (key === 'week' && !m[1]) || +m[3] < 1 || +m[3] > 12) return null;
  if (m[6] && m[6] !== Intl.DateTimeFormat().resolvedOptions().timeZone) return null;
  const at = new Date(now);
  if (m[1]) {
    const month = 'janfebmaraprmayjunjulaugsepoctnovdec'.indexOf(m[1].toLowerCase()) / 3;
    if (!Number.isInteger(month) || month < 0) return null;
    if (month < at.getMonth()) at.setFullYear(at.getFullYear() + 1);
    at.setMonth(month, +m[2]);
    if (at.getMonth() !== month) return null;
  }
  const hour = (+m[3] % 12) + (/p/i.test(m[5]) ? 12 : 0);
  const minute = +(m[4] || 0);
  at.setHours(hour, minute, 0, 0);
  if (!m[1] && at <= now) at.setDate(at.getDate() + 1);
  // Na troca de horário, uma hora pode não existir ou ocorrer duas vezes.
  if (at.getHours() !== hour || at.getMinutes() !== minute) return null;
  const change = new Date(+at + 86400000).getTimezoneOffset() - at.getTimezoneOffset();
  if (change > 0) {
    const later = new Date(+at + change * 60000);
    if (later.getHours() === hour && later.getMinutes() === minute) return null;
  }
  return resetTime(+at, key, now);
}
function resetTime(reset, key, now) {
  const time = new Date(reset);
  if (!Number.isFinite(+time)) return null;
  if (typeof reset === 'string') {
    if (time.toISOString().replace('.000Z', 'Z') !== reset) return null;
  } else if (!Number.isSafeInteger(reset)) return null;
  const most = key === 'window' ? 6 * 3600000 : 8 * 86400000;
  return time > now && time - now <= most ? +time : null;
}
function awaitQuota(id, data, now = Date.now()) {
  for (const [prefix, name] of Object.entries(quotaAccounts[id])) {
    // Uma leitura parcial não cancela os outros limites zerados.
    const account = id + prefix;
    const previous = quotaWaits.get(account);
    const pending = { ...previous?.pending };
    for (const key of ['window', 'week']) {
      const row = data[prefix + key];
      if (!Number.isFinite(row?.left) || row.left < 0 || row.left > 100) continue;
      if (row.left !== 0) delete pending[key];
      else pending[key] = row.label && id === 'claude'
        ? claudeReset(row.label, key, now)
        : resetTime(row.reset, key, now);
    }
    const times = Object.values(pending);
    if (!times.length) quotaWaits.delete(account);
    else {
      const at = times.every(Number.isFinite) ? Math.max(...times) : null;
      if (previous?.at === at) previous.pending = pending;
      else quotaWaits.set(account, { id, account, name, at, pending });
    }
  }
  showQuotaBack();
  showNext();
}
const quotaBack = () => [...quotaWaits.values()].filter((w) => w.due);
const quotaText = () => {
  const [first, ...more] = quotaBack();
  return more.length
    ? `${more.length + 1} cotas devem ter voltado`
    : `Cota do ${first.name} deve ter voltado`;
};
function quotaButton() {
  if (!quotaBack().length)
    return `<button data-action="quota" title="Consultar cotas do Codex, Claude Code e Antigravity">${icon('CircleDot')}Cotas</button>`;
  const text = quotaText();
  return `<button class="back" data-action="quota-back" aria-label="${text}" title="${text}. A hora marcada pela CLI já passou. Clique para conferir."><span class="accent dot"></span><b>${text}</b><b>Cotas</b></button>`;
}
function showQuotaBack() {
  const place = $('#quota-back');
  if (place) place.innerHTML = quotaButton();
}
function quotaDue() {
  // Um minuto de folga, porque a CLI arredonda o horário.
  const due = [...quotaWaits.values()].filter((w) => w.at && !w.due && Date.now() > w.at + 60000);
  if (!due.length) return;
  for (const w of due) w.due = true;
  const waits = quotaBack();
  const source = waits.length > 1 ? 'multiple' : waits[0].account;
  tellWindows('quota', source, { waits });
  showQuotaBack();
  if (modal === 'quota') quotaRender();
}
setInterval(quotaDue, 15000);
function quotaUpdate(id, data, error, fromScreen = false) {
  if (!quotaProviders.includes(id)) return;
  if (data) awaitQuota(id, data);
  quotaStatus.set(
    id,
    data ? { data, time: new Date(), fromScreen } : { error: error || 'Limites indisponíveis.' },
  );
  if (modal === 'quota') quotaRender();
  if (modal === 'handoff') refreshDestinations();
  if (modal === 'team' && mapState) {
    refreshAdvice();
    renderMap();
  }
  if (modal === 'suggest' && suggestionForm) {
    const target = dialog
      .querySelector('[data-allowed="' + id + '"]')
      ?.parentElement.querySelector('small');
    if (target) target.textContent = balanceText(id, id === 'agy' ? 'gemini-helium' : '');
  }
}
function queryQuota(id) {
  if (!quotaProviders.includes(id) || !agent(id)?.exe || quotaStatus.get(id)?.loading) return;
  quotaStatus.set(id, { loading: true });
  if (id === 'claude') {
    endMeter();
    const term = new Terminal({
      cols: 100,
      // Mesma altura de METER_ROWS, em usage.rs.
      rows: 120,
      scrollback: 0,
      disableStdin: true,
      allowProposedApi: false,
    });
    meter = { id: ++meterId, term };
    watchMeter();
    send('quota', meter.id, id);
  } else send('quota', 0, id);
  quotaRender();
}
function quotaDialog() {
  for (const [id, status] of quotaStatus)
    if (status.time && Date.now() - status.time.getTime() > 15 * 60 * 1000) quotaStatus.delete(id);
  modalBox(
    'quota',
    'Cotas de uso',
    `<p>Saldo de cada conta. A consulta usa as CLIs instaladas, fora dos teus projetos.</p>
    <div class="quota-list" aria-live="polite"></div>
    <div class="ops flex"><button data-action="dismiss">${returnToMap === 'suggest' ? 'Voltar à sugestão' : returnToMap ? 'Voltar ao mapa' : 'Fechar'}</button><button class="primary" data-action="fetch-quota">Consultar todas</button></div>`,
  );
  quotaRender();
}
function quotaRender() {
  if (modal !== 'quota') return;
  const row = (s, label) => {
    if (!s || !Number.isFinite(s.left) || s.left < 0 || s.left > 100) return '';
    const d = new Date(s.reset),
      valid = s.reset && !isNaN(d),
      expired = valid && d.getTime() <= Date.now();
    const reset = s.label
      ? `Renova · ${esc(s.label)}`
      : valid
        ? `Renova em ${d.toLocaleString('pt-BR', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })}`
        : '';
    const value = s.left.toLocaleString('pt-BR', { maximumFractionDigits: 1 });
    return `<div class="quota-row"><div class="flex"><span>${label}</span>${expired ? '<small class="end">Atualize o saldo</small>' : `<b class="end ${s.left < 20 ? 'warn' : 'accent'}">${value}% restantes</b>`}</div>${expired ? '' : `<progress aria-label="${label} · saldo" max="100" value="${s.left}" class="${s.left < 20 ? 'low' : ''}"></progress>${reset ? `<small>${reset}</small>` : ''}`}</div>`;
  };
  function pair(data, prefix = '', title = '') {
    const a = data[prefix + 'window'],
      b = data[prefix + 'week'];
    if (!a && !b) return '';
    return `${title ? `<div class="quota-label">${title}</div>` : ''}<div class="quota-pair">${row(a, '5 horas')}${row(b, 'Semana')}</div>`;
  }
  function section(id) {
    const a = agent(id),
      status = quotaStatus.get(id) || {},
      data = status.data;
    const time = status.time?.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
    const trust = id === 'claude' && meter?.trust;
    const name = a?.name || { codex: 'Codex', claude: 'Claude Code', agy: 'Antigravity' }[id];
    let body = '';
    if (!a?.exe) body = '<div class="quota-info">CLI não encontrada.</div>';
    else if (trust) {
      body = `<div class="quota-info">O Claude pediu confirmação para a pasta vazia <strong>Cotas-Claude</strong>. Só confirme se reconhecer o caminho.</div>
      ${meter.revealed ? `<pre id="trust-screen">${esc(meterScreen(meter.term))}</pre>` : ''}
      <div class="flex"><button class="quiet" data-action="decline-meter">Cancelar</button><div class="end" id="trust-choice">${meter.revealed ? trustButtons(meter) : '<button class="secondary" data-action="show-meter">Ver pedido do Claude</button>'}</div></div>`;
    } else if (status.loading) body = '<div class="quota-info">Consultando…</div>';
    else if (status.error) body = `<div class="quota-info warn">${esc(status.error)}</div>`;
    else if (data) {
      if (id === 'agy')
        body = pair(data, 'gemini_', 'Gemini') + pair(data, 'other_', 'Claude e GPT no AGY');
      else
        body =
          pair(data) +
          ['sonnet', 'opus', 'haiku']
            .map((k) => row(data[k], 'Semana · ' + k[0].toUpperCase() + k.slice(1)))
            .join('');
      if (!body) body = '<div class="quota-info">Sem limites reconhecidos.</div>';
      for (const w of quotaWaits.values())
        if (w.id === id && !w.due)
          body += `<div class="quota-info">${id === 'agy' ? w.name + ' · ' : ''}${w.at ? 'O Órbita avisa quando der a hora, se continuar aberto.' : 'Sem aviso de volta: o horário não veio ou não foi reconhecido.'}</div>`;
    } else
      body = `<div class="quota-info">${{ codex: 'Limites da conta usada pelo Codex.', claude: 'Abre /usage em uma pasta vazia. Pode pedir confirmação.', agy: 'Gemini e o saldo de Claude e GPT dentro do AGY.' }[id]}</div>`;
    if (id === 'claude' && active()?.agent === 'claude') {
      body += `<button class="quiet from-screen" data-action="capture-meter" ${status.loading ? 'disabled' : ''} title="Deixe /usage aberto no terminal ativo do Claude Code antes de clicar.">Ler /usage já aberto no terminal ativo</button>`;
    }
    return `<section class="quota-card" data-provider="${id}"><div class="flex quota-name">${logo(id)}<b>${name}</b><span class="end">${time ? `${status.fromScreen ? 'Tela · ' : ''}${time}` : ''}</span>${a?.exe ? `<button class="quiet" data-action="fetch-one" data-provider="${id}" aria-label="Consultar ${name}" ${status.loading ? 'disabled' : ''}>${icon('RotateCw')}${data ? '' : status.error ? 'Tentar de novo' : 'Consultar'}</button>` : ''}</div>${body}</section>`;
  }
  $('.quota-list').innerHTML =
    quotaProviders.map(section).join('') +
    '<p class="fine">Os saldos do AGY são separados das contas diretas. Os horários do Claude seguem o que a CLI mostra. Os demais usam o horário local.</p>';
  const button = $('[data-action=fetch-quota]'),
    fetching = quotaProviders.some((id) => quotaStatus.get(id)?.loading);
  button.disabled = fetching || !quotaProviders.some((id) => agent(id)?.exe);
  button.textContent = fetching
    ? 'Consulta em andamento'
    : quotaStatus.size
      ? 'Atualizar todas'
      : 'Consultar todas';
}
function trustChoice(screen, path) {
  if (!path || !/\\Cotas-Claude$/i.test(path)) return '';
  const lines = screen.split(/\r?\n/).map((line) => line.trim());
  if (
    !lines.some((l) => /^Trust this folder\?$/i.test(l)) ||
    !lines.some((l) => l.toLowerCase() === path.toLowerCase())
  )
    return '';
  const items = lines.filter((l) => /^(?:[>❯]\s*)?(?:No, exit|Yes, I trust this folder)$/i.test(l));
  if (
    items.length !== 2 ||
    !/No, exit$/i.test(items[0]) ||
    !/Yes, I trust this folder$/i.test(items[1])
  )
    return '';
  const picked = items.map((l) => /^[>❯]/.test(l));
  if (picked[0] === picked[1]) return '';
  return picked[1] ? 'yes' : 'no';
}
function trustButtons(q) {
  const selected = trustChoice(meterScreen(q.term), q.path);
  if (selected === 'yes')
    return '<button class="primary" data-action="trust-meter">Confirmar confiança nesta pasta</button>';
  if (selected === 'no')
    return q.moved
      ? '<small>Confira se o Claude marcou Yes.</small>'
      : '<button class="secondary" data-action="choose-meter">Selecionar Yes no Claude</button>';
  return '<small>Opção não reconhecida. Use /usage na sessão aberta.</small>';
}
function checkDueQuotas(waits) {
  // A leitura pode ter mudado enquanto o Windows exibia o aviso.
  const current = waits.filter((w) => w.due && quotaWaits.get(w.account) === w);
  if (!current.length) return;
  for (const w of current) quotaWaits.delete(w.account);
  showQuotaBack();
  quotaDialog();
  new Set(current.map((w) => w.id)).forEach(queryQuota);
}
const meterActions = {
  'quota-back': () => checkDueQuotas(quotaBack()),
  'fetch-quota': () => {
    for (const id of quotaProviders) queryQuota(id);
  },
  'fetch-one': (_, b) => queryQuota(b.dataset.provider),
  'show-meter': () => {
    if (meter?.trust) {
      meter.revealed = true;
      quotaRender();
    }
  },
  'decline-meter': () => finishMeter(null, 'Consulta cancelada.'),
  'choose-meter': () => {
    if (
      !meter?.trust ||
      !meter.revealed ||
      meter.moved ||
      meter.accepted ||
      trustChoice(meterScreen(meter.term), meter.path) !== 'no'
    )
      return;
    meter.moved = true;
    send('quota_choose', meter.id);
    quotaRender();
  },
  'trust-meter': () => {
    if (!meter?.trust || !meter.revealed || meter.accepted) return;
    const screen = meterScreen(meter.term);
    if (trustChoice(screen, meter.path) !== 'yes')
      return finishMeter(null, 'Não foi possível confirmar a pasta com segurança.');
    meter.accepted = true;
    meter.trust = false;
    send('quota_enter', meter.id);
    watchMeter();
    quotaRender();
  },
  'capture-meter': () => {
    const t = active();
    if (t?.agent !== 'claude' || meter) return;
    const rows = claudeOpenRows(t.term);
    if (rows) quotaUpdate('claude', rows, null, true);
    else
      quotaUpdate(
        'claude',
        null,
        'Digite /usage no Claude Code, deixe a tela de cotas aberta e tente de novo.',
      );
  },
};
