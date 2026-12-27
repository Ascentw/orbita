'use strict';
// Backup das conversas em Configurações. O lado Rust é simulado: aqui o assunto é o que a tela
// pede, quando pede e o que ela diz. A cópia de verdade é provada nos testes do Rust.
const { chromium } = require('playwright-core'),
  assert = require('node:assert/strict'),
  fs = require('node:fs'),
  path = require('node:path'),
  { pathToFileURL } = require('node:url');
const CODE = 'AB12-CD34-EF56-GH78-JK90-MN12-PQ34-RS56',
  DISK = 'E:\\Cofre & <b>cia</b>';
(async () => {
  const shots = path.join(__dirname, 'capturas');
  fs.mkdirSync(shots, { recursive: true });
  const browser = await chromium.launch({
    executablePath: process.env.ProgramFiles + '\\Google\\Chrome\\Application\\chrome.exe',
    headless: true,
  });
  const failures = [];
  let scenarios = 0;
  const page = async (name, run) => {
    scenarios++;
    const p = await browser.newPage({ viewport: { width: 1000, height: 830 } });
    p.setDefaultTimeout(2500);
    p.on('pageerror', (e) => failures.push(`${name}: ${e.message}`));
    try {
      await p.addInitScript(() => {
        window.recorded = [];
        window.answers = {};
        window.empty = { type: 'backup', folder: null, ready: false, points: [], last: null, checked: null, same_disk: null, job: null };
        window.view = { ...empty };
        window.ipc = {
          postMessage(str) {
            const m = JSON.parse(str);
            recorded.push(m);
            setTimeout(() => {
              if (m.op === 'ready')
                receive({ type: 'state', store: { projects: [{ id: 1, name: 'Loja', path: 'D:\\Loja', runs: [] }], last: 1, font: 15 }, agents: [['codex', 'Codex'], ['claude', 'Claude Code'], ['agy', 'Antigravity']].map(([id, name]) => ({ id, name, exe: 'x.exe' })), models: [] });
              if (m.op === 'backup') receive(structuredClone(answers[m.text] || view));
            }, 3);
          },
        };
      });
      await p.goto(pathToFileURL(path.resolve(__dirname, '../web/index.html')).href);
      await p.waitForFunction(() => projects.length);
      await run(p);
    } catch (e) {
      failures.push(`${name}: ${e.message}`);
    } finally {
      await p.close();
    }
  };
  const asked = (p, op) => p.evaluate((op) => recorded.filter((m) => m.op === 'backup' && (!op || m.text === op)), op);
  const done = async (p) => {
    await p.evaluate(({ DISK }) => {
      const made = Date.parse('2026-12-22T19:05:00');
      view = { ...empty, folder: DISK, ready: true, same_disk: false, points: [{ id: '1766441100000-aabbccdd', made }, { id: '1766354700000-aabbccdd', made: made - 864e5 }],
        last: { made, claude: 120, codex: 30, agy: 4, own: 5, bytes: 1.5e9, outside: 7, links: 0, busy: 1, written: 9, failed: [], absent: [] } };
    }, { DISK });
  };
  const open = async (p) => {
    await p.click('[data-action=settings]');
    await p.waitForFunction(() => recorded.some((m) => m.text === 'info'));
    await p.waitForTimeout(30);
  };
  const text = async (p, at = '#backup') => (await p.innerText(at)).replace(/\s+/g, ' ');
  const answer = (p, op, m) => p.evaluate(([op, m]) => { answers[op] = m && { ...view, ...m }; }, [op, m]);
  const tell = (p, m) => p.evaluate((m) => receive({ ...view, ...m }), m);

  await Promise.all([
    page('nada é pedido antes de abrir Configurações, e abrir só pede o resumo', async (p) => {
      assert.equal((await asked(p)).length, 0);
      await open(p);
      assert.deepEqual((await asked(p)).map((m) => m.text), ['info']);
      const said = await text(p);
      assert.match(said, /Nenhuma cópia ainda/);
      assert.match(said, /Claude Code, do Codex e do Antigravity/);
      assert.match(said, /Ficam de fora.*logins.*configurações/);
      assert.equal(await p.locator('[data-action=backup-check]').count(), 0);
      // Mudar outra opção redesenha a janela sem perguntar de novo.
      await p.evaluate(() => settings());
      assert.equal((await asked(p)).length, 1);
    }),
    page('primeira cópia: pasta, código uma vez, confirmação e só então copia', async (p) => {
      await open(p);
      await p.click('[data-action=backup-start]');
      await p.waitForSelector('#backup-path');
      await p.evaluate((path) => { answers.pick = { type: 'backup_picked', path }; }, DISK);
      await p.click('[data-action=backup-pick]');
      await p.waitForFunction((d) => document.querySelector('#backup-path').value === d, DISK);
      // Recusa aparece ali mesmo, sem perder o que foi digitado.
      await answer(p, 'start', { type: 'backup_error', text: 'Esta pasta guarda as conversas originais.' });
      await p.click('#backup-go');
      await p.waitForFunction(() => document.querySelector('#backup-error').textContent.includes('originais'));
      assert.equal(await p.inputValue('#backup-path'), DISK);
      await answer(p, 'start', { code: CODE, code_folder: DISK, same_disk: true });
      await p.press('#backup-path', 'Enter');
      await p.waitForSelector('#backup-code');
      assert.deepEqual((await asked(p, 'start')).map((m) => m.path), [DISK, DISK]);
      assert.equal(await p.innerText('#backup-code'), CODE);
      assert.equal(await p.locator('dialog b', { hasText: 'cia' }).count(), 0, 'caminho não vira HTML');
      assert.match(await text(p, 'dialog'), /mesmo disco.*não contra a perda do disco/);
      await p.screenshot({ path: path.join(shots, 'backup-codigo.png') });
      assert.ok(await p.isDisabled('#backup-confirm'));
      await p.evaluate(() => { document.execCommand = () => { window.copied = document.activeElement.value; return true; }; });
      await p.click('[data-action=backup-copy]');
      assert.equal(await p.evaluate(() => copied), CODE);
      await p.check('#backup-saved');
      await answer(p, 'confirm', { folder: DISK, ready: true, job: { stage: 'list', done: 0, total: 0 } });
      await p.click('#backup-confirm');
      await p.waitForSelector('#backup progress');
      assert.deepEqual((await asked(p, 'confirm')).map((m) => m.saved), [true]);
      assert.equal(await p.evaluate((c) => document.documentElement.innerHTML.includes(c), CODE), false, 'o código sumiu da tela');
      assert.equal((await asked(p, 'forget')).length, 0);
    }),
    page('fechar a janela do código descarta o cofre', async (p) => {
      await open(p);
      await tell(p, { code: CODE, code_folder: DISK });
      await p.waitForSelector('#backup-code');
      await p.keyboard.press('Escape');
      assert.equal((await asked(p, 'forget')).length, 1);
      assert.equal(await p.evaluate((c) => document.documentElement.innerHTML.includes(c), CODE), false);
    }),
    page('última cópia, progresso, cancelar e resultado', async (p) => {
      await done(p);
      await open(p);
      let said = await text(p);
      assert.match(said, /Última cópia: 22\/12\/2026,? 19:05/);
      assert.match(said, /159 arquivos.*1,5 GB/);
      assert.match(said, /1 conversa estava em uso/);
      assert.match(said, /7 itens não reconhecidos/);
      assert.ok(said.includes(DISK));
      assert.doesNotMatch(said, /mesmo disco/);
      await p.locator('#backup').scrollIntoViewIfNeeded();
      await p.screenshot({ path: path.join(shots, 'backup-secao.png') });
      await answer(p, 'start', { job: { stage: 'copy', done: 25, total: 100 } });
      await p.click('[data-action=backup-start]');
      await p.waitForSelector('#backup progress');
      assert.equal((await asked(p, 'start'))[0].path, undefined, 'sem escolher pasta de novo');
      assert.equal(await p.evaluate(() => document.querySelector('#backup progress').value), 0.25);
      assert.equal(await p.locator('[data-action=backup-start]').count(), 0, 'um trabalho por vez');
      // O progresso não rouba o foco nem redesenha o resto da janela.
      await p.focus('[data-action=plus]');
      await tell(p, { job: { stage: 'copy', done: 50, total: 100 } });
      assert.equal(await p.evaluate(() => document.activeElement.dataset.action), 'plus');
      await p.focus('[data-action=backup-cancel]');
      await tell(p, { job: { stage: 'copy', done: 60, total: 100 } });
      assert.equal(await p.evaluate(() => document.activeElement.dataset.action), 'backup-cancel');
      await p.click('[data-action=backup-cancel]');
      assert.equal((await asked(p, 'cancel')).length, 1);
      await tell(p, { done: { kind: 'copy', error: 'Cancelado.' } });
      assert.match(await text(p), /Cancelado\. A última cópia pronta continua como estava/);
      // Terminou com a janela fechada: avisa.
      await p.evaluate(() => dismiss());
      await p.evaluate(() => receive({ ...view, done: { kind: 'copy', result: { ...view.last, failed: [{ path: 'a<i>x</i>.jsonl', why: 'Travado' }] } } }));
      assert.match(await p.innerText('#notice'), /1 arquivo ficou de fora/);
    }),
    page('conferir diz o que falhou, sem esconder nada', async (p) => {
      await done(p);
      await open(p);
      await p.click('[data-action=backup-check]');
      await p.waitForTimeout(20);
      const [cmd] = await asked(p, 'check');
      assert.equal(cmd.point, '1766441100000-aabbccdd');
      await tell(p, { done: { kind: 'check', result: { made: 1, files: 159, failed: [{ path: '.claude\\projects\\a<i>x</i>.jsonl', why: 'Danificado' }] } } });
      const said = await text(p);
      assert.match(said, /1 de 159 arquivos não abriu/);
      await p.locator('#backup details').first().click();
      assert.ok((await text(p)).includes('a<i>x</i>.jsonl'));
      await tell(p, { done: { kind: 'check', result: { made: 1, files: 159, failed: [] } } });
      assert.match(await text(p), /159 arquivos conferidos\. Tudo certo/);
    }),
    page('restaurar: escolhe o ponto, pede o código só se precisar e explica o depois', async (p) => {
      await done(p);
      await open(p);
      await p.click('[data-action=backup-restore]');
      await p.waitForSelector('#backup-point');
      assert.match(await text(p, 'dialog'), /originais não são tocadas.*passo manual/);
      assert.equal(await p.locator('#backup-point option').count(), 2);
      assert.equal(await p.isHidden('#backup-key'), true);
      assert.ok(await p.isDisabled('#backup-go'));
      await p.selectOption('#backup-point', { index: 1 });
      await p.fill('#backup-path', 'D:\\Volta');
      await answer(p, 'restore', { needs_code: 'restore' });
      await p.click('#backup-go');
      await p.waitForSelector('#backup-key:visible');
      assert.equal(await p.inputValue('#backup-path'), 'D:\\Volta');
      await p.fill('#backup-key', CODE);
      await p.screenshot({ path: path.join(shots, 'backup-restaurar.png') });
      await answer(p, 'restore', { job: { stage: 'restore', done: 0, total: 9 } });
      await p.click('#backup-go');
      await p.waitForSelector('#backup progress');
      const sent = await asked(p, 'restore');
      assert.deepEqual([sent[1].point, sent[1].path, sent[1].code], ['1766354700000-aabbccdd', 'D:\\Volta', CODE]);
      assert.equal(await p.evaluate((c) => document.documentElement.innerHTML.includes(c), CODE), false);
      await tell(p, { done: { kind: 'restore', result: { files: 159, rebuilt: 1, failed: [], path: 'D:\\Volta' } } });
      const said = await text(p);
      assert.match(said, /159 arquivos restaurados em D:\\Volta/);
      assert.match(said, /originais não foram tocadas.*CLIs fechadas/);
    }),
    page('outro Windows: aponta para um backup que já existe; disco fora do lugar é dito', async (p) => {
      await open(p);
      await p.click('[data-action=backup-use]');
      await p.fill('#backup-path', DISK);
      await p.evaluate((d) => { answers.use = { ...view, folder: d, ready: true, points: [{ id: '1766441100000-aabbccdd', made: Date.parse('2026-12-22T19:05:00') }] }; }, DISK);
      await p.click('#backup-go');
      await p.waitForSelector('#backup [data-action=backup-restore]');
      assert.match(await text(p), /Última cópia: 22\/12\/2026/);
      await tell(p, { folder: DISK, ready: false, same_disk: null });
      assert.match(await text(p), /Não encontrei o backup nesta pasta/);
      assert.equal(await p.locator('[data-action=backup-restore]').count(), 0);
      assert.equal(await p.locator('[data-action=backup-folder]').count(), 1);
    }),
  ]);
  await browser.close();
  if (failures.length) {
    console.error(failures.join('\n'));
    process.exit(1);
  }
  console.log(`PASS backup: ${scenarios} cenários`);
})();
