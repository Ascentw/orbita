'use strict';
// IAs permitidas por projeto. Esta tela só pergunta e esconde; quem recusa é src/policy.rs.
let policies = {},
  waitingLaunch = null;
const blockedBy = (a, id = current) => policies[id]?.blocked_by[a];
const agentOk = (a, id = current) => !blockedBy(a, id);
function blockedText(a, id = current) {
  const by = blockedBy(a, id);
  if (!by) return '';
  return by === id ? 'Não liberada aqui' : `Bloqueada por ${project(by)?.name}`;
}
/// Falta uma escolha nesta pasta ou em alguma de dentro. O clique pergunta antes de abrir.
function pendingText(id = current) {
  const pending = policies[id]?.pending || [];
  if (!pending.length) return '';
  if (pending.includes(id))
    return 'Nenhuma IA liberada aqui ainda. Clique em uma e o Órbita pergunta quais podem abrir.';
  const names = pending.map((x) => project(x)?.name).join(', ');
  return `Falta escolher as IAs de ${names}, que ${pending.length > 1 ? 'ficam' : 'fica'} dentro desta pasta. Clique em uma e o Órbita pergunta.`;
}
/// Caminho único para abrir uma IA. Pergunta antes quando falta uma escolha.
function launch(id, a, extra) {
  if (!policies[id]?.pending.length) return send('start', id, a, extra);
  const w = (waitingLaunch = { id, a, extra });
  // Quem chama ainda fecha a própria janela depois desta linha.
  setTimeout(() => {
    if (waitingLaunch === w) policyDialog(id);
  });
}
function cancelLaunch() {
  if (!waitingLaunch || waitingLaunch.saved) return;
  waitingLaunch = pendingPass = null;
  busy = false;
  draw();
}
function resumeLaunch() {
  const w = waitingLaunch;
  if (!w?.saved || policies[w.id]?.pending.length) return;
  waitingLaunch = null;
  if (agentOk(w.a, w.id)) return send('start', w.id, w.a, w.extra);
  pendingPass = null;
  busy = false;
  draw();
  notify(`${agent(w.a).name}: ${blockedText(w.a, w.id).toLowerCase()}. Nada foi aberto.`);
}
function policyDialog(id) {
  const p = project(id),
    access = policies[id];
  if (!p || !access) return;
  const rows = [id, ...access.pending.filter((x) => x !== id)].map((x) => project(x));
  const limits = [...new Set(Object.values(access.blocked_by))].filter((x) => x !== id);
  modalBox(
    'policy',
    'IAs permitidas',
    `<p>Marque quais IAs o Órbita pode abrir ${rows.length > 1 ? 'em cada pasta' : 'nesta pasta'}. A IA marcada pode ler os arquivos daqui e enviar partes à empresa dela.</p>
 ${rows
   .map((r) => {
     const mine = policies[r.id].choice || [];
     return `<fieldset class="policy-row"><legend class="cut">${esc(r.name)}</legend><p class="chat-path">${esc(r.path)}</p>${agents
       .map(
         (a) =>
           `<label class="balance-choice"><input type="checkbox" data-policy="${r.id}" value="${a.id}" ${mine.includes(a.id) ? 'checked' : ''}>${logo(a.id)}<b>${a.name}</b><small class="end">${providers[a.id]}</small></label>`,
       )
       .join('')}</fieldset>`;
   })
   .join('')}
 ${rows.length > 1 ? '<p class="fine">As outras pastas ficam dentro desta. Quem abre a pasta de fora também alcança as de dentro.</p>' : ''}
 ${limits.length ? `<p class="fine">Pastas dentro desta também limitam: ${esc(limits.map((x) => project(x)?.name).join(', '))}.</p>` : ''}
 <p class="fine">Sem nenhuma marcada, nenhuma IA abre. Dá para mudar depois no menu do projeto. Vale só para o que é aberto pelo Órbita.</p>
 <div class="ops flex"><button data-action="dismiss">Cancelar</button><button class="primary" id="policy-save">Salvar</button></div>`,
  );
  // A IA clicada só abre se ficar liberada aqui e em todas as pastas de dentro.
  const label = () => {
    const a = waitingLaunch?.a,
      free = rows.every((r) => dialog.querySelector(`[data-policy="${r.id}"][value="${a}"]:checked`));
    const inner = access.blocked_by[a] && !rows.some((r) => r.id === access.blocked_by[a]);
    $('#policy-save').textContent = !a
      ? 'Salvar'
      : free && !inner
        ? `Liberar e abrir ${agent(a).name}`
        : 'Salvar sem abrir';
  };
  for (const n of dialog.querySelectorAll('[data-policy]')) n.onchange = label;
  label();
  $('#policy-save').onclick = () => {
    const choices = Object.fromEntries(rows.map((r) => [r.id, []]));
    for (const n of dialog.querySelectorAll('[data-policy]:checked'))
      choices[n.dataset.policy].push(n.value);
    if (waitingLaunch) waitingLaunch.saved = true;
    dismiss();
    send('policy', id, '', { choices });
  };
}
