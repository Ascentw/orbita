'use strict';
// Modelo no Colab. A tela só mostra e pede; quem liga, mede e devolve é src/colab.rs.
let colab = { checked: false, busy: '' },
  colabPick = { gpu: 'L4', minutes: 30, model: 'auto' },
  colabLogin = null,
  colabWarned = '';
const colabGpus = { L4: '24 GB, recomendada', G4: '96 GB, quando houver vaga', A100: '40 ou 80 GB, quando houver vaga' };
const colabPhases = {
  asking: 'Procurando placa',
  starting: 'Preparando a placa',
  downloading: 'Baixando o modelo',
  loading: 'Carregando o modelo',
  connecting: 'Ligando ao PC',
  ready: 'Pronto',
  reconnecting: 'Religando',
  dropped: 'Sem ligação',
  returning: 'Devolvendo',
  unconfirmed: 'Devolução sem confirmação',
  left: 'Placa ainda ligada',
};
const credits = (v) => v.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const colabSite = 'https://colab.research.google.com/';
/// Tempo ligado e gasto até agora. O preço já é o medido depois de ligar.
function colabClock(c = colab.card) {
  if (!c?.since) return '';
  const spent = Math.max(0, Date.now() - c.since),
    min = Math.floor(spent / 60000);
  return `${min} min · ${credits((spent / 3600000) * c.price)} créditos`;
}
function colabLeft(c) {
  const min = Math.ceil((c.deadline - Date.now()) / 60000);
  return min > 0 ? `Devolve sozinho em ${min} min` : 'Devolvendo no limite';
}
/// Só existe com placa ligada ou pedido em andamento.
function colabChip() {
  const c = colab.card;
  if (!c) return '';
  const bad = ['dropped', 'unconfirmed', 'left'].includes(c.phase);
  const stop = !['returning', 'unconfirmed', 'asking'].includes(c.phase);
  return `<button class="${bad ? 'warn' : ''}" data-action="colab" title="Modelo no Colab"><b>Colab ${esc(c.gpu)}</b><span>${colabPhases[c.phase]}</span><i data-colab-clock>${colabClock(c)}</i></button>${stop ? '<button data-action="colab-off">Devolver</button>' : ''}`;
}
function colabFoot() {
  const place = $('#colab-live');
  if (place) place.innerHTML = colabChip();
}
/// A sessão diz de onde vem o modelo, e que parou quando a placa cai.
function colabMark(t) {
  if (!t.colab) return;
  let mark = t.pane.querySelector('.colab-mark');
  if (!mark) {
    mark = document.createElement('small');
    mark.className = 'colab-mark';
    t.pane.querySelector('.top small').after(mark);
  }
  const c = colab.card,
    mine = c?.name === t.colab;
  const up = mine && c.phase === 'ready';
  mark.classList.toggle('warn', !up);
  mark.textContent = up ? 'Colab' : mine && c.phase === 'reconnecting' ? 'Colab · religando' : mine && c.phase === 'dropped' ? 'Colab · sem ligação' : 'Colab · desligado';
  mark.title = up
    ? 'O modelo desta sessão roda numa placa do Google Colab.'
    : 'O modelo parou de responder. O Órbita não troca de modelo sozinho.';
}
function receiveColab(m) {
  if (m.type === 'colab_login') {
    if (m.done) endColabLogin();
    else colabLogin?.term.write(new Uint8Array(m.bytes));
    if (m.done && modal === 'colab') colabDialog();
    return;
  }
  const before = colab.card;
  colab = m.view;
  const c = colab.card,
    mine = (name) => [...sessions.values()].some((t) => !t.done && t.colab === name);
  colabFoot();
  for (const t of sessions.values()) colabMark(t);
  if (before && before.phase !== c?.phase) {
    if (c?.phase === 'ready' && modal !== 'colab')
      notify(before.phase === 'reconnecting' ? 'A ligação com o Colab voltou.' : 'O modelo do Colab está pronto.');
    if (c?.phase === 'dropped')
      notify('A ligação com a placa caiu. O Codex aberto nela não responde. O Órbita não troca de modelo sozinho.');
    if (c?.phase === 'unconfirmed') colabDialog();
    if (!c && modal !== 'colab')
      notify(colab.error || (mine(before.name) ? 'Placa devolvida. A sessão do Codex que usava o Colab não responde mais.' : colab.notice || 'Placa devolvida.'));
  }
  if (modal === 'colab' && !colabLogin) colabDialog();
}
function endColabLogin() {
  colabLogin?.term.dispose();
  colabLogin = null;
}
/// Fechar a janela no meio do login encerra o terminal dele.
function leaveColab() {
  if (!colabLogin) return;
  endColabLogin();
  send('colab', 0, 'login_stop');
}
const colabGoogle =
  '<p class="colab-where">O que o modelo ler do seu projeto vai para uma máquina do Google.</p>';
