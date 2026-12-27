const { chromium } = require('playwright-core'),
  { pathToFileURL } = require('url'),
  { resolve } = require('path'),
  assert = require('node:assert/strict');
(async () => {
  const browser = await chromium.launch({
    executablePath: process.env.ProgramFiles + '\\Google\\Chrome\\Application\\chrome.exe',
    headless: true,
  });
  try {
    const p = await browser.newPage({ viewport: { width: 1290, height: 800 } });
    const errors = [];
    p.on('pageerror', (e) => {
      errors.push(e.message);
      console.error(e);
    });
    await p.addInitScript(() => {
      const path = 'D:\\Projetos\\Personal',
        agents = ['codex', 'claude', 'agy'].map((id, i) => ({
          id,
          name: ['Codex', 'Claude Code', 'Antigravity'][i],
          exe: 'C:\\Apps\\' + id + '.exe',
        }));
      const store = {
        projects: [
          { id: 1, name: 'Personal', path },
          { id: 2, name: 'Finance', path: path + '\\Finance' },
        ],
        groups: [],
        last: 2,
        font: 15,
      };
      const items = ['Colab', 'dash', 'Finance', 'LifeOS', 'POE', 'Saúde', 'Web'].map(
        (name, index) => ({ index, name, existing: index === 2 ? 2 : 0 }),
      );
      let seq = 0;
      const state = () => window.receive({ type: 'state', store: structuredClone(store), agents });
      window.ipc = {
        postMessage(str) {
          const { op, id, text, blocked, root, indices, parent, edit } = JSON.parse(str);
          setTimeout(() => {
            switch (op) {
              case 'ready':
                break;
              case 'check_telemetry':
                return receive({
                  type: 'telemetry_status',
                  status: {
                    codex: { metrics: 'default' },
                    claude: { metrics: 'off' },
                    agy: { metrics: 'account' },
                  },
                });
              case 'telemetry':
                store['block_' + text] = blocked;
                break;
              case 'scan':
                return receive({ type: 'scan', id, items, path, name: 'Personal', rootExisting: 1 });
              case 'import': {
                const g = { id: 1, name: text, parent: id, collapsed: false };
                store.groups.push(g);
                if (root) {
                  store.projects[0].group = 1;
                  store.projects[0].name = 'Master';
                }
                for (const index of indices) {
                  const item = items[index];
                  if (item.existing) {
                    store.projects[1].group = 1;
                    continue;
                  }
                  store.projects.push({
                    id: store.projects.length + 1,
                    group: 1,
                    name: item.name,
                    path: path + '\\' + item.name,
                  });
                }
                break;
              }
              case 'group_toggle': {
                const g = store.groups.find((x) => x.id === id);
                g.collapsed = !g.collapsed;
                break;
              }
              case 'project_toggle': {
                const row = store.projects.find((x) => x.id === id);
                row.collapsed = !row.collapsed;
                break;
              }
              case 'select':
                store.last = id;
                for (const g of store.groups) g.collapsed = false;
                break;
              case 'group_add':
                store.groups.push({ id: store.groups.length + 1, parent: id, name: text });
                break;
              case 'move_project':
                store.projects.find((x) => x.id === id).group = parent;
                break;
              case 'width':
                store.width = id;
                break;
              case 'start':
                return receive({
                  type: 'started',
                  id,
                  sid: ++seq,
                  edit,
                  agent: text,
                  blocked: store['block_' + text],
                });
              default:
                return;
            }
            state();
          }, 6);
        },
      };
    });
    await p.goto(pathToFileURL(resolve(__dirname, '../web/index.html')).href);
    const click = async (s) => {
      await p.locator(s).first().click({ timeout: 2200 });
      await p.waitForTimeout(95);
    };
    const snap = async (name) => {
      await p.waitForTimeout(220);
      await p.screenshot({ path: resolve(__dirname, 'capturas', name + '.png') });
    };
    await click('aside [data-action=scan]');
    assert.equal(await p.locator('dialog input:checked').count(), 2);
    await click('dialog [data-action=scan-all]');
    await snap('importar');
    await click('dialog [data-action=import-projects]');
    assert.equal(await p.locator('nav [data-action=select]').count(), 8);
    await click('nav [data-action=toggle-group]');
    assert.equal(await p.locator('nav .entry').count(), 0);
    await p.keyboard.press('Control+k');
    await p.keyboard.type('saude');
    await p.keyboard.press('Enter');
    await p.waitForTimeout(130);
    assert.equal(await p.locator('header strong').innerText(), 'Saúde');
    await click('nav [data-action=group-menu]');
    await click('dialog [data-action=group-new]');
    await p.fill('dialog input', 'Planejamento');
    await p.keyboard.press('Enter');
    await p.waitForTimeout(120);
    await click('.entry [data-action=menu][data-id="2"]');
    await click('dialog [data-action=move-project]');
    await click('dialog [data-to="2"]');
    assert.equal(await p.locator('.cluster .cluster .entry').count(), 1);
    await click('[data-action=select][data-id="2"]');
    await snap('arvore');
    await click('header [data-action=privacy]');
    await click('dialog [data-action=block][data-agent=codex]');
    assert.equal(
      await p.locator('[data-action=block][data-agent=codex]').getAttribute('aria-checked'),
      'true',
    );
    await snap('privacidade');
    await p.keyboard.press('Escape');
    await click('[data-agent=codex]');
    assert.equal(await p.locator('.top .blocked-session').count(), 1);
    await click('nav [data-action=session-options]');
    await click('[data-action=session-pin]');
    assert.equal(await p.locator('nav .task .fixed-chat').count(), 1);
    await click('nav [data-action=session-options]');
    await click('[data-action=session-rename]');
    await p.fill('dialog input', 'Revisar <img> regras');
    await p.keyboard.press('Enter');
    await p.waitForTimeout(110);
    assert.equal(await p.locator('nav img,.tab img,.top img').count(), 0);
    assert((await p.locator('.top .cut').innerText()).includes('<img>'));
    await click('[data-action=toggle-project]');
    assert.equal(await p.locator('nav .task').count(), 0);
    await click('[data-action=toggle-project]');
    assert.equal(await p.locator('nav .task').count(), 1);
    await p.setViewportSize({ width: 810, height: 575 });
    await click('header [data-action=privacy]');
    await snap('privacidade-pequena');
    assert.deepEqual(errors, []);
    console.log('PASS groups, selective import, tree, session label, privacy, compact window');
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
