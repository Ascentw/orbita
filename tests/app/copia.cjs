'use strict';
// Continuar numa cópia não encosta na original. Perfil inventado cheio de chats e uma tarefa
// salva antes desta versão, então toda conversa conta como antiga. Abre cópias no Claude e no
// Codex, escreve nelas, fecha, e compara cada arquivo que já existia byte a byte, com a data.
// A CLI é de mentira: isto prova o que o Órbita pede e grava, não o que a CLI real faz.
const { prepare, protect, open, allow, clean, wait, endSessions } = require('./app.cjs'),
  { id, fill, picture, importChats } = require('./perfil.cjs'),
  assert = require('node:assert/strict'),
  fs = require('node:fs'),
  path = require('node:path');
const DAY = Date.parse('2026-11-05T10:00:00Z'),
  hex = DAY.toString(16).padStart(12, '0'),
  CODEX = `${hex.slice(0, 8)}-${hex.slice(8)}-7000-8000-000000000021`,
  CLAUDE = id(1),
  AGY = id(31);
(async () => {
  const box = prepare('copia', ['Loja', 'Agenda']);
  let app, page;
  const boot = async () => {
    app = await open(box, 9383);
    page = app.page;
    page.setDefaultTimeout(8000);
  };
  const shop = box.expected.list[0].path;
  fill(box);
  const rollout = path.join(box.home, '.codex/sessions/2026/11/05', `rollout-x-${CODEX}.jsonl`);
  fs.writeFileSync(
    rollout,
    [
      { type: 'session_meta', payload: { id: CODEX, cwd: shop, cli_version: '0.177.4' } },
      { type: 'event_msg', payload: { type: 'user_message', message: 'Pergunta inventada do Codex' } },
    ].map((r) => JSON.stringify(r) + '\n').join(''),
  );
  fs.utimesSync(rollout, new Date(DAY), new Date(DAY));
  // Formato de antes das cópias: sem dizer de onde cada conversa veio.
  const link = (n, agent, native) => ({ id: n, agent, native, edit: false, opened: DAY, at: DAY - n });
  protect(path.join(box.data, 'tarefas-v1.dat'), {
    next: 3,
    tasks: { [shop.toLowerCase()]: { title: 'Vitrine', created: DAY, owner: 1, links: [link(1, 'claude', CLAUDE), link(2, 'codex', CODEX), link(3, 'agy', AGY)] } },
  });
  const before = picture(box);

  const launched = async (n) => {
    for (let i = 0; box.starts().length < n && i < 200; i++) await wait(40);
    assert.equal(box.starts().length, n);
    await page.waitForFunction((n) => sessions.size === n, n);
    return box.starts().at(-1);
  };
  const copied = async (n) => {
    for (let i = 0; box.copies().length < n && i < 100; i++) await wait(40);
    assert.equal(box.copies().length, n);
    return box.copies().at(-1).text;
  };
  const go = (n, root = 'dialog') => page.locator(`${root} [data-action=task-go][data-id="${n}"]`).click();
  const sheet = () => page.evaluate(() => actions.task());
  const refused = async (text, extra) => {
    const n = box.starts().length;
    await page.evaluate(([agent, extra]) => { notify(''); send('start', 1, agent, { edit: false, ...extra }); }, [extra.agent, extra.cmd]);
    await page.waitForFunction((text) => document.querySelector('#notice').textContent.includes(text), text);
    assert.equal(box.starts().length, n, 'recusa não abre nada');
  };
  const write = async (text) => {
    const n = box.inputs().length;
    await page.evaluate((text) => send('input', [...sessions.keys()].at(-1), text + '\r'), text);
    for (let i = 0; box.inputs().length === n && i < 100; i++) await wait(30);
    assert.equal(box.inputs().at(-1).text, text);
  };
  /// Só apareceram os arquivos das cópias, e o que já existia ficou igual.
  const intact = (when, copies) => {
    const now = picture(box);
    for (const [name, value] of Object.entries(before)) assert.equal(now[name], value, `${when}: mexeu em ${name}`);
    const extra = Object.keys(now).filter((name) => !(name in before) && !name.endsWith(path.sep));
    assert.equal(extra.length, copies.length, `${when}: ${extra}`);
    for (const n of copies) assert.ok(extra.some((name) => name.endsWith(n + '.jsonl')), `${when}: falta a cópia ${n}`);
  };
  try {
    await boot();
    await allow(page);
    await importChats(page, 1, 2);
    await page.evaluate(() => select(1));
    await page.waitForFunction(() => current === 1 && taskOf(1)?.links.length === 3);
    assert.equal(await page.evaluate(() => taskOf(1).links.some((l) => l.direct)), false, 'arquivo antigo conta como antiga');

    // O que o lado Rust recusa, mesmo se a tela pedir.
    for (const [agent, link] of [['claude', 1], ['codex', 2]])
      for (const cmd of [{ link }, { link, fork: false }, { link, fork: false, edit: true }]) await refused('está protegida', { agent, cmd });
    for (const cmd of [{ link: 3 }, { link: 3, fork: false }]) await refused('não tem comando de cópia', { agent: 'agy', cmd });
    await refused('está protegida', { agent: 'claude', cmd: { resume: CLAUDE, fork: false } });
    await refused('não tem comando', { agent: 'agy', cmd: { link: 3, fork: true } });
    await refused('não está mais na tarefa', { agent: 'codex', cmd: { link: 1, fork: true } });
    await refused('Escolha uma conversa para copiar', { agent: 'codex', cmd: { picker: true, fork: true } });
    await refused('Escolha uma conversa para copiar', { agent: 'claude', cmd: { link: 1, fork: true, role: 'lead' } });
    await refused('Vínculo de conversa inválido', { agent: 'claude', cmd: { resume: id(3), fork: true } });

    // Codex: a escolha aparece, e a cópia é a primeira opção.
    await go(2, '#intro');
    assert.equal(await page.locator('dialog [value=original]').count(), 0, 'a original não aparece');
    assert.equal(box.starts().length, 0);
    await page.click('#resume-chat');
    let start = await launched(1);
    assert.equal(start.agent, 'codex');
    assert.match(start.text, new RegExp(`^fork -s read-only -a on-request .*${CODEX}`));
    const codexCopy = await copied(1);
    // Por um instante a tela mostra o número da original. Ele não pode valer para a cópia.
    await page.evaluate((ids) => {
      const { sid, term } = [...sessions.values()].at(-1);
      for (const id of ids) terminalBytes(sid, [...new TextEncoder().encode(`\x1b[${term.rows};1H${id} · modelo-a`)]);
    }, [CODEX, codexCopy]);
    await page.waitForFunction((n) => taskOf(1).links.at(-1).native === n, codexCopy);
    await write('linha nova na copia do Codex');

    // Claude: duas cópias da mesma conversa.
    await sheet();
    await go(1);
    await page.click('#resume-chat');
    start = await launched(2);
    assert.match(start.text, new RegExp(`--permission-mode plan --resume ${CLAUDE} --fork-session --session-id \\S+`));
    const claudeCopy = await copied(2);
    await write('linha nova na copia do Claude');
    await sheet();
    await page.locator('dialog [data-action=task-copy][data-id="1"]').click();
    await launched(3);
    const second = await copied(3);
    await write('segunda copia');
    const copies = [codexCopy, claudeCopy, second];

    const rows = () => page.evaluate(() => [taskOf(1).owner, taskOf(1).links.map((l) => [l.agent, l.native, l.from])]);
    const expected = [1, [
      ['claude', CLAUDE, null], ['codex', CODEX, null], ['agy', AGY, null],
      ['codex', codexCopy, CODEX], ['claude', claudeCopy, CLAUDE], ['claude', second, CLAUDE],
    ]];
    assert.deepEqual(await rows(), expected);
    await sheet();
    assert.equal(await page.locator('dialog .task-row b', { hasText: 'Cópia · ' }).count(), 3);
    await page.evaluate(() => dismiss());
    await endSessions(page);
    intact('copiar, escrever e fechar', copies);

    // O texto foi para a cópia, junto com o contexto, e não para a original.
    for (const [n, old, text] of [[codexCopy, 'do Codex', 'copia do Codex'], [claudeCopy, 'Pergunta inventada 0', 'copia do Claude'], [second, 'Pergunta inventada 0', 'segunda copia']]) {
      const file = Object.keys(picture(box)).find((name) => name.endsWith(n + '.jsonl'));
      const body = fs.readFileSync(path.join(box.base, file), 'utf8');
      assert.ok(body.includes(old) && body.includes(text), file);
    }

    // Reabrir o app: tudo no lugar, e a cópia, que nasceu aqui, volta com um clique.
    await app.kill();
    await boot();
    assert.deepEqual(await rows(), expected);
    const n = box.starts().length, last = await page.evaluate(() => taskOf(1).links.at(-1).id);
    await sheet();
    await go(last);
    for (let i = 0; box.starts().length === n && i < 200; i++) await wait(40);
    assert.ok(box.starts().at(-1).text.includes('--resume ' + second));
    assert.ok(!box.starts().at(-1).text.includes('--fork-session'));
    await page.waitForFunction(() => sessions.size === 1);
    await endSessions(page);
    await app.kill();
    intact('reabrir a cópia', copies);

    // Voltar para a versão sem cópias e trocar de novo: a lista fica, e o que ela não guardou volta a perguntar.
    if (process.env.ORBITA_ANTIGA) {
      const now = fs.readFileSync(box.exe), list = () => page.evaluate(() => taskOf(1).links.map((l) => [l.agent, l.native]));
      fs.copyFileSync(process.env.ORBITA_ANTIGA, box.exe);
      await boot();
      const seen = await list();
      assert.deepEqual(seen, expected[1].map(([agent, native]) => [agent, native]));
      await page.evaluate(() => send('task_rename', 1, 'Vitrine antiga'));
      await page.waitForFunction(() => taskOf(1).title === 'Vitrine antiga');
      await app.kill();
      fs.writeFileSync(box.exe, now);
      await boot();
      assert.deepEqual([await list(), await page.evaluate(() => [taskOf(1).title, taskOf(1).links.some((l) => l.direct)])], [seen, ['Vitrine antiga', false]]);
      await app.kill();
      intact('voltar e trocar de novo', copies);
      console.log('versão anterior: abriu, mudou o nome da tarefa e devolveu as seis conversas');
    }
    // Por último, de propósito: a original muda com a cópia aberta, e a cópia é encerrada.
    await boot();
    await sheet();
    await go(1);
    await page.click('#resume-chat');
    await page.waitForFunction(() => sessions.size === 1);
    fs.appendFileSync(path.join(box.base, Object.keys(before).find((name) => name.endsWith(CLAUDE + '.jsonl'))), '\n');
    await page.waitForFunction(() => [...sessions.values()].at(-1).done && document.querySelector('.ended').textContent.includes('original mudou'));
    await app.kill();
    console.log(`PASS cópia: ${copies.length} cópias escritas e ${Object.keys(before).length} itens de antes iguais, byte a byte`);
  } finally {
    await app?.kill();
    clean(box);
  }
})().catch((e) => {
  console.error(process.env.DETALHE ? e.stack : e.message);
  process.exit(1);
});
