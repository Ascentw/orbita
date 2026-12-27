'use strict';
// Uso prolongado em ritmo acelerado: abre, escreve, encerra e retoma sessões por horas, com uma
// sessão sempre aberta, minimizar e restaurar, dois fechamentos normais e uma queda no meio.
// Mede memória, identificadores do Windows, processos que sobram, travas e o cadastro.
// MINUTOS define a duração. Use um executável com trava própria para não ocupar o Órbita da pessoa.
const { prepare, open, allow, clean, wait } = require('./app.cjs'),
  { id, fill, picture, same, importChats } = require('./perfil.cjs'),
  assert = require('node:assert/strict'),
  fs = require('node:fs'),
  os = require('node:os'),
  path = require('node:path'),
  { execFileSync } = require('node:child_process');
const MINUTES = +process.env.MINUTOS || 150, PACE = +process.env.PASSO || 12000;
const tool = (...args) =>
  execFileSync('pwsh', ['-NoProfile', '-File', path.join(__dirname, 'medir.ps1'), ...args.map(String)], { encoding: 'utf8', windowsHide: true });
os.setPriority(os.constants.priority.PRIORITY_BELOW_NORMAL);
(async () => {
  const names = ['Loja', 'Agenda', 'Painel', 'Notas', 'Versões'], box = prepare('longo', names);
  fill(box);
  // Uma pasta com Git e mudanças prontas. Ler por horas não pode encostar nela.
  const repo = box.expected.list[4].path;
  const git = (...args) => execFileSync('git', ['-c', 'user.name=Teste', '-c', 'user.email=teste@localhost', ...args], { cwd: repo, windowsHide: true, stdio: 'pipe' });
  const lines = (word) => Array.from({ length: 1200 }, (_, i) => `${i % 9 ? 'linha' : word} ${i}`).join('\n') + '\n';
  git('init', '-q');
  fs.writeFileSync(path.join(repo, 'lista.txt'), lines('antes'));
  git('add', '.');
  git('commit', '-qm', 'base');
  fs.writeFileSync(path.join(repo, 'lista.txt'), lines('depois'));
  const before = picture(box), started = Date.now(), problems = [], rows = [], times = [];
  const passed = () => (Date.now() - started) / 60000;
  const say = (text) => console.log(`[${passed().toFixed(1)} min] ${text}`);
  let app, page, steady, segment = 0, cycles = 0, cdp;
  const note = (text) => (problems.push(`${passed().toFixed(1)} min: ${text}`), say('PROBLEMA ' + text));
  const boot = async () => {
    app = await open(box, 9371);
    page = app.page;
    page.setDefaultTimeout(30000);
    page.on('pageerror', (e) => note('erro na tela: ' + e.message.slice(0, 200)));
    page.on('console', (m) => m.type() === 'error' && note('erro no console: ' + m.text().slice(0, 200)));
    cdp = await page.context().newCDPSession(page);
    await cdp.send('Performance.enable');
    segment++;
  };
  const count = () => page.evaluate(() => sessions.size);
  // Abre pelo mesmo caminho da tela e devolve a sessão nova.
  const start = async (project, agent, edit, resume) => {
    const n = await count(), opened = box.starts().length, t = Date.now();
    await page.evaluate(([project, agent, edit, resume]) => {
      if (!resume) return launch(project, agent, { edit });
      openChat(chats.findIndex((c) => c.uuid === resume));
      document.querySelector('[name=resume][value=original]').checked = true;
      document.querySelector('#write-chat').checked = edit;
      document.querySelector('#resume-chat').click();
    }, [project, agent, edit, resume]);
    await page.waitForFunction((n) => sessions.size > n, n);
    while (box.starts().length === opened) {
      assert.ok(Date.now() - t < 30000, 'a CLI não abriu');
      await wait(40);
    }
    const sid = await page.evaluate(() => [...sessions.keys()].at(-1));
    await page.waitForFunction((sid) => window.tail(sid).includes('de mentira'), sid);
    times.push(Date.now() - t);
    if (resume) assert.ok(box.starts().at(-1).text.includes('--resume ' + resume));
    return sid;
  };
  const type = async (sid, text, expected) => {
    await page.evaluate(([sid, text]) => send('input', sid, text + '\r'), [sid, text]);
    await page.waitForFunction(([sid, expected]) => window.tail(sid).includes(expected), [sid, expected]);
  };
  const end = (sid) =>
    page.evaluate((sid) => new Promise((resolve, reject) => {
      const original = window.receive, late = setTimeout(() => { window.receive = original; reject(new Error('encerramento não confirmado')); }, 20000);
      window.receive = (m) => {
        original(m);
        if (m.type !== 'done' || m.sid !== sid) return;
        clearTimeout(late);
        window.receive = original;
        resolve();
      };
      removeSession(sid);
    }), sid);
  const helpers = () =>
    page.evaluate(() => {
      window.tail = (sid) => {
        const b = sessions.get(sid)?.term.buffer.active;
        if (!b) return '';
        let out = '';
        for (let i = Math.max(0, b.length - 80); i < b.length; i++) out += b.getLine(i)?.translateToString(true) + '\n';
        return out;
      };
    });
  const measure = async (label) => {
    await cdp.send('HeapProfiler.collectGarbage');
    const { metrics } = await cdp.send('Performance.getMetrics'), of = (n) => metrics.find((m) => m.name === n)?.value ?? 0;
    const row = { min: +passed().toFixed(1), segment, cycles, ...JSON.parse(tool('-Id', app.pid, '-Base', box.base)), js: +(of('JSHeapUsedSize') / 1048576).toFixed(1), nodes: of('Nodes'), listeners: of('JSEventListeners'), sessions: await count() };
    rows.push(row);
    say(label + ' ' + JSON.stringify(row));
    // A sessão fixa é a única que deve ter CLI viva neste ponto.
    if (row.clis !== row.sessions) note(`${row.clis} CLIs vivas para ${row.sessions} sessões`);
    return row;
  };
  // Fecha e abre de novo, e confere o que o cadastro guardou.
  const state = () => page.evaluate(() => ({ projects: projects.map((p) => [p.id, p.name]), chats: chats.map((c) => c.uuid).sort(), task: taskOf(1)?.title, font }));
  const leftovers = async (when) => {
    for (let i = 0; i < 20; i++) {
      const left = JSON.parse(tool('-Id', 0, '-Base', box.base));
      if (!left.clis && !left.webs && !left.consoles) return;
      if (i === 19) note(`${when}: sobraram ${left.clis} CLIs, ${left.webs} do WebView e ${left.consoles} consoles`);
      await wait(500);
    }
  };
  // Abre as mudanças, comenta uma linha, lê de novo, apaga o comentário e fecha.
  const review = async () => {
    await page.evaluate(() => (select(5), openChanges(5), draw()));
    await page.waitForFunction(() => reviews.get(5).files && !reviews.get(5).loading);
    await page.locator('.row-line.in button').nth(3).click();
    await page.locator('#note-text').fill('conferir');
    await page.locator('.note-form [type=submit]').click();
    await page.evaluate(() => readChanges(5));
    await page.waitForFunction(() => !reviews.get(5).loading);
    assert.deepEqual(await page.evaluate(() => [reviews.get(5).files[0].added, reviews.get(5).notes.length, reviews.get(5).notes[0].lost]), [134, 1, false]);
    await page.evaluate(() => (changeActions['change-drop'](1), reportActions['close-file'](changesTab(5))));
  };
  const settle = async () => {
    await helpers();
    steady = await start(4, 'agy', false);
  };
  const reopen = async (crash) => {
    const kept = await state();
    if (crash) {
      await start(1, 'codex', true);
      await start(2, 'claude', true);
      await app.kill();
    } else {
      await end(steady);
      tool('-Id', app.pid, '-Acao', 'fechar');
      for (let i = 0; i < 40 && alive(); i++) await wait(250);
      if (alive()) note('o fechamento normal não terminou');
      await app.kill();
    }
    await leftovers(crash ? 'queda' : 'fechamento');
    await boot();
    assert.deepEqual(await state(), kept, 'o cadastro mudou depois de reabrir');
    const files = fs.readdirSync(box.data).filter((n) => !/\.(dat|bak)$/.test(n) && fs.statSync(path.join(box.data, n)).isFile());
    if (files.length) note('arquivos temporários no cadastro: ' + files.join(', '));
    await settle();
    say((crash ? 'queda' : 'fechamento') + ' conferido');
  };
  const alive = () => {
    try {
      return process.kill(app.pid, 0);
    } catch {
      return false;
    }
  };
  try {
    await boot();
    await allow(page);
    // A regra das originais tem ensaio próprio (copia.cjs). Aqui o assunto é outro.
    await page.evaluate(() => send('protect', 0, '', { enabled: false, confirmed: true }));
    await page.waitForFunction(() => !shield);
    await importChats(page, 1, 2);
    await importChats(page, 2, 3);
    await page.evaluate(() => send('task_create', 1, 'Vitrine'));
    await page.waitForFunction(() => taskOf(1));
    await settle();
    await measure('começo');
    const turns = [
      [1, 'codex', true],
      [2, 'claude', true, id(3)],
      [3, 'agy', true],
      [1, 'claude', false, id(1)],
      [2, 'codex', false],
      [1, 'claude', true, id(2)],
    ];
    const often = Math.min(5, MINUTES / 10), hide = Math.min(8, MINUTES / 6);
    let next = often, small = hide, events = [[0.25, false], [0.5, true], [0.75, false]];
    while (passed() < MINUTES) {
      const at = Date.now(), [project, agent, edit, resume] = turns[cycles % turns.length];
      try {
        await page.evaluate((p) => select(p), project);
        const sid = await start(project, agent, edit, resume);
        await type(sid, 'olá ' + cycles, 'Recebido: olá ' + cycles);
        await type(sid, '/muito', 'linha 2000');
        await type(sid, '/cores', 'cores prontas');
        await type(steady, cycles % 2 ? '/muito' : '/cores', cycles % 2 ? 'linha 2000' : 'cores prontas');
        await type(steady, 'fixa ' + cycles, 'Recebido: fixa ' + cycles);
        if (cycles % 3 === 0) await page.evaluate((n) => send('rename', 3, 'Painel ' + n), cycles);
        if (cycles % 3 === 1) await review();
        if (cycles % 3 === 2) {
          // A visão geral abre com terminais rodando, mostra a tarefa e volta sem mexer em nada.
          await page.evaluate(() => goHome());
          assert.deepEqual(await page.evaluate(() => [home, document.querySelectorAll('.home-row').length]), [true, 1]);
          await type(steady, 'de longe ' + cycles, 'Recebido: de longe ' + cycles);
          await page.evaluate((p) => select(p), project);
        }
        await end(sid);
      } catch (e) {
        note(`volta ${cycles} (${agent}, projeto ${project}): ${e.message.split('\n')[0].slice(0, 200)}`);
        if (problems.length > 30) throw new Error('problemas demais, parei');
        const said = await page.evaluate(() => document.querySelector('#toast, .toast, [role=status]')?.textContent ?? '').catch(() => '');
        if (said) say('na tela: ' + said.slice(0, 160));
        for (const sid of await page.evaluate((keep) => [...sessions.keys()].filter((s) => s !== keep), steady)) await end(sid).catch(() => {});
      }
      cycles++;
      if (passed() > small) {
        assert.match(tool('-Id', app.pid, '-Acao', 'minimizar'), /True/);
        await wait(20000);
        await type(steady, 'minimizada ' + cycles, 'Recebido: minimizada ' + cycles);
        assert.match(tool('-Id', app.pid, '-Acao', 'restaurar'), /False/);
        await wait(1500);
        const size = await page.evaluate((sid) => { const t = sessions.get(sid).term; return [t.cols, t.rows]; }, steady);
        if (size[0] < 20 || size[1] < 5) note('terminal ficou com ' + size.join('x') + ' depois de restaurar');
        small += hide;
      }
      if (passed() > next) {
        await measure('medida');
        next += often;
      }
      if (events.length && passed() > MINUTES * events[0][0]) await reopen(events.shift()[1]);
      await wait(Math.max(0, PACE - (Date.now() - at)));
    }
    await measure('fim');
    await end(steady);
    await app.kill();
    await leftovers('fim');
    same(box, before, 'uso prolongado');
    // Crescimento dentro de cada período sem reabrir, com o app parado no mesmo ponto.
    for (let s = 1; s <= segment; s++) {
      const part = rows.filter((r) => r.segment === s);
      if (part.length < 4) continue;
      const a = part[1], b = part.at(-1);
      for (const [name, slack] of [['app', 25], ['web', 90], ['js', 20], ['handles', 120], ['threads', 12], ['nodes', 1500], ['listeners', 300], ['consoles', 1]])
        if (b[name] - a[name] > slack) note(`período ${s}: ${name} foi de ${a[name]} para ${b[name]} em ${b.cycles - a.cycles} voltas`);
    }
    times.sort((a, b) => a - b);
    say(`voltas ${cycles}, abertura mediana ${times[times.length >> 1]} ms, pior ${times.at(-1)} ms`);
    if (problems.length) throw new Error(problems.length + ' problemas:\n' + problems.join('\n'));
    console.log('PASS longo: sem crescimento, processo sobrando, trava presa ou cadastro alterado');
  } finally {
    await app?.kill();
    clean(box);
  }
})().catch((e) => {
  console.error('FALHOU longo: ' + (process.env.DETALHE ? e.stack : e.message));
  process.exit(1);
});
