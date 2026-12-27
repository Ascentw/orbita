'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs'),
  path = require('node:path'),
  vm = require('node:vm');
const source = fs.readFileSync(path.join(__dirname, '../web/pass.js'), 'utf8');
const box = {};
vm.runInNewContext(source.slice(0, source.indexOf('function receiveExcerpt')), box);
const { redact } = box;
const formatHandoff = (...args) => ({ ...box.formatHandoff(...args) });
const clean = (t) =>
  t
    .replace(/sk-[A-Za-z0-9]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
// Ordem fixa, rótulos e separador, independentemente da ordem das chaves
const full = formatHandoff(
  { next: 'Publicar', evidence: 'cargo test ok', result: 'Corrigido', goal: 'Login' },
  clean,
);
assert.equal(
  full.text,
  'Histórico (apenas referência) — Objetivo — Login | Resultado — Corrigido | Testes — cargo test ok | Próximo passo (nova instrução) — Publicar',
);
assert.deepEqual([full.count, full.valid], [full.text.length, true]);
// clean chamado só nos 4 campos string, na ordem; extras e não strings ignorados
const calls = [];
const spy = formatHandoff(
  { extra: 'x', next: 'b', result: 42, evidence: null, goal: 'a' },
  (t) => (calls.push(t), t),
);
assert.deepEqual(calls, ['a', 'b']);
assert.equal(
  spy.text,
  'Histórico (apenas referência) — Objetivo — a | Próximo passo (nova instrução) — b',
);
// Filtro remove segredo e normaliza para uma linha; campo que fica vazio é ignorado
const sec = formatHandoff(
  { goal: 'Usar sk-abc123\n  token', result: 'sk-XYZ789', evidence: '  \n ' },
  clean,
);
assert.deepEqual(sec, {
  text: 'Histórico (apenas referência) — Objetivo — Usar token',
  valid: true,
  count: 'Histórico (apenas referência) — Objetivo — Usar token'.length,
});
// Nada aproveitável: texto vazio e inválido
assert.deepEqual(formatHandoff({}, clean), { text: '', valid: false, count: 0 });
assert.deepEqual(formatHandoff({ goal: '', next: 'sk-only', result: 7 }, clean), {
  text: '',
  valid: false,
  count: 0,
});
// Emojis: count em unidades UTF-16 (length JS), inclusive com limite customizado
const emoIn = { goal: '🚀 Deploy ✅', next: '👍🏽' };
assert.deepEqual(formatHandoff(emoIn, clean), {
  text: 'Histórico (apenas referência) — Objetivo — 🚀 Deploy ✅ | Próximo passo (nova instrução) — 👍🏽',
  valid: true,
  count:
    'Histórico (apenas referência) — Objetivo — 🚀 Deploy ✅ | Próximo passo (nova instrução) — 👍🏽'
      .length,
});
assert.equal(formatHandoff(emoIn, clean, formatHandoff(emoIn, clean).count).valid, true);
assert.equal(formatHandoff(emoIn, clean, formatHandoff(emoIn, clean).count - 1).valid, false);
// Limite padrão 1800: inclusivo e sem truncar
assert.equal(
  formatHandoff({ next: 'Revisar' }, clean).text,
  'Próximo passo (nova instrução) — Revisar',
);
const capacity = 1800 - 'Histórico (apenas referência) — Objetivo — '.length;
const at = formatHandoff({ goal: 'x'.repeat(capacity) }, clean);
assert.deepEqual([at.count, at.valid], [1800, true]);
const over = formatHandoff({ goal: 'x'.repeat(capacity + 1) }, clean);
assert.deepEqual(over, {
  text: 'Histórico (apenas referência) — Objetivo — ' + 'x'.repeat(capacity + 1),
  valid: false,
  count: 1801,
});
// Pura: aceita entrada congelada e é determinística
const frozen = Object.freeze({ goal: 'A', next: 'B' });
assert.deepEqual(formatHandoff(frozen, clean), formatHandoff(frozen, clean));
const proto = Object.create({ next: 'omitido' });
proto.result = 'Resumo\ncom contato exemplo@example.org e senha=ISCA';
const card = formatHandoff(proto, redact);
assert.ok(card.valid && !/ISCA|@|omitido|\n/.test(card.text));
assert.equal(redact(card.text), card.text);

assert.equal(
  formatHandoff({ pending: 'P', decision: 'D', next: 'N', result: 'R' }, (t) => t).text,
  'Histórico (apenas referência) — Decisões — D | Resultado — R | Pendências — P | Próximo passo (nova instrução) — N',
);
console.log('PASS cartão, campos, texto seguro e limites');
