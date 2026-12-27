'use strict';
// Critério do roadmap: retomar dez tarefas em até duas ações depois de escolher o projeto,
// sem duplicata. Dez pastas inventadas, as três IAs, e o app fechado no meio.
const { prepare, open, allow, clean, wait, tellAgy } = require('./app.cjs'),
  assert = require('node:assert/strict'),
  fs = require('node:fs'),
  path = require('node:path'),
  { randomBytes } = require('node:crypto');
const PORT = 9349,
  ORDER = ['claude', 'codex', 'agy'];
const uuid = (version) => {
  const h = Date.now().toString(16).padStart(12, '0') + randomBytes(10).toString('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${version}${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
};
// Como cada CLI diz qual conversa abriu, onde guarda, e o pedido certo para voltar a ela.
const kinds = {
  claude: {
    tell: ({ start }) => start.text.match(/--session-id (\S+)/)[1],
    file: (home, id, cwd) =>
      path.join(home, '.claude/projects', cwd.replace(/[^a-z0-9]/gi, '-'), id + '.jsonl'),
    row: (id) => ({ type: 'user', sessionId: id }),
    back: (id) => ` --resume ${id}`,
    review: '--permission-mode plan',
  },
  codex: {
    tell: async ({ page }) => {
      const id = uuid('7');
      await page.evaluate((id) => {
        const { sid, term } = [...sessions.values()].at(-1);
        const text = `\x1b[${term.rows};1H${id} · modelo-a`;
        terminalBytes(sid, [...new TextEncoder().encode(text)]);
      }, id);
      return id;
    },
    file: (home, id) => {
      const [y, m, d] = new Date().toISOString().slice(0, 10).split('-');
      return path.join(home, '.codex/sessions', y, m, d, `rollout-x-${id}.jsonl`);
    },
    row: (id, cwd) => ({ type: 'session_meta', payload: { id, cwd, cli_version: '0.150.2' } }),
    back: (id) => ` ${id}`,
    review: 'resume -s read-only',
  },
  agy: {
    tell: ({ start }) => {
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
    row: () => ({ type: 'PLANNER_RESPONSE', status: 'DONE' }),
    back: (id) => ` --conversation ${id}`,
    review: '--mode plan',
  },
};
(async () => {
  const names = Array.from({ length: 10 }, (_, i) => 'Pasta ' + String(i + 1).padStart(2, '0'));
  // Duas conversas antigas do Claude, já na biblioteca, nas pastas 8 e 9.
  const chats = [8, 9].map((project) => ({
    uuid: uuid('4'),
    parent: null,
    title: 'Conversa antiga ' + project,
    at: 1,
    archived: false,
    project,
  }));
  const box = prepare('tarefas', names, { chats });
  let app, page;
  const boot = async () => {
    app = await open(box, PORT);
    page = app.page;
    page.setDefaultTimeout(6000);
  };
  const launched = async (n) => {
    for (let i = 0; box.starts().length < n && i < 120; i++) await wait(25);
    assert.equal(box.starts().length, n);
    return box.starts().at(-1);
  };
  const choose = async (id) => {
    await page.click(`nav [data-action=select][data-id="${id}"]`);
    await page.waitForFunction((id) => current === id, id);
  };
  const notice = (text) =>
    page.waitForFunction((text) => document.querySelector('#notice').textContent.includes(text), text);
  try {
    await boot();
    await allow(page);
    const cwd = await page.evaluate(() => Object.fromEntries(projects.map((p) => [p.id, p.path])));
    const known = {};
    for (let id = 1; id <= 10; id++) {
      const agent = ORDER[(id - 1) % 3],
        kind = kinds[agent];
      await choose(id);
      await page.click('#intro [data-action=task]');
      await page.fill('#task-title', 'Trabalho ' + id);
      await page.click('#task-save');
      await page.waitForFunction((id) => taskOf(id), id);
      await page.click(`#intro [data-agent=${agent}]`);
      const start = await launched(id);
      await page.waitForFunction((id) => list(id).length === 1, id);
      // Terminal parado: nenhum texto novo vai avisar o app que o número chegou.
      if (id === 6) await wait(500);
      const native = await kind.tell({ page, start });
      // O Antigravity avisa por fora do terminal. Vale na próxima tecla ou, na pasta 6,
      // na próxima ação em qualquer lugar do app, mesmo com o terminal parado.
      if (agent === 'agy')
        await page.evaluate((id) => {
          const { sid } = list(id)[0];
          id === 6 ? send('select', id) : send('input', sid, 'x');
        }, id);
      const file = kind.file(box.home, native, cwd[id]);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify(kind.row(native, cwd[id])) + '\n');
      if (agent === 'codex') {
        // O rodapé pode ter chegado antes do arquivo. Outra atividade repete a leitura.
        await page.waitForFunction((id) => {
          if (taskOf(id).links[0].native) return true;
          send('select', id);
          return false;
        }, id, { polling: 500, timeout: 8000 });
      }
      await page.waitForFunction(
        ([id, native]) => taskOf(id).links[0]?.native === native,
        [id, native],
      );
      known[id] = { agent, native, file };
    }
    assert.equal(
      await page.evaluate(() => [...sessions.values()].some((t) => t.metering)),
      false,
      'entrar na tarefa não pode ligar a medição',
    );
    // O arquivo não guarda nome nem conversa em texto aberto.
    const saved = fs.readFileSync(path.join(box.data, 'tarefas-v1.dat'));
    assert.equal(saved.includes('Trabalho'), false);
    assert.equal(saved.includes(known[1].native), false);

    assert.equal(await page.evaluate(() => shield && Object.values(taskBoard.items).every((t) => t.links.every((l) => isBorn(l.native)))), true, 'tudo aqui nasceu no Órbita');
    await app.kill();
    await boot();
    await wait(400);
    assert.equal(box.starts().length, 10, 'reabrir o app não abre conversa sozinho');

    // Um clique por tarefa depois de escolher o projeto.
    for (let id = 1; id <= 10; id++) {
      const { agent, native } = known[id];
      await choose(id);
      await page.locator('#intro .task-row [data-action=task-go]').first().click();
      const start = await launched(10 + id);
      assert.equal(start.agent, agent);
      assert.ok(start.text.endsWith(kinds[agent].back(native)), start.text);
      assert.ok(start.text.includes(kinds[agent].review), 'volta em revisão: ' + start.text);
      await page.waitForFunction((id) => list(id).length === 1, id);
      assert.deepEqual(
        await page.evaluate((id) => {
          const t = taskOf(id);
          return [t.links.length, t.owner === t.links[0].id, linkOf(list(id)[0])?.native];
        }, id),
        [1, true, native],
        'sem duplicata',
      );
    }

    // A mesma conversa não abre duas vezes, nem por outro projeto.
    const ask = (project, agent, link) =>
      page.evaluate(
        ([project, agent, link]) => send('start', project, agent, { edit: false, link }),
        [project, agent, link],
      );
    const linkId = (id) => page.evaluate((id) => taskOf(id).links[0].id, id);
    await ask(1, 'claude', await linkId(1));
    await notice('já está aberta');
    await ask(2, 'claude', await linkId(1));
    await notice('não está mais na tarefa');
    // Registro que sumiu ou é de outra pasta: avisa e não abre outra no lugar.
    for (const [id, spoil] of [
      [4, (f) => fs.rmSync(f)],
      [2, (f) => fs.writeFileSync(f, JSON.stringify(kinds.codex.row(known[2].native, cwd[5])) + '\n')],
    ]) {
      await page.evaluate((id) => list(id).forEach((t) => removeSession(t.sid)), id);
      await page.waitForFunction((id) => !list(id).length, id);
      spoil(known[id].file);
      // Fechar com calma leva alguns segundos. Até lá ela ainda conta como aberta, e o app diz isso.
      for (let i = 0; i < 20; i++) {
        await ask(id, known[id].agent, await linkId(id));
        await wait(400);
        const said = await page.textContent('#notice');
        if (!said.includes('já está aberta')) break;
        assert.match(said, /acabou de fechar, espere/);
      }
      await notice('Não encontrei o registro desta conversa');
    }
    await wait(300);
    assert.equal(box.starts().length, 20);

    // Uma linha ainda sem número: incluir de novo não duplica, e ela não abre duas vezes.
    await choose(5);
    await page.evaluate(() => send('start', 5, 'codex', { edit: false, task: true }));
    await launched(21);
    await page.waitForFunction(() => list(5).length === 2 && taskOf(5).links.length === 2);
    const [late, lateLink] = await page.evaluate(() => {
      const t = list(5).at(-1);
      send('task_join', 5, '', { sids: [t.sid] });
      return [t.sid, linkOf(t).id];
    });
    await ask(5, 'codex', lateLink);
    await notice('já está aberta');
    assert.equal(await page.evaluate(() => taskOf(5).links.length), 2);
    // Retirada antes de a CLI dizer o número: ele chega depois e é ignorado, sem aviso falso.
    await page.evaluate((link) => {
      notify('');
      send('task_unlink', 5, '', { link });
    }, lateLink);
    await page.waitForFunction(() => taskOf(5).links.length === 1);
    await page.evaluate(([sid, id]) => send('codex_thread', sid, id), [late, uuid('7')]);
    await wait(300);
    assert.equal(await page.evaluate(() => $('#notice').textContent), '');

    // Um IPC atrasado não pode inserir nem assumir após a retirada da origem.
    // A linha de controle revela até uma inserção sem Enter no terminal falso.
    const beforeStale = await page.evaluate(([sid, link]) => {
      const t = sessions.get(sid), task = taskOf(t.id);
      const original = window.receive;
      window.receive = (m) => {
        if (m.request === 81001 && m.sid === sid) {
          window.staleReply = m;
          window.receive = original;
        }
        original(m);
      };
      send('draft_input', sid, 'rascunho-obsoleto', {
        request: 81001, project: t.id, agent: t.agent, edit: !!t.edit,
        ready: true, assume: true, taskSource: { created: task.created, link },
      });
      return task.owner;
    }, [late, lateLink]);
    await page.waitForFunction(() => window.staleReply);
    const reply = await page.evaluate(() => window.staleReply);
    assert.equal(reply.type, 'draft_failed');
    assert.match(reply.text, /origem mudou/);
    await page.evaluate((sid) => send('input', sid, 'controle-obsoleto\r'), late);
    for (let i = 0; !box.inputs().length && i < 100; i++) await wait(30);
    assert.deepEqual(box.inputs().map((v) => v.text), ['controle-obsoleto']);
    assert.deepEqual(await page.evaluate(() => [taskOf(5).owner, taskOf(5).links.length]), [beforeStale, 1]);

    // A biblioteca e a tarefa reconhecem a mesma conversa, em qualquer ordem.
    // A regra das originais tem ensaio próprio (copia.cjs). Aqui o assunto é outro.
    await page.evaluate(() => send('protect', 0, '', { enabled: false, confirmed: true }));
    await page.waitForFunction(() => !shield);
    for (const { uuid: id, project } of chats) {
      const file = kinds.claude.file(box.home, id, cwd[project]);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify(kinds.claude.row(id)) + '\n');
      const include = () => page.evaluate(([p, id]) => send('task_chat', p, id), [project, id]);
      const resume = () =>
        page.evaluate(
          ([p, id]) => send('start', p, 'claude', { edit: false, resume: id, fork: false }),
          [project, id],
        );
      if (project === 8) await include();
      await resume();
      await launched(project + 14);
      await page.waitForFunction((p) => list(p).length === 2, project);
      if (project === 9) await include();
      await page.waitForFunction((p) => taskOf(p).links.length === 2, project);
      await page.waitForFunction(
        ([p, id]) => linkOf(list(p).at(-1))?.native === id,
        [project, id],
      );
    }

    // Passar: o destino entra na tarefa e assume só depois de inserir, sem Enter.
    await choose(1);
    await page.click('.pane:visible .pass');
    await page.fill('#summary', 'Conferir a virada do mês');
    await page.click('#pass-next');
    const dest = await launched(24);
    assert.equal(dest.agent, 'codex');
    await page.waitForFunction(() => list(1).length === 2 && taskOf(1).links.length === 2);
    const before = await page.evaluate(() => taskOf(1).owner);
    const sid = await page.evaluate(() => list(1).at(-1).sid);
    await page.evaluate((sid) => reviewDraft(sid), sid);
    await page.check('#draft-ready');
    assert.equal(await page.evaluate(() => taskOf(1).owner), before);
    await page.click('#insert');
    await page.waitForFunction((sid) => taskOf(1).owner === linkOf(sessions.get(sid))?.id, sid);
    await wait(300);
    assert.deepEqual(box.inputs().map((v) => v.text), ['controle-obsoleto'], 'nada foi enviado sozinho');

    // Concluir uma não mexe nas outras, e tudo isso sobrevive ao fechamento.
    await page.evaluate(() => send('task_finish', 3));
    await page.waitForFunction(() => !taskOf(3));
    const owner = await page.evaluate(() => taskOf(1).owner);
    await app.kill();
    await boot();
    assert.deepEqual(
      await page.evaluate(() => [Object.keys(taskBoard.items).length, taskOf(1).owner, taskOf(1).links.length]),
      [9, owner, 2],
    );
    assert.equal(box.starts().length, 24);
    console.log('PASS tarefas: dez retomadas com um clique, sem duplicata, e repasse assumido só ao inserir');
  } finally {
    await app?.kill();
    clean(box);
  }
})().catch((e) => {
  console.error(process.env.DETALHE ? e.message + "\n" + e.stack : e.message);
  process.exit(1);
});
