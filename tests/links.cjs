'use strict';
// Link que a CLI escreve no terminal. A pessoa vê o endereço inteiro antes, e só o clique dela abre.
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
    const p = await browser.newPage({ viewport: { width: 800, height: 560 } });
    const errors = [],
      native = [],
      popups = [];
    p.on('pageerror', (e) => errors.push(e.message));
    p.on('dialog', (d) => (native.push(d.message()), d.dismiss()));
    p.on('popup', (w) => popups.push(w.url()));
    p.setDefaultTimeout(2700);
    await p.addInitScript(() => {
      window.recorded = [];
      const store = { projects: [{ id: 1, name: 'Loja', path: 'D:\\Exemplo\\Loja' }], last: 1, font: 14 };
      const agents = [{ id: 'claude', name: 'Claude Code', exe: 'demo.exe' }];
      window.ipc = {
        postMessage(str) {
          const m = JSON.parse(str);
          recorded.push(m);
          if (m.op === 'ready') setTimeout(() => receive({ type: 'state', agents, models: [], store, policy: {} }), 5);
        },
      };
    });
    await p.goto(pathToFileURL(path.resolve(__dirname, '../web/index.html')).href);
    await p.waitForFunction(() => projects.length);
    await p.evaluate(() => receive({ type: 'started', sid: 1, id: 1, agent: 'claude', edit: false }));
    const asked = () => p.evaluate(() => recorded.filter((m) => m.op === 'link').map((m) => m.text));
    const clickLink = async (url) => {
      await p.evaluate(
        (url) =>
          new Promise((done) =>
            sessions.get(1).term.write(`\x1b[2J\x1b[3;5H\x1b]8;;${url}\x1b\\abrir a página\x1b]8;;\x1b\\`, done),
          ),
        url,
      );
      const at = await p.evaluate(() => {
        const { term, host } = sessions.get(1),
          r = host.querySelector('.xterm-screen').getBoundingClientRect();
        return { x: r.x + (r.width / term.cols) * 8.5, y: r.y + (r.height / term.rows) * 2.5 };
      });
      await p.mouse.move(at.x - 30, at.y + 60);
      await p.waitForTimeout(60);
      await p.mouse.move(at.x, at.y);
      await p.waitForTimeout(60);
      await p.mouse.click(at.x, at.y);
      await p.waitForTimeout(90);
    };
    const asking = () => p.evaluate(() => dialog.open && modal === 'link');

    // 1. A pergunta é do Órbita, em português, com o endereço inteiro à vista.
    const long = 'https://exemplo.test/' + 'pasta-comprida/'.repeat(30) + 'fim?tema=1#parte';
    await clickLink(long);
    assert.deepEqual(native, [], 'apareceu a pergunta em inglês do navegador');
    assert.equal(await asking(), true);
    assert.ok((await p.innerText('dialog')).includes(long));
    assert.equal(await p.innerText('.link-site'), 'exemplo.test');
    const fits = await p.$eval('.link-address', (n) => {
      const r = n.getBoundingClientRect(), s = getComputedStyle(n), d = n.closest('dialog');
      return n.scrollWidth <= n.clientWidth && s.textOverflow !== 'ellipsis' && r.right <= innerWidth && d.scrollWidth <= d.clientWidth;
    });
    assert.equal(fits, true, 'o endereço ficou cortado');
    assert.deepEqual(await asked(), []);
    // Um Enter solto não abre. Cancelar e Esc também não.
    await p.keyboard.press('Enter');
    assert.deepEqual(await asked(), []);
    if (await asking()) await p.keyboard.press('Escape');
    assert.equal(await asking(), false);
    await clickLink(long);
    await p.click('dialog .ops [data-action=dismiss]');
    assert.deepEqual(await asked(), []);
    assert.equal(await p.evaluate(() => document.activeElement.classList.contains('xterm-helper-textarea')), true);

    // 2. Abrir pede uma vez só, com o mesmo endereço que apareceu.
    await clickLink(long);
    await p.click('#link-open');
    assert.deepEqual(await asked(), [long]);
    assert.equal(await asking(), false);

    // 3. Letra parecida de outro alfabeto aparece desmascarada.
    await clickLink('https://ex\u0435mplo.test/');
    assert.match(await p.innerText('.link-site'), /^xn--/);
    await p.keyboard.press('Escape');

    // 4. Endereço disfarçado, programa e arquivo não viram pergunta nem pedido.
    for (const bad of ['https://banco.test@outro.test/', 'file:///C:/Windows/notepad.exe', 'ms-settings:privacy', 'javascript:alert(1)']) {
      await clickLink(bad);
      assert.equal(await asking(), false, bad);
    }
    await p.evaluate(() => ($('#notice').hidden = true));
    await clickLink('https://banco.test@outro.test/');
    assert.equal(await p.isVisible('#notice'), true);

    // 5. O endereço é texto. Marcação dentro dele não vira página.
    await clickLink('https://exemplo.test/<img src=x onerror=alert(1)>');
    assert.equal(await p.locator('dialog img').count(), 0);
    await p.keyboard.press('Escape');

    assert.equal((await asked()).length, 1);
    assert.deepEqual([native, popups, errors], [[], [], []]);
    console.log('PASS link do terminal: pergunta própria, endereço inteiro, só http e https, um clique abre');
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
