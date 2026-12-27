'use strict';
// O sino passa pelo terminal do Windows, que pode reordenar o que a CLI escreveu.
// Confere no app de verdade se a lista mostra a pergunta certa e volta à linha dela.
const { prepare, open, allow, clean, wait } = require('./app.cjs'),
  assert = require('node:assert/strict');
(async () => {
  const box = prepare('pendencias', ['Loja', 'Agenda']);
  let app;
  try {
    app = await open(box, 9351);
    const { page } = app;
    page.setDefaultTimeout(6000);
    await allow(page);
    for (const [i, [id, agent]] of [
      [1, 'codex'],
      [2, 'agy'],
    ].entries()) {
      await page.evaluate(([id, a]) => send('start', id, a, { edit: false }), [id, agent]);
      await page.waitForFunction((n) => sessions.size === n, i + 1);
    }
    const type = (sid, text) =>
      page.evaluate(([sid, text]) => send('input', sid, text + '\r'), [sid, text]);
    const far = await page.evaluate(() => [...sessions.keys()][1]);
    await wait(400);
    const wrong = [];
    for (let i = 0; i < 6; i++) {
      await page.evaluate(() => select(1));
      await type(far, '/muito');
      await wait(250);
      await type(far, '/sino');
      await page.waitForFunction((sid) => sessions.get(sid).need === 'called', far);
      // A CLI segue escrevendo depois de perguntar, e a pergunta sai da tela.
      await type(far, '/muito');
      await wait(400);
      await page.click('footer [data-action=attention-list]');
      const text = await page.locator('.need-row').first().innerText();
      if (!text.includes('Posso continuar?')) wrong.push(`lista ${i}: ${text.split('\n').at(-2)}`);
      await page.locator('.need-row [data-action=attention-go]').first().click();
      await wait(250);
      const seen = await page.evaluate((sid) => {
        const { term } = sessions.get(sid),
          b = term.buffer.active;
        return Array.from({ length: term.rows }, (_, i) =>
          b.getLine(b.viewportY + i)?.translateToString(true),
        ).join('\n');
      }, far);
      if (!seen.includes('Posso continuar?')) wrong.push(`volta ${i}`);
    }
    assert.deepEqual(wrong, []);
    console.log('PASS pendências: seis chamados, pergunta certa na lista e volta à linha dela');
  } finally {
    await app?.kill();
    clean(box);
  }
})().catch((e) => {
  console.error(process.env.DETALHE ? e.stack : e.message);
  process.exit(1);
});
