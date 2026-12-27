'use strict';
// Modelo no Colab no app real, com Python, ponte e Codex de mentira. Nenhuma placa, conta ou rede.
// Prepara, entra, liga, abre o Codex, devolve, derruba o app com a placa ligada e reabre.
const { prepare, open, allow, clean, wait, endSessions } = require('./app.cjs'),
  { spawnSync } = require('node:child_process'),
  assert = require('node:assert/strict'),
  fs = require('node:fs'),
  path = require('node:path');
const root = path.resolve(__dirname, '../..');
(async () => {
  const box = prepare('colab', ['Loja']);
  const lab = path.join(box.base, 'lab'),
    python = path.join(box.home, 'AppData/Local/Programs/Python/Python313');
  for (const dir of [lab, python]) fs.mkdirSync(dir, { recursive: true });
  const built = spawnSync('rustc', ['--edition', '2021', '-O', '-o', path.join(python, 'python.exe'), path.join(__dirname, 'colab_falso.rs')]);
  if (built.status !== 0) throw new Error('rustc: ' + (built.error || built.stderr));
  // O app e o vigia herdam esta variável. É ela que separa o ensaio de um Colab de verdade.
  process.env.COLAB_FALSO = lab;
  const scene = (text) => fs.writeFileSync(path.join(lab, 'cenario.txt'), text);
  const calls = (name) =>
    fs.readFileSync(path.join(lab, 'registro.log'), 'utf8').split('\n').filter((l) => l.split(' ')[0] === name);
  const machine = () => fs.existsSync(path.join(lab, 'maquina.txt'));
  const record = path.join(box.data, 'Colab', 'ligada.json');
  scene('');
  let app;
  const start = async (port) => {
    app = await open(box, port);
    app.page.setDefaultTimeout(60000);
    return app.page;
  };
  const click = (page, name) => page.evaluate((name) => dialog.querySelector(`[data-action="${name}"]`).click(), name);
  const phase = (page, name) => page.waitForFunction((name) => (colab.card?.phase ?? '') === name, name);
  const turnOn = async (page) => {
    fs.rmSync(path.join(lab, 'fases'), { force: true });
    await page.evaluate(() => actions.colab());
    await page.waitForFunction(() => dialog.querySelector('[data-action=colab-quote]'));
    await click(page, 'colab-quote');
    await page.waitForFunction(() => dialog.querySelector('[data-action=colab-on]'));
    await click(page, 'colab-on');
  };
  try {
    let page = await start(9381);
    await allow(page);
    assert.equal(await page.evaluate(() => document.querySelector('#colab-live').textContent), '');
    await page.evaluate(() => {
      settings();
      dialog.querySelector('[data-action=colab]').click();
    });
    await page.waitForFunction(() => dialog.querySelector('[data-action=colab-install]'));
    assert.ok(!fs.existsSync(path.join(box.data, 'Colab/ambiente')), 'nada é criado antes do clique');
    await click(page, 'colab-install');
    await page.waitForFunction(() => dialog.querySelector('[data-action=colab-login]'));
    await click(page, 'colab-login');
    await page.waitForFunction(() => dialog.querySelector('.colab-term')?.innerText.includes('Cole o código'));
    await page.evaluate(() => colabLogin.term.paste('4/codigo-de-mentira'));
    await page.evaluate(() => send('colab', 0, 'login_input', { data: '\r' }));
    await page.waitForFunction(() => colab.signed && dialog.querySelector('[data-action=colab-quote]'));

    scene('vaga=nunca');
    await turnOn(page);
    await page.waitForFunction(() => dialog.querySelector('[data-action=colab-insist]'));
    assert.ok(!machine() && !fs.existsSync(record));

    scene('');
    await page.evaluate(() => send('colab', 0, 'unquote'));
    await page.waitForFunction(() => dialog.querySelector('[data-action=colab-quote]'));
    await turnOn(page);
    await phase(page, 'ready');
    await click(page, 'colab-open');
    await page.waitForFunction(() => document.querySelector('.colab-mark')?.textContent === 'Colab');
    for (let i = 0; i < 100 && !box.starts().some((s) => s.agent === 'codex'); i++) await wait(100);
    const codex = box.starts().find((s) => s.agent === 'codex').text;
    for (const part of ['-m gpt-oss-20b', 'model_provider=colab', 'wire_api=responses', 'model_context_window=131072', 'read-only'])
      assert.ok(codex.includes(part), 'faltou ' + part);
    const port = codex.match(/base_url=http:\/\/127\.0\.0\.1:(\d+)\/v1/)[1];
    assert.equal((await fetch(`http://127.0.0.1:${port}/health`)).status, 200);
    assert.ok(!fs.existsSync(path.join(box.home, '.codex/config.toml')), 'a configuração da pessoa não é criada nem mudada');
    // A ligação cai e volta na mesma porta, com a mesma sessão.
    fs.writeFileSync(path.join(lab, 'derruba'), '');
    for (let i = 0; i < 200 && calls('tunel').length < 2; i++) await wait(100);
    await phase(page, 'ready');
    assert.equal((await fetch(`http://127.0.0.1:${port}/health`)).status, 200);
    await page.evaluate(() => actions['colab-off']());
    await click(page, 'colab-off-now');
    await phase(page, '');
    assert.ok(!machine() && !fs.existsSync(record), 'devolvida e esquecida');
    assert.equal(await page.evaluate(() => document.querySelector('.colab-mark').textContent), 'Colab · desligado');
    await endSessions(page);

    // O app cai com a placa ligada. O vigia devolve sozinho.
    await turnOn(page);
    await phase(page, 'ready');
    assert.ok(machine());
    await app.kill();
    app = null;
    for (let i = 0; i < 300 && (machine() || fs.existsSync(record)); i++) await wait(100);
    assert.ok(!machine() && !fs.existsSync(record), 'o vigia devolveu depois da queda');

    page = await start(9381);
    await page.waitForFunction(() => projects.length);
    await wait(500);
    assert.equal(await page.evaluate(() => colab.card), null);
    // Devolução que não se confirma, até a pessoa resolver.
    await turnOn(page);
    await phase(page, 'ready');
    scene('devolver=presa');
    await page.evaluate(() => actions['colab-off']());
    await phase(page, 'unconfirmed');
    assert.ok(await page.evaluate(() => dialog.open && dialog.textContent.includes('não confirmou a devolução')));
    scene('');
    await click(page, 'colab-off');
    await phase(page, '');
    assert.ok(!machine());
    console.log('PASS colab: prepara, entra, sem vaga, liga, Codex, queda da ligação, devolve, vigia e devolução em dúvida');
  } finally {
    await app?.kill();
    // Sem máquina de mentira, qualquer vigia que sobrou termina e solta a pasta.
    scene('');
    for (let i = 0; i < 150 && fs.existsSync(record); i++) await wait(100);
    await wait(500);
    clean(box);
  }
})().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
