'use strict';
// Teste informado, resultado visto no terminal e revisão humana são três coisas.
// O app lê a linha de resumo que a ferramenta imprimiu. Não roda nem garante o teste.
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
        const plan = { lead: 'claude', advisor: '', build: 'codex', review: 'claude', tuning: {} };
        const run = {
          kind: 'feature',
          start: 10,
          end: null,
          approved: false,
          steps: [],
          checks: [],
          live: null,
        };
        window.fixture = {
          store: {
            projects: ['Loja', 'Agenda'].map((name, i) => ({
              id: i + 1,
              name,
              path: 'D:\\Exemplo\\' + name,
              team: { ...plan, stage: i ? 'lead' : 'decision', blocked: false },
              runs: i ? [] : [run],
            })),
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
        window.sent = [];
        window.ipc = {
          postMessage(str) {
            const m = JSON.parse(str);
            sent.push(m);
            setTimeout(() => {
              if (m.op === 'ready') receive({ type: 'state', ...structuredClone(fixture) });
            }, 3);
          },
        };
      });
      await p.goto(pathToFileURL(path.resolve(__dirname, '../web/index.html')).href);
      await p.waitForFunction(() => projects.length);
      await p.evaluate(() =>
        [
          [1, 'codex'],
          [1, 'claude'],
          [2, 'agy'],
        ].forEach(([id, agent], i) =>
          receive({ type: 'started', id, sid: i + 1, agent, edit: false }),
        ),
      );
      await p.evaluate(() => {
        for (const t of list()) markEvidence(t, currentRun());
      });
      await run(p);
    } catch (e) {
      failures.push(`${name}: ${e.message}`);
    } finally {
      await p.close();
    }
  };
  const say = (p, sid, text) =>
    p.evaluate(
      ([sid, text]) =>
        new Promise((ok) => {
          terminalBytes(sid, [...new TextEncoder().encode(text.replaceAll('\n', '\r\n'))]);
          sessions.get(sid).term.write('', ok);
        }),
      [sid, text],
    );
  const verdict = (p) => p.evaluate(() => sent.filter((m) => m.text === 'verdict').at(-1));
  const options = (p) =>
    p.locator('.seen-row').evaluateAll((x) => x.map((n) => n.innerText.replace(/\s+/g, ' ')));

  await Promise.all([
    page('reconhece o resumo de cada ferramenta e nada além', async (p) => {
      const cases = [
        ['test result: ok. 156 passed; 0 failed; 1 ignored; 0 measured', 156, 0],
        ['  ⎿  test result: FAILED. 3 passed; 2 failed; 0 ignored', 3, 2],
        ['======= 1 failed, 12 passed, 2 warnings in 3.21s =======', 12, 1],
        ['12 passed in 0.10s', 12, 0],
        ['2 passed, 1 error in 0.10s', 2, 1],
        ['Tests:       1 failed, 2 skipped, 5 passed, 8 total', 5, 1],
        ['      Tests  2 failed | 5 passed (7)', 5, 2],
        ['      Tests  9 passed (9)', 9, 0],
        ['Passed!  - Failed:     0, Passed:    12, Skipped:     0, Total:    12', 12, 0],
        ['Tests run: 7, Failures: 1, Errors: 1, Skipped: 1', 4, 2],
        ['  14 passing (32ms)\n  2 failing', 14, 2],
        ['  14 passing (32ms)', 14, 0],
        ['# pass 5\n# fail 1  ', 5, 1],
        ['1 failed\n' + '  a.spec.ts\n'.repeat(42) + '2 passed (1.5s)', 2, 1],
        ['ℹ pass 5\nℹ fail 0', 5, 0],
        ['  1 failed\n    [chromium] › a.spec.ts\n  5 passed (3.1s)', 5, 1],
      ];
      const read = (text) =>
        p.evaluate(
          (text) => findResults(text.split('\n')).map((r) => [r.passed, r.failed]),
          text,
        );
      for (const [text, passed, failed] of cases)
        assert.deepEqual(await read(text), [[passed, failed]], text);
      for (const text of [
        'Todos os 12 testes passaram, nenhum falhou.',
        'I ran the suite and 12 passed',
        'passed; failed',
        '# pass 5',
        'Tests  3 passed (4)',
        'Resumo anterior: test result: ok. 9 passed; 0 failed',
        'test result: FAILED. 1 passed; 0 failed',
        'Tests: vou rodar agora',
        'test result: ok. muitos passed; 0 failed',
        '99999999999999999999 passed in 0.10s',
        '0 passed in 0.10s',
      ])
        assert.deepEqual(await read(text), [], text);
    }),
    page('oferece só o que apareceu neste projeto, o mais novo de cada IA primeiro', async (p) => {
      await say(p, 1, 'test result: ok. 3 passed; 0 failed\nmudei o código\ntest result: ok. 8 passed; 0 failed\n');
      await say(p, 2, '12 passed in 0.10s\n');
      await say(p, 3, 'test result: ok. 99 passed; 0 failed\n');
      await p.evaluate(() => testCheck());
      const all = await options(p);
      assert.match(all[0], /Codex.*8 passaram · 0 falharam/);
      assert.match(all[1], /Claude Code.*12 passaram/);
      assert.match(all[2], /Codex.*3 passaram/);
      assert.match(all[3], /Nenhum/);
      assert.equal(all.length, 4);
      assert.equal(await p.locator('.seen-row input:checked').getAttribute('value'), '');
    }),
    page('terminal novo tolera a limpeza inicial do ConPTY', async (p) => {
      await p.evaluate(() => {
        project(1).team.stage = 'build';
        receive({ type: 'started', id: 1, sid: 4, agent: 'codex', role: 'build', edit: false });
      });
      await say(p, 4, '\x1b[2J\x1b[3J\x1b[H2 passed in 0.10s\n');
      assert.deepEqual(await p.evaluate(() => [sessions.get(4).proof.fresh, seenResults().map((r) => r.passed)]), [true, [2]]);
    }),
    page('cursor na origem não torna um terminal usado novo', async (p) => {
      await say(p, 1, '\x1b[3;1H8 passed in 0.10s\x1b[H');
      const mark = () => p.evaluate(() => markEvidence(sessions.get(1), currentRun()));
      const counts = () => p.evaluate(() => seenResults().map((r) => r.passed));
      await mark();
      assert.deepEqual(await counts(), []);
      await say(p, 1, '\x1b[4;1H2 passed in 0.10s\n');
      assert.deepEqual(await counts(), [2]);
      await say(p, 1, '\x1b[?1049h');
      await mark();
      await say(p, 1, '\x1b[?1049l');
      assert.deepEqual(await counts(), []);
    }),
    page('a prova acompanha a rodada, a sessão e a marca no terminal', async (p) => {
      await say(p, 1, '8 passed in 0.10s\n');
      await p.evaluate(() => {
        currentRun().checks.push({ approved: false });
        markEvidence(sessions.get(1), currentRun());
      });
      await say(p, 2, '10 passed in 0.10s\n');
      await say(p, 1, '2 passed in 0.10s\n');
      const counts = () => p.evaluate(() => seenResults().map((r) => r.passed));
      assert.deepEqual(await counts(), [2]);
      await p.evaluate(() => sessions.get(1).proof.mark.dispose());
      assert.deepEqual(await counts(), []);
      await p.evaluate(() => currentRun().start++);
      assert.deepEqual(await counts(), []);
    }),
    page('trocar de resultado ou editar exige nova conferência', async (p) => {
      await say(p, 1, '3 passed in 0.10s\n8 passed in 0.10s\n');
      await p.evaluate(() => testCheck());
      const choices = p.locator('.seen-row');
      await choices.first().click();
      await p.check('#run-confirm');
      await choices.nth(1).click();
      assert.equal(await p.inputValue('#run-passed'), '3');
      assert.equal(await p.isChecked('#run-confirm'), false);
      await p.check('#run-confirm');
      await p.fill('#run-passed', '6');
      assert.equal(await p.isChecked('#run-confirm'), false);
      await choices.last().click();
      assert.equal(await p.inputValue('#run-passed'), '6');
      assert.equal(await p.inputValue('#run-failed'), '');
    }),
    page('escolher preenche o vazio, sem apagar o que você digitou', async (p) => {
      await say(p, 1, 'test result: ok. 8 passed; 0 failed\n');
      await p.evaluate(() => testCheck());
      await p.fill('#run-passed', '9');
      await p.locator('.seen-row').first().click();
      assert.deepEqual(
        [await p.inputValue('#run-passed'), await p.inputValue('#run-failed')],
        ['9', '0'],
      );
      assert.match(await p.innerText('#test-detail'), /não batem/);
      assert.equal(await p.locator('#run-approve').isDisabled(), true, 'ver não é aprovar');
      await p.check('#run-confirm');
      await p.click('#run-approve');
      const m = await verdict(p);
      assert.deepEqual(m.seen, { agent: 'codex', passed: 8, failed: 0 });
      assert.deepEqual([m.passed, m.failed, m.approved], [9, 0, true]);
    }),
    page('falha vista impede aprovar, mas segue no pedido de ajuste', async (p) => {
      await say(p, 1, 'test result: FAILED. 7 passed; 1 failed\n');
      await p.evaluate(() => testCheck());
      await p.fill('#run-passed', '8');
      await p.fill('#run-failed', '0');
      await p.locator('.seen-row').first().click();
      assert.equal(await p.locator('#run-confirm').isDisabled(), true);
      await p.click('#run-adjust');
      const m = await verdict(p);
      assert.deepEqual([m.approved, m.seen.failed], [false, 1]);
    }),
    page('sem resumo no terminal, funciona como antes', async (p) => {
      await p.evaluate(() => testCheck());
      assert.equal(await p.locator('.seen-row').count(), 0);
      assert.match(await p.innerText('dialog'), /Nenhum resumo de teste/);
      await p.fill('#run-passed', '2');
      await p.fill('#run-failed', '0');
      await p.check('#run-confirm');
      await p.click('#run-approve');
      assert.equal((await verdict(p)).seen, null);
    }),
    page('o relatório separa informado, visto e revisão', async (p) => {
      await p.evaluate(() => {
        const at = Date.now();
        fixture.store.projects[0].runs[0].checks = [
          { passed: 8, failed: 0, approved: false, at, version: null, seen: { agent: 'codex', passed: 7, failed: 1 } },
          { passed: 8, failed: 0, approved: true, at: at + 1, version: null, seen: null },
        ];
        receive({ type: 'state', ...structuredClone(fixture) });
        runReport();
      });
      const text = (await p.locator('.run-checks .proof').allInnerTexts()).map((s) =>
        s.replace(/\s+/g, ' '),
      );
      assert.match(text[0], /Informado.*8 passaram · 0 falharam/);
      assert.match(text[0], /Visto no terminal.*Codex.*7 passaram · 1 falhou/);
      assert.match(text[0], /não batem/);
      assert.match(text[0], /Sua revisão.*Ajuste pedido/);
      assert.match(text[1], /Visto no terminal.*Não registrado/);
      assert.match(text[1], /Sua revisão.*Aprovado/);
    }),
    page(
      'cabe na janela mínima',
      async (p) => {
        await say(p, 1, Array.from({ length: 9 }, (_, i) => `${i + 1} passed in 0.10s\n`).join(''));
        await p.evaluate(() => testCheck());
        assert.equal(await p.locator('.seen-row').count(), 5, 'quatro resultados e Nenhum');
        const wide = await p.evaluate(() => {
          const box = dialog.getBoundingClientRect();
          return [...dialog.querySelectorAll('.seen-row, .seen-row *')].filter(
            (n) => n.getBoundingClientRect().right > box.right,
          ).length;
        });
        assert.equal(wide, 0);
      },
      { width: 800, height: 560 },
    ),
  ]);
  await browser.close();
  if (failures.length) {
    console.error(failures.join('\n'));
    process.exit(1);
  }
  console.log('PASS provas: 11 cenários');
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
