'use strict';
// Backup das conversas, em Configurações. A tela só pede e mostra: quem lê, cifra e confere é o
// lado Rust. O código de recuperação passa por aqui uma vez e some quando a janela muda.
let backup = null,
  backupNote = null;
const backupSteps = { list: 'Procurando as conversas', copy: 'Copiando e conferindo', point: 'Fechando o ponto', check: 'Conferindo', restore: 'Restaurando' };
const askBackup = (text, extra) => send('backup', 0, text, extra);
const backupCount = (n, one, more) => `${n.toLocaleString('pt-BR')} ${n === 1 ? one : more}`;
const backupDate = (ms) => new Date(ms).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
const backupSize = (n) => (n >= 1e9 ? (n / 1e9).toFixed(1) + ' GB' : Math.max(n / 1e6, 0.1).toFixed(1) + ' MB').replace('.', ',');
const sameDisk = 'A cópia fica no mesmo disco das originais: protege contra apagamento e corrupção, mas não contra a perda do disco.';
function backupFailed(list) {
  if (!list?.length) return '';
  const rows = list.slice(0, 50).map((f) => `<li><code>${esc(f.path)}</code> ${esc(f.why)}</li>`);
  return `<details><summary>Ver quais</summary><ul>${rows.join('')}</ul>${list.length > 50 ? `<p class="fine">E mais ${list.length - 50}.</p>` : ''}</details>`;
}
function backupLast(b) {
  const x = b.last,
    made = b.points[0]?.made || x?.made;
  if (!made) return '<p>Nenhuma cópia ainda.</p>';
  const names = { claude: 'do Claude Code', codex: 'do Codex', agy: 'do Antigravity', orbita: 'do Órbita' };
  const facts = x && [
    x.failed.length && `<p class="warn">${backupCount(x.failed.length, 'arquivo ficou', 'arquivos ficaram')} de fora desta cópia.</p>${backupFailed(x.failed)}`,
    x.absent.length && `<p class="fine">Nada encontrado ${x.absent.map((a) => names[a]).join(', ')}. Pasta personalizada não é copiada.</p>`,
    x.busy && `<p class="fine">${backupCount(x.busy, 'conversa estava em uso e foi copiada', 'conversas estavam em uso e foram copiadas')} até a última linha inteira.</p>`,
    x.outside + x.links && `<p class="fine">Fora da cópia: ${[x.outside && backupCount(x.outside, 'item não reconhecido', 'itens não reconhecidos'), x.links && backupCount(x.links, 'atalho ou item só na nuvem', 'atalhos ou itens só na nuvem')].filter(Boolean).join(' e ')}.</p>`,
  ].filter(Boolean).join('');
  const total = x && x.claude + x.codex + x.agy + x.own;
  const seen = b.checked && `<p class="${b.checked.failed ? 'warn' : 'fine'}">Conferido em ${backupDate(b.checked.at || b.checked.made)}: ${b.checked.failed ? backupCount(b.checked.failed, 'arquivo não abriu', 'arquivos não abriram') : 'tudo certo'}.</p>`;
  return `<p><b>Última cópia: ${backupDate(made)}</b>${x ? `<br>${backupCount(total, 'arquivo', 'arquivos')} · ${backupSize(x.bytes)}` : ''}</p>${facts || ''}${seen || ''}`;
}
function backupBody() {
  const b = backup;
  if (!b) return '<p class="fine">Vendo onde está a última cópia…</p>';
  const note = backupNote ? `<div class="${backupNote.warn ? 'warn' : ''}" role="status"><p>${esc(backupNote.text)}</p>${backupFailed(backupNote.failed)}</div>` : '';
  const act = (action, label, cls = 'secondary') => `<button class="${cls}" data-action="backup-${action}">${label}</button>`;
  let foot;
  if (b.job)
    foot = `<div class="backup-job flex"><span>${backupSteps[b.job.stage] || 'Trabalhando'}…</span><progress ${b.job.total && b.job.stage !== 'list' ? `value="${b.job.done / b.job.total}"` : ''} aria-label="Progresso do backup"></progress>${act('cancel', 'Cancelar')}</div>`;
  else if (!b.folder) foot = act('start', 'Fazer backup agora', 'primary') + act('use', 'Usar um backup que já existe');
  else if (!b.ready) foot = act('folder', 'Escolher outra pasta') + act('use', 'Usar um backup que já existe');
  else foot = act('start', 'Fazer backup agora', 'primary') + (b.points.length ? act('check', 'Conferir') + act('restore', 'Restaurar em outra pasta') : '') + act('folder', 'Trocar pasta', 'quiet');
  return `${backupLast(b)}
 ${b.folder ? `<p><code>${esc(b.folder)}</code></p>` : ''}
 ${b.folder && !b.ready ? '<p class="warn">Não encontrei o backup nesta pasta. Ligue o disco ou escolha outra.</p>' : ''}
 ${b.folder && b.ready && b.same_disk ? `<p class="fine warn">${sameDisk}</p>` : ''}
 ${note}${b.job ? foot : `<div class="backup-ops">${foot}</div>`}`;
}
function backupSection() {
  return `<section id="backup"><h3>Backup das conversas</h3><div>${backupBody()}</div>
 <p class="fine">Copia as conversas do Claude Code, do Codex e do Antigravity, as notas que o Claude guarda por projeto e os arquivos do Órbita, só quando você pedir. Fica cifrado na pasta escolhida. Ficam de fora logins, chaves, configurações e os arquivos dos projetos.</p></section>`;
}
/// Troca só esta parte. Redesenhar a janela a cada passo tiraria o foco de quem está nela.
function showBackup() {
  const slot = $('#backup > div');
  if (!slot) return;
  const kept = slot.contains(document.activeElement) && document.activeElement.dataset.action;
  slot.innerHTML = backupBody();
  if (kept) slot.querySelector(`[data-action="${kept}"]`)?.focus();
}
const backupModal = () => modal.startsWith('backup-');
/// Chamado ao fechar: o código e o que foi digitado não ficam na página.
function closeBackup() {
  if (modal === 'backup-code') askBackup('forget');
  dialog.replaceChildren();
}
function receiveBackup(m) {
  if (m.type === 'backup_picked') {
    const field = $('#backup-path');
    if (field && m.path) {
      field.value = m.path;
      field.oninput();
    }
    return;
  }
  if (m.type === 'backup_error') {
    const slot = $('#backup-error');
    if (slot) {
      slot.textContent = m.text;
      // Depois de confirmar, o código já não vale: só resta recomeçar.
      const go = $('#backup-go');
      if (go) go.disabled = false;
      return;
    }
    backupNote = { text: m.text, warn: true };
    if (modal === 'settings') showBackup();
    else notify(m.text);
    return;
  }
  const { code, code_folder: folder, needs_code: needs, done, ...view } = m;
  if (code) return codeDialog(code, folder, m.same_disk);
  backup = view;
  if (needs) {
    if (modal !== 'backup-restore') return checkDialog();
    $('#backup-key').hidden = false;
    $('#backup-error').textContent = 'Este backup veio de outro Windows. Digite o código de recuperação.';
    $('#backup-key').focus();
    $('#backup-key').oninput();
    return;
  }
  if (done) backupDone(done);
  if (backupModal() && (view.job || modal === 'backup-use')) {
    // Já é Configurações: o resumo acabou de chegar e não precisa ser pedido de novo.
    modal = 'settings';
    settings();
  } else if (modal === 'settings') showBackup();
}
function backupDone({ kind, result: r, error, warning }) {
  const failed = r?.failed || [];
  if (error) {
    const kept = { copy: ' A última cópia pronta continua como estava.', restore: ' A pasta escolhida pode ter ficado incompleta. As originais não foram tocadas.' };
    backupNote = { text: error + (kept[kind] || ''), warn: true };
  } else if (kind === 'copy')
    backupNote = failed.length
      ? { text: `Cópia pronta, mas ${backupCount(failed.length, 'arquivo ficou', 'arquivos ficaram')} de fora.`, warn: true }
      : { text: warning ? 'Cópia pronta. Não consegui guardar este resultado no cadastro do Órbita.' : 'Cópia pronta e conferida.' };
  else if (kind === 'check')
    backupNote = failed.length
      ? { text: `${failed.length} de ${backupCount(r.files, 'arquivo', 'arquivos')} não ${failed.length === 1 ? 'abriu' : 'abriram'}. Se as originais ainda existem, faça um novo backup: ele grava de novo o que estragou.`, failed, warn: true }
      : { text: `${backupCount(r.files, 'arquivo conferido', 'arquivos conferidos')}. Tudo certo.` };
  else
    backupNote = {
      text: `${backupCount(r.files, 'arquivo restaurado', 'arquivos restaurados')} em ${r.path}. ${failed.length ? backupCount(failed.length, 'não voltou', 'não voltaram') + '. ' : ''}As originais não foram tocadas. Devolver ao lugar é um passo manual, com as CLIs fechadas e com calma.`,
      failed,
      warn: !!failed.length,
    };
  if (modal !== 'settings') notify(backupNote.text);
}
const pathField = (label, hint) =>
  `<label for="backup-path">${label}</label><div class="backup-path flex"><input id="backup-path" spellcheck="false" autocomplete="off" placeholder="${hint}"><button class="secondary" data-action="backup-pick">Procurar…</button></div>`;
