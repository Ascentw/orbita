'use strict';
// O teto vale no processo, não só na tela: pedido direto ao app também é recusado,
// nada abre além do combinado, e a contagem sobrevive ao fechamento.
const { prepare, open, allow, clean, wait, endSessions } = require('./app.cjs'),
  assert = require('node:assert/strict');
(async () => {
  const box = prepare('limites', ['Loja']);
  let app, page;
  const boot = async () => {
    app = await open(box, 9353);
    page = app.page;
    page.setDefaultTimeout(6000);
  };
  const ask = () =>
    page.evaluate(() => send('start', 1, 'codex', { edit: true, role: 'build', measure: false }));
  const attempt = async (n) => {
    await ask();
    await page.waitForFunction(() => currentRun()?.live);
    const deadline = Date.now() + 6000;
    while (box.starts().length < n && Date.now() < deadline) await wait(30);
    assert.equal(box.starts().length, n, 'a CLI de teste precisa confirmar a abertura');
    await page.evaluate(() => {
      runAction('blocked', {});
    });
    await page.waitForFunction((n) => currentRun().steps.length === n && !currentRun().live, n);
    await endSessions(page);
  };
  const refused = async (count) => {
    await page.evaluate(() => notify(''));
    await ask();
    await page.waitForFunction(() => /teto de \d+ tentativas/.test($('#notice').textContent));
    await wait(250);
    assert.equal(box.starts().length, count, 'nenhum processo abriu além do teto');
  };
  try {
    await boot();
    await allow(page);
    await page.evaluate(() => {
      const plan = { lead: '', advisor: '', build: 'codex', review: '', tuning: {} };
      send('team', 1, 'assist', { kind: 'feature', plan, cap: 2 });
    });
    await page.waitForFunction(() => currentRun()?.cap === 2);
    await attempt(1);
    await attempt(2);
    await refused(2);
    await app.kill();
    await boot();
    await refused(2);
    // Libera pelo botão da tela. Dois cliques rápidos valem um.
    await page.evaluate(() => teamMap());
    await page.locator('[data-action=extend-run]').dblclick();
    await page.waitForFunction(() => currentRun().cap === 4);
    await wait(250);
    assert.equal(await page.evaluate(() => currentRun().cap), 4);
    assert.equal(box.starts().length, 2, 'liberar não abre sessão');
    await attempt(3);
    assert.equal(box.starts().length, 3);
    console.log('PASS limites: teto vale no app, resiste a reabrir e só a pessoa libera');
  } finally {
    await app?.kill();
    clean(box);
  }
})().catch((e) => {
  console.error(process.env.DETALHE ? e.stack : e.message);
  process.exit(1);
});
