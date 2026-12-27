'use strict';
// Parar antes de gastar mais: teto de tentativas e cota baixa, desconhecida ou vencida.
// O app segura e pergunta. Nunca encerra, troca de IA ou abre outra rodada sozinho.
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
  const page = async (name, run, size = { width: 1320, height: 830 }) => {
    const p = await browser.newPage({ viewport: size });
    p.setDefaultTimeout(2500);
    p.on('pageerror', (e) => failures.push(`${name}: ${e.message}`));
    try {
      await p.addInitScript(() => {
        window.fixture = {
          store: {
            projects: [{ id: 1, name: 'Loja', path: 'D:\\Exemplo\\Loja', runs: [] }],
            last: 1,
            font: 15,
          },
          agents: [
            ['codex', 'Codex'],
            ['claude', 'Claude Code'],
            ['agy', 'Antigravity'],
          ].map(([id, name]) => ({ id, name, exe: 'demo.exe' })),
          models: [
            ['codex', 'gpt-6.3-astra'],
            ['codex', 'gpt-6.2-sol'],
            ['codex', 'gpt-6-luna'],
            ['claude', 'claude-opus-5-6'],
            ['claude', 'claude-sonnet-5-5'],
            ['agy', 'gemini-helium'],
          ].map(([agent, id]) => ({
            agent,
            id,
            name: id,
            levels: ['low', 'medium', 'high', 'xhigh'],
          })),
        };
        window.sent = [];
        window.show = () => receive({ type: 'state', ...structuredClone(fixture) });
        window.ipc = {
          postMessage(str) {
            const m = JSON.parse(str);
            sent.push(m);
            setTimeout(() => m.op === 'ready' && show(), 3);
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
  /// Tarefa em curso na execução, com `done` tentativas do Codex já registradas.
  const task = (p, { cap, done = 0, stage = 'build', live = null, role = 'build' }) =>
    p.evaluate(
      ([cap, done, stage, live, role]) => {
        const project = fixture.store.projects[0];
        const plan = { lead: '', advisor: '', build: 'codex', review: '', tuning: {} };
        project.team = { ...plan, stage, blocked: false };
        project.runs = [
          {
            kind: 'feature',
            start: Date.now() - 60_000,
            end: null,
            approved: false,
            cap,
            live,
            checks: [],
            steps: Array.from({ length: done }, () => ({
              role,
              agent: 'codex',
              choice: { model: '', effort: '' },
              start: 1,
              end: 2,
              blocked: false,
              interrupted: false,
              tokens: null,
              measured: null,
              evidence: null,
            })),
          },
        ];
        show();
        teamMap();
      },
      [cap, done, stage, live, role],
    );
  const quota = (p, left, minutes = 1) =>
    p.evaluate(
      ([left, minutes]) => {
        quotaStatus.set('codex', {
          time: new Date(Date.now() - minutes * 60_000),
          data: { window: { left }, week: { left: 90 } },
        });
      },
      [left, minutes],
    );
  const last = (p, text) => p.evaluate((text) => sent.filter((m) => m.text === text).at(-1), text);

  await Promise.all([
    page('teto alcançado troca a abertura por uma decisão', async (p) => {
      await task(p, { cap: 2, done: 2 });
      const map = p.locator('dialog');
      assert.match(await map.innerText(), /Teto de 2 tentativas/);
      assert.equal(await map.locator('[data-action=launch-dialog]').count(), 0);
      assert.equal(await map.locator('[data-action=quit-run]').count(), 1);
      await map.locator('[data-action=extend-run]').click();
      const m = await last(p, 'extend');
      assert.deepEqual([m.id, m.index, m.cap], [1, 2, 2]);
      assert.equal(
        await p.evaluate(() => sent.some((m) => m.op === 'start')),
        false,
        'liberar não abre sessão',
      );
      await task(p, { cap: 2, done: 2 });
      await map.getByText('Ver relatório').click();
      assert.match(await map.innerText(), /Relatório de execução/);
    }),
    page('abaixo do teto, mostra quanto falta e segue normal', async (p) => {
      await task(p, { cap: 8, done: 1 });
      const text = await p.locator('dialog').innerText();
      assert.match(text, /1 de 8 tentativas/);
      assert.equal(await p.locator('[data-action=launch-dialog]').count(), 1);
      await task(p, { cap: null, done: 9 });
      assert.doesNotMatch(await p.locator('dialog').innerText(), /Teto|de null/);
    }),
    page('o teto não impede registrar o teste', async (p) => {
      await task(p, { cap: 2, done: 2, stage: 'decision' });
      assert.equal(await p.locator('[data-action=test-check]').count(), 1);
      assert.equal(await p.locator('[data-action=extend-run]').count(), 0);
    }),
    page('repetir a etapa com cota duvidosa pede confirmação', async (p) => {
      await quota(p, 80);
      const open = p.locator('[data-action=open-role]');
      const states = [
        [null, /desconhecida/],
        [[8, 1], /baixa/],
        [[80, 40], /vencida/],
      ];
      for (const [reading, reason] of states) {
        await p.evaluate(() => quotaStatus.clear());
        if (reading) await quota(p, ...reading);
        await task(p, { cap: 8, done: 1 });
        await p.click('[data-action=launch-dialog]');
        assert.match(await p.locator('dialog').innerText(), reason);
        assert.equal(await open.isDisabled(), true);
        await p.check('#quota-ok');
        assert.equal(await open.isDisabled(), false);
      }
      await open.click();
      assert.equal(await p.evaluate(() => sent.filter((m) => m.op === 'start').length), 1);
    }),
    page('com saldo recente ou na primeira vez, não atrapalha', async (p) => {
      await quota(p, 80);
      await task(p, { cap: 8, done: 1 });
      await p.click('[data-action=launch-dialog]');
      assert.equal(await p.locator('#quota-ok').count(), 0);
      assert.equal(await p.locator('[data-action=open-role]').isDisabled(), false);
      await p.evaluate(() => quotaStatus.clear());
      await task(p, { cap: 8, done: 1, role: 'lead' });
      await p.click('[data-action=launch-dialog]');
      assert.equal(await p.locator('#quota-ok').count(), 0, 'a etapa ainda não foi tentada');
    }),
    page('cota vence durante a escolha de sessão', async (p) => {
      await quota(p, 80);
      await task(p, { cap: 8, done: 1 });
      await p.click('[data-action=launch-dialog]');
      await quota(p, 80, 16);
      await p.click('[data-action=open-role]');
      assert.match(await p.locator('dialog').innerText(), /vencida/);
      assert.equal(await p.evaluate(() => sent.some((m) => m.op === 'start')), false);
      assert.equal(await p.locator('[data-action=open-role]').isDisabled(), true);
    }),
    page('sessão já aberta também passa pela pergunta', async (p) => {
      await p.evaluate(() => {
        fixture.store.projects[0].team = {
          lead: '', advisor: '', build: 'codex', review: '', tuning: {}, stage: 'build', blocked: false,
        };
        show();
        receive({
          type: 'started', id: 1, sid: 1, agent: 'codex', edit: false, role: 'build',
          requested: { model: '', effort: '' },
        });
      });
      await quota(p, 80);
      await task(p, { cap: 8, done: 1 });
      await quota(p, 80, 16);
      await p.locator('dialog .primary').first().click();
      assert.equal(await p.locator('.use-session').first().isDisabled(), true);
      assert.equal(await p.evaluate(() => sent.some((m) => m.text === 'attach')), false);
      await p.check('#quota-ok');
      await p.locator('.use-session').first().click();
      assert.equal(await p.evaluate(() => sent.filter((m) => m.text === 'attach').length), 1);
    }),
    page('a escolha do teto aparece antes de iniciar e vai com o pedido', async (p) => {
      for (const [value, cap] of [[null, 8], ['4', 4], ['', null]]) {
        await p.evaluate(() => suggestionSheet());
        await p.fill('#task-text', 'Criar um filtro por período');
        if (value !== null) await p.selectOption('#task-cap', value);
        await p.click('#suggest-preview');
        const text = await p.locator('dialog').innerText();
        assert.match(text, cap ? new RegExp(`Para depois de ${cap} tentativas`) : /Sem teto/);
        await p.click('[data-action=begin-run]');
        assert.equal((await last(p, 'assist')).cap, cap);
        await p.evaluate(() => {
          suggestionForm = null;
          dismiss();
        });
      }
    }),
    page(
      'cabe na janela mínima',
      async (p) => {
        await task(p, { cap: 2, done: 2 });
        const out = await p.evaluate(() => {
          const box = dialog.getBoundingClientRect();
          const b = dialog.querySelector('[data-action=extend-run]').getBoundingClientRect();
          return b.right > box.right || b.left < box.left;
        });
        assert.equal(out, false);
      },
      { width: 800, height: 560 },
    ),
  ]);
  await browser.close();
  if (failures.length) {
    console.error(failures.join('\n'));
    process.exit(1);
  }
  console.log('PASS limites: 9 cenários');
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
