'use strict';
// Equipe com evidência: por que o Órbita sugeriu, em que se apoia e quanto custou cada combinação.
const { chromium } = require('playwright-core'),
  assert = require('node:assert/strict'),
  fs = require('node:fs'),
  path = require('node:path'),
  { pathToFileURL } = require('node:url');
const shots = path.join(__dirname, 'capturas');
(async () => {
  fs.mkdirSync(shots, { recursive: true });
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
      const model = (agent, id, name) => ({ agent, id, name, levels: ['low', 'medium', 'high', 'xhigh'] });
      window.sol = { agent: 'codex', choice: { model: 'gpt-6.2-sol', effort: 'medium' } };
      window.helium = { agent: 'agy', choice: { model: 'gemini-helium', effort: 'medium' } };
      const opus = { model: 'claude-opus-5-6', effort: 'high' };
      window.step = (who, x = {}) => ({ role: 'build', ...who, start: 0, end: 60000, blocked: false, tokens: 41000, ...x });
      const pass = { approved: true, passed: 8, failed: 0, at: 90 };
      window.fail = { approved: false, passed: 7, failed: 1, at: 50 };
      let at = 1760000000000;
      window.job = (who, x = {}, spent = 900000) => {
        at += 9e6;
        const run = { kind: 'feature', start: at, end: at + spent, approved: true, live: null, checks: [pass], steps: [step(who)], ...x };
        if (x.redo) run.checks = [fail, pass];
        return run;
      };
      window.many = (n, make) => Array.from({ length: n }, (_, i) => make(i));
      window.fixture = {
        store: { projects: [{ id: 1, name: 'Loja', path: 'D:\\Exemplo\\Loja', runs: [],
          team: { lead: 'claude', advisor: '', build: 'codex', review: 'claude', stage: 'lead', rounds: 0,
            tuning: { lead: opus, build: sol.choice, review: opus } } }], last: 1, font: 15 },
        agents: [['codex', 'Codex'], ['claude', 'Claude Code'], ['agy', 'Antigravity']].map(([id, name]) => ({ id, name, exe: 'demo.exe' })),
        models: [model('codex', 'gpt-6.3-astra', 'GPT-6.3 Astra'), model('codex', 'gpt-6.2-sol', 'GPT-6.2 Sol'),
          model('claude', 'claude-opus-5-6', 'Opus 5.6'), model('claude', 'claude-sonnet-5-5', 'Sonnet 5.5'),
          model('agy', 'gemini-helium', 'Gemini Helium'), model('agy', 'gemini-4-neon', 'Gemini Neon')],
      };
      window.recorded = [];
      window.ipc = { postMessage(str) {
        const m = JSON.parse(str);
        recorded.push(m);
        if (m.op === 'ready') setTimeout(() => receive({ type: 'state', ...structuredClone(fixture) }), 3);
      } };
    });
    const check = async (name, run, size = { width: 1320, height: 830 }) => {
      try {
        await p.setViewportSize(size);
        await p.goto(pathToFileURL(path.resolve(__dirname, '../web/index.html')).href);
        await p.waitForFunction(() => projects.length === 1);
        await run();
      } catch (e) {
        failures.push(`${name}: ${e.message}`);
      }
    };
    const state = (setup, arg) => p.evaluate(([setup, arg]) => {
      new Function('arg', setup)(arg);
      receive({ type: 'state', ...structuredClone(fixture) });
    }, [setup, arg]);
    const history = (expr) => state(`fixture.store.projects[0].runs = ${expr}`);
    const form = async () => {
      await p.evaluate(() => suggestionSheet());
      await p.fill('#task-text', 'Criar um filtro por período');
    };
    const suggest = async () => { await form(); await p.click('#suggest-preview'); };
    const quotas = () => p.evaluate(() => {
      quotaUpdate('codex', { window: { left: 64 }, week: { left: 41 } });
      quotaUpdate('claude', { window: { left: 82 }, week: { left: 65 } });
      quotaUpdate('agy', { gemini_window: { left: 92 }, gemini_week: { left: 70 } });
    });
    const text = async (sel = 'dialog') => (await p.innerText(sel)).replace(/\s+/g, ' ');
    const kept = () => p.evaluate(() => samePlan(mapState.plan, teamOf()));
    const fits = async (what) => assert.ok(await p.evaluate(() => dialog.scrollWidth <= dialog.clientWidth &&
      [...dialog.querySelectorAll('*')].every((n) => n.getBoundingClientRect().right <= dialog.getBoundingClientRect().right + 1)), what);

    await check('amostra pequena: hipótese, e o perfil atual fica até a pessoa pedir', async () => {
      await history('[...many(4, (i) => job(sol, { redo: !i })), ...many(2, () => job(helium))]');
      await quotas();
      await suggest();
      assert.match(await text('.versus'), /Perfil atual.*GPT-6\.2 Sol · Médio.*4 tarefas.*Sugestão.*Gemini Helium · Médio.*2 tarefas/i);
      assert.match(await text('.versus-note'), /hipótese.*perfil atual/i);
      assert.equal(await kept(), true);
      await p.click('[data-action=use-advice]');
      assert.equal(await p.evaluate(() => mapState.plan.build), 'agy');
      await p.click('[data-action=keep-team]');
      assert.equal(await kept(), true);
      assert.equal(await p.evaluate(() => recorded.filter((m) => m.op === 'team').length), 0);
      await p.click('[data-action=begin-run]');
      assert.equal(await p.evaluate(() => recorded.findLast((m) => m.text === 'assist').plan.build), 'codex');
    });
    await check('com base dos dois lados, diz a diferença e em que se apoia', async () => {
      await history('[...many(4, (i) => job(sol, { redo: i < 3 })), ...many(4, () => job(helium, {}, 500000))]');
      await quotas();
      await suggest();
      assert.match(await text('.versus-note'), /sugestão.*4 de 4.*de primeira.*1 de 4/i);
      assert.doesNotMatch(await text('.versus-note'), /hipótese/i);
      assert.equal(await kept(), true, 'nem com vantagem o perfil muda sozinho');
    });
    await check('empate não vira vantagem', async () => {
      await history('[...many(3, (i) => job(sol, { redo: !i })), ...many(3, () => job(helium))]');
      await quotas();
      await suggest();
      assert.match(await text('.versus-note'), /sem diferença clara/i);
    });
    await check('Ver por quê: filtros na ordem, com o motivo de cada opção de fora', async () => {
      await state('fixture.policy = { 1: { choice: ["codex", "agy"], pending: [], blocked_by: { claude: 1 } } }');
      await p.evaluate(() => {
        quotaUpdate('codex', { window: { left: 64 }, week: { left: 0 } });
      });
      await suggest();
      assert.equal(await p.locator('.why').count(), 0, 'o detalhe não ocupa a tela principal');
      // O perfil atual usa uma IA proibida, então a prévia parte da sugestão e diz por quê.
      assert.equal(await kept(), false);
      assert.match(await text('.versus-note'), /perfil atual não pode.*Não liberada aqui/i);
      await p.click('[data-action=why-advice]');
      const why = await text('.why');
      assert.match(why, /Opus 5\.6.*IAs permitidas.*Não liberada aqui/i);
      assert.match(why, /Astra.*Saldo.*Sem saldo · semana/i);
      assert.match(why, /não consultado/i);
      assert.doesNotMatch(why, /Gemini[^.]{0,40} 0%/);
      await p.click('[data-action=review-advice]');
      assert.equal(await p.locator('.versus').count(), 1);
    });
    await check('sem nenhuma opção, a tela diz o motivo de cada uma', async () => {
      await form();
      for (const id of ['claude', 'agy']) await p.uncheck(`[data-allowed=${id}]`);
      await p.evaluate(() => quotaUpdate('codex', { window: { left: 0 }, week: { left: 50 } }));
      await p.click('#suggest-preview');
      assert.match(await text('#suggest-error'), /Nenhuma opção.*Codex.*Sem saldo · 5 h/i);
    });
    await check('saldo vencido não é zero nem saldo atual', async () => {
      await quotas();
      await p.evaluate(() => { for (const q of quotaStatus.values()) q.time = new Date(Date.now() - 16 * 60000); });
      await p.evaluate(() => suggestionSheet());
      assert.match(await text('#eligible'), /leitura vencida/i);
      assert.doesNotMatch(await text('#eligible'), /%/);
      await p.fill('#task-text', 'Criar um filtro');
      await p.click('#suggest-preview');
      await p.click('[data-action=why-advice]');
      assert.match(await text('.why'), /leitura vencida/i);
    });
    await check('nova leitura refaz a sugestão sem trocar o que a pessoa escolheu', async () => {
      await quotas();
      await suggest();
      await p.click('[data-action=use-advice]');
      await p.evaluate(() => quotaUpdate('agy', { gemini_window: { left: 92 }, gemini_week: { left: 0 } }));
      assert.equal(await p.evaluate(() => mapState.plan.build), 'agy');
      assert.equal(await p.evaluate(() => mapState.advice.plan.build), 'codex');
      assert.ok(await p.locator('[data-action=begin-run]').isDisabled());
    });
    // Tarefas de todo tipo, para a tabela inteira aparecer.
    const mixed = `[
      job(sol, { useful: 'used' }), job(sol, { useful: 'partial', redo: true }),
      job(sol, { useful: 'discarded', steps: [step(sol, { tokens: null })] }),
      job(sol, { steps: [step(sol, { blocked: true, tokens: 5200 }), step(sol, { blocked: true, interrupted: true, tokens: null }), step(sol)] }),
      job(helium, { useful: 'discarded' }), job(helium, { steps: [step(helium, { tokens: 900, evidence: { models: [], partial: true } })] }), job(helium),
      job(sol, { checks: [], approved: false }),
      job(sol, { steps: [step(sol, { evidence: { models: ['gpt-6.2-sol', 'gpt-6-luna'], partial: false } })] }),
    ]`;
    const row = async (name) => (await p.locator('.combos tr', { hasText: name }).first().innerText()).replace(/\s+/g, ' ');
    await check('custo e desperdício por combinação, sem zero inventado', async () => {
      await history(mixed);
      await quotas();
      await suggest();
      await p.click('[data-action=why-advice]');
      assert.match(await row('Aprovadas de primeira'), /3 de 4 3 de 3/);
      assert.match(await row('Aproveitadas por inteiro'), /1 0/);
      assert.match(await row('Aproveitadas em parte'), /1 0/);
      assert.match(await row('Mediana de tokens'), /41\.000.*2 de 4.*41\.000.*2 de 3/);
      assert.match(await row('travadas'), /5\.200.*Nenhuma/);
      assert.match(await row('interrompidas'), /1 · sem medição.*Nenhuma/);
      assert.match(await row('Descartadas'), /1 · sem medição 1 · 41\.000/);
      assert.match(await text('.why'), /1 tarefa sem teste.*não conta como economia/i);
      assert.match(await text('.why'), /1 tarefa em que outro modelo respondeu/i);
    });
    await check('o relatório mostra a mesma tabela', async () => {
      await history(mixed);
      await quotas();
      await suggest();
      await p.click('[data-action=why-advice]');
      const names = ['Aprovadas de primeira', 'Mediana de tempo', 'Mediana de tokens', 'Descartadas'];
      const cells = async () => {
        const out = [];
        for (const n of names) out.push(await row(n));
        return out;
      };
      const a = await cells();
      await p.evaluate(() => { dismiss(); runReport(); });
      await p.click('.run-learn summary');
      assert.deepEqual(await cells(), a);
      await fits('relatório');
    });
    await check('texto de fora não vira página', async () => {
      await state(`fixture.store.projects[0].team.tuning.build = { model: '<img src=x>', effort: '<b>' };
        fixture.store.projects[0].runs = many(3, () => job({ agent: 'codex', choice: { model: '<img src=x>', effort: '<b>' } }))`);
      await suggest();
      assert.equal(await p.locator('dialog img').count(), 0);
      await p.click('[data-action=why-advice]');
      assert.equal(await p.locator('dialog img').count(), 0);
    });
    for (const [name, size] of [['1320x830', { width: 1320, height: 830 }], ['800x560', { width: 800, height: 560 }]])
      await check('cabe em ' + name, async () => {
        await history(mixed);
        await quotas();
        await suggest();
        await fits('sugestão');
        assert.ok(await p.evaluate(() => $('[data-action=begin-run]').getBoundingClientRect().bottom <= innerHeight), 'Iniciar à vista');
        await p.screenshot({ path: path.join(shots, `equipe-${name}.png`) });
        await p.click('[data-action=why-advice]');
        await fits('por quê');
        await p.screenshot({ path: path.join(shots, `equipe-porque-${name}.png`) });
        await p.evaluate(() => (dialog.scrollTop = dialog.scrollHeight));
        await p.screenshot({ path: path.join(shots, `equipe-porque-fim-${name}.png`) });
      }, size);
    if (failures.length) {
      console.error(failures.length + ' falhas\n' + failures.map((f) => '- ' + f.slice(0, 500)).join('\n'));
      process.exitCode = 1;
    } else console.log('PASS equipe com evidência: motivo, comparação, custo e desperdício');
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
