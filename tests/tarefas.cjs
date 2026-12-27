'use strict';
// Uma tarefa por projeto na tela: criar, retomar em um clique e trocar o responsável.
// O lado de cá só pede. As regras de verdade são testadas em src/tasks.rs.
const { chromium } = require('playwright-core'),
  assert = require('node:assert/strict'),
  path = require('node:path'),
  { pathToFileURL } = require('node:url');
const A = '0198a000-0000-7000-8000-00000000000a',
  B = '0198a000-0000-7000-8000-00000000000b';
(async () => {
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
      await p.addInitScript(() => {
        const project = (id, name) => ({ id, name, path: 'D:\\Exemplo\\' + name, runs: [] });
        window.fixture = {
          store: { projects: [project(1, 'Loja'), project(2, 'Agenda')], last: 1, font: 15 },
          agents: [
            ['codex', 'Codex'],
            ['claude', 'Claude Code'],
            ['agy', 'Antigravity'],
          ].map(([id, name]) => ({ id, name, exe: 'demo.exe' })),
          models: [],
          tasks: { broken: false, items: {} },
        };
        let sid = 0;
        window.recorded = [];
        window.links = {};
        window.tell = (warning) =>
          receive({ type: 'tasks', tasks: structuredClone(fixture.tasks), links, warning });
        window.ipc = {
          postMessage(str) {
            const m = JSON.parse(str);
            recorded.push(m);
            setTimeout(() => {
              if (m.op === 'ready' || m.op === 'select') {
                if (m.op === 'select') fixture.store.last = m.id;
                receive({ type: 'state', ...structuredClone(fixture) });
              }
              if (m.op === 'start') {
                sid++;
                const task = fixture.tasks.items[m.id];
                if (m.link) links[sid] = m.link;
                else if (m.task) {
                  links[sid] = 100 + sid;
                  task.links.push({ id: 100 + sid, agent: m.text, native: null, edit: m.edit, opened: 1, at: 1 });
                }
                if (task) tell();
                receive({ type: 'started', id: m.id, sid, agent: m.text, edit: m.edit, handoff: m.handoff });
              }
              if (m.op === 'draft_input') {
                receive({ type: 'draft_queued', sid: m.id, request: m.request });
                if (m.assume) {
                  fixture.tasks.items[1].owner = links[m.id];
                  tell();
                }
              }
            }, 3);
          },
        };
      });
      await p.goto(pathToFileURL(path.resolve(__dirname, '../web/index.html')).href);
      await p.waitForFunction(() => projects.length);
      await run(p);
    } catch (e) {
      failures.push(`${name}: ${e.message}`);
    } finally {
      await p.close();
    }
  };
  /// Claude responsável, Codex com número e Antigravity sem número.
  const seed = (p, extra = {}) =>
    p.evaluate(
      ([A, B, extra]) => {
        const now = Date.now();
        fixture.tasks.born = [A, B];
        fixture.tasks.items[1] = {
          title: 'Filtros <b>do</b> portal',
          created: now - 9e6,
          owner: 7,
          links: [
            { id: 8, agent: 'codex', native: B, edit: true, opened: 1, at: now - 60_000, direct: true },
            { id: 7, agent: 'claude', native: A, edit: false, opened: 1, at: now - 7_200_000, direct: true },
            { id: 9, agent: 'agy', native: null, edit: false, opened: 1, at: now - 9e7 },
          ],
          ...extra,
        };
        receive({ type: 'state', ...structuredClone(fixture) });
      },
      [A, B, extra],
    );
  const ops = (p, op) => p.evaluate((op) => recorded.filter((m) => m.op === op), op);
  const last = async (p, op) => (await ops(p, op)).at(-1);
  const opened = (p, n) => p.waitForFunction((n) => sessions.size === n, n);

  await Promise.all([
    page('criar sem sessão', async (p) => {
      assert.equal(await p.locator('[name=task-include]').count(), 0);
      await p.click('#intro [data-action=task]');
      await p.fill('#task-title', '  Filtros senha=ISCA  ');
      await p.click('#task-save');
      const m = await last(p, 'task_create');
      assert.deepEqual([m.id, m.text, m.sids], [1, 'Filtros [credencial removida]', []]);
    }),
    page('criar com sessões abertas', async (p) => {
      for (const [i, a] of ['claude', 'codex'].entries()) {
        await p.evaluate((a) => start(agent(a)), a);
        await opened(p, i + 1);
      }
      assert.equal((await ops(p, 'start')).some((m) => 'task' in m), false);
      await p.click('header [data-action=task]');
      // A sessão em foco vem primeiro, porque a primeira vira a responsável.
      assert.deepEqual(
        await p.locator('[name=task-sid]').evaluateAll((x) => x.map((n) => [n.value, n.checked])),
        [['2', true], ['1', true]],
      );
      await p.uncheck('[name=task-sid][value="1"]');
      await p.fill('#task-title', 'Busca');
      await p.keyboard.press('Enter');
      const m = await last(p, 'task_create');
      assert.deepEqual([m.text, m.sids], ['Busca', [2]]);
      assert.equal(await p.locator('dialog[open]').count(), 0);
    }),
    page('retomar em um clique', async (p) => {
      await seed(p);
      const card = p.locator('#intro .task-card');
      assert.match(await card.textContent(), /Filtros <b>do<\/b> portal/);
      assert.equal(await card.locator('h2 b').count(), 0);
      const rows = await card.locator('.task-row').evaluateAll((x) => x.map((n) => n.textContent));
      assert.match(rows[0], /Claude Code.*Responsável.*há 2 h/s);
      assert.match(rows[1], /Codex.*há 1 min/s);
      assert.doesNotMatch(rows[1], /Responsável/);
      await card.locator('.task-row').first().getByText('Retomar').click();
      await opened(p, 1);
      const m = await last(p, 'start');
      assert.deepEqual([m.id, m.text, m.link, m.edit, m.task], [1, 'claude', 7, false, undefined]);
      assert.equal(await p.locator('.owner-mark:visible').count(), 1);
    }),
    page('retomar respeita modo, trava, limite e falta de número', async (p) => {
      await seed(p);
      await p.click('[data-action=edit]');
      const row = (n) => p.locator('#intro .task-row').nth(n).locator('[data-action=task-go]');
      assert.equal(await row(2).isDisabled(), true, 'o Antigravity sem número não tem como voltar');
      await row(1).click();
      await opened(p, 1);
      const m = await last(p, 'start');
      assert.deepEqual([m.text, m.link, m.edit], ['codex', 8, true]);
      await p.evaluate(() => {
        fixture.policy = { 2: {}, 1: { choice: ['codex'], pending: [], blocked_by: { claude: 1 } } };
        receive({ type: 'state', ...structuredClone(fixture) });
      });
      await p.click('header [data-action=task]');
      const go = p.locator('dialog .task-row [data-action=task-go]');
      assert.equal(await go.nth(0).isDisabled(), true, 'IA bloqueada');
      assert.equal(await go.nth(1).textContent(), 'Ir para ela');
      assert.equal(await p.locator('#task-edit').isDisabled(), true, 'já há uma edição aberta');
      await go.nth(1).click();
      assert.equal(await p.locator('dialog[open]').count(), 0);
      assert.equal((await ops(p, 'start')).length, 1, 'não abre a mesma conversa de novo');
    }),
    page('incluir é escolha visível', async (p) => {
      await seed(p);
      const box = p.locator('#intro [name=task-include]');
      assert.equal(await box.isChecked(), true);
      await box.uncheck();
      await p.click('[data-action=edit]');
      assert.equal(await box.isChecked(), false, 'trocar o modo não remarca');
      await p.click('[data-action=review]');
      await p.click('#intro [data-agent=claude]');
      await opened(p, 1);
      assert.equal((await last(p, 'start')).task, false);
      await p.click('[data-action=new]');
      await p.check('dialog [name=task-include]');
      await p.click('dialog [data-agent=codex]');
      await opened(p, 2);
      assert.equal((await last(p, 'start')).task, true);
      // Outro projeto sem tarefa não herda a escolha.
      await p.click('nav [data-action=select][data-id="2"]');
      await p.click('#intro [data-agent=claude]');
      await opened(p, 3);
      assert.equal('task' in (await last(p, 'start')), false);
    }),
    page('escolha separada por tarefa', async (p) => {
      await seed(p);
      const box = p.locator('#intro [name=task-include]');
      await box.uncheck();
      await p.evaluate(() => {
        fixture.tasks.items[2] = { ...fixture.tasks.items[1], links: [], owner: 0 };
        tell();
      });
      await p.click('nav [data-action=select][data-id="2"]');
      await p.waitForFunction(() => current === 2);
      assert.equal(await box.isChecked(), true);
      await box.uncheck();
      await p.click('nav [data-action=select][data-id="1"]');
      await p.waitForFunction(() => current === 1);
      assert.equal(await box.isChecked(), false);
      await p.evaluate(() => {
        fixture.tasks.items[1].created++;
        tell();
      });
      assert.equal(await box.isChecked(), true);
    }),
    page('Codex sem número abre o histórico em revisão', async (p) => {
      await seed(p, { links: [{ id: 7, agent: 'codex', native: null, at: 1 }] });
      await p.click('[data-action=edit]');
      await p.locator('#intro .task-row').getByText('Histórico').click();
      await opened(p, 1);
      assert.equal((await last(p, 'start')).edit, false);
    }),
    page('repasse não atravessa troca de tarefa ou retirada da origem', async (p) => {
      await seed(p);
      await p.locator('#intro [data-action=task-go]').first().click();
      await opened(p, 1);
      await p.click('.pane .pass');
      await p.fill('#summary', 'Rascunho da tarefa antiga');
      await p.click('#pass-next');
      await opened(p, 2);
      assert.equal((await last(p, 'start')).taskSource.link, 7);
      await p.evaluate(() => {
        reviewDraft(2);
        fixture.tasks.items[1].links = fixture.tasks.items[1].links.filter((l) => l.id !== 7);
        tell();
      });
      await p.check('#draft-ready');
      await p.click('#insert');
      assert.equal((await ops(p, 'draft_input')).length, 0);
      await p.evaluate(() => {
        dismiss();
        fixture.tasks.items[1].created++;
        tell();
        reviewDraft(2);
      });
      assert.equal(await p.locator('#draft-owner').count(), 0);
      assert.equal(await p.locator('#insert').isDisabled(), true);
      assert.equal(await p.locator('#summary').inputValue(), 'Rascunho da tarefa antiga');
    }),
    page('pausa da etapa também vale no repasse', async (p) => {
      await p.evaluate(() => start(agent('claude')));
      await opened(p, 1);
      await p.evaluate(() => {
        project().team = { lead: 'claude', build: 'codex', stage: 'build' };
        project().runs = [{ cap: 4, steps: [] }];
        sessions.get(1).role = 'lead';
        passDialog(1);
      });
      await p.fill('#summary', 'Conferir o relatório');
      assert.equal(await p.locator('#pass-next').isEnabled(), true);
      await p.evaluate(() => currentRun().steps.push({ role: 'build' }));
      await p.click('#pass-next');
      assert.match(await p.innerText('#pass-balance'), /Cota desconhecida/);
      assert.equal(await p.inputValue('#summary'), 'Conferir o relatório');
      await p.evaluate(() => { currentRun().cap = 1; });
      await p.fill('#summary', 'Conferir o relatório agora');
      assert.match(await p.innerText('#pass-balance'), /Teto de tentativas/);
      assert.equal(await p.locator('#pass-next').isDisabled(), true);
      assert.equal((await ops(p, 'start')).length, 1);
      await p.selectOption('#destination', '1');
      assert.equal(await p.locator('#pass-next').isEnabled(), true);
      assert.equal(await p.inputValue('#summary'), 'Conferir o relatório agora');
      assert.equal((await ops(p, 'draft_input')).length, 0);
    }),
    page('gerir a tarefa', async (p) => {
      await seed(p);
      await p.click('#intro .task-card [data-action=task]');
      await p.locator('dialog .task-row').nth(1).locator('[data-action=task-own]').click();
      assert.deepEqual([(await last(p, 'task_assign')).id, (await last(p, 'task_assign')).link], [1, 8]);
      await p.evaluate(() => {
        fixture.tasks.items[1].owner = 8;
        tell();
      });
      assert.match(await p.locator('dialog .task-row').first().textContent(), /Codex.*Responsável/s);
      await p.locator('dialog .task-row').nth(1).locator('[data-action=task-drop]').click();
      assert.equal((await last(p, 'task_unlink')).link, 7);
      await p.click('dialog [data-action=task-rename]');
      await p.fill('dialog input', 'Busca');
      await p.keyboard.press('Enter');
      assert.equal((await last(p, 'task_rename')).text, 'Busca');
      await p.click('#intro .task-card [data-action=task]');
      await p.click('dialog [data-action=task-finish]');
      assert.equal((await ops(p, 'task_finish')).length, 0, 'concluir pede confirmação');
      assert.match(await p.locator('dialog').textContent(), /conversas continuam/);
      await p.click('dialog [data-action=task-finish-yes]');
      assert.equal((await ops(p, 'task_finish')).length, 1);
    }),
    page('passar para nova sessão leva a responsabilidade só ao inserir', async (p) => {
      await seed(p);
      await p.locator('#intro [data-action=task-go]').first().click();
      await opened(p, 1);
      await p.click('.pane .pass');
      await p.fill('#summary', 'Testar a virada do mês');
      await p.click('#pass-next');
      await opened(p, 2);
      const m = await last(p, 'start');
      assert.deepEqual([m.task, m.link], [true, undefined]);
      const other = await p.evaluate(() => [...sessions.values()].at(-1).sid);
      assert.equal(await p.evaluate(() => taskOf(1).owner), 7);
      await p.click(`.draft [data-action=draft][data-id="${other}"]`);
      assert.equal(await p.locator('#draft-owner').isChecked(), true);
      await p.check('#draft-ready');
      assert.equal(await p.evaluate(() => taskOf(1).owner), 7);
      await p.click('#insert');
      assert.equal((await last(p, 'draft_input')).assume, true);
      await p.waitForFunction((sid) => taskOf(1).owner === linkOf(sessions.get(sid))?.id, other);
      assert.equal(await p.locator('.owner-mark:visible').count(), 1);
    }),
    page('passar sem trocar o responsável e fora da tarefa', async (p) => {
      await seed(p);
      await p.locator('#intro [data-action=task-go]').first().click();
      await opened(p, 1);
      await p.evaluate(() => stageDraft(sessions.get(1), 'x', 'Teste', null, taskSource(1, linkOf(sessions.get(1)))));
      await p.evaluate(() => reviewDraft(1));
      assert.equal(await p.locator('#draft-owner').count(), 0, 'já é a responsável');
      await p.evaluate(() => dismiss());
      await p.evaluate(() => send('start', 1, 'codex', { edit: false, task: true }));
      await opened(p, 2);
      for (const [task, tick] of [[true, false], [false, null]]) {
        await p.evaluate((task) => {
          stageDraft(sessions.get(2), 'Conferir', 'Claude', null, task ? taskSource(1, linkOf(sessions.get(1))) : undefined);
          reviewDraft(2);
        }, task);
        const box = p.locator('#draft-owner');
        if (tick === null) assert.equal(await box.count(), 0, 'origem fora da tarefa');
        else await box.uncheck();
        await p.check('#draft-ready');
        await p.click('#insert');
        await p.waitForFunction(() => !sessions.get(2).draft);
        assert.notEqual((await last(p, 'draft_input')).assume, true);
      }
    }),
    page('sessão aberta fora da tarefa pode entrar', async (p) => {
      await p.evaluate(() => start(agent('codex')));
      await opened(p, 1);
      await seed(p);
      await p.click('header [data-action=task]');
      await p.click('dialog [data-action=task-join]');
      const m = await last(p, 'task_join');
      assert.deepEqual([m.id, m.sids], [1, [1]]);
      await p.evaluate(() => {
        links[1] = 8;
        tell();
      });
      assert.equal(await p.locator('dialog [data-action=task-join]').count(), 0);
    }),
    page('número do Codex é lido sem ligar a medição', async (p) => {
      await seed(p);
      await p.click('#intro [data-agent=codex]');
      await opened(p, 1);
      await p.evaluate((id) => {
        const t = sessions.get(1);
        const text = '\x1b[' + t.term.rows + ';1H  ' + id + ' · modelo';
        terminalBytes(1, [...new TextEncoder().encode(text)]);
      }, B);
      await p.waitForFunction(() => recorded.some((m) => m.op === 'codex_thread'));
      assert.equal((await last(p, 'codex_thread')).text, B);
    }),
    page('avisos e arquivo ilegível', async (p) => {
      await seed(p);
      await p.click('#intro .task-card [data-action=task]');
      await p.evaluate(() => tell('Disco cheio.'));
      assert.equal(await p.locator('#notice').textContent(), 'Disco cheio.');
      assert.equal(await p.locator('dialog[open]').count(), 1);
      await p.evaluate(() => {
        fixture.tasks = { broken: true, items: {} };
        tell();
      });
      assert.equal(await p.locator('dialog[open]').count(), 0);
      assert.match(await p.locator('#intro .task-card').textContent(), /Não deu para ler/);
      await p.click('#intro [data-action=task-reset]');
      assert.equal((await ops(p, 'task_reset')).length, 1);
    }),
    page('cabe na janela mínima', async (p) => {
      await p.setViewportSize({ width: 800, height: 560 });
      await seed(p, { title: 'Um nome de tarefa bem comprido para ver se a linha quebra direito' });
      const wide = () =>
        p.evaluate(() => {
          const box = (dialog.open ? dialog : intro).getBoundingClientRect();
          return [...(dialog.open ? dialog : intro).querySelectorAll('.task-card, .task-row, .task-row button')]
            .filter((n) => n.getBoundingClientRect().right > box.right + 0.5).length;
        });
      assert.equal(await wide(), 0);
      await p.click('#intro .task-card [data-action=task]');
      assert.equal(await wide(), 0);
    }),
  ]);
  await browser.close();
  if (failures.length) {
    console.error(failures.join('\n'));
    process.exit(1);
  }
  console.log(`PASS tarefas: ${scenarios} cenários de tela`);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
