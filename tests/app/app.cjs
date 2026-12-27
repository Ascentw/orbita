'use strict';
// Abre o executável de verdade com perfil próprio, projetos inventados e CLIs de mentira.
// Nada do perfil do usuário é lido. Exige que o Órbita de uso diário esteja fechado.
const { chromium } = require('playwright-core'),
  { spawn, spawnSync, execFileSync } = require('node:child_process'),
  net = require('node:net'),
  fs = require('node:fs'),
  path = require('node:path');
const root = path.resolve(__dirname, '../..');
const exe = process.env.ORBITA_EXE || path.join(root, 'dist/Orbita/Orbita.exe');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// Os arquivos do Órbita são protegidos pela conta do Windows. O app os abre como abriria os reais.
function protect(file, data) {
  const script =
    'Add-Type -AssemblyName System.Security; $b=[Security.Cryptography.ProtectedData]::Protect([Convert]::FromBase64String($env:CADASTRO),$null,"CurrentUser"); [IO.File]::WriteAllBytes($env:DESTINO,$b)';
  execFileSync('powershell.exe', ['-NoProfile', '-Command', script], {
    env: { ...process.env, CADASTRO: Buffer.from(JSON.stringify(data)).toString('base64'), DESTINO: file },
  });
}

function prepare(name, projects, extra = {}) {
  if (!fs.existsSync(exe)) throw new Error('Defina ORBITA_EXE com o executável a testar.');
  const target = path.join(root, 'target');
  fs.mkdirSync(target, { recursive: true });
  const base = fs.mkdtempSync(path.join(target, 'ensaio-' + name + '-'));
  const home = path.join(base, 'perfil'),
    bin = path.join(home, '.local/bin'),
    data = path.join(home, 'AppData/Local', process.env.ORBITA_BETA ? 'OrbitaBeta' : 'OrbitaDesktop');
  for (const dir of [bin, data, path.join(home, 'AppData/Roaming')])
    fs.mkdirSync(dir, { recursive: true });
  const fake = path.join(root, 'target', 'cli_falsa.exe');
  const source = path.join(__dirname, 'cli_falsa.rs');
  if (!fs.existsSync(fake) || fs.statSync(fake).mtimeMs < fs.statSync(source).mtimeMs) {
    const built = spawnSync('rustc', ['--edition', '2021', '-O', '-o', fake, source]);
    if (built.status !== 0) throw new Error('rustc: ' + (built.error || built.stderr));
  }
  const clis = ['codex', 'claude', 'agy'].map((id) => ({ id, exe: path.join(bin, id + '.exe') }));
  for (const cli of clis) fs.copyFileSync(fake, cli.exe);
  const list = projects.map((project, i) => {
    const dir = path.join(base, 'Oficina', project);
    fs.mkdirSync(dir, { recursive: true });
    return { id: i + 1, path: dir, name: path.basename(project), pin: false };
  });
  protect(path.join(data, 'projetos-v9.dat'), { projects: list, last: 1, font: 15, ...extra });
  // A instalação real fica em pasta com espaço, e isso muda como o Windows parte os comandos.
  const app = path.join(base, 'Pasta do app', 'Orbita.exe');
  fs.mkdirSync(path.dirname(app));
  fs.copyFileSync(exe, app);
  const log = path.join(bin, 'registro.log');
  const read = (kind) =>
    (fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '')
      .split('\n')
      .map((line) => line.split('\t'))
      .filter((parts) => parts[0] === kind)
      .map(([, pid, agent, text]) => ({ pid: +pid, agent, text }));
  return {
    base,
    exe: app,
    home,
    data,
    expected: { list, clis },
    starts: () => read('abriu'),
    inputs: () => read('recebeu'),
    copies: () => read('copiou'),
    closes: () => read('fechou'),
  };
}

async function requireFreePort(port) {
  await new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', () => reject(new Error('Porta de depuração ocupada ou indisponível.')));
    probe.listen(port, '127.0.0.1', () => probe.close(resolve));
  });
}