const backupFoot = (label) =>
  `<p id="backup-error" class="warn" role="alert"></p><div class="ops flex"><button class="secondary" data-action="settings">Voltar</button><button id="backup-go" class="primary" disabled>${label}</button></div>`;
/// Liga os campos ao botão. `ready` diz se já dá para pedir.
function backupForm(fields, ready, go) {
  const button = $('#backup-go');
  const run = () => {
    if (button.disabled) return;
    $('#backup-error').textContent = '';
    button.disabled = true;
    go();
  };
  button.onclick = run;
  for (const field of fields) {
    field.oninput = () => (button.disabled = !ready());
    field.onkeydown = (e) => e.key === 'Enter' && run();
    field.oninput();
  }
  fields[0].focus();
}
function folderDialog(existing) {
  modalBox(
    existing ? 'backup-use' : 'backup-folder',
    existing ? 'Usar um backup que já existe' : 'Onde guardar o backup',
    `<p>${existing ? 'Aponte para a pasta do backup. Nada é copiado nem restaurado agora.' : 'De preferência em outro disco. O Órbita cria ali a pasta “Backup do Órbita”, ou continua a que já existir.'}</p>
 ${pathField('Pasta', existing ? 'E:\\Backup do Órbita' : 'E:\\')}${backupFoot(existing ? 'Usar esta pasta' : 'Continuar')}`,
  );
  const path = $('#backup-path');
  backupForm([path], () => path.value.trim(), () => askBackup(existing ? 'use' : 'start', { path: path.value }));
}
function codeDialog(code, folder, same) {
  modalBox(
    'backup-code',
    'Guarde o código de recuperação',
    `<p>Neste Windows o backup abre sozinho. Depois de formatar, ou em outro PC, <b>só este código abre</b>. Ele aparece uma vez e o Órbita não guarda.</p>
 <div class="backup-key flex"><code id="backup-code">${esc(code)}</code><button class="secondary" data-action="backup-copy">Copiar</button></div>
 <p class="fine">Guarde fora deste PC, no papel ou num gerenciador de senhas. O Windows pode manter o que você copia no histórico (Win + V).</p>
 <p>O backup fica em <code>${esc(folder)}</code></p>${same ? `<p class="warn">${sameDisk}</p>` : ''}
 <label class="flex"><input type="checkbox" id="backup-saved">Guardei o código em lugar seguro</label>
 <p id="backup-error" class="warn" role="alert"></p>
 <div class="ops flex"><button class="secondary" data-action="dismiss">Cancelar</button><button id="backup-confirm" class="primary" disabled>Fazer backup</button></div>`,
  );
  const saved = $('#backup-saved'),
    go = $('#backup-confirm');
  saved.onchange = () => (go.disabled = !saved.checked);
  go.onclick = () => {
    go.disabled = true;
    askBackup('confirm', { saved: saved.checked });
  };
}
const keyField = (hidden) =>
  `<input id="backup-key" ${hidden ? 'hidden' : ''} spellcheck="false" autocomplete="off" placeholder="Código de recuperação" aria-label="Código de recuperação">`;
