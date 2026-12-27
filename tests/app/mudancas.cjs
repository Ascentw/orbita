'use strict';
// Mudanças no app de verdade: a IA altera um arquivo, a pessoa vê, comenta a linha e devolve.
// O pedido chega uma vez, só depois do Enter, e a pasta fica igual, inclusive por dentro do Git.
const { prepare, open, allow, clean, wait } = require('./app.cjs'),
  assert = require('node:assert/strict'),
  { execFileSync } = require('node:child_process'),
  { createHash } = require('node:crypto'),
  fs = require('node:fs'),
  path = require('node:path');
function photo(dir, base = dir, out = {}) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, e.name);
    if (e.isDirectory()) photo(file, base, out);
    else out[path.relative(base, file)] = fs.statSync(file).mtimeMs + createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  }
  return out;
}
(async () => {
  const box = prepare('mudancas', ['Loja', 'Sem versão']);
  const root = box.expected.list[0].path;
  const git = (...args) => execFileSync('git', ['-c', 'user.name=Teste', '-c', 'user.email=teste@localhost', ...args], { cwd: root, windowsHide: true, stdio: 'pipe' });
  git('init', '-q');
  fs.writeFileSync(path.join(root, 'filtro.js'), 'function filtra(lista) {\n  return lista;\n}\n');
  git('add', '.');
  git('commit', '-qm', 'base');
  let app;
  try {
    app = await open(box, 9381);
    const p = app.page;
    p.setDefaultTimeout(8000);
    await allow(p);
    await p.evaluate(() => launch(1, 'codex', { edit: true }));
    await p.waitForFunction(() => !busy && sessions.size === 1);
    for (let i = 0; i < 125 && !box.starts().length; i++) await wait(40);
    fs.writeFileSync(path.join(root, 'filtro.js'), 'function filtra(lista) {\n  return lista.filter(Boolean);\n}\n');
    fs.writeFileSync(path.join(root, 'novo é.txt'), 'oi\n');
    const before = photo(root);
    await p.click('header [data-action=changes]');
    await p.waitForFunction(() => reviews.get(1)?.files);
    assert.deepEqual(await p.evaluate(() => reviews.get(1).files.map((f) => [f.name, f.state, f.added, f.removed])), [['filtro.js', 'changed', 1, 1], ['novo é.txt', 'new', 1, 0]]);
    await p.locator('.row-line.in button').first().click();
    await p.keyboard.type('Trate lista nula');
    await p.keyboard.press('Control+Enter');
    if (process.env.CAPTURA) await p.screenshot({ path: process.env.CAPTURA });
    await p.click('[data-action=change-send]');
    await p.waitForFunction(() => modal === 'draft' && dialog.open);
    const text = await p.inputValue('#summary');
    assert.match(text, /filtro\.js, linha 2 “return lista\.filter\(Boolean\);”: Trate lista nula/);
    await p.check('#draft-ready');
    await p.click('#insert');
    await p.waitForFunction(() => !dialog.open);
    await wait(250);
    assert.equal(box.inputs().length, 0, 'enviado antes do Enter');
    assert.match(await p.innerText('.note.sent'), /Inserido às/);
    await p.keyboard.press('Enter');
    for (let i = 0; i < 125 && !box.inputs().length; i++) await wait(40);
    await wait(250);
    assert.deepEqual(box.inputs().map((x) => [x.agent, x.text]), [['codex', text]]);
    assert.deepEqual(photo(root), before, 'a leitura mexeu na pasta');
    // Pasta sem versão salva explica o motivo, em vez de dizer que nada mudou.
    await p.evaluate(() => select(2));
    await p.waitForFunction(() => current === 2);
    await p.click('header [data-action=changes]');
    await p.waitForFunction(() => reviews.get(2)?.error);
    assert.match(await p.innerText('.changes:visible .warn'), /não usa Git|ignora esta pasta/);
    console.log('PASSOU mudancas: viu, comentou, inseriu uma vez e não mexeu na pasta');
  } catch (e) {
    console.error('FALHOU mudancas: ' + e.stack);
    process.exitCode = 1;
  } finally {
    await app?.kill();
    clean(box);
  }
})();
