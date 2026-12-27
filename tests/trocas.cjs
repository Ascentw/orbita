'use strict';
// Medição das trocas entre IAs: começa em Passar, termina na inserção e só o humano avalia.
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
  const check = async (name, run) => {
    try {
      await run();
    } catch (e) {
      failures.push(`${name}: ${e.message}`);
    }
  };
  try {
    const p = await browser.newPage({ viewport: { width: 1320, height: 830 } });
    p.setDefaultTimeout(2500);
    p.on('pageerror', (e) => failures.push(e.message));
    await p.addInitScript(() => {
      const side = (total, judged, direct, median) => ({ total, judged, direct, median });
      window.log = {
        items: [],
        summary: {
          orbita: side(0, 0, 0, null),
          native: side(0, 0, 0, null),
          sample: { orbita: side(0, 0, 0, null), native: side(0, 0, 0, null), directions: [] },
          pilot: 'missing',
          missing: 10,
          broken: false,
        },
      };
      window.fixture = {
        store: {
          projects: [{ id: 1, name: 'Loja', path: 'D:\\Exemplo\\Loja' }],
          last: 1,
          font: 15,
        },
        agents: [
          ['codex', 'Codex'],
          ['claude', 'Claude Code'],
          ['agy', 'Antigravity'],
        ].map(([id, name]) => ({ id, name, exe: 'demo.exe' })),
        models: [],
        exchanges: log,
      };
      let sid = 0;
      window.recorded = [];
      window.ipc = {
        postMessage(str) {
          const m = JSON.parse(str);
          recorded.push(m);
          setTimeout(() => {
            if (m.op === 'ready') receive({ type: 'state', ...structuredClone(fixture) });
            if (m.op === 'start')
              receive({
                type: 'started',
                id: m.id,
                sid: ++sid,
                agent: m.text,
                edit: m.edit,
                role: m.role,
                handoff: m.handoff,
              });
            if (m.op === 'draft_input') {
              receive({ type: 'draft_queued', sid: m.id, request: m.request });
              if (m.exchange)
                setTimeout(() => {
                  const asked = { sid: m.id, exchange: 7, from: m.exchange.from };
                  receive({ type: 'exchanges', exchanges: log, asked });
                }, window.slow || 0);
            }
          }, 3);
        },
      };
    });
    await p.goto(pathToFileURL(path.resolve(__dirname, '../web/index.html')).href);
    await p.waitForTimeout(120);
    const last = (op) => p.evaluate((op) => recorded.filter((m) => m.op === op).at(-1), op);
    const insert = async () => {
      const count = () => p.evaluate(() => recorded.filter((m) => m.op === 'draft_input').length);
      const before = await count();
      await p.locator('#draft-ready').check();
      await p.locator('#insert').click();
      assert.equal(await count(), before + 1);
    };
    const open = async (id) => {
      const before = await p.evaluate(() => sessions.size);
      await p.evaluate((id) => start(agent(id)), id);
      await p.waitForFunction((n) => sessions.size === n + 1, before);
    };
    const pass = async (from, label) => {
      await p.evaluate((sid) => passDialog(sid), from);
      await p.locator('#summary').fill('Continuar o filtro.');
      await p.locator('#destination').selectOption({ label });
      await p.waitForTimeout(1100);
      await p.locator('#pass-next').click();
    };
    await open('codex');
    await check('troca para nova sessão leva origem e duração, sem texto', async () => {
      await pass(1, 'Claude Code · nova sessão em revisão');
      await p.locator('.draft [data-action=draft]:visible').click();
      await insert();
      await p.waitForTimeout(40);
      const { exchange } = await last('draft_input');
      assert.deepEqual(Object.keys(exchange).sort(), ['from', 'seconds']);
      assert.equal(exchange.from, 'codex');
      assert.ok(exchange.seconds >= 1 && exchange.seconds < 10, String(exchange.seconds));
    });
    await check('depois de inserir, pergunta uma vez se avançou', async () => {
      assert.match(await p.locator('.draft:visible').innerText(), /Inserido, sem enviar/);
      assert.ok(await p.evaluate(() => sessions.get(2).host.contains(document.activeElement)));
      assert.equal(await last('input'), undefined);
      await p.keyboard.press('Enter');
      assert.match(
        await p.locator('.draft:visible').innerText(),
        /Opcional.*Troca de Codex[\s\S]*Avançou sem reexplicar\?/,
      );
      assert.equal(await last('exchange_judge'), undefined);
      await p.locator('.draft:visible').getByRole('button', { name: 'Não' }).click();
      const judged = await last('exchange_judge');
      assert.deepEqual([judged.id, judged.text], [7, 'explained']);
      assert.equal(await p.locator('.draft:visible').count(), 0);
    });
    await check('troca para sessão aberta também mede e Sim registra direto', async () => {
      await p.evaluate(() => tab(2));
      await pass(2, 'Codex · #1 · Codex (revisão)').catch(async () => {
        throw new Error('destinos: ' + (await p.locator('#destination').innerText()));
      });
      await insert();
      await p.waitForTimeout(40);
      assert.equal((await last('draft_input')).exchange.from, 'claude');
      await p.keyboard.press('Enter');
      await p.locator('.draft:visible').getByRole('button', { name: 'Sim' }).click();
      assert.equal((await last('exchange_judge')).text, 'direct');
    });
    await check(
      'gravação lenta da medição não segura a entrega nem cobre outro rascunho',
      async () => {
        await p.evaluate(() => {
          window.slow = 500;
          const t = sessions.get(1);
          stageDraft(t, 'um', 'Claude Code', { from: 'claude', started: performance.now() });
          reviewDraft(1);
        });
        await insert();
        await p.waitForTimeout(60);
        assert.equal(await p.evaluate(() => dialog.open), false);
        assert.ok(await p.evaluate(() => sessions.get(1).host.contains(document.activeElement)));
        await p.evaluate(() => stageDraft(sessions.get(1), 'dois', 'Antigravity'));
        await p.waitForTimeout(600);
        assert.match(await p.locator('.draft:visible').innerText(), /Antigravity · rascunho/);
        await p.evaluate(() => {
          window.slow = 0;
          clearDraft(sessions.get(1));
        });
      },
    );
    await check('responder na grade mantém a grade e volta ao terminal certo', async () => {
      await p.evaluate(() => {
        grid = [1, 2];
        gridFocus = 1;
        draw();
        askExchange(sessions.get(2), 8, 'codex');
      });
      await p.locator('.draft:visible').getByRole('button', { name: 'Sim' }).click();
      await p.waitForFunction(() => sessions.get(2).host.contains(document.activeElement));
      assert.deepEqual(await p.evaluate(() => [grid.length, gridFocus]), [2, 2]);
      await p.evaluate(() => {
        actions['exit-grid']();
        tab(1);
      });
    });
    await check('pedido de resumo na mesma sessão não é troca', async () => {
      await p.evaluate(() => passDialog(1));
      await p.locator('#summarize').click();
      await insert();
      await p.waitForTimeout(40);
      assert.equal((await last('draft_input')).exchange, undefined);
      assert.equal(await p.locator('.draft:visible').count(), 0);
    });
    await check('trocar para outra sessão da mesma IA não é troca entre IAs', async () => {
      await p.evaluate(() => {
        stageDraft(sessions.get(1), 'texto', 'Codex', { from: 'codex', started: 0 });
        reviewDraft(1);
      });
      await insert();
      await p.waitForTimeout(40);
      assert.equal((await last('draft_input')).exchange, undefined);
    });
    await check('novo rascunho substitui a pergunta sem avaliar nada', async () => {
      const before = await p.evaluate(
        () => recorded.filter((m) => m.op === 'exchange_judge').length,
      );
      await p.evaluate(() => {
        askExchange(sessions.get(1), 9, 'claude');
        stageDraft(sessions.get(1), 'x', 'Claude Code');
      });
      assert.match(await p.locator('.draft:visible').innerText(), /rascunho/);
      await p.evaluate(() => clearDraft(sessions.get(1)));
      assert.equal(
        await p.evaluate(() => recorded.filter((m) => m.op === 'exchange_judge').length),
        before,
      );
    });

    const show = (extra, items = []) =>
      p.evaluate(
        ([extra, items]) => {
          receive({
            type: 'exchanges',
            exchanges: { items, summary: { ...log.summary, ...extra } },
          });
          actions.exchanges();
        },
        [extra, items],
      );
    const side = (total, judged, direct, median) => ({ total, judged, direct, median });
    await check('sem trocas a janela diz sem medição, nunca zero', async () => {
      await show({});
      const text = await p.innerText('dialog');
      assert.match(text, /Sem medição/);
      assert.doesNotMatch(text, /0 s|0%|NaN|null|undefined/);
      assert.match(text, /Faltam 10 trocas avaliadas/);
    });
    for (const [pilot, want] of [
      ['no_baseline', /Falta medir trocas feitas nas CLIs/],
      ['passed', /Critério atingido/],
      ['failed', /Ainda não atingiu/],
    ])
      await check('situação ' + pilot, async () => {
        const matched = pilot === 'no_baseline' ? 7 : 10;
        await show({
          pilot,
          missing: 0,
          orbita: side(12, 11, 9, 900),
          native: side(20, 20, 15, 600),
          sample: {
            orbita: side(10, 10, 8, 80.5),
            native: side(matched, matched, 2, pilot === 'failed' ? 100 : 200),
            directions: [{ from: 'codex', to: 'claude', required: 10, matched }],
          },
        });
        const text = await p.innerText('dialog');
        assert.match(text, want);
        assert.match(text, /1 min 20,5 s/);
        assert.doesNotMatch(text, /15 min|10 min|9 de 11/);
        assert.match(text, /preparação.*sem contar a resposta/);
        assert.match(text, /Confira se as tarefas são equivalentes/);
        if (pilot === 'no_baseline') {
          assert.match(text, /Codex → Claude Code \(3\)/);
          assert.match(text, /duração positiva e avaliação/);
        }
        assert.match(text, /8 de 10/);
      });
    await check('registro ilegível aparece e não finge medição', async () => {
      await show({ broken: true });
      assert.match(await p.innerText('dialog'), /Não foi possível ler o registro/);
      assert.equal(await p.locator('#native-save').isDisabled(), true);
    });
    await check('avaliar e remover na lista', async () => {
      await show({ orbita: side(1, 0, 0, 65) }, [
        {
          id: 4,
          at: Date.now(),
          from: 'claude',
          to: 'agy',
          seconds: 65,
          native: false,
          outcome: null,
        },
      ]);
      assert.match(await p.innerText('.exchange-row'), /1 min 5 s/);
      const choice = p.locator('.exchange-row select');
      assert.equal(await choice.inputValue(), '');
      await choice.selectOption('failed');
      const judged = await last('exchange_judge');
      assert.deepEqual([judged.id, judged.text], [4, 'failed']);
      await p.locator('.exchange-row').getByRole('button', { name: 'Remover' }).click();
      assert.equal((await last('exchange_remove')).id, 4);
    });
    await check('troca nas CLIs exige IAs diferentes e tempo', async () => {
      await show({});
      const save = p.locator('#native-save');
      assert.equal(await save.isDisabled(), true);
      await p.locator('#native-from').selectOption('claude');
      await p.locator('#native-to').selectOption('claude');
      await p.locator('#native-minutes').fill('3,5');
      assert.equal(await save.isDisabled(), true);
      await p.locator('#native-to').selectOption('codex');
      await p.locator('#native-outcome').selectOption('direct');
      await save.click();
      const m = await last('exchange_native');
      assert.deepEqual([m.text, m.from, m.seconds, m.outcome], ['codex', 'claude', 210, 'direct']);
    });
    await check('apagar tudo pede confirmação', async () => {
      await show({ orbita: side(1, 1, 1, 65) }, [
        {
          id: 4,
          at: Date.now(),
          from: 'claude',
          to: 'agy',
          seconds: 65,
          native: false,
          outcome: 'direct',
        },
      ]);
      const clear = p.locator('#exchanges-clear');
      await clear.click();
      assert.equal(await last('exchanges_clear'), undefined);
      await clear.click();
      assert.ok(await last('exchanges_clear'));
      await p.evaluate(() => dismiss());
    });
    await check('a janela abre por Passar e por Configurações', async () => {
      await p.evaluate(() => passDialog(1));
      await p.locator('dialog [data-action=exchanges]').click();
      assert.equal(await p.innerText('dialog h2'), 'Trocas entre IAs');
      await p.evaluate(() => {
        dismiss();
        settings();
      });
      await p.locator('dialog [data-action=exchanges]').click();
      assert.equal(await p.innerText('dialog h2'), 'Trocas entre IAs');
      await p.evaluate(() => dismiss());
    });
    await check('ver as trocas nunca custa um texto já escrito', async () => {
      await p.evaluate(() => passDialog(1));
      const button = p.locator('dialog [data-action=exchanges]');
      assert.equal(await button.isVisible(), true);
      await p.fill('#summary', 'resumo');
      assert.equal(await button.isVisible(), false);
      await p.fill('#summary', '');
      assert.equal(await button.isVisible(), true);
      await p.click('#result-template');
      await p.fill('#card-goal', 'objetivo');
      assert.equal(await button.isVisible(), false);
      await p.evaluate(() => dismiss());
    });
    await check('aviso de medição não fecha a janela aberta', async () => {
      await p.evaluate(() => {
        settings();
        receive({ type: 'exchanges', exchanges: log, warning: 'Esta troca ficou sem medição.' });
      });
      assert.equal(await p.evaluate(() => dialog.open && modal), 'settings');
      assert.match(await p.innerText('#notice'), /sem medição/);
    });

    assert.equal(failures.length, 0, '\n' + failures.join('\n'));
    console.log('PASS trocas: duração, avaliação humana, comparação, limpeza e registro ilegível');
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
