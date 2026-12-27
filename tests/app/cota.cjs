'use strict';
// Aviso de volta da cota no app real, com a janela minimizada. As CLIs são de mentira.
const { prepare, open, clean, wait } = require('./app.cjs'),
  { execFileSync } = require('node:child_process'),
  assert = require('node:assert/strict'),
  fs = require('node:fs'),
  path = require('node:path');
(async () => {
  const box = prepare('cota', ['Loja']);
  let app;
  const write = (cli, value) =>
    fs.writeFileSync(path.join(box.home, '.local/bin', `cota-${cli}.json`), JSON.stringify(value));
  const codex = (usedPercent, resetsAt) =>
    write('codex', {
      rateLimits: { limitId: 'codex', primary: { usedPercent, windowDurationMins: 300, resetsAt } },
    });
  const agy = (left, reset) =>
    write('agy', { response: `Claude and GPT models\tFive Hour Limit Remaining\t${left}%\t${reset}` });
  const queries = () =>
    box.starts().filter((s) => /^(app-server|usage)/.test(s.text)).map((s) => s.agent);
  try {
    app = await open(box, 9367);
    const { page } = app;
    page.setDefaultTimeout(30000);
    const soon = Math.floor(Date.now() / 1000) + 12;
    codex(100, soon);
    agy(0, new Date(soon * 1000).toISOString().slice(0, 19) + 'Z');
    await page.evaluate(() => {
      // O Playwright finge que a janela está sempre em foco. Sem ele, minimizada fica sem foco.
      document.hasFocus = () => false;
      window.rings = 0;
      const { webview } = window.chrome,
        post = webview.postMessage.bind(webview);
      webview.postMessage = (text) => {
        if (JSON.parse(text).op === 'ring') rings++;
        return post(text);
      };
      quotaDialog();
      queryQuota('codex');
      queryQuota('agy');
    });
    await page.waitForFunction(() => quotaStatus.get('codex')?.data && quotaStatus.get('agy')?.data);
    assert.equal(
      await page.locator('.quota-card', { hasText: 'avisa quando der a hora' }).count(),
      2,
      'as duas contas prometem aviso; tela aberta: ' + (await page.evaluate(() => modal)),
    );
    await page.evaluate(() => dismiss());
    assert.deepEqual(queries().sort(), ['agy', 'codex']);
    // Minimiza só a janela aberta por este ensaio.
    execFileSync('powershell.exe', [
      '-NoProfile',
      '-Command',
      `Add-Type -Name J -Namespace O -MemberDefinition '[DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int c); [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);'; $h=(Get-Process -Id ${app.pid}).MainWindowHandle; [void][O.J]::ShowWindow($h, 6); Start-Sleep -Milliseconds 300; if (-not [O.J]::IsIconic($h)) { exit 1 }`,
    ]);
    // Adianta só a folga de um minuto. O relógio do app continua o de verdade.
    await page.evaluate(() => {
      const real = Date.now.bind(Date);
      Date.now = () => real() + 60000;
    });
    assert.equal(await page.locator('[data-action=quota-back]').count(), 0, 'ainda não deu a hora');
    await page.waitForFunction(() => document.querySelector('[data-action=quota-back]'));
    assert.ok(Date.now() >= soon * 1000, 'nunca antes da hora marcada');
    assert.equal(
      await page.locator('[data-action=quota-back]').getAttribute('aria-label'),
      '2 cotas devem ter voltado',
    );
    assert.equal(await page.evaluate(() => rings), 1);
    assert.equal(queries().length, 2, 'nada foi consultado sozinho');
    codex(0, soon + 18000);
    agy(100, '');
    await page.evaluate(() => document.querySelector('[data-action=quota-back]').click());
    await page.waitForFunction(() => quotaStatus.get('codex')?.data && quotaStatus.get('agy')?.data);
    assert.equal(queries().length, 4, 'o clique confere cada conta uma vez');
    assert.equal(await page.evaluate(() => quotaStatus.get('codex').data.window.left), 100);
    assert.equal(await page.locator('[data-action=quota-back]').count(), 0);
    await wait(200);
    assert.deepEqual(box.inputs(), [], 'nada foi digitado em nenhuma IA');
    console.log('PASS cota: avisa minimizado, na hora, uma vez, e só confere no clique');
  } finally {
    await app?.kill();
    clean(box);
  }
})().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
