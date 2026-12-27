'use strict';
// ENSAIO REAL: liga uma L4 de verdade, na conta de quem entrar, e GASTA CRÉDITOS do Colab.
// Teto: 20 minutos de placa e 1,40 crédito no valor mostrado. Só roda com COLAB_GASTAR=sim.
// Antes: ORBITA_EXE com o app, CODEX_EXE com o codex.exe de verdade. O perfil é descartável:
// login próprio no cofre, apagado no fim, e nenhum arquivo do Codex da pessoa é lido.
// A pessoa entra com o Google na janela do app quando o roteiro pedir.
const { prepare, open, allow, clean, wait } = require('./app.cjs'),
  { spawnSync } = require('node:child_process'),
  assert = require('node:assert/strict'),
  fs = require('node:fs'),
  os = require('node:os'),
  path = require('node:path');
const TETO = 20 * 60000;
if (process.env.COLAB_GASTAR !== 'sim' || !fs.existsSync(process.env.CODEX_EXE || '')) {
  console.error('Gasta créditos de verdade. Defina COLAB_GASTAR=sim e CODEX_EXE para continuar.');
  process.exit(2);
}
if (process.env.COLAB_FALSO) {
  console.error('COLAB_FALSO está definida. Feche este terminal e abra outro.');
  process.exit(2);
}
(async () => {
  const box = prepare('colab-real', ['Loja']);
  fs.copyFileSync(process.env.CODEX_EXE, path.join(box.home, '.local/bin/codex.exe'));
  // Perfil novo do Codex, sem login. A caixa simples evita o pedido de administrador da primeira vez.
  fs.mkdirSync(path.join(box.home, '.codex'));
  const project = box.expected.list[0].path;
  fs.writeFileSync(
    path.join(box.home, '.codex/config.toml'),
    `[windows]\nsandbox = "unelevated"\n[projects.'${project.toLowerCase()}']\ntrust_level = "trusted"\n[projects.'${project}']\ntrust_level = "trusted"\n`,
  );
  fs.writeFileSync(path.join(project, 'nota.txt'), 'A palavra combinada é JABUTICABA.\n');
  const programs = path.join(box.home, 'AppData/Local/Programs'),
    link = path.join(programs, 'Python');
  const real = path.join(os.homedir(), 'AppData/Local/Programs/Python');
  fs.mkdirSync(programs, { recursive: true });
  if (fs.existsSync(real)) fs.symlinkSync(real, link, 'junction');
  const home = path.join(box.data, 'Colab'),
    record = path.join(home, 'ligada.json');
  const bridge = (...args) => {
    const run = spawnSync(path.join(home, 'ambiente/Scripts/python.exe'), ['-I', path.join(home, 'ponte.py'), home, ...args], { encoding: 'utf8', timeout: 240000, windowsHide: true });
    return JSON.parse(run.stdout || '{"erro":"sem resposta"}');
  };
  const say = (text) => console.log(new Date().toTimeString().slice(0, 8), text);
  let app,
    since = 0,
    insisted = false,
    alarm;
  const click = (page, name) => page.evaluate((name) => dialog.querySelector(`[data-action="${name}"]`).click(), name);
  // Espera própria: baixar, entrar e ligar passam do limite comum dos ensaios.
  const until = async (page, what, fn, ms) => {
    const end = Date.now() + ms;
    for (;;) {
      if (await page.evaluate(fn)) return;
      const error = await page.evaluate(() => colab.error);
      if (error) throw new Error(`${what}: ${error}`);
      if (Date.now() > end || (since && Date.now() - since > TETO)) throw new Error('Passou do tempo: ' + what);
      await wait(1000);
    }
  };
  try {
    app = await open(box, 9382);
    const { page } = app;
    page.setDefaultTimeout(60000);
    // Rede de segurança: derruba o app no teto, e o vigia devolve a placa.
    const guard = () => {
      if (since && Date.now() - since > TETO) app?.kill();
      else alarm = setTimeout(guard, 2000);
    };
    guard();
    await allow(page);
    await page.evaluate(() => actions.colab());
    await until(page, 'conferir', () => !!dialog.querySelector('[data-action=colab-install]'), 60000);
    await click(page, 'colab-install');
    say('Baixando o programa do Google.');
    await until(page, 'preparar', () => !!dialog.querySelector('[data-action=colab-login]'), 15 * 60000);
    await click(page, 'colab-login');
    say('AGORA É COM A PESSOA: entre com o Google na janela do Órbita. Espero até 15 minutos.');
    await until(page, 'entrar', () => colab.signed && !colab.busy, 15 * 60000);
    if (await page.evaluate(() => !dialog.open)) await page.evaluate(() => actions.colab());
    await click(page, 'colab-quote');
    await until(page, 'custo', () => !!colab.quote, 90000);
    const quote = await page.evaluate(() => colab.quote);
    say(`Saldo ${quote.left}, ${quote.price} por hora, até ${quote.most.toFixed(2)} em ${quote.minutes} min.`);
    assert.ok(quote.gpu === 'L4' && quote.minutes === 30 && quote.most <= 1.4, 'valor acima do teto deste ensaio');
    // Sem vaga nada é cobrado. O app insiste por 1 hora com o mesmo login e o mesmo valor.
    // O teto só começa a contar quando o Google entrega a máquina.
    await click(page, 'colab-on');
    for (const end = Date.now() + 80 * 60000; ; await wait(1000)) {
      const now = await page.evaluate(() => ({ card: colab.card, full: colab.full, error: colab.error, busy: colab.busy }));
      since ||= now.card?.since || 0;
      if (now.card?.phase === 'ready') break;
      if (Date.now() > end || (since && Date.now() - since > TETO)) throw new Error('Passou do tempo: ficar pronto');
      if (now.card || now.busy || !now.error) continue;
      if (!now.full || insisted) throw new Error('ligar: ' + now.error);
      insisted = true;
      say('Sem vaga agora. O app vai tentar por 1 hora.');
      if (await page.evaluate(() => !dialog.open)) await page.evaluate(() => actions.colab());
      await click(page, 'colab-insist');
      await wait(3000);
    }
    const card = await page.evaluate(() => colab.card);
    say(`Pronto em ${Math.round((Date.now() - since) / 1000)} s: ${card.model}, ${card.price} por hora.`);
    await click(page, 'colab-open');
    await until(page, 'abrir o Codex', () => sessions.size === 1, 30000);
    await wait(12000);
    await page.evaluate(() => send('input', [...sessions.keys()][0], 'Leia o arquivo nota.txt e responda só com a palavra combinada.'));
    await wait(800);
    await page.evaluate(() => send('input', [...sessions.keys()][0], '\r'));
    const asked = Date.now();
    await until(
      page,
      'resposta do Codex',
      () => {
        const b = [...sessions.values()][0].term.buffer.active;
        let text = '';
        for (let i = 0; i < b.length; i++) text += b.getLine(i)?.translateToString(true) + '\n';
        return text.includes('JABUTICABA');
      },
      6 * 60000,
    );
    say(`O Codex leu o arquivo e respondeu pela placa em ${Math.round((Date.now() - asked) / 1000)} s.`);
    say('Derrubando o app com a placa ligada. O vigia tem de devolver.');
    await app.kill();
    app = null;
    for (let i = 0; i < 180 && fs.existsSync(record); i++) await wait(1000);
    assert.ok(!fs.existsSync(record), 'o vigia não confirmou a devolução em 3 minutos');
    const end = bridge('saldo');
    assert.equal(end.maquinas, 0, 'ainda há máquina aberta na conta: ' + JSON.stringify(end));
    say(`PASS colab real. Devolvida pelo vigia. Gasto de ${(quote.left - end.saldo).toFixed(2)} créditos, saldo ${end.saldo}.`);
  } finally {
    clearTimeout(alarm);
    await app?.kill();
    for (let i = 0; i < 300 && fs.existsSync(record); i++) await wait(1000);
    if (fs.existsSync(record)) {
      console.error('ATENÇÃO: a devolução NÃO foi confirmada e a placa pode estar gastando. Abra colab.research.google.com, Ambiente de execução, Gerenciar sessões, e encerre a máquina com placa. A pasta do ensaio ficou em ' + box.base);
      process.exitCode = 1;
    } else {
      if (fs.existsSync(path.join(home, 'ponte.py'))) say(bridge('sair').saiu ? 'Login do ensaio apagado.' : 'ATENÇÃO: o login do ensaio ficou no cofre do Windows (Orbita-Colab).');
      await wait(1000);
      // Solta só o atalho, antes de apagar a pasta. O Python de verdade fica como está.
      if (fs.existsSync(link)) fs.unlinkSync(link);
      clean(box);
    }
  }
})().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
