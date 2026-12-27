'use strict';
// Rodada inteira no app de verdade, com CLIs de mentira que seguem um roteiro: confirmando
// cada envio, conversando sozinhas e com o app derrubado no meio.
const { prepare, open, allow, clean, wait, endSessions } = require('./app.cjs'),
  assert = require('node:assert/strict'),
  fs = require('node:fs'),
  path = require('node:path');
const PORT = 9371;
const block = (...lines) => ['Certo.', '[[ORBITA {CODE}]]', ...lines, '[[/ORBITA {CODE}]]'].join('\n');
const ask = (to, mode, title, text) =>
  ['[[ORBITA {CODE}]]', 'tipo: pedido', 'para: executora ' + to, 'modo: ' + mode, 'título: ' + title, 'texto: ' + text, '[[/ORBITA {CODE}]]'].join('\n');
const answer = (what) => block('tipo: resposta', 'feito: ' + what, 'arquivos: web/a.js', 'testes: conferi', 'dúvida: nenhuma');
const finish = (what) => block('tipo: conclusão', 'texto: ' + what);
// Cada IA muda de papel de uma rodada para outra. A ordem é a das mensagens que ela recebe.
const scripts = {
  claude: [
    ask(1, 'edição', 'Mudar', 'PEDIDO-UM') + '\n' + ask(2, 'revisão', 'Rever', 'PEDIDO-DOIS'),
    '@menu\n' + block('tipo: espera'),
    ask(1, 'edição', 'Mudar de novo', 'PEDIDO-TRES'),
    finish('FIM-UM'),
    answer('RESPOSTA-SOZINHA'),
    answer('RESPOSTA-TARDIA'),
  ],
  codex: [
    block('tipo: pergunta', 'texto: PERGUNTA-UM'),
    answer('RESPOSTA-UM'),
    // Bloco citado de um arquivo, com código que não é o desta mensagem. Vem o lembrete.
    '[[ORBITA AAAAAAAAAAAA]]\ntipo: conclusão\ntexto: ISCA\n[[/ORBITA AAAAAAAAAAAA]]',
    ask(1, 'edição', 'Sozinha', 'PEDIDO-SOZINHO'),
    finish('FIM-DOIS'),
  ],
  agy: [answer('RESPOSTA-DOIS'), ask(1, 'revisão', 'Antes da queda', 'PEDIDO-QUEDA')],
};
(async () => {
  const box = prepare('mandante', ['Loja']);
  const bin = path.join(box.home, '.local/bin');
  for (const [name, replies] of Object.entries(scripts))
    fs.writeFileSync(path.join(bin, `roteiro-${name}.txt`), replies.join('\n===\n'));
  let app, page;
  const boot = async () => {
    app = await open(box, PORT);
    page = app.page;
    page.setDefaultTimeout(15000);
  };
  const until = async (what, test, ms = 20000) => {
    const end = Date.now() + ms;
    while (!(await test())) {
      if (Date.now() > end)
        throw new Error(`${what}. Rodada: ${JSON.stringify(await page.evaluate(() => round))} ${await page.textContent('#orders')}`);
      await wait(100);
    }
  };
  const times = (mark, agent) => box.inputs().filter((v) => v.text.includes(mark) && (!agent || v.agent === agent)).length;
  const begin = async (lead, one, two, goal, alone) => {
    await page.evaluate(() => {
      home = false;
      draw();
      if (modal) dismiss();
      newOrder();
    });
    await page.selectOption('#order-lead', lead);
    await page.selectOption('#order-one', one);
    await page.selectOption('#order-two', two);
    await page.fill('#order-goal', goal);
    if (alone) {
      await page.check('[name=rhythm][value=alone]');
      await page.fill('#order-cap', String(alone));
    }
    await page.click('dialog [type=submit]');
    await page.waitForFunction(() => round);
  };
  /// Espera um cartão com este texto, confere e clica no único botão.
  const approve = async (mark) => {
    await until('não chegou o cartão ' + mark, () =>
      page.evaluate((m) => !!round.card && !round.card.approved && !round.wait && round.card.text.includes(m), mark));
    assert.equal(times(mark), 0, 'nada sai antes do clique');
    await page.click('[data-action=order-send]');
  };
  const close = async () => {
    await page.click('[data-action=order-approve], [data-action=order-end]');
    await page.waitForFunction(() => !round);
    await endSessions(page);
  };
  try {
    await boot();
    await allow(page);
    await page.evaluate(() => send('task_create', 1, 'Filtros', { sids: [] }));
    await page.waitForFunction(() => taskOf(1));

    // 1. Confirmando cada envio, com duas executoras.
    await begin('claude', 'codex', 'agy', 'OBJETIVO-UM');
    await until('a abertura não chegou', () => times('OBJETIVO-UM', 'claude') === 1);
    await approve('PEDIDO-UM');
    await until('o pedido não chegou', () => times('PEDIDO-UM', 'codex') === 1);
    await approve('PEDIDO-DOIS');
    await until('o segundo pedido não chegou', () => times('PEDIDO-DOIS', 'agy') === 1);
    await until('faltam as duas voltas', () => page.evaluate(() => round.queued === 2));
    assert.deepEqual(
      await page.evaluate(() => round.members.map((m) => sessions.get(m.sid).edit)),
      [false, true, false],
      'só quem recebeu pedido de edição edita',
    );
    const first = await page.evaluate(() => round.card.text.match(/PERGUNTA-UM|RESPOSTA-DOIS/)[0]);
    const second = first === 'PERGUNTA-UM' ? 'RESPOSTA-DOIS' : 'PERGUNTA-UM';
    await approve(first);
    // A mandante responde e abre um menu na tela. Nada pode ser escrito ali.
    await until('a volta não chegou', () => times(first, 'claude') === 1);
    await page.waitForFunction(() => round.members[0].state === 'free');
    await approve(second);
    await page.waitForFunction(() => /perguntando/.test($('#order-hint')?.textContent));
    await wait(1500);
    assert.equal(times(second), 0);
    // A pessoa responde ao menu e deixa um texto pela metade.
    const lead = await page.evaluate(() => round.members[0].sid);
    const type = (text) => page.evaluate(([sid, text]) => send('input', sid, text), [lead, text]);
    await type('\r');
    await wait(300);
    await type('abc');
    await wait(4500);
    assert.equal(times(second), 0, 'texto da pessoa segura o envio');
    await type('\x7f\x7f\x7f');
    await until('o envio não voltou', () => times(second, 'claude') === 1);
    // Parar com um cartão pronto, e voltar.
    await page.waitForFunction(() => round.card?.text.includes('PEDIDO-TRES'));
    await page.click('[data-action=order-stop]');
    await page.waitForFunction(() => round.paused);
    await wait(1000);
    assert.equal(times('PEDIDO-TRES'), 0);
    assert.equal(await page.evaluate(() => list(1).filter((t) => !t.done).length), 3, 'terminais continuam');
    await page.click('[data-action=order-resume]');
    await approve('PEDIDO-TRES');
    await approve('RESPOSTA-UM');
    await until('faltou a conclusão', () => page.evaluate(() => round.done && round.conclusion === 'FIM-UM'));
    for (const mark of ['OBJETIVO-UM', 'PEDIDO-UM', 'PEDIDO-DOIS', 'PEDIDO-TRES', 'PERGUNTA-UM', 'RESPOSTA-UM', 'RESPOSTA-DOIS'])
      assert.equal(times(mark), 1, mark + ' foi uma vez só');
    assert.deepEqual(box.starts().map((s) => s.agent).sort(), ['agy', 'claude', 'codex']);
    // Só o Claude tem um pedido para sair do plano, e aceitar ali daria edição à mandante.
    for (const s of box.starts()) assert.equal(s.text.includes('--disallowedTools ExitPlanMode'), s.agent === 'claude', s.agent);
    await close();

    // 2. Conversando sozinhas. Ninguém clica.
    await begin('codex', 'claude', '', 'OBJETIVO-DOIS', 6);
    await until('faltou a conclusão', () => page.evaluate(() => round.done), 60000);
    assert.deepEqual(await page.evaluate(() => [round.conclusion, round.used]), ['FIM-DOIS', 3]);
    assert.equal(box.inputs().some((v) => v.text.includes('ISCA')), false, 'código errado não vira mensagem');
    assert.deepEqual([times('PEDIDO-SOZINHO'), times('RESPOSTA-SOZINHA')], [1, 1]);
    await close();

    // 3. O app cai logo depois do envio. Na volta está parado e nada é repetido.
    await begin('agy', 'claude', '', 'OBJETIVO-TRES', 6);
    await until('o pedido não chegou', () => times('PEDIDO-QUEDA', 'claude') === 1);
    await app.kill();
    const saved = fs.readFileSync(path.join(box.data, 'rodada-v1.dat'));
    assert.equal(saved.includes('PEDIDO-QUEDA'), false);
    const [starts, inputs] = [box.starts().length, box.inputs().length];
    await boot();
    await wait(2500);
    assert.deepEqual(await page.evaluate(() => [!!round.paused, round.left, round.card]), [true, null, null]);
    assert.deepEqual([box.starts().length, box.inputs().length], [starts, inputs], 'nada abre nem é reenviado');
    await page.click('[data-action=order-resume]');
    await until('faltou o aviso à mandante', () => page.evaluate(() => /Sem resposta confirmada/.test(round.card?.text)));
    await wait(1500);
    assert.deepEqual([box.starts().length, times('PEDIDO-QUEDA')], [starts, 1], 'mesmo ao retomar, espera o clique');
    // Com o clique, volta à mesma conversa da mandante.
    await page.click('[data-action=order-send]');
    await until('a mandante não voltou', () => times('Sem resposta confirmada', 'agy') === 1);
    assert.match(box.starts().at(-1).text, /--conversation /);
    console.log('PASS mandante: rodada confirmada, rodada sozinha e queda no meio, sem envio repetido');
  } finally {
    await app?.kill();
    clean(box);
  }
})().catch((e) => {
  console.error(process.env.DETALHE ? e.message + '\n' + e.stack : e.message);
  process.exit(1);
});
