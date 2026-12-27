'use strict';
// Trocar o Órbita de uso diário pela versão nova e voltar. Exige o executável antigo em ORBITA_ANTIGA.
// O cadastro antigo não é alterado pela nova, os atalhos chegam inteiros, e voltar mostra o mesmo de antes.
const { prepare, open, clean, allow, wait } = require('./app.cjs'),
  { id, fill, picture, same, importChats } = require('./perfil.cjs'),
  assert = require('node:assert/strict'),
  fs = require('node:fs'),
  path = require('node:path'),
  { createHash } = require('node:crypto');
const NEW = process.env.ORBITA_EXE, OLD = process.env.ORBITA_ANTIGA;
(async () => {
  assert.ok(NEW && OLD, 'Defina ORBITA_EXE e ORBITA_ANTIGA.');
  assert.ok(!process.env.ORBITA_BETA, 'Este ensaio é da edição diária.');
  const box = prepare('volta', ['Loja', 'Agenda']);
  const old = path.join(box.data, 'projetos-v7.dat');
  fs.renameSync(path.join(box.data, 'projetos-v9.dat'), old);
  fill(box);
  const before = picture(box);
  let app;
  const run = async (exe, work) => {
    fs.copyFileSync(exe, box.exe);
    app = await open(box, 9368);
    app.page.setDefaultTimeout(6000);
    const out = await work(app.page);
    await wait(300);
    await app.kill();
    app = null;
    return out;
  };
  const read = (page) =>
    page.evaluate(() => ({
      projects: projects.map((p) => [p.id, p.name, p.path, !!p.pin]),
      chats: chats.map((c) => [c.uuid, c.title, c.project, !!c.pin, !!c.archived]).sort(),
      font,
    }));
  const hash = () =>
    fs.readdirSync(box.data).filter((n) => /^projetos-v[78]/.test(n)).sort()
      .map((n) => n + ' ' + createHash('sha256').update(fs.readFileSync(path.join(box.data, n))).digest('hex'));
  try {
    const first = await run(OLD, async (page) => {
      await importChats(page, 1, 2);
      await importChats(page, 2, 3);
      await page.evaluate(([a, b]) => {
        send('library', 0, a, { action: 'rename', value: 'Nome local' });
        send('library', 0, b, { action: 'pin', value: '' });
        send('rename', 1, 'Loja nova');
        send('pin', 2);
      }, [id(1), id(2)]);
      await page.waitForFunction(() => projects.some((p) => p.name === 'Loja nova') && projects.some((p) => p.pin));
      return read(page);
    });
    assert.equal(first.chats.length, 3);
    const saved = hash();
    assert.ok(saved.length, 'a versão antiga precisa ter gravado o cadastro dela');

    const second = await run(NEW, async (page) => {
      const seen = await read(page);
      // Sem escolha de IAs, nenhuma sessão abre. É o primeiro passo de quem atualiza.
      const blocked = await page.evaluate(() => projects.map((p) => policies[p.id].pending.length > 0));
      await page.evaluate(() => send('start', 1, 'claude', { edit: false }));
      await wait(500);
      assert.equal(box.starts().length, 0);
      await allow(page);
      await page.evaluate(() => send('task_create', 1, 'Vitrine'));
      await page.waitForFunction(() => taskOf(1));
      await page.evaluate((b) => send('task_chat', 1, b), id(2));
      await page.waitForFunction(() => taskOf(1).links.length === 1);
      await page.evaluate((c) => send('claude_forget', 0, c), id(3));
      await page.waitForFunction(() => chats.length === 2);
      assert.deepEqual(blocked, [true, true]);
      return seen;
    });
    assert.deepEqual(second, first, 'a nova precisa mostrar o que havia na antiga');
    assert.deepEqual(hash(), saved, 'a nova não pode alterar o cadastro da antiga');
    assert.ok(fs.existsSync(path.join(box.data, 'projetos-v10.dat')));

    const third = await run(OLD, read);
    assert.deepEqual(third, first, 'voltar precisa mostrar o mesmo de antes');
    const fourth = await run(NEW, (page) => page.evaluate(() => [chats.length, taskOf(1)?.title, taskOf(1)?.links.length, policies[1].pending.length]));
    assert.deepEqual(fourth, [2, 'Vitrine', 1, 0]);
    same(box, before, 'trocar e voltar');
    console.log('PASS volta: atalhos e nomes iguais na nova, cadastro antigo intacto, volta igual, chats das IAs iguais');
  } finally {
    await app?.kill();
    clean(box);
  }
})().catch((e) => {
  console.error(process.env.DETALHE ? e.stack : e.message);
  process.exit(1);
});
