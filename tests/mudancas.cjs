'use strict';
// Mudanças: ver o que a IA alterou, comentar a linha e devolver como rascunho. Nunca aprova.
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
  try {
    const p = await browser.newPage({ viewport: { width: 1320, height: 830 } });
    p.setDefaultTimeout(2500);
    p.on('pageerror', (e) => failures.push('página: ' + e.message));
    await p.addInitScript(() => {
      window.fixture = {
        store: { projects: [{ id: 1, name: 'Loja', path: 'D:\\Exemplo\\Loja' }, { id: 2, name: 'Site', path: 'D:\\Exemplo\\Site' }], last: 1, font: 15 },
        agents: [['codex', 'Codex'], ['claude', 'Claude Code'], ['agy', 'Antigravity']].map(([id, name]) => ({ id, name, exe: 'demo.exe' })),
        models: [],
      };
      window.disk = {
        1: { more: 0, files: [
          { name: 'web/filtro.js', state: 'changed', note: '', added: 2, removed: 1, rows: [[1, 1, 'function filtra(lista) {'], [2, null, '  return lista;'], [null, 2, '  const <b>x</b> = 1;'], [null, 3, '  return lista.filter(Boolean);'], [3, 4, '}'], [null, null, ''], [40, 41, 'fim']] },
          { name: '.env', state: 'changed', note: 'secret', added: 1, removed: 1, rows: [] },
          { name: 'foto.png', state: 'new', note: 'binary', added: 0, removed: 0, rows: [] },
        ] },
        2: { more: 0, files: [] },
      };
      let sid = 0;
      window.recorded = [];
      window.ipc = {
        postMessage(str) {
          const m = JSON.parse(str);
          recorded.push(m);
          setTimeout(() => {
            if (m.op === 'ready') receive({ type: 'state', ...structuredClone(fixture) });
            if (m.op === 'start') receive({ type: 'started', id: m.id, sid: ++sid, agent: m.text, edit: m.edit, role: m.role });
            if (m.op === 'changes' && !window.mute) receive({ type: 'changes', id: m.id, request: m.request, seen: window.fail ? null : structuredClone(disk[m.id]), error: window.fail || null });
            if (m.op === 'draft_input') receive({ type: 'draft_queued', sid: m.id, request: m.request });
          }, 3);
        },
      };
    });
    const check = async (name, run) => {
      try {
        await p.goto(pathToFileURL(path.resolve(__dirname, '../web/index.html')).href);
        await p.waitForFunction(() => projects.length === 2);
        await run();
      } catch (e) {
        failures.push(`${name}: ${e.message}`);
      }
    };
    const sent = (op) => p.evaluate((op) => recorded.filter((m) => m.op === op), op);
    const show = async () => {
      await p.locator('header [data-action=changes]').click();
      await p.waitForFunction(() => reviews.get(current)?.files);
    };
    const start = async (id, edit) => {
      const n = await p.evaluate(() => sessions.size);
      await p.evaluate(([id, e]) => { edit = e; start(agent(id)); }, [id, edit]);
      await p.waitForFunction((n) => sessions.size === n + 1, n);
    };
    const comment = async (line, text, file = 'web/filtro.js') => {
      await p.locator(`.row-line button[data-file="${file}"]`, { hasText: new RegExp(`^${line}$`) }).last().click();
      await p.locator('#note-text').fill(text);
      await p.locator('.note-form [type=submit]').click();
    };
    const foot = async () => (await p.locator('.changes-foot').innerText()).replace(/\s+/g, ' ');

    await check('abre, lê e mostra arquivos e linhas como texto', async () => {
      await show();
      assert.deepEqual((await sent('changes')).map((m) => m.id), [1]);
      assert.equal(await p.locator('.changes-head p').first().innerText().then((t) => t.replace(/ · lido às.*/, '')), '3 arquivos · +3 −2');
      assert.equal(await p.locator('.row-line').count(), 6);
      assert.equal(await p.locator('.row-line.in code').first().innerText(), '  const <b>x</b> = 1;');
      assert.equal(await p.locator('.row-line b').count(), 0);
      assert.match(await p.locator('.changes').innerText(), /arquivo com segredo[\s\S]*Arquivo binário/);
      assert.match(await p.locator('#safe-note').innerText(), /somente leitura/);
      await p.screenshot({ path: path.join(__dirname, 'capturas/mudancas.png') });
    });
    await check('o botão fecha sem avisar o app de um relatório que não existe, e o Painel segue separado', async () => {
      await show();
      await p.locator('header [data-action=report]').click();
      assert.equal((await sent('report_open')).length, 1);
      await p.locator('#docs [data-action=close-file]').click();
      assert.equal(await p.locator('#reader').isHidden(), true);
      assert.equal((await sent('report_close')).length, 0);
      await show();
      await p.locator('#docs [data-action=refresh-file]').click();
      assert.equal((await sent('report_refresh')).length, 0);
      assert.equal((await sent('changes')).length, 3);
      await p.locator('header [data-action=changes]').click();
      assert.equal(await p.locator('#reader').isHidden(), true);
    });
    await check('comenta pelo teclado, filtra segredo e volta o foco para a linha', async () => {
      await show();
      await p.locator('.change-file').first().focus();
      for (let i = 0; i < 4; i++) await p.keyboard.press('ArrowDown');
      assert.equal(await p.evaluate(() => document.activeElement.textContent), '3');
      await p.keyboard.press('Enter');
      await p.keyboard.type('some o vazio, senha: abc123');
      await p.keyboard.press('Control+Enter');
      assert.match(await p.locator('.note').innerText(), /some o vazio, \[credencial removida\]/);
      assert.equal(await p.evaluate(() => document.activeElement.textContent), '3');
      await p.keyboard.press('Enter');
      await p.keyboard.press('Escape');
      assert.equal(await p.locator('.note-form').count(), 0);
      assert.equal(await p.locator('#reader').isHidden(), false);
      assert.match(await foot(), /1 comentário Abra uma sessão para mandar/);
      assert.equal(await p.locator('[data-action=change-send]').isDisabled(), true);
    });
    await check('prepara rascunho para quem edita, e só conta como inserido depois de entrar', async () => {
      await start('codex', true);
      await start('claude', false);
      await show();
      await comment(3, 'Trate nulo');
      await comment(2, 'Nome ruim');
      assert.equal(await p.locator('#note-to option:checked').innerText(), await p.evaluate(() => `${sessions.get(1).label} · edição`));
      await p.locator('[data-action=change-send]').click();
      const text = await p.locator('#summary').inputValue();
      assert.match(text, /1\) web\/filtro\.js, linha 3 “return lista\.filter\(Boolean\);”: Trate nulo/);
      assert.ok(!text.includes('\n') && text.length <= 1800);
      assert.equal(await p.evaluate(() => active().sid), 1);
      assert.equal((await sent('input')).length + (await sent('draft_input')).length, 0, 'nada vai sozinho');
      await p.locator('dialog [data-action=dismiss]').first().click();
      assert.match(await foot(), /2 comentários/);
      await p.evaluate(() => reviewDraft(1));
      await p.locator('#draft-ready').check();
      await p.locator('#insert').click();
      await p.waitForFunction(() => !sessions.get(1).draft);
      assert.doesNotMatch(await foot(), /comentários? /);
      assert.match(await p.locator('.note.sent').first().innerText(), /Inserido às .*continua igual/);
      await p.evaluate(() => (disk[1].files[0].rows[3][2] = '  return lista.filter((x) => x != null);'));
      await p.locator('#docs [data-action=refresh-file]').click();
      await p.waitForFunction(() => !reviews.get(1).loading);
      assert.match(await p.locator('.changes-head .note').innerText(), /a linha já mudou. Confira se resolveu/);
    });
    await check('linha que mudou antes do envio segura o rascunho', async () => {
      await start('codex', true);
      await show();
      await comment(3, 'Trate nulo');
      await p.evaluate(() => (disk[1].files[0].rows[3][2] = 'outra coisa'));
      await p.locator('[data-action=change-send]').click();
      await p.waitForFunction(() => !reviews.get(1).loading);
      assert.equal(await p.evaluate(() => !!sessions.get(1).draft), false);
      assert.match(await p.locator('.changes-head .note').innerText(), /mudou depois do comentário/);
    });
    await check('linha que só desceu continua comentada no lugar certo', async () => {
      await show();
      await comment(3, 'Trate nulo');
      await p.evaluate(() => {
        const rows = disk[1].files[0].rows;
        rows.splice(1, 0, [null, 2, '  // nova']);
        for (const row of rows.slice(2)) if (row[1]) row[1]++;
      });
      await p.locator('#docs [data-action=refresh-file]').click();
      await p.waitForFunction(() => !reviews.get(1).loading);
      assert.equal(await p.evaluate(() => reviews.get(1).notes[0].line), 4);
      assert.equal(await p.locator('.lines .note').count(), 1);
    });
    await check('reler não apaga o que está sendo escrito', async () => {
      await show();
      await p.locator('.row-line button').nth(3).click();
      await p.keyboard.type('metade do');
      await p.evaluate(() => readChanges(1));
      await p.waitForFunction(() => !reviews.get(1).loading);
      await p.keyboard.type(' texto');
      assert.equal(await p.locator('#note-text').inputValue(), 'metade do texto');
    });
    await check('falha explica o motivo e mantém a leitura e os comentários', async () => {
      await show();
      await comment(3, 'Trate nulo');
      await p.evaluate(() => { window.fail = 'O Git demorou demais para responder. Tente de novo.'; readChanges(1); });
      await p.waitForFunction(() => !reviews.get(1).loading);
      assert.match(await p.locator('.changes-head').innerText(), /demorou demais[\s\S]*3 arquivos/);
      assert.equal(await p.locator('.lines .note').count(), 1);
    });
    await check('resposta velha não troca a tela, e cada projeto tem a sua', async () => {
      await show();
      await comment(3, 'Trate nulo');
      await p.evaluate(() => {
        receive({ type: 'changes', id: 1, request: 0, seen: { files: [], more: 0 } });
        receive({ type: 'changes', id: 9, request: 1, seen: { files: [], more: 0 } });
        select(2);
      });
      assert.equal(await p.evaluate(() => reviews.get(1).files.length), 3);
      await p.evaluate(() => { fixture.store.last = 2; receive({ type: 'state', ...structuredClone(fixture) }); });
      assert.equal(await p.locator('#reader').isHidden(), true);
      await show();
      assert.match(await p.locator('.changes:visible').innerText(), /Nada mudou desde a última versão salva/);
      assert.equal(await p.locator('.changes:visible .note').count(), 0);
      await p.evaluate(() => { fixture.store.projects.pop(); fixture.store.last = 1; receive({ type: 'state', ...structuredClone(fixture) }); });
      assert.equal(await p.evaluate(() => reviews.has(2) || documents.has(-2)), false);
    });
    await check('na decisão, mostra o último teste e leva ao registro, sem aprovar', async () => {
      await p.evaluate(() => {
        fixture.store.projects[0].runs = [{ kind: 'feature', start: 1, end: null, steps: [], live: null, checks: [{ at: Date.now() - 300000, passed: 8, failed: 1, approved: false }] }];
        fixture.store.projects[0].team = { ...teamOf(), stage: 'decision' };
        receive({ type: 'state', ...structuredClone(fixture) });
        actions.team();
      });
      await p.locator('dialog [data-action=changes]').click();
      assert.equal(await p.locator('dialog').isVisible(), false);
      assert.match(await foot(), /Último teste informado há 5 min.*Ver e comentar não aprova nada/);
      await p.locator('.changes-foot [data-action=test-check]').click();
      assert.equal(await p.evaluate(() => modal), 'check');
      assert.equal((await sent('run')).length, 0);
    });
    await check('o cartão inclui os arquivos mudados num clique, sem repetir nem abrir o painel', async () => {
      await start('codex', true);
      await start('claude', false);
      await p.evaluate(() => passDialog(1));
      assert.equal(await p.locator('#card-files').isHidden(), true);
      await p.locator('#result-template').click();
      await p.locator('#card-result').fill('Filtro pronto.');
      await p.locator('#card-files').click();
      const result = () => p.locator('#card-result').inputValue();
      const all = 'Filtro pronto. Arquivos mudados desde a última versão salva: web/filtro.js (+2 −1), .env (+1 −1), foto.png (novo).';
      await p.waitForFunction((all) => document.querySelector('#card-result').value === all, all);
      assert.match(await p.locator('#summary').inputValue(), /Resultado — Filtro pronto\. Arquivos mudados/);
      await p.evaluate(() => disk[1].files.splice(1, 2));
      await p.locator('#card-files').click();
      await p.waitForFunction((all) => document.querySelector('#card-result').value !== all, all);
      assert.equal(await result(), 'Filtro pronto. Arquivos mudados desde a última versão salva: web/filtro.js (+2 −1).');
      await p.evaluate(() => (window.fail = 'Esta pasta não usa Git.'));
      await p.locator('#card-files').click();
      await p.waitForFunction(() => /não usa Git/.test(document.querySelector('#pass-note').textContent));
      assert.match(await result(), /^Filtro pronto\. Arquivos/);
      await p.locator('dialog [data-action=dismiss]').first().click();
      assert.equal(await p.locator('#reader').isHidden(), true);
    });
    await check('cabe na janela mínima, sem rolagem de lado', async () => {
      await p.setViewportSize({ width: 800, height: 560 });
      await start('codex', true);
      await show();
      await comment(3, 'Trate nulo. ' + 'x'.repeat(200));
      const wide = await p.evaluate(() => [document.documentElement, ...document.querySelectorAll('.changes-body,.changes-foot,header')].filter((e) => e.scrollWidth > e.clientWidth + 1).map((e) => e.className || e.tagName));
      assert.deepEqual(wide, []);
      await p.screenshot({ path: path.join(__dirname, 'capturas/mudancas-min.png') });
    });
  } finally {
    await browser.close();
  }
  if (failures.length) {
    console.error('FALHOU mudancas\n' + failures.join('\n'));
    process.exit(1);
  }
  console.log('PASSOU mudancas');
})();