async function open(box, port) {
  await requireFreePort(port);
  const env = { ...process.env };
  for (const key of Object.keys(env))
    if (/^(CLAUDE|ANTHROPIC|CODEX|OPENAI|GEMINI|GOOGLE|WEBVIEW2_)/i.test(key)) delete env[key];
  Object.assign(env, {
    USERPROFILE: box.home,
    HOME: box.home,
    LOCALAPPDATA: path.join(box.home, 'AppData/Local'),
    APPDATA: path.join(box.home, 'AppData/Roaming'),
    WEBVIEW2_USER_DATA_FOLDER: path.join(box.home, 'WebView2'),
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: '--remote-debugging-port=' + port,
  });
  const child = spawn(box.exe, { env, cwd: path.dirname(box.exe), stdio: 'ignore', windowsHide: true });
  let browser,
    failed = false;
  child.once('error', () => {
    failed = true;
  });
  const closed = new Promise((resolve) => child.once('close', resolve));
  const running = () =>
    !failed && child.pid && child.exitCode === null && child.signalCode === null;
  // Derruba só o processo iniciado pelo ensaio, inclusive se a abertura falhar.
  const kill = async () => {
    if (running()) child.kill('SIGKILL');
    await closed;
    await browser?.close().catch(() => {});
    await wait(250);
  };
  try {
    const deadline = Date.now() + 12000;
    let page;
    while (running() && Date.now() < deadline) {
      await wait(100);
      if (!running()) break;
      browser ??= await chromium
        .connectOverCDP('http://127.0.0.1:' + port, { timeout: 1500 })
        .catch(() => null);
      page = browser?.contexts()[0]?.pages()[0];
      if (!page || page.url() === 'about:blank') continue;
      if (
        !['http://orbita.localhost/', 'orbita://localhost/', 'orbita://localhost'].includes(
          page.url(),
        )
      )
        break;
      // Compare dentro da página. Só o resultado sai, nunca os caminhos encontrados.
      const valid = await page.evaluate(({ list, clis }) => {
        if (typeof projects === 'undefined' || !projects.length) return null;
        return (
          projects.length === list.length &&
          list.every((p) => projects.some((x) => x.id === p.id && x.path === p.path)) &&
          agents.length === clis.length &&
          clis.every((c) => agents.some((x) => x.id === c.id && x.exe === c.exe))
        );
      }, box.expected);
      if (valid === null) continue;
      if (!valid || !running()) break;
      // Quando a janela está coberta, o Playwright precisa consultar por tempo.
      const original = page.waitForFunction.bind(page);
      page.waitForFunction = (fn, arg) =>
        original(fn, arg, { polling: 40 }).catch(async (e) => {
          // Sem isto, uma espera estourada não diz se o app recusou, travou ou só demorou.
          const seen = await page
            .evaluate(() => ({ aviso: document.querySelector('#notice').textContent, janela: modal, projeto: current, ocupado: busy }))
            .catch(() => 'página sem resposta');
          e.message += ' Na tela: ' + JSON.stringify(seen);
          // O detalhe impresso é a pilha, que já nasceu sem este texto.
          e.stack = e.message + '\n' + e.stack;
          throw e;
        });
      return { page, kill, pid: child.pid };
    }
  } catch {
    // Não exponha informações de outra janela em mensagens de diagnóstico.
  }
  await kill();
  throw new Error(
    'Não foi possível confirmar o perfil descartável do Órbita. Feche o app em uso e confira o pacote.',
  );
}
// Libera as três IAs em todos os projetos, numa gravação só. Uma por projeto, bem na
// abertura do app e com outro ensaio ao lado, passava do limite de espera.
async function allow(page) {
  await page.evaluate(() => {
    const all = projects.map((p) => [p.id, ['codex', 'claude', 'agy']]);
    send('policy', projects[0].id, '', { choices: Object.fromEntries(all) });
  });
  await page.waitForFunction(() => projects.every((p) => !policies[p.id]?.pending.length));
}
// Informa a conversa do Antigravity como ele faz: pelo cmd.exe, com o escape comum do Windows.
// Chamar o executável direto esconderia um comando que o cmd não consegue abrir.
function tellAgy(start, id) {
  const { command } = JSON.parse(start.text.match(/\{"statusLine":\{.*?\}\}/)[0]).statusLine;
  const sent = spawnSync('cmd', ['/d', '/c', command], { input: JSON.stringify({ conversation_id: id }) });
  if (sent.status !== 0) throw new Error('O comando de estado do Antigravity não abriu.');
}
// Encerra as sessões do projeto e espera o app confirmar. A tela some na hora, mas a trava de
// edição só abre quando o processo sai de verdade. Pedir outra antes disso é recusado.
const endSessions = (page) =>
  page.evaluate(
    () =>
      new Promise((resolve) => {
        const left = new Set(list().map((t) => t.sid)), original = window.receive;
        if (!left.size) return resolve();
        window.receive = (m) => {
          original(m);
          if (m.type !== 'done' || !left.delete(m.sid) || left.size) return;
          window.receive = original;
          resolve();
        };
        for (const sid of [...left]) removeSession(sid);
      }),
  );
const clean = (box) =>
  fs.rmSync(box.base, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 });
module.exports = { protect, prepare, open, allow, clean, wait, tellAgy, endSessions };
