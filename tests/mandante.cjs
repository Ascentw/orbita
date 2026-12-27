'use strict';
// Rodada com mandante na tela: montar, os dois ritmos, o que impede um envio e a volta parada.
// O estado vem de src/orders.rs, imitado aqui. Terminal de verdade, sem CLI e sem janela.
const { chromium } = require('playwright-core'),
  assert = require('node:assert/strict'),
  path = require('node:path'),
  { pathToFileURL } = require('node:url');
const shot = process.env.FOTO;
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
    p.setDefaultTimeout(4000);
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
          policy: { 1: { choice: ['codex', 'claude', 'agy'], pending: [], blocked_by: {} }, 2: { choice: [], pending: [], blocked_by: {} } },
          tasks: { broken: false, items: { 1: { title: 'Filtros', created: 5, owner: null, links: [] } } },
          orders: null,
        };
        window.recorded = [];
        window.ipc = {
          postMessage(str) {
            const m = JSON.parse(str);
            recorded.push(m);
            if (m.op === 'ready' || m.op === 'select')
              setTimeout(() => {
                if (m.op === 'select') fixture.store.last = m.id;
                receive({ type: 'state', ...structuredClone(fixture) });
              }, 3);
          },
        };
        /// Estado da rodada como src/orders.rs manda.
        window.tell = (extra = {}, warning) => {
          fixture.orders = extra && {
            id: 9, project: 1, used: 1, left: null, paused: null, asking: null, done: false, conclusion: null,
            members: [
              { agent: 'claude', sid: 1, state: 'free' },
              { agent: 'codex', sid: 2, state: 'free' },
              { agent: 'agy', sid: null, state: 'closed' },
            ],
            card: null, wait: null, queued: 0, log: [], ...extra,
          };
          receive({ type: 'orders', orders: structuredClone(fixture.orders), warning });
        };
        window.card = (extra) => ({ id: 4, to: 1, from: 0, kind: 'request', edit: false, title: 'Ver filtros', text: 'Leia web/x.js', approved: false, ...extra });
        window.openOne = (sid, agent, edit = false) =>
          receive({ type: 'started', id: 1, sid, agent, edit, order: true, role: 'build', handoff: null });
        window.screen = (sid, text) =>
          new Promise((ok) => {
            const t = sessions.get(sid);
            t.lastOutput = Date.now() - 5000;
            t.term.write('\x1b[2J\x1b[H' + text.replaceAll('\n', '\r\n'), ok);
          });
      });
      await p.goto(pathToFileURL(path.resolve(__dirname, '../web/index.html')).href);
      await p.waitForFunction(() => projects.length);
      // Com tarefa salva o app abre em Onde parei. Aqui o assunto é o projeto.
      await p.evaluate(() => {
        home = false;
        draw();
      });
      await run(p);
    } catch (e) {
      failures.push(`${name}: ${e.message}`);
    } finally {
      await p.close();
    }
  };
  const ops = (p, op) => p.evaluate((op) => recorded.filter((m) => m.op === op), op);
  const asked = async (p, op, n = 1) => {
    await p.waitForFunction(([op, n]) => recorded.filter((m) => m.op === op).length >= n, [op, n]);
    return (await ops(p, op)).at(-1);
  };
  const EMPTY = 'Claude\n\n────\n\x1b[1m❯\x1b[0m \x1b[2mTry "edit app.js"\x1b[0m\n────\n  ? for shortcuts';
  const two = (p) =>
    p.evaluate(() => {
      openOne(1, 'claude');
      openOne(2, 'codex');
    });

  await Promise.all([
    page('montar a rodada', async (p) => {
      assert.equal(await p.locator('#orders').isVisible(), false);
      await p.click('#intro [data-action=order-new]');
      assert.deepEqual(await p.locator('#order-lead option').evaluateAll((x) => x.map((n) => n.value)), ['codex', 'claude', 'agy']);
      assert.equal(await p.locator('[name=rhythm][value=ask]').isChecked(), true, 'confirmar é o padrão');
      assert.equal(await p.inputValue('#order-cap'), '6');
      if (shot) await p.screenshot({ path: shot + '-montar.png' });
      await p.selectOption('#order-lead', 'claude');
      await p.selectOption('#order-one', 'codex');
      await p.selectOption('#order-two', 'agy');
      await p.fill('#order-goal', 'Arrumar filtros senha=ISCA');
      await p.click('dialog [type=submit]');
      assert.equal((await ops(p, 'order_begin')).length, 0, 'texto filtrado pede nova conferência');
      assert.match(await p.inputValue('#order-goal'), /credencial removida/);
      await p.click('dialog [type=submit]');
      const m = await asked(p, 'order_begin');
      assert.deepEqual(m.members.map((x) => x.agent), ['claude', 'codex', 'agy']);
      assert.deepEqual([m.id, m.alone, m.members[0].role, m.members[1].role], [1, null, 'lead', 'build']);
      assert.equal(m.members[2].role, undefined, 'sem papel no mapa vale o padrão da CLI');
      await p.evaluate(() => tell({}));
      assert.equal(await p.locator('[data-action=order-new]').count(), 0, 'uma rodada por vez');
    }),
    page('sozinhas é escolha, com teto', async (p) => {
      await p.click('#intro [data-action=order-new]');
      await p.fill('#order-goal', 'Arrumar');
      await p.click('#order-cap');
      assert.equal(await p.locator('[name=rhythm][value=alone]').isChecked(), true);
      await p.fill('#order-cap', '21');
      await p.click('dialog [type=submit]');
      assert.equal((await ops(p, 'order_begin')).length, 0);
      await p.fill('#order-cap', '20');
      await p.click('dialog [type=submit]');
      assert.equal((await asked(p, 'order_begin')).alone, 20);
    }),
    page('abrir sozinha não toma a tela', async (p) => {
      await p.evaluate(() => {
        receive({ type: 'started', id: 1, sid: 7, agent: 'codex', edit: false });
        tell({ card: card() });
      });
      await p.click('#orders textarea');
      await p.keyboard.type('X');
      await p.evaluate(() => openOne(8, 'agy'));
      await p.keyboard.type('Y');
      assert.match(await p.inputValue('#orders textarea'), /XY/);
      assert.deepEqual(await p.evaluate(() => [layout().focus, !!sessions.get(8).draft, sessions.size]), [7, false, 2]);
    }),
    page('confirmar cada envio', async (p) => {
      await two(p);
      await p.evaluate(() => tell({ card: card({ text: '<img src=x onerror=window.hacked=1>' }) }));
      await p.waitForTimeout(2200);
      assert.equal((await ops(p, 'order_send')).length, 0, 'nada sai sem o clique');
      assert.equal(await p.evaluate(() => window.hacked), undefined);
      assert.match(await p.textContent('#orders'), /Mandante → Executora 1 · Revisão/);
      // O botão diz para quem vai, e a faixa mostra que a vez é da pessoa.
      assert.equal(await p.textContent('[data-action=order-send]'), 'Enviar ao Codex');
      assert.equal(await p.locator('.order-you').isVisible(), true);
      if (shot) await p.screenshot({ path: shot + '-cartao.png' });
      await p.fill('#orders textarea', 'Leia só o topo');
      // Uma atualização no meio não apaga a revisão.
      await p.evaluate(() => tell({ used: 2, card: card() }));
      assert.equal(await p.inputValue('#orders textarea'), 'Leia só o topo');
      await p.click('[data-action=order-send]');
      const m = await asked(p, 'order_send');
      assert.deepEqual([m.id, m.text, m.auto], [4, 'Leia só o topo', undefined]);
      await p.evaluate((s) => screen(2, s), EMPTY);
      await p.evaluate(() => tell({ card: card({ approved: true }), write: { sid: 2, card: 4, typed: false } }));
      const w = await asked(p, 'order_write');
      assert.deepEqual([w.id, w.card, w.project, w.agent, w.edit, w.ready], [2, 4, 1, 'codex', false, true]);
      await p.evaluate(() => tell({ write: { sid: 2, card: 4, typed: true, code: 'ABC123DEF456' } }));
      await p.waitForTimeout(1300);
      assert.equal((await ops(p, 'order_enter')).length, 0, 'sem o texto na tela não há Enter');
      await p.evaluate(() => screen(2, '❯ Você é a executora ' + 'x'.repeat(200) + ' [[/ORBITA ABC1\n  23DEF456]]'));
      assert.equal((await asked(p, 'order_enter')).card, 4);
    }),
    page('o que impede um envio', async (p) => {
      await two(p);
      const go = async (text) => {
        await p.evaluate((s) => screen(2, s), text);
        return p.evaluate(() => orderBlocked(sessions.get(2)));
      };
      assert.equal(await go(EMPTY), '');
      assert.equal(await go('│ > \x1b[7m \x1b[0m        │\n  modelo-a'), '');
      assert.equal(await go('› \x1b[2mAsk Codex to do anything\x1b[0m\n\n  modelo-a'), '');
      // O Antigravity 1.6 em modo plano: dica em cinza, com o cursor ainda no começo do campo.
      const plan = (color, text, back) => `────\n\x1b[94m> \x1b[${color}m${text}\x1b[0m\n────\n\x1b[90m? for shortcuts   plan\x1b[0m\x1b[2A\r\x1b[${back}C`;
      assert.equal(await go(plan(90, 'Plan mode: research & plan only (shift+tab to cy...', 2)), '');
      assert.match(await go(plan(90, 'texto cinza digitado', 22)), /campo de mensagem/);
      assert.match(await go(plan(39, 'texto da pessoa', 2)), /campo de mensagem/);
      for (const [text, why] of [
        ['Do you want to proceed?\n❯ 1. Yes\n  2. No', /perguntando/],
        ['Do you trust the files in this folder?\n❯ Yes, proceed\n  No, exit\n Enter to confirm', /perguntando/],
        ['Apply changes? [y/n]\n> ', /perguntando/],
        ['Plano\n> 1. Aprovar\n  2. Voltar\n> ', /perguntando/],
        ['✻ Thinking… (esc to interrupt)\n❯ ', /livre/],
        ['❯ texto que a pessoa deixou', /vazio/],
        ['Carregando', /vazio/],
        // Rodapés de verdade: o Antigravity trabalhando, o menu do Codex e o do Antigravity.
        ['⣻ Generating...\n────\n> \n────\nesc to cancel            plan · Gemini Helium · medium', /livre/],
        ['Switch to gpt-6-luna for lower credit usage?\n\n  enter select · esc back', /perguntando/],
        ['Run this command?\n> Yes\n  ↑/↓ Navigate · enter Confirm', /perguntando/],
        ['❯ Yes\n  No', /vazio/],
      ])
        assert.match(await go(text), why, text);
      await p.evaluate((s) => screen(2, s), EMPTY);
      assert.match(await p.evaluate(() => ((sessions.get(2).lastOutput = Date.now()), orderBlocked(sessions.get(2)))), /livre/);
      assert.match(await p.evaluate(() => {
        const t = sessions.get(2);
        t.lastOutput = 1;
        t.draft = {};
        const why = orderBlocked(t);
        delete t.draft;
        return why;
      }), /rascunho/);
      // Pergunta que aparece entre o texto e o Enter.
      await p.evaluate(() => tell({ write: { sid: 2, card: 4, typed: true, code: 'ABC123DEF456' } }));
      await p.evaluate(() => screen(2, 'ABC123DEF456\nDo you want to proceed?\n❯ 1. Yes'));
      await p.waitForTimeout(1300);
      assert.equal((await ops(p, 'order_enter')).length, 0);
      // O motivo aparece na faixa.
      await p.evaluate(() => tell({ write: { sid: 2, card: 4, typed: false } }));
      await p.waitForFunction(() => /perguntando/.test($('#order-hint').textContent));
      assert.equal((await ops(p, 'order_write')).length, 0);
      // Uma IA trabalhando que para numa pergunta não pode parecer só ocupada.
      const working = [{ agent: 'claude', sid: 1, state: 'free' }, { agent: 'codex', sid: 2, state: 'working' }, { agent: 'agy', sid: null, state: 'closed' }];
      await p.evaluate((members) => tell({ members }), working);
      await p.evaluate(() => screen(2, 'Lendo os arquivos do projeto'));
      await p.waitForFunction(() => $('#order-hint').textContent === '');
      await p.evaluate(() => screen(2, '⣻ Generating...\n> \nesc to cancel            auto · Gemini Helium · medium'));
      await p.waitForTimeout(1000);
      assert.equal(await p.textContent('#order-hint'), '', 'trabalhar não é perguntar');
      await p.evaluate(() => screen(2, 'Would you like to proceed?\n❯ 1. Yes, and use auto mode\n  2. No'));
      await p.waitForFunction(() => /^Codex está perguntando algo/.test($('#order-hint').textContent));
      assert.equal(await p.locator('.order-you').isVisible(), true, 'pergunta no terminal também é a vez da pessoa');
    }),
    page('faixa compacta', async (p) => {
      await two(p);
      const height = () => p.locator('#orders').evaluate((n) => n.offsetHeight);
      await p.evaluate(() => tell({ left: 3, card: card({ approved: true }), wait: 'Esperando a resposta.', log: [{ id: 1, to: 0, from: 0, kind: 'open', edit: false, title: 'Abertura', text: 'Objetivo', approved: true }] }));
      assert.ok((await height()) <= 52, 'sem nada para a pessoa, a faixa ocupa uma linha: ' + (await height()));
      assert.equal(await p.locator('.order-you').isVisible(), false);
      if (shot) await p.screenshot({ path: shot + '-compacta.png' });
      const small = await height();
      await p.click('#orders .order-log summary');
      assert.ok((await height()) > small + 20, 'o histórico abre embaixo da linha');
      await p.click('#orders .order-log summary');
      await p.evaluate(() => tell({ left: null, card: card() }));
      assert.ok((await height()) > small + 60, 'abre sozinha quando a vez é da pessoa');
      assert.ok((await height()) < 210, 'uma mensagem curta não toma a tela: ' + (await height()));
      await p.evaluate(() => tell({ left: null, card: card({ to: 0, from: 1, kind: 'answer' }) }));
      assert.equal(await p.textContent('[data-action=order-send]'), 'Enviar ao Claude Code');
      // Numa janela estreita nada some nem passa da borda.
      await p.setViewportSize({ width: 820, height: 700 });
      assert.equal(await p.locator('[data-action=order-stop]').isVisible(), true);
      assert.ok(await p.locator('#orders').evaluate((n) => n.scrollWidth <= n.clientWidth), 'passou da largura');
    }),
    page('conversar sozinhas', async (p) => {
      await two(p);
      await p.evaluate(() => tell({ left: 3, card: card() }));
      const m = await asked(p, 'order_send');
      assert.deepEqual([m.id, m.auto], [4, true]);
      assert.match(await p.textContent('#orders'), /Restam 3 envios/);
      assert.equal(await p.locator('[data-action=order-send]').count(), 0);
      if (shot) await p.screenshot({ path: shot + '-sozinhas.png' });
      // Espera a vez de editar: nada é liberado.
      const n = (await ops(p, 'order_send')).length;
      await p.evaluate(() => tell({ left: 3, card: card({ edit: true }), wait: 'Espera a vez: Codex está editando.' }));
      assert.match(await p.textContent('#orders'), /Espera a vez/);
      await p.waitForTimeout(2200);
      assert.equal((await ops(p, 'order_send')).length, n);
      await p.click('[data-action=order-confirm]');
      assert.equal((await asked(p, 'order_rhythm')).alone, null);
      await p.evaluate(() => tell({ card: card() }));
      await p.click('[data-action=order-rhythm]');
      await p.click('dialog [type=submit]');
      assert.equal((await asked(p, 'order_rhythm', 2)).alone, 6);
    }),
    page('parar e voltar', async (p) => {
      await two(p);
      await p.evaluate(() => tell({ left: 3, write: { sid: 2, card: 4, typed: false } }));
      await p.click('[data-action=order-stop]');
      await asked(p, 'order_stop');
      // O clique vale na hora, antes de o app confirmar.
      await p.evaluate((s) => screen(2, s), EMPTY);
      await p.waitForTimeout(2200);
      assert.equal((await ops(p, 'order_write')).length, 0, 'pediu para escrever depois do Parar');
      await p.evaluate(() => tell({ paused: 'Você parou a rodada.', card: card() }));
      await p.waitForTimeout(900);
      assert.equal((await ops(p, 'order_write')).length, 0);
      assert.equal((await ops(p, 'order_send')).length, 0);
      assert.equal(await p.evaluate(() => sessions.size), 2, 'os terminais continuam');
      assert.equal(await p.locator('[data-action=order-send]').count(), 0);
      await p.click('[data-action=order-resume]');
      await asked(p, 'order_resume');
      await p.click('[data-action=order-end]');
      await asked(p, 'order_end');
      await p.evaluate(() => tell(null));
      assert.equal(await p.locator('#orders').isVisible(), false);
    }),
    page('reabrir o app', async (p) => {
      await p.evaluate(() => {
        tell({ paused: 'O Órbita foi fechado no meio da rodada. Nada foi reenviado.', members: [
          { agent: 'claude', sid: null, state: 'closed' }, { agent: 'codex', sid: null, state: 'closed' }] });
        receive({ type: 'state', ...structuredClone(fixture) });
      });
      await p.waitForTimeout(1800);
      assert.match(await p.textContent('#orders'), /Nada foi reenviado/);
      assert.equal(await p.evaluate(() => recorded.some((m) => /^(start|order_)/.test(m.op))), false);
      // Parar e retomar ficam à vista em outro projeto também.
      await p.evaluate(() => { fixture.store.last = 2; receive({ type: 'state', ...structuredClone(fixture) }); });
      assert.equal(await p.locator('[data-action=order-resume]').isVisible(), true);
      assert.match(await p.textContent('#orders'), /Loja/);
    }),
    page('pergunta, resultado e aprovação', async (p) => {
      await two(p);
      await p.evaluate(() => tell({ asking: 'Pode <b>apagar</b>?' }));
      assert.match(await p.textContent('#orders'), /Pode <b>apagar<\/b>\?/);
      await p.fill('#orders textarea', 'Não');
      await p.click('[data-action=order-reply]');
      assert.equal((await asked(p, 'order_reply')).text, 'Não');
      const log = [{ id: 1, to: 0, from: 0, kind: 'open', edit: false, title: 'Abertura', text: 'Objetivo', approved: true }];
      await p.evaluate((log) => tell({ done: true, conclusion: 'Filtros prontos', log }), log);
      assert.match(await p.textContent('#orders'), /Filtros prontos/);
      if (shot) await p.screenshot({ path: shot + '-resultado.png' });
      assert.equal((await ops(p, 'order_end')).length, 0, 'aprovar é sempre da pessoa');
      assert.equal(await p.locator('#orders .order-log').evaluate((d) => d.open), false, 'histórico recolhido');
      await p.click('#orders summary >> text=Pedir ajuste');
      await p.fill('#orders textarea', 'Falta o rodapé');
      await p.click('[data-action=order-reply]');
      assert.equal((await asked(p, 'order_reply', 2)).text, 'Falta o rodapé');
      await p.click('[data-action=order-approve]');
      await asked(p, 'order_end');
    }),
    page('cota no fim', async (p) => {
      await two(p);
      await p.evaluate(() => {
        quotaStatus.set('codex', { time: new Date(), data: { window: { used: 100, left: 0, reset: new Date(Date.now() + 9e6).toISOString() } } });
        window.fake = availableRows;
        availableRows = (id) => (id === 'codex' ? [{ left: 0 }] : []);
        tell({ left: 3, card: card() });
      });
      const m = await asked(p, 'order_low');
      assert.equal(m.text, 'codex');
      assert.equal((await ops(p, 'order_send')).length, 0);
      // A pessoa viu e quis continuar.
      await asked(p, 'order_send');
      assert.equal((await ops(p, 'order_low')).length, 1);
    }),
    page('trocar de modo fecha só o terminal pedido', async (p) => {
      await two(p);
      await p.evaluate(() => receive({ type: 'orders_close', sid: 2 }));
      assert.deepEqual(await p.evaluate(() => [...sessions.keys()]), [1]);
      assert.equal((await asked(p, 'stop')).id, 2);
    }),
  ]);
  await browser.close();
  if (failures.length) {
    console.error(failures.join('\n'));
    process.exit(1);
  }
  console.log(`PASS mandante: ${scenarios} cenários de tela`);
})();
