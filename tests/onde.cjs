'use strict';
// Onde parei: todas as tarefas numa tela, e as conversas da tarefa na lateral. Dados inventados.
const { chromium } = require('playwright-core'),
  assert = require('node:assert/strict'),
  fs = require('node:fs'),
  path = require('node:path'),
  { pathToFileURL } = require('node:url');
(async () => {
  const browser = await chromium.launch({
    executablePath: process.env.ProgramFiles + '\\Google\\Chrome\\Application\\chrome.exe',
    headless: true,
  });
  const failures = [];
  let scenarios = 0;
  const shots = path.resolve(__dirname, 'capturas');
  fs.mkdirSync(shots, { recursive: true });
  const check = async (name, run, change = '') => {
    scenarios++;
    const p = await browser.newPage({ viewport: { width: 1320, height: 830 } });
    p.setDefaultTimeout(2500);
    p.on('pageerror', (e) => failures.push(`${name}, página: ${e.message}`));
    try {
      await p.addInitScript((change) => {
        const now = Date.now(), min = 60_000, day = 1440 * min;
        const project = (id, name, extra) => ({ id, name, path: 'D:\\Exemplo\\' + name, runs: [], ...extra });
        const link = (id, agent, ago, extra) => ({ id, agent, native: 'n' + id, direct: true, edit: false, opened: 1, at: now - ago, ...extra });
        window.fixture = {
          store: {
            projects: [project(1, 'Loja'), project(2, 'Agenda'), project(3, 'Site'), project(4, 'Sem tarefa')],
            groups: [], last: 1, font: 15,
          },
          agents: [['codex', 'Codex'], ['claude', 'Claude Code'], ['agy', 'Antigravity']].map(([id, name]) => ({ id, name, exe: 'demo.exe' })),
          models: [],
          tasks: { broken: false, born: ['n11', 'n12', 'n21'], items: {
            1: { title: 'Vitrine <b>nova</b>', created: now - 9 * day, owner: 11, links: [link(11, 'codex', 3 * day), link(12, 'claude', 4 * day, { edit: true })] },
            2: { title: 'Lembretes', created: now - 9 * day, owner: 21, links: [link(21, 'claude', 2 * 60 * min), link(22, 'agy', 5 * day, { native: null })] },
            3: { title: 'Página inicial', created: now - day, owner: 0, links: [] },
          } },
        };
        new Function(change)();
        let sid = 0;
        window.recorded = [];
        window.links = {};
        window.tell = () => receive({ type: 'tasks', tasks: structuredClone(fixture.tasks), links });
        window.state = () => receive({ type: 'state', ...structuredClone(fixture) });
        window.ipc = {
          postMessage(str) {
            const m = JSON.parse(str);
            recorded.push(m);
            setTimeout(() => {
              if (m.op === 'select') fixture.store.last = m.id;
              if (m.op === 'project_toggle') {
                const p = fixture.store.projects.find((p) => p.id === m.id);
                p.collapsed = !p.collapsed;
              }
              if (['ready', 'select', 'project_toggle'].includes(m.op)) state();
              if (m.op === 'start') {
                sid++;
                if (m.link) links[sid] = m.link;
                tell();
                receive({ type: 'started', id: m.id, sid, agent: m.text, edit: m.edit });
              }
            }, 3);
          },
        };
      }, change);
      await p.goto(pathToFileURL(path.resolve(__dirname, '../web/index.html')).href);
      await p.waitForFunction(() => projects.length);
      await run(p);
    } catch (e) {
      failures.push(`${name}: ${e.message}`);
    } finally {
      await p.close();
    }
  };
  /// Abre uma sessão no projeto. Com `link`, como conversa da tarefa.
  const open = async (p, id, agent, link) => {
    const before = await p.evaluate(() => sessions.size);
    await p.evaluate(([id, agent, link]) => { select(id); launch(id, agent, { link, edit: false }); }, [id, agent, link]);
    await p.waitForFunction((n) => sessions.size === n + 1, before);
    return p.evaluate(() => [...sessions.keys()].at(-1));
  };
  const goHome = (p) => p.click('#go-home');
  const atHome = (p) => p.locator('.home-list').isVisible();
  const rows = (p) => p.locator('.home-row').evaluateAll((x) => x.map((n) => n.innerText.replace(/\s+/g, ' ').trim()));
  const names = async (p) => p.locator('.home-row .home-title').allInnerTexts();
  const pendingTest = (id) => `const p = fixture.store.projects.find((p) => p.id === ${id});
    p.runs = [{ kind: 'feature', start: 1, end: null, steps: [], checks: [], live: null }];
    p.team = { lead: 'claude', advisor: '', build: 'codex', review: 'claude', stage: 'decision', rounds: 0 };`;
  const starts = (p) => p.evaluate(() => recorded.filter((m) => m.op === 'start'));
  const wide = (p) => p.evaluate(() => {
    const out = [document.documentElement, intro, rail].filter((n) => n.scrollWidth > n.clientWidth).map((n) => n.id || n.tagName);
    const box = intro.getBoundingClientRect();
    for (const n of intro.querySelectorAll('.home-row, .home-row button'))
      if (n.getBoundingClientRect().right > box.right + 0.5) out.push(n.className);
    return out;
  });

  await check('primeira tela com tarefas e sem sessão aberta', async (p) => {
    assert.equal(await atHome(p), true);
    assert.deepEqual(await names(p), ['Lembretes', 'Página inicial', 'Vitrine <b>nova</b>']);
    const [first, second] = await rows(p);
    assert.match(first, /Agenda.*Claude Code.*há 2 h.*Nenhuma sessão aberta/);
    assert.match(second, /Site.*Sem responsável.*há 1 dia/);
    assert.equal(await p.locator('.home-row .task-next').count(), 0, 'ação inventada');
    assert.equal(await p.locator('#go-home').getAttribute('aria-current'), 'page');
    assert.equal(await p.evaluate(() => recorded.filter((m) => m.op !== 'ready').length), 0, 'agiu sozinho');
    await p.locator('.home-go').nth(1).click();
    assert.equal(await p.evaluate(() => current), 3);
    assert.equal(await atHome(p), false);
    assert.equal(await p.locator('#intro .task-card').count(), 1);
  });
  await check('sem tarefa, o app fica como hoje', async (p) => {
    assert.equal(await atHome(p), false);
    assert.equal(await p.locator('#go-home').isVisible(), false);
    assert.match(await p.innerText('#intro h1'), /Loja/);
    await p.keyboard.press('Alt+h');
    assert.equal(await atHome(p), false);
    assert.equal(await p.locator('nav .nested').count(), 0);
  }, 'fixture.tasks.items = {}');
  await check('teste pendente vale em qualquer projeto e abre no projeto certo', async (p) => {
    assert.equal((await names(p))[0], 'Página inicial');
    assert.match((await rows(p))[0], /Falta registrar o teste.*Registrar/);
    await p.click('.home-row .task-next button');
    await p.waitForFunction(() => modal === 'check');
    await p.waitForTimeout(60);
    assert.equal(await p.evaluate(() => current), 3);
    assert.equal(await p.evaluate(() => modal), 'check', 'a resposta do app trocou a janela');
  }, pendingTest(3));
  await check('ordem: ação, sessão aberta, atividade mais recente', async (p) => {
    const sid = await open(p, 1, 'codex', 11);
    await goHome(p);
    assert.deepEqual(await names(p), ['Vitrine <b>nova</b>', 'Lembretes', 'Página inicial']);
    assert.match((await rows(p))[0], /Codex.*1 sessão aberta/);
    const other = await open(p, 2, 'claude', 21);
    await goHome(p);
    await p.mouse.move(5, 5);
    await p.evaluate((sid) => attend(sessions.get(sid), 'called'), other);
    assert.equal((await names(p))[0], 'Lembretes');
    assert.equal(await p.locator('.home-row .task-next').count(), 1);
    assert.match((await rows(p))[0], /Claude Code chamou você.*Ver/);
    await p.click('.home-row .task-next button');
    assert.deepEqual(await p.evaluate(() => [current, active().sid, home]), [2, other, false]);
    assert.ok(sid);
  });
  await check('rascunho e cota abrem no projeto certo', async (p) => {
    const sid = await open(p, 1, 'codex', 11);
    await open(p, 2, 'claude', 21);
    await p.evaluate((sid) => stageDraft(sessions.get(sid), 'texto', 'Claude', { from: 'claude', started: performance.now() }), sid);
    await goHome(p);
    await p.click('.home-row .task-next button');
    await p.waitForFunction(() => modal === 'draft');
    assert.equal(await p.evaluate(() => current), 1);
    await p.evaluate((sid) => {
      dismiss();
      clearDraft(sessions.get(sid));
      select(2);
      awaitQuota('codex', { window: { left: 0, reset: null }, week: { left: 40 } });
    }, sid);
    await goHome(p);
    assert.match((await rows(p))[0], /Codex está sem cota.*Passar/);
    await p.click('.home-row .task-next button');
    await p.waitForFunction(() => modal === 'pass');
    assert.equal(await p.evaluate(() => current), 1);
    assert.equal(await p.evaluate(() => recorded.filter((m) => ['draft_input', 'input'].includes(m.op)).length), 0);
  });
  await check('não rouba o foco de quem digita nem troca de projeto', async (p) => {
    const sid = await open(p, 1, 'codex', 11);
    const other = await open(p, 2, 'claude', 21);
    await p.evaluate(() => active().term.focus());
    await p.evaluate((sid) => { attend(sessions.get(sid), 'called'); tell(); state(); }, sid);
    await p.waitForTimeout(60);
    assert.deepEqual(await p.evaluate(() => [current, home, active().host.contains(document.activeElement)]), [2, false, true]);
    await p.keyboard.type('oi');
    assert.equal(await p.evaluate((sid) => recorded.filter((m) => m.op === 'input' && m.id === sid).map((m) => m.text).join(''), other), 'oi');
    // Fechar a última não puxa ninguém para outra tela.
    await p.evaluate(() => { for (const s of [...sessions.keys()]) removeSession(s); });
    assert.equal(await atHome(p), false);
  });
  await check('teclado: atalho, foco preservado e nada é aberto por engano', async (p) => {
    await open(p, 1, 'codex', 11);
    await p.evaluate(() => active().term.focus());
    await p.keyboard.press('Alt+h');
    assert.equal(await atHome(p), true);
    assert.equal(await p.evaluate(() => panels.hidden && active().pane.hidden), true);
    assert.equal(await p.evaluate(() => recorded.filter((m) => m.op === 'input').length), 0);
    await p.keyboard.press('Alt+1');
    assert.equal((await starts(p)).length, 1, 'abriu uma IA sem mostrar em qual projeto');
    await p.locator('.home-go').nth(1).focus();
    await p.evaluate(() => { tell(); state(); });
    assert.equal(await p.evaluate(() => document.activeElement.className + document.activeElement.dataset.id), 'home-go2');
    await p.keyboard.press('Enter');
    assert.equal(await p.evaluate(() => current), 2);
    await p.locator('#go-home').focus();
    await p.keyboard.press('Enter');
    assert.equal(await atHome(p), true);
  });
  await check('a lista não troca de lugar embaixo do mouse', async (p) => {
    const sid = await open(p, 1, 'codex', 11);
    await open(p, 2, 'claude', 21);
    await p.evaluate(() => { sessions.get(2).lastOutput = Date.now() - 1000; });
    await goHome(p);
    const before = await names(p);
    await p.locator('.home-row').nth(1).hover();
    await p.evaluate((sid) => attend(sessions.get(sid), 'called'), sid);
    assert.deepEqual(await names(p), before);
    assert.match((await rows(p)).find((r) => r.includes('Vitrine')), /chamou você/);
    await p.mouse.move(5, 5);
    await p.evaluate(() => showHome());
    assert.match((await names(p))[0], /Vitrine/);
  });
  await check('lateral mostra a tarefa e as conversas, sem repetir', async (p) => {
    const nav = p.locator('nav');
    assert.equal(await nav.locator('.task-title').count(), 3);
    assert.match(await nav.locator('.task-title').first().innerText(), /Vitrine <b>nova<\/b>/);
    const box = (n) => nav.locator('.sessions').nth(n).locator('.task');
    assert.equal(await box(0).count(), 2);
    assert.match(await box(0).nth(0).innerText(), /Codex\s+Revisão/);
    assert.match(await box(0).nth(1).innerText(), /Claude Code\s+Edição/);
    const sid = await open(p, 1, 'codex', 11);
    const loose = await open(p, 1, 'agy');
    assert.equal(await box(0).count(), 3);
    assert.equal(await nav.locator(`.sub[data-id="${sid}"]`).count(), 1);
    assert.equal(await nav.locator(`.sub[data-id="${loose}"]`).count(), 1);
    await nav.locator(`.sub[data-id="${sid}"]`).click();
    assert.equal(await p.evaluate(() => active().sid), sid);
    // O app para de informar o vínculo de quem terminou. A conversa continua uma só.
    await p.evaluate((sid) => { receive({ type: 'done', sid, code: 0 }); delete links[sid]; tell(); }, sid);
    assert.equal(await box(0).count(), 3);
    assert.match(await nav.locator(`.sub[data-id="${sid}"]`).innerText(), /fim/);
  });
  await check('conversa fechada retoma no projeto dela, sempre em revisão', async (p) => {
    await p.locator('nav .entry [data-action=select]').nth(1).click();
    await p.evaluate(() => { select(1); edit = true; draw(); });
    await p.locator('nav [data-link="12"]').click();
    await p.waitForFunction(() => sessions.size === 1);
    const [m] = await starts(p);
    assert.deepEqual([m.id, m.text, m.link, m.edit], [1, 'claude', 12, false]);
    await p.locator('nav [data-link="21"]').click();
    await p.waitForFunction(() => sessions.size === 2);
    const n = (await starts(p))[1];
    assert.deepEqual([n.id, n.link, n.edit], [2, 21, false]);
    // Sem número não há o que retomar: diz o motivo e não abre nada.
    await p.locator('nav [data-link="22"]').click();
    assert.match(await p.innerText('#notice'), /não informou o número/);
    assert.equal((await starts(p)).length, 2);
  });
  await check('conversa antiga pergunta antes, e a cópia tem nome próprio na lateral', async (p) => {
    const old = p.locator('nav [data-link="21"]'), copy = p.locator('nav [data-link="12"]');
    assert.match(await copy.innerText(), /Cópia · Aviso por e-mail/);
    assert.match(await old.getAttribute('title'), /Continuar numa cópia/);
    assert.match(await copy.getAttribute('title'), /Retomar em revisão/);
    // De outro projeto: troca, pergunta e só abre depois da escolha.
    await old.click();
    await p.waitForFunction(() => modal === 'continue' && current === 2);
    await p.waitForTimeout(40);
    assert.equal((await starts(p)).length, 0);
    assert.equal(await p.locator('dialog [value=fork]').count(), 1);
    assert.equal(await p.locator('dialog [value=original]').count(), 0, 'protegida');
    await p.click('#resume-chat');
    await p.waitForFunction(() => sessions.size === 1);
    const [m] = await starts(p);
    assert.deepEqual([m.id, m.text, m.link, m.fork, m.edit], [2, 'claude', 21, true, false]);
  }, `fixture.store.chats = [{ uuid: 'n21', title: 'Aviso por e-mail', project: 1, at: 1, parent: '' }];
      fixture.tasks.born = ['n11', 'n12']; fixture.tasks.items[1].links[1].from = 'n21';`);
  await check('Ctrl+T mostra o projeto em que a sessão vai abrir', async (p) => {
    for (const agent of ['codex', 'agy']) await open(p, 1, agent);
    for (const full of [false, true]) {
      if (full) for (const agent of ['codex', 'agy']) await open(p, 1, agent);
      await goHome(p);
      await p.keyboard.press('Control+t');
      assert.equal(await p.locator('dialog .pick').isVisible(), !full);
      assert.equal(await atHome(p), false);
      assert.match(await p.innerText('header'), /Loja/);
      await p.evaluate(() => dialog.open && dismiss());
    }
  });
  await check('busca acha pelo nome da tarefa e Enter só navega', async (p) => {
    await p.evaluate(() => actions.search());
    await p.fill('#finder input', 'pagina ini');
    assert.equal(await p.locator('nav .entry').count(), 1);
    assert.match(await p.innerText('nav'), /Site.*Página inicial/s);
    await p.keyboard.press('Enter');
    assert.equal(await p.evaluate(() => current), 3);
    await p.evaluate(() => actions.search());
    await p.fill('#finder input', 'claude');
    assert.ok((await p.locator('nav [data-link]').count()) >= 2);
    await p.keyboard.press('Enter');
    await p.waitForTimeout(30);
    assert.equal((await starts(p)).length, 0);
  });
  await check('conversa importada não aparece duas vezes na busca', async (p) => {
    await p.evaluate(() => actions.search());
    await p.fill('#finder input', 'aviso por');
    assert.equal(await p.locator('nav').getByText('Aviso por e-mail').count(), 1);
    await p.fill('#finder input', 'lembretes');
    assert.equal(await p.locator('nav').getByText('Aviso por e-mail').count(), 1);
  }, `fixture.store.chats = [{ uuid: 'n21', title: 'Aviso por e-mail', project: 2, at: 1, parent: '' }];`);
  await check('recolher continua funcionando e a lista longa não toma a lateral', async (p) => {
    const entry = p.locator('nav .entry').first();
    await entry.locator('.twist').click();
    await p.waitForFunction(() => project(1).collapsed);
    assert.equal(await p.locator('nav .task-title').count(), 2);
    await p.locator('nav .entry').first().locator('.twist').click();
    await p.waitForFunction(() => !project(1).collapsed);
    assert.equal(await p.locator('nav .sessions').first().locator('.task').count(), 6);
    await p.locator('nav .more-links').click();
    await p.waitForFunction(() => modal === 'task');
    assert.equal(await p.locator('dialog .task-row').count(), 12);
    await p.evaluate(() => dismiss());
    await p.locator('nav .sessions .task').first().click({ button: 'right' });
  }, `const t = fixture.tasks.items[1]; for (let i = 0; i < 10; i++) t.links.push({ ...t.links[1], id: 50 + i, native: 'x' + i });`);
  await check('concluir a última tarefa sai da tela', async (p) => {
    assert.equal(await atHome(p), true);
    await p.evaluate(() => { fixture.tasks.items = {}; tell(); });
    assert.equal(await atHome(p), false);
    assert.equal(await p.locator('#go-home').isVisible(), false);
  });
  const crowd = `${pendingTest(3)}
    fixture.tasks.items[2].title = 'Um nome de tarefa bem comprido para ver se a linha corta direito';
    for (let i = 5; i < 11; i++) {
      fixture.store.projects.push({ id: i, name: 'Projeto de exemplo ' + i, path: 'D:\\\\Exemplo\\\\' + i, runs: [], collapsed: true });
      fixture.tasks.items[i] = { title: 'Trabalho número ' + i, created: Date.now() - i * 9e7, owner: 0, links: [] };
    }`;
  for (const [w, h] of [[1320, 830], [800, 560]])
    await check(`cabe em ${w}x${h}`, async (p) => {
      await p.setViewportSize({ width: w, height: h });
      const sid = await open(p, 1, 'codex', 11);
      await open(p, 1, 'agy');
      await open(p, 2, 'claude', 21);
      await p.evaluate((sid) => attend(sessions.get(sid), 'called'), sid);
      await goHome(p);
      await p.mouse.move(w - 3, h - 3);
      assert.deepEqual(await wide(p), []);
      assert.ok((await p.locator('nav').boundingBox()).height > 100, 'a lateral ficou sem espaço');
      await p.screenshot({ path: path.join(shots, `onde-${w}x${h}.png`) });
    }, crowd);
  await browser.close();
  if (failures.length) {
    console.error(failures.length + ' falhas\n' + failures.map((f) => '- ' + f.slice(0, 420)).join('\n'));
    process.exit(1);
  }
  console.log(`PASS onde parei: ${scenarios} cenários de tela`);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
