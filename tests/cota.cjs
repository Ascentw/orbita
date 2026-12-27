'use strict';
// Aviso de volta da cota: só com limite zerado e horário informado, e nunca consulta sozinho.
const { chromium } = require('playwright-core'),
  assert = require('node:assert/strict'),
  path = require('node:path'),
  { pathToFileURL } = require('node:url');
const minute = 60000,
  hour = 60 * minute;
(async () => {
  const browser = await chromium.launch({
    executablePath: process.env.ProgramFiles + '\\Google\\Chrome\\Application\\chrome.exe',
    headless: true,
  });
  const failures = [];
  try {
    const p = await browser.newPage({
      viewport: { width: 1200, height: 740 },
      timezoneId: 'America/Sao_Paulo',
    });
    p.setDefaultTimeout(2500);
    p.on('pageerror', (e) => failures.push(e.message));
    await p.clock.install({ time: new Date('2026-12-22T13:20:00-03:00') });
    await p.addInitScript(() => {
      const fixture = {
        store: { projects: [{ id: 1, name: 'Loja', path: 'D:\\Exemplo\\Loja' }], last: 1, font: 15 },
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
          if (m.op === 'ready')
            setTimeout(() => receive({ type: 'state', ...structuredClone(fixture) }), 3);
        },
      };
    });
    await p.goto(pathToFileURL(path.resolve(__dirname, '../web/index.html')).href);
    await p.clock.runFor(200);
    await p.evaluate(() => {
      receive({ type: 'started', id: 1, sid: 1, agent: 'claude', edit: false });
      tab(1);
    });
    await p.clock.runFor(200);
    const back = p.locator('footer [data-action=quota-back]');
    const read = (id, rows) => p.evaluate(([id, rows]) => quotaUpdate(id, rows), [id, rows]);
    const now = () => p.evaluate(() => Date.now());
    // Pula o tempo, como um PC que dormiu, e deixa o relógio do app olhar uma vez.
    const pass = async (ms) => {
      await p.clock.fastForward(ms - 16000);
      await p.clock.runFor(16000);
    };
    const ops = (op) => p.evaluate((op) => sent.filter((m) => m.op === op).map((m) => m.text), op);
    const away = (yes) =>
      p.evaluate((yes) => {
        if (yes) document.hasFocus = () => false;
        else delete document.hasFocus;
      }, yes);
    const check = async (name, run) => {
      try {
        await p.evaluate(() => {
          if (dialog.open) dismiss();
          quotaWaits.clear();
          quotaStatus.clear();
          showQuotaBack();
          sent.length = 0;
        });
        await run();
      } catch (e) {
        failures.push(`${name}: ${e.message}`);
      }
    };

    await check('avisa uma vez, um minuto depois da hora marcada', async () => {
      await away(true);
      await read('codex', { window: { left: 0, reset: (await now()) + 40 * minute } });
      await pass(40 * minute + 30000);
      assert.equal(await back.count(), 0, 'cedo demais');
      await pass(minute);
      assert.equal(await back.innerText(), 'Cota do Codex deve ter voltado');
      await pass(10 * minute);
      assert.equal((await ops('ring')).length, 1, 'a barra pisca uma vez só');
      assert.deepEqual(await ops('quota'), [], 'nada é consultado sozinho');
      await away(false);
    });
    await check('clicar confere só aquela IA e encerra o aviso', async () => {
      await read('codex', { window: { left: 0, reset: (await now()) + minute } });
      await pass(3 * minute);
      await back.click();
      assert.deepEqual(await ops('quota'), ['codex']);
      assert.equal(await p.evaluate(() => modal), 'quota');
      assert.equal(await back.count(), 0);
    });
    await check('com o Órbita à vista não pisca nem tira o teclado', async () => {
      await p.locator('.pane .xterm-helper-textarea').focus();
      await read('codex', { window: { left: 0, reset: (await now()) + minute } });
      await pass(3 * minute);
      assert.equal(await back.count(), 1);
      await p.keyboard.type('oi');
      assert.deepEqual(await ops('input'), ['o', 'i']);
      assert.deepEqual(await ops('ring'), []);
    });
    await check('saldo baixo não é cota zerada', async () => {
      await read('codex', { window: { left: 3, reset: (await now()) + minute } });
      await pass(5 * minute);
      assert.equal(await back.count(), 0);
    });
    await check('fração positiva e datas inválidas não disparam avisos', async () => {
      const t = await now();
      await read('codex', { window: { left: 0.5, reset: t + minute } });
      await read('agy', { other_window: { left: 0, reset: '2026-12-32T00:00:00Z' } });
      await pass(3 * minute);
      assert.equal(await back.count(), 0);
      await p.evaluate(() => {
        const now = Date.parse('2027-02-28T23:00:00Z');
        for (const reset of ['2027-02-29T01:00:00Z', now + 7 * 3600000, '2027-03-01T01:00:00'])
          if (resetTime(reset, 'window', now) !== null) throw Error(String(reset));
      });
    });
    await check('leituras parciais preservam bloqueio semanal e saldo de outra família', async () => {
      const t = await now();
      await read('agy', { other_week: { left: 0, reset: t + 3 * hour } });
      await read('agy', { other_window: { left: 0, reset: t + hour } });
      await pass(2 * hour);
      assert.equal(await back.count(), 0);
      await read('agy', { gemini_window: { left: 80 } });
      await pass(hour + 2 * minute);
      assert.match(await back.innerText(), /Claude e GPT/);
    });
    await check('com a semana zerada, a volta das 5 horas não libera nada', async () => {
      const t = await now();
      await read('codex', {
        window: { left: 0, reset: t + hour },
        week: { left: 0, reset: t + 3 * hour },
      });
      await pass(2 * hour);
      assert.equal(await back.count(), 0);
      await pass(hour + 2 * minute);
      assert.equal(await back.count(), 1);
    });
    await check('sem horário não promete aviso', async () => {
      const t = await now();
      await read('codex', { window: { left: 0, reset: t + minute }, week: { left: 0 } });
      await p.evaluate(() => quotaDialog());
      const card = p.locator('.quota-card[data-provider=codex]');
      assert.match(await card.innerText(), /Sem aviso de volta/);
      await pass(5 * minute);
      assert.equal(await back.count(), 0);
    });
    await check('a tela de cotas diz que vai avisar', async () => {
      await read('codex', { window: { left: 0, reset: (await now()) + hour } });
      await p.evaluate(() => quotaDialog());
      const text = await p.locator('.quota-card[data-provider=codex]').innerText();
      assert.match(text, /avisa quando der a hora, se continuar aberto/);
      assert.doesNotMatch(await p.locator('.quota-card[data-provider=agy]').innerText(), /avis/);
    });
    await check('leitura nova com saldo cancela, falha de consulta não', async () => {
      await read('codex', { window: { left: 0, reset: (await now()) + hour } });
      await p.evaluate(() => quotaUpdate('codex', null, 'Sem conexão'));
      await pass(hour + 2 * minute);
      assert.equal(await back.count(), 1);
      await read('codex', { window: { left: 100 } });
      assert.equal(await back.count(), 0);
      await read('codex', { window: { left: 0, reset: (await now()) + hour } });
      await read('codex', { window: { left: 60 } });
      await pass(2 * hour);
      assert.equal(await back.count(), 0);
    });
    await check('os dois saldos do Antigravity contam em separado', async () => {
      const reset = new Date((await now()) + hour).toISOString().slice(0, 19) + 'Z';
      await read('agy', { gemini_window: { left: 80 }, other_window: { left: 0, reset } });
      await pass(hour + 2 * minute);
      assert.equal(await back.innerText(), 'Cota do Claude e GPT no AGY deve ter voltado');
      await read('codex', { window: { left: 0, reset: (await now()) + minute } });
      await pass(3 * minute);
      assert.equal(await back.innerText(), '2 cotas devem ter voltado');
    });
    await check('horário do Claude: entende o claro e recusa o duvidoso', async () => {
      const at = (label, key, from) =>
        p.evaluate(
          ([label, key, from]) => {
            const t = claudeReset(label, key, new Date(from).getTime());
            return t && new Date(t).toISOString();
          },
          [label, key, from],
        );
      const noon = '2026-12-22T12:10:00-03:00';
      const zone = ' (America/Sao_Paulo)';
      assert.equal(await at('3pm' + zone, 'window', noon), '2026-12-22T18:00:00.000Z');
      assert.equal(await at('3:29pm', 'window', noon), '2026-12-22T18:29:00.000Z');
      assert.equal(await at('12am' + zone, 'window', '2026-12-22T21:00:00-03:00'), '2026-12-23T03:00:00.000Z');
      assert.equal(await at('Dec 24, 9am' + zone, 'week', noon), '2026-12-24T12:00:00.000Z');
      assert.equal(await at('Dec 24 at 9am' + zone, 'week', noon), '2026-12-24T12:00:00.000Z');
      assert.equal(await at('Jan 2, 9am' + zone, 'week', '2026-12-29T12:00:00-03:00'), '2027-01-02T12:00:00.000Z');
      for (const [label, key] of [
        ['3pm', 'week'],
        ['3pm (Europe/Lisbon)', 'window'],
        ['11am' + zone, 'window'],
        ['Dec 21, 9am' + zone, 'week'],
        ['Feb 31, 9am' + zone, 'week'],
        ['13pm', 'window'],
        ['3:75pm', 'window'],
        ['in 2 hours', 'window'],
        ['tomorrow', 'week'],
      ])
        assert.equal(await at(label, key, noon), null, label);
    });
    await check('o relógio local recusa hora duplicada ou inexistente', async () => {
      const ny = await browser.newPage({ timezoneId: 'America/New_York' });
      try {
        const parse = await p.evaluate(() => [claudeReset.toString(), resetTime.toString()]);
        await ny.addScriptTag({ content: parse.join('\n') });
        assert.deepEqual(await ny.evaluate(() => [
          claudeReset('2:30am', 'window', Date.parse('2026-03-08T00:00:00-05:00')),
          claudeReset('1:30am', 'window', Date.parse('2026-11-01T00:00:00-04:00')),
        ]), [null, null]);
      } finally {
        await ny.close();
      }
    });
    await check('Claude lido na tela também avisa', async () => {
      await p.clock.setSystemTime(new Date('2026-12-23T13:20:00-03:00'));
      await p.evaluate(() =>
        quotaUpdate('claude', claudeRows('Current session\n 100% used\n Resets 3pm (America/Sao_Paulo)')),
      );
      await pass(100 * minute + 30000);
      assert.equal(await back.count(), 0);
      await pass(minute);
      assert.equal(await back.innerText(), 'Cota do Claude Code deve ter voltado');
    });

    await check('rodapé cheio cabe na janela mínima', async () => {
      await p.setViewportSize({ width: 800, height: 560 });
      const reset = new Date((await now()) + minute).toISOString().slice(0, 19) + 'Z';
      await read('agy', { other_window: { left: 0, reset } });
      await p.evaluate(() => {
        receive({ type: 'started', id: 1, sid: 2, agent: 'codex', edit: false });
        tab(1);
        attend(sessions.get(2), 'called');
      });
      await pass(3 * minute);
      const cut = await p.evaluate(() => {
        const bar = $('footer').getBoundingClientRect();
        return [...$('footer').querySelectorAll('button')]
          .filter((b) => {
            const r = b.getBoundingClientRect();
            return r.right > bar.right || r.bottom > bar.bottom || r.top < bar.top;
          })
          .map((b) => b.textContent);
      });
      if (process.env.FOTO) await p.screenshot({ path: process.env.FOTO + '-minima.png' });
      assert.deepEqual(cut, []);
      assert.equal(await back.innerText(), 'Cotas');
      assert.match(await back.getAttribute('title'), /^Cota do Claude e GPT no AGY deve ter voltado/);
      await p.setViewportSize({ width: 1200, height: 740 });
    });

    // A 2.1.356 passou a listar embaixo o que gasta a cota. A página ficou mais alta que o
    // terminal escondido, e os limites, que ficam no topo, saíam da tela antes da leitura.
    const TOP = '\x1b[2J\x1b[H  Current session\r\n  ██ 5% used\r\n  Resets 2pm (America/Sao_Paulo)\r\n\r\n  Current week (all models)\r\n  ████ 82% used\r\n  Resets Dec 26, 4am (America/Sao_Paulo)\r\n';
    const list = (n) => Array.from({ length: n }, (_, i) => `  Item ${i} da lista    ${i % 9}%`).join('\r\n') + '\r\n  esc to close';
    const meterSend = (s) => p.evaluate((s) => receive({ type: 'meter', id: meter.id, bytes: [...new TextEncoder().encode(s)] }), s);
    const ask = async () => {
      await p.evaluate(() => { quotaDialog(); queryQuota('claude'); });
      await p.clock.runFor(50);
      await meterSend(TOP);
      // A animação redesenha a tela sem parar enquanto a lista não chega.
      for (let i = 0; i < 12; i++) {
        await p.clock.runFor(150);
        await meterSend('*');
      }
    };
    const result = async () => {
      await p.clock.runFor(1000);
      return p.evaluate(() => { const s = quotaStatus.get('claude'); return { window: s.data?.window?.left, week: s.data?.week?.left, error: s.error || null, open: !!meter }; });
    };
    await check('lista comprida embaixo dos limites do Claude', async () => {
      await ask();
      await meterSend('\r\n' + list(55));
      assert.deepEqual(await result(), { window: 95, week: 18, error: null, open: false });
    });
    await check('lista maior que qualquer terminal', async () => {
      await ask();
      await meterSend('\r\n' + list(400));
      assert.deepEqual(await result(), { window: 95, week: 18, error: null, open: false });
    });
    await check('/usage comprido aberto no terminal ativo', async () => {
      const put = (s) => p.evaluate((s) => new Promise((ok) => active().term.write(s, ok)), s);
      const capture = () => p.evaluate(() => { actions['capture-meter'](); const s = quotaStatus.get('claude'); return { window: s.data?.window?.left, error: !!s.error }; });
      await put(TOP.replace('5% used', '40% used') + TOP.slice(7).replace('\x1b[H', '') + list(70));
      assert.deepEqual(await capture(), { window: 95, error: false });
      // Com a tela de cotas já fechada, um número antigo lá em cima não vale.
      await put('\r\n' + Array.from({ length: 60 }, (_, i) => 'conversa ' + i).join('\r\n'));
      assert.deepEqual(await capture(), { window: undefined, error: true });
    });

    if (process.env.FOTO) {
      await p.screenshot({ path: process.env.FOTO + '-rodape.png' });
      await read('codex', { window: { left: 0, reset: (await now()) + hour }, week: { left: 44 } });
      await read('claude', { window: { left: 0, label: 'in 2 hours' } });
      await p.evaluate(() => quotaDialog());
      await p.screenshot({ path: process.env.FOTO + '-cotas.png' });
    }
    assert.equal(failures.length, 0, '\n' + failures.join('\n'));
    console.log('PASS cota: hora marcada, semana zerada, sem horário, Claude, AGY e clique');
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