function colabSteps() {
  return `<ol><li>Abra <button class="inline-privacy" data-action="colab-site">colab.research.google.com</button> com a mesma conta.</li><li>Clique em <b>Ambiente de execução</b> e em <b>Gerenciar sessões</b>.</li><li>Encerre a máquina com placa.</li></ol>`;
}
function colabCard(c) {
  const facts = [c.gpu && `Placa ${c.gpu}`, c.model, c.context && `lê até ${Math.round(c.context / 1024)} mil tokens`].filter(Boolean);
  const head = `<div class="colab-now ${['dropped', 'unconfirmed', 'left'].includes(c.phase) ? 'warn' : ''}"><b role="status">${colabPhases[c.phase]}${c.phase === 'downloading' && c.pct != null ? ` · ${c.pct}%` : ''}</b><span>${esc(facts.join(' · '))}</span>
 ${c.phase === 'downloading' ? `<progress max="100" value="${c.pct ?? 0}" aria-label="Download do modelo"></progress>` : ''}
 ${c.since ? `<span data-colab-clock>${colabClock(c)}</span>${['returning', 'unconfirmed'].includes(c.phase) ? '' : `<span data-colab-left>${colabLeft(c)}</span>`}` : ''}</div>`;
  const off = (text = 'Devolver placa', kind = 'secondary') =>
    `<button class="${kind}" data-action="colab-off">${text}</button>`;
  if (c.phase === 'asking')
    return `${head}<p>${c.until ? 'O Órbita tenta de novo a cada 4 minutos, por até 1 hora. Procurar não gasta créditos.' : 'Procurar não gasta créditos.'}</p><div class="ops flex">${off('Cancelar')}</div>`;
  if (c.phase === 'ready') {
    const p = project(),
      why = !p
        ? 'Escolha um projeto primeiro.'
        : !agent('codex')?.exe
          ? 'O Codex não foi encontrado neste PC.'
          : !agentOk('codex')
            ? `Codex: ${blockedText('codex').toLowerCase()}.`
            : list().length >= 4
              ? 'Este projeto já tem quatro terminais. Feche um para abrir outro.'
              : '';
    const locked = list().some((t) => t.edit && !t.done);
    if (locked) edit = false;
    return `${head}${colabGoogle}
 <div class="switch"><button data-action="colab-mode" data-mode="review" class="${edit ? '' : 'chosen'}">${icon('Eye')}Revisão</button><button data-action="colab-mode" data-mode="edit" class="edit ${edit ? 'chosen' : ''}" ${locked ? 'disabled' : ''}>${icon('FilePenLine')}Edição</button></div>
 <p>${why ? `<span class="warn">${esc(why)}</span>` : `Abre em <b>${esc(p.name)}</b>, numa conversa nova.`}</p>
 <div class="ops flex">${off()}<button class="primary" data-action="colab-open" ${why || busy ? 'disabled' : ''}>Abrir Codex com este modelo</button></div>`;
  }
  if (c.phase === 'dropped')
    return `${head}<p>O modelo parou de responder e a placa continua gastando. O Órbita não troca de modelo sozinho.</p><div class="ops flex">${off()}<button class="primary" data-action="colab-relink">Religar</button></div>`;
  if (c.phase === 'left')
    return `${head}<p>Esta placa ficou ligada da última vez que o Órbita fechou. Ela continua gastando.</p><div class="ops flex">${off('Devolver placa', 'primary')}</div>`;
  if (c.phase === 'unconfirmed')
    return `${head}<p><b>O Google não confirmou a devolução. A placa pode continuar gastando créditos.</b> O Órbita segue tentando. Para ter certeza, desligue pelo site:</p>${colabSteps()}
 <div class="ops flex"><button data-action="colab-forget">Já desliguei pelo site</button>${c.name ? off('Tentar agora', 'primary') : ''}</div>`;
  if (c.phase === 'returning') return `${head}<p>Esperando o Google confirmar.</p>`;
  return `${head}<p>Costuma levar de 1 a 4 minutos. Pode fechar esta janela.</p><div class="ops flex">${off()}</div>`;
}
function colabQuote(q) {
  const day = q.at && new Date(q.at).toLocaleDateString('pt-BR');
  const poor = q.left < q.most;
  return `<div class="colab-facts"><span>Placa</span><b>${esc(q.gpu)} por até ${q.minutes} min</b><span>Seu saldo</span><b>${credits(q.left)} créditos</b>
 <span>${q.known ? 'Preço por hora' : 'Teto por hora'}</span><b>${credits(q.price)} créditos</b><span>Gasto máximo estimado</span><b>${credits(q.most)} créditos</b></div>
 <p class="fine">${q.known ? `Preço visto em ${day}.` : 'O Google só informa o preço desta placa depois de ligar.'} Se custar mais que isso, o Órbita devolve a placa e avisa.</p>${colabGoogle}
 ${poor ? '<p class="warn">O saldo não cobre este tempo. Escolha menos tempo ou outra placa.</p>' : ''}
 <div class="ops flex"><button data-action="colab-back">Voltar</button><button class="primary" data-action="colab-on" ${poor ? 'disabled' : ''}>Ligar placa</button></div>`;
}
function colabChoice() {
  const row = (key, value, name, hint) =>
    `<label class="balance-choice"><input type="radio" name="colab-${key}" data-colab-pick="${key}" value="${value}" ${String(colabPick[key]) === String(value) ? 'checked' : ''}><b>${name}</b>${hint ? `<small class="end">${hint}</small>` : ''}</label>`;
  return `<fieldset><legend>Placa</legend>${Object.entries(colabGpus).map(([id, hint]) => row('gpu', id, id, hint)).join('')}</fieldset>
 <fieldset class="colab-time"><legend>Tempo máximo</legend>${[30, 60, 120].map((m) => row('minutes', m, `${m} min`)).join('')}</fieldset>
 <fieldset><legend>Modelo</legend>${row('model', 'auto', 'gpt-oss', '20b, ou 120b na placa de 80 GB ou mais')}${row('model', 'qwen', 'Qwen3.8-27B', 'Mais lento e com menos memória na L4')}</fieldset>
 <div class="ops flex"><button class="quiet" data-action="colab-logout">Sair da conta</button><button class="primary" data-action="colab-quote">Ver custo</button></div>`;
}
function colabBody() {
  const v = colab,
    wait = (text) => `<p role="status">${text}</p>`;
  if (v.card) return colabCard(v.card);
  if (v.busy === 'install') return wait('Baixando e preparando. Leva um ou dois minutos.');
  if (v.busy === 'logout') return wait('Saindo da conta…');
  if (v.busy === 'quote') return wait('Conferindo o saldo…');
  if (v.busy || !v.checked) return wait('Conferindo…');
  if (!v.python)
    return `<p>Falta o Python 3.12 ou mais novo, de 64 bits. Baixe em python.org, instale com as opções que já vêm marcadas e volte aqui.</p>
 <div class="ops flex"><button data-action="colab-python">Abrir python.org</button><button class="primary" data-action="colab-check">Conferir de novo</button></div>`;
  if (!v.installed)
    return `<p>Rode um modelo aberto numa placa alugada do Google e use no Codex. Gasta créditos do Colab, e não a sua cota.</p>
 <div class="colab-facts"><span>O que baixa</span><b>google-colab-cli 0.8.1, do Google</b><span>De onde</span><b>pypi.org</b><span>Espaço</span><b>Cerca de 130 MB, na pasta do Órbita</b></div>
 <p class="fine">Seu Python continua como está. O modelo é baixado depois, direto na placa, de github.com e huggingface.co.</p>
 <div class="ops flex"><button class="primary" data-action="colab-install">Baixar e preparar</button></div>`;
  if (!v.signed)
    return `<p>Entre com a conta que tem os créditos. O login acontece no navegador e pede só a permissão do Colab.</p><p class="fine">O Órbita não vê nem guarda sua senha. O acesso fica no cofre do Windows.</p>
 <div class="ops flex"><button class="primary" data-action="colab-login">Entrar com o Google</button></div>`;
  return v.quote ? colabQuote(v.quote) : colabChoice();
}
function colabDialog() {
  const held = dialog.open && modal === 'colab' ? document.activeElement : null;
  const action = held?.dataset.action,
    value = held?.matches?.('[data-colab-pick]') && held.value;
  const v = colab;
  modalBox(
    'colab',
    'Modelo no Colab',
    `${!v.card && v.error ? `<p class="colab-error" role="alert">${esc(v.error)}</p>${v.full ? '<div class="flex colab-again"><button class="secondary" data-action="colab-insist">Tentar por 1 hora</button></div>' : ''}` : ''}${!v.card && v.notice ? `<p role="status">${esc(v.notice)}</p>` : ''}${colabBody()}`,
  );
  // Redesenhar não pode tirar o teclado de quem está escolhendo.
  if (value) dialog.querySelector(`[data-colab-pick][value="${value}"]`)?.focus();
  else if (action) dialog.querySelector(`[data-action="${action}"]:not(:disabled)`)?.focus();
}
function colabTerminal() {
  endColabLogin();
  modalBox(
    'colab',
    'Entrar no Colab',
    `<p>Siga o que aparece abaixo. Se pedir um código, copie do navegador e cole aqui com Ctrl + V.</p><p class="fine">Abriu na janela errada do navegador? Copie o link e cole na certa.</p><div class="colab-term"></div><div class="ops flex"><button data-action="colab-login-copy">Copiar link</button><button data-action="colab-login-stop">Cancelar</button></div>`,
  );
  const term = new Terminal({
    fontFamily: '"Cascadia Mono",Consolas,monospace',
    fontSize: 13,
    cols: 88,
    rows: 14,
    cursorBlink: true,
    scrollback: 500,
    theme: { background: '#0e1014', foreground: '#e0e3e8', cursor: '#82eacb' },
  });
  colabLogin = { term };
  term.open($('.colab-term'));
  term.onData((data) => send('colab', 0, 'login_input', { data }));
  term.attachCustomKeyEventHandler((e) => !(e.ctrlKey && e.code === 'KeyV'));
  term.focus();
  send('colab', 0, 'login');
}
/// O último endereço do Google no terminal, juntando as linhas em que ele quebrou.
function colabLink() {
  const { term } = colabLogin,
    b = term.buffer.active;
  let link = '';
  for (let i = 0; i < b.length; i++) {
    let line = b.getLine(i).translateToString(true);
    const at = line.indexOf('https://accounts.google.com/');
    if (at < 0) continue;
    link = line.slice(at);
    while (++i < b.length && (b.getLine(i).isWrapped || line.length >= term.cols)) link += line = b.getLine(i).translateToString(true);
  }
  return link.split(' ')[0];
}
function copyColabLink() {
  const link = colabLogin && colabLink();
  if (!link) return notify('O link ainda não apareceu. Espere um instante.');
  // Dentro da janela aberta: fora dela o navegador não deixa selecionar.
  const tmp = document.createElement('textarea');
  tmp.value = link;
  dialog.append(tmp);
  tmp.select();
  const ok = document.execCommand('copy');
  tmp.remove();
  colabLogin.term.focus();
  notify(ok ? 'Link copiado. Cole no navegador.' : 'Não foi possível copiar. Selecione o link no terminal.');
}
const colabSend = (op, extra) => send('colab', 0, op, extra);
function colabOff() {
  const c = colab.card;
  if (!c) return;
  const used = [...sessions.values()].some((t) => !t.done && t.colab === c.name);
  if (!used) return colabSend('off');
  modalBox(
    'colab-off',
    'Devolver a placa?',
    `<p>O Codex aberto com este modelo para de responder. O que ele já fez nos arquivos fica.</p><div class="ops flex"><button data-action="dismiss">Cancelar</button><button class="primary" data-action="colab-off-now">Devolver placa</button></div>`,
  );
}
const colabActions = {
  colab: () => {
    colabDialog();
    if (!colab.card && !colab.busy && !(colab.checked && colab.signed)) colabSend('check');
  },
  'colab-check': () => colabSend('check'),
  'colab-install': () => colabSend('install'),
  'colab-login': colabTerminal,
  'colab-login-copy': copyColabLink,
  'colab-login-stop': () => {
    leaveColab();
    colabDialog();
  },
  'colab-logout': () => colabSend('logout'),
  'colab-python': () => linkDialog('https://www.python.org/downloads/windows/'),
  'colab-site': () => linkDialog(colabSite),
  'colab-quote': () => colabSend('quote', { ...colabPick }),
  'colab-back': () => colabSend('unquote'),
  'colab-on': (_, b) => {
    b.disabled = true;
    colabSend('on', { quote: colab.quote.id });
  },
  'colab-insist': (_, b) => {
    b.disabled = true;
    colabSend('on', { quote: colab.quote?.id, insist: true });
  },
  'colab-off': colabOff,
  'colab-off-now': () => {
    dismiss();
    colabSend('off');
  },
  'colab-relink': () => colabSend('relink'),
  'colab-forget': () => colabSend('forget'),
  'colab-mode': (_, b) => {
    edit = b.dataset.mode === 'edit';
    colabDialog();
  },
  'colab-open': () => {
    if (busy || !project() || list().length >= 4 || colab.card?.phase !== 'ready') return;
    busy = true;
    dismiss();
    launch(current, 'codex', { edit, colab: true });
  },
};
document.addEventListener('change', (e) => {
  const key = e.target.dataset?.colabPick;
  if (key) colabPick[key] = key === 'minutes' ? +e.target.value : e.target.value;
});
setInterval(() => {
  const c = colab.card;
  if (!c?.since) return;
  for (const el of document.querySelectorAll('[data-colab-clock]')) el.textContent = colabClock(c);
  for (const el of document.querySelectorAll('[data-colab-left]')) el.textContent = colabLeft(c);
  const soon = c.deadline - Date.now();
  if (c.phase === 'ready' && soon > 0 && soon < 300000 && colabWarned !== c.name) {
    colabWarned = c.name;
    notify('Faltam 5 minutos para o Órbita devolver a placa do Colab.');
  }
}, 1000);
