'use strict';
// Entregas do roadmap na tela: escopo da memória antes de abrir uma IA.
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
      window.fixture = {
        store: {
          projects: [{ id: 1, name: 'Loja', path: 'D:\\Exemplo\\Loja', team, runs: [] }],
          last: 1,
          font: 15,
        },
        agents: [
          ['codex', 'Codex'],
          ['claude', 'Claude Code'],
          ['agy', 'Antigravity'],
        ].map(([id, name]) => ({ id, name, exe: 'demo.exe' })),
        models: [],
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
              });
          }, 3);
        },
      };
    });
    await p.goto(pathToFileURL(path.resolve(__dirname, '../web/index.html')).href);
    await p.waitForTimeout(120);
    const state = (extra) =>
      p.evaluate(
        (extra) => receive({ type: 'state', ...structuredClone(fixture), ...extra }),
        extra,
      );

    const note = p.locator('#intro .memory-note');
    for (const [name, memory, want, warn] of [
      [
        'própria',
        { state: 'own', folder: 'D:\\Exemplo\\Loja', workspace: 'casa', project: 'loja' },
        'Memória desta pasta · casa / loja',
        false,
      ],
      [
        'herdada',
        { state: 'inherited', folder: 'D:\\Exemplo', workspace: null, project: 'mestre' },
        'Memória herdada de Exemplo · mestre',
        true,
      ],
      ['ausente', { state: 'none' }, 'Sem marcador de memória nesta pasta', false],
      ['desconhecida', { state: 'unknown' }, 'Não deu para conferir a memória desta pasta', true],
    ])
      await check('memória ' + name, async () => {
        await state({ memory });
        assert.equal(await note.innerText(), want);
        assert.equal(await note.evaluate((el) => el.classList.contains('warn')), warn);
      });
    await check('a dica da memória diz o que a outra tarefa pode receber', async () => {
      await state({ memory: { state: 'own', folder: 'D:\\Exemplo\\Loja', project: 'loja' } });
      assert.match(await note.getAttribute('title'), /outra tarefa desta pasta/);
      await state({ memory: { state: 'none' } });
      assert.match(await note.getAttribute('title'), /vale para esta pasta[\s\S]*nome do repositório ou da pasta/);
    });
    await check('privacidade conta o que o ai-memory entrega e o que o Órbita muda', async () => {
      const text = await p.evaluate(() => (privacy(), dialog.textContent));
      assert.match(text, /mesmo de outra IA/);
      assert.match(text, /Claude e ao Codex que não deixem repasse/);
      assert.match(text, /aberta ou interrompida/);
      assert.doesNotMatch(text, /mesmo com Git próprio/);
      await p.evaluate(() => dialog.close());
    });
    await check('nome do marcador não vira HTML', async () => {
      await state({
        memory: { state: 'own', folder: 'D:\\x', project: '<img src=x onerror=alert(1)>' },
      });
      assert.equal(await p.locator('#intro .memory-note img').count(), 0);
    });
    await check('memória herdada aparece antes de abrir um papel', async () => {
      await state({ memory: { state: 'inherited', folder: 'D:\\Exemplo', project: 'mestre' } });
      // O aviso diz o que fazer sem precisar passar o mouse.
      const todo = p.locator('#intro .memory-todo');
      assert.equal(await todo.innerText(), 'O que for conversado aqui pode ir para essa memória. Para um teste, use uma pasta fora de Exemplo.');
      assert.equal(await todo.evaluate((n) => n.scrollWidth <= n.clientWidth), true);
      await state({ memory: { state: 'own', folder: 'D:\\Exemplo\\Loja', project: 'loja' } });
      assert.equal(await todo.count(), 0);
      await state({ memory: { state: 'inherited', folder: 'D:\\Exemplo', project: 'mestre' } });
      await p.evaluate(() => roleDialog('build'));
      assert.match(await p.innerText('dialog'), /Memória herdada de Exemplo · mestre/);
      await p.evaluate(() => dismiss());
    });
    await check('sem projeto não há aviso de memória', async () => {
      await p.evaluate(() =>
        receive({
          type: 'state',
          ...structuredClone(fixture),
          store: { ...fixture.store, projects: [], last: 0 },
          memory: null,
        }),
      );
      assert.equal(await note.count(), 0);
      await state({});
    });

    // Procedência da medição.
    const plan = {
      lead: 'claude',
      advisor: '',
      build: 'codex',
      review: 'claude',
      stage: 'lead',
      rounds: 0,
      tuning: {},
    };
    const full = {
      cli: '2.1.99',
      format: 'claude-1',
      responses: 3,
      models: ['claude-opus-5-6'],
      partial: false,
    };
    const measure = async (evidence, counts = { input: 1500, cached: 900, output: 40 }) => {
      await p.evaluate(
        ([plan, evidence, counts]) => {
          dialog.open && dismiss();
          const run = {
            kind: 'feature',
            start: 5,
            end: null,
            approved: false,
            steps: [],
            checks: [],
            live: 9,
          };
          const store = {
            ...fixture.store,
            projects: [{ ...fixture.store.projects[0], team: plan, runs: [run] }],
          };
          receive({ type: 'state', ...structuredClone(fixture), store });
          recorded.length = 0;
          measureStage();
          const { request } = recorded.find((m) => m.op === 'count_tokens');
          receive({ type: 'counted', id: 1, ticket: 4, request, counts, evidence });
        },
        [plan, evidence, counts],
      );
      return p.innerText('#token-status');
    };
    await check('medição mostra CLI, respostas e modelo visto', async () => {
      const text = await measure(full);
      assert.match(text, /Claude Code 2\.1\.99 · 3 respostas · claude-opus-5-6/);
      assert.equal(await p.locator('#token-status .warn').count(), 0);
    });
    await check('versão e modelo desconhecidos são ditos, não omitidos', async () => {
      assert.match(
        await measure({ ...full, cli: null, models: [], responses: 1 }),
        /versão desconhecida · 1 resposta · modelo não informado/,
      );
    });
    await check('medição parcial e troca de modelo ficam visíveis', async () => {
      const text = await measure({
        ...full,
        partial: true,
        models: ['claude-opus-5-6', 'claude-haiku-5-5'],
      });
      assert.match(text, /A medição é parcial\. O total real pode ser maior/);
      assert.match(text, /O modelo mudou durante a etapa/);
    });
    await check('subagentes somados aparecem na procedência', async () => {
      assert.match(await measure({ ...full, subagents: 1 }), /3 respostas \+ 1 subagente · /);
      assert.match(await measure({ ...full, subagents: 4 }), /3 respostas \+ 4 subagentes · /);
      assert.doesNotMatch(await measure({ ...full, subagents: 0 }), /subagente/);
    });
    await check('sem contagem continua sem medição', async () => {
      const text = await measure(null, null);
      assert.match(text, /Sem leitura confiável/);
      assert.equal(await p.inputValue('#run-tokens'), '');
      await p.evaluate(() => dismiss());
    });
    const finished = (
      evidence,
      choice = { model: 'claude-opus-5-6', effort: 'high' },
      tokens = 1540,
    ) => ({
      kind: 'feature',
      start: 5,
      end: 60005,
      approved: true,
      live: null,
      steps: [
        {
          role: 'build',
          agent: 'claude',
          choice,
          start: 5,
          end: 50005,
          blocked: false,
          interrupted: false,
          tokens,
          measured: { input: 1500, cached: 900, output: 40 },
          evidence,
        },
      ],
      checks: [{ passed: 3, failed: 0, approved: true, at: 60000 }],
    });
    await check('relatório marca total parcial', async () => {
      await p.evaluate(
        ([plan, runs]) => {
          receive({
            type: 'state',
            ...structuredClone(fixture),
            store: {
              ...fixture.store,
              projects: [{ ...fixture.store.projects[0], team: plan, runs }],
            },
          });
          runReport();
        },
        [plan, [finished({ ...full, partial: true })]],
      );
      assert.match(await p.innerText('.run-rows'), /medição parcial/);
      assert.match(await p.locator('.auto-count').getAttribute('title'), /Claude Code 2\.1\.99/);
      assert.match(await p.innerText('.run-stats'), /Tokens · parcial/i);
      await p.evaluate(() => dismiss());
    });
    const learned = (runs) =>
      p.evaluate(
        (runs) =>
          strategy.stats(runs, 'feature').map((g) => [g.choice.model, g.n, g.totals.length]),
        runs,
      );
    await check('histórico só aprende com medição completa e do modelo pedido', async () => {
      assert.deepEqual(await learned([finished(full)]), [['claude-opus-5-6', 1, 1]]);
      assert.deepEqual(
        await learned([finished(null)]),
        [['claude-opus-5-6', 1, 1]],
        'registro antigo continua valendo',
      );
      assert.deepEqual(
        await learned([finished({ ...full, models: ['claude-opus-5-6-20261101'] })]),
        [['claude-opus-5-6', 1, 1]],
      );
      assert.deepEqual(await learned([finished({ ...full, partial: true })]), [
        ['claude-opus-5-6', 1, 0],
      ]);
      assert.deepEqual(
        await learned([finished({ ...full, models: ['claude-haiku-5-5'] })]),
        [],
        'outro modelo respondeu',
      );
      assert.deepEqual(
        await learned([finished({ ...full, models: ['claude-opus-5-6', 'claude-haiku-5-5'] })]),
        [],
        'modelo trocado',
      );
    });
    // Teste ligado à versão do código.
    const versions = async (saved, now) => {
      await p.evaluate(
        ([plan, run, saved, now]) => {
          if (dialog.open) dismiss();
          run.checks[0].version = saved;
          const store = {
            ...fixture.store,
            projects: [{ ...fixture.store.projects[0], team: plan, runs: [run] }],
          };
          receive({ type: 'state', ...structuredClone(fixture), store });
          recorded.length = 0;
          runReport();
          if (now !== undefined)
            receive({ ...recorded.find((m) => m.op === 'version'), type: 'version', value: now });
        },
        [plan, finished(full), saved, now],
      );
      return p.innerText('.run-checks');
    };
    await check('mudança depois do teste invalida a aprovação mostrada', async () => {
      const same = await versions('a1', 'a1');
      assert.match(same, /nomes, tamanhos e datas.*não verifica o conteúdo/);
      assert.match(same, /Aprovado[\s\S]*Sem mudanças detectadas desde o registro do veredito/);
      const changed = await versions('a1', 'b2');
      assert.match(changed, /A pasta difere da referência salva com o veredito/);
      assert.equal(
        await p.locator('.run-checks .good').count(),
        0,
        'verde só vale para a versão testada',
      );
      assert.ok(await p.evaluate(() => recorded.some((m) => m.op === 'version' && m.id === 1)));
    });
    await check('sem impressão dos dois lados, diz que não dá para conferir', async () => {
      for (const [saved, now] of [
        [null, 'a1'],
        ['a1', null],
        [undefined, null],
      ])
        assert.match(await versions(saved, now), /Sem como conferir se algo mudou/);
      assert.match(await versions('a1'), /Conferindo a pasta/);
    });
    await check('a referência atrasada inicia uma comparação sem tirar o foco', async () => {
      await versions(null);
      const result = await p.evaluate(() => {
        const input = $('#run-useful');
        input.focus();
        const store = structuredClone(fixture.store);
        store.projects = structuredClone(projects);
        store.projects[0].runs[0].checks[0].version = 'a1';
        for (let n = 0; n < 2; n++)
          receive({ type: 'state', ...structuredClone(fixture), store });
        const requests = recorded.filter((m) => m.op === 'version');
        receive({ ...requests[0], type: 'version', value: 'a1' });
        return [requests.length, document.activeElement === input, $('#tested-version').innerText];
      });
      assert.deepEqual(result.slice(0, 2), [1, true]);
      assert.match(result[2], /Sem mudanças detectadas/);
    });
    await check('retorno atrasado não vale em outro relatório do mesmo projeto', async () => {
      await versions('a1');
      const text = await p.evaluate(() => {
        const old = recorded.find((m) => m.op === 'version');
        runReport();
        const next = recorded.findLast((m) => m.op === 'version');
        for (const stale of [old, { ...next, run: 99 }, { ...next, at: 99 }, { ...next, id: 2 }])
          receive({ ...stale, type: 'version', value: 'a1' });
        const waiting = $('#tested-version').innerText;
        receive({
          ...next, type: 'version', value: 'b2',
          files: ['<em>filtro</em>\u202e.js', 'b', 'c', 'd', 'e', 'fora.txt'],
        });
        return [waiting, $('#tested-version').innerText, !!$('#tested-version em')];
      });
      assert.match(text[0], /Conferindo a pasta/);
      assert.match(text[1], /Arquivos recentes.*<em>filtro<\/em>\.js.*pode deixar mudanças de fora/);
      assert.doesNotMatch(text[1], /fora\.txt/);
      assert.equal(text[2], false);
    });
    await check('resposta de outro projeto não muda este relatório', async () => {
      await versions('a1');
      await p.evaluate(() => receive({ type: 'version', id: 2, value: 'a1' }));
      assert.match(await p.innerText('.run-checks'), /Conferindo a pasta/);
      await p.evaluate(() => dismiss());
    });
    await check('saldo no AGY acompanha a família escolhida no mapa', async () => {
      const labels = await p.evaluate(() => {
        quotaStatus.set('agy', {
          time: new Date(),
          data: { gemini_window: { left: 73 }, other_window: { left: 21 } },
        });
        const target = { a: agent('agy'), role: 'build' };
        return ['claude-opus-5-6', 'gemini-helium', ''].map((model) =>
          balance(target, { tuning: { build: { model } } }),
        );
      });
      assert.deepEqual(labels, [
        'Antigravity · 5 h 21%',
        'Antigravity · 5 h 73%',
        'Antigravity · saldo desconhecido',
      ]);
    });
    await check('resultado da entrega: só a pessoa marca, e só depois do fim', async () => {
      await versions('a1', 'a1');
      const mark = p.locator('#run-useful');
      assert.equal(await mark.inputValue(), '');
      await mark.selectOption({ label: 'Descartado' });
      assert.deepEqual(await p.evaluate(() => recorded.at(-1)), {
        op: 'team',
        id: 1,
        text: 'useful',
        run: finished(full).start,
        useful: 'discarded',
      });
      await mark.selectOption('');
      assert.equal(await p.evaluate(() => recorded.at(-1).useful), null);
      await p.evaluate(() => {
        const r = projects[0].runs[0];
        r.useful = 'partial';
        runReport();
      });
      assert.equal(await mark.inputValue(), 'partial');
      assert.match(await p.innerText('.run-learn'), /Aproveitado 0 · Em parte 1 · Descartado 0/);
      await p.evaluate(() => {
        projects[0].runs[0].end = null;
        runReport();
      });
      assert.equal(await mark.count(), 0);
      await p.evaluate(() => dismiss());
    });
    // Cartão de repasse.
    const openPass = (setup = '') =>
      p.evaluate(
        ([setup]) => {
          if (dialog.open) dismiss();
          if (!sessions.size)
            receive({ type: 'started', id: 1, sid: 50, agent: 'codex', edit: false });
          const rows = { claude: [{ label: '5 h', left: 62 }], agy: [] };
          window.availableRows = (id) => rows[id] || [];
          if (setup) receive({ type: 'state', ...structuredClone(fixture), memory: setup });
          passDialog(50);
        },
        [setup],
      );
    await check('cartão tem os seis campos do roadmap e omite os vazios', async () => {
      await openPass();
      await p.locator('#result-template').click();
      assert.deepEqual(
        await p.locator('#pass-card textarea').evaluateAll((all) => all.map((x) => x.id.slice(5))),
        ['goal', 'decision', 'result', 'evidence', 'pending', 'next'],
      );
      await p.fill('#card-next', 'Testar a virada');
      await p.fill('#card-decision', 'Usar data local');
      await p.fill('#card-pending', 'Fuso do servidor');
      assert.equal(
        await p.inputValue('#summary'),
        'Histórico (apenas referência) — Decisões — Usar data local | Pendências — Fuso do servidor | Próximo passo (nova instrução) — Testar a virada',
      );
    });
    await check('cartão cheio cabe na janela pequena com os botões à vista', async () => {
      await p.setViewportSize({ width: 1000, height: 640 });
      const box = await p.locator('#pass-next').boundingBox();
      const frame = await p.locator('dialog').boundingBox();
      assert.ok(frame.y >= 0 && frame.y + frame.height <= 640, JSON.stringify(frame));
      assert.ok(box.y + box.height <= 640, 'botão em ' + JSON.stringify(box));
      await p.setViewportSize({ width: 1320, height: 830 });
    });
    await check('ao passar, mostra saldo do destino e a memória da pasta', async () => {
      await openPass({ state: 'inherited', folder: 'D:\\Exemplo', project: 'mestre' });
      assert.match(await p.innerText('dialog'), /Memória herdada de Exemplo · mestre/);
      await p
        .locator('#destination')
        .selectOption({ label: 'Claude Code · nova sessão em revisão' });
      assert.match(await p.innerText('#pass-balance'), /Claude Code · 5 h 62%/);
      await p
        .locator('#destination')
        .selectOption({ label: 'Antigravity · nova sessão em revisão' });
      assert.match(await p.innerText('#pass-balance'), /Antigravity · saldo desconhecido/);
      await p.evaluate(() => dismiss());
    });
    await check('terminal estreito não entrega identidade cortada', async () => {
      const seen = await p.evaluate(() => {
        const id = '01a29c55-49c7-753e-b0f6-e8fefcb3c25c';
        return [120, 60, 36, 35, 20].map((width) => {
          recorded.length = 0;
          const line = (id + ' · gpt · 80%').slice(0, width);
          codexFooter({
            sid: 3,
            term: {
              rows: 1,
              buffer: { active: { baseY: 0, getLine: () => ({ translateToString: () => line }) } },
            },
          });
          return recorded
            .filter((m) => m.op === 'codex_thread')
            .map((m) => m.text === id)
            .join();
        });
      });
      assert.deepEqual(seen, ['true', 'true', 'true', '', '']);
    });
    await check('com duas IAs lado a lado, o rodapé do Codex quebra em linhas e o número ainda é lido', async () => {
      const id = '01a29c55-49c7-753e-b0f6-e8fefcb3c25c', other = '01a29c55-49c7-753e-b0f6-000000000001';
      const read = (rows) =>
        p.evaluate((rows) => {
          recorded.length = 0;
          codexFooter({ sid: 3, term: { rows: rows.length, buffer: { active: { baseY: 0, getLine: (y) => ({ translateToString: () => rows[y] }) } } } });
          return recorded.filter((m) => m.op === 'codex_thread').map((m) => m.text).join();
        }, rows);
      const line = '─'.repeat(54);
      // Codex 0.177 em 54 colunas, como apareceu no app.
      const foot = [`  ${id} · GPT-6.3-Astra`, '  medium · Context 100% left', '  ← for agents              ⚠ 2 warnings · f2 to view'];
      assert.equal(await read(['  resposta', line, '› Ask Codex to do anything', line, ...foot]), id);
      assert.equal(await read(['  resposta', '› Ask Codex to do anything', '', ...foot]), id);
      // Número citado na conversa ou digitado no campo não é rodapé.
      assert.equal(await read([`  ${other} · citado`, line, '› pergunta', line, '  modelo']), '');
      assert.equal(await read(['texto', `  ${other}`, '› 1. Trocar de modelo', '  2. Manter', '']), '');
      assert.equal(await read([`  ${other}`, 'a', 'b', 'c', 'd', 'e', 'f']), '');
    });

    assert.equal(failures.length, 0, '\n' + failures.join('\n'));
    console.log('PASS escopo da memória e procedência da medição');
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
