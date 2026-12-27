'use strict';
// Critério do roadmap: dez quedas durante gravação, troca de etapa e arquivamento.
// Nada confirmado na tela pode sumir, e nada pode ser reaberto ou reenviado sozinho.
const { prepare, open, allow, clean, wait } = require('./app.cjs'),
  assert = require('node:assert/strict');
const plan = {
  lead: 'claude',
  advisor: '',
  build: 'codex',
  review: 'claude',
  tuning: {},
};
(async () => {
  const box = prepare('quedas', ['Loja', 'Agenda']);
  const failures = [];
  let app;
  // `seen` guarda o que a tela confirmou antes da queda. Chega pelo canal de depuração.
  const waitForConfirmation = async (seen, cycle, match = () => true) => {
    const deadline = Date.now() + 8000;
    while (!seen.some(match)) {
      if (Date.now() >= deadline)
        throw new Error('Sem confirmação da tela em 8 s no ciclo ' + cycle);
      await wait(2);
    }
  };
  const start = async () => {
    app = await open(box, 9342);
    app.page.setDefaultTimeout(4000);
    const seen = [];
    app.page.on('console', (m) => {
      if (m.text().startsWith('confirmado ')) seen.push(JSON.parse(m.text().slice(11)));
    });
    await app.page.evaluate(() => {
      const original = window.receive;
      window.receive = (m) => {
        original(m);
        if (m.type === 'state') {
          const p = m.store.projects[0],
            r = p.runs?.at(-1);
          console.log(
            'confirmado ' +
              JSON.stringify({
                name: p.name,
                nodes: (m.store.library || []).map((n) => n.id + n.alias + !!n.collapsed).join(),
                stage: p.team?.stage,
                live: r?.live || null,
                steps: r?.steps.length ?? -1,
              }),
          );
        }
      };
    });
    return seen;
  };
  const now = () =>
    app.page.evaluate(() => {
      const p = projects[0],
        r = p.runs?.at(-1);
      return {
        name: p.name,
        stage: p.team?.stage,
        live: r?.live || null,
        steps: r?.steps.length ?? -1,
        folders: treeItems.filter((n) => n.id.startsWith('g-')).length,
      };
    });
  try {
    await start();
    await allow(app.page);
    await app.kill();

    // 1 a 4: o app cai no meio de uma rajada de gravações.
    for (let i = 1; i <= 4; i++) {
      const seen = await start();
      await app.page.evaluate((i) => {
        for (let n = 1; n <= 400; n++) send('rename', 1, `Loja ${i}-${n}`);
      }, i);
      await waitForConfirmation(seen, i);
      await wait(i * 23);
      await app.kill();
      const confirmed = Number(seen.at(-1).name.split('-')[1]);
      await start();
      const [cycle, saved] = (await now()).name.replace('Loja ', '').split('-').map(Number);
      if (cycle !== i || saved < confirmed || confirmed >= 400)
        failures.push(`${i}. gravação: confirmado ${confirmed}, no disco ${cycle}-${saved}`);
      await app.kill();
    }

    // 5 a 7: o app cai ao organizar e recolher grupos de conversas.
    for (let i = 5; i <= 7; i++) {
      const seen = await start();
      await app.page.evaluate((i) => {
        for (let n = 1; n <= 40; n++)
          send('library', 0, '', { action: 'create', value: `G${i}-${n}` });
      }, i);
      await waitForConfirmation(seen, i);
      await wait((i - 4) * 17);
      await app.kill();
      const confirmed = seen.at(-1).nodes.split(',').filter(Boolean).length;
      await start();
      const { folders } = await now();
      if (folders < confirmed)
        failures.push(`${i}. grupos: confirmado ${confirmed}, no disco ${folders}`);
      await app.kill();
    }

    // 8 a 10: o app cai com uma etapa aberta, logo após vincular e ao registrar o resultado.
    for (const [i, moment] of [
      [8, 'aberta'],
      [9, 'vinculando'],
      [10, 'registrando'],
    ]) {
      const seen = await start();
      await app.page.evaluate((plan) => {
        const r = projects[0].runs?.at(-1);
        if (r && !r.end)
          send('team', 1, 'abandon', { run: r.start, index: r.steps.length + r.checks.length });
        send('team', 1, 'assist', { kind: 'feature', plan });
      }, plan);
      await app.page.waitForFunction(
        () => currentRun() && !currentRun().live && !currentRun().steps.length,
      );
      const before = box.starts().length;
      await app.page.evaluate(() => {
        send('start', 1, 'claude', { edit: false, role: 'lead', measure: false });
      });
      if (moment === 'vinculando') await app.page.waitForFunction(() => sessions.size === 1);
      else await app.page.waitForFunction(() => currentRun()?.live);
      await wait(150);
      if (moment === 'registrando') {
        await app.page.evaluate(() => runAction('record', { tokens: null }));
        await waitForConfirmation(seen, i, (s) => s.steps === 1);
      }
      await app.kill();
      const last = seen.at(-1),
        opened = box.starts().length,
        typed = box.inputs().length;
      assert.equal(opened, before + 1, 'a sessão da etapa abriu uma vez');
      await start();
      await wait(700);
      const saved = await now();
      if (
        saved.steps < last.steps ||
        (last.live && saved.steps === last.steps && saved.live !== last.live)
      )
        failures.push(
          `${i}. etapa ${moment}: confirmado ${JSON.stringify(last)}, no disco ${JSON.stringify(saved)}`,
        );
      if (box.starts().length !== opened || box.inputs().length !== typed)
        failures.push(`${i}. etapa ${moment}: algo foi reaberto ou reenviado sozinho`);
      if (saved.live && !(await app.page.locator('.recover-notice').count()))
        failures.push(`${i}. etapa ${moment}: a tela não ofereceu recuperar`);
      await app.kill();
    }
    assert.equal(failures.length, 0, '\n' + failures.join('\n'));
    console.log(
      'PASS quedas: 10 interrupções do app, nada confirmado se perdeu, nada foi reenviado',
    );
  } finally {
    await app?.kill();
    clean(box);
  }
})().catch((e) => {
  console.error(process.env.DETALHE ? e.stack : e.message);
  process.exit(1);
});
