'use strict';
// Cartão de continuidade: não redigitar, mandar só o que mudou a quem já recebeu,
// e nunca chamar de enviado o que só foi inserido. O texto fica na memória, nunca no disco.
const { chromium } = require('playwright-core'),
  assert = require('node:assert/strict'),
  path = require('node:path'),
  { pathToFileURL } = require('node:url');
const FIRST = {
  goal: 'Filtro por período',
  decision: 'Usar a data local',
  result: 'Filtro pronto em web/filtro.js',
  evidence: '12 testes passaram',
  pending: 'Confirmar o fuso',
  next: 'Revisar a virada do mês',
};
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
      const side = { total: 0, judged: 0, direct: 0, median: null };
      const log = { items: [], summary: { orbita: side, native: side, sample: { orbita: side, native: side, directions: [] }, pilot: 'missing', missing: 10 } };
      window.fixture = {
        store: { projects: [{ id: 1, name: 'Loja', path: 'D:\\Exemplo\\Loja' }, { id: 2, name: 'Agenda', path: 'D:\\Exemplo\\Agenda' }], last: 1, font: 15 },
        agents: [['codex', 'Codex'], ['claude', 'Claude Code'], ['agy', 'Antigravity']].map(([id, name]) => ({ id, name, exe: 'demo.exe' })),
        models: [], exchanges: log, tasks: { broken: false, items: {} },
      };
      let sid = 0, exchange = 0;
      window.recorded = [];
      window.ipc = {
        postMessage(str) {
          const m = JSON.parse(str);
          recorded.push(m);
          setTimeout(() => {
            if (m.op === 'ready') receive({ type: 'state', ...structuredClone(fixture) });
            if (m.op === 'start') receive({ type: 'started', id: m.id, sid: ++sid, agent: m.text, edit: m.edit, role: m.role, handoff: m.handoff });
            if (m.op === 'draft_input') {
              receive({ type: 'draft_queued', sid: m.id, request: m.request });
              if (m.exchange) receive({ type: 'exchanges', exchanges: log, asked: { sid: m.id, exchange: ++exchange, from: m.exchange.from } });
            }
          }, 3);
        },
      };
    });
    const reset = async () => {
      await p.goto(pathToFileURL(path.resolve(__dirname, '../web/index.html')).href);
      await p.waitForFunction(() => projects.length === 2);
    };
    const check = async (name, run) => {
      try {
        await reset();
        await run();
      } catch (e) {
        failures.push(`${name}: ${e.message}`);
      }
    };
    const open = async (id) => {
      const before = await p.evaluate(() => sessions.size);
      await p.evaluate((id) => start(agent(id)), id);
      await p.waitForFunction((n) => sessions.size === n + 1, before);
    };
    const passing = (sid) => p.evaluate((sid) => passDialog(sid), sid);
    const fill = async (fields) => {
      for (const [id, text] of Object.entries(fields)) await p.locator('#card-' + id).fill(text);
    };
    const values = () =>
      p.$$eval('#pass-card textarea', (n) => Object.fromEntries(n.map((x) => [x.id.slice(5), x.value])));
    const to = (label) => p.locator('#destination').selectOption({ label });
    const NEW = 'Claude Code · nova sessão em revisão', SAME = 'Claude Code · #2 · Claude Code (revisão)';
    const insert = async (edit) => {
      if (edit) await p.locator('#summary').fill(edit);
      await p.locator('#draft-ready').check();
      await p.locator('#insert').click();
      await p.waitForFunction(() => !dialog.open);
      await p.waitForTimeout(30);
    };
    const bar = () => p.locator('.pane:not([hidden]) .draft:visible').innerText();
    const type = (sid, key) => p.evaluate(([sid, key]) => sessions.get(sid).term.input(key, true), [sid, key]);
    /// Primeira passagem, do Codex para uma sessão nova do Claude.
    const first = async (edit) => {
      await open('codex');
      await passing(1);
      await p.locator('#result-template').click();
      await fill(FIRST);
      await to(NEW);
      await p.locator('#pass-next').click();
      await p.waitForFunction(() => sessions.get(2)?.draft);
      await p.evaluate(() => reviewDraft(2));
      await insert(edit);
    };
    const inserted = () => p.evaluate(() => recorded.filter((m) => m.op === 'draft_input').at(-1).text);

    await check('inserido não é enviado, e só o Enter daquele terminal muda isso', async () => {
      await first();
      assert.match(await bar(), /Inserido.*aperte Enter/s);
      assert.doesNotMatch(await bar(), /Avançou/);
      await type(1, '\r');
      assert.match(await bar(), /Inserido/);
      // Alt+Enter e texto colado pulam linha na CLI, sem enviar.
      for (const keys of ['a', '\x1b\r', '\x1b[200~um\rdois\x1b[201~', 'um\rdois']) {
        await type(2, keys);
        assert.match(await bar(), /Inserido/, JSON.stringify(keys));
      }
      await type(2, '\r');
      assert.match(await bar(), /Troca de Codex[\s\S]*Avançou sem reexplicar\?/);
      await p.locator('.draft:visible').getByRole('button', { name: 'Sim' }).click();
      assert.deepEqual(await p.evaluate(() => recorded.filter((m) => m.op === 'exchange_judge').map((m) => [m.id, m.text])), [[1, 'direct']]);
      assert.equal(await p.locator('.draft:visible').count(), 0);
    });
    await check('o cartão volta preenchido, menos o próximo passo', async () => {
      await first();
      await passing(1);
      assert.equal(await p.locator('#pass-card').isVisible(), true);
      assert.deepEqual(await values(), { ...FIRST, next: '' });
      assert.match(await p.innerText('#card-note'), /agora há pouco[\s\S]*Confira[\s\S]*memória/);
      await p.click('#card-clear');
      assert.deepEqual(await values(), { goal: '', decision: '', result: '', evidence: '', pending: '', next: '' });
      await p.keyboard.press('Escape');
      await passing(1);
      assert.equal(await p.locator('#pass-card').isVisible(), false, 'Cartão novo esquece o anterior');
    });
    await check('trecho selecionado vira o resultado novo e o resto fica', async () => {
      await first();
      await p.evaluate(() => new Promise((done) => sessions.get(1).term.write('Corrigi a virada do ano', done)));
      await p.evaluate(() => sessions.get(1).term.select(0, 0, 23));
      await passing(1);
      assert.deepEqual(await values(), { ...FIRST, result: 'Corrigi a virada do ano', next: '' });
    });
    await check('avanço confirmado: para a mesma sessão vai só o que mudou', async () => {
      await first();
      await type(2, '\r');
      await p.locator('.draft:visible').getByRole('button', { name: 'Não' }).click();
      await passing(1);
      await to(SAME);
      assert.equal(await p.locator('#pass-delta').isChecked(), true);
      assert.match(await p.innerText('#delta-row'), /Você confirmou/);
      await fill({ result: 'Virada do mês corrigida', pending: '', next: 'Rodar os testes' });
      const want = 'Atualização do cartão anterior (apenas referência) — Resultado — Virada do mês corrigida | Pendências — nenhuma agora | Próximo passo (nova instrução) — Rodar os testes';
      assert.equal(await p.inputValue('#summary'), want);
      await p.locator('#pass-delta').uncheck();
      assert.match(await p.inputValue('#summary'), /^Histórico .*Objetivo — Filtro por período.*Rodar os testes$/);
      await p.locator('#pass-delta').check();
      await p.locator('#pass-next').click();
      await insert();
      assert.equal(await inserted(), want);
      // A próxima diferença conta a partir deste cartão, não do primeiro.
      await type(2, '\r');
      await p.locator('.draft:visible').getByRole('button', { name: 'Sim' }).click();
      await passing(1);
      await to(SAME);
      await fill({ next: 'Publicar' });
      assert.equal(await p.inputValue('#summary'), 'Próximo passo (nova instrução) — Publicar');
    });
    await check('sem confirmação, o app não supõe que a outra IA leu', async () => {
      await first();
      await passing(1);
      await to(SAME);
      assert.equal(await p.locator('#pass-delta').isChecked(), false);
      assert.match(await p.innerText('#delta-row'), /não sei se você enviou/);
      assert.match(await p.inputValue('#summary'), /^Histórico/);
      await p.keyboard.press('Escape');
      await type(2, '\r');
      await passing(1);
      await to(SAME);
      assert.equal(await p.locator('#pass-delta').isChecked(), false);
      assert.match(await p.innerText('#delta-row'), /Enter[\s\S]*Marque se/);
    });
    await check('sessão nova, outra IA ou outro Claude recebem o cartão inteiro', async () => {
      await first();
      await type(2, '\r');
      await p.locator('.draft:visible').getByRole('button', { name: 'Sim' }).click();
      await open('claude');
      await passing(1);
      for (const label of [NEW, 'Antigravity · nova sessão em revisão', 'Claude Code · #3 · Claude Code 2 (revisão)']) {
        await to(label);
        assert.equal(await p.locator('#delta-row').isVisible(), false, label);
        assert.match(await p.inputValue('#summary'), /^Histórico .*Objetivo/, label);
      }
    });
    await check('texto editado na conferência não serve de base', async () => {
      await first('Só faça a revisão.');
      await type(2, '\r');
      await p.locator('.draft:visible').getByRole('button', { name: 'Sim' }).click();
      await passing(1);
      await to(SAME);
      assert.equal(await p.locator('#delta-row').isVisible(), false);
    });
    await check('outro projeto e outra tarefa começam com o cartão vazio', async () => {
      const task = (created) => p.evaluate((created) => {
        fixture.tasks.items = { 1: { title: 'Vitrine', created, owner: 0, links: [] } };
        receive({ type: 'state', ...structuredClone(fixture) });
      }, created);
      await task(10);
      await first();
      await p.evaluate(() => select(2));
      await open('codex');
      await passing(3);
      assert.equal(await p.locator('#pass-card').isVisible(), false);
      await p.keyboard.press('Escape');
      await task(20);
      await passing(1);
      assert.equal(await p.locator('#pass-card').isVisible(), false);
    });
    await check('sem cartão anterior, o objetivo e o último teste já vêm do que o app sabe', async () => {
      await p.evaluate(() => {
        fixture.tasks.items = { 1: { title: 'Vitrine', created: 10, owner: 0, links: [] } };
        fixture.store.projects[0].runs = [{ kind: 'feature', start: 1, end: null, steps: [], checks: [{ passed: 12, failed: 1, approved: false, at: Date.now() - 300000 }], live: null }];
        receive({ type: 'state', ...structuredClone(fixture) });
      });
      await open('codex');
      await passing(1);
      await p.locator('#result-template').click();
      const got = await values();
      assert.equal(got.goal, 'Vitrine');
      assert.equal(got.evidence, 'Último teste informado há 5 min: 12 passaram · 1 falhou, ajuste pedido. A pasta pode ter mudado depois.');
      assert.deepEqual([got.decision, got.result, got.pending, got.next], ['', '', '', '']);
    });
    await check('teste de mais de um dia não entra sozinho no cartão', async () => {
      await p.evaluate(() => {
        fixture.store.projects[0].runs = [{ kind: 'feature', start: 1, end: null, steps: [], checks: [{ passed: 12, failed: 0, approved: true, at: Date.now() - 90000000 }], live: null }];
        receive({ type: 'state', ...structuredClone(fixture) });
      });
      await open('codex');
      await passing(1);
      await p.locator('#result-template').click();
      assert.equal((await values()).evidence, '');
    });
    await check('o texto do cartão só sai da tela na inserção', async () => {
      await first();
      const leaks = await p.evaluate(() => recorded.filter((m) => m.op !== 'draft_input' && JSON.stringify(m).includes('Filtro')).map((m) => m.op));
      assert.deepEqual(leaks, []);
      assert.deepEqual(await p.evaluate(() => [localStorage.length, sessionStorage.length]), [0, 0]);
    });
    await check('na janela mínima, os botões do repasse continuam à vista', async () => {
      await p.setViewportSize({ width: 800, height: 560 });
      await first();
      await type(2, '\r');
      await p.locator('.draft:visible').getByRole('button', { name: 'Sim' }).click();
      await passing(1);
      await to(SAME);
      // A escolha fica junto do destino, e a nota ocupa a linha inteira do cartão.
      const seen = await p.evaluate(() => {
        const at = (s) => $(s).getBoundingClientRect(),
          row = at('#delta-row');
        return [row.bottom <= at('#pass-card').top, row.top > at('#destination').top, at('#card-note').width > at('#pass-card').width * 0.9];
      });
      assert.deepEqual(seen, [true, true, true]);
      await p.locator('#pass-next').scrollIntoViewIfNeeded();
      const box = await p.locator('#pass-next').boundingBox();
      assert.ok(box && box.y >= 0 && box.y + box.height <= 560, JSON.stringify(box));
      assert.equal(await p.evaluate(() => dialog.scrollWidth <= dialog.clientWidth), true);
      await p.setViewportSize({ width: 1320, height: 830 });
    });
    if (failures.length) {
      console.error(failures.length + ' falhas\n' + failures.map((f) => '- ' + f.slice(0, 420)).join('\n'));
      process.exitCode = 1;
    } else console.log('PASS cartão de continuidade: reaproveita, manda só o que mudou, separa inserido de enviado e fica na memória');
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
