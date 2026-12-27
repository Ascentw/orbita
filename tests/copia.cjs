'use strict';
// Continuar numa cópia: a escolha aparece antes de gravar numa conversa antiga, e a original
// só é retomada quando a pessoa pede. Quem confere de verdade é o lado Rust.
const { chromium } = require('playwright-core'),
  assert = require('node:assert/strict'),
  fs = require('node:fs'),
  path = require('node:path'),
  { pathToFileURL } = require('node:url');
const id = (c) => '0198a000-0000-7000-8000-00000000000' + c;
(async () => {
  const shots = path.join(__dirname, 'capturas');
  fs.mkdirSync(shots, { recursive: true });
  const browser = await chromium.launch({
    executablePath: process.env.ProgramFiles + '\\Google\\Chrome\\Application\\chrome.exe',
    headless: true,
  });
  const failures = [];
  let scenarios = 0;
  const page = async (name, run) => {
    scenarios++;
    const p = await browser.newPage({ viewport: { width: 1320, height: 830 } });
    p.setDefaultTimeout(2500);
    p.on('pageerror', (e) => failures.push(`${name}: ${e.message}`));
    try {
      await p.addInitScript(([A, B, C, D]) => {
        const link = (id, agent, native, extra) => ({ id, agent, native, edit: false, opened: 1, at: Date.now() - id * 1000, from: null, direct: false, ...extra });
        window.fixture = {
          store: {
            open_originals: true, projects: [{ id: 1, name: 'Loja', path: 'D:\\Exemplo\\Loja', runs: [] }], last: 1, font: 15,
            chats: [
              { uuid: A, title: 'Preço <i>do</i> frete', at: 1, project: 1, archived: false, parent: null },
              { uuid: D, title: 'Fora da tarefa', at: 1, project: 1, archived: false, parent: null },
            ],
          },
          agents: [['codex', 'Codex'], ['claude', 'Claude Code'], ['agy', 'Antigravity']].map(([id, name]) => ({ id, name, exe: 'demo.exe' })),
          models: [],
          tasks: { broken: false, born: [], items: { 1: { title: 'Vitrine', created: 10, owner: 1, links: [
            link(1, 'claude', A), link(2, 'codex', B), link(3, 'agy', C), link(4, 'codex', null),
          ] } } },
        };
        let sid = 0;
        window.recorded = [];
        window.links = {};
        window.tell = () => receive({ type: 'tasks', tasks: structuredClone(fixture.tasks), links });
        window.ipc = {
          postMessage(str) {
            const m = JSON.parse(str);
            recorded.push(m);
            setTimeout(() => {
              if (m.op === 'ready') receive({ type: 'state', ...structuredClone(fixture) });
              if (m.op === 'protect') {
                fixture.store.open_originals = !m.enabled;
                receive({ type: 'state', ...structuredClone(fixture) });
              }
              if (m.op !== 'start') return;
              sid++;
              const task = fixture.tasks.items[1], old = task.links.find((l) => l.id === m.link);
              if (m.fork) task.links.push(link(100 + sid, m.text, null, { from: old?.native || m.resume, direct: true }));
              else if (old) old.direct = true;
              links[sid] = m.fork ? 100 + sid : m.link;
              tell();
              receive({ type: 'started', id: 1, sid, agent: m.text, edit: m.edit, original: m.fork ? null : old?.native || m.resume, copy: !!m.fork, label: m.fork ? 'Cópia · teste' : null });
            }, 3);
          },
        };
      }, ['a', 'b', 'c', 'd'].map(id));
      await p.goto(pathToFileURL(path.resolve(__dirname, '../web/index.html')).href);
      await p.waitForFunction(() => projects.length && chats.length);
      // Com tarefa salva o app abre em Onde parei. Aqui o assunto é a tela do projeto.
      await p.evaluate(() => select(current));
      await run(p);
    } catch (e) {
      failures.push(`${name}: ${e.message}`);
    } finally {
      await p.close();
    }
  };
  const starts = (p) => p.evaluate(() => recorded.filter((m) => m.op === 'start'));
  const opened = (p, n) => p.waitForFunction((n) => sessions.size === n, n);
  const sheet = (p) => p.evaluate(() => actions.task());
  const row = (p, link, root = 'dialog') => p.locator(`${root} .task-row`, { has: p.locator(`[data-action=task-go][data-id="${link}"]`) });
  const direct = (p, ...ids) => p.evaluate((ids) => {
    for (const l of fixture.tasks.items[1].links) if (ids.includes(l.id)) l.direct = true;
    tell();
  }, ids);
  const text = async (p) => (await p.innerText('dialog')).replace(/\s+/g, ' ');

  /// Liga a proteção, como vem de fábrica. `ids`: conversas que nasceram no Órbita.
  const guard = (p, ...ids) => p.evaluate((ids) => {
    delete fixture.store.open_originals;
    fixture.tasks.born = ids;
    receive({ type: 'state', ...structuredClone(fixture) });
  }, ids);
  const onlyCopy = async (p) => {
    assert.equal(await p.locator('dialog [value=original]').count(), 0, 'a original não aparece');
    const said = await text(p);
    assert.match(said, /Abre uma cópia.*original está protegida/);
    assert.match(said, /ainda dá para usar \/resume da própria CLI, e o Órbita não controla/);
  };

  await Promise.all([
    page('protegida: a tarefa só oferece cópia, mesmo com a escolha antiga gravada', async (p) => {
      await direct(p, 1, 2, 3);
      await guard(p);
      for (const n of [1, 2]) {
        await sheet(p);
        await row(p, n).locator('[data-action=task-go]').click();
        assert.equal((await starts(p)).length, n - 1, 'pergunta antes');
        await onlyCopy(p);
        if (n === 1) await p.screenshot({ path: path.join(shots, 'protegida-escolha.png') });
        await p.click('#resume-chat');
        await opened(p, n);
        assert.deepEqual((await starts(p)).map((m) => [m.link, m.fork]).at(-1), [n, true]);
      }
    }),
    page('protegida: Antigravity antigo fica fechado e diz por quê', async (p) => {
      await direct(p, 3);
      await guard(p);
      await sheet(p);
      const go = row(p, 3).locator('[data-action=task-go]');
      assert.equal(await go.isDisabled(), true);
      assert.equal(await go.innerText(), 'Protegida');
      assert.match(await go.getAttribute('title'), /não tem comando de cópia.*Passar/);
      await p.screenshot({ path: path.join(shots, 'protegida-tarefa.png') });
      await p.evaluate(() => { dismiss(); actions['task-resume'](0, { dataset: { project: 1, link: 3 } }); });
      assert.match(await p.innerText('#notice'), /protegida/);
      assert.equal((await starts(p)).length, 0);
    }),
    page('protegida: biblioteca só copia, e o que nasceu aqui volta com um clique', async (p) => {
      await guard(p, id('a'), id('b'), id('c'));
      const chat = (title) => p.evaluate((title) => openChat(chats.findIndex((c) => c.title.startsWith(title))), title);
      await chat('Fora');
      await onlyCopy(p);
      await p.click('#resume-chat');
      await opened(p, 1);
      assert.equal((await starts(p))[0].fork, true);
      await chat('Preço');
      assert.equal(await p.locator('dialog [value=original]').isChecked(), true);
      await p.evaluate(() => dismiss());
      for (const n of [1, 2, 3]) {
        await sheet(p);
        await row(p, n).locator('[data-action=task-go]').click();
        await opened(p, n + 1);
        assert.equal('fork' in (await starts(p)).at(-1), false);
      }
    }),
    page('configuração: ligada de fábrica, e desligar pede confirmação', async (p) => {
      await guard(p);
      const open = () => p.evaluate(() => actions.settings());
      const sent = () => p.evaluate(() => recorded.filter((m) => m.op === 'protect').map((m) => [m.enabled, m.confirmed ?? null]));
      const lever = p.locator('dialog [data-action=protect]');
      await open();
      assert.equal(await lever.getAttribute('aria-checked'), 'true');
      assert.match(await text(p), /Proteger conversas originais.*só abre como cópia.*\/resume/);
      await p.screenshot({ path: path.join(shots, 'protegida-ajustes.png') });
      await lever.click();
      assert.match(await text(p), /própria conversa antiga, mesmo em revisão/);
      assert.deepEqual(await sent(), [], 'nada muda antes de confirmar');
      await p.screenshot({ path: path.join(shots, 'protegida-desligar.png') });
      await p.click('dialog [data-action=settings]');
      assert.equal(await lever.getAttribute('aria-checked'), 'true');
      await lever.click();
      await p.click('dialog [data-action=protect-off]');
      await p.waitForFunction(() => !shield);
      await open();
      assert.equal(await lever.getAttribute('aria-checked'), 'false');
      await lever.click();
      await p.waitForFunction(() => shield);
      assert.deepEqual(await sent(), [[false, true], [true, null]]);
    }),
    page('cópia que não se confirmou diz por que foi encerrada', async (p) => {
      await guard(p);
      await row(p, 2, '#intro').locator('[data-action=task-go]').click();
      await p.click('#resume-chat');
      await opened(p, 1);
      await p.evaluate(() => {
        receive({ type: 'halted', sid: 1, text: 'A conversa original mudou <b>.' });
        receive({ type: 'done', sid: 1, code: 1 });
      });
      assert.match(await p.innerText('#notice'), /original mudou/);
      assert.match(await p.innerText('.ended'), /original mudou <b>/);
      assert.equal((await starts(p)).length, 1, 'nada abre no lugar');
    }),
    page('antiga pergunta antes, com a cópia primeiro', async (p) => {
      await row(p, 1, '#intro').locator('[data-action=task-go]').click();
      assert.equal((await starts(p)).length, 0, 'nada abre antes da escolha');
      assert.deepEqual(
        await p.locator('dialog [name=resume]').evaluateAll((x) => x.map((n) => [n.value, n.checked])),
        [['fork', true], ['original', false]],
      );
      assert.match(await text(p), /Continuar numa cópia.*Recomendado.*conversa nova.*original fica como está.*Continuar a original.*própria conversa/i);
      assert.equal(await p.locator('dialog i').count(), 0, 'o título passa por esc');
      assert.equal(await p.locator('#write-chat').isChecked(), false);
      await p.screenshot({ path: path.join(shots, 'copia-escolha.png') });
      await p.click('#resume-chat');
      await opened(p, 1);
      const [m] = await starts(p);
      assert.deepEqual([m.text, m.link, m.fork, m.edit, 'resume' in m], ['claude', 1, true, false, false]);
    }),
    page('continuar a original é pedido à parte, e depois vale um clique', async (p) => {
      await row(p, 2, '#intro').locator('[data-action=task-go]').click();
      await p.check('dialog [name=resume][value=original]');
      await p.click('#resume-chat');
      await opened(p, 1);
      let [m] = await starts(p);
      assert.deepEqual([m.text, m.link, m.fork, m.edit], ['codex', 2, false, false]);
      await p.evaluate(() => removeSession(1));
      await opened(p, 0);
      await row(p, 2, '#intro').locator('[data-action=task-go]').click();
      await opened(p, 1);
      m = (await starts(p)).at(-1);
      assert.deepEqual([m.link, 'fork' in m], [2, false]);
    }),
    page('conversa que nasceu na tarefa segue com um clique', async (p) => {
      await direct(p, 1);
      await row(p, 1, '#intro').locator('[data-action=task-go]').click();
      await opened(p, 1);
      assert.equal(await p.locator('dialog[open]').count(), 0);
    }),
    page('Antigravity não oferece cópia e diz por quê', async (p) => {
      await sheet(p);
      assert.equal(await row(p, 3).locator('[data-action=task-copy]').count(), 0);
      assert.equal(((await text(p)).match(/Antigravity não tem comando para abrir uma cópia/g) || []).length, 1);
      await row(p, 3).locator('[data-action=task-go]').click();
      assert.equal(await p.locator('dialog [name=resume]').count(), 0);
      assert.match(await text(p), /não tem comando para abrir uma cópia/);
      assert.equal(await p.innerText('#resume-chat'), 'Continuar a original');
      await p.click('#resume-chat');
      await opened(p, 1);
      const [m] = await starts(p);
      assert.deepEqual([m.text, m.link, m.fork], ['agy', 3, false]);
    }),
    page('cópia em cada linha, em revisão, sem trocar o responsável', async (p) => {
      await direct(p, 1, 2, 3);
      await sheet(p);
      assert.equal(await row(p, 4).locator('[data-action=task-copy]').count(), 0, 'sem número não há o que copiar');
      await p.screenshot({ path: path.join(shots, 'copia-tarefa.png') });
      await row(p, 2).locator('[data-action=task-copy]').click();
      await opened(p, 1);
      const [m] = await starts(p);
      assert.deepEqual([m.text, m.link, m.fork, m.edit], ['codex', 2, true, false]);
      await sheet(p);
      assert.match(await row(p, 101).innerText(), /Cópia · Codex/);
      assert.doesNotMatch(await row(p, 101).innerText(), /Responsável/);
      assert.match(await row(p, 1).innerText(), /Responsável/);
      assert.equal(await p.locator('dialog .task-row').count(), 5);
    }),
    page('edição só quando marcada', async (p) => {
      await sheet(p);
      await p.check('#task-edit');
      await row(p, 1).locator('[data-action=task-copy]').click();
      await opened(p, 1);
      assert.equal((await starts(p))[0].edit, true);
      await sheet(p);
      await row(p, 1).locator('[data-action=task-copy]').click();
      await opened(p, 2);
      assert.equal((await starts(p))[1].edit, false, 'com outra edição aberta, só revisão');
      await sheet(p);
      const label = await row(p, 101).locator('b').innerHTML();
      assert.equal(label, 'Cópia · Preço &lt;i&gt;do&lt;/i&gt; frete');
    }),
    page('com a original aberta, a cópia continua disponível', async (p) => {
      await direct(p, 1);
      await row(p, 1, '#intro').locator('[data-action=task-go]').click();
      await opened(p, 1);
      await sheet(p);
      assert.equal(await row(p, 1).locator('[data-action=task-go]').innerText(), 'Ir para ela');
      await row(p, 1).locator('[data-action=task-copy]').click();
      await opened(p, 2);
      assert.equal((await starts(p))[1].fork, true);
      // Na biblioteca o clique vai para a sessão aberta. A cópia fica no menu da conversa.
      await p.evaluate(() => chatMenu(treeItems.findIndex((n) => n.title.startsWith('Preço'))));
      await p.click('[data-organize=copy]');
      assert.equal(await p.locator('dialog [value=original]').isDisabled(), true);
      await p.click('#resume-chat');
      await opened(p, 3);
      assert.equal((await starts(p))[2].fork, true);
    }),
    page('biblioteca: cópia primeiro, original só marcada', async (p) => {
      const chat = () => p.evaluate(() => openChat(chats.findIndex((c) => c.title === 'Fora da tarefa')));
      await chat();
      assert.equal(await p.locator('dialog [name=resume]').first().inputValue(), 'fork');
      assert.equal(await p.locator('dialog [value=fork]').isChecked(), true);
      await p.click('#resume-chat');
      await opened(p, 1);
      await chat();
      await p.check('dialog [value=original]');
      await p.click('#resume-chat');
      await opened(p, 2);
      const all = await starts(p);
      assert.deepEqual(all.map((m) => [m.resume, m.fork, m.edit]), [[id('d'), true, false], [id('d'), false, false]]);
    }),
    page('IA bloqueada e quatro terminais travam a cópia', async (p) => {
      await p.evaluate(() => {
        fixture.policy = { 1: { choice: ['codex'], pending: [], blocked_by: { claude: 1 } } };
        receive({ type: 'state', ...structuredClone(fixture) });
        actions.task();
      });
      assert.equal(await row(p, 1).locator('[data-action=task-copy]').isDisabled(), true);
      for (let n = 1; n <= 4; n++) {
        await sheet(p);
        await row(p, 2).locator('[data-action=task-copy]').click();
        await opened(p, n);
      }
      await sheet(p);
      assert.equal(await row(p, 2).locator('[data-action=task-copy]').isDisabled(), true);
    }),
    page('cópia aberta não entra como responsável ao criar a tarefa', async (p) => {
      await p.evaluate(() => { fixture.tasks.items = { 1: { ...fixture.tasks.items[1] } }; });
      await row(p, 2, '#intro').locator('[data-action=task-go]').click();
      await p.click('#resume-chat');
      await opened(p, 1);
      await p.evaluate(() => { send('start', 1, 'agy', { edit: false, link: 3 }); });
      await opened(p, 2);
      await p.evaluate(() => { tab(1); taskBoard = { broken: false, items: {} }; actions.task(); });
      assert.deepEqual(await p.locator('[name=task-sid]').evaluateAll((x) => x.map((n) => n.value)), ['2', '1']);
      assert.match(await text(p), /cópia não assume/i);
    }),
    page('cabe na janela mínima', async (p) => {
      await p.setViewportSize({ width: 800, height: 560 });
      await sheet(p);
      const wide = () => p.evaluate(() => {
        const right = dialog.getBoundingClientRect().right;
        return [...dialog.querySelectorAll('.task-row, .task-row button, .choice')].filter((n) => n.getBoundingClientRect().right > right + 0.5).length;
      });
      assert.equal(await wide(), 0);
      const name = await row(p, 2).locator('span').first().evaluate((n) => n.clientWidth);
      await p.screenshot({ path: path.join(shots, 'copia-minima.png') });
      assert.ok(name >= 120, 'o nome continua legível: ' + name);
      await row(p, 1).locator('[data-action=task-go]').click();
      assert.equal(await wide(), 0);
    }),
  ]);
  await browser.close();
  if (failures.length) {
    console.error(failures.join('\n'));
    process.exit(1);
  }
  console.log(`PASS cópia: ${scenarios} cenários de tela`);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
