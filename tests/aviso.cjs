'use strict';
// Aviso do Windows: só com o Órbita fora da vista, sem projeto nem conversa, e o clique volta ao lugar.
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
          windows_notices: true,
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
    const away = (yes) =>
      p.evaluate((yes) => {
        if (yes) document.hasFocus = () => false;
        else delete document.hasFocus;
      }, yes);
    const rings = () =>
      p.evaluate(() => sent.filter((m) => m.op === 'ring').map(({ kind, source, text }) => [kind, source, text]));
    const clear = () => p.evaluate(() => (sent.length = 0));
    const focused = () => p.evaluate(() => active()?.sid);

    await check('diz qual IA e o que houve, sem projeto nem texto do terminal', async () => {
      await away(true);
      await say(2, 'Posso apagar a tabela Clientes? \x07');
      await p.evaluate(() => {
        receive({ type: 'done', sid: 3, code: 1 });
        receive({ type: 'done', sid: 1, code: 0 });
      });
      assert.deepEqual(await rings(), [
        ['called', 'claude', ''],
        ['failed', 'agy', ''],
        ['ended', 'codex', ''],
      ]);
      await away(false);
    });
    await check('à vista não avisa', async () => {
      await clear();
      await say(4, '\x07');
      assert.deepEqual(await rings(), []);
    });
    await check('a cota usa a mesma frase do rodapé', async () => {
      await clear();
      await away(true);
      await p.evaluate(() => {
        quotaUpdate('codex', { window: { left: 0, reset: Date.now() + 1000 } });
        const real = Date.now.bind(Date);
        Date.now = () => real() + 120000;
        quotaDue();
      });
      assert.deepEqual(await rings(), [['quota', 'codex', '']]);
      await away(false);
    });
    await check('clicar no aviso de cota confere o saldo', async () => {
      await clear();
      await p.evaluate(() => receive({ type: 'notice', id: noticeSequence }));
      assert.equal(await p.evaluate(() => modal), 'quota');
      assert.deepEqual(
        await p.evaluate(() => sent.filter((m) => m.op === 'quota').map((m) => m.text)),
        ['codex'],
      );
      await p.evaluate(() => dismiss());
    });
    await check('clicar vai para a sessão do aviso, não para a mais antiga', async () => {
      await p.evaluate(() => {
        attended(sessions.get(2));
        attended(sessions.get(4));
        tab(1);
      });
      await away(true);
      await say(2, '\x07');
      await say(4, '\x07');
      await away(false);
      await p.evaluate(() => receive({ type: 'notice', id: noticeSequence - 1 }));
      assert.equal(await focused(), 1, 'o aviso anterior já expirou');
      await p.evaluate(() => receive({ type: 'notice', id: noticeSequence }));
      assert.equal(await focused(), 4);
      await p.evaluate(() => {
        tab(1);
        receive({ type: 'notice', id: noticeSequence });
      });
      assert.equal(await focused(), 1, 'um aviso vale um clique');
    });
    await check('clicar não fecha uma janela em que a pessoa escrevia', async () => {
      await away(true);
      await p.evaluate(() => attended(sessions.get(4)));
      await say(4, '\x07');
      await away(false);
      await p.evaluate(() => {
        settings();
        receive({ type: 'notice', id: noticeSequence });
      });
      assert.equal(await p.evaluate(() => modal), 'settings');
      assert.equal(await focused(), 1);
      await p.evaluate(() => dismiss());
    });
    await check('sessão removida não quebra o clique', async () => {
      await away(true);
      await p.evaluate(() => attended(sessions.get(4)));
      await say(4, '\x07');
      await away(false);
      await p.evaluate(() => {
        removeSession(4);
        receive({ type: 'notice', id: noticeSequence });
      });
      assert.equal(await focused(), 1);
    });
    await check('aviso antigo não consulta outra cota', async () => {
      await away(true);
      await clear();
      await p.evaluate(() => {
        quotaUpdate('codex', { window: { left: 0, reset: Date.now() + 1000 } });
        const real = Date.now.bind(Date);
        Date.now = () => real() + 120000;
        quotaDue();
        quotaUpdate('codex', { window: { left: 40 } });
        receive({ type: 'notice', id: noticeSequence });
      });
      assert.equal(await p.evaluate(() => sent.some((m) => m.op === 'quota')), false);
      await away(false);
    });
    await check('dá para desligar em Configurações', async () => {
      await clear();
      await p.evaluate(() => settings());
      const toggle = p.getByRole('switch', { name: 'Avisos do Windows' });
      assert.equal(await toggle.getAttribute('aria-checked'), 'true');
      if (process.env.FOTO) await p.screenshot({ path: process.env.FOTO });
      await toggle.click();
      assert.deepEqual(
        await p.evaluate(() => sent.filter((m) => m.op === 'notices').map((m) => m.enabled)),
        [false],
      );
      await p.evaluate(() =>
        receive({
          type: 'state',
          store: { projects, last: current, font: 15, quiet: false },
          agents,
          models: [],
        }),
      );
      assert.equal(await toggle.getAttribute('aria-checked'), 'false');
      assert.equal(await p.evaluate(() => document.activeElement.dataset.action), 'notices');
      await away(true);
      await clear();
      await p.evaluate(() => tellWindows('called', 'codex', { sid: 1 }));
      assert.deepEqual(await rings(), [[undefined, undefined, '']], 'só pisca a barra');
      assert.equal(await p.evaluate(() => pendingNotice), null);
    });

    assert.equal(failures.length, 0, '\n' + failures.join('\n'));
    console.log('PASS aviso: frase, à vista, cota, clique, janela aberta e desligado');
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
