'use strict';
// Encerrar com calma: a CLI recebe o aviso e registra o fim. Quem ignora cai no prazo, a trava de
// edição só abre depois disso, e a janela fecha sem esperar além do limite.
const { prepare, open, allow, clean, wait } = require('./app.cjs'),
  assert = require('node:assert/strict'),
  { spawnSync } = require('node:child_process');
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
(async () => {
  const box = prepare('fechar', ['Loja']);
  let app;
  try {
    app = await open(box, 9371);
    const { page } = app;
    page.setDefaultTimeout(8000);
    await allow(page);
    const launch = async (edit) => {
      const count = box.starts().length;
      await page.evaluate((edit) => launch(1, 'codex', { edit }), edit);
      await page.waitForFunction(() => list().some((t) => !t.done));
      for (let i = 0; i < 125 && box.starts().length === count; i++) await wait(40);
      assert.equal(box.starts().length, count + 1);
      await wait(400);
      return box.starts().at(-1).pid;
    };
    const until = async (test, ms, what) => {
      const start = Date.now();
      while (!test()) {
        assert.ok(Date.now() - start < ms, what);
        await wait(40);
      }
      return Date.now() - start;
    };
    const deafen = async () => {
      await page.evaluate(() => send('input', list()[0].sid, '/surda\r'));
      await until(() => box.inputs().at(-1)?.text.trim() === '/surda', 5000, 'a CLI não ouviu');
    };
    const close = () =>
      page.evaluate(() => {
        const { sid } = list()[0];
        send('stop', sid);
        removeSession(sid);
      });

    const calm = await launch(false);
    await close();
    await until(() => !alive(calm), 3000, 'a CLI calma demorou');
    assert.deepEqual(box.closes().map((c) => c.pid), [calm], 'o fim foi registrado uma vez');

    const deaf = await launch(true);
    await deafen();
    await close();
    // A trava continua até o processo sair.
    const refused = await page.evaluate(
      () =>
        new Promise((ok) => {
          const original = window.receive;
          window.receive = (m) => {
            original(m);
            if (!['error', 'started'].includes(m.type)) return;
            window.receive = original;
            ok(m.type + ' ' + (m.text || ''));
          };
          launch(1, 'codex', { edit: true });
        }),
    );
    assert.match(refused, /^error .*sessão de edição/);
    assert.ok(alive(deaf));
    await until(() => !alive(deaf), 5000, 'a CLI surda não foi derrubada');
    await wait(300);

    const last = await launch(true);
    await deafen();
    await close();
    // Com tudo já encerrando, fechar a janela não pergunta de novo. O segundo pedido é ignorado.
    for (let i = 0; i < 2; i++) spawnSync('taskkill', ['/PID', String(app.pid)], { windowsHide: true });
    const took = await until(() => !alive(app.pid), 5000, 'a janela não fechou no prazo');
    assert.ok(!alive(last), 'sobrou CLI depois da janela');
    console.log(`PASS encerrar com calma, prazo, trava de edição e janela em ${took} ms`);
  } finally {
    await app?.kill();
    clean(box);
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
