'use strict';
// Trocar de sessão e digitar logo em seguida. Nenhuma tecla pode sumir ou ir para outra sessão.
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
  const check = async (name, run) => {
    try {
      await run();
    } catch (e) {
      failures.push(`${name}: ${e.message}`);
    }
  };
  try {
    const p = await browser.newPage({ viewport: { width: 1320, height: 830 } });
    p.setDefaultTimeout(2500);
    p.on('pageerror', (e) => failures.push(e.message));
    await p.addInitScript(() => {
      const fixture = {
        store: {
          projects: [
            { id: 1, name: 'Loja', path: 'D:\\Exemplo\\Loja' },
            { id: 2, name: 'Agenda', path: 'D:\\Exemplo\\Agenda' },
          ],
          last: 1,
          font: 15,
        },
        agents: [
          ['codex', 'Codex'],
          ['claude', 'Claude Code'],
          ['agy', 'Antigravity'],
        ].map(([id, name]) => ({ id, name, exe: 'demo.exe' })),
        models: [],
      };
      window.ipc = {
        postMessage(str) {
          const m = JSON.parse(str);
          (window.sent ||= []).push(m);
          setTimeout(() => {
            if (m.op === 'select') fixture.store.last = m.id;
            if (['ready', 'select'].includes(m.op))
              receive({ type: 'state', ...structuredClone(fixture) });
          }, 3);
        },
      };
    });
    await p.goto(pathToFileURL(path.resolve(__dirname, '../web/index.html')).href);
    await p.waitForFunction(() => projects.length === 2 && current === 1);
    await p.evaluate(() => {
      let sid = 0;
      for (const [id, a] of [
        [1, 'codex'],
        [1, 'claude'],
        [2, 'agy'],
        [2, 'claude'],
      ])
        receive({ type: 'started', id, sid: ++sid, agent: a, edit: false });
      tab(1);
    });
    await p.waitForFunction(() => active()?.sid === 1 && active().host.contains(document.activeElement));
    // Janela coberta ou PC ocupado: o próximo quadro da tela demora.
    await p.evaluate(() => {
      window.requestAnimationFrame = (run) => setTimeout(run, 500);
    });
    const typed = async (text) => {
      await p.evaluate(() => (sent.length = 0));
      await p.keyboard.type(text);
      return p.evaluate(() => sent.filter((m) => m.op === 'input').map((m) => [m.id, m.text]));
    };
    const all = (sid, text) => [...text].map((c) => [sid, c]);
    await check('aba clicada recebe a primeira tecla', async () => {
      await p.locator('#tabs [data-action=tab][data-id="2"]').click();
      assert.deepEqual(await typed('oi'), all(2, 'oi'));
      await p.locator('#tabs [data-action=tab][data-id="1"]').click();
      assert.deepEqual(await typed('aqui'), all(1, 'aqui'));
    });
    await check('trocar de projeto leva o teclado junto', async () => {
      await p.evaluate(() => select(2));
      const sid = await p.evaluate(() => active().sid);
      assert.deepEqual(await typed('ok'), all(sid, 'ok'));
    });
    await check('a grade usa o terminal escolhido sem esperar um quadro', async () => {
      await p.evaluate(() => {
        grid = [1, 3];
        gridFocus = 1;
        draw();
      });
      assert.deepEqual(await typed('um'), all(1, 'um'));
      await p.evaluate(() => {
        gridFocus = 3;
        draw();
      });
      assert.deepEqual(await typed('tres'), all(3, 'tres'));
      await p.evaluate(() => tab(3));
    });
    await check('janela aberta continua dona do teclado', async () => {
      await p.evaluate(() => settings());
      await p.evaluate(() => draw());
      assert.deepEqual(await typed('nada'), []);
      await p.evaluate(() => dismiss());
    });
    await check('busca aberta continua dona do teclado', async () => {
      await p.keyboard.press('Control+k');
      if (await p.evaluate(() => finder.hidden)) await p.evaluate(() => { finder.hidden = false; search.focus(); });
      await p.evaluate(() => { search.focus(); draw(); });
      assert.deepEqual(await typed('Loja'), []);
      assert.equal(await p.evaluate(() => search.value), 'Loja');
    });

    assert.equal(failures.length, 0, '\n' + failures.join('\n'));
    console.log('PASS foco: aba, projeto, grade, janela e busca, com a tela atrasada');
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