function checkDialog() {
  modalBox('backup-check', 'Conferir o backup', `<p>Este backup veio de outro Windows. Digite o código de recuperação.</p>${keyField()}${backupFoot('Conferir')}`);
  const key = $('#backup-key');
  backupForm([key], () => key.value.trim(), () => askBackup('check', { point: backup.points[0].id, code: key.value }));
}
function restoreDialog() {
  modalBox(
    'backup-restore',
    'Restaurar em outra pasta',
    `<p>As originais não são tocadas. Os arquivos vão para uma pasta nova ou vazia, com as mesmas datas. Devolver ao lugar é um passo manual, para fazer com calma e com as CLIs fechadas.</p>
 <p class="fine warn">Na pasta restaurada as conversas ficam legíveis, sem a cifra do backup.</p>
 <label for="backup-point">Cópia</label><select id="backup-point">${backup.points.map((p) => `<option value="${esc(p.id)}">${backupDate(p.made)}</option>`).join('')}</select>
 ${pathField('Pasta nova ou vazia', 'D:\\Conversas restauradas')}${keyField(true)}${backupFoot('Restaurar')}`,
  );
  const [path, key, point] = [$('#backup-path'), $('#backup-key'), $('#backup-point')];
  backupForm(
    [path, key],
    () => path.value.trim() && (key.hidden || key.value.trim()),
    () => askBackup('restore', { point: point.value, path: path.value, code: key.hidden ? '' : key.value }),
  );
}
const backupActions = {
  'backup-start': () => {
    backupNote = null;
    if (!backup?.folder) folderDialog(false);
    else askBackup('start');
  },
  'backup-folder': () => folderDialog(false),
  'backup-use': () => folderDialog(true),
  'backup-pick': () => askBackup('pick'),
  'backup-check': () => {
    backupNote = null;
    askBackup('check', { point: backup.points[0].id });
  },
  'backup-restore': () => {
    backupNote = null;
    restoreDialog();
  },
  'backup-cancel': () => askBackup('cancel'),
  'backup-copy': () => {
    // Dentro da janela aberta: fora dela o navegador não deixa selecionar.
    const tmp = document.createElement('textarea');
    tmp.value = $('#backup-code').textContent;
    dialog.append(tmp);
    tmp.select();
    const ok = document.execCommand('copy');
    tmp.remove();
    notify(ok ? 'Código copiado.' : 'Não foi possível copiar. Anote o código.');
  },
};
