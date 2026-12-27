'use strict';
// Duas passagens seguidas para a mesma IA, no app de verdade: a segunda leva só o que mudou,
// chega uma vez, e o texto do cartão não fica em nenhum arquivo depois de fechar.
const { prepare, open, allow, clean, wait } = require('./app.cjs'),
  assert = require('node:assert/strict'),
  fs = require('node:fs'),
  path = require('node:path');
const mark = 'FiltroXilofone';
/// Procura o texto cru, em UTF-8 e UTF-16. O WebView2 apaga temporários durante a leitura.
function leaked(dir, found = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, e.name);
    if (e.isDirectory()) leaked(file, found);
    else if (e.isFile()) {
      let bytes;
      try {
        bytes = fs.readFileSync(file);
      } catch (error) {
        if (error.code === 'ENOENT') continue;
        throw error;
      }
      if (bytes.includes(mark) || bytes.includes(Buffer.from(mark, 'utf16le'))) found.push(e.name);
    }
  }
  return found;
}
(async () => {
  const box = prepare('continuidade', ['Loja']);
  let app;
  try {
    app = await open(box, 9379);
    let p = app.page;
    p.setDefaultTimeout(6000);
    await allow(p);
    const until = async (what, ready) => {
      for (let i = 0; !ready(); i++) {
        if (i > 150) throw new Error('esperando ' + what);
        await wait(40);
      }
    };
    const insert = async () => {
      await p.locator('#draft-ready').check();
      const preview = await p.locator('#summary').inputValue();
      const before = box.inputs().length;
      await p.locator('#insert').click();
      await p.waitForFunction(() => !dialog.open);
      await wait(250);
      assert.equal(box.inputs().length, before, 'enviado antes do Enter');
      assert.match(await p.locator('.pane:not([hidden]) .draft:visible').first().innerText(), /Inserido, sem enviar/);
      await p.keyboard.press('Enter');
      await until('entrega', () => box.inputs().length > before);
      await wait(200);
      const got = box.inputs().slice(before);
      assert.deepEqual(got.map((x) => [x.agent, x.text]), [['claude', preview]]);
      await p.locator('.draft:visible').getByRole('button', { name: 'Sim' }).click();
      return got[0];
    };
    await p.evaluate(() => start(agent('codex')));
    await until('origem', () => box.starts().length === 1);
    await p.waitForFunction(() => !busy && sessions.size === 1);
    await p.evaluate(() => passDialog(active().sid));
    await p.locator('#result-template').click();
    const card = { goal: mark + ' por período', decision: 'Usar a data local', result: 'Pronto', evidence: '12 passaram', pending: 'Fuso', next: 'Revisar' };
    for (const [id, text] of Object.entries(card)) await p.locator('#card-' + id).fill(text);
    await p.locator('#destination').selectOption({ label: 'Claude Code · nova sessão em revisão' });
    await p.locator('#pass-next').click();
    await until('destino', () => box.starts().length === 2);
    await p.waitForFunction(() => [...sessions.values()].some((t) => t.draft));
    await p.evaluate(() => reviewDraft([...sessions.values()].find((t) => t.draft).sid));
    const one = await insert();
    assert.ok(one.text.includes(mark));

    await p.evaluate(() => passDialog([...sessions.values()].find((t) => t.agent === 'codex').sid));
    await p.locator('#destination').selectOption({ index: await p.locator('#destination option').evaluateAll((n) => n.findIndex((o) => /^Claude Code · #/.test(o.textContent))) });
    assert.equal(await p.locator('#pass-delta').isChecked(), true);
    await p.locator('#card-pending').fill('');
    await p.locator('#card-next').fill('Publicar');
    await p.locator('#pass-next').click();
    const two = await insert();
    assert.equal(two.pid, one.pid);
    assert.equal(two.text, 'Atualização do cartão anterior (apenas referência) — Pendências — nenhuma agora | Próximo passo (nova instrução) — Publicar');
    assert.equal(box.starts().length, 2, 'nenhuma sessão a mais');

    await app.kill();
    // O WebView2 segura arquivos por alguns instantes depois de fechar. Pular um deles
    // esconderia um vazamento, então a busca recomeça até ler todos.
    let found;
    for (let i = 0; !found; i++) {
      try {
        found = leaked(box.base);
      } catch (e) {
        if (i > 40 || !['EBUSY', 'EPERM'].includes(e.code)) throw e;
        await wait(250);
      }
    }
    // O registro da CLI de mentira guarda o que recebeu: prova que a busca acha o texto.
    assert.deepEqual(found, ['registro.log'], 'o texto do cartão ficou no disco');
    app = await open(box, 9379);
    p = app.page;
    p.setDefaultTimeout(6000);
    await p.evaluate(() => start(agent('codex')));
    await p.waitForFunction(() => sessions.size === 1);
    await p.evaluate(() => passDialog(active().sid));
    assert.equal(await p.locator('#pass-card').isVisible(), false);
    console.log('PASS continuidade: segunda passagem só com a diferença, uma entrega cada, nada do cartão no disco');
  } finally {
    await app?.kill();
    clean(box);
  }
})().catch((e) => {
  console.error(process.env.DETALHE ? e.stack : e.message);
  process.exit(1);
});
