'use strict';
// Backup de ponta a ponta com o app real, em perfil inventado: copia, cai no meio, o perfil some,
// outro "PC" restaura com o código, e o Órbita aberto na pasta restaurada lista as mesmas conversas
// e abre uma cópia de uma delas. A CLI é de mentira. Nada do perfil do usuário é lido.
const { prepare, protect, open, allow, clean, wait, endSessions } = require('./app.cjs'),
  { id, fill, importChats } = require('./perfil.cjs'),
  assert = require('node:assert/strict'),
  fs = require('node:fs'),
  path = require('node:path');
const PORT = 9391,
  COVERED = ['.claude/projects', '.codex/sessions', '.codex/archived_sessions', '.gemini/antigravity-cli/brain'];
// Conteúdo e data de cada arquivo, pelo caminho relativo.
function shot(home, roots) {
  const out = {};
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else out[path.relative(home, p)] = [fs.statSync(p).mtimeMs, fs.readFileSync(p).toString('base64')];
    }
  };
  for (const root of roots) if (fs.existsSync(path.join(home, root))) walk(path.join(home, root));
  return out;
}
(async () => {
  const box = prepare('backup', ['Loja', 'Agenda']);
  let app, page;
  const boot = async (where) => {
    app = await open(where, PORT);
    page = app.page;
    page.setDefaultTimeout(8000);
  };
  const settings = async () => {
    await page.click('[data-action=settings]');
    await page.waitForFunction(() => backup);
  };
  const ended = (text) => page.waitForFunction((t) => !backup.job && document.querySelector('#backup')?.innerText.includes(t), text);
  const go = async (folder) => {
    await page.fill('#backup-path', folder);
    await page.click('#backup-go');
  };
  try {
    fill(box);
    const shop = box.expected.list[0].path,
      chat = path.join(box.home, '.claude/projects', shop.replace(/[^a-z0-9]/gi, '-'), id(1));
    const long = path.join(chat, 'tool-results', 'resultado com ação e coração '.repeat(6).trim() + '.txt');
    fs.mkdirSync(path.dirname(long), { recursive: true });
    fs.writeFileSync(long, 'saída inventada: ação\n');
    const vault = path.join(box.base, 'disco', 'Backup do Órbita');
    fs.mkdirSync(path.dirname(vault));

    await boot(box);
    await allow(page);
    await importChats(page, 1, 2);
    const titles = () => page.evaluate(() => chats.map((c) => [c.uuid, c.title, c.project]).sort());
    const listed = await titles(),
      everything = shot(box.home, ['.claude', '.codex', '.gemini']);

    // Primeira cópia, pela tela. Dentro de uma pasta de CLI é recusada.
    await settings();
    await page.click('[data-action=backup-start]');
    await go(path.join(box.home, '.claude'));
    await page.waitForFunction(() => document.querySelector('#backup-error')?.textContent.includes('originais'));
    await go(path.dirname(vault));
    await page.waitForSelector('#backup-code');
    const code = await page.innerText('#backup-code');
    assert.match(code, /^([0-9A-Z]{4}-){7}[0-9A-Z]{4}$/);
    assert.equal(fs.existsSync(vault), false, 'nada gravado antes de confirmar');
    await page.check('#backup-saved');
    await page.click('#backup-confirm');
    await ended('Cópia pronta e conferida');
    await page.click('[data-action=backup-check]');
    await ended('Tudo certo');
    assert.deepEqual(shot(box.home, ['.claude', '.codex', '.gemini']), everything, 'as originais não mudaram');

    // Queda no meio: o ponto anterior continua bom, e o próximo backup fecha.
    const points = () => fs.readdirSync(path.join(vault, 'pontos')).filter((n) => n.endsWith('.ponto')).length;
    const big = path.join(path.dirname(chat), id(9) + '.jsonl');
    fs.writeFileSync(big, Buffer.alloc(300 << 20, 'x'.repeat(1023) + '\n'));
    await page.click('[data-action=backup-start]');
    await page.waitForFunction(() => backup.job?.stage === 'copy' && backup.job.done > 0);
    await app.kill();
    assert.equal(points(), 1, 'ponto pela metade não aparece');
    fs.rmSync(big);
    await boot(box);
    await settings();
    await page.click('[data-action=backup-check]');
    await ended('Tudo certo');
    await page.click('[data-action=backup-start]');
    await ended('Cópia pronta e conferida');
    assert.equal(points(), 2);
    await app.kill();

    // O perfil some inteiro. Outro perfil, como num PC novo, só tem as CLIs e o app.
    const before = shot(box.home, COVERED),
      bin = path.join(box.base, 'bin');
    fs.cpSync(path.join(box.home, '.local/bin'), bin, { recursive: true });
    fs.rmSync(path.join(bin, 'registro.log'), { force: true });
    fs.rmSync(box.home, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 });
    const profile = (home) => {
      fs.mkdirSync(path.join(home, 'AppData/Roaming'), { recursive: true });
      fs.cpSync(bin, path.join(home, '.local/bin'), { recursive: true });
      const clis = box.expected.clis.map((c) => ({ id: c.id, exe: path.join(home, '.local/bin', c.id + '.exe') }));
      return { ...box, home, expected: { ...box.expected, clis } };
    };
    const fresh = profile(path.join(box.base, 'pc novo')),
      data = path.join(fresh.home, path.relative(box.home, box.data));
    fs.mkdirSync(data, { recursive: true });
    protect(path.join(data, 'projetos-v9.dat'), { projects: box.expected.list, last: 1, font: 15 });
    // O Windows novo não abre a chave antiga: só o código serve.
    for (const name of ['cofre.json', 'cofre-copia.json']) {
      const file = path.join(vault, name), v = JSON.parse(fs.readFileSync(file, 'utf8'));
      fs.writeFileSync(file, JSON.stringify({ ...v, windows: '00'.repeat(200) }));
    }
    const back = path.join(box.base, 'de volta');
    await boot(fresh);
    await settings();
    await page.click('[data-action=backup-use]');
    await go(vault);
    await page.click('#backup [data-action=backup-restore]');
    await go(back);
    await page.waitForSelector('#backup-key:visible');
    await page.fill('#backup-key', code.slice(0, -1) + (code.endsWith('7') ? '8' : '7'));
    await page.click('#backup-go');
    await page.waitForFunction(() => document.querySelector('#backup-error')?.textContent.includes('não abre este backup'));
    assert.equal(fs.existsSync(back), false, 'código errado não cria nada');
    await page.fill('#backup-key', code.toLowerCase());
    await page.click('#backup-go');
    await ended('originais não foram tocadas');
    await app.kill();
    assert.deepEqual(shot(back, COVERED), before, 'mesmos arquivos, byte a byte e com a data');
    for (const bait of ['.claude/settings.json', '.claude/history.jsonl', '.claude/CLAUDE.md', '.codex/config.toml'])
      assert.equal(fs.existsSync(path.join(back, bait)), false, bait);

    // A pasta restaurada vira o perfil: mesma lista, e uma conversa abre como cópia.
    const home = profile(back),
      log = path.join(back, '.local/bin/registro.log');
    await boot(home);
    assert.deepEqual(await titles(), listed);
    await page.evaluate((n) => send('start', 1, 'claude', { resume: n, fork: true, edit: false }), id(1));
    await page.waitForFunction(() => sessions.size === 1);
    const copied = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '').split('\n').map((l) => l.split('\t')).find((l) => l[0] === 'copiou');
    for (let i = 0; !copied() && i < 200; i++) await wait(40);
    const copy = path.join(path.dirname(path.join(back, path.relative(box.home, chat))), copied()[3] + '.jsonl');
    assert.ok(fs.readFileSync(copy, 'utf8').includes('Pergunta inventada 0'));
    await endSessions(page);
    await app.kill();
    const now = shot(back, COVERED);
    for (const [name, value] of Object.entries(before)) assert.deepEqual(now[name], value, `mexeu em ${name}`);
    console.log(`PASS backup: ${Object.keys(before).length} arquivos de volta byte a byte, ${listed.length} conversas na lista e uma cópia aberta`);
  } finally {
    await app?.kill();
    clean(box);
  }
})().catch((e) => {
  console.error(process.env.DETALHE ? e.stack : e.message);
  process.exit(1);
});
