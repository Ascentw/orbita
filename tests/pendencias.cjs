'use strict';
// Lista do que espera por você, com volta ao ponto do terminal onde a CLI chamou.
// Só o que foi provado vira pedido, falha ou término. O resto é "estado desconhecido".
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
        const fixture = {
          store: {
            projects: ['Loja', 'Agenda'].map((name, i) => ({
              id: i + 1,
              name,
              path: 'D:\\Exemplo\\' + name,
              runs: [],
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
          tasks: {
            broken: false,
            items: {
              2: {
                title: 'Lembretes',
                created: 1,
                owner: 5,
                links: [{ id: 5, agent: 'agy', native: null, edit: false, opened: 1, at: 1 }],
              },
            },
          },
        };
        window.ipc = {
          postMessage(str) {
            const m = JSON.parse(str);
            setTimeout(() => {
              if (m.op === 'select') fixture.store.last = m.id;
              if (['ready', 'select'].includes(m.op))
                receive({ type: 'state', ...structuredClone(fixture) });
            }, 3);
          },
        };
      });
      await p.goto(pathToFileURL(path.resolve(__dirname, '../web/index.html')).href);
      await p.waitForFunction(() => projects.length);
      await p.evaluate(() => {
        [
          [1, 'codex'],
          [1, 'claude'],
          [2, 'agy'],
          [2, 'claude'],
        ].forEach(([id, agent], i) =>
          receive({ type: 'started', id, sid: i + 1, agent, edit: false }),
        );
        receive({ type: 'tasks', tasks: taskBoard, links: { 3: 5 } });
        tab(1);
      });
      await p.waitForFunction(() => sessions.get(1).host.contains(document.activeElement));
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
          terminalBytes(sid, [...new TextEncoder().encode(text)]);
          sessions.get(sid).term.write('', ok);
        }),
      [sid, text],
    );
  const rows = (p) =>
    p.locator('dialog .need-row').evaluateAll((x) => x.map((n) => n.innerText.replace(/\s+/g, ' ')));
  const list = async (p) => {
    // A pergunta é lida logo depois do sino, quando o texto já chegou.
    await p.waitForFunction(() => [...sessions.values()].every((t) => !t.call || t.call.line));
    await p.click('footer [data-action=attention-list]');
  };

  await Promise.all([
    page('separa pedido, falha, término, saída e desconhecido', async (p) => {
      await say(p, 2, 'Rodei os testes.\r\nPosso apagar a tabela antiga? \x07');
      await say(p, 3, 'andando\r\n');
      await p.evaluate(() => {
        sessions.get(2).needAt -= 5 * 60_000;
        sessions.get(1).lastOutput = Date.now() - 600_000;
        receive({ type: 'done', sid: 4, code: 3 });
      });
      await list(p);
      const all = await rows(p);
      assert.equal(all.length, 4);
      assert.match(all[0], /Claude Code.*Loja.*Chamou você.*há 5 min/);
      assert.match(all[0], /Posso apagar a tabela antiga\?/);
      assert.match(all[1], /Agenda.*Terminou com erro.*código 3/);
      const rest = all.slice(2).join('\n');
      assert.match(rest, /Antigravity.*Agenda · Lembretes.*Saída agora/);
      assert.match(rest, /Codex.*Loja.*Última saída há 10 min · estado desconhecido/);
      assert.doesNotMatch(rest, /Terminou|Chamou|pront/i);
    }),
    page('volta ao ponto em que a CLI chamou', async (p) => {
      const lines = (a, n) => Array.from({ length: n }, (_, i) => `${a} ${i}\r\n`).join('');
      await say(p, 2, lines('antes', 120) + 'Qual banco devo usar? \x07\r\n' + lines('depois', 200));
      await list(p);
      await p.locator('.need-row [data-action=attention-go]').first().click();
      assert.equal(await p.locator('dialog[open]').count(), 0);
      await p.waitForFunction(() => {
        const { term, host } = sessions.get(2),
          b = term.buffer.active;
        const seen = Array.from({ length: term.rows }, (_, i) =>
          b.getLine(b.viewportY + i)?.translateToString(true),
        );
        return host.contains(document.activeElement) && seen.some((s) => s?.includes('Qual banco'));
      });
      // O botão do rodapé leva ao mesmo ponto. Pedido ainda na tela não rola nada.
      await p.evaluate(() => tab(1));
      await say(p, 2, 'Agora sim? \x07');
      await p.click('footer [data-action=attention]');
      await p.waitForFunction(() => {
        const b = sessions.get(2).term.buffer.active;
        return active().sid === 2 && b.viewportY === b.baseY;
      });
    }),
    page('visto não é respondido', async (p) => {
      await say(p, 2, 'Sigo? \x07');
      await p.click('footer [data-action=attention]');
      await p.waitForFunction(() => sessions.get(2).host.contains(document.activeElement));
      await p.evaluate(() => tab(1));
      assert.equal(await p.locator('footer [data-action=attention]').count(), 0);
      await list(p);
      assert.match((await rows(p))[0], /Claude Code.*sem resposta sua/);
      await p.locator('.need-row [data-action=attention-go]').first().click();
      await p.waitForFunction(() => sessions.get(2).host.contains(document.activeElement));
      await p.keyboard.press('Enter');
      await p.evaluate(() => tab(1));
      await list(p);
      assert.doesNotMatch((await rows(p)).join('\n'), /resposta/);
    }),
    page('lista aberta acompanha e mantém o foco', async (p) => {
      await list(p);
      const third = p.locator('.need-row [data-action=attention-go][data-id="3"]');
      await third.focus();
      await say(p, 2, 'Posso? \x07');
      assert.match((await rows(p))[0], /Chamou você/);
      // Pela página: a lista se redesenha, e o botão achado antes já não é o da tela.
      assert.equal(await p.evaluate(() => document.activeElement.dataset.id), '3');
    }),
    page('texto da CLI nunca vira comando na tela e segredo some', async (p) => {
      await say(p, 2, 'Usar <img src=x onerror=boom()> com senha=ISCA123? \x07');
      await list(p);
      const row = p.locator('.need-row').first();
      assert.equal(await row.locator('img[src=x]').count(), 0);
      assert.doesNotMatch(await row.innerText(), /ISCA123/);
    }),
    page('na grade, vai ao terminal sem desmontar', async (p) => {
      await p.evaluate(() => {
        grid = [1, 2, 3];
        gridFocus = 1;
        draw();
      });
      await p.keyboard.press('Control+k');
      assert.equal(await p.evaluate(() => finder.hidden), false);
      await say(p, 3, 'Continuo? \x07');
      await list(p);
      await p.locator('.need-row [data-action=attention-go]').first().click();
      await p.waitForFunction(() => sessions.get(3).host.contains(document.activeElement));
      assert.deepEqual(await p.evaluate(() => [grid.length, gridFocus]), [3, 3]);
    }),
    page(
      'cabe na janela mínima e some sem sessões',
      async (p) => {
        await say(p, 2, 'Posso apagar '.repeat(12) + '? \x07');
        await list(p);
        const wide = await p.evaluate(() => {
          const right = dialog.getBoundingClientRect().right;
          return [...dialog.querySelectorAll('.need-row, .need-row *')].filter(
            (n) => n.getBoundingClientRect().right > right,
          ).length;
        });
        assert.equal(wide, 0);
        await p.evaluate(() => {
          dismiss();
          [1, 2, 3, 4].forEach(removeSession);
        });
        assert.equal(await p.locator('footer [data-action=attention-list]').count(), 0);
      },
      { width: 800, height: 560 },
    ),
  ]);
  await browser.close();
  if (failures.length) {
    console.error(failures.join('\n'));
    process.exit(1);
  }
  console.log('PASS pendências: 7 cenários');
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
