'use strict';
const assert = require('node:assert/strict');
const { classify, propose, quota, stats, deliveryUse, meter, median, leftOut, balance } = require('../web/strategy.js');
const allowed = ['codex', 'claude', 'agy'],
  now = 3000000;
const catalog = Object.entries({
  codex: ['gpt-6.3-astra', 'gpt-6.2-sol'],
  agy: ['gemini-helium', 'gemini-4-neon'],
  claude: ['claude-opus-5-6', 'claude-sonnet-5-5'],
}).flatMap(([agent, ms]) => ms.map((id) => ({ agent, id, levels: ['low', 'medium', 'high'] })));
const status = new Map();
const pick = (kind, x = {}) => propose({ kind, allowed, catalog, status, now, ...x });
function update(id, v, other = 100) {
  status.set(id, {
    time: new Date(now),
    data:
      id === 'agy'
        ? { gemini_week: { left: v }, gemini_window: { left: 92 }, other_week: { left: other } }
        : { week: { left: v }, window: { left: 89 } },
  });
}
assert.equal(classify('Arrumar o título no cabeçalho'), 'small');
assert.equal(classify('Implementar um relatório'), 'feature');
assert.equal(classify('Investigar erro intermitente'), 'investigate');
assert.equal(classify('Corrigir autenticação e permissão de login'), 'critical');
assert.equal(pick('small').plan.lead, '');
assert.equal(pick('small').plan.build, 'codex');
assert.equal(pick('small').explanations.build.left, null);
assert.equal(pick('investigate').plan.advisor, 'codex');
for (const id of allowed) update(id, 70);
assert.equal(pick('feature').plan.build, 'agy');
assert.equal(pick('feature').plan.lead, pick('feature').plan.review);
const critical = pick('critical').plan;
assert.equal(new Set([critical.lead, critical.build, critical.review]).size, 3);
update('agy', 0);
assert.equal(pick('feature').plan.build, 'codex');
assert.equal(quota(status.get('agy'), 'agy', 'claude-sonnet-5-5', now)[0].left, 100);
update('codex', 2);
assert.equal(pick('feature').plan.build, 'claude');
update('claude', 0);
update('codex', 0);
assert.ok(pick('small').error);
update('agy', 72);
update('claude', 64);
update('codex', 68);
const s = status.get('claude');
s.data.opus = { left: 0 };
assert.notEqual(pick('feature').plan.lead, 'claude');
assert.equal(pick('small', { allowed: ['claude'] }).plan.build, 'claude');
assert.equal(quota(s, 'claude', 'claude-opus-5-6', now + 900001).length, 0);
s.data.week.reset = now - 1;
assert.ok(!quota(s, 'claude', 'claude-opus-5-6', now).some((x) => x.key === 'week'));
const sample = {
  kind: 'feature',
  end: 10,
  steps: [
    {
      agent: 'agy',
      choice: { model: 'gemini-helium', effort: 'medium' },
      role: 'build',
      blocked: false,
    },
  ],
  checks: [
    { approved: false, passed: 3, failed: 1 },
    { approved: true, passed: 4, failed: 0 },
  ],
};
assert.equal(pick('feature', { runs: [sample, sample] }).plan.build, 'agy');
assert.equal(pick('feature', { runs: [sample, sample, sample] }).plan.build, 'codex');
assert.equal(
  stats([sample, { ...sample, checks: [] }, { ...sample, end: null }], 'feature')[0].n,
  1,
);
assert.equal(stats([sample], 'critical').length, 0);
const win = {
  ...sample,
  start: 1,
  approved: true,
  checks: [{ approved: true, passed: 5, failed: 0 }],
  steps: [{ ...sample.steps[0], choice: { model: 'gemini-helium', effort: 'high' }, tokens: 452 }],
};
{
  const rated = ['used', 'partial', 'discarded'].map((useful) => ({ ...win, useful }));
  const [g] = stats(rated, 'feature');
  assert.deepEqual([g.n, g.ok, g.totals], [3, 3, [452, 452, 452]]);
  assert.deepEqual(pick('feature', { runs: rated }), pick('feature', { runs: [win, win, win] }));
  const counts = deliveryUse(
    [...rated, win, { ...win, end: null }, { ...win, kind: 'critical' }],
    'feature',
  );
  assert.deepEqual(counts, {
    used: 1,
    partial: 1,
    discarded: 1,
    unknown: 1,
    tokens: 452,
    measured: 1,
    incomplete: false,
  });
  const partial = deliveryUse(
    [...rated, { ...sample, useful: 'discarded', checks: [] }],
    'feature',
  );
  assert.equal(partial.incomplete, true);
  assert.equal(partial.tokens, 452);
}
assert.equal(pick('feature', { runs: [win, win, win] }).plan.tuning.build.effort, 'high');
assert.equal(pick('feature', { runs: [win, win, win], allowed: ['codex'] }).influence.length, 0);
assert.equal(stats([{ ...win, checks: [{ passed: 0, failed: 0 }] }], 'feature').length, 0);
assert.deepEqual(
  stats([win, { ...win, steps: [{ ...win.steps[0], tokens: null }] }], 'feature')[0].totals,
  [452],
);
// Equipe com evidência. Cada tarefa abaixo é inventada.
const sol = { agent: 'codex', choice: { model: 'gpt-6.2-sol', effort: 'medium' } };
const helium = { agent: 'agy', choice: { model: 'gemini-helium', effort: 'medium' } };
const step = (who, x = {}) => ({ role: 'build', ...who, start: 0, end: 5, blocked: false, tokens: 100, ...x });
const pass = { approved: true, passed: 4, failed: 0, at: 90 },
  fail = { approved: false, passed: 3, failed: 1, at: 50 };
