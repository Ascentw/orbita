'use strict';
// Três defeitos vistos no uso da 0.8: Enter na busca, última linha do terminal e relatório claro.
const { chromium } = require('playwright-core'),
  assert = require('node:assert/strict'),
  path = require('node:path'),
  { pathToFileURL } = require('node:url');
(async () => {
  const browser = await chromium.launch({
    executablePath: process.env.ProgramFiles + '\\Google\\Chrome\\Application\\chrome.exe',
    headless: true,
  });
  const failures = [];
  const check = async (name, run) => {
    try {
      await run();
    } catch (e) {
      failures.push(`${name}: ${e.message}`);
    }
  };
  try {
    const p = await browser.newPage({ viewport: { width: 1320, height: 830 } });
    p.setDefaultTimeout(2700);
    p.on('pageerror', (e) => failures.push(e.message));
    await p.addInitScript(() => {
      const projects = ['Loja', 'Agenda'].map((name, i) => ({
        id: i + 1,
        name,
        path: 'D:\\Exemplo\\' + name,
      }));
      const agents = ['codex', 'claude', 'agy'].map((id) => ({ id, name: id, exe: 'demo.exe' }));
      const uuid = 'abc0';
      const store = {
        projects,
        last: 1,
        font: 15,
        chats: [
          {
            title: 'Agenda semanal',
            uuid,
            parent: null,
            project: 2,
            path: projects[1].path,
            at: 1,
            archived: false,
          },
        ],
        library: [{ id: uuid, parent: '' }],
      };
      let sid = 0;
      const state = () =>
        receive({ type: 'state', store: structuredClone(store), agents, models: [] });
      window.ipc = {
        postMessage(str) {
          const m = JSON.parse(str);
          setTimeout(() => {
            if (m.op === 'ready') state();
            if (m.op === 'select') {
              store.last = m.id;
              state();
            }
            if (m.op === 'start')
              receive({ type: 'started', id: m.id, sid: ++sid, agent: m.text, edit: m.edit });
          }, 3);
        },
      };
    });
    await p.goto(pathToFileURL(path.resolve(__dirname, '../web/index.html')).href);
    await p.waitForTimeout(120);

    const search = async (text) => {
      await p.keyboard.press('Control+k');
      await p.keyboard.type(text);
      await p.keyboard.press('Enter');
      await p.waitForTimeout(150);
      return p.evaluate(() => ({ project: current, modal: dialog.open ? modal : '' }));
    };
    await check('Enter abre o primeiro resultado da lista, que é o projeto', async () => {
      assert.deepEqual(await search('agen'), { project: 2, modal: '' });
    });
    await p.evaluate(() => {
      if (dialog.open) dismiss();
      if (!finder.hidden) actions.search();
      select(1);
    });
    await check('Enter em uma conversa deixa a janela aberta', async () => {
      assert.deepEqual(await search('semanal'), { project: 1, modal: 'continue' });
    });
    await p.evaluate(() => {
      if (dialog.open) dismiss();
      if (!finder.hidden) actions.search();
    });

    // O corte depende da sobra de altura, por isso varre tamanhos de janela e de painel.
    const cut = [];
    const measure = async (width, height) => {
      await p.setViewportSize({ width, height });
      await p.waitForTimeout(70);
      cut.push(
        ...(await p.evaluate(() =>
          list()
            .filter((t) => !t.pane.hidden)
            .map((t) => {
              const box = t.host.getBoundingClientRect(),
                text = t.host.querySelector('.xterm-screen').getBoundingClientRect();
              return {
                janela: innerWidth + 'x' + innerHeight,
                baixo: Math.round(box.bottom - text.bottom),
                direita: Math.round(box.right - text.right),
              };
            })
            .filter((x) => x.baixo < 0 || x.direita < 0),
        )),
      );
    };
    for (const count of [1, 2, 4]) {
      while ((await p.evaluate(() => list().length)) < count) {
        await p.evaluate(() => start(agents[1]));
        await p.waitForTimeout(90);
      }
      for (let i = 0; i < 6; i++) await measure(1320 - i * 7, 830 - i * 7);
      await measure(810, 575);
    }
    await check('nenhum terminal corta a última linha ou coluna', async () => {
      assert.equal(
        cut.length,
        0,
        `${cut.length} painéis cortados, por exemplo ${JSON.stringify(cut[0])}`,
      );
    });

    await check('a margem do terminal não vira uma moldura preta', async () => {
      const color = await p.evaluate(
        () => getComputedStyle(active().host.querySelector('.xterm-viewport')).backgroundColor,
      );
      assert.equal(color, 'rgba(0, 0, 0, 0)');
    });

    await p.setViewportSize({ width: 1320, height: 830 });
    // Contraste entre o texto e o fundo realmente visível atrás dele.
    const contrast = async (ext, text) => {
      await p.evaluate(
        ([ext, text]) =>
          receive({
            type: 'report',
            project: current,
            token: 1,
            file: { name: 'Teste.' + ext, ext, text },
          }),
        [ext, text],
      );
      const node = p.frameLocator('#pages iframe').locator('#alvo, h1, pre').last();
      await p.waitForTimeout(120);
      const sheet = await p.evaluate(() => getComputedStyle($('#pages iframe')).backgroundColor);
      return node.evaluate((el, sheet) => {
        const rgb = (v) => v.match(/[\d.]+/g).map(Number);
        const light = (c) => {
          const [r, g, b] = c.map((v) =>
            (v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4,
          );
          return 0.2126 * r + 0.7152 * g + 0.0722 * b;
        };
        let back = null;
        for (let n = el; n; n = n.parentElement) {
          const c = rgb(getComputedStyle(n).backgroundColor);
          if (c[3] !== 0) {
            back = c;
            break;
          }
        }
        back ??= rgb(sheet);
        const pair = [light(rgb(getComputedStyle(el).color).slice(0, 3)), light(back.slice(0, 3))];
        return {
          ratio: (Math.max(...pair) + 0.05) / (Math.min(...pair) + 0.05),
          dark: pair[1] < 0.2,
        };
      }, sheet);
    };
    for (const [name, html] of [
      [
        'fundo branco sem cor de texto',
        '<style>body{background:#fff}</style><p id="alvo">Texto</p>',
      ],
      ['sem estilo', '<p id="alvo">Texto</p>'],
      [
        'cabeçalho de tabela',
        '<style>body{background:#fff}</style><table><tr><th id="alvo">Tarefa</th></tr></table>',
      ],
      ['código em bloco claro', '<style>pre{background:#f4f4f4}</style><pre id="alvo">texto</pre>'],
      [
        'fundo escuro no html',
        '<style>html{background:#111;color:#eee}</style><p id="alvo">Texto</p>',
      ],
      [
        'fundo escuro no body',
        '<style>body{background:#111;color:#eee}</style><p id="alvo">Texto</p>',
      ],
      ['texto escuro sem fundo', '<style>body{color:#222}</style><p id="alvo">Texto</p>'],
    ])
      await check('Painel legível, ' + name, async () => {
        const { ratio } = await contrast('html', html);
        assert.ok(ratio >= 4.5, `contraste ${ratio.toFixed(2)}`);
      });
    // A folha toda segue o fundo do relatório, inclusive fora da largura máxima dele.
    const corner = async () => {
      const shot = await p.locator('#pages iframe').screenshot();
      return p.evaluate(async (data) => {
        const image = new Image();
        image.src = 'data:image/png;base64,' + data;
        await image.decode();
        const c = Object.assign(document.createElement('canvas'), {
          width: image.width,
          height: image.height,
        }).getContext('2d');
        c.drawImage(image, 0, 0);
        return [...c.getImageData(image.width - 6, image.height - 6, 1, 1).data.slice(0, 3)];
      }, shot.toString('base64'));
    };
    for (const [name, html, color] of [
      [
        'escuro com largura máxima',
        '<style>body{background:#101318;color:#eee;max-width:200px;margin:auto}</style><p id="alvo">Texto</p>',
        [16, 19, 24],
      ],
      ['sem estilo', '<p id="alvo">Texto</p>', [255, 255, 255]],
    ])
      await check('folha inteira, ' + name, async () => {
        await contrast('html', html);
        assert.deepEqual(await corner(), color);
      });
    for (const [ext, text] of [
      ['md', '# Título'],
      ['txt', 'Texto'],
    ])
      await check('tema escuro mantido em ' + ext, async () => {
        const r = await contrast(ext, ext === 'txt' ? text : text + '\n\ntexto');
        assert.ok(r.dark && r.ratio >= 4.5, JSON.stringify(r));
      });

    assert.equal(failures.length, 0, '\n' + failures.join('\n'));
    console.log('PASS busca com Enter, terminal sem corte e Painel legível');
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
