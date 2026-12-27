'use strict';
// Cópias separadas no app de verdade: duas IAs editam ao mesmo tempo sem uma ver a outra,
// a pessoa traz, o conflito não altera nada, o app reabre e a cópia é retirada.
const { prepare, open, allow, clean, wait, endSessions } = require('./app.cjs'),
  assert = require('node:assert/strict'),
  { execFileSync } = require('node:child_process'),
  { createHash } = require('node:crypto'),
  fs = require('node:fs'),
  path = require('node:path');
const PORT = 9391;
const sha = (file) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
/// Conteúdo e horário de cada arquivo do projeto, sem a pasta do Git.
function photo(dir, base = dir, out = {}) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, e.name);
    if (dir === base && e.name === '.git') continue;
    if (e.isDirectory()) photo(file, base, out);
    else out[path.relative(base, file)] = fs.statSync(file).mtimeMs + sha(file);
  }
  return out;
}
(async () => {
  const box = prepare('copias', ['Loja', 'Sem versão']);
  const root = box.expected.list[0].path,
    stock = path.join(box.home, process.env.ORBITA_BETA ? 'OrbitaBetaCopias' : 'OrbitaCopias'),
    folder = (n) => path.join(stock, String(n), 'Loja'),
    ran = path.join(box.base, 'gancho-rodou.txt');
  const git = (...args) =>
    execFileSync('git', ['--no-optional-locks', '-c', 'core.hooksPath=NUL', '-c', 'user.name=Teste', '-c', 'user.email=teste@localhost', ...args], { cwd: root, windowsHide: true, encoding: 'utf8', stdio: 'pipe' });
  const inside = () => ['HEAD', 'index', 'config'].map((n) => sha(path.join(root, '.git', n)));
  const text = (dir, name) => fs.readFileSync(path.join(dir, name), 'utf8').replace(/\r\n/g, '\n');
  git('init', '-q');
  fs.writeFileSync(path.join(root, 'filtro.js'), 'antes\n');
  fs.writeFileSync(path.join(root, '-traço é.txt'), 'nome difícil\n');
  fs.writeFileSync(path.join(root, 'notas.txt'), 'notas\n');
  fs.writeFileSync(path.join(root, '.gitignore'), 'segredo.txt\n');
  git('add', '-A');
  git('commit', '-qm', 'base');
  // Nada disto vai para a cópia, e o gancho não pode rodar.
  fs.writeFileSync(path.join(root, 'segredo.txt'), 'local\n');
  fs.writeFileSync(path.join(root, 'notas.txt'), 'notas da pessoa\n');
  for (const name of ['post-checkout', 'post-index-change', 'reference-transaction'])
    fs.writeFileSync(path.join(root, '.git/hooks', name), `#!/bin/sh\necho ${name} >> "${ran.replace(/\\/g, '/')}"\n`);
  let app, p;
  const boot = async () => {
    app = await open(box, PORT);
    p = app.page;
    p.setDefaultTimeout(15000);
  };
  const notice = (part) => p.waitForFunction((part) => document.querySelector('#notice').textContent.includes(part), part);
  const launched = async (n) => {
    for (let i = 0; box.starts().length < n && i < 200; i++) await wait(40);
    assert.equal(box.starts().length, n, 'aberturas de CLI');
    return box.starts().at(-1);
  };
  /// A CLI de mentira grava na pasta em que foi aberta de verdade.
  const write = async (apart, name, value) => {
    const seen = box.inputs().length;
    await p.evaluate(([apart, line]) => {
      const t = list(1).find((t) => !t.done && (t.apart || 0) === apart);
      send('input', t.sid, line + '\r');
    }, [apart, `/grava ${name} ${value}`]);
    for (let i = 0; box.inputs().length === seen && i < 200; i++) await wait(40);
    await wait(250);
  };
  const board = () => p.click('header [data-action=copies]');
  const bringSheet = async (n) => {
    await board();
    await p.click(`dialog [data-action=copy-changes][data-id="${n}"]`);
    await p.waitForFunction((n) => reviews.get(changeKey(1, n))?.files, n);
    await p.click(`[data-action=copy-plan][data-id="${n}"]`);
    await p.waitForFunction(() => modal === 'bring' && dialog.open);
  };
  const separate = async (agent) => {
    await p.evaluate(() => choose());
    await p.click('dialog [data-action=apart-new]');
    await p.waitForSelector('#copy-create');
    const shown = await p.innerText('dialog');
    await p.check(`[name=apart-agent][value=${agent}]`);
    return shown;
  };
  try {
    await boot();
    await allow(p);
    await p.evaluate(() => send('task_create', 1, 'Vitrine'));
    await p.waitForFunction(() => taskOf(1));
    await p.evaluate(() => launch(1, 'codex', { edit: true, task: true }));
    await launched(1);
    await p.waitForFunction(() => list(1).length === 1);

    // A prévia não cria nada. O sim cria, e o projeto continua igual.
    const before = photo(root),
      guts = inside();
    const shown = await separate('claude');
    for (const part of [folder(1), 'notas.txt', 'segredo.txt', 'orbita-copia-1']) assert.ok(shown.includes(part), part);
    assert.equal(fs.existsSync(folder(1)), false, 'criou antes da confirmação');
    if (process.env.CAPTURA) await p.screenshot({ path: process.env.CAPTURA });
    await p.click('#copy-create');
    const second = await launched(2);
    await p.waitForFunction(() => list(1).length === 2 && list(1)[1].apart === 1);
    assert.equal(second.agent, 'claude');
    assert.deepEqual(photo(root), before, 'criar mexeu nos arquivos do projeto');
    assert.deepEqual(inside(), guts, 'criar mexeu no ramo, na área de preparo ou na configuração');
    assert.equal(fs.existsSync(ran), false, 'um gancho do projeto rodou');
    assert.equal(text(folder(1), '-traço é.txt'), 'nome difícil\n');
    assert.equal(text(folder(1), 'notas.txt'), 'notas\n');
    assert.equal(fs.existsSync(path.join(folder(1), 'segredo.txt')), false);

    // As duas editam o mesmo nome ao mesmo tempo. Cada uma só vê a sua pasta.
    await write(0, 'codex.txt', 'do projeto');
    await write(1, 'filtro.js', 'da copia');
    await write(1, 'claude.txt', 'novo');
    assert.equal(text(root, 'filtro.js'), 'antes\n');
    assert.equal(text(root, 'codex.txt'), 'do projeto\n');
    assert.equal(text(folder(1), 'filtro.js'), 'da copia\n');
    assert.equal(fs.existsSync(path.join(root, 'claude.txt')), false);
    assert.equal(fs.existsSync(path.join(folder(1), 'codex.txt')), false);
    // Com a IA ainda trabalhando, abrir a lista conta de novo o que falta trazer.
    await board();
    await p.waitForFunction(() => /2 arquivos para trazer/.test(document.querySelector('dialog').innerText));
    await p.keyboard.press('Escape');
    // A trava vale por pasta: uma segunda edição na mesma cópia é recusada.
    await p.evaluate(() => send('start', 1, 'codex', { edit: true, apart: 1 }));
    await wait(700);
    assert.equal(box.starts().length, 2, 'abriu dois editores na mesma cópia');

    // O Claude diz qual conversa abriu, e ela fica guardada pela pasta da cópia.
    const native = second.text.match(/--session-id (\S+)/)[1];
    const record = path.join(box.home, '.claude/projects', folder(1).replace(/[^a-z0-9]/gi, '-'), native + '.jsonl');
    fs.mkdirSync(path.dirname(record), { recursive: true });
    fs.writeFileSync(record, JSON.stringify({ type: 'user', sessionId: native }) + '\n');

    // Com alguém editando o projeto, o próprio app recusa trazer.
    const busyRoot = photo(root);
    await p.evaluate(() => askCopy('copy_bring', 1, 1, { token: 'x', confirmed: true }));
    await notice('Há uma sessão editando a pasta do projeto');
    assert.deepEqual(photo(root), busyRoot);
    await endSessions(p);

    // Trazer limpo: entram só os arquivos da cópia, sem versão nova nem troca de ramo.
    const head = git('rev-parse', 'HEAD'),
      guts2 = inside();
    await bringSheet(1);
    const plan = await p.innerText('dialog');
    assert.match(plan, /2 arquivos entram/);
    assert.deepEqual(photo(root), busyRoot, 'a prévia mexeu no projeto');
    await p.click('#copy-bring');
    await notice('2 arquivos entraram no projeto');
    assert.equal(text(root, 'filtro.js'), 'da copia\n');
    assert.equal(text(root, 'claude.txt'), 'novo\n');
    assert.equal(text(root, 'notas.txt'), 'notas da pessoa\n');
    assert.equal(text(root, 'codex.txt'), 'do projeto\n');
    assert.equal(git('rev-parse', 'HEAD'), head);
    assert.deepEqual(inside(), guts2, 'trazer mexeu no Git');

    // Os dois lados mudam o mesmo arquivo: nada entra, e o nome aparece.
    fs.writeFileSync(path.join(root, 'filtro.js'), 'da pessoa\n');
    fs.writeFileSync(path.join(folder(1), 'filtro.js'), 'da copia de novo\n');
    fs.writeFileSync(path.join(folder(1), 'outro.txt'), 'limpo\n');
    const clash = photo(root);
    await bringSheet(1);
    assert.match(await p.innerText('dialog'), /Não dá para trazer ainda[\s\S]*filtro\.js/);
    assert.equal(await p.locator('#copy-bring').count(), 0);
    assert.deepEqual(photo(root), clash, 'o conflito alterou o projeto');
    await p.evaluate(() => dismiss());

    // O app fecha no meio do trabalho e reencontra a cópia, sem abrir nada sozinho.
    await app.kill();
    await boot();
    await p.waitForFunction(() => copyBoard.items.length === 1 && copyBoard.items[0].state === 'ok' && copyBoard.items[0].pending === 2);
    await wait(400);
    assert.equal(box.starts().length, 2, 'reabrir o app abriu uma conversa');
    // Um clique volta à conversa da cópia, na pasta dela.
    await p.evaluate(() => actions.task());
    await p.locator('dialog .task-row', { hasText: 'cópia separada' }).locator('[data-action=task-go]').click();
    const back = await launched(3);
    assert.ok(back.text.endsWith(`--resume ${native}`), back.text);
    await p.waitForFunction(() => list(1).length === 1 && list(1)[0].apart === 1);

    // Com sessão aberta não retira. Depois, pede a lista do que se perde.
    await p.evaluate(() => askCopy('copy_leave', 1, 1, { token: 'x', confirmed: true }));
    await notice('Há uma sessão aberta nesta cópia');
    assert.ok(fs.existsSync(folder(1)));
    await endSessions(p);
    await board();
    await p.click('dialog [data-action=copy-look][data-id="1"]');
    await p.waitForSelector('#copy-leave');
    assert.match(await p.innerText('dialog'), /filtro\.js[\s\S]*outro\.txt/);
    assert.equal(await p.isDisabled('#copy-leave'), true);
    const last = photo(root);
    await p.check('#copy-lose');
    await p.click('#copy-leave');
    await notice('Cópia retirada');
    assert.equal(fs.existsSync(path.join(stock, '1')), false);
    assert.deepEqual(photo(root), last, 'retirar mexeu no projeto');
    assert.equal(git('worktree', 'list', '--porcelain').match(/^worktree /gm).length, 1);

    // Outra cópia, que alguém move por fora: aviso na lista, e o app segue abrindo.
    await p.evaluate(() => launch(1, 'codex', { edit: true }));
    await launched(4);
    await p.waitForFunction(() => list(1).length === 1);
    await separate('claude');
    await p.click('#copy-create');
    await launched(5);
    await p.waitForFunction(() => list(1).length === 2);
    await endSessions(p);
    await app.kill();
    fs.renameSync(path.join(stock, '2'), path.join(box.base, 'levada'));
    await boot();
    await p.waitForFunction(() => copyBoard.items[0]?.state === 'missing');
    await p.evaluate(() => select(1));
    await board();
    assert.match(await p.innerText('dialog'), /A pasta sumiu ou foi movida/);
    await p.click('dialog [data-action=copy-forget]');
    await p.waitForFunction(() => copyBoard.items.length === 0);
    assert.ok(fs.existsSync(path.join(box.base, 'levada', 'Loja', 'filtro.js')), 'esquecer apagou a pasta movida');

    // Sem versão salva, uma frase explica e não há botão.
    await p.evaluate(() => { dismiss(); select(2); launch(2, 'codex', { edit: true }); });
    await launched(6);
    await p.waitForFunction(() => list(2).length === 1);
    await p.evaluate(() => choose());
    await p.waitForFunction(() => /Sem cópia separada/.test(document.querySelector('dialog [data-apart]')?.textContent));
    assert.equal(await p.locator('dialog [data-action=apart-new]').count(), 0);
    assert.equal(fs.existsSync(ran), false, 'um gancho do projeto rodou');
    console.log('PASSOU copias: duas edições separadas, trazer, conflito, reabertura e retirada');
  } catch (e) {
    console.error('FALHOU copias: ' + e.stack);
    process.exitCode = 1;
  } finally {
    await app?.kill();
    clean(box);
  }
})();
