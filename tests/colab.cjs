'use strict';
// Tela do Modelo no Colab, com as respostas do app inventadas. Nada é ligado nem instalado.
const { chromium } = require('playwright-core'),
  assert = require('node:assert/strict'),
  path = require('node:path'),
  { pathToFileURL } = require('node:url');
const shots = process.env.COLAB_FOTOS;
(async () => {
  const browser = await chromium.launch({
    executablePath: process.env.ProgramFiles + '\\Google\\Chrome\\Application\\chrome.exe',
    headless: true,
  });
  const failures = [];
  try {
    const p = await browser.newPage({ viewport: { width: 1200, height: 740 } });
    p.setDefaultTimeout(2500);
    p.on('pageerror', (e) => failures.push(e.message));
    await p.addInitScript(() => {
      window.fixture = {
        type: 'state',
        store: {
          projects: [
            { id: 1, name: 'Loja', path: 'D:\\Exemplo\\Loja', team: { lead: 'codex', build: 'codex', review: 'claude', tuning: {} } },
          ],
          last: 1,
          font: 15,
        },
        agents: ['codex', 'claude', 'agy'].map((id) => ({ id, name: { codex: 'Codex', claude: 'Claude Code', agy: 'Antigravity' }[id], exe: 'demo.exe' })),
        models: [],
      };
      window.sent = [];
      window.ipc = {
        postMessage(str) {
          const m = JSON.parse(str);
          sent.push(m);
          if (m.op === 'ready') setTimeout(() => receive(structuredClone(fixture)), 3);
        },
      };
    });
    await p.goto(pathToFileURL(path.resolve(__dirname, '../web/index.html')).href);
    await p.waitForFunction(() => projects.length === 1);
    const base = { checked: true, python: true, installed: true, signed: true, busy: '', quote: null, card: null, error: null, notice: null, full: false };
    const view = (extra) => p.evaluate((view) => receive({ type: 'colab', view }), { ...base, ...extra });
    const card = (phase, extra = {}) => ({ name: 'orbita-1', gpu: 'L4', phase, model: 'gpt-oss-20b', context: 131072, pct: null, since: Date.now() - 12 * 60000, deadline: Date.now() + 18 * 60000, price: 2.73, until: 0, ...extra });
    const quote = { id: 7, gpu: 'L4', minutes: 30, model: 'auto', left: 599.5, price: 2.73, known: true, at: 1797971100000, most: 1.365 };
    const ops = () => p.evaluate(() => sent.filter((m) => m.op === 'colab').map((m) => ({ text: m.text, ...m })));
    const last = async () => (await ops()).at(-1);
    const box = p.locator('dialog');
    const click = (name) => box.locator(`[data-action="${name}"]`).click();
    const text = () => box.innerText();
    let n = 0;
    const photo = async (name) => {
      if (shots) await p.screenshot({ path: path.join(shots, `${String(++n).padStart(2, '0')}-${name}.png`) });
    };
    const check = async (name, run) => {
      try {
        await view({ checked: false });
        await p.evaluate(() => {
          if (dialog.open) dismiss();
          for (const sid of [...sessions.keys()]) removeSession(sid);
          $('#notice').hidden = true;
          busy = false;
          sent.length = 0;
        });
        await run();
      } catch (e) {
        failures.push(`${name}: ${e.message}`);
      }
    };
    const openIt = () => p.evaluate(() => actions.colab());

    await check('quem não usa só vê uma linha em Configurações', async () => {
      assert.equal(await p.locator('#colab-live').innerText(), '');
      assert.equal(await p.locator('body >> text=/colab/i').count(), 0);
      await p.evaluate(() => settings());
      assert.equal(await box.locator('text=/colab/i').count(), 1);
      await photo('configuracoes');
      await click('colab');
      assert.equal((await last()).text, 'check');
    });
    await check('sem Python diz o que instalar', async () => {
      await openIt();
      await view({ python: false, installed: false, signed: false });
      assert.match(await text(), /Python 3\.12.*python\.org/s);
      assert.equal(await box.locator('[data-action=colab-install]').count(), 0);
      await photo('sem-python');
      await click('colab-python');
      assert.match(await text(), /www\.python\.org/);
    });
    await check('mostra o que baixa e de onde antes do clique', async () => {
      await openIt();
      await view({ installed: false, signed: false });
      const t = await text();
      for (const part of ['google-colab-cli 0.8.1', 'pypi.org', '130 MB', 'huggingface.co']) assert.ok(t.includes(part), part);
      await photo('preparar');
      assert.deepEqual((await ops()).map((m) => m.text), ['check']);
      await click('colab-install');
      assert.equal((await last()).text, 'install');
      await view({ installed: false, signed: false, busy: 'install' });
      assert.equal(await box.locator('.primary').count(), 0);
      await view({ installed: false, signed: false, error: 'Não foi possível baixar.' });
      assert.equal(await box.getByRole('alert').innerText(), 'Não foi possível baixar.');
    });
    await check('login num terminal dentro da janela', async () => {
      await openIt();
      await view({ signed: false });
      assert.match(await text(), /não vê nem guarda sua senha/);
      await photo('entrar');
      await click('colab-login');
      assert.equal((await last()).text, 'login');
      await p.evaluate(() => receive({ type: 'colab_login', bytes: [...new TextEncoder().encode('Cole o código aqui: ')] }));
      await p.waitForFunction(() => document.querySelector('.colab-term').innerText.includes('Cole o código'));
      await photo('terminal');
      // O navegador pode abrir na janela errada. O endereço inteiro tem de estar à mão, mesmo quebrado em linhas.
      const link = 'https://accounts.google.com/o/oauth2/auth?response_type=code&state=' + 'aB3_-%2F'.repeat(40) + 'fim';
      await click('colab-login-copy');
      assert.match(await p.innerText('#notice'), /ainda não apareceu/);
      await p.evaluate((link) => {
        const lines = link.match(/.{1,88}/g).join('\r\n');
        receive({ type: 'colab_login', bytes: [...new TextEncoder().encode(`\r\n\r\n${lines}\r\n\r\nCole o código aqui e aperte Enter: `)] });
        document.addEventListener('copy', () => (window.copied = String(document.getSelection()) || document.activeElement.value), { once: true });
      }, link);
      await p.waitForFunction(() => document.querySelector('.colab-term').innerText.includes('aperte Enter'));
      await click('colab-login-copy');
      assert.equal(await p.evaluate(() => window.copied), link);
      assert.match(await p.innerText('#notice'), /Link copiado/);
      assert.ok(await p.evaluate(() => document.activeElement.closest('.colab-term')), 'o teclado volta ao terminal');
      const fits = await p.evaluate(() => { const t = $('.colab-term'); return t.scrollWidth <= t.clientWidth; });
      assert.ok(fits, 'o terminal cabe na janela');
      await p.keyboard.type('4/x');
      assert.deepEqual((await ops()).filter((m) => m.text === 'login_input').map((m) => m.data), ['4', '/', 'x']);
      // Uma atualização qualquer não pode apagar o terminal.
      await view({ signed: false });
      assert.equal(await box.locator('.colab-term').count(), 1);
      await p.evaluate(() => receive({ type: 'colab_login', done: true }));
      await view({});
      assert.equal(await box.locator('[name=colab-gpu]').count(), 3);
      await view({ signed: false });
      await click('colab-login');
      await click('colab-login-stop');
      await p.waitForFunction(() => sent.at(-1).text === 'login_stop');
    });
    await check('escolhe, vê o custo e só então liga', async () => {
      await openIt();
      await view({});
      assert.ok(await box.locator('[value=L4]').isChecked());
      await photo('escolha');
      await box.locator('[data-colab-pick=minutes][value="60"]').check();
      await view({});
      assert.ok(await box.locator('[data-colab-pick=minutes][value="60"]').isChecked(), 'a escolha sobrevive a atualizações');
      await click('colab-quote');
      const asked = await last();
      assert.deepEqual([asked.text, asked.gpu, asked.minutes, asked.model], ['quote', 'L4', 60, 'auto']);
      await view({ quote });
      const t = await text();
      for (const part of ['599,50', '2,73', '1,37', 'até 30 min', 'máquina do Google']) assert.ok(t.includes(part), part);
      await photo('custo');
      assert.ok(!(await ops()).some((m) => m.text === 'on'));
      await click('colab-on');
      assert.deepEqual([(await last()).text, (await last()).quote], ['on', 7]);
      await view({ quote: { ...quote, known: false, at: null, price: 14, most: 7, gpu: 'G4' } });
      assert.match(await text(), /só informa o preço.*depois de ligar/s);
      await view({ quote: { ...quote, left: 0.5 } });
      assert.ok(await box.locator('[data-action=colab-on]').isDisabled());
      assert.match(await text(), /saldo não cobre/);
    });
    await check('sem vaga oferece insistir e cancelar', async () => {
      await openIt();
      await view({ quote, full: true, error: 'Sem vaga agora para esta placa.' });
      await photo('sem-vaga');
      await click('colab-insist');
      assert.deepEqual([(await last()).text, (await last()).insist, (await last()).quote], ['on', true, 7]);
      await view({ card: card('asking', { since: 0, deadline: 0, price: 0, until: Date.now() + 3600000 }) });
      assert.match(await text(), /por até 1 hora/);
      await click('colab-off');
      assert.equal((await last()).text, 'off');
    });
    await check('mostra as fases, o tempo e o gasto', async () => {
      await openIt();
      await view({ card: card('downloading', { pct: 40 }) });
      assert.match(await text(), /Baixando o modelo · 40%/);
      assert.match(await text(), /12 min · 0,55 créditos/);
      assert.match(await text(), /Devolve sozinho em 18 min/);
      await photo('baixando');
      const foot = p.locator('#colab-live');
      assert.match(await foot.innerText(), /Colab L4[\s\S]*12 min · 0,55 créditos[\s\S]*Devolver/);
      await p.evaluate(() => (colab.card.since -= 60000));
      await p.waitForFunction(() => document.querySelector('#colab-live i').innerText.startsWith('13 min'));
      await p.evaluate(() => draw());
      assert.match(await foot.innerText(), /13 min/);
    });
    await check('abre o Codex no projeto, em revisão ou edição', async () => {
      await openIt();
      await view({ card: card('ready') });
      assert.match(await text(), /Loja[\s\S]*Abrir Codex com este modelo/);
      assert.match(await text(), /máquina do Google/);
      await photo('pronto');
      await box.locator('[data-mode=edit]').click();
      await click('colab-open');
      const start = await p.evaluate(() => sent.findLast((m) => m.op === 'start'));
      assert.deepEqual([start.id, start.text, start.edit, start.colab, start.task], [1, 'codex', true, true, undefined]);
      await p.evaluate(() => receive({ type: 'started', id: 1, sid: 5, agent: 'codex', edit: true, label: 'Codex · gpt-oss-20b no Colab', colab: 'orbita-1' }));
      const mark = p.locator('.colab-mark');
      assert.equal(await mark.innerText(), 'Colab');
      await photo('sessao');
      // A sessão do Colab não serve de etapa da equipe.
      assert.ok(!(await p.evaluate(() => matchesSession({ ...sessions.get(5), edit: false }, 'lead', { lead: 'codex', tuning: {} }))));
      await view({ card: card('dropped') });
      assert.equal(await mark.innerText(), 'Colab · sem ligação');
      assert.match(await p.locator('#notice').innerText(), /não troca de modelo sozinho/);
      await openIt();
      await photo('caiu');
      await click('colab-relink');
      assert.equal((await last()).text, 'relink');
      await view({ card: card('ready') });
      await click('colab-off');
      assert.match(await text(), /para de responder/);
      assert.equal((await last()).text, 'relink', 'com sessão aberta, pergunta antes');
      await click('colab-off-now');
      assert.equal((await last()).text, 'off');
      await view({ error: 'O tempo escolhido acabou.' });
      assert.equal(await mark.innerText(), 'Colab · desligado');
      assert.match(await p.locator('#notice').innerText(), /tempo escolhido acabou/);
      assert.equal(await p.locator('#colab-live').innerText(), '');
    });
    await check('sessão comum não ganha marca nem muda', async () => {
      await p.evaluate(() => receive({ type: 'started', id: 1, sid: 6, agent: 'codex', edit: false, colab: null }));
      await view({ card: card('ready') });
      assert.equal(await p.locator('.colab-mark').count(), 0);
    });
    await check('devolução sem confirmação aparece sozinha e com destaque', async () => {
      await view({ card: card('returning') });
      await view({ card: card('unconfirmed') });
      const t = await text();
      assert.match(t, /não confirmou a devolução/);
      assert.match(t, /Gerenciar sessões/);
      assert.ok(!/devolvida|devolve sozinho/i.test(t));
      await photo('sem-confirmacao');
      await click('colab-forget');
      assert.equal((await last()).text, 'forget');
      // Registro ilegível: sem nome, não há o que tentar de novo.
      await view({ card: card('unconfirmed', { name: '', gpu: '', since: 0, model: null, context: 0 }) });
      assert.equal(await box.locator('[data-action=colab-off]').count(), 0);
    });
    await check('placa que sobrou aparece ao reabrir', async () => {
      await view({ card: card('left') });
      assert.match(await p.locator('#colab-live').innerText(), /Placa ainda ligada/);
      await p.locator('#colab-live [data-action=colab]').click();
      assert.match(await text(), /última vez que o Órbita fechou/);
      await photo('sobrou');
      await click('colab-off');
      assert.equal((await last()).text, 'off');
    });
    await check('texto do app não vira HTML', async () => {
      await openIt();
      await view({ error: '<img src=x onerror="window.mal=1">', card: null });
      await view({ card: card('ready', { gpu: '<b id=mal>' }) });
      assert.ok(await p.evaluate(() => !window.mal && !document.querySelector('#mal')));
    });
    await check('cabe na janela mínima', async () => {
      await p.setViewportSize({ width: 860, height: 560 });
      await view({ card: card('ready') });
      await p.evaluate(() => receive({ type: 'started', id: 1, sid: 8, agent: 'codex', edit: false, colab: 'orbita-1' }));
      const wide = await p.evaluate(() => { const f = $('footer'); return f.scrollWidth - f.clientWidth; });
      assert.ok(wide <= 0, `rodapé passou ${wide}px`);
      await photo('minima');
      await openIt();
      await view({});
      await photo('minima-escolha');
      const over = await p.evaluate(() => dialog.getBoundingClientRect().bottom - innerHeight);
      assert.ok(over <= 0);
    });
  } finally {
    await browser.close();
  }
  if (failures.length) {
    console.error(failures.join('\n'));
    process.exit(1);
  }
  console.log('PASS colab: instalar, entrar, custo, vaga, fases, sessão, queda, devolução e retorno');
})();
