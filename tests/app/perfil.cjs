'use strict';
// Perfil inventado com chats das três IAs, e um retrato dele para comparar depois.
const assert = require('node:assert/strict'),
  fs = require('node:fs'),
  path = require('node:path'),
  { createHash } = require('node:crypto');
const id = (n) => `acbd5678-9876-4111-8222-${String(n).padStart(12, '0')}`;
const put = (file, text) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  // Data antiga, para uma regravação igual também aparecer.
  fs.utimesSync(file, new Date('2026-11-05T10:00:00Z'), new Date('2026-11-05T10:00:00Z'));
};
const lines = (...rows) => rows.map((r) => JSON.stringify(r) + '\n').join('');
function fill(box) {
  const [shop, diary] = box.expected.list.map((p) => p.path ?? p), at = (...p) => path.join(box.home, ...p);
  [shop, shop, diary].forEach((cwd, i) => {
    const n = id(i + 1), local = 'local_' + n;
    put(
      at('AppData/Roaming/Claude/claude-code-sessions', id(40), id(50), local + '.json'),
      JSON.stringify({ sessionId: local, cliSessionId: n, cwd, title: 'Chat ' + (i + 1), lastActivityAt: i + 1, isArchived: false }),
    );
    put(
      at('.claude/projects', cwd.replace(/[^a-z0-9]/gi, '-'), n + '.jsonl'),
      lines(
        { type: 'user', sessionId: n, cwd, message: { role: 'user', content: 'Pergunta inventada ' + i } },
        { type: 'assistant', sessionId: n, cwd, message: { role: 'assistant', model: 'modelo-a', content: [{ type: 'text', text: 'Resposta inventada ' + i }], usage: { input_tokens: 10, output_tokens: 5 } } },
      ),
    );
    put(at('.claude/projects', cwd.replace(/[^a-z0-9]/gi, '-'), n, 'subagents/agent-a.jsonl'), lines({ type: 'user', sessionId: n, isSidechain: true }));
  });
  put(at('.claude/settings.json'), '{"theme":"dark"}');
  put(at('.claude/history.jsonl'), lines({ display: 'inventado' }));
  put(at('.claude/CLAUDE.md'), 'Regras inventadas.\n');
  put(at('.codex/sessions/2026/11/05/rollout-x-' + id(21) + '.jsonl'), lines({ type: 'session_meta', payload: { id: id(21), cwd: shop, cli_version: '0.150.2' } }));
  put(at('.codex/config.toml'), 'model = "modelo-a"\n');
  put(at('.gemini/antigravity-cli/brain', id(31), '.system_generated/logs/transcript.jsonl'), lines({ type: 'PLANNER_RESPONSE', status: 'DONE' }));
  put(path.join(shop, 'leia.md'), 'Arquivo do projeto.\n');
  put(path.join(diary, 'src/agenda.txt'), 'Outro arquivo.\n');
}
// Tudo que existe no perfil e nos projetos, menos o que é do próprio Órbita, do Windows, da placa de vídeo e do ensaio.
function picture(box) {
  const own = [
    box.data,
    path.join(box.base, 'Pasta do app'),
    ...['WebView2', '.local', 'AppData/Local/Microsoft', 'AppData/Roaming/Microsoft', 'AppData/Local/D3DSCache', 'AppData/Local/NVIDIA', 'AppData/locallow'].map((p) => path.join(box.home, p)),
  ].map((p) => path.resolve(p));
  const out = {};
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (own.includes(path.resolve(p))) continue;
      if (e.isDirectory()) {
        out[path.relative(box.base, p) + path.sep] = 'pasta';
        walk(p);
      } else
        out[path.relative(box.base, p)] = [fs.statSync(p).mtimeMs, createHash('sha256').update(fs.readFileSync(p)).digest('hex')].join(' ');
    }
  };
  walk(box.base);
  return out;
}
// Nada mudou nem sumiu nas pastas das IAs e dos projetos. De novo, só o arquivo de cada cópia que a CLI fez.
function same(box, before, when) {
  const now = picture(box),
    made = Object.keys(now).filter((name) => !(name in before)).map((name) => path.basename(name, '.jsonl')).sort();
  assert.deepEqual(made, box.copies().map((c) => c.text).sort(), `${when}: criou algo`);
  for (const [name, value] of Object.entries(before)) assert.equal(now[name], value, `${when}: mexeu em ${name}`);
}
// Importa os chats de um projeto pela mesma leitura da tela.
async function importChats(page, project, total) {
  await page.evaluate((id) => {
    const original = window.receive;
    window.found = null;
    window.receive = (m) => {
      if (m.type === 'claude_preview') {
        window.found = m.scan;
        window.receive = original;
      }
      original(m);
    };
    send('claude_scan', id);
  }, project);
  await page.waitForFunction(() => window.found);
  await page.evaluate(() => send('claude_import', 0, '', { indices: window.found.items.map((_, i) => i) }));
  await page.waitForFunction((n) => chats.length === n, total);
  await page.evaluate(() => dialog.open && dismiss());
}
module.exports = { id, fill, picture, same, importChats };
