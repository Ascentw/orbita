'use strict';
// Próxima ação da tarefa: no máximo uma, com motivo, e só a partir do que o app viu.
const { chromium } = require('playwright-core'),
  assert = require('node:assert/strict'),
  path = require('node:path'),
  { pathToFileURL } = require('node:url');
(async () => {
  const browser = await chromium.launch({
    executablePath: process.env.ProgramFiles + '\\Google\\Chrome\\Application\\chrome.exe',
    headless: true,
  });
  const failures = [];
  try {
    const p = await browser.newPage({ viewport: { width: 1320, height: 830 } });
    p.setDefaultTimeout(2500);
    p.on('pageerror', (e) => failures.push('página: ' + e.message));
    await p.addInitScript(() => {
      window.fixture = {
        store: { projects: [{ id: 1, name: 'Loja', path: 'D:\\Exemplo\\Loja' }], last: 1, font: 15 },
        agents: [['codex', 'Codex'], ['claude', 'Claude Code'], ['agy', 'Antigravity']].map(([id, name]) => ({ id, name, exe: 'demo.exe' })),
        models: [],
        tasks: { broken: false, items: { 1: { title: 'Vitrine', created: 10, owner: 1, links: [
          { id: 1, agent: 'codex', native: 'a', edit: false, at: 1 },
          { id: 2, agent: 'claude', native: 'b', edit: false, at: 1 },
        ] } } },
      };
      let sid = 0;
      window.recorded = [];
      window.ipc = {
        postMessage(str) {
          const m = JSON.parse(str);
          recorded.push(m);
          setTimeout(() => {
            if (m.op === 'ready') receive({ type: 'state', ...structuredClone(fixture) });
            if (m.op === 'start') receive({ type: 'started', id: m.id, sid: ++sid, agent: m.text, edit: m.edit, role: m.role });
          }, 3);
        },
      };
    });
    const check = async (name, run) => {
      try {
        await p.goto(pathToFileURL(path.resolve(__dirname, '../web/index.html')).href);
        await p.waitForFunction(() => projects.length === 1);
        await run();
      } catch (e) {
        failures.push(`${name}: ${e.message}`);
      }
    };
    /// Abre as duas conversas da tarefa e diz qual sessão é qual.
    const open = async (...ids) => {
      for (const id of ids) {
        const before = await p.evaluate(() => sessions.size);
        await p.evaluate((id) => start(agent(id)), id);
        await p.waitForFunction((n) => sessions.size === n + 1, before);
      }
      await p.evaluate((ids) => {
        const link = { codex: 1, claude: 2 };
        receive({ type: 'tasks', tasks: fixture.tasks, links: Object.fromEntries(ids.map((id, i) => [i + 1, link[id]]).filter((x) => x[1])) });
      }, ids);
    };
    const run = (stage, checks = []) => p.evaluate(([stage, checks]) => {
      fixture.store.projects[0].runs = [{ kind: 'feature', start: 1, end: null, steps: [], checks, live: null }];
      fixture.store.projects[0].team = { ...teamOf(), stage };
      receive({ type: 'state', ...structuredClone(fixture) });
    }, [stage, checks]);
    const sheet = () => p.evaluate(() => actions.task());
    const shown = async (root = 'dialog') => {
      const n = p.locator(root + ' .task-next');
      assert.ok((await n.count()) <= 1, 'mais de uma ação');
      return (await n.count()) ? (await n.innerText()).replace(/\s+/g, ' ').trim() : '';
    };
    const empty = { codex: { window: { left: 0, reset: null }, week: { left: 40 } } };

    await check('sem sinal, não inventa nada', async () => {
      assert.equal(await shown('#intro'), '');
      await open('codex', 'claude');
      await sheet();
      assert.equal(await shown(), '');
      assert.equal(await p.locator('.task-button .dot').count(), 0);
    });
    await check('na volta ao app, o teste que falta aparece na tela do projeto', async () => {
      await run('decision');
      assert.match(await shown('#intro'), /Falta registrar o teste.*etapas terminaram.*Registrar/);
      await p.locator('#intro .task-next button').click();
      assert.equal(await p.evaluate(() => modal), 'check');
    });
    await check('etapa em andamento não é teste pendente', async () => {
      await run('build');
      assert.equal(await shown('#intro'), '');
    });
    await check('falha vem antes de chamado, e chamado antes de teste e cota', async () => {
      await open('codex', 'claude');
      await run('decision');
      await p.evaluate((q) => { awaitQuota('codex', q.codex); }, empty);
      await sheet();
      assert.match(await shown(), /Falta registrar o teste/);
      await p.evaluate(() => attend(sessions.get(1), 'called'));
      assert.match(await shown(), /Codex chamou você.*agora há pouco.*Ver/);
      await p.evaluate(() => receive({ type: 'done', sid: 2, code: 3 }));
      assert.match(await shown(), /Claude Code terminou com erro.*Código 3.*Ver/);
      await p.locator('dialog .task-next button').click();
      assert.equal(await p.evaluate(() => active().sid), 2);
      assert.equal(await p.evaluate(() => dialog.open), false);
      await sheet();
      assert.match(await shown(), /Codex chamou você/, 'vista, a falha dá lugar à próxima');
    });
    await check('rascunho parado e texto inserido sem enviar', async () => {
      await open('codex', 'claude');
      await p.evaluate(() => stageDraft(sessions.get(2), 'texto', 'Codex', { from: 'codex', started: performance.now() }));
      await sheet();
      assert.match(await shown(), /Rascunho para Claude Code.*ainda não foi inserido.*Conferir/);
      await p.locator('dialog .task-next button').click();
      assert.equal(await p.evaluate(() => modal), 'draft');
      await p.evaluate(() => { dismiss(); sessions.get(2).draft.request = 5; receive({ type: 'draft_queued', sid: 2, request: 5 }); actions.task(); });
      assert.match(await shown(), /Texto inserido em Claude Code.*ainda não enviou.*Ver/);
    });
    await check('cota zerada da responsável sugere Passar, sem preparar nada', async () => {
      await open('codex', 'claude');
      await p.evaluate((q) => awaitQuota('codex', q.codex), empty);
      await sheet();
      assert.match(await shown(), /Codex está sem cota.*CLI.*Passar/);
      await p.locator('dialog .task-next button').click();
      assert.equal(await p.evaluate(() => modal), 'pass');
      assert.equal(await p.evaluate(() => recorded.filter((m) => ['draft_input', 'input'].includes(m.op)).length), 0);
    });
    await check('sem conversa aberta da responsável ou sem outra IA, não sugere Passar', async () => {
      await open('claude');
      await p.evaluate((q) => awaitQuota('codex', q.codex), empty);
      await sheet();
      assert.equal(await shown(), '');
      await p.evaluate(() => { dismiss(); });
      await open('codex');
      await p.evaluate(() => { receive({ type: 'tasks', tasks: fixture.tasks, links: { 2: 1 } }); for (const a of agents) if (a.id !== 'codex') a.exe = null; actions.task(); });
      assert.equal(await shown(), '');
    });
    await check('sessão fora da tarefa não entra', async () => {
      await open('codex', 'agy');
      await p.evaluate(() => attend(sessions.get(2), 'called'));
      await sheet();
      assert.equal(await shown(), '');
    });
    await check('com terminais à vista, o botão da tarefa ganha a marca e o motivo', async () => {
      await open('codex', 'claude');
      await p.evaluate(() => attend(sessions.get(1), 'called'));
      assert.equal(await p.locator('.task-button .dot').count(), 1);
      assert.match(await p.locator('.task-button').getAttribute('title'), /Codex chamou você/);
      await p.evaluate(() => attended(sessions.get(1)));
      assert.equal(await p.locator('.task-button .dot').count(), 0);
    });
    await check('a marca acompanha rascunho, inserção, Enter e cota na hora', async () => {
      await open('codex', 'claude');
      const hint = () => p.locator('.task-button').getAttribute('title');
      await p.evaluate(() => stageDraft(sessions.get(2), 'texto', 'Codex', { from: 'codex', started: performance.now() }));
      assert.match(await hint(), /Rascunho para Claude Code/);
      await p.evaluate(() => { sessions.get(2).draft.request = 5; receive({ type: 'draft_queued', sid: 2, request: 5 }); });
      assert.match(await hint(), /Texto inserido em Claude Code/);
      await p.evaluate(() => sessions.get(2).term.input('\r', true));
      assert.equal(await hint(), 'Tarefa · Vitrine');
      await p.evaluate((q) => awaitQuota('codex', q.codex), empty);
      assert.match(await hint(), /Codex está sem cota/);
      await p.evaluate(() => awaitQuota('codex', { window: { left: 60 }, week: { left: 40 } }));
      assert.equal(await hint(), 'Tarefa · Vitrine');
    });
    if (failures.length) {
      console.error(failures.length + ' falhas\n' + failures.map((f) => '- ' + f.slice(0, 360)).join('\n'));
      process.exitCode = 1;
    } else console.log('PASS próxima ação: no máximo uma, com motivo, e só do que o app viu');
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
