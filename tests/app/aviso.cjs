'use strict';
// Aviso do Windows no pacote: aparece com o app minimizado, o clique traz a sessão certa,
// voltar pela barra limpa o ícone e o ajuste desliga. O clique vem pela mensagem que o
// próprio Windows manda, porque o aviso pode estar calado pelo modo Não incomodar.
const { prepare, open, allow, clean, wait } = require('./app.cjs'),
  { execFileSync } = require('node:child_process'),
  assert = require('node:assert/strict');
const native = `Add-Type -Name W -Namespace O -MemberDefinition @'
[StructLayout(LayoutKind.Sequential)] public struct Id { public int cb; public IntPtr w; public uint id; public Guid g; }
[StructLayout(LayoutKind.Sequential)] public struct R { public int l, t, r, b; }
[DllImport("shell32.dll")] public static extern int Shell_NotifyIconGetRect(ref Id i, out R r);
[DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
[DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int c);
[DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
[DllImport("user32.dll")] public static extern void SwitchToThisWindow(IntPtr h, bool alt);
[DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
public delegate bool Each(IntPtr h, IntPtr l);
[DllImport("user32.dll")] public static extern bool EnumWindows(Each f, IntPtr l);
[DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint p);
[DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, System.Text.StringBuilder t, int n);
public static long Find(uint pid) { long f = 0; EnumWindows((h, l) => { uint p; GetWindowThreadProcessId(h, out p); var t = new System.Text.StringBuilder(64); GetWindowText(h, t, 64); if (p == pid && t.ToString().Contains("rbita")) f = (long)h; return f == 0; }, IntPtr.Zero); return f; }
public static bool Icon(IntPtr h, uint ticket) { var i = new Id { w = h, id = ticket }; i.cb = Marshal.SizeOf(i); R r; return Shell_NotifyIconGetRect(ref i, out r) == 0; }
'@
`;
(async () => {
  const box = prepare('aviso', ['Loja', 'Agenda']);
  let app;
  try {
    app = await open(box, 9361);
    const { page, pid } = app;
    page.setDefaultTimeout(6000);
    await allow(page);
    assert.equal(await page.evaluate(() => notices), false, 'exige aceite');
    await page.evaluate(() => send('notices', 0, '', { enabled: true }));
    await page.waitForFunction(() => notices);
    const ps = (text) =>
      execFileSync('powershell.exe', ['-NoProfile', '-Command', native + text], { encoding: 'utf8' }).trim();
    // Pelo título. O processo tem outra janela, interna, que o Windows às vezes diz ser a principal.
    const window = ps(`[O.W]::Find(${pid})`);
    assert.notEqual(window, '0', 'janela do app não encontrada');
    const run = (text) => ps(`$h=[IntPtr]${window}; ` + text).split(/\s+/);
    let ticket = 1;
    const look = () => {
      const [icon, small, front, main] = run(
        `[O.W]::Icon($h, ${ticket}); [O.W]::IsIconic($h); [O.W]::GetForegroundWindow() -eq $h; (Get-Process -Id ${pid}).MainWindowHandle -eq $h`,
      ).map((x) => x === 'True');
      if (process.env.DETALHE) console.log({ icon, small, front, main });
      return [icon, small];
    };
    for (const [i, [id, agent]] of [[1, 'codex'], [2, 'agy']].entries()) {
      await page.evaluate(([id, a]) => send('start', id, a, { edit: false }), [id, agent]);
      await page.waitForFunction((n) => sessions.size === n, i + 1);
    }
    const far = await page.evaluate(() => [...sessions.keys()][1]);
    await wait(400);
    // Quem controla a página simula o foco. O valor volta a ser o da janela de verdade.
    const away = (yes) =>
      page.evaluate((yes) => {
        document.hasFocus = () => !yes;
        select(1);
        attended(sessions.get([...sessions.keys()][1]));
      }, yes);
    const call = async () => {
      await page.evaluate((sid) => send('input', sid, '/sino\r'), far);
      await page.waitForFunction((sid) => sessions.get(sid).need === 'called', far);
      await wait(300);
      ticket = await page.evaluate(() => noticeSequence);
    };
    assert.deepEqual(look(), [false, false], 'sem aviso, sem ícone');
    run('[void][O.W]::ShowWindow($h, 6)');
    await away(true);
    await call();
    assert.deepEqual(look(), [true, true], 'o aviso está lá e a janela segue minimizada');
    if (process.env.ESPERA) await wait(+process.env.ESPERA);
    await page.evaluate(() => (document.hasFocus = () => true));
    const click = (id) => run(`[void][O.W]::PostMessage($h, 0x8000 + 71, [IntPtr]${id}, [IntPtr]0x405)`);
    click(ticket + 1);
    assert.deepEqual(look(), [true, true], 'ignora clique de outro aviso');
    click(ticket);
    await page.waitForFunction((sid) => active()?.sid === sid, far);
    assert.deepEqual(look(), [false, false], 'o clique traz a janela e limpa o ícone');

    run('[void][O.W]::ShowWindow($h, 6)');
    await away(true);
    await call();
    assert.equal(look()[0], true);
    // O mesmo caminho do Alt + Tab. Só restaurar não ativa a janela.
    const [front] = run('[O.W]::SwitchToThisWindow($h, $true); Start-Sleep -m 600; [O.W]::GetForegroundWindow() -eq $h');
    assert.equal(front, 'True', 'o Windows não deixou ativar a janela');
    assert.deepEqual(look(), [false, false], 'voltar pela barra também limpa');

    run('[void][O.W]::ShowWindow($h, 6)');
    click(ticket);
    assert.deepEqual(look(), [false, true], 'Alt+Tab expirou o clique');
    await page.evaluate(() => send('notices', 0, '', { enabled: false }));
    await page.waitForFunction(() => !notices);
    await away(true);
    await call();
    assert.deepEqual(look(), [false, true], 'desligado não mostra aviso');
    console.log('PASS aviso: aparece minimizado, clique certo, volta pela barra e desligado');
  } finally {
    await app?.kill();
    clean(box);
  }
})().catch((e) => {
  console.error(process.env.DETALHE ? e.stack : e.message);
  process.exit(1);
});
