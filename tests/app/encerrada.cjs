'use strict';
// Uma CLI encerrada por fora, como pelo Gerenciador de Tarefas. As outras seguem, o que estava
// na tela continua visível, e nada é reaberto nem reenviado sem um clique.
const { prepare, open, allow, clean, wait } = require('./app.cjs'),
  assert = require('node:assert/strict'),
  { execFileSync } = require('node:child_process'),
  path = require('node:path');

// O registro pode estar atrasado. Só encerrar o processo que ainda corresponde
// ao executável fictício desta pasta, mantendo o mesmo handle até o fim.
function stopFake(box, starts) {
  const targets = starts.map(({ pid, agent }) => {
    assert.ok(Number.isSafeInteger(pid) && pid > 0);
    const cli = box.expected.clis.find((c) => c.id === agent);
    assert.ok(cli && path.dirname(cli.exe) === path.join(box.home, '.local/bin'));
    return { pid, exe: cli.exe };
  });
  assert.equal(new Set(targets.map((t) => t.pid)).size, starts.length);
  const script = [
    "$ErrorActionPreference = 'Stop'",
    '$targets = ConvertFrom-Json -InputObject $env:ORBITA_ENSAIO_ALVOS',
    '$children = foreach ($target in $targets) {',
    '  $p = [Diagnostics.Process]::GetProcessById($target.pid)',
    '  $null = $p.Handle',
    '  if ($p.HasExited -or $p.MainModule.FileName -ne $target.exe) { throw "PID fora do ensaio" }',
    '  $p',
    '}',
    // Kill() sairia com -1. O taskkill sai com 1, como o Gerenciador de Tarefas.
    // O handle aberto acima impede o Windows de reutilizar o PID até aqui.
    'foreach ($p in $children) {',
    '  $null = & "$env:SystemRoot\\System32\\taskkill.exe" /F /PID $p.Id',
    '  if ($LASTEXITCODE) { throw "O processo do ensaio não encerrou" }',
    '}',
  ].join('\n');
  const ps = path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe');
  execFileSync(ps, ['-NoProfile', '-NonInteractive', '-Command', script], {
    env: { ...process.env, ORBITA_ENSAIO_ALVOS: JSON.stringify(targets) },
    windowsHide: true,
    timeout: 10000,
  });
}
(async () => {
  const box = prepare('encerrada', ['Loja', 'Agenda']);
  let app;
  try {
    app = await open(box, 9357);
    const { page } = app;
    page.setDefaultTimeout(6000);
    await allow(page);
    const launch = async (project, agent) => {
      const known = await page.evaluate(() => [...sessions.keys()]);
      const count = box.starts().length;
      await page.evaluate(([p, a]) => launch(p, a, { edit: false }), [project, agent]);
      await page.waitForFunction((known) => [...sessions.keys()].some((k) => !known.includes(k)), known);
      for (let i = 0; i < 125 && box.starts().length === count; i++) await wait(40);
      assert.equal(box.starts().length, count + 1, 'a CLI do ensaio não iniciou uma única vez');
      assert.equal(box.starts().at(-1).agent, agent);
      const sid = await page.evaluate((known) => [...sessions.keys()].find((k) => !known.includes(k)), known);
      return { sid, pid: box.starts().at(-1).pid, agent };
    };
    const type = (sid, text) =>
      page.evaluate(([sid, text]) => send('input', sid, text + '\r'), [sid, text]);
    const text = (sid) =>
      page.evaluate((sid) => {
        const b = sessions.get(sid).term.buffer.active;
        return Array.from({ length: b.length }, (_, i) => b.getLine(i).translateToString(true)).join('\n');
      }, sid);
    const got = async (pid, line) => {
      for (let i = 0; i < 100; i++) {
        if (box.inputs().some((x) => x.pid === pid && x.agent !== '' && x.text === line)) return true;
        await wait(40);
      }
      return false;
    };
    const a = await launch(1, 'codex'),
      b = await launch(1, 'claude'),
      c = await launch(2, 'agy');
    await type(a.sid, 'antes-da-queda');
    assert.ok(await got(a.pid, 'antes-da-queda'));
    await page.waitForFunction((sid) => {
      const b = sessions.get(sid).term.buffer.active;
      return Array.from({ length: b.length }, (_, i) => b.getLine(i).translateToString(true)).some((l) =>
        l.includes('Recebido: antes-da-queda'),
      );
    }, a.sid);
    await page.evaluate((sid) => stageDraft(sessions.get(sid), 'rascunho-perdido', 'Ensaio'), a.sid);

    stopFake(box, [a]);
    await page.waitForFunction((sid) => sessions.get(sid)?.done, a.sid);
    const pane = await page.evaluate((sid) => {
      const t = sessions.get(sid),
        end = t.pane.querySelector('.ended');
      return { hidden: end.hidden, text: end.innerText, draft: !!t.draft, code: t.exit };
    }, a.sid);
    assert.equal(pane.hidden, false);
    assert.match(pane.text, /Saiu com código 1/);
    assert.equal(pane.draft, false);
    assert.match(await text(a.sid), /Recebido: antes-da-queda/);

    // Digitar numa sessão morta não chega a ninguém.
    await type(a.sid, 'para-ninguem');
    await type(b.sid, 'segue-na-outra');
    await type(c.sid, 'segue-no-outro-projeto');
    assert.ok(await got(b.pid, 'segue-na-outra'));
    assert.ok(await got(c.pid, 'segue-no-outro-projeto'));
    await wait(1500);
    assert.equal(box.starts().length, 3);
    assert.ok(!box.inputs().some((x) => /para-ninguem|rascunho-perdido/.test(x.text)));

    // "Nova sessão" fecha a que morreu e deixa escolher. Só a escolha abre, e uma vez.
    await page.evaluate((sid) => {
      if (current !== 1) select(1);
      sessions.get(sid).pane.querySelector('[data-action=again]').click();
    }, a.sid);
    await page.waitForFunction((sid) => !sessions.has(sid) && dialog.open, a.sid);
    assert.equal(box.starts().length, 3);
    await page.locator('dialog [data-action=start][data-agent=codex]').first().click();
    for (let i = 0; i < 100 && box.starts().length < 4; i++) await wait(40);
    await wait(800);
    assert.equal(box.starts().length, 4);
    assert.equal(box.starts().at(-1).agent, 'codex');

    // Todas caem juntas, e o app continua respondendo.
    stopFake(box, [b, c, box.starts().at(-1)]);
    await page.waitForFunction(() => [...sessions.values()].every((t) => t.done));
    await wait(800);
    assert.equal(box.starts().length, 4);
    const d = await launch(2, 'claude');
    await type(d.sid, 'depois-de-tudo');
    assert.ok(await got(d.pid, 'depois-de-tudo'));
    console.log('PASS encerrada: PIDs e executáveis conferidos, cinco sessões, quatro derrubadas por fora, nada reaberto nem reenviado');
  } finally {
    await app?.kill();
    clean(box);
  }
})().catch((e) => {
  console.error(process.env.DETALHE ? e.stack : e.message);
  process.exit(1);
});
