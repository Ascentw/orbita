'use strict';
// Ajustes vistos no uso da 0.8: destino do repasse, CPF, cotas, motivo do bloqueio, etapa e foco.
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
    p.setDefaultTimeout(2700);
    p.on('pageerror', (e) => failures.push(e.message));
    await p.addInitScript(() => {
      const team = {
        lead: 'claude',
        advisor: '',
        build: 'codex',
        review: 'claude',
        stage: 'build',
        rounds: 0,
        tuning: {},
      };
      const store = {
        projects: [{ id: 1, name: 'Loja', path: 'D:\\Exemplo\\Loja', team, runs: [] }],
        last: 1,
        font: 15,
      };
      const agents = [
        ['codex', 'Codex'],
        ['claude', 'Claude Code'],
        ['agy', 'Antigravity'],
      ].map(([id, name]) => ({ id, name, exe: 'demo.exe' }));
      let sid = 0;
      window.recorded = [];
      window.ipc = {
        postMessage(str) {
          const m = JSON.parse(str);
          recorded.push(m);
          setTimeout(() => {
            if (m.op === 'ready')
              receive({ type: 'state', store: structuredClone(store), agents, models: [] });
            if (m.op === 'start')
              receive({ type: 'started', id: m.id, sid: ++sid, agent: m.text, edit: m.edit });
          }, 3);
        },
      };
    });
    await p.goto(pathToFileURL(path.resolve(__dirname, '../web/index.html')).href);
    await p.waitForTimeout(120);
    const click = (s) => p.locator(s).click();
    const open = async (...ids) => {
      for (const id of ids) {
        await p.evaluate((id) => start(agent(id)), id);
        await p.waitForFunction(() => !busy);
      }
      return p.evaluate(() => [...sessions.keys()].at(-1));
    };
    const reset = () =>
      p.evaluate(() => {
        returnToMap = false;
        if (meter) endMeter();
        quotaStatus.clear();
        if (dialog.open) dismiss();
        for (const t of [...sessions.values()]) removeSession(t.sid);
        project().runs = [];
        project().team.stage = 'build';
        recorded.length = 0;
      });
    const quoted = () =>
      p.evaluate(() => recorded.filter((m) => m.op === 'quota').map((m) => m.text));

    // Destino do repasse
    const destination = () =>
      p.evaluate(() => {
        const select = $('#destination');
        return select.selectedOptions[0]?.textContent || '';
      });
    await check('repasse do Claude sugere outra IA', async () => {
      await open('claude');
      const sid = await open('claude');
      await p.evaluate((sid) => passDialog(sid), sid);
      assert.match(await destination(), /^Codex · nova sessão/);
    });
    await reset();
    await check('repasse prefere a sessão aberta de outra IA à da mesma', async () => {
      await open('agy', 'claude');
      const sid = await open('claude');
      await p.evaluate((sid) => {
        project().team.build = 'claude';
        project().team.lead = 'claude';
        passDialog(sid);
      }, sid);
      assert.match(await destination(), /^Antigravity · #/);
    });
    await p.evaluate(() => (project().team.build = 'codex'));
    await reset();
    await check('com quatro Claudes, o repasse não escolhe outro Claude sozinho', async () => {
      const sid = await open('claude', 'claude', 'claude', 'claude');
      await p.evaluate((sid) => passDialog(sid), sid);
      assert.match(await destination(), /^Limite de terminais/);
      assert.ok(await p.locator('#pass-next').isDisabled());
    });
    await reset();

    // CPF inventado, com dígitos verificadores válidos, e números que não são CPF
    await check('o filtro retira CPF', async () => {
      const cases = [
        ['CPF 123.456.789-09, retorno amanhã', 'CPF [cpf removido], retorno amanhã'],
        ['cpf:12345678909.', 'cpf:[cpf removido].'],
        ['123 456 789 09 e 123456789-09', '[cpf removido] e [cpf removido]'],
        ['000.000.000-00', '[cpf removido]'],
      ];
      for (const [text, want] of cases)
        assert.equal(await p.evaluate((s) => redact(s), text), want);
    });
    await check('o filtro mantém números que não são CPF', async () => {
      for (const text of [
        'pedido 12345678901',
        'épocas 1766380000123 e 17663800001234',
        'v1.123.456.789-09',
        'telefone 11 98765-4321',
        'commit 9d48914, 71 testes, 3,64 s',
      ])
        assert.equal(await p.evaluate((s) => redact(s), text), text);
    });

    // Cotas
    const boxes = () =>
      p.evaluate(() =>
        Object.fromEntries(
          [
            ['janela', dialog],
            ...[...dialog.querySelectorAll('[data-action=fetch-one]')].map((b) => [
              b.dataset.provider,
              b,
            ]),
            ['todas', $('[data-action=fetch-quota]')],
          ].map(([name, el]) => {
            const r = el.getBoundingClientRect();
            return [name, [Math.round(r.top), Math.round(r.bottom)]];
          }),
        ),
      );
    const full = {
      codex: { window: { left: 40, label: '18:00' }, week: { left: 9, label: 'seg' } },
      claude: { window: { left: 82, label: '18:00' }, week: { left: 65, label: 'seg' } },
      agy: {
        gemini_window: { left: 70, label: '18:00' },
        gemini_week: { left: 50, label: 'seg' },
        other_window: { left: 60, label: '18:00' },
        other_week: { left: 30, label: 'seg' },
      },
    };
    for (const [width, height] of [
      [1320, 830],
      [1320, 1000],
      [810, 575],
    ])
      await check(`cotas não mudam de lugar em ${width}x${height}`, async () => {
        await p.setViewportSize({ width, height });
        await open('claude');
        await p.evaluate(() => quotaDialog());
        const before = await boxes();
        for (const id of ['codex', 'claude', 'agy']) {
          await p.evaluate((id) => queryQuota(id), id);
          assert.deepEqual(await boxes(), before, id + ' consultando');
          await p.evaluate(([id, data]) => quotaUpdate(id, data), [id, full[id]]);
          assert.deepEqual(await boxes(), before, id + ' com saldo');
          await p.evaluate((id) => queryQuota(id), id);
          assert.deepEqual(await boxes(), before, id + ' de novo');
          await p.evaluate((id) => quotaUpdate(id, null, 'Limites indisponíveis.'), id);
          assert.deepEqual(await boxes(), before, id + ' com erro');
        }
        await reset();
      });
    await reset();
    await p.setViewportSize({ width: 1320, height: 830 });

    // Sugerir equipe → cotas
    await check('Consultar cotas na sugestão já consulta e volta para a sugestão', async () => {
      await p.evaluate(() => teamMap());
      await click('[data-action=suggest]');
      await p.fill('#task-text', 'Criar um filtro');
      await click('[data-action=suggest-quota]');
      assert.deepEqual(await quoted(), ['codex', 'claude', 'agy']);
      const back = p.locator('dialog .ops [data-action=dismiss]');
      assert.equal(await back.innerText(), 'Voltar à sugestão');
      await back.click();
      assert.equal(await p.inputValue('#task-text'), 'Criar um filtro');
    });
    await reset();
    await check('Cotas pelo mapa continua dizendo que volta ao mapa', async () => {
      await p.evaluate(() => teamMap());
      await click('[data-action=map-quota]');
      assert.equal(
        await p.locator('dialog .ops [data-action=dismiss]').innerText(),
        'Voltar ao mapa',
      );
      assert.deepEqual(await quoted(), []);
    });
    await reset();

    // Motivo do botão apagado na janela do papel
    const reason = () => p.locator('dialog p.warn').allInnerTexts();
    await check('papel diz que faltam terminais', async () => {
      await open('claude', 'claude', 'claude', 'claude');
      await p.evaluate(() => roleDialog('build'));
      assert.deepEqual(await reason(), [
        'Este projeto já tem quatro terminais. Feche um para abrir outro.',
      ]);
    });
    await reset();
    await check('papel diz que a CLI não foi encontrada', async () => {
      await p.evaluate(() => {
        agent('codex').exe = '';
        roleDialog('build');
      });
      assert.deepEqual(await reason(), ['Codex não foi encontrado neste PC.']);
    });
    await p.evaluate(() => (agent('codex').exe = 'demo.exe'));
    await reset();
    await check('papel diz que o modelo saiu da lista', async () => {
      await p.evaluate(() => {
        project().team.tuning = { build: { model: 'modelo-antigo', effort: 'high' } };
        roleDialog('build');
      });
      assert.deepEqual(await reason(), [
        'O modelo ou o esforço escolhido não está disponível. Troque no mapa.',
      ]);
    });
    await p.evaluate(() => (project().team.tuning = {}));
    await reset();
    await check('papel disponível não mostra aviso', async () => {
      await p.evaluate(() => roleDialog('build'));
      assert.deepEqual(await reason(), []);
      assert.ok(await p.locator('[data-action=open-role]').isEnabled());
    });
    await reset();

    // Etapa em andamento
    const liveStage = async () => {
      const sid = await open('codex');
      await p.evaluate((sid) => {
        const start = Date.now() - 90000;
        project().runs = [
          { kind: 'feature', start, live: start, end: null, steps: [], checks: [] },
        ];
        runSessions.set(current, { start, index: 0, sid });
      }, sid);
      return sid;
    };
    await check('encerrar o terminal da etapa avisa que ela está em andamento', async () => {
      const sid = await liveStage();
      await p.evaluate((sid) => actions.close(sid), sid);
      const text = await p.innerText('dialog');
      assert.ok(text.includes(await p.evaluate(() => roles.build)), text);
      assert.match(text, /em andamento/);
      assert.match(text, /Recuperar etapa/);
    });
    await check('encerrar outro terminal não fala da etapa', async () => {
      await p.evaluate(() => dismiss());
      const sid = await open('claude');
      await p.evaluate((sid) => actions.close(sid), sid);
      assert.doesNotMatch(await p.innerText('dialog'), /em andamento/);
    });
    await check('cartão da etapa aberta fica legível e sem lápis', async () => {
      await p.evaluate(() => {
        dismiss();
        teamMap();
      });
      const node = p.locator('.node[data-role=build]');
      assert.ok(await node.isDisabled());
      const seen = await node.evaluate((el) => [
        getComputedStyle(el).opacity,
        getComputedStyle(el.querySelector('svg.end')).visibility,
      ]);
      assert.deepEqual(seen, ['1', 'hidden']);
    });
    await reset();

    // Foco inicial
    const focused = () =>
      p.evaluate(() => {
        const el = document.activeElement;
        return el === dialog ? 'janela' : el.dataset.action || el.id || el.tagName;
      });
    await check('janela não abre com o foco no X', async () => {
      const sid = await open('claude');
      for (const [name, run] of [
        ['encerrar', `actions.close(${sid})`],
        ['configurações', 'settings()'],
        ['mapa', 'teamMap()'],
        ['cotas', 'quotaDialog()'],
        ['repasse', `passDialog(${sid})`],
      ]) {
        await p.evaluate((code) => (0, eval)(code), run);
        assert.equal(await focused(), 'janela', name);
        await p.keyboard.press('Enter');
        assert.ok(await p.evaluate(() => dialog.open), name + ' fechou com Enter');
        await p.keyboard.press('Tab');
        assert.equal(await focused(), 'dismiss', name + ' depois do Tab');
        await p.keyboard.press('Escape');
        assert.ok(!(await p.evaluate(() => dialog.open)), name + ' não fechou com Esc');
      }
    });
    await check('fechar a busca com Esc devolve o teclado ao terminal', async () => {
      await p.keyboard.press('Control+k');
      await p.keyboard.type('zzz');
      await p.keyboard.press('Escape');
      assert.ok(await p.evaluate(() => active().host.contains(document.activeElement)));
    });
    await check('janela com nome continua abrindo no campo', async () => {
      await p.evaluate(() => actions.rename(1));
      assert.equal(await focused(), 'INPUT');
      await p.keyboard.type('Outro');
      assert.equal(await p.inputValue('dialog input'), 'Outro');
    });

    assert.equal(failures.length, 0, '\n' + failures.join('\n'));
    console.log('PASS repasse, CPF, cotas, motivo do bloqueio, etapa em andamento e foco');
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
