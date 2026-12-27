'use strict';
// Uma aprovação vale para os arquivos testados. Mudou depois, o relatório precisa dizer.
const { prepare, open, allow, clean } = require('./app.cjs'),
  assert = require('node:assert/strict'),
  fs = require('node:fs'),
  path = require('node:path');
(async () => {
  const box = prepare('versao', ['Loja']);
  let app;
  try {
    app = await open(box, 9349);
    let page = app.page;
    page.setDefaultTimeout(7000);
    await allow(page);
    const cwd = await page.evaluate(() => projects[0].path);
    const file = path.join(cwd, 'filtro.js');
    fs.writeFileSync(file, 'um');
    await page.evaluate(() => {
      const plan = { lead: '', advisor: '', build: 'codex', review: '', tuning: {} };
      send('team', 1, 'assist', { kind: 'feature', plan });
    });
    await page.waitForFunction(() => currentRun());
    await page.evaluate(() => {
      send('start', 1, 'codex', { edit: true, role: 'build', measure: true });
    });
    await page.waitForFunction(() => currentRun()?.live);
    await page.evaluate(() => {
      const { sid } = list()[0];
      send('input', sid, 'test result: ok. 3 passed; 0 failed; 0 ignored\r');
    });
    await page.waitForFunction(() => seenResults().length);
    await page.evaluate(() => runAction('record', {}));
    await page.waitForFunction(() => teamOf().stage === 'decision');
    await page.evaluate(() => testCheck());
    assert.equal(await page.locator('.seen-row').count(), 2, 'o eco repetido conta uma vez');
    await page.locator('.seen-row').first().click();
    assert.equal(await page.inputValue('#run-passed'), '3');
    await page.check('#run-confirm');
    await page.click('#run-approve');
    await page.waitForFunction(() => projects[0].runs.at(-1).checks[0]?.version);

    // A referência chega depois do primeiro estado. O relatório já aberto deve reagir.
    await page.waitForFunction(() => $('#tested-version')?.innerText.includes('Sem mudanças detectadas'));
    const note = async () => {
      await page.evaluate(() => {
        if (dialog.open) dismiss();
        runReport();
      });
      await page.waitForFunction(
        () => !/Conferindo/.test($('#tested-version')?.innerText ?? 'Conferindo'),
      );
      return page.innerText('.run-checks');
    };
    assert.match(
      await page.innerText('.run-checks'),
      /Aprovado[\s\S]*Sem mudanças detectadas desde o registro do veredito/,
    );
    // Trabalho de ferramenta não é mudança na entrega.
    fs.mkdirSync(path.join(cwd, 'node_modules'));
    fs.writeFileSync(path.join(cwd, 'node_modules/a.js'), 'x');
    assert.match(await note(), /Sem mudanças detectadas desde o registro do veredito/);

    await page.selectOption('#run-useful', 'partial');
    await page.waitForFunction(() => projects[0].runs.at(-1).useful === 'partial');

    // Fecha, muda um arquivo com o app fechado e abre de novo.
    await app.kill();
    fs.writeFileSync(file, 'dois');
    app = await open(box, 9349);
    page = app.page;
    page.setDefaultTimeout(7000);
    const old = await note();
    assert.match(old, /A pasta difere da referência salva com o veredito/);
    assert.match(old, /Arquivos recentes.*filtro\.js/);
    assert.doesNotMatch(old, /node_modules/);
    assert.equal(await page.inputValue('#run-useful'), 'partial');
    assert.match(old, /Visto no terminal · Codex · 3 passaram · 0 falharam/);
    assert.equal(await page.locator('.run-checks .good').count(), 0);
    console.log('PASS versão: aprovação vale só para os arquivos testados, mesmo após reabrir');
  } finally {
    await app?.kill();
    clean(box);
  }
})().catch((e) => {
  console.error(process.env.DETALHE ? e.stack : e.message);
  process.exit(1);
});