const job = (who, x = {}) => ({
  kind: 'feature', start: 0, end: 1000, approved: true, checks: [pass], steps: [step(who)], ...x,
});
const many = (n, make) => Array.from({ length: n }, (_, i) => make(i));
const only = (runs, who = sol) => stats(runs, 'feature').find((g) => g.agent === who.agent);
{
  assert.equal(median([]), null, 'sem medida não existe mediana zero');
  assert.equal(median([9, 1, 4]), 4);
  assert.equal(median([1, 4]), 3);
  assert.deepEqual(meter([step(sol), step(sol, { tokens: null })]), { n: 2, measured: 1, tokens: 100, partial: true });
  assert.deepEqual(meter([]), { n: 0, measured: 0, tokens: 0, partial: false });
}
// Aproveitadas por inteiro e em parte ficam separadas, e a taxa técnica não muda com elas.
{
  const g = only([
    job(sol, { useful: 'used' }), job(sol, { useful: 'partial' }),
    job(sol, { useful: 'discarded', checks: [fail, pass] }), job(sol),
  ]);
  assert.deepEqual([g.n, g.ok, g.approved, g.adjusts], [4, 3, 4, 1]);
  assert.deepEqual(g.use, { used: 1, partial: 1, discarded: 1, unknown: 1 });
  assert.deepEqual(g.discarded, { n: 1, measured: 1, tokens: 100, partial: false });
}
// Descarte sem tokens é desconhecido, não zero.
assert.deepEqual(only([job(sol, { useful: 'discarded', steps: [step(sol, { tokens: null })] })]).discarded, {
  n: 1, measured: 0, tokens: 0, partial: true,
});
// Medição parcial sai da mediana e continua contada na amostra.
{
  const g = only([job(sol), job(sol, { steps: [step(sol, { tokens: 7, evidence: { models: [], partial: true } })] })]);
  assert.deepEqual([g.n, g.elapsed.length, g.totals], [2, 2, [100]]);
}
// O desperdício é de quem travou, não de quem terminou depois.
{
  const runs = [job(sol, { steps: [
    step(helium, { blocked: true, tokens: 40 }),
    step(helium, { blocked: true, interrupted: true, tokens: null }),
    step(sol),
  ] })];
  const a = only(runs, helium), b = only(runs);
  assert.deepEqual([a.n, a.blocked, a.interrupted], [
    0, { n: 1, measured: 1, tokens: 40, partial: false }, { n: 1, measured: 0, tokens: 0, partial: true },
  ]);
  assert.deepEqual([b.n, b.blocked.n, b.interrupted.n], [1, 0, 0]);
}
// Sem teste, fica fora e é contada à parte.
{
  const runs = [job(sol), job(sol, { checks: [] }), job(sol, { checks: [{ ...fail, passed: 0, failed: 0 }] }), job(sol, { end: null })];
  assert.equal(only(runs).n, 1);
  assert.deepEqual(leftOut(runs, 'feature'), { untested: 2, switched: 0, unpinned: 0 });
}
// Modelo que respondeu diferente, em qualquer etapa, tira a tarefa da comparação.
{
  const other = { evidence: { models: ['gpt-6.2-sol', 'gpt-6-luna'] } };
  const runs = [job(sol), job(sol, { steps: [step(sol), step(sol, other)] }),
    job(sol, { steps: [step({ agent: 'codex', choice: { model: '', effort: '' } })] })];
  assert.equal(only(runs).n, 1);
  assert.deepEqual(leftOut(runs, 'feature'), { untested: 0, switched: 1, unpinned: 1 });
}
// A pessoa trocou o executor depois de uma falha: a falha fica com o primeiro, o resto não é dele.
{
  const g = only([job(sol, { useful: 'used', checks: [fail, { ...fail, at: 80 }, pass], steps: [step(sol, { end: 40 }), step(helium, { start: 60, end: 70 })] })]);
  assert.deepEqual([g.n, g.ok, g.mixed, g.adjusts, g.elapsed, g.totals, g.use.used], [1, 0, 1, 1, [], [], 0]);
}
// Saldo: não consultado, vencido e família indefinida são coisas diferentes, e nenhuma é zero.
{
  const at = (x) => ({ time: new Date(now), data: x });
  assert.equal(balance(undefined, 'codex', 'gpt-6.2-sol', now).state, 'none');
  assert.equal(balance({ error: 'x' }, 'codex', 'gpt-6.2-sol', now).state, 'none');
  assert.equal(balance(at({ week: { left: 0 } }), 'codex', 'gpt-6.2-sol', now + 900001).state, 'expired');
  assert.equal(balance(at({ week: { left: 0, reset: now - 1 } }), 'codex', 'gpt-6.2-sol', now).state, 'expired');
  assert.equal(balance(at({ gemini_week: { left: 50 } }), 'agy', '', now).state, 'family');
  assert.equal(balance(at({ week: { left: 0 } }), 'codex', 'gpt-6.2-sol', now).rows[0].left, 0);
}
{
  const status = new Map();
  const full = { time: new Date(now), data: { week: { left: 70 }, window: { left: 80 } } };
  const ask = (x = {}) => propose({ kind: 'feature', allowed, catalog, status, now, ...x });
  const why = (r, id, role = 'build') => r.excluded[role].filter((x) => x.id === id);
  // Filtros na ordem do pedido: a primeira barreira é a que aparece.
  status.set('codex', { ...full, data: { week: { left: 0 }, window: { left: 80 } } });
  status.set('claude', full);
  let r = ask({ blocked: { agy: 'Não liberada aqui' }, missing: ['agy'] });
  assert.ok(why(r, 'agy').every((x) => x.out && x.filter === 'allowed' && x.text === 'Não liberada aqui'));
  r = ask({ allowed: ['codex', 'claude'], missing: ['agy'] });
  assert.ok(why(r, 'agy').every((x) => x.filter === 'cli'), 'CLI ausente não é escolha da pessoa');
  r = ask({ allowed: ['claude'] });
  assert.ok(why(r, 'agy').every((x) => x.filter === 'allowed' && /Desmarcada/.test(x.text)));
  r = ask({ catalog: catalog.filter((m) => m.id !== 'gemini-helium') });
  assert.equal(why(r, 'agy').find((x) => x.model === 'gemini-helium').filter, 'cli');
  assert.ok(why(r, 'codex').every((x) => x.out && x.filter === 'quota' && /Sem saldo.*semana/.test(x.text)));
  // Quem só perdeu na comparação não aparece como barrado.
  assert.ok(why(r, 'claude', 'build').every((x) => !x.out));
  const order = ['allowed', 'cli', 'quota', 'need', 'evidence'];
  for (const list of Object.values(ask({ allowed: ['claude', 'agy'] }).excluded))
    assert.deepEqual(list.map((x) => order.indexOf(x.filter)), list.map((x) => order.indexOf(x.filter)).sort());
  // Vencido volta a ser desconhecido: não exclui.
  r = propose({ kind: 'small', allowed: ['codex'], catalog, status, now: now + 900001 });
  assert.equal(r.plan.build, 'codex');
  assert.equal(r.explanations.build.left, null);
  // Sem opção nenhuma, os motivos também voltam.
  r = ask({ allowed: ['codex'] });
  assert.ok(r.error && r.excluded.lead.length === 3);
  // "Já está em outra etapa" só quando isso pesou: na tarefa crítica, não na implementação.
  for (const id of allowed) status.set(id, { ...full, data: { ...full.data, gemini_week: { left: 70 }, gemini_window: { left: 70 } } });
  r = ask();
  assert.equal(r.plan.build, 'agy');
  assert.doesNotMatch(why(r, 'agy', 'review')[0].text, /outra etapa/);
  assert.match(ask({ kind: 'critical' }).excluded.review.map((x) => x.text).join(), /outra etapa/);
  // Histórico ruim aparece como motivo.
  status.set('codex', full);
  status.set('agy', { ...full, data: { gemini_week: { left: 70 }, gemini_window: { left: 70 } } });
  r = ask({ runs: many(3, () => job(helium, { checks: [fail, pass] })) });
  assert.match(why(r, 'agy').find((x) => x.filter === 'evidence').text, /0 de 3/);
}
// Perfil atual contra a sugestão.
{
  const status = new Map([['codex', 0], ['claude', 0], ['agy', 0]].map(([id]) => [id, {
    time: new Date(now), data: { week: { left: 80 }, window: { left: 80 }, gemini_week: { left: 80 }, gemini_window: { left: 80 } } }]));
  const current = (who) => ({ lead: '', advisor: '', review: '', build: who.agent, tuning: { build: who.choice } });
  const ask = (runs, who = sol, x = {}) => propose({ kind: 'feature', allowed, catalog, status, now, runs, current: current(who), ...x });
  let c = ask([...many(5, (i) => job(sol, i ? {} : { checks: [fail, pass] })), ...many(2, () => job(helium))]).compare;
  assert.deepEqual([c.state, c.current.n, c.suggested.n], ['few', 5, 2]);
  assert.equal(c.approval, undefined, 'amostra pequena não tem vencedor');
  // Uma tarefa de diferença em três é empate.
  c = ask([...many(3, (i) => job(sol, i ? {} : { checks: [fail, pass] })), ...many(3, () => job(helium))]).compare;
  assert.deepEqual([c.state, c.approval, c.time, c.tokens], ['ready', 'tie', 'tie', 'tie']);
  // Diferença maior que uma tarefa, tempo 20% menor e tokens sem cobertura.
  c = ask([
    ...many(4, (i) => job(sol, i > 1 ? {} : { checks: [fail, pass] })),
    ...many(4, () => job(helium, { end: 800, steps: [step(helium, { tokens: null })] })),
  ]).compare;
  assert.deepEqual([c.approval, c.time, c.tokens], ['suggested', 'suggested', 'short']);
  c = ask([...many(3, () => job(sol, { end: 801 })), ...many(3, () => job(helium))]).compare;
  assert.equal(c.time, 'tie');
  assert.equal(ask([], helium).compare.state, 'same');
  // Histórico bom do executor atual já segura a sugestão nele.
  assert.equal(ask(many(3, () => job(sol))).compare.state, 'same');
  assert.equal(ask([], { agent: 'codex', choice: undefined }).compare.state, 'unpinned');
  // O perfil atual passa pelos mesmos filtros.
  assert.deepEqual(ask([]).issues, []);
  assert.deepEqual(ask([], sol, { allowed: ['agy', 'claude'] }).issues.map((x) => [x.role, x.filter]), [['build', 'allowed']]);
  assert.deepEqual(ask([], { agent: 'codex', choice: { model: 'antigo', effort: 'high' } }).issues.map((x) => x.filter), ['cli']);
  status.get('codex').data.week.left = 0;
  assert.deepEqual(ask([]).issues.map((x) => x.filter), ['quota']);
}
console.log(
  'PASS classification, family limits, missing and expired quotas, role separation and local evidence.',
);
