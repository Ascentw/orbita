'use strict';
// Quem precisa de você: só o que a CLI provou. Silêncio não é término nem pedido.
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
    await p.waitForTimeout(120);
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
    await p.waitForTimeout(60);
    const say = async (sid, text) => {
      await p.evaluate(
        ([sid, text]) => terminalBytes(sid, [...new TextEncoder().encode(text)]),
        [sid, text],
      );
      await p.waitForTimeout(60);
    };
    const needs = () => p.evaluate(() => [...sessions.values()].map((t) => t.need || ''));
    const footer = p.locator('footer [data-action=attention]');
    // O foco chega no próximo quadro. Espera a condição, não um tempo fixo.
    const focused = (sid) =>
      p.waitForFunction(
        (sid) => active()?.sid === sid && sessions.get(sid).host.contains(document.activeElement),
        sid,
        { polling: 20 },
      );
    await focused(1);

    await check('saída comum e silêncio não pedem atenção', async () => {
      await say(2, 'trabalhando\r\n');
      assert.deepEqual(await needs(), ['', '', '', '']);
      assert.equal(await footer.count(), 0);
    });
    await check('título e progresso da CLI não são pedido', async () => {
      await say(2, '\x1b]0;Claude trabalhando\x07\x1b]9;4;3;0\x07\x1b]9;4;0;\x07');
      assert.deepEqual(await needs(), ['', '', '', '']);
    });
    await check('sino em outra sessão pede atenção na aba, na lista e no rodapé', async () => {
      await say(2, '\x07');
      assert.deepEqual(await needs(), ['', 'called', '', '']);
      assert.equal(await p.locator('.tab .need.called').count(), 1);
      assert.equal(await p.locator('.sub[data-id="2"] .need.called').count(), 1);
      assert.match(await footer.innerText(), /1 pede atenção/);
      assert.ok(
        await p.evaluate(() => sessions.get(1).host.contains(document.activeElement)),
        'o foco não muda sozinho',
      );
    });
    await check('aviso de texto da CLI também conta', async () => {
      await say(3, '\x1b]9;Aprovar comando?\x07');
      assert.deepEqual(await needs(), ['', 'called', 'called', '']);
      assert.match(await footer.innerText(), /2 pedem atenção/);
    });
    await check('sessão em que você já está não pede atenção', async () => {
      await say(1, '\x07');
      assert.equal((await needs())[0], '');
    });
    await check('término e falha são diferentes e o pedido vem primeiro', async () => {
      await p.evaluate(() => {
        receive({ type: 'done', sid: 4, code: 0 });
      });
      assert.deepEqual(await needs(), ['', 'called', 'called', 'ended']);
      await p.evaluate(() => attend(sessions.get(4), 'failed'));
      await footer.click();
      await focused(2);
      await footer.click();
      await focused(3);
      assert.equal(await p.evaluate(() => current), 2);
      await footer.click();
      await focused(4);
      assert.deepEqual(await needs(), ['', '', '', '']);
      assert.equal(await footer.count(), 0);
    });
    await check('na grade o pedido leva ao terminal sem desmontar a grade', async () => {
      await p.evaluate(() => {
        grid = [1, 2, 3];
        gridFocus = 1;
        draw();
      });
      await p.waitForTimeout(40);
      await say(3, '\x07');
      assert.match(await p.locator('.pane:nth-of-type(3) .activity').innerText(), /Chamou você/);
      await footer.click();
      await focused(3);
      assert.deepEqual(await p.evaluate(() => [grid.length, gridFocus]), [3, 3]);
      assert.equal((await needs())[2], '');
    });
    await check('com a janela em segundo plano, avisa o Windows uma vez por chamado', async () => {
      const rings = () =>
        p.evaluate(() => (window.sent || []).filter((m) => m.op === 'ring').length);
      await say(2, '\x07');
      assert.equal(await rings(), 0, 'a janela está à vista');
      await p.evaluate(() => attended(sessions.get(2)));
      await p.evaluate(() => (document.hasFocus = () => false));
      await say(2, '\x07');
      await say(2, '\x07');
      assert.equal(await rings(), 1);
      await p.evaluate(() => {
        delete document.hasFocus;
        attended(sessions.get(2));
      });
    });
    await check('silêncio aparece como estado desconhecido', async () => {
      await p.evaluate(() => {
        sessions.get(1).lastOutput = Date.now() - 65000;
        activityLabel(sessions.get(1));
      });
      assert.match(
        await p.locator('.pane:nth-of-type(1) .activity').innerText(),
        /há 1 min · estado desconhecido/,
      );
    });
    await check('nome da sessão não vira HTML no aviso e fechar limpa a fila', async () => {
      await p.evaluate(() => {
        actions['exit-grid']();
        tab(1);
      });
      await focused(1);
      await say(2, '\x07');
      assert.equal(await footer.count(), 1);
      await p.evaluate(() => removeSession(2));
      assert.equal(await footer.count(), 0);
    });

    assert.equal(failures.length, 0, '\n' + failures.join('\n'));
    console.log('PASS atenção: sino, aviso, término, falha, ordem, grade e estado desconhecido');
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
