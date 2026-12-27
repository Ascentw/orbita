'use strict';
// Resultado de teste que apareceu no terminal. É leitura do que está na tela: não roda
// nada e não prova que o teste foi feito, porque uma IA pode escrever a mesma linha.
// Por isso exige o formato exato de cada ferramenta e fica separado do informado.
const resultFormats = [
  // cargo test
  [
    /^[^\p{L}\d]*test result: (ok|FAILED)\. (\d+) passed; (\d+) failed(?:;|$)/u,
    (m) => [m[2], (m[1] === 'ok') === (+m[3] === 0) ? m[3] : NaN],
  ],
  // dotnet test
  [
    /^\s*(?:(?:Passed|Failed)!\s*-\s*)?Failed:\s*(\d+), Passed:\s*(\d+), Skipped:/,
    (m) => [m[2], m[1]],
  ],
  // Maven e Gradle
  [
    /^\s*(?:\[(?:INFO|ERROR)\]\s*)?Tests run: (\d+), Failures: (\d+), Errors: (\d+), Skipped: (\d+)/,
    (m) => [m[1] - m[2] - m[3] - m[4], +m[2] + +m[3]],
  ],
  // Jest
  [/^\s*Tests:\s+.*?(\d+) total$/, (m) => tally(m[0], m[1])],
  // Vitest
  [/^\s*Tests {2}.*\((\d+)\)$/, (m) => tally(m[0], m[1])],
  // pytest
  [/^[^\p{L}]*(?:\d+ \p{L}+(?:, )?)+ in [\d.]+s\b/u, (m) => tally(m[0])],
  // Mocha: as falhas vêm na linha seguinte
  [/^\W*(\d+) passing \(/, (m, near) => [m[1], near(/^\W*(\d+) failing\b/, 1, 3) ?? 0]],
  // node --test
  [/^\W*[#ℹ] pass (\d+)$/, (m, near) => [m[1], near(/^\W*[#ℹ] fail (\d+)$/, 1, 2)]],
  // Playwright: as falhas vêm antes, com a lista dos casos
  [
    /^\W*(\d+) passed \([\d.]+m?s?\)/,
    (m, near, at) => [m[1], near(/^\W*(\d+) failed$/, -at, -1) ?? 0],
  ],
];
function tally(text, total) {
  const count = (word) =>
    [...text.matchAll(new RegExp(`(\\d+) (?:${word})\\b`, 'g'))].reduce((n, m) => n + +m[1], 0);
  const passed = count('passed'),
    failed = count('failed|errors?');
  if (total && passed + failed + count('skipped|todo|pending') !== +total) return [NaN, NaN];
  return [passed, failed];
}
/// Do mais antigo ao mais novo.
function findResults(lines) {
  const found = [];
  let last = -1;
  lines.forEach((text, at) => {
    const near = (pattern, from, to) => {
      for (let i = Math.max(last + 1, at + from); i <= at + to; i++) {
        const m = lines[i]?.trimEnd().match(pattern);
        if (m) return m[1];
      }
      return undefined;
    };
    for (const [pattern, read] of resultFormats) {
      const m = text.trimEnd().match(pattern);
      if (!m) continue;
      const [passed, failed] = read(m, near, at).map(Number);
      const valid = [passed, failed].every((n) => Number.isInteger(n) && n >= 0 && n <= 1000000);
      if (valid && passed + failed > 0) {
        found.push({ passed, failed });
        last = at;
      }
      return;
    }
  });
  return found;
}
// Só started cria um terminal sem histórico. A limpeza inicial do ConPTY pode
// apagar a marca. No reuso, o cursor pode estar acima de resultados anteriores.
function markEvidence(t, run, fresh = false) {
  t.proof?.mark?.dispose();
  const b = t.term.buffer.active;
  let mark = null, skip = 0;
  if (!fresh && b.type === 'normal') {
    const at = b.baseY + b.cursorY;
    let last = b.length - 1;
    while (last >= at && !b.getLine(last)?.translateToString(true)) last--;
    mark = t.term.registerMarker(Math.max(0, last - at));
    skip = last >= at ? 1 : 0;
  }
  t.proof = { start: run.start, round: run.checks.length, fresh, mark, skip };
}
function terminalLines(t, run) {
  const proof = t.proof;
  if (
    !run ||
    proof?.start !== run.start ||
    proof.round !== run.checks.length ||
    (!proof.fresh && (!proof.mark || proof.mark.isDisposed)) ||
    t.term.buffer.active.type !== 'normal'
  )
    return [];
  const b = t.term.buffer.active,
    lines = [];
  for (let i = proof.fresh ? 0 : proof.mark.line + proof.skip; i < b.length; i++) {
    const row = b.getLine(i);
    if (row.isWrapped && lines.length) lines[lines.length - 1] += row.translateToString(true);
    else lines.push(row.translateToString(true));
  }
  return lines;
}
/// O mais novo de cada terminal deste projeto primeiro, até quatro no total.
function seenResults() {
  const run = currentRun();
  const bySession = list().map((t) => {
    const unique = new Map();
    for (const r of findResults(terminalLines(t, run)).reverse())
      if (!unique.has(r.passed + '/' + r.failed)) unique.set(r.passed + '/' + r.failed, r);
    return [...unique.values()].map((r) => ({ ...r, agent: t.agent, label: t.label }));
  });
  const out = [];
  for (let i = 0; i < 4; i++) for (const rows of bySession) if (rows[i]) out.push(rows[i]);
  return out.slice(0, 4);
}
const countText = (r) =>
  `${r.passed} ${r.passed === 1 ? 'passou' : 'passaram'} · ${r.failed} ${r.failed === 1 ? 'falhou' : 'falharam'}`;
function seenChoice(results) {
  if (!results.length)
    return '<p class="fine">Nenhum resumo de teste reconhecido nas sessões vinculadas nesta rodada. O resultado fica só como informado por você.</p>';
  const row = (value, body) =>
    `<label class="seen-row"><input type="radio" name="seen" value="${value}" ${value === '' ? 'checked' : ''}>${body}</label>`;
  return `<fieldset class="seen"><legend>Visto no terminal</legend>${results
    .map((r, i) =>
      row(i, `${logo(r.agent)}<span class="cut">${esc(r.label)}</span><b>${countText(r)}</b>`),
    )
    .join(
      '',
    )}${row('', '<span>Nenhum destes</span>')}<p class="fine">Confira se é desta rodada. A linha na tela não prova que o teste rodou.</p></fieldset>`;
}
const differs = (declared, seen) =>
  !!seen && (declared.passed !== seen.passed || declared.failed !== seen.failed);
function proofRow(c, n) {
  const seen = c.seen
    ? `${agent(c.seen.agent)?.name || c.seen.agent} · ${countText(c.seen)}${differs(c, c.seen) ? '. Os números não batem.' : ''}`
    : 'Não registrado';
  return `<div class="flex"><b>Teste ${n + 1}</b><span class="proof-facts"><span>Informado por você · ${countText(c)}</span><span class="${differs(c, c.seen) ? 'warn' : ''}">Visto no terminal · ${esc(seen)}</span></span><span class="end proof-review">Sua revisão<strong class="${c.approved ? 'good' : 'warn'}">${c.approved ? 'Aprovado' : 'Ajuste pedido'}</strong></span></div>`;
}
