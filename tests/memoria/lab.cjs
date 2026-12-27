'use strict';
// Servidor separado do ai-memory, com pasta, porta, chave e perfil inventados.
// Nada aqui pode alcançar o servidor real: veja `lock`.
const { spawn, spawnSync } = require('node:child_process'),
  { DatabaseSync } = require('node:sqlite'),
  fs = require('node:fs'),
  net = require('node:net'),
  os = require('node:os'),
  path = require('node:path');

const EXE =
  process.env.ORBITA_AI_MEMORY ||
  path.join(os.homedir(), 'AppData/Local/Programs/ai-memory/ai-memory.exe');
const REAL_PORT = 49374;
const REAL_DATA = path.join(os.homedir(), 'AppData/Local/ai-memory');
const wait = (ms) => new Promise((ok) => setTimeout(ok, ms));
const inside = (child, parent) => {
  const way = path.relative(path.resolve(parent), path.resolve(child));
  return !way.startsWith('..') && !path.isAbsolute(way);
};

/// Recusa antes de qualquer comando se o destino for, ou puder ser, o real.
function lock(port, data) {
  if (!Number.isInteger(port) || port < 1024 || port === REAL_PORT)
    throw Error(`Recusado: a porta ${port} é a do ai-memory real ou não serve.`);
  if (!inside(data, os.tmpdir()) || inside(data, REAL_DATA) || inside(REAL_DATA, data))
    throw Error('Recusado: a pasta de dados precisa ficar na pasta temporária.');
}
const listening = (port) =>
  new Promise((ok) => {
    const s = net.connect(port, '127.0.0.1');
    s.once('connect', () => (s.destroy(), ok(true)));
    s.once('error', () => ok(false));
  });
const freePort = () =>
  new Promise((ok) => {
    const s = net.createServer().listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => ok(port));
    });
  });

async function lab() {
  if (!fs.existsSync(EXE)) throw Error('ai-memory não encontrado. Defina ORBITA_AI_MEMORY.');
  const port = Number(process.env.ORBITA_MEMORIA_PORTA) || (await freePort());
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'orbita-memoria-'));
  const data = path.join(root, 'dados'),
    home = path.join(root, 'casa'),
    projects = path.join(root, 'projetos');
  // O ai-memory acha o perfil pelo Windows, não pelo USERPROFILE inventado, e a pasta temporária
  // fica dentro dele. A pasta pública fica fora, como um projeto em D:.
  const outside = path.join(process.env.PUBLIC || 'C:/Users/Public', path.basename(root));
  try {
    lock(port, data);
    if (await listening(port)) throw Error(`Recusado: já há um servidor na porta ${port}.`);
  } catch (e) {
    fs.rmSync(root, { recursive: true, force: true });
    throw e;
  }
  const url = `http://127.0.0.1:${port}`;
  for (const d of [data, projects, 'casa/tmp', 'casa/AppData/Roaming', 'casa/AppData/Local'])
    fs.mkdirSync(path.resolve(root, d), { recursive: true });
  // Montado do zero: nenhuma variável AI_MEMORY_* de quem roda passa adiante.
  const env = {
    PATH: process.env.PATH,
    SystemRoot: process.env.SystemRoot,
    TEMP: path.join(home, 'tmp'),
    TMP: path.join(home, 'tmp'),
    USERPROFILE: home,
    HOME: home,
    APPDATA: path.join(home, 'AppData/Roaming'),
    LOCALAPPDATA: path.join(home, 'AppData/Local'),
    CODEX_HOME: path.join(home, '.codex'),
    CLAUDE_CONFIG_DIR: path.join(home, '.claude'),
    AI_MEMORY_DATA_DIR: data,
    AI_MEMORY_SERVER_URL: url,
    AI_MEMORY_HOOK_URL: url,
    AI_MEMORY_BACKFILL_ON_START: 'false',
    AI_MEMORY_NO_VERSION_CHECK: '1',
    AI_MEMORY_ANTIGRAVITY_TRANSCRIPT_ROOTS: path.join(home, '.gemini/antigravity-cli/brain'),
  };
  const run = (args, { cwd = root, input = '', extra = {} } = {}) => {
    lock(port, data);
    const r = spawnSync(EXE, ['--data-dir', data, ...args], {
      cwd,
      input,
      env: { ...env, ...extra },
      encoding: 'utf8',
      windowsHide: true,
      timeout: 60000,
    });
    if (r.status !== 0) throw Error(`${args[0]} saiu com ${r.status}: ${r.stderr}`);
    return r.stdout;
  };
  run(['init']);
  const config = path.join(data, 'config.toml');
  const text = fs
    .readFileSync(config, 'utf8')
    .replace(/^bind = .*$/m, `bind = "127.0.0.1:${port}"\nembedding_provider = "none"`)
    .replace(/(\[auto_improve\.scheduler\][\s\S]*?\nenabled = )true/, '$1false');
  if (!text.includes(`127.0.0.1:${port}`)) throw Error('Recusado: a porta não entrou na configuração.');
  fs.writeFileSync(config, text);

  let server;
  const start = async () => {
    server = spawn(
      EXE,
      ['--data-dir', data, 'serve', '--transport', 'http', '--bind', `127.0.0.1:${port}`, '--no-watcher'],
      { cwd: root, env, stdio: 'ignore', windowsHide: true },
    );
    for (let i = 0; i < 100; i++) {
      if (server.exitCode !== null) throw Error('O servidor separado não abriu.');
      if (await listening(port)) return;
      await wait(100);
    }
    throw Error('O servidor separado não respondeu.');
  };
  const stop = async () => {
    if (!server || server.exitCode !== null) return;
    const gone = new Promise((ok) => server.once('exit', ok));
    server.kill();
    await gone;
  };
  const query = (sql, ...args) => {
    const db = new DatabaseSync(path.join(data, 'db/memory.sqlite'), { readOnly: true });
    try {
      return db.prepare(sql).all(...args);
    } finally {
      db.close();
    }
  };
  /// Envelhece o banco separado, para não esperar o silêncio que o ai-memory pede.
  const age = async (minutes) => {
    lock(port, data);
    await stop();
    const db = new DatabaseSync(path.join(data, 'db/memory.sqlite'));
    const back = minutes * 60e6;
    db.prepare('update sessions set started_at=started_at-?').run(back);
    db.prepare('update observations set created_at=created_at-?').run(back);
    db.prepare('update handoffs set created_at=created_at-?').run(back);
    db.close();
    await start();
  };
  /// O mesmo comando gravado nos ganchos das CLIs, trocando só a porta e a pasta de dados.
  const hook = (event, agent, payload, { cwd, extra } = {}) =>
    run(['hook', '--event', event, '--agent', agent, '--server-url', url], {
      cwd,
      extra,
      input: JSON.stringify(payload),
    });
  const clean = async () => {
    await stop();
    await wait(300);
    for (const dir of [root, outside])
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  };
  return { port, url, root, data, home, projects, outside, run, start, stop, restart: async () => (await stop(), start()), age, query, hook, clean };
}
module.exports = { lab, lock, wait, REAL_PORT, REAL_DATA };
