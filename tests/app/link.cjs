'use strict';
// Link do terminal no app de verdade. O endereço passa pelo Windows até a tela, a pergunta é do
// Órbita e nenhuma janela nova abre sozinha. Com ORBITA_NAVEGADOR=1, o último passo abre uma aba
// no navegador padrão e confirma a visita num servidor desta própria máquina.
const { prepare, open, allow, clean, wait } = require('./app.cjs'),
  assert = require('node:assert/strict'),
  { execFileSync } = require('node:child_process'),
  fs = require('node:fs'),
  path = require('node:path'),
  http = require('node:http');
// O perfil do ensaio faz o navegador abrir separado do da pessoa. Fecha só o que recebeu este endereço.
function closeBrowser(site) {
  const script =
    'Get-CimInstance Win32_Process | Where-Object { $_.ProcessId -ne $PID -and $_.Name -ne "powershell.exe" -and $_.CommandLine -and $_.CommandLine.Contains($env:ENSAIO_SITE) } | ForEach-Object { $null = & taskkill.exe /F /T /PID $_.ProcessId 2>$null; $_.Name }';
  return execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    env: { ...process.env, ENSAIO_SITE: site + '/aberto' },
    windowsHide: true,
    encoding: 'utf8',
  }).trim();
}
(async () => {
  const visits = [];
  const server = http.createServer((req, res) => {
    visits.push(req.url);
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.end('<title>Teste do Órbita</title><p>O link abriu. Esta aba é de teste e fecha sozinha.</p><script>setTimeout(close, 4000)</script>');
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  const site = `http://127.0.0.1:${server.address().port}`;
  const box = prepare('link', ['Loja']);
  // Sem isto, o Chrome novo para na tela de boas-vindas e não visita nada.
  const chrome = path.join(box.home, 'AppData/Local/Google/Chrome/User Data');
  fs.mkdirSync(chrome, { recursive: true });
  fs.writeFileSync(path.join(chrome, 'First Run'), '');
  let app;
  try {
    app = await open(box, 9373);
    const { page } = app;
    page.setDefaultTimeout(6000);
    const native = [];
    page.on('dialog', (d) => (native.push(d.message()), d.dismiss()));
    await allow(page);
    await page.evaluate(() => launch(1, 'claude', { edit: false }));
    await page.waitForFunction(() => sessions.size === 1);
    for (let i = 0; i < 125 && !box.starts().length; i++) await wait(40);
    const url = site + '/aberto?tema=1&texto=a%20b#parte';
    const clickLink = async () => {
      await page.evaluate((url) => send('input', active().sid, `/link ${url}\r`), url);
      const find = () =>
        page.evaluate(() => {
          const { term, host } = active(), buffer = term.buffer.active;
          for (let row = 0; row < term.rows; row++) {
            const at = buffer.getLine(buffer.viewportY + row)?.translateToString().indexOf('abrir a página');
            if (!(at >= 0)) continue;
            const r = host.querySelector('.xterm-screen').getBoundingClientRect();
            return { x: r.x + (r.width / term.cols) * (at + 3.5), y: r.y + (r.height / term.rows) * (row + 0.5) };
          }
        });
      let at;
      for (let i = 0; i < 100 && !(at = await find()); i++) await wait(40);
      assert.ok(at, 'o link não apareceu no terminal');
      await wait(120);
      await page.mouse.move(at.x, at.y + 90);
      await wait(80);
      await page.mouse.move(at.x, at.y);
      await wait(80);
      await page.mouse.click(at.x, at.y);
      await page.waitForFunction(() => dialog.open && modal === 'link');
    };
    await clickLink();
    assert.ok((await page.innerText('dialog')).includes(url));
    if (process.env.CAPTURA) await page.screenshot({ path: process.env.CAPTURA });
    await page.click('dialog .ops [data-action=dismiss]');
    // A tela sozinha não abre janela, e o app recusa o que não for site.
    assert.equal(await page.evaluate((site) => !window.open(site + '/janela'), site), true);
    for (const bad of ['file:///C:/Windows/win.ini', 'C:\\Windows\\win.ini', 'https://a.test@b.test/']) {
      await page.evaluate((bad) => (($('#notice').hidden = true), send('link', 0, bad)), bad);
      await page.waitForFunction(() => !$('#notice').hidden && /não pode ser aberto/.test($('#notice').textContent));
    }
    await wait(300);
    assert.deepEqual([visits, native], [[], []]);
    assert.deepEqual(box.inputs().map((x) => x.text), ['/link ' + url]);
    let end = 'sem abrir o navegador';
    if (process.env.ORBITA_NAVEGADOR) {
      await clickLink();
      await page.click('#link-open');
      for (let i = 0; i < 300 && !visits.length; i++) await wait(50);
      await wait(700);
      assert.deepEqual(visits.filter((v) => v !== '/favicon.ico'), ['/aberto?tema=1&texto=a%20b']);
      // O navegador continua aberto depois do Órbita, sem prender a pasta do app.
      await app.kill();
      app = null;
      const folder = path.dirname(box.exe);
      fs.renameSync(folder, folder + ' movida');
      end = 'e o navegador visitou uma vez';
    }
    console.log('PASS link: pergunta do Órbita, janela nova bloqueada, só site é aceito, ' + end);
  } finally {
    await app?.kill();
    if (process.env.ORBITA_NAVEGADOR) closeBrowser(site), await wait(600);
    server.closeAllConnections();
    server.close();
    clean(box);
  }
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
