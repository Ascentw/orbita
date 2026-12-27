'use strict';
// Critério do roadmap: todo número exibido confere, e sem evidência aparece "Sem medição".
// Cada IA grava um registro inventado, no formato dela, enquanto o app real mede a etapa.
const { prepare, open, allow, clean, wait, tellAgy } = require('./app.cjs'),
  assert = require('node:assert/strict'),
  fs = require('node:fs'),
  path = require('node:path'),
  { randomBytes } = require('node:crypto');
const uuid = (version) => {
  const h = Date.now().toString(16).padStart(12, '0') + randomBytes(10).toString('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${version}${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
};
const usage = { input_tokens: 120, output_tokens: 30 };
// Como cada CLI diz ao app qual conversa abriu, e onde grava a contagem.
const kinds = {
  claude: {
    shown: 'Claude Code 2.1.99 · 1 resposta · modelo-a',
    begin: ({ start }) => start.text.match(/--session-id (\S+)/)[1],
    file: (home, id, cwd) =>
      path.join(home, '.claude/projects', cwd.replace(/[^a-z0-9]/gi, '-'), id + '.jsonl'),
    rows: (id) => [
      {
        type: 'assistant',
        sessionId: id,
        version: '2.1.99',
        message: { id: 'm1', model: 'modelo-a', usage },
      },
    ],
  },
  codex: {
    shown: 'Codex 0.150.2 · 1 resposta · modelo-a',
    begin: async ({ page }) => {
      const id = uuid('7');
      await page.evaluate((id) => {
        const { term } = [...sessions.values()].at(-1);
        term.write(`\x1b[${term.rows};1H${id} · modelo-a`);
      }, id);
      return id;
    },
    file: (home, id) => {
      const [y, m, d] = new Date().toISOString().slice(0, 10).split('-');
      return path.join(home, '.codex/sessions', y, m, d, `rollout-x-${id}.jsonl`);
    },
    rows: (id, cwd) => [
      { type: 'session_meta', payload: { id, cwd, cli_version: '0.150.2' } },
      { type: 'turn_context', payload: { model: 'modelo-a' } },
      {
        type: 'event_msg',
        payload: {
          type: 'token_count',
          info: { total_token_usage: { ...usage, total_tokens: 150 } },
        },
      },
    ],
  },
  agy: {
    shown: 'Antigravity · versão desconhecida · 1 resposta · modelo-a',
    begin: ({ start }) => {
      const id = uuid('4');
      tellAgy(start, id);
      return id;
    },
    file: (home, id) =>
      path.join(
        home,
        '.gemini/antigravity-cli/brain',
        id,
        '.system_generated/logs/transcript.jsonl',
      ),
    rows: () => [
      {
        type: 'PLANNER_RESPONSE',
        source: 'MODEL',
        status: 'DONE',
        step_index: 1,
        model: 'modelo-a',
        ...usage,
      },
    ],
  },
};
(async () => {
  const box = prepare('medicao', ['Loja']);
  const failures = [];
  let app;
  try {
    app = await open(box, 9347);
    let page = app.page;
    page.setDefaultTimeout(7000);
    await allow(page);
    const cwd = await page.evaluate(() => projects[0].path);
    for (const [id, kind] of Object.entries(kinds)) {
      try {
        await page.evaluate((lead) => {
          const plan = { lead, advisor: '', build: 'codex', review: 'claude', tuning: {} };
          send('team', 1, 'assist', { kind: 'feature', plan });
        }, id);
        await page.waitForFunction((id) => currentRun() && teamOf().lead === id, id);
        const before = box.starts().length;
        await page.evaluate((id) => {
          send('start', 1, id, { edit: false, role: 'lead', measure: true });
        }, id);
        await page.waitForFunction(() => currentRun()?.live);
        for (let i = 0; box.starts().length === before && i < 80; i++) await wait(40);
        const conversation = await kind.begin({ page, start: box.starts().at(-1) });
        const shown = async () => {
          await page.evaluate(() => measureStage());
          await page.waitForFunction(() => !/Consultando/.test($('#token-status').innerText));
          return [await page.inputValue('#run-tokens'), await page.innerText('#token-status')];
        };
        const empty = await shown();
        assert.equal(empty[0], '', 'número sem evidência');
        assert.match(empty[1], /Sem leitura confiável/);
        const file = kind.file(box.home, conversation, cwd);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(
          file,
          kind
            .rows(conversation, cwd)
            .map((r) => JSON.stringify(r) + '\n')
            .join(''),
        );
        const [tokens, status] = await shown();
        assert.equal(tokens, '150', status);
        assert.ok(status.includes(kind.shown), status);
        await page.locator('#run-next').click();
        await page.waitForFunction(() => currentRun()?.steps.length === 1);
        const step = await page.evaluate(() => currentRun().steps[0]);
        assert.deepEqual(
          [step.tokens, step.measured.input, step.evidence.responses],
          [150, 120, 1],
        );
      } catch (e) {
        failures.push(`${id}: ${e.message.split('\n').slice(0, 3).join(' ')}`);
      }
      await page.evaluate(() => {
        if (dialog.open) dismiss();
        for (const t of [...sessions.values()]) removeSession(t.sid);
        const r = currentRun();
        if (r)
          send('team', 1, 'abandon', { run: r.start, index: r.steps.length + r.checks.length });
      });
      await page.waitForFunction(() => !currentRun());
    }
    // A procedência sobrevive ao fechamento.
    await app.kill();
    app = await open(box, 9347);
    page = app.page;
    const kept = await page.evaluate(() =>
      projects[0].runs.flatMap((r) => r.steps.map((s) => [s.agent, s.tokens, s.evidence.format])),
    );
    if (!failures.length)
      assert.deepEqual(kept, [
        ['claude', 150, 'claude-1'],
        ['codex', 150, 'codex-1'],
        ['agy', 150, 'agy-1'],
      ]);
    assert.equal(failures.length, 0, '\n' + failures.join('\n'));
    console.log(
      'PASS medição: três IAs, número confere, procedência guardada e vazio sem evidência',
    );
  } finally {
    await app?.kill();
    clean(box);
  }
})().catch((e) => {
  console.error(process.env.DETALHE ? e.stack : e.message);
  process.exit(1);
});
