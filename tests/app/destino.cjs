'use strict';
// Critério do roadmap: em dez cenários com três terminais, nenhuma entrada na sessão errada.
const { prepare, open, allow, clean, wait } = require('./app.cjs'),
  assert = require('node:assert/strict');
(async () => {
  const box = prepare('destino', ['Loja', 'Agenda', 'Estoque']);
  const failures = [];
  let app,
    n = 0;
  try {
    app = await open(box, 9341);
    const p = app.page;
    p.setDefaultTimeout(4000);
    await allow(p);
    const pids = new Map();
    const launch = async (project, agent) => {
      const before = box.starts().length;
      await p.evaluate((id) => current !== id && send('select', id), project);
      await p.waitForFunction((id) => current === id, project);
      await p.evaluate((id) => start(agents.find((a) => a.id === id)), agent);
      await p.waitForFunction(() => !busy);
      for (let i = 0; box.starts().length === before; i++) {
        if (i > 60) throw new Error('A CLI não abriu.');
        await wait(50);
      }
      const sid = await p.evaluate(() => Math.max(...sessions.keys()));
      pids.set(sid, box.starts().at(-1).pid);
      return sid;
    };
    // Digita pelo teclado e confere quem recebeu. `null` = ninguém deve receber.
    const typed = async (name, sid) => {
      const token = 'marca-' + ++n;
      await p.keyboard.type(token, { delay: 4 });
      await p.keyboard.press('Enter');
      return expect(name, token, sid);
    };
    const expect = async (name, token, sid) => {
      let got = [];
      for (let i = 0; i < 24 && !got.length; i++) {
        await wait(50);
        got = box.inputs().filter((x) => x.text.includes(token));
      }
      const want = sid === null ? [] : [pids.get(sid)];
      try {
        assert.deepEqual(
          got.map((x) => x.pid),
          want,
        );
        if (sid !== null)
          assert.equal(await p.evaluate(() => active()?.sid), sid, 'tela aponta outro');
      } catch (e) {
        failures.push(
          `${name}: esperado ${sid}, recebido ${JSON.stringify(got)} ${e.message.split('\n')[0]}`,
        );
      }
    };
    const tab = (sid) => p.locator(`#tabs [data-action=tab][data-id="${sid}"]`).click();
    const pane = (sid) =>
      p.locator(`.term[data-sid="${sid}"]`).click({ position: { x: 90, y: 60 } });

    const a = await launch(1, 'codex'),
      b = await launch(1, 'claude'),
      c = await launch(1, 'agy');
    const args = (sid) => box.starts().find((entry) => entry.pid === pids.get(sid)).text;
    assert.doesNotMatch(args(b), /--settings|terminal_bell/);
    await typed('1. último aberto', c);
    await tab(a);
    await typed('2. clique na aba', a);
    await p.keyboard.press('Alt+f');
    await typed('3. foco em um só terminal (Alt+F)', a);
    await p.keyboard.press('Alt+f');
    await pane(c);
    await typed('4. clique no terminal', c);
    await tab(a);
    await p.evaluate((ids) => ids.forEach((sid) => send('input', sid, '/muito\r')), [b, c]);
    await typed('5. com os outros dois escrevendo muito', a);
    await p.evaluate(() => settings());
    await typed('6a. janela aberta', null);
    await p.keyboard.press('Escape');
    if (await p.evaluate(() => dialog.open)) await p.evaluate(() => dismiss());
    await typed('6b. depois de fechar a janela', a);
    await pane(b);
    await p.keyboard.press('Control+k');
    await p.keyboard.type('zzz');
    await p.keyboard.press('Escape');
    await typed('7. depois da busca', b);
    const d = await launch(2, 'claude');
    await typed('8a. outro projeto', d);
    await p.evaluate(() => send('select', 1));
    await p.waitForFunction(() => current === 1);
    await wait(150);
    await typed('8b. de volta ao primeiro', b);
    await p.evaluate(
      (ids) => {
        grid = ids;
        gridFocus = ids[0];
        draw();
        focusTerm();
      },
      [a, d, c],
    );
    for (const sid of [d, c, a]) {
      await pane(sid);
      await typed('9. grade com projetos diferentes', sid);
    }
    await p.evaluate(() => actions['exit-grid']());
    await tab(a);
    await p.evaluate((sid) => {
      stageDraft(sessions.get(sid), 'rascunho-unico', 'Ensaio');
      reviewDraft(sid);
    }, c);
    await p.locator('#draft-ready').check();
    await p.locator('#insert').click();
    await wait(400);
    await p.keyboard.press('Enter');
    await expect('10. rascunho só no destino', 'rascunho-unico', c);
    await tab(b);
    await p.keyboard.type('/exit');
    await p.keyboard.press('Enter');
    await p.waitForFunction((sid) => sessions.get(sid).done, b);
    await typed('11. a CLI em foco terminou sozinha', null);
    await tab(a);
    // Uma sessão nova abre enquanto a pessoa ainda digita em outra.
    const before = box.starts().length;
    await p.evaluate(() => (current === 1 ? 0 : select(1)));
    await p.evaluate(() => send('start', 3, 'codex', { edit: false }));
    const token = 'frase-em-andamento-' + ++n;
    await p.keyboard.type(token, { delay: 25 });
    await p.keyboard.press('Enter');
    await wait(500);
    if (box.starts().length > before) {
      const got = box.inputs().filter((x) => /frase|andamento|^-?\d+$/.test(x.text));
      if (got.length !== 1 || got[0].pid !== pids.get(a) || got[0].text !== token)
        failures.push('12. sessão abre durante a digitação: ' + JSON.stringify(got));
    } else failures.push('12. a sessão de fundo não abriu');
    // A CLI chama enquanto a pessoa está em outra sessão. O atalho leva à sessão certa.
    // É o Claude de propósito: sem o pedido do app, ele não toca sino neste terminal.
    assert.doesNotMatch(args(d), /--settings|terminal_bell/);
    await p.evaluate(() => settings());
    const bell = p.getByRole('switch', { name: 'Sino do Claude Code' });
    assert.equal(await bell.getAttribute('aria-checked'), 'false');
    await bell.click();
    await p.waitForFunction(() => claudeBell === true);
    assert.equal(await bell.getAttribute('aria-checked'), 'true');
    await p.evaluate(() => dismiss());
    await p.evaluate((sid) => send('input', sid, '/sino\r'), d);
    await wait(1000);
    assert.equal(await p.evaluate((sid) => sessions.get(sid).need === 'called', d), false);
    const e = await launch(1, 'claude');
    assert.match(args(e), /--settings \{"preferredNotifChannel":"terminal_bell"\}/);
    await tab(e);
    await p.keyboard.type('/titulo');
    await p.keyboard.press('Enter');
    await p.keyboard.type('/sino');
    await p.keyboard.press('Enter');
    await tab(a);
    await wait(300);
    if (await p.evaluate(() => [...sessions.values()].some((t) => t.need === 'called')))
      failures.push('13. título da janela virou pedido de atenção');
    await p.waitForFunction((sid) => sessions.get(sid).need === 'called', e);
    await typed('13. o chamado não rouba o teclado', a);
    await p.locator('footer [data-action=attention]').click();
    await typed('14. ir ao chamado pelo rodapé', e);
    assert.equal(failures.length, 0, '\n' + failures.join('\n'));
    console.log(
      'PASS destino: 14 cenários com três ou mais terminais, nenhuma entrada fora do lugar',
    );
  } finally {
    await app?.kill();
    clean(box);
  }
})().catch((e) => {
  console.error(process.env.DETALHE ? e.stack : e.message);
  process.exit(1);
});
