'use strict';
// Quem recebe o quê quando as CLIs abrem, com os ganchos reais num servidor separado.
// Nenhuma IA é aberta. Veja LEIA-ME.md.
const { lab, lock, wait, REAL_PORT, REAL_DATA } = require('./lab.cjs'),
  { randomUUID } = require('node:crypto'),
  assert = require('node:assert/strict'),
  fs = require('node:fs'),
  path = require('node:path');
// `--observar` só mostra. `--gravar` troca o esperado: leia caso por caso antes de aceitar.
const save = process.argv.includes('--gravar'),
  watch = save || process.argv.includes('--observar');
const WANT = path.join(__dirname, 'esperado.json');
const OFF = { AI_MEMORY_AUTO_HANDOFF: 'off' };

(async () => {
  assert.throws(() => lock(REAL_PORT, path.join(require('node:os').tmpdir(), 'x')), /Recusado/);
  assert.throws(() => lock(50001, REAL_DATA), /Recusado/);
  assert.throws(() => lock(50001, path.dirname(REAL_DATA)), /Recusado/);
  const box = await lab();
  const rows = [];
  const folder = (where, name, marker) => {
    const dir = path.join(box[where], name);
    fs.mkdirSync(dir, { recursive: true });
    if (marker)
      fs.writeFileSync(path.join(dir, '.ai-memory.toml'), `workspace = "ensaio"\nproject = "${marker}"\n`);
    return dir;
  };
  const git = (dir) => {
    fs.mkdirSync(path.join(dir, '.git/objects'), { recursive: true });
    fs.mkdirSync(path.join(dir, '.git/refs'), { recursive: true });
    fs.writeFileSync(path.join(dir, '.git/HEAD'), 'ref: refs/heads/main\n');
    return dir;
  };
  /// Uma conversa inventada. `extra` são variáveis só daquela sessão, como o Órbita passaria.
  const chat = (agent, cwd, extra = {}, id = randomUUID()) => {
    const agy = agent === 'antigravity-cli';
    const log = path.join(
      box.home, '.gemini/antigravity-cli/brain', id, '.system_generated/logs/transcript.jsonl');
    const send = (event, name, more) =>
      box.hook(
        event,
        agent,
        agy
          ? { conversationId: id, workspacePaths: [cwd], cwd, transcriptPath: log, ...more }
          : { session_id: id, cwd, hook_event_name: name, ...more },
        { cwd, extra },
      );
    return {
      id,
      open(source = 'startup') {
        const text = send('session-start', 'SessionStart', { source });
        const marks = [...new Set(text.match(/MARCA-[A-Z0-9]+/g) || [])].sort();
        const via = [
          text.includes('pending handoff from previous session') && 'repasse',
          text.includes('unfinished-session recovery snapshot') && 'recuperação',
        ].filter(Boolean);
        return via.length || marks.length ? `${via.join('+') || 'outro'}: ${marks.join(' ') || 'sem marca'}` : 'nada';
      },
      async say(mark) {
        const prompt = `${mark} arrumar a vitrine`;
        if (agy) {
          fs.mkdirSync(path.dirname(log), { recursive: true });
          fs.writeFileSync(log, JSON.stringify({
            step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', status: 'DONE',
            content: `<USER_REQUEST>\n${prompt}\n</USER_REQUEST>`,
          }) + '\n');
          send('pre-invocation', '', { invocationNum: 0 });
        } else send('user-prompt-submit', 'UserPromptSubmit', { prompt });
        // O gancho guarda numa fila local e só despacha em certos momentos, como o fim da resposta.
        send('stop', 'Stop', agy ? { terminationReason: 'NO_TOOL_CALL', fullyIdle: true } : {});
        if (up) await until(() => saw(id, mark), `${mark} gravada`);
      },
      /// Só o aviso de fim, sem esperar que ele chegue.
      end: () => send('session-end', 'SessionEnd', { reason: 'other' }),
      async close() {
        // O Antigravity não avisa que a conversa acabou: o fim vem do comando oficial.
        if (agy) box.run(['finalize-session', '--agent', agent, '--session-id', id], { cwd, extra });
        else this.end();
        await until(() => session(id)?.ended_at, 'fim da conversa');
      },
    };
  };
  let up = false;
  const until = async (test, what) => {
    for (let i = 0; i < 100; i++) {
      if (test()) return;
      await wait(100);
    }
    throw Error(`Não chegou no servidor separado: ${what}`);
  };
  const key = (id) => Buffer.from(id.replaceAll('-', ''), 'hex');
  const session = (id) =>
    box.query('select s.ended_at, p.name from sessions s join projects p on p.id=s.project_id where s.id=?', key(id))[0];
  const saw = (id, mark) =>
    box.query('select count(*) n from observations where session_id=? and (title like ? or body like ?)',
      key(id), `%${mark}%`, `%${mark}%`)[0].n > 0;
  /// Estado do repasse que a conversa deixou: `open` espera, `accepted` já foi consumido.
  const left = (id) =>
    box.query('select state from handoffs where from_session_id=?', key(id)).map((h) => h.state).join(',') || 'nenhum';
  const note = (name, got) => {
    assert(!rows.some((r) => r.name === name), `caso repetido: ${name}`);
    rows.push({ name, got });
  };

  try {
    // Prova de destino: com o servidor separado desligado, o gancho não entrega a ninguém.
    // Ligado, a mesma sessão aparece no banco separado.
    const probe = chat('claude-code', folder('projects', 'Prova'));
    await probe.say('MARCA-PROVA');
    const spool = path.join(box.data, 'hook-spool');
    assert(fs.readdirSync(spool, { recursive: true }).length, 'o envio ficou na fila separada');
    await box.start();
    up = true;
    probe.open();
    await until(() => saw(probe.id, 'MARCA-PROVA'), 'o envio que estava na fila');
    await probe.close();
    console.log(`Destino provado: ${box.url}. O real (${REAL_PORT}) ficou de fora.`);
    await require('./casos.cjs')({ box, chat, folder, git, note, saw, session, left, OFF });
  } finally {
    await box.clean();
  }
  if (save) fs.writeFileSync(WANT, JSON.stringify(Object.fromEntries(rows.map((r) => [r.name, r.got])), null, 1) + '\n');
  const want = watch ? {} : JSON.parse(fs.readFileSync(WANT, 'utf8'));
  let bad = 0;
  for (const { name, got } of rows) {
    const ok = watch || JSON.stringify(got) === JSON.stringify(want[name]);
    if (!ok) bad++;
    console.log(`${watch ? '--' : ok ? 'ok' : 'NÃO'} ${name}\n     ${JSON.stringify(got)}`);
    if (!ok) console.log(`     esperado ${JSON.stringify(want[name])}`);
  }
  if (!watch) assert.deepEqual(rows.map((r) => r.name), Object.keys(want), 'todos os casos rodaram');
  if (bad) throw Error(`${bad} caso(s) diferente(s) do esperado. A versão do ai-memory mudou?`);
  if (!watch) console.log(`PASS ${rows.length} casos do ai-memory no servidor separado`);
})().catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});
