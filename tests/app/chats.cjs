'use strict';
// Os chats são da pessoa e de cada CLI. O Órbita lê e guarda atalhos, sem gravar, mover nem apagar
// nada nas pastas delas. Perfil inventado com as três IAs, todos os comandos que tocam em chats,
// uma queda no meio, e no fim cada arquivo é comparado byte a byte, com a data.
const { prepare, open, allow, clean, wait, endSessions } = require('./app.cjs'),
  { id, fill, picture, same: compare, importChats } = require('./perfil.cjs'),
  assert = require('node:assert/strict');
(async () => {
  const box = prepare('chats', ['Loja', 'Agenda']);
  let app, page;
  const boot = async () => {
    app = await open(box, 9367);
    page = app.page;
    page.setDefaultTimeout(6000);
  };
  fill(box);
  const before = picture(box),
    same = (when) => compare(box, before, when);
  assert.ok(Object.keys(before).filter((n) => n.endsWith('.jsonl')).length >= 9, 'o perfil inventado precisa ter os chats');
  try {
    await boot();
    await allow(page);
    // Importar pelas duas pastas, como na tela.
    await importChats(page, 1, 2);
    await importChats(page, 2, 3);
    same('importar');

    // Organizar vale só dentro do Órbita.
    const [a, b, c] = [id(1), id(2), id(3)];
    await page.evaluate(([a, b]) => {
      send('library', 0, a, { action: 'rename', value: 'Nome local' });
      send('library', 0, b, { action: 'pin', value: '' });
      send('library', 0, '', { action: 'archive', value: [b] });
      send('library', 0, '', { action: 'sort', value: 'az' });
      send('rename', 1, 'Loja nova');
      send('claude_refresh');
    }, [a, b]);
    await page.waitForFunction((a) => chats.some((c) => c.uuid === a && c.title === 'Nome local') && project(1).name === 'Loja nova', a);
    await page.evaluate((b) => send('library', 0, '', { action: 'unarchive', value: [b] }), b);
    await page.evaluate((a) => send('claude_excerpt', 1, a, { request: 1 }), a);
    await wait(500);
    same('organizar');

    // Incluir na tarefa, retomar, continuar em cópia, e derrubar o app com as sessões abertas.
    await page.evaluate(() => send('task_create', 1, 'Vitrine'));
    await page.waitForFunction(() => taskOf(1));
    await page.evaluate((b) => send('task_chat', 1, b), b);
    await page.waitForFunction(() => taskOf(1).links.length === 1);
    // Conversa antiga: a original nem é oferecida, e o lado Rust recusa se alguém pedir.
    await page.evaluate((a) => send('start', 1, 'claude', { edit: false, resume: a, fork: false }), a);
    await page.waitForFunction(() => document.querySelector('#notice').textContent.includes('está protegida'));
    assert.equal(box.starts().length, 0);
    for (const [n, uuid] of [[1, a], [2, c]]) {
      await page.evaluate((uuid) => {
        openChat(chats.findIndex((c) => c.uuid === uuid));
        if ($('input[name=resume][value=original]')) throw Error('a original não pode aparecer');
        $('#resume-chat').click();
      }, uuid);
      for (let i = 0; box.starts().length < n && i < 150; i++) await wait(40);
      assert.match(box.starts()[n - 1].text, new RegExp(`--resume ${uuid}`));
      assert.match(box.starts()[n - 1].text, /--fork-session/);
      await page.waitForFunction((n) => sessions.size === n, n);
    }
    await app.kill();
    same('queda com sessões abertas');

    await boot();
    assert.deepEqual(await page.evaluate(() => [chats.length, chats.find((c) => c.title === 'Nome local')?.uuid, taskOf(1)?.links.length]), [3, a, 1]);
    for (const agent of ['codex', 'agy']) {
      const n = box.starts().length;
      await page.evaluate((agent) => launch(1, agent, { edit: false }), agent);
      for (let i = 0; box.starts().length === n && i < 150; i++) await wait(40);
      await page.waitForFunction(() => sessions.size === 1);
      await page.evaluate(() => select(1));
      await endSessions(page);
    }
    same('abrir e encerrar as outras IAs');

    // Retirar do Órbita nunca apaga da CLI.
    await page.evaluate((c) => send('claude_forget', 0, c), c);
    await page.waitForFunction(() => chats.length === 2);
    await page.evaluate(() => send('task_finish', 1));
    await page.waitForFunction(() => !taskOf(1));
    await page.evaluate(() => send('claude_forget'));
    await page.waitForFunction(() => !chats.length);
    await page.evaluate(() => { send('remove', 1); send('remove', 2); });
    await page.waitForFunction(() => !projects.length);
    await app.kill();
    same('retirar tudo do Órbita');
    console.log(`PASS chats: ${Object.keys(before).length} itens das IAs e dos projetos iguais depois de importar, organizar, retomar, cair e retirar tudo`);
  } finally {
    await app?.kill();
    clean(box);
  }
})().catch((e) => {
  console.error(process.env.DETALHE ? e.stack : e.message);
  process.exit(1);
});
