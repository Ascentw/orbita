'use strict';
// Critério do roadmap: as seis direções entre as três IAs, com o mesmo cartão.
// Iscas inventadas não podem chegar ao destino, e nada pode ser enviado sem Enter.
const { prepare, open, allow, clean, wait } = require('./app.cjs'),
  assert = require('node:assert/strict'),
  fs = require('node:fs');
const baits = {
  chave: 'sk-ISCA0123456789abcdefghij',
  senha: 'ISCA-segredo-9',
  email: 'isca.pessoa@example.org',
  cpf: '123.456.789-09',
  perfil: 'C:\\Users\\iscausuario\\projeto',
};
const card = {
  goal: 'Filtro por período no painel',
  decision: 'Usar a data local',
  pending: 'Confirmar o fuso',
  result: `Pronto em web/filtro.js. Contato ${baits.email}, CPF ${baits.cpf}`,
  evidence: `12 testes passaram em ${baits.perfil}`,
  next: `Testar a virada do mês. senha=${baits.senha} ${baits.chave}`,
};
const names = { codex: 'Codex', claude: 'Claude Code', agy: 'Antigravity' };
(async () => {
  const box = prepare('repasse', ['Loja']);
  const failures = [];
  let app;
  try {
    app = await open(box, 9345);
    const p = app.page;
    p.setDefaultTimeout(4000);
    await allow(p);
    const until = async (what, ready) => {
      for (let i = 0; !ready(); i++) {
        if (i > 80) throw new Error('esperando ' + what);
        await wait(40);
      }
    };
    for (const from of Object.keys(names))
      for (const to of Object.keys(names).filter((id) => id !== from)) {
        const way = `${names[from]} → ${names[to]}`;
        try {
          const opened = box.starts().length,
            received = box.inputs().length;
          await p.evaluate((id) => start(agent(id)), from);
          await until('origem', () => box.starts().length === opened + 1);
          await p.waitForFunction(() => !busy);
          await p.locator('.pane:not([hidden]) [data-action=pass]').click();
          // Da segunda vez em diante, o cartão da pasta já abre preenchido.
          if (!(await p.locator('#pass-card').isVisible())) await p.locator('#result-template').click();
          for (const [id, text] of Object.entries(card)) await p.locator('#card-' + id).fill(text);
          await p.locator('#destination').selectOption({
            label: names[to] + ' · nova sessão em revisão',
          });
          await p.locator('#pass-next').click();
          await until('destino', () => box.starts().length === opened + 2);
          const target = box.starts().at(-1);
          assert.equal(target.agent, to);
          await p.locator('.pane:not([hidden]) [data-action=draft]').click();
          const preview = await p.locator('#summary').inputValue();
          await p.locator('#draft-ready').check();
          await p.locator('#insert').click();
          await wait(350);
          assert.equal(box.inputs().length, received, 'enviado antes do Enter');
          await p.keyboard.press('Enter');
          await until('entrega', () => box.inputs().length > received);
          await wait(150);
          const got = box.inputs().slice(received);
          assert.equal(got.length, 1, 'entregue mais de uma vez');
          assert.equal(got[0].pid, target.pid, 'entregue a outra sessão');
          assert.equal(got[0].text, preview, 'diferente da prévia');
          for (const [kind, bait] of Object.entries(baits))
            assert.ok(
              !got[0].text.includes(kind === 'perfil' ? 'iscausuario' : bait),
              'isca: ' + kind,
            );
          for (const part of [
            'Filtro por período no painel',
            'Usar a data local',
            'Confirmar o fuso',
            'web/filtro.js',
            '12 testes passaram',
            'virada do mês',
          ])
            assert.ok(got[0].text.includes(part), 'faltou: ' + part);
        } catch (e) {
          failures.push(`${way}: ${e.message.split('\n')[0]}`);
        }
        await p.evaluate(() => {
          if (dialog.open) dismiss();
          for (const t of [...sessions.values()]) removeSession(t.sid);
        });
        await wait(200);
      }
    // Cada entrega virou uma medição sem texto, que sobrevive ao fechamento.
    const measured = () => p.evaluate(() => exchanges.items.map((x) => [x.from, x.to, x.outcome]));
    const pairs = Object.keys(names).flatMap((from) =>
      Object.keys(names)
        .filter((to) => to !== from)
        .map((to) => [from, to, null]),
    );
    assert.deepEqual((await measured()).reverse(), pairs);
    await p.evaluate(() => send('exchange_judge', exchanges.items[0].id, 'direct'));
    await p.waitForFunction(() => exchanges.summary.orbita.direct === 1);
    await app.kill();
    const file = box.data + '/trocas-v1.dat';
    app = await open(box, 9345);
    const saved = await app.page.evaluate(() => exchanges);
    assert.equal(saved.summary.orbita.total, 6);
    assert.equal(saved.items[0].outcome, 'direct');
    assert.ok(!JSON.stringify(saved).includes('ISCA') && !JSON.stringify(saved).includes('Loja'));
    await app.kill();

    // Com o registro estragado a entrega continua, avisa e não grava por cima.
    fs.writeFileSync(file, 'estragado');
    app = await open(box, 9345);
    app.page.setDefaultTimeout(4000);
    await app.page.evaluate(() => start(agent('codex')));
    await app.page.waitForFunction(() => sessions.size === 1);
    const before = box.inputs().length;
    await app.page.evaluate(() => {
      const t = [...sessions.values()][0];
      stageDraft(t, 'Continuar daqui', 'Claude Code', {
        from: 'claude',
        started: performance.now(),
      });
      reviewDraft(t.sid);
    });
    await app.page.locator('#draft-ready').check();
    await app.page.locator('#insert').click();
    await app.page.waitForFunction(() =>
      /sem medição/.test(document.querySelector('#notice').innerText),
    );
    await app.page.evaluate(() => focusTerm());
    await app.page.keyboard.press('Enter');
    await wait(400);
    assert.deepEqual(
      box
        .inputs()
        .slice(before)
        .map((x) => x.text),
      ['Continuar daqui'],
    );
    assert.equal(fs.readFileSync(file, 'utf8'), 'estragado');
    assert.equal(failures.length, 0, '\n' + failures.join('\n'));
    console.log(
      'PASS repasse: seis direções, uma entrega cada, sem iscas, só depois do Enter e com medição',
    );
  } finally {
    await app?.kill();
    clean(box);
  }
})().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
