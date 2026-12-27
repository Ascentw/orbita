'use strict';
const fs = require('node:fs'),
  path = require('node:path');
const AGENTS = { Claude: 'claude-code', Codex: 'codex', Antigravity: 'antigravity-cli' };
module.exports = async ({ box, chat, folder, git, note, saw, session, left, OFF }) => {
  let n = 0;
  const mark = () => `MARCA-${++n}X`;
  /// Uma conversa que falou e fechou. Devolve a conversa e a marca que ela deixou.
  const spoke = async (dir, { agent = 'Claude', extra, close = true } = {}) => {
    const one = chat(AGENTS[agent], dir, extra), m = mark();
    one.open();
    await one.say(m);
    if (close) await one.close();
    return Object.assign(one, { m });
  };
  const got = (text, one) => text.replace(new RegExp(`${one.m}\\b`), 'a marca').replace(/MARCA-\d+X/g, 'marca de outra');
  const opens = (dir, one, agent = 'Claude', extra) => got(chat(AGENTS[agent], dir, extra).open(), one);

  for (const [mode, extra] of [['hoje', {}], ['com a variável', OFF]]) {
    for (const [a, b] of [
      ['Claude', 'Claude'], ['Codex', 'Codex'], ['Claude', 'Codex'], ['Codex', 'Claude'],
      ['Claude', 'Antigravity'], ['Codex', 'Antigravity'],
    ]) {
      const dir = folder('projects', `par-${n}`, `par-${n}`);
      const one = await spoke(dir, { agent: a, extra });
      const deixou = left(one.id), outra = opens(dir, one, b, extra);
      note(`${mode}: ${a} fecha, outra tarefa abre com ${b}`,
        { deixou, outra, depois: left(one.id), dona: got(one.open('resume'), one), gravou: saw(one.id, one.m) });
    }
    for (const b of ['Claude', 'Codex', 'Antigravity']) {
      const dir = folder('projects', `aberta-${n}`, `aberta-${n}`);
      const one = await spoke(dir, { extra, close: false });
      note(`${mode}: Claude aberta ou encerrada à força, outra tarefa abre com ${b}`,
        { outra: opens(dir, one, b, extra), deixou: left(one.id) });
    }
    for (const b of ['Antigravity', 'Claude']) {
      // Sem aviso de fim, o Antigravity deixa o repasse ao terminar cada resposta.
      const dir = folder('projects', `agy-${n}`, `agy-${n}`);
      const one = await spoke(dir, { agent: 'Antigravity', extra, close: false });
      const deixou = left(one.id), outra = opens(dir, one, b, extra), depois = left(one.id);
      await box.age(11);
      note(`${mode}: Antigravity termina a resposta, outra tarefa abre com ${b}`,
        { deixou, outra, depois, apos_11_min: opens(dir, one, b, extra), fim: left(one.id), gravou: saw(one.id, one.m) });
    }
    {
      const dir = folder('projects', `fim-${n}`, `fim-${n}`);
      const one = await spoke(dir, { agent: 'Antigravity', extra });
      note(`${mode}: Antigravity encerrado à mão com finalize-session, outra tarefa abre com Claude`,
        { outra: opens(dir, one, 'Claude', extra), depois: left(one.id) });
    }
    {
      const dir = folder('projects', `volta-${n}`, `volta-${n}`);
      const one = await spoke(dir, { extra });
      note(`${mode}: a mesma conversa fecha e reabre primeiro`,
        { dona: got(one.open('resume'), one), depois: left(one.id) });
    }
    {
      const dir = folder('projects', `copia-${n}`, `copia-${n}`);
      const one = await spoke(dir, { extra });
      const copy = chat('claude-code', dir, extra);
      note(`${mode}: cópia da conversa abre com a original fechada`,
        { copia: got(copy.open('resume'), one), depois: left(one.id), original: got(one.open('resume'), one) });
    }
    {
      const dir = folder('projects', `copia-${n}`, `copia-${n}`);
      const one = await spoke(dir, { extra, close: false });
      note(`${mode}: cópia da conversa abre com a original aberta`,
        { copia: got(chat('claude-code', dir, extra).open('resume'), one), deixou: left(one.id) });
    }
    {
      const dir = folder('projects', `reinicio-${n}`, `reinicio-${n}`);
      const one = await spoke(dir, { extra });
      await box.restart();
      note(`${mode}: servidor reinicia entre fechar e abrir`,
        { outra: opens(dir, one, 'Codex', extra), depois: left(one.id) });
    }
  }
  for (const b of ['Claude', 'Codex']) {
    const dir = folder('projects', `calma-${n}`, `calma-${n}`);
    const one = await spoke(dir, { agent: b, extra: OFF, close: false });
    // O aviso de fim sai, mas o app derruba o envio antes de ele chegar ao servidor.
    await box.stop();
    one.end();
    await box.start();
    const outra = opens(dir, one, 'Claude', OFF);
    note(`fecha com calma, com AI_MEMORY_AUTO_HANDOFF=off (${b}): a outra tarefa não recebe nada`,
      { outra, deixou: left(one.id), fim_registrado: !!session(one.id).ended_at });
  }
  {
    const a = folder('projects', 'loja', 'loja'), b = folder('projects', 'bar', 'bar');
    const one = await spoke(a), outro = opens(b, one), depois = left(one.id);
    const live = await spoke(a, { close: false });
    note('dois projetos com marcador próprio: o outro abre', { outro, depois, com_a_primeira_aberta: opens(b, live) });
  }
  for (const where of ['projects', 'outside']) {
    const place = where === 'projects' ? 'dentro do perfil' : 'fora do perfil, como no D';
    for (const own of [false, true]) {
      const top = folder(where, `mestre-${n}`, `mestre-${n}`), child = folder(where, `${path.basename(top)}/app`);
      if (own) git(child);
      const kind = own ? 'subpasta com Git próprio' : 'subpasta sem marcador';
      const up = await spoke(top);
      const desce = opens(child, up);
      const depois = left(up.id);
      const low = await spoke(child);
      const nome = session(low.id).name;
      note(`${place}: ${kind}`, {
        projeto: nome === path.basename(top) ? 'o de cima' : nome,
        cima_para_baixo: desce, depois, baixo_para_cima: opens(top, low), depois_baixo: left(low.id),
      });
    }
  }
  {
    // Git em cima, com o marcador na raiz do Git: a subpasta comum herda mesmo fora do perfil.
    const top = git(folder('outside', `raiz-${n}`, `raiz-${n}`)), child = folder('outside', `${path.basename(top)}/web`);
    const up = await spoke(top);
    const desce = opens(child, up);
    const low = await spoke(child);
    note('fora do perfil, como no D: subpasta do mesmo Git', {
      projeto: session(low.id).name === path.basename(top) ? 'o de cima' : session(low.id).name, cima_para_baixo: desce,
    });
  }
  {
    const a = folder('projects', 'cliente-a/site'), b = folder('projects', 'cliente-b/site');
    const one = await spoke(a);
    const outra = opens(b, one);
    note('sem marcador: outra pasta de mesmo nome abre',
      { projeto: session(one.id).name, outra, depois: left(one.id), mesma: opens(a, one), fim: left(one.id) });
    const live = await spoke(a, { close: false });
    note('sem marcador: outra pasta de mesmo nome abre, com conversa aberta na primeira', { outra: opens(b, live) });
  }
  const byHand = (dir, m) =>
    box.run(['call', 'memory_handoff_begin', JSON.stringify({ summary: `${m} feito à mão`, from_agent: 'claude-code' })], { cwd: dir });
  const manual = () => box.query('select state from handoffs where manual=1 order by created_at desc limit 1')[0].state;
  {
    const dir = folder('projects', `mao-${n}`, `mao-${n}`), one = { m: mark() };
    byHand(dir, one.m);
    note('repasse feito à mão, com a variável em quem abre',
      { outra: opens(dir, one, 'Codex', OFF), depois: manual(), terceira: opens(dir, one, 'Claude', OFF) });
  }
  {
    // O que a pessoa poderia pôr no marcador. Só no ensaio: o Órbita não escreve isso.
    const dir = folder('projects', `chave-${n}`, `chave-${n}`);
    fs.appendFileSync(path.join(dir, '.ai-memory.toml'),
      '[handoff]\ndeliver_on_session_start = false\n[recovery]\ndeliver_on_session_start = false\n');
    const one = await spoke(dir), live = await spoke(dir, { close: false });
    note('marcador com as duas entregas desligadas', { fechada: opens(dir, one, 'Codex'), depois: left(one.id), aberta: opens(dir, live, 'Codex'), gravou: saw(live.id, live.m) });
  }
};
