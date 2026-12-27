const { chromium } = require('playwright-core'),
  assert = require('node:assert/strict'),
  path = require('node:path'),
  fs = require('node:fs'),
  { pathToFileURL } = require('node:url');
(async () => {
  const browser = await chromium.launch({
    executablePath: process.env.ProgramFiles + '\\Google\\Chrome\\Application\\chrome.exe',
    headless: true,
  });
  try {
    const p = await browser.newPage({ viewport: { width: 1420, height: 828 } });
    const errors = [],
      remote = [];
    p.on('pageerror', (e) => {
      errors.push(e.message);
      console.error(e.message);
    });
    p.on('request', (r) => {
      if (/^https?:/.test(r.url())) remote.push(r.url());
    });
    p.setDefaultTimeout(2700);
    await p.addInitScript(
      ({ html, md }) => {
        const team = {
          lead: 'claude',
          build: 'codex',
          review: 'claude',
          advisor: '',
          stage: 'lead',
          rounds: 0,
        };
        const projects = ['Estúdio', 'Portal'].map((name, k) => ({
          id: k + 1,
          name,
          path: 'D:\\Exemplo\\' + name,
          team: { ...team },
        }));
        const store = { projects, last: 1, font: 14, width: 302, chats: [] };
        const agents = ['codex', 'claude', 'agy'].map((id, i) => ({
          id,
          name: ['Codex', 'Claude Code', 'Antigravity'][i],
          exe: 'demo.exe',
        }));
        const items = [
          'Principal · Produto',
          'Portal · Integração',
          'btw: filtro por período',
          'btw: testes de busca',
          'Aplicativo · Versão 2',
          'Guia <img>',
          'Entrega anterior',
        ].map((title, i) => ({
          title,
          uuid: 'abc' + i,
          parent: [null, 'abc0', 'abc1', 'abc1', 'abc0', 'abc4', null][i],
          project: [1, 4, 5].includes(i) ? 1 : 2,
          path: projects[[1, 4, 5].includes(i) ? 0 : 1].path,
          at: Date.now() - i * 86400000,
          archived: i === 6,
        }));
        let n = 0,
          files = 0;
        window.recorded = [];
        const levels = ['low', 'medium', 'high', 'xhigh', 'max'];
        const models = [
          ['codex', 'gpt-6.3-astra', 'GPT-6.3 Astra', [...levels, 'ultra']],
          ['codex', 'gpt-6.2-sol', 'GPT-6.2 Sol', [...levels, 'ultra']],
          ['codex', 'gpt-6-luna', 'GPT-6 Luna', levels],
          ['claude', 'claude-sonnet-5-5', 'Sonnet 5.5', levels],
          ['claude', 'claude-opus-5-6', 'Opus 5.6', levels],
          ['agy', 'gemini-4-neon', 'Gemini Neon', levels.slice(0, 4)],
          ['agy', 'gemini-helium', 'Gemini Helium', levels.slice(0, 4)],
          ['agy', 'gemini-4-carbon', 'Gemini Carbon', levels.slice(0, 3)],
          ['agy', 'gemini-pro-orchestrator-neon', 'Orchestrator Neon', []],
        ].map(([agent, id, name, levels]) => ({ agent, id, name, levels }));
        window.setRecoveryFixture = (pr) => {
          projects[pr.id - 1] = structuredClone(pr);
        };
        const state = () =>
          receive({ type: 'state', agents, store: structuredClone(store), models });
        window.ipc = {
          postMessage(str) {
            const m = JSON.parse(str);
            window.recorded.push(m);
            const { id, text, op } = m;
            setTimeout(() => {
              if (op === 'ready') state();
              if (op === 'claude_excerpt')
                receive({
                  type: 'excerpt',
                  request: m.request,
                  id,
                  excerpt:
                    'Pedido recente — Melhorar os filtros do portal. contato@exemplo.com\nResposta anterior — O filtro já aceita datas. Falta testar a virada do mês.',
                });
              if (op === 'count_tokens')
                receive({
                  type: 'counted',
                  id,
                  request: m.request,
                  ticket: m.request,
                  counts:
                    projects[id - 1].runs.at(-1).steps.length === 1
                      ? { input: 4550, output: 480, cached: 3200 }
                      : null,
                });
              if (op === 'claude_refresh') {
                receive({ type: 'claude_loading' });
                store.chats[1].archived = !store.chats[1].archived;
                state();
                receive({ type: 'claude_refreshed', changed: 1, found: store.chats.length });
              }
              if (op === 'claude_scan') {
                receive({ type: 'claude_loading' });
                receive({
                  type: 'claude_preview',
                  scan: { root: 'D:\\Exemplo', items, unavailable: 1 },
                });
              }
              if (op === 'claude_import') {
                store.chats = m.indices.map((n) => items[n]);
                store.library = store.chats.map((c) => ({ id: c.uuid, parent: c.parent || '' }));
                state();
              }
              if (op === 'library') {
                if (m.action === 'archive' || m.action === 'unarchive')
                  for (const item of store.library)
                    if (m.value.includes(item.id)) item.archived_here = m.action === 'archive';
                const n = store.library.find((n) => n.id === text);
                if (m.action === 'sort') {
                  if (n) n.sort = m.value === 'az';
                  else store.sort_chats = m.value === 'az';
                }
                if (m.action === 'fold') n.collapsed = !n.collapsed;
                if (m.action === 'reveal' || m.action === 'expand' || m.action === 'collapse')
                  for (const item of store.library) item.collapsed = m.action === 'collapse';
                if (m.action === 'create')
                  store.library.unshift({ id: 'g-1', parent: text, alias: m.value });
                if (m.action === 'rename') n.alias = m.value;
                if (m.action === 'pin') n.pin = !n.pin;
                if (m.action === 'move') n.parent = m.value;
                if (m.action === 'collect')
                  for (const item of store.library)
                    if (m.value.includes(item.id) && !m.value.includes(item.parent))
                      item.parent = text;
                if (m.action === 'ungroup') {
                  store.library = store.library.filter((n) => n.id !== text);
                  for (const item of store.library)
                    if (item.parent === text) item.parent = n.parent;
                }
                state();
              }
              if (op === 'select') {
                store.last = id;
                state();
              }
              if (op === 'team') {
                const t = projects[id - 1].team;
                const pr = projects[id - 1];
                const currentRun = pr.runs?.at(-1);
                if (text === 'assist') {
                  Object.assign(t, m.plan, { stage: m.plan.lead ? 'lead' : 'build', rounds: 0 });
                  pr.runs = [
                    {
                      kind: m.kind,
                      start: Date.now() - 185000,
                      end: null,
                      steps: [],
                      checks: [],
                      live: null,
                    },
                  ];
                  state();
                  return;
                }
                if (text === 'attach') {
                  currentRun.live = Date.now() - 34000;
                  state();
                  return;
                }
                if (['record', 'blocked', 'interrupt'].includes(text)) {
                  currentRun.steps.push({
                    role: t.stage,
                    agent: t[t.stage],
                    choice: t.tuning[t.stage],
                    tokens: m.tokens ?? null,
                    measured: m.ticket ? { input: 4550, output: 480, cached: 3200 } : null,
                    blocked: text !== 'record',
                    interrupted: text === 'interrupt',
                    start: currentRun.live,
                    end: Date.now(),
                  });
                  currentRun.live = null;
                  if (text === 'record')
                    t.stage = {
                      lead: t.advisor ? 'advisor' : 'build',
                      advisor: 'build',
                      build: t.review ? 'review' : 'decision',
                      review: 'decision',
                    }[t.stage];
                  state();
                  return;
                }
                if (text === 'verdict') {
                  currentRun.checks.push({
                    approved: m.approved,
                    passed: m.passed,
                    failed: m.failed,
                  });
                  if (m.approved) {
                    currentRun.end = Date.now();
                    currentRun.approved = true;
                    t.stage = 'done';
                  } else {
                    t.stage = 'build';
                    t.rounds++;
                  }
                  state();
                  return;
                }
                if (text === 'clear-runs') {
                  pr.runs = [];
                  state();
                  return;
                }
                if (text === 'configure') {
                  if (!m.plan.lead && t.stage === 'lead') t.stage = 'build';
                  else if (m.plan.lead && !t.lead && t.stage === 'build' && !t.rounds)
                    t.stage = 'lead';
                  Object.assign(t, m.plan);
                  if (m.favorite) store.favorite = m.plan;
                } else if (text === 'advance')
                  t.stage = {
                    lead: t.advisor ? 'advisor' : 'build',
                    advisor: 'build',
                    build: t.review ? 'review' : 'decision',
                    review: 'decision',
                  }[t.stage];
                else if (text === 'adjust') {
                  t.rounds++;
                  t.stage = 'build';
                } else if (text === 'approve') t.stage = 'done';
                else t[text] = m.agent;
                state();
              }
              if (op === 'draft_input')
                receive({ type: 'draft_queued', sid: id, request: m.request });
              if (op === 'start') {
                const sid = ++n;
                receive({
                  type: 'started',
                  handoff: m.handoff,
                  sid,
                  id,
                  agent: text,
                  edit: m.edit,
                  label: items.find((c) => c.uuid === m.resume)?.title,
                  original: m.resume,
                  role: m.role,
                  requested: m.role ? projects[id - 1].team.tuning?.[m.role] : null,
                });
                const out = [
                  'Revisar as entregas da semana.',
                  'Conferir filtros e preparar testes.',
                  'Avaliar documentação.',
                  'Revisar integração com a busca.',
                  'Conferir tabela de resultados.',
                  'Preparar proposta de melhoria.',
                ][(sid - 1) % 6];
                terminalBytes(
                  sid,
                  new TextEncoder().encode(
                    '\x1b[38;5;80m❯\x1b[0m ' +
                      out +
                      '\r\n\r\n\x1b[90m  Sessão de demonstração · dados fictícios\x1b[0m\r\n\r\n' +
                      [
                        '  Revisão inicial\r\n  • 3 entregas em revisão\r\n  • 5 itens na fila',
                        '  Testes de filtros\r\n  ✓ 6 casos verificados',
                        '  Guia do usuário\r\n  2 seções revisadas',
                        '  Busca\r\n  4 integrações revisadas',
                        '  Tabela\r\n  3 indicadores atualizados',
                        '  Proposta pronta para revisão',
                      ][(sid - 1) % 6] +
                      '\r\n',
                  ),
                );
              }
              if (op === 'report_open') {
                files++;
                receive({
                  type: 'report',
                  project: id,
                  token: files,
                  file:
                    files === 1
                      ? {
                          name: 'Entregas.html',
                          ext: 'html',
                          text:
                            html +
                            '<script>window.top.evil=1</script><img src="https://invalid.test/a"><iframe src="https://invalid.test/b"></iframe><meta http-equiv="refresh" content="0;url=https://invalid.test">',
                        }
                      : { name: 'Relatório.md', ext: 'md', text: md },
                });
              }
              const meterOutput = (s) =>
                receive({ type: 'meter', id, bytes: Array.from(new TextEncoder().encode(s)) });
              if (op === 'quota_choose')
                meterOutput(
                  '\x1b[2J\x1b[HTrust this folder?\r\nC:\\Demo\\Cotas-Claude\r\n  No, exit\r\n> Yes, I trust this folder',
                );
              if (op === 'quota_enter') {
                meterOutput(
                  '\x1b[2J\x1b[H Current session\r\n █████ 13% used\r\n Resets 2pm (Local)\r\n Current week (all models)\r\n ▒▒▒ 28% ',
                );
                meterOutput('used\r\n Resets Dec 25 2pm (Local)\r\n Extra usage\r\n 82% used\r\n');
              }
              if (op === 'quota') {
                if (text === 'claude') {
                  receive({ type: 'meter_dir', id, path: 'C:\\Demo\\Cotas-Claude' });
                  meterOutput(
                    'Trust this folder?\r\nC:\\Demo\\Cotas-Claude\r\n> No, exit\r\n  Yes, I trust this folder',
                  );
                } else if (text === 'codex') {
                  if (window.failCodex)
                    receive({ type: 'quota', agent: text, error: 'Sem conexão' });
                  else
                    receive({
                      type: 'quota',
                      agent: text,
                      data: {
                        window: { left: 85, reset: Date.now() + 1800000 },
                        week: { left: 16, reset: Date.now() + 86400000 },
                      },
                    });
                } else if (text === 'agy')
                  receive({
                    type: 'quota',
                    agent: text,
                    data: {
                      gemini_week: { left: 72, reset: Date.now() + 86400000 },
                      gemini_window: { left: 93, reset: Date.now() + 1800000 },
                      other_week: { left: 87 },
                      other_window: { left: 100 },
                    },
                  });
              }
            }, 8);
          },
        };
      },
      {
        html: fs.readFileSync(path.resolve(__dirname, '../Exemplos/Painel.html'), 'utf8'),
        md: fs.readFileSync(path.resolve(__dirname, '../Exemplos/Relatorio.md'), 'utf8'),
      },
    );
    const csp = fs
      .readFileSync(path.resolve(__dirname, '../src/main.rs'), 'utf8')
      .match(/"Content-Security-Policy","([^"]+)"/)[1];
    await p.route('http://orbita.localhost/**', async (route) => {
      const name = new URL(route.request().url()).pathname.slice(1) || 'index.html';
      if (!/^[a-zA-Z0-9.-]+$/.test(name)) return route.abort();
      return route.fulfill({
        path: path.resolve(__dirname, '../web', name),
        headers: { 'Content-Security-Policy': csp },
      });
    });
    await p.goto('http://orbita.localhost/');
    const click = async (s) => {
      await p.locator(s).first().click();
      await p.waitForTimeout(90);
    };
    const snap = async (name) => {
      await p.waitForTimeout(100);
      await p.screenshot({ path: path.resolve(__dirname, 'capturas', name + '.png') });
    };
    const esc = () => p.keyboard.press('Escape');
    await click('#library');
    await click('#mark');
    await snap('conversas');
    assert.equal(await p.locator('#preview-tree input:checked').count(), 6);
    await click('#link');
    assert.equal(await p.locator('.chatline').count(), 6);
    assert.equal(await p.locator('nav img').count(), 0);
    const chatMenuFor = async (i) =>
      p.locator('nav [data-action=chat][data-id="' + i + '"]').click({ button: 'right' });
    await chatMenuFor(2);
    await click('[data-organize=batch]');
    await snap('arquivar');
    await click('#archive-confirm');
    assert.equal(await p.locator('.chatline').count(), 4);
    await click('nav [data-action=toggle-archived]');
    for (const i of [2, 3]) {
      await chatMenuFor(i);
      await click('[data-organize=archive]');
    }
    assert.equal(await p.locator('.chatline').count(), 6);
    await p.evaluate(() => {
      showArchived = false;
      sidebar();
    });
    await chatMenuFor(0);
    await click('[data-organize=handoff]');
    assert.ok((await p.inputValue('#handoff-text')).includes('[email removido]'));
    await click('#handoff-quota');
    await click('[name=next-agent][value=agy]');
    await p.waitForFunction(() => !quotaStatus.get('agy')?.loading);
    assert.match(await p.innerText('#eligible'), /Saldo desconhecido/);
    await snap('continuar');
    await click('#handoff-team');
    assert.equal(await p.locator('[data-allowed=claude]').isChecked(), false);
    assert.ok((await p.inputValue('#task-text')).includes('virada'));
    await click('#suggest-preview');
    assert.ok(await p.evaluate(() => teamRoles.every((r) => mapState.plan[r] !== 'claude')));
    await esc();
    assert.ok(
      await p.evaluate(() =>
        recorded.every(
          (m) =>
            !['input', 'draft_input', 'start'].includes(m.op) &&
            !JSON.stringify(m).includes('virada'),
        ),
      ),
    );
    await p.evaluate(() => {
      quotaStatus.clear();
      select(1);
    });
    await p.waitForTimeout(90);
    await p.locator('nav [data-action=chat][data-id="5"]').click({ button: 'right' });
    await click('[data-organize=name]');
    await p.fill('dialog input', 'Guia de instalação');
    await click('dialog button[type=submit]');
    const renameChat = async (i, name) => {
      await p.locator('nav [data-action=chat][data-id="' + i + '"]').click({ button: 'right' });
      await click('[data-organize=name]');
      await p.fill('dialog input', name);
      await click('dialog button[type=submit]');
    };
    await renameChat(2, 'Work 10 · Filtros');
    await renameChat(3, 'Work 2 · Testes');
    await renameChat(1, 'Work · Coordenação');
    await renameChat(4, 'Painel 7 · Aplicativo');
    const orderBranch = async () => {
      await p.locator('nav [data-action=chat][data-id="0"]').click({ button: 'right' });
      await click('[data-organize=sort]');
    };
    const chatIds = () =>
      p.locator('nav [data-action=chat]').evaluateAll((a) => a.map((b) => Number(b.dataset.id)));
    await orderBranch();
    assert.deepEqual(await chatIds(), [0, 4, 5, 1, 3, 2]);
    await snap('ordenar');
    await click('#sync-chats');
    assert.equal(await p.locator('nav [data-action=chat][data-id="1"]').count(), 0);
    assert.equal(await p.locator('nav [data-action=chat][data-id="2"]').count(), 1);
    await snap('arquivo');
    await click('nav [data-action=toggle-archived]');
    assert.deepEqual(await chatIds(), [0, 4, 5, 1, 3, 2]);
    await click('#sync-chats');
    assert.deepEqual(await chatIds(), [0, 4, 5, 1, 3, 2]);
    await orderBranch();
    assert.deepEqual(await chatIds(), [0, 1, 2, 3, 4, 5]);
    await click('#new-chat-group');
    await p.fill('dialog input', 'Equipe');
    await click('dialog button[type=submit]');
    const firstChat = '[data-action=chat][data-id="0"]';
    const chatGroup = '.chat-group .sub';
    const drag = async (from, to, y) => {
      await p.locator(from).dragTo(p.locator(to), y ? { targetPosition: { x: 50, y } } : {});
      await p.waitForTimeout(130);
    };
    await drag(firstChat, chatGroup);
    assert.equal(await p.locator('.chat-group + .nested .chatline').count(), 6);
    await drag('[data-action=chat][data-id="2"]', '[data-action=chat][data-id="3"]', 29);
    assert.equal(
      await p.evaluate(() => recorded.filter((m) => m.op === 'library').at(-1).action),
      'after',
    );
    await p.locator(firstChat).click({ button: 'right' });
    await click('button[data-organize=name]');
    await p.fill('dialog input', 'Produto · Principal');
    await click('dialog button[type=submit]');
    assert.match(await p.locator(firstChat).innerText(), /Principal/);
    await p.locator(firstChat).click({ button: 'right' });
    await click('button[data-organize=pin]');
    assert.equal(await p.locator('nav .fixed-chat').count(), 1);
    await snap('organizar');
    await p.locator(firstChat).click({ button: 'right' });
    await click('button[data-organize=move]');
    assert.equal(await p.locator('[data-dest]').count(), 2);
    await click('[data-dest="0"]');
    await p.locator(chatGroup).click({ button: 'right' });
    await click('[data-organize=remove]');
    await click('#confirm-unlink');
    assert.equal(await p.locator('.chatline').count(), 6);
    await click('#new-chat-group');
    await p.fill('dialog input', 'Entregas');
    await click('dialog button[type=submit]');
    await p.locator(chatGroup).click({ button: 'right' });
    await click('button[data-organize=collect]');
    await p.fill('#batch-filter', 'Work');
    await click('#batch-mark');
    assert.equal(await p.locator('#preview-tree input:checked').count(), 3);
    await snap('lote');
    await click('#batch-go');
    assert.equal(await p.locator('.chat-group + .nested .chatline').count(), 3);
    await drag('nav [data-action=chat][data-id="1"]', firstChat);
    await p.locator(chatGroup).click({ button: 'right' });
    await click('[data-organize=remove]');
    await click('#confirm-unlink');
    await click('[data-action=fold]');
    assert.equal(await p.locator('.chatline').count(), 1);
    await p.keyboard.press('Control+k');
    await p.fill('#finder input', 'filtros');
    assert.equal(await p.locator('.chatline').count(), 3);
    await click('nav [data-action=chat][data-id="2"]');
    await click('#resume-chat');
    assert.equal(await p.evaluate(() => recorded.find((m) => m.op === 'start').resume), 'abc2');
    await click('header [data-action=report]');
    const frame = p.frameLocator('#pages iframe').first();
    await frame.locator('h1').waitFor();
    await snap('relatorio');
    await frame.getByText('Tarefas', { exact: true }).click();
    await frame.locator('table').waitFor();
    assert.equal(await frame.locator('img,script,iframe,meta[http-equiv=refresh]').count(), 1);
    assert.equal(await frame.locator('img[src]').count(), 0);
    await click('[data-action=add-file]');
    await p.frameLocator('#pages iframe').last().locator('table').waitFor();
    await click('[data-action=expand-file]');
    assert.equal(await p.locator('#desk:visible').count(), 0);
    await click('[data-action=close-file]');
    await click('[data-action=close-file]');
    await click('header [data-action=team]');
    await snap('mapa');
    await click('[data-preset=balanced]');
    await snap('equilibrada');
    assert.equal(await p.locator('.node').count(), 3);
    await click('.node[data-role=build]');
    assert.equal(await p.inputValue('#model-choice'), 'gemini-helium');
    await p.selectOption('#effort-choice', 'high');
    await p.selectOption('#model-choice', 'gemini-4-carbon');
    assert.equal(await p.locator('#effort-choice option').count(), 3);
    await p.selectOption('#model-choice', 'gemini-pro-orchestrator-neon');
    assert.ok(await p.locator('#effort-choice').isDisabled());
    await p.selectOption('#model-choice', 'gemini-helium');
    await click('[data-action=map-quota]');
    await esc();
    assert.equal(await p.inputValue('#effort-choice'), 'medium');
    await snap('modelo');
    await click('#save-favorite');
    await click('[data-action=save-plan]');
    assert.equal(await p.locator('[data-preset=favorite]').count(), 1);
    await click('[data-preset=direct]');
    assert.equal(await p.locator('.node').count(), 1);
    await click('[data-action=map-steps]');
    await click('input[data-stage=review]');
    assert.equal(await p.locator('.node').count(), 2);
    await click('dialog [data-action=team]');
    assert.equal(await p.locator('.node').count(), 3);
    await click('button[data-role=advisor]');
    await click('[data-action=assign][data-agent=agy]');
    assert.equal(await p.inputValue('#model-choice'), '');
    await p.selectOption('#model-choice', 'gemini-4-neon');
    await click('[data-action=save-plan]');
    assert.equal(await p.locator('.node').count(), 4);
    await snap('equipe');
    assert.equal(await p.evaluate(() => recorded.filter((m) => m.op === 'start').length), 1);
    await click('[data-step=advance]');
    await click('[data-step=advance]');
    await snap('mapa2');
    await click('[data-step=advance]');
    await click('[data-step=advance]');
    await click('[data-step=adjust]');
    assert.equal(await p.locator('.node.now b').innerText(), 'Executor');
    await esc();
    await click('.top .pass');
    await click('#result-template');
    assert.ok(await p.locator('#pass-next').isDisabled());
    await p.fill('#card-goal', 'Revisar a busca por período.');
    await p.fill('#card-result', 'x'.repeat(1801));
    assert.ok(await p.locator('#pass-next').isDisabled());
    await p.fill('#card-result', 'Filtro implementado. senha=REMOVER');
    assert.ok(!(await p.inputValue('#summary')).includes('REMOVER'));
    await p.fill('#card-result', 'Filtro implementado no relatório.');
    await p.fill('#card-evidence', '8 testes passaram. Falta a virada do mês.');
    await p.fill('#card-next', 'Conferir o primeiro dia do mês.');
    const preview = await p.inputValue('#summary');
    assert.match(preview, /Objetivo.*Resultado.*Testes.*Próximo passo/);
    assert.ok(await p.locator('#pass-next').isEnabled());
    await snap('cartao');
    await click('#result-template');
    assert.equal(await p.inputValue('#summary'), preview);
    await click('#result-template');
    assert.equal(await p.inputValue('#summary'), preview);
    await click('#result-template');
    await p.fill('#summary', 'Checar filtros\nsenha=REMOVER email@example.com');
    await snap('transferir');
    await click('#pass-next');
    assert(
      !(await p.evaluate(() => recorded.some((x) => ['input', 'draft_input'].includes(x.op)))),
    );
    const ackChecks = await p.evaluate(() => {
      const t = active();
      const original = t.draft;
      const { text, source } = original;
      original.request = 707;
      for (const [sid, request] of [
        [t.sid - 1, 707],
        [t.sid, 706],
      ]) {
        receive({ type: 'draft_queued', sid, request });
        receive({ type: 'draft_failed', sid, request, text: 'Ignorar' });
      }
      const pending = t.draft === original && original.request === 707;
      receive({ type: 'draft_failed', sid: t.sid, request: 707, text: 'Falha simulada' });
      const retry = t.draft === original && !original.request && original.text === text;
      original.request = 708;
      receive({ type: 'draft_queued', sid: t.sid, request: 707 });
      const late = t.draft === original && original.request === 708;
      receive({ type: 'draft_queued', sid: t.sid, request: 708 });
      const done = !t.draft && /Inserido, sem enviar/.test(t.pane.querySelector('.draft').innerText);
      stageDraft(t, text, source);
      return [pending, retry, late, done];
    });
    assert.deepEqual(ackChecks, [true, true, true, true]);
    await click('.draft [data-action=draft]');
    assert.match(await p.locator('dialog .chat-path').innerText(), /#2 .*Revisão/);
    await p.fill('#summary', 'checar\nsegredo@exemplo.com');
    assert.ok(await p.isDisabled('#insert'));
    assert.ok(!(await p.isChecked('#draft-ready')));
    await p.check('#draft-ready');
    await click('dialog [data-action=dismiss]');
    await click('.draft [data-action=draft]');
    assert.equal(await p.inputValue('#summary'), 'checar\nsegredo@exemplo.com');
    assert.ok(!(await p.isChecked('#draft-ready')));
    assert.ok(await p.isDisabled('#insert'));
    await p.evaluate(() => {
      const field = $('#summary');
      field.value = 'Mensagem limpa';
      $('#insert').onclick();
      field.value = active().draft.text;
    });
    assert.equal(await p.evaluate(() => recorded.filter((m) => m.op === 'draft_input').length), 0);
    assert.equal(await p.inputValue('#summary'), 'checar\nsegredo@exemplo.com');
    await p.check('#draft-ready');
    await click('#insert');
    assert.equal(await p.evaluate(() => recorded.filter((x) => x.op === 'draft_input').length), 0);
    assert.ok(!(await p.inputValue('#summary')).includes('@'));
    await click('#insert');
    const ins = await p.evaluate(() =>
      recorded.filter((x) => ['input', 'draft_input'].includes(x.op)),
    );
    assert.equal(ins.length, 1);
    assert.equal(ins[0].id, 2);
    assert.equal(ins[0].op, 'draft_input');
    assert.equal(ins[0].ready, true);
    assert.equal(ins[0].edit, false);
    assert.ok(await p.evaluate(() => !sessions.get(2).draft));
    assert(!/[\r\n]|REMOVER|@/.test(ins[0].text));
    await click('header [data-action=team]');
    await click('[data-action=launch-dialog]');
    assert.match(await p.locator('.launch-choice').innerText(), /Gemini Helium/);
    await click('[data-action=open-role]');
    assert.equal(
      await p.evaluate(() => recorded.filter((m) => m.op === 'start').at(-1).role),
      'build',
    );
    assert.equal(
      await p.evaluate(() => recorded.filter((m) => m.op === 'start').at(-1).edit),
      false,
    );
    assert.equal(await p.evaluate(() => recorded.filter((m) => m.op === 'draft_input').length), 1);
    await click('.pane .top:has(.asked-model) .pass');
    assert.match(await p.locator('#destination option:checked').innerText(), /Revisor.*Opus/);
    await p.fill(
      '#summary',
      'Resultado — Filtro por período implementado.\nTeste e evidência — 8 testes passaram.\nPendência — Validar o primeiro dia do mês.',
    );
    await snap('repasse');
    await esc();
    await click('header [data-action=team]');
    assert.equal(await p.locator('[data-action=bind]').count(), 1);
    await click('.node[data-role=build]');
    await p.selectOption('#effort-choice', 'xhigh');
    await click('[data-action=save-plan]');
    assert.equal(await p.locator('[data-action=bind]').count(), 0);
    await esc();
    await click('#library');
    await click('[data-action=select][data-id="1"]');
    await click('#intro [data-agent=claude]');
    for (const a of ['codex', 'agy']) {
      await click('[data-action=new]');
      await click('dialog [data-agent=' + a + ']');
    }
    await click('header [data-action=grid]');
    await click('#apply-grid');
    assert.equal(await p.locator('.pane:visible').count(), 6);
    assert.equal(await p.locator('.activity:visible').count(), 6);
    await snap('paralelo');
    const fullGrid = await p.evaluate(() => {
      const before = grid;
      grid = grid.slice(0, 3);
      gridFocus = grid[0];
      draw();
      return before;
    });
    const panes = p.locator('.pane:visible .term');
    assert.equal(await panes.count(), 3);
    const baseline = await p.evaluate(() => recorded.filter((x) => x.op === 'input').length);
    const expected = [];
    for (let i = 0; i < 10; i++) {
      const pane = panes.nth((i * 2) % 3);
      const sid = Number(await pane.getAttribute('data-sid'));
      await pane.locator('.xterm-screen').click();
      assert.ok((await p.innerText('#grid-target')).startsWith('#' + sid + ' ·'));
      await p.keyboard.press(String(i));
      expected.push([sid, String(i)]);
    }
    await p.waitForTimeout(100);
    assert.deepEqual(
      await p.evaluate(
        (n) =>
          recorded
            .filter((x) => x.op === 'input')
            .slice(n)
            .map((x) => [x.id, x.text]),
        baseline,
      ),
      expected,
    );
    await snap('foco');
    await p.evaluate((ids) => {
      grid = ids;
      gridFocus = ids[0];
      draw();
    }, fullGrid);
    await click('.pane:visible .zoom');
    assert.equal(await p.locator('.pane:visible').count(), 1);
    await click('[data-action=quota]');
    await snap('contas');
    assert.deepEqual(
      await p.evaluate(() => recorded.filter((m) => m.op === 'quota').map((m) => m.text)),
      ['codex', 'agy'],
    );
    await click('[data-action=fetch-quota]');
    assert.equal(await p.locator('progress').count(), 6);
    assert.deepEqual(
      await p.evaluate(() => recorded.filter((m) => m.op === 'quota').map((m) => m.text)),
      ['codex', 'agy', 'codex', 'claude', 'agy'],
    );
    assert.equal(await p.evaluate(() => recorded.some((m) => m.op === 'quota_enter')), false);
    await click('[data-action=show-meter]');
    await snap('confirmacao');
    assert.equal(await p.locator('[data-action=trust-meter]').count(), 0);
    await click('[data-action=choose-meter]');
    assert.equal(await p.evaluate(() => recorded.filter((x) => x.op === 'quota_enter').length), 0);
    assert.equal(
      await p.evaluate(() =>
        trustChoice(
          'Trust this folder?\nC:\\Other\\Cotas-Claude\n  No, exit\n> Yes, I trust this folder',
          'C:\\Demo\\Cotas-Claude',
        ),
      ),
      '',
    );
    await snap('confirmar-pasta');
    await click('[data-action=trust-meter]');
    await p.waitForTimeout(700);
    assert.equal(await p.locator('progress').count(), 8);
    assert.deepEqual(
      await p
        .locator('section[data-provider=claude] progress')
        .evaluateAll((a) => a.map((i) => i.value)),
      [87, 72],
    );
    assert.equal(await p.evaluate(() => recorded.filter((m) => m.op === 'quota_enter').length), 1);
    assert.ok(await p.evaluate(() => recorded.some((m) => m.op === 'quota_stop')));
    await snap('cotas');
    await p.evaluate(() => (window.failCodex = true));
    await click('button[data-provider=codex]');
    assert.equal(await p.locator('progress').count(), 6);
    assert.match(await p.locator('section[data-provider=codex]').innerText(), /Sem conexão/);
    assert.deepEqual(
      await p.evaluate(() =>
        claudeRows(
          'Current session\n 0% left\nCurrent week (Sonnet only)\n 42% used\nExtra usage\n 87% used',
        ),
      ),
      { window: { left: 0 }, sonnet: { left: 58 } },
    );
    assert.equal(
      await p.evaluate(() =>
        claudeRows(
          'Current session\n -8% used\n Current week\n 102% used\n Membership\n 1000% left',
        ),
      ),
      null,
    );
    await click('button[data-provider=claude]');
    await esc();
    await p.waitForTimeout(80);
    assert.ok(
      await p.evaluate(() => !meter && recorded.filter((m) => m.op === 'quota_stop').length === 2),
    );
    await click('[data-action=quota]');
    await p.evaluate(() => receive({ type: 'meter', id: 1, bytes: [47, 54] }));
    assert.equal(await p.locator('progress').count(), 4);
    await p.evaluate(
      () =>
        new Promise((resolve) =>
          active().term.write(
            '\x1b[2J\x1b[HCurrent session\r\n 30% used\r\nCurrent week (all models)\r\n 5% left',
            resolve,
          ),
        ),
    );
    await click('[data-action=capture-meter]');
    assert.deepEqual(
      await p
        .locator('section[data-provider=claude] progress')
        .evaluateAll((a) => a.map((i) => i.value)),
      [70, 5],
    );
    assert.equal(
      await p.evaluate(
        () => recorded.filter((m) => m.op === 'quota' && m.text === 'claude').length,
      ),
      2,
    );
    await p.setViewportSize({ width: 806, height: 570 });
    assert.equal(
      await p.evaluate(
        () => dialog.scrollWidth > dialog.clientWidth || dialog.clientHeight > innerHeight,
      ),
      false,
    );
    await esc();
    await p.setViewportSize({ width: 806, height: 570 });
    await snap('menor');
    await click('header [data-action=team]');
    await snap('menor-mapa');
    await click('[data-preset=favorite]');
    await click('.node[data-role=lead]');
    await snap('menor-modelo');
    assert.ok(
      await p.evaluate(
        () =>
          dialog.scrollWidth <= dialog.clientWidth &&
          document.querySelector('[data-action=save-plan]').getBoundingClientRect().bottom <=
            innerHeight,
      ),
    );
    await click('dialog [data-action=team]');
    assert.equal(
      await p.evaluate(
        () =>
          document.querySelector('header').scrollWidth >
          document.querySelector('header').clientWidth,
      ),
      false,
    );
    await esc();
    await p.evaluate(() => tab(4));
    await click('header [data-action=new]');
    await click('dialog [data-action=codex-history]');
    assert.ok(
      await p.evaluate(() => {
        const x = recorded.filter((m) => m.op === 'start').at(-1);
        return x.picker && !x.edit && x.text === 'codex';
      }),
    );
    await p.evaluate(() => tab(3));
    await click('.pane .top .pass[data-id="3"]');
    await p.fill('#summary', 'Teste de repasse');
    await click('#pass-next');
    assert.deepEqual(
      await p.evaluate(() => [
        active().role,
        active().requested?.model,
        active().draft?.text,
        active().edit,
        recorded.filter((m) => m.op === 'draft_input').length,
      ]),
      ['review', 'claude-opus-5-6', 'Teste de repasse', false, 1],
    );
    await p.evaluate(() => tab(3));
    await click('.pane .top .pass[data-id="3"]');
    assert.equal(await p.inputValue('#destination'), '');
    await p.fill('#summary', 'Outro teste');
    assert.ok(await p.locator('#pass-next').isDisabled());
    await esc();
    assert.deepEqual(
      remote.filter((s) => !s.startsWith('http://orbita.localhost/')),
      [],
    );
    await p.evaluate(() => {
      for (const t of [...sessions.values()]) removeSession(t.sid);
    });
    await p.setViewportSize({ width: 1340, height: 810 });
    await click('header [data-action=team]');
    await click('[data-action=suggest]');
    const request = 'Criar um filtro por período no painel e testar os limites do mês.';
    await p.fill('#task-text', request);
    await click('[data-action=suggest-quota]');
    await p.evaluate(() => {
      quotaUpdate('claude', { window: { left: 82 }, week: { left: 65 } });
      quotaUpdate('codex', { window: { left: 40 }, week: { left: 9 } });
    });
    await esc();
    assert.equal(await p.inputValue('#task-text'), request);
    await snap('sugerir');
    await click('#suggest-preview');
    assert.equal(await p.evaluate(() => mapState.advice.kind), 'feature');
    // O perfil atual fica até a pessoa pedir a sugestão.
    assert.equal(await p.evaluate(() => samePlan(mapState.plan, teamOf())), true);
    await click('[data-action=use-advice]');
    assert.equal(await p.evaluate(() => mapState.plan.build), 'agy');
    await snap('previa');
    await click('.node[data-role=build]');
    await p.selectOption('#effort-choice', 'high');
    await click('[data-action=review-advice]');
    await p.setViewportSize({ width: 806, height: 570 });
    assert.ok(
      await p.evaluate(
        () =>
          dialog.scrollWidth <= dialog.clientWidth &&
          document.querySelector('[data-action=begin-run]').getBoundingClientRect().bottom <=
            innerHeight,
      ),
    );
    await snap('compacta');
    await click('[data-action=begin-run]');
    assert.equal(await p.evaluate(() => teamOf().tuning.build.effort), 'high');
    assert.equal(await p.evaluate(() => sessions.size), 0);
    await p.setViewportSize({ width: 1340, height: 810 });
    await snap('assistida');
    const launch = async () => {
      await click('dialog [data-action=launch-dialog]');
      await click('[data-action=open-role]');
      await p.waitForFunction(() => currentRun()?.live);
    };
    const recordStep = async (tokens) => {
      await click('header [data-action=team]');
      await click('[data-action=measure]');
      if (tokens === 'auto') {
        assert.equal(await p.inputValue('#run-tokens'), '5030');
        await click('#read-again');
        assert.equal(await p.inputValue('#run-tokens'), '5030');
        await snap('consumo');
      } else if (tokens) await p.fill('#run-tokens', tokens);
      await click('#run-next');
    };
    await launch();
    assert.ok(await p.evaluate((s) => active().draft.text.includes(s), request));
    assert.ok(await p.evaluate((s) => !JSON.stringify(recorded).includes(s), request));
    await recordStep('1310');
    await launch();
    await recordStep('auto');
    await click('[data-action=bind]');
    await recordStep(null);
    await click('[data-action=test-check]');
    await p.fill('#run-passed', '7');
    await p.fill('#run-failed', '1');
    assert.ok(await p.locator('#run-approve').isDisabled());
    await snap('falha');
    await click('#run-adjust');
    assert.equal(await p.evaluate(() => teamOf().stage), 'build');
    await click('[data-action=bind]');
    await recordStep('870');
    await click('[data-action=bind]');
    await recordStep('240');
    await click('[data-action=test-check]');
    await p.fill('#run-passed', '8');
    await p.fill('#run-failed', '0');
    assert.ok(await p.locator('#run-approve').isDisabled());
    await click('#run-confirm');
    await click('#run-approve');
    assert.equal(await p.locator('.run-rows tbody tr').count(), 5);
    assert.match(await p.locator('.run-stats').innerText(), /7\.450/);
    assert.equal(await p.locator('.auto-count').count(), 1);
    assert.match(await p.locator('.run-stats').innerText(), /parcial/);
    assert.match(await p.locator('.run-learn').innerText(), /0\/1 de primeira/);
    await snap('aprendizado');
    await click('[data-action=forget-runs]');
    await click('[data-action=confirm-forget]');
    assert.equal(await p.evaluate(() => project().runs.length), 0);
    await esc();
    await p.evaluate(() => {
      showLibrary = true;
      sidebar();
    });
    await click('nav [data-action=chat-menu]');
    if (!(await p.locator('[data-organize=handoff]').count())) {
      await esc();
      await p.evaluate(() =>
        chatMenu(treeItems.find((n) => !n.group && list(n.project).length < 4).index),
      );
    }
    await click('[data-organize=handoff]');
    await p.fill('#handoff-text', 'Enviar só o pedido revisado');
    await click('[name=next-agent][value=agy]');
    await click('#handoff-open');
    await p.waitForFunction(() => active()?.draft?.text === 'Enviar só o pedido revisado');
    assert.equal(await p.evaluate(() => active().agent), 'agy');
    assert.equal(await p.evaluate(() => active().edit), false);
    assert.ok(
      await p.evaluate(() => !JSON.stringify(recorded).includes('Enviar só o pedido revisado')),
    );
    assert.equal(await p.evaluate(() => recorded.filter((m) => m.op === 'draft_input').length), 1);
    assert.deepEqual(
      remote.filter((s) => !s.startsWith('http://orbita.localhost/')),
      [],
    );
    // Persisted live attempt with no running PTY. Never resume or retry automatically.
    const beforeRecovery = await p.evaluate(() => {
      const p = project();
      p.team = {
        lead: 'claude',
        build: 'codex',
        review: 'claude',
        advisor: '',
        stage: 'lead',
        rounds: 0,
        tuning: { lead: { model: 'claude-opus-5-6', effort: 'xhigh' } },
      };
      p.runs = [
        {
          kind: 'feature',
          start: Date.now() - 90000,
          live: Date.now() - 30000,
          end: null,
          steps: [],
          checks: [],
        },
      ];
      runSessions.delete(current);
      window.setRecoveryFixture(p);
      for (const t of list()) removeSession(t.sid);
      draw();
      return recorded.filter((m) => ['start', 'draft_input', 'input'].includes(m.op)).length;
    });
    await click('.recover-notice');
    await snap('recuperar');
    assert.match(await p.innerText('dialog'), /Opus 5.6/);
    await click('#mark-interrupted');
    await p.waitForFunction(() => currentRun()?.steps.length === 1);
    assert.deepEqual(
      await p.evaluate(() => [
        teamOf().stage,
        currentRun().steps[0].interrupted,
        currentRun().steps[0].tokens,
        currentRun().live,
      ]),
      ['lead', true, null, null],
    );
    assert.equal(
      await p.evaluate(
        () => recorded.filter((m) => ['start', 'draft_input', 'input'].includes(m.op)).length,
      ),
      beforeRecovery,
    );
    assert.deepEqual(errors, []);
    console.log(
      'PASS library, resume, tree, reports, CSP, map, handoff, 6-way grid, quota and small screen.',
    );
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
