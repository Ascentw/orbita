'use strict';
// Cópias separadas na tela: oferecer só quando cabe, mostrar antes, trazer e retirar com lista.
// As respostas do app são simuladas. O trabalho com o Git é provado em src/copies*.rs.
const { chromium } = require('playwright-core'),
  assert = require('node:assert/strict'),
  path = require('node:path'),
  { pathToFileURL } = require('node:url');
(async () => {
  const browser = await chromium.launch({
    executablePath: process.env.ProgramFiles + '\\Google\\Chrome\\Application\\chrome.exe',
    headless: true,
  });
  const failures = [];
  let passed = 0;
  try {
    const p = await browser.newPage({ viewport: { width: 1320, height: 830 } });
    p.setDefaultTimeout(2500);
    p.on('pageerror', (e) => failures.push('página: ' + e.message));
    await p.addInitScript(() => {
      const A = '0198a000-0000-7000-8000-00000000000a';
      window.fixture = {
        store: { projects: [{ id: 1, name: 'Loja', path: 'D:\\Exemplo\\Loja' }, { id: 2, name: 'Site', path: 'D:\\Exemplo\\Site' }], last: 1, font: 15 },
        agents: [['codex', 'Codex'], ['claude', 'Claude Code'], ['agy', 'Antigravity']].map(([id, name]) => ({ id, name, exe: 'demo.exe' })),
        models: [],
        policy: { 1: { choice: ['codex', 'claude'], pending: [], blocked_by: { agy: 1 }, allowed: ['codex', 'claude'] }, 2: { choice: [], pending: [], blocked_by: {}, allowed: [] } },
        tasks: { broken: false, born: [A], items: { 1: { title: 'Vitrine', created: 5, owner: 1, links: [{ id: 1, agent: 'claude', native: A, edit: true, opened: 5, at: 5, direct: true, copy: 7 }] } } },
        copies: { items: [], busy: false, limit: 3 },
      };
      window.fakeCopy = (extra) => ({ id: 7, project: 1, folder: 'C:\\Perfil\\OrbitaCopias\\7\\Loja', branch: 'orbita-copia-7', short: 'abcdef12', at: Date.now() - 60000, state: 'ok', pending: 2, ...extra });
      window.answers = {
        copy_check: { kind: 'check', seen: { token: '7:abc', id: 7, folder: 'C:\\Perfil\\OrbitaCopias\\7\\Loja', branch: 'orbita-copia-7', from: 'principal', short: 'abcdef12', subject: '<img src=x onerror=alert(1)>', unsaved: ['-rf <b>.js'], ignored: ['node_modules/'], submodules: ['peças'], above: ['D:\\Exemplo\\CLAUDE.md'] } },
        copy_plan: { kind: 'plan', seen: { token: 't1', files: [{ name: 'web/<i>filtro</i>.js', state: 'changed' }, { name: 'velho.txt', state: 'gone' }], clash: [], left: ['debug.log'] } },
        copy_look: { kind: 'look', seen: { token: 'l1', pending: [], ignored: [], doubts: [], commits: 0, clear: true } },
        copy_create: { kind: 'make', copy: 7, seen: null },
        copy_bring: { kind: 'bring', seen: 2 },
        copy_leave: { kind: 'leave', seen: null },
        changes: { kind: 'changes', seen: { more: 0, files: [{ name: 'web/filtro.js', state: 'changed', note: '', added: 1, removed: 0, rows: [[null, 1, 'nova']] }] } },
      };
      let sid = 0;
      window.recorded = [];
      window.ipc = {
        postMessage(str) {
          const m = JSON.parse(str);
          recorded.push(m);
          setTimeout(() => {
            if (m.op === 'ready') receive({ type: 'state', ...structuredClone(fixture) });
            if (m.op === 'start') receive({ type: 'started', id: m.id, sid: ++sid, agent: m.text, edit: m.edit, apart: m.apart || null });
            const a = answers[m.op];
            if (!a || (m.op === 'changes' && !m.copy)) return;
            if (m.op === 'copy_create' && !a.error) receive({ type: 'copies', copies: { items: [fakeCopy()], busy: false, limit: 3 } });
            if (m.op === 'copy_leave' && !a.error) receive({ type: 'copies', copies: { items: [], busy: false, limit: 3 } });
            receive({ type: 'copy_done', id: m.id, copy: m.copy, request: m.request, error: null, ...structuredClone(a) });
          }, 3);
        },
      };
    });
    const check = async (name, run, before) => {
      try {
        await p.goto(pathToFileURL(path.resolve(__dirname, '../web/index.html')).href);
        await p.waitForFunction(() => projects.length === 2);
        if (before) await p.evaluate(before);
        await p.evaluate(() => { fixture.store.last = 1; receive({ type: 'state', ...structuredClone(fixture) }); home = false; draw(); });
        await run();
        passed++;
      } catch (e) {
        failures.push(`${name}: ${e.message}`);
      }
    };
    const sent = (op) => p.evaluate((op) => recorded.filter((m) => m.op === op), op);
    const start = async (extra) => {
      const n = await p.evaluate(() => sessions.size);
      await p.evaluate((extra) => launch(1, 'codex', extra), extra);
      await p.waitForFunction((n) => sessions.size === n + 1, n);
    };
    const title = () => p.locator('dialog h2').innerText();
    const withCopy = () => (fixture.copies.items = [fakeCopy()]);
    const dialogText = () => p.locator('dialog').innerText();

    await check('sem ninguém editando, nada muda e nada é perguntado', async () => {
      assert.equal(await p.locator('[data-apart] button').count(), 0);
      assert.equal((await sent('copy_check')).length, 0);
      assert.equal(await p.locator('header [data-action=copies]').count(), 0);
      await start({ edit: false });
      await p.evaluate(() => choose());
      assert.equal((await sent('copy_check')).length, 0);
    });
    await check('com um editor na pasta, oferece a cópia, mostra o que não vai e só cria depois do sim', async () => {
      await start({ edit: true });
      await p.evaluate(() => choose());
      await p.locator('dialog [data-action=apart-new]').click();
      await p.waitForSelector('#copy-create');
      const text = await dialogText();
      for (const part of ['OrbitaCopias\\7\\Loja', 'principal · abcdef12', '-rf <b>.js', 'node_modules/', 'peças', 'CLAUDE.md', '<img src=x', 'orbita-copia-7'])
        assert.ok(text.includes(part), part);
      assert.equal(await p.locator('dialog img, dialog li b').count(), 0, 'nome virou HTML');
      assert.deepEqual(await p.locator('[name=apart-agent]').evaluateAll((n) => n.map((x) => x.value)), ['codex', 'claude'], 'IA não liberada apareceu');
      assert.equal((await sent('copy_create')).length, 0);
      await p.screenshot({ path: path.join(__dirname, 'capturas/copia-separada.png') });
      await p.locator('[name=apart-agent][value=claude]').check();
      await p.locator('#copy-create').click();
      await p.waitForFunction(() => sessions.size === 2);
      const [made] = await sent('copy_create'),
        opened = (await sent('start')).at(-1);
      assert.deepEqual([made.token, made.confirmed], ['7:abc', true]);
      assert.deepEqual([opened.text, opened.edit, opened.apart, opened.task], ['claude', true, 7, true]);
      assert.equal(await p.locator('.pane .apart').count(), 1);
      assert.equal(await p.locator('nav .apart').count(), 1);
      assert.match(await p.locator('header [data-action=copies]').innerText(), /1 cópia/);
    });
    await check('sem condição, uma frase explica e não há botão', async () => {
      await start({ edit: true });
      await p.evaluate(() => { answers.copy_check = { kind: 'check', seen: null, error: 'Este projeto não usa Git, e a cópia separada depende dele.' }; choose(); });
      await p.waitForFunction(() => document.querySelector('dialog [data-apart]')?.textContent);
      assert.match(await p.locator('dialog [data-apart]').innerText(), /Sem cópia separada: Este projeto não usa Git/);
      assert.equal(await p.locator('dialog [data-action=apart-new]').count(), 0);
    });
    await check('falha ao criar não abre IA nem trava a tela', async () => {
      await start({ edit: true });
      await p.evaluate(() => { answers.copy_create = { kind: 'make', copy: 7, seen: null, error: 'Falta espaço.' }; choose(); });
      await p.locator('dialog [data-action=apart-new]').click();
      await p.locator('#copy-create').click();
      await p.waitForFunction(() => document.querySelector('#notice').textContent === 'Falta espaço.');
      assert.equal((await sent('start')).length, 1);
      assert.equal(await p.evaluate(() => busy), false);
    });
    await check('editar na cópia não tranca o projeto, e editar no projeto não tranca a cópia', async () => {
      await start({ edit: true, apart: 7 });
      await p.evaluate(() => choose());
      assert.equal(await p.locator('dialog [data-action=edit]').isDisabled(), false);
      await p.evaluate(() => { dismiss(); actions['copy-session'](7); });
      assert.equal(await p.locator('#copy-edit').isDisabled(), true);
      await p.evaluate(() => dismiss());
      assert.deepEqual(await p.evaluate(() => [editing(1), editing(1, 7), editing(1, 8)]), [false, true, false]);
    }, withCopy);
    await check('ver a cópia usa a própria aba, comenta só nela e leva a trazer com lista', async () => {
      await start({ edit: true });
      await start({ edit: true, apart: 7 });
      await p.locator('header [data-action=copies]').click();
      assert.match(await dialogText(), /2 arquivos para trazer/);
      assert.equal((await sent('copy_count')).length, 1, 'a lista não pediu a contagem ao abrir');
      await p.evaluate(() => receive({ type: 'copies', copies: { ...structuredClone(fixture.copies), items: [{ ...fixture.copies.items[0], pending: 3 }] } }));
      assert.match(await dialogText(), /3 arquivos para trazer/);
      assert.equal((await sent('copy_count')).length, 1, 'redesenhar pediu de novo');
      await p.locator('[data-action=copy-changes]').click();
      await p.waitForFunction(() => reviews.get(7000001)?.files);
      const asked = (await sent('changes')).at(-1);
      assert.deepEqual([asked.id, asked.copy], [1, 7]);
      await p.locator('.row-line.in button').first().click();
      await p.locator('#note-text').fill('Ajuste');
      await p.keyboard.press('Control+Enter');
      assert.deepEqual(await p.locator('#note-to option').evaluateAll((n) => n.map((x) => x.value)), ['2'], 'ofereceu quem está em outra pasta');
      assert.equal(await p.locator('[data-action=copy-plan]').isDisabled(), true, 'há alguém editando o projeto');
      await p.evaluate(() => { receive({ type: 'done', sid: 1, code: 0 }); });
      await p.locator('[data-action=copy-plan]').click();
      await p.waitForSelector('#copy-bring');
      assert.match(await dialogText(), /2 arquivos entram[\s\S]*web\/<i>filtro<\/i>\.js[\s\S]*velho\.txt[\s\S]*debug\.log/);
      assert.equal((await sent('copy_bring')).length, 0);
      await p.screenshot({ path: path.join(__dirname, 'capturas/copia-trazer.png') });
      await p.locator('#copy-bring').click();
      await p.waitForFunction(() => /2 arquivos entraram/.test(document.querySelector('#notice').textContent));
      const [m] = await sent('copy_bring');
      assert.deepEqual([m.copy, m.token, m.confirmed], [7, 't1', true]);
    }, withCopy);
    await check('conflito mostra o motivo e não oferece trazer', async () => {
      await p.evaluate(() => { answers.copy_plan.seen.clash = [{ name: 'web/filtro.js', why: 'também mudou no projeto' }]; copyActions['copy-plan'](7); });
      await p.waitForFunction(() => modal === 'bring');
      assert.equal(await title(), 'Não dá para trazer ainda');
      assert.match(await dialogText(), /web\/filtro\.js também mudou no projeto/);
      assert.equal(await p.locator('#copy-bring').count(), 0);
    }, withCopy);
    await check('retirar sem perda é direto; com perda pede a lista; com dúvida não deixa', async () => {
      await p.evaluate(() => { answers.copy_look.seen = { token: 'l2', pending: ['a.js'], ignored: ['solto/'], doubts: [], commits: 2 }; copyActions['copy-look'](7); });
      await p.waitForFunction(() => modal === 'leave');
      assert.match(await dialogText(), /será apagado[\s\S]*a\.js[\s\S]*solto\/[\s\S]*2 versões no ramo orbita-copia-7/);
      assert.equal(await p.locator('#copy-leave').isDisabled(), true);
      await p.locator('#copy-lose').check();
      await p.evaluate(() => { dismiss(); answers.copy_look.seen = { token: 'l3', pending: [], ignored: [], doubts: ['web/link'], commits: 0 }; copyActions['copy-look'](7); });
      await p.waitForFunction(() => modal === 'leave');
      assert.match(await dialogText(), /web\/link/);
      assert.equal(await p.locator('#copy-leave').count(), 0);
      await p.evaluate(() => { dismiss(); answers.copy_look.seen = { token: 'l4', pending: [], ignored: [], doubts: [], commits: 0 }; copyActions['copy-look'](7); });
      await p.locator('#copy-leave').click();
      await p.waitForFunction(() => copyBoard.items.length === 0);
      const [m] = await sent('copy_leave');
      assert.deepEqual([m.token, m.confirmed], ['l4', false]);
      assert.equal(await p.locator('header [data-action=copies]').count(), 0);
    }, withCopy);
    await check('sessão aberta na cópia segura a retirada', async () => {
      await start({ edit: false, apart: 7 });
      await p.evaluate(() => copyActions['copy-look'](7));
      assert.equal((await sent('copy_look')).length, 0);
      assert.match(await p.locator('#notice').innerText(), /Encerre as sessões/);
    }, withCopy);
    await check('ao reabrir, a cópia aparece na lateral, e a sumida avisa sem oferecer apagar', async () => {
      assert.match(await p.locator('nav .copy-mark').getAttribute('title'), /mudanças para trazer/);
      await p.evaluate(() => receive({ type: 'copies', copies: { items: [fakeCopy({ state: 'missing', pending: null })], busy: false, limit: 3 } }));
      assert.match(await p.locator('nav .copy-mark').getAttribute('title'), /precisa de atenção/);
      await p.locator('header [data-action=copies]').click();
      assert.match(await dialogText(), /A pasta sumiu ou foi movida/);
      assert.equal(await p.locator('[data-action=copy-look]').count(), 0);
      await p.locator('[data-action=copy-forget]').click();
      assert.equal((await sent('copy_forget'))[0].copy, 7);
    }, withCopy);
    await check('conversa da cópia retoma com um clique, e sem a cópia explica', async () => {
      await p.evaluate(() => actions.task());
      assert.match(await p.locator('.task-list .task-row').innerText(), /cópia separada/);
      await p.locator('.task-list [data-action=task-go]').click();
      await p.waitForFunction(() => sessions.size === 1);
      assert.equal((await sent('start'))[0].link, 1);
      await p.evaluate(() => { removeSession(1); receive({ type: 'copies', copies: { items: [], busy: false, limit: 3 } }); actions.task(); });
      const go = p.locator('.task-list [data-action=task-go]');
      assert.equal(await go.isDisabled(), true);
      assert.match(await go.getAttribute('title'), /não está mais no lugar/);
    }, withCopy);
  } finally {
    await browser.close();
  }
  if (failures.length) {
    console.log(`${failures.length} falhas\n- ${failures.join('\n- ')}`);
    process.exitCode = 1;
  } else console.log(`PASS cópias separadas: ${passed} cenários de tela`);
})();
