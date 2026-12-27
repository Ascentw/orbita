const { chromium } = require('playwright-core'),
  { pathToFileURL } = require('url'),
  { resolve } = require('path'),
  assert = require('assert');
(async () => {
  const b = await chromium.launch({
    executablePath: process.env.ProgramFiles + '\\Google\\Chrome\\Application\\chrome.exe',
    headless: true,
  });
  try {
    const p = await b.newPage({ viewport: { width: 1270, height: 780 } });
    const errors = [];
    p.on('pageerror', (e) => {
      console.log(e);
      errors.push(e.message);
    });
    p.on('console', (m) => {
      if (m.type() === 'error') console.log(m.text());
    });
    await p.addInitScript(() => {
      let store = { projects: [], last: 0, font: 15 },
        seq = 0;
      const agents = ['codex', 'claude', 'agy'].map((id, i) => ({
        id,
        name: ['Codex', 'Claude Code', 'Antigravity'][i],
        exe: 'C:\\Apps\\' + id + '.exe',
      }));
      const state = () => window.receive({ type: 'state', store, agents });
      window.input = [];
      window.ipc = {
        postMessage(str) {
          const { op, id, text, edit } = JSON.parse(str);
          setTimeout(() => {
            if (op === 'ready' || op === 'detect') state();
            if (op === 'add') {
              let id = store.projects.length + 1,
                name = ['Loja virtual', 'App de entregas'][id - 1] || 'Outros';
              store.projects.push({ id, name, path: 'D:\\Projetos\\' + name });
              store.last = id;
              state();
            }
            if (op === 'select') {
              store.last = id;
              state();
            }
            if (op === 'font') {
              store.font = id;
              state();
            }
            if (op === 'input') input.push({ id, text });
            if (op === 'rename') {
              store.projects.find((x) => x.id === id).name = text;
              state();
            }
            if (op === 'start') {
              let sid = ++seq;
              receive({ type: 'started', id, sid, agent: text, edit });
              terminalBytes(
                sid,
                Array.from(
                  new TextEncoder().encode(
                    '\x1b[38;5;84m✓\x1b[0m    Teste de integração  •  ' +
                      text +
                      ' \r\n\r\n  C:\\Projetos\\Teste\r\n  > ',
                  ),
                ),
              );
            }
          }, 5);
        },
      };
    });
    await p.goto(pathToFileURL(resolve(__dirname, '../web/index.html')).href);
    let click = async (s) => {
      await p.locator(s).first().click({ timeout: 2200 });
      await p.waitForTimeout(110);
    };
    let snap = async (s) => {
      await p.waitForTimeout(230);
      await p.screenshot({ path: __dirname + '/capturas/' + s + '.png' });
    };
    await p.waitForSelector('.home', { timeout: 3000 });
    await snap('home');
    await click('.home button');
    await snap('picker');
    await click('[data-agent=codex]');
    await click('header [data-action=new]');
    await click('dialog [data-action=edit]');
    await click('dialog [data-agent=claude]');
    await snap('pair');
    assert.equal(await p.locator('.pane:visible').count(), 2);
    await click('header [data-action=new]');
    assert(await p.locator('dialog [data-action=edit]').isDisabled());
    await click('dialog [data-agent=agy]');
    await p.keyboard.type('teste');
    await p.waitForTimeout(80);
    assert.equal(
      await p.evaluate(() =>
        input
          .filter((m) => m.id === 3)
          .map((m) => m.text)
          .join('')
          .slice(-5),
      ),
      'teste',
    );
    await click('.add');
    assert.equal(await p.locator('.pane:visible').count(), 0);
    await click('[data-agent=claude]');
    await click('.entry button');
    assert.equal(await p.locator('.pane:visible').count(), 3);
    await snap('three');
    await p.keyboard.press('Alt+f');
    assert.equal(await p.locator('.pane:visible').count(), 1);
    await p.keyboard.press('Control+b');
    await p.keyboard.press('Control+k');
    await p.keyboard.type('entregas');
    await p.keyboard.press('Enter');
    await p.waitForTimeout(120);
    assert.equal(await p.locator('.pane:visible').count(), 1);
    await p.setViewportSize({ width: 810, height: 575 });
    await click('.prefs');
    await snap('settings');
    await p.keyboard.press('Escape');
    await click('.entry .tool:visible');
    await click('dialog [data-action=rename]');
    await p.locator('dialog input').fill('<img src=x onerror=alert(1)>');
    await p.keyboard.press('Enter');
    await p.waitForTimeout(120);
    assert.equal(await p.locator('nav img').count(), 0);
    await click('.pane:visible .top [data-action=close]');
    await click('dialog [data-action=stop]');
    await snap('small');
    assert.equal(errors.length, 0);
    console.log('PASS UI');
  } finally {
    await b.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
