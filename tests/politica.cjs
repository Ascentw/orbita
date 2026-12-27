'use strict';
// Trava de IAs por projeto na tela. O simulador abaixo recusa como o Rust recusa.
const { chromium } = require('playwright-core'),
  assert = require('node:assert/strict'),
  path = require('node:path'),
  { pathToFileURL } = require('node:url');
(async () => {
  const browser = await chromium.launch({
    executablePath: process.env.ProgramFiles + '\\Google\\Chrome\\Application\\chrome.exe',
    headless: true,
  });
  try {
    const p = await browser.newPage({ viewport: { width: 1420, height: 828 } });
    const errors = [];
    p.on('pageerror', (e) => errors.push(e.message));
    p.setDefaultTimeout(2700);
    await p.addInitScript(() => {
      const team = { lead: 'claude', build: 'codex', review: 'claude', advisor: '', stage: 'lead', rounds: 0 };
      const names = ['Estúdio', 'Portal', 'Raiz', 'Raiz\\Filha', 'Mapa', 'Conversa', 'Histórico'];
      const projects = names.map((name, i) => ({
        id: i + 1,
        name: name.split('\\').pop(),
        path: 'D:\\Exemplo\\' + name,
        team: { ...team },
      }));
      const inside = { 3: [4] };
      const ids = ['codex', 'claude', 'agy'];
      const agents = ids.map((id, i) => ({
        id,
        name: ['Codex', 'Claude Code', 'Antigravity'][i],
        exe: 'demo.exe',
      }));
      const uuid = 'abc0';
      const chat = { title: 'Conversa demo', uuid, parent: null, project: 6, path: projects[5].path, at: 1, archived: false };
      const store = { projects, last: 1, font: 14, width: 302, chats: [chat], library: [{ id: uuid, parent: '' }] };
      const choices = { 2: ['claude'] };
      const access = (id) => {
        const all = [id, ...(inside[id] || [])];
        const pending = all.filter((x) => !choices[x]);
        const blocked_by = {};
        for (const x of all)
          for (const a of ids) if (choices[x] && !choices[x].includes(a)) blocked_by[a] ??= x;
        return {
          choice: choices[id] || null,
          pending,
          blocked_by,
          allowed: pending.length ? [] : ids.filter((a) => !blocked_by[a]),
        };
      };
      window.recorded = [];
      window.launched = [];
      let sid = 0;
      const state = () =>
        receive({
          type: 'state',
          agents,
          models: [],
          store: structuredClone(store),
          policy: Object.fromEntries(projects.map((x) => [x.id, access(x.id)])),
        });
      window.ipc = {
        postMessage(str) {
          const m = JSON.parse(str);
          recorded.push(m);
          setTimeout(() => {
            if (m.op === 'ready') state();
            if (m.op === 'select') {
              store.last = m.id;
              state();
            }
            if (m.op === 'policy') {
              Object.assign(choices, m.choices);
              state();
            }
            if (m.op === 'claude_excerpt')
              receive({ type: 'excerpt', request: m.request, id: m.id, excerpt: 'Pedido recente — Testar a trava.' });
            if (m.op === 'start') {
              if (!access(m.id).allowed.includes(m.text))
                return receive({ type: 'error', text: 'IA não liberada neste projeto.' });
              launched.push(m);
              receive({ type: 'started', sid: ++sid, id: m.id, agent: m.text, edit: m.edit, role: m.role, handoff: m.handoff, original: m.resume });
            }
          }, 5);
        },
      };
    });
    await p.goto(pathToFileURL(path.resolve(__dirname, '../web/index.html')).href);
    const wait = () => p.waitForTimeout(110);
    const click = async (s) => {
      await p.locator(s).first().click();
      await wait();
    };
    const open = async (id) => {
      await p.evaluate((id) => select(id), id);
      await wait();
    };
    const started = () => p.evaluate(() => recorded.filter((m) => m.op === 'start'));
    const live = () => p.evaluate(() => launched);
    const asking = () => p.evaluate(() => dialog.open && modal === 'policy');
    const box = (id, a) => `dialog[open] [data-policy="${id}"][value=${a}]`;
    const card = (a) => `#intro [data-action=start][data-agent=${a}]`;
    const save = '#policy-save';
    await wait();

    // 0. Antes da escolha, o cartão não parece liberado, e a tela diz o que vai acontecer.
    const hint = () => p.innerText('#intro .start-hint');
    const note = (a) => p.innerText(card(a) + ' small');
    for (const a of ['codex', 'claude', 'agy']) assert.match(await note(a), /^Falta liberar/);
    assert.equal(await hint(), 'Nenhuma IA liberada aqui ainda. Clique em uma e o Órbita pergunta quais podem abrir.');
    // Pasta já escolhida: sem esse aviso, e cada cartão diz o seu estado.
    await open(2);
    assert.match(await note('claude'), /^Anthropic/);
    assert.equal(await note('codex'), 'Não liberada aqui');
    assert.equal(await hint(), 'Escolha uma IA e digite sua tarefa no terminal.');
    // Falta só a pasta de dentro: diz qual.
    await p.evaluate(() => receive({ type: 'state', agents, models: [], store: { projects, last: 3, font: 14 },
      policy: { ...policies, 3: { choice: ['claude'], pending: [4], blocked_by: { codex: 3, agy: 3 }, allowed: [] } } }));
    await wait();
    assert.match(await note('claude'), /^Falta liberar/);
    assert.equal(await note('codex'), 'Não liberada aqui');
    assert.equal(await hint(), 'Falta escolher as IAs de Filha, que fica dentro desta pasta. Clique em uma e o Órbita pergunta.');
    await p.evaluate(() => send('ready'));
    await wait();
    await open(1);

    // 1. Primeira abertura: pergunta antes de abrir, sem nada marcado.
    await click(card('codex'));
    assert.equal(await asking(), true);
    assert.equal((await started()).length, 0);
    assert.equal(await p.locator('dialog [data-policy]').count(), 3);
    assert.equal(await p.locator('dialog [data-policy]:checked').count(), 0);
    // O botão diz o que faz: abre só se a IA clicada estiver marcada.
    assert.equal(await p.innerText(save), 'Salvar sem abrir');
    await p.check(box(1, 'codex'));
    assert.equal(await p.innerText(save), 'Liberar e abrir Codex');
    await p.uncheck(box(1, 'codex'));
    assert.equal(await p.innerText(save), 'Salvar sem abrir');
    // Desistir não abre nada e não prende a tela.
    await p.keyboard.press('Escape');
    await wait();
    assert.equal((await started()).length, 0);
    assert.equal(await p.evaluate(() => busy), false);
    // Escolher outra IA salva, mas não abre a que foi clicada.
    await click(card('codex'));
    await p.check(box(1, 'agy'));
    await click(save);
    assert.deepEqual(await p.evaluate(() => recorded.findLast((m) => m.op === 'policy').choices), { 1: ['agy'] });
    assert.equal((await started()).length, 0);
    assert.equal(await asking(), false);
    assert.equal(await p.evaluate(() => busy), false);
    assert.equal(await p.locator(card('codex')).isDisabled(), true);
    // A pergunta vem uma vez só.
    await click(card('agy'));
    assert.equal(await asking(), false);
    assert.deepEqual((await live()).map((m) => [m.id, m.text]), [[1, 'agy']]);

    // 2. A tela falha: o atalho pede uma IA bloqueada e a recusa vem de fora dela.
    await open(2);
    assert.equal(await p.locator(card('codex')).isDisabled(), true);
    assert.equal(await p.locator(card('claude')).isEnabled(), true);
    await p.keyboard.press('Alt+1');
    await wait();
    assert.equal((await live()).length, 1);
    assert.ok((await p.innerText('#notice')).includes('não liberada'));
    assert.equal(await p.evaluate(() => busy), false);
    await click(card('claude'));
    assert.equal((await live()).length, 2);

    // 3. Passar e Continuar só oferecem o que o projeto permite.
    await p.evaluate(() => passDialog(active().sid));
    assert.equal(await p.locator('#destination option').count(), 0);
    assert.equal(await p.locator('#pass-next').isDisabled(), true);
    await p.keyboard.press('Escape');
    await p.evaluate(() => continueChat({ project: 2, uuid: 'abc0', title: 'Demo' }));
    await wait();
    assert.equal(await p.locator('[name=next-agent]:not(:disabled)').count(), 0);
    await p.keyboard.press('Escape');
    // Trocar a escolha pelo menu mostra a atual e não abre sessão.
    await p.evaluate(() => actions.policy(2));
    assert.deepEqual(await p.locator('dialog [data-policy]:checked').evaluateAll((n) => n.map((x) => x.value)), ['claude']);
    await p.check(box(2, 'agy'));
    assert.equal(await p.innerText(save), 'Salvar');
    await click(save);
    assert.equal((await live()).length, 2);
    await p.evaluate(() => passDialog(active().sid));
    assert.deepEqual(await p.locator('#destination option').allInnerTexts(), ['Antigravity · nova sessão em revisão']);
    await p.fill('#summary', 'Resumo fictício');
    await click('#pass-next');
    assert.deepEqual((await live()).slice(2).map((m) => [m.id, m.text, m.edit]), [[2, 'agy', false]]);
    assert.equal(await p.evaluate(() => active().draft.text), 'Resumo fictício');

    // 4. Pasta-mãe pergunta por ela e pela filha, de uma vez.
    await open(3);
    await click(card('claude'));
    assert.equal(await p.locator('dialog [data-policy]').count(), 6);
    await p.check(box(3, 'claude'));
    assert.equal(await p.innerText(save), 'Salvar sem abrir', 'a pasta de dentro ainda bloqueia');
    await p.check(box(3, 'codex'));
    await p.check(box(4, 'claude'));
    await click(save);
    assert.deepEqual((await live()).slice(3).map((m) => [m.id, m.text]), [[3, 'claude']]);
    assert.deepEqual(await p.evaluate(() => agents.filter((a) => agentOk(a.id, 3)).map((a) => a.id)), ['claude']);

    // 5. Mapa: papel, edição e medição sobrevivem à pergunta.
    await open(5);
    await p.evaluate(() => roleDialog('lead'));
    await p.check('#role-write');
    await click('[data-action=open-role]');
    assert.equal(await asking(), true);
    await p.check(box(5, 'claude'));
    await click(save);
    let last = (await live()).at(-1);
    assert.deepEqual([last.id, last.text, last.role, last.edit], [5, 'claude', 'lead', true]);
    await p.evaluate(() => roleDialog('build'));
    assert.equal(await p.locator('[data-action=open-role]').isDisabled(), true);
    await p.keyboard.press('Escape');

    // 6. Retomada do Claude: a conversa escolhida é a que abre.
    await p.evaluate(() => openChat(0));
    await click('#resume-chat');
    assert.equal(await asking(), true);
    await p.check(box(6, 'claude'));
    await click(save);
    last = (await live()).at(-1);
    assert.deepEqual([last.id, last.text, last.resume], [6, 'claude', 'abc0']);

    // 7. Histórico do Codex.
    await open(7);
    await click('[data-action=codex-history]');
    assert.equal(await asking(), true);
    await p.check(box(7, 'codex'));
    await click(save);
    last = (await live()).at(-1);
    assert.deepEqual([last.id, last.text, last.picker], [7, 'codex', true]);

    // Nenhuma abertura saiu sem escolha: só o atalho do item 2 foi recusado.
    assert.equal((await started()).length - (await live()).length, 1);
    assert.deepEqual(errors, []);
    console.log('PASS trava por projeto: pergunta única, recusa, mapa, retomada e repasse');
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
