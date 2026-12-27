'use strict';
// Pure local rules, also exercised in Node. No IPC, terminal or filesystem access.
const strategy = (() => {
  const types = {
    small: ['Correção pontual', 'Uma sessão para uma mudança delimitada e fácil de conferir.'],
    feature: [
      'Implementação',
      'Planejamento e revisão podem compartilhar a mesma sessão em leitura.',
    ],
    investigate: [
      'Investigação',
      'Uma segunda opinião ajuda a testar a hipótese antes da correção.',
    ],
    critical: [
      'Mudança crítica',
      'Planejamento e revisão independentes quando as contas permitem.',
    ],
  };
  function classify(text) {
    const s = text
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '');
    if (
      /autentic|permiss|credencia|seguranca|criptograf|producao|migr(a|ar)|arquitet|pagamento|schema|[aá]rea critica|critical|security|refatora.{0,25}(sistem|modul|estrutur|inteir)/.test(
        s,
      )
    )
      return 'critical';
    if (
      /investig|diagnost|intermit|regressa|causa|as vezes|nao sei|depura|debug|trav(a|ou)|descobrir|por que|entender|performance|lentid|reproduzir/.test(
        s,
      )
    )
      return 'investigate';
    if (/implemen|criar|adicion|integr|nov[oa] |constru|desenvolv|feature|refator/.test(s))
      return 'feature';
    if (
      /corrig|correcao|trocar|alterar|ajust|alinhar|renome|espacamento|ortograf|typo|fix\b|titulo|rotulo|texto|cor de/.test(
        s,
      )
    )
      return 'small';
    return 'feature';
  }
  function quota(status, id, model, now = Date.now()) {
    if (
      !status?.time ||
      !status.data ||
      now - status.time.getTime() > 900000 ||
      now < status.time.getTime()
    )
      return [];
    const prefix =
      id === 'agy'
        ? model?.startsWith('claude-')
          ? 'other_'
          : model?.startsWith('gemini-')
            ? 'gemini_'
            : null
        : '';
    if (prefix === null) return [];
    const pairs = [
      ['window', '5 h'],
      ['week', 'semana'],
    ];
    if (id === 'claude') {
      const family = model?.match(/^claude-(opus|haiku|sonnet)/)?.[1];
      if (family) pairs.push([family, family[0].toUpperCase() + family.slice(1)]);
    }
    return pairs.flatMap(([key, label]) => {
      const v = status.data[prefix + key];
      if (
        !v ||
        !Number.isFinite(v.left) ||
        v.left < 0 ||
        v.left > 100 ||
        (v.reset && !(new Date(v.reset).getTime() > now))
      )
        return [];
      return [{ key, label, left: v.left }];
    });
  }
  /// O que se sabe do saldo desta IA e modelo. Só `read` traz número; o resto é desconhecido, nunca zero.
  function balance(status, id, model, now = Date.now()) {
    const rows = quota(status, id, model, now);
    if (rows.length) return { state: 'read', rows };
    if (!status?.time || !status.data) return { state: 'none', rows };
    if (id === 'agy' && !/^(claude|gemini)-/.test(model || '')) return { state: 'family', rows };
    const old =
      now - status.time.getTime() > 900000 ||
      Object.values(status.data).some((v) => v?.reset && new Date(v.reset).getTime() <= now);
    return { state: old ? 'expired' : 'none', rows };
  }
  /// Soma só o que foi medido e diz se faltou alguma coisa.
  function meter(steps) {
    const known = steps.filter((s) => Number.isSafeInteger(s.tokens));
    return {
      n: steps.length,
      measured: known.length,
      tokens: known.reduce((total, s) => total + s.tokens, 0),
      partial: known.length < steps.length || steps.some((s) => !!s.evidence?.partial),
    };
  }
  function median(values) {
    if (!values.length) return null;
    const a = values.slice().sort((x, y) => x - y);
    return Math.round((a[Math.floor((a.length - 1) / 2)] + a[Math.floor(a.length / 2)]) / 2);
  }
  // Uma entrega feita por outro modelo não ensina nada sobre o modelo pedido.
  // O Antigravity grava nomes próprios, então ali só a troca no meio da etapa é visível.
  function answeredAsAsked(step) {
    const seen = step.evidence?.models || [];
    if (seen.length > 1) return false;
    return !seen.length || step.agent === 'agy' || seen[0].startsWith(step.choice.model);
  }
  const keyOf = (id, c) => [id, c?.model, c?.effort].join('|');
  // Uso informado pela pessoa. Não altera a taxa de aprovação nem a escolha de IA.
  function deliveryUse(runs, kind) {
    const ended = runs.filter((r) => r.end && r.kind === kind);
    const count = (useful) => ended.filter((r) => (r.useful ?? 'unknown') === useful).length;
    const lost = meter(ended.filter((r) => r.useful === 'discarded').flatMap((r) => r.steps));
    return {
      used: count('used'),
      partial: count('partial'),
      discarded: count('discarded'),
      unknown: count('unknown'),
      tokens: lost.tokens,
      measured: lost.measured,
      incomplete: lost.partial,
    };
  }
  const executor = (r) => r.steps.find((x) => x.role === 'build' && !x.blocked);
  /// Por que uma tarefa encerrada não entra na comparação. Vazio quando entra.
  function outside(r) {
    if (!r.checks.some((c) => c.passed + c.failed > 0)) return 'untested';
    if (!executor(r)?.choice?.model) return 'unpinned';
    return r.steps.every(answeredAsAsked) ? '' : 'switched';
  }
  function leftOut(runs, kind) {
    const out = { untested: 0, switched: 0, unpinned: 0 };
    for (const r of runs || []) if (r.end && r.kind === kind && outside(r)) out[outside(r)]++;
    return out;
  }
  /// Uma linha por IA, modelo e esforço, no mesmo projeto e tipo de tarefa.
  function stats(runs, kind) {
    const groups = new Map();
    function group({ agent, choice }) {
      const key = keyOf(agent, choice);
      if (!groups.has(key))
        groups.set(key, {
          agent,
          choice,
          n: 0,
          ok: 0,
          approved: 0,
          mixed: 0,
          adjusts: 0,
          elapsed: [],
          totals: [],
          use: { used: 0, partial: 0, discarded: 0, unknown: 0 },
          blockedSteps: [],
          interruptedSteps: [],
          lostSteps: [],
        });
      return groups.get(key);
    }
    for (const r of runs || []) {
      if (!r.end || r.kind !== kind || outside(r)) continue;
      const first = executor(r),
        g = group(first);
      // A tentativa perdida é de quem travou, em qualquer papel, e não de quem terminou depois.
      for (const s of r.steps)
        if (s.blocked && s.choice?.model)
          group(s)[s.interrupted ? 'interruptedSteps' : 'blockedSteps'].push(s);
      // Com troca de executor, só o que veio antes dela diz algo sobre o primeiro.
      const swap = r.steps.find(
        (s) =>
          s.role === 'build' && !s.blocked && keyOf(s.agent, s.choice) !== keyOf(first.agent, first.choice),
      );
      g.n++;
      if (r.checks[0].approved) g.ok++;
      g.adjusts += r.checks.filter((c) => !c.approved && (!swap || c.at <= swap.start)).length;
      if (swap) {
        g.mixed++;
        continue;
      }
      g.use[r.useful ?? 'unknown']++;
      if (r.useful === 'discarded') g.lostSteps.push(...r.steps);
      if (!r.approved) continue;
      g.approved++;
      g.elapsed.push(r.end - r.start);
      const total = meter(r.steps);
      if (!total.partial) g.totals.push(total.tokens);
    }
    return [...groups.values()]
      .map(({ blockedSteps, interruptedSteps, lostSteps, ...g }) => ({
        ...g,
        blocked: meter(blockedSteps),
        interrupted: meter(interruptedSteps),
        // Aqui `n` conta entregas; `measured` conta tentativas.
        discarded: { ...meter(lostSteps), n: g.use.discarded },
      }))
      .sort((a, b) => b.n - a.n);
  }
  const ENOUGH = 3;
  function insight(g) {
    if (!g || g.n < ENOUGH) return 0;
    return g.ok / g.n < 2 / 3 ? -12 : g.ok / g.n >= 0.85 ? 5 : 0;
  }
  /// Quem ficou com a mediana menor. Menos de 20% de diferença é empate.
  function lower(a, b) {
    if (a.length < ENOUGH || b.length < ENOUGH) return 'short';
    const x = median(a),
      y = median(b);
    return Math.abs(x - y) < Math.max(x, y) * 0.2 || x === y ? 'tie' : x < y ? 'current' : 'suggested';
  }
  /// Compara os executores. Sem amostra dos dois lados não há vencedor.
  function versus(history, current, suggested) {
    const side = (id, choice) => {
      const group = history.find((g) => keyOf(id, choice) === keyOf(g.agent, g.choice)) || null;
      return { agent: id, choice, group, n: group?.n || 0 };
    };
    const a = side(current.build, current.tuning?.build),
      b = side(suggested.build, suggested.tuning.build),
      result = { current: a, suggested: b };
    if (!a.choice?.model) return { ...result, state: 'unpinned' };
    if (keyOf(a.agent, a.choice) === keyOf(b.agent, b.choice)) return { ...result, state: 'same' };
    if (a.n < ENOUGH || b.n < ENOUGH) return { ...result, state: 'few' };
    // A vantagem precisa passar de uma tarefa na amostra menor. Contas inteiras evitam arredondamento.
    const gap = a.group.ok * b.n - b.group.ok * a.n;
    return {
      ...result,
      state: 'ready',
      approval:
        Math.abs(gap) * Math.min(a.n, b.n) <= a.n * b.n ? 'tie' : gap > 0 ? 'current' : 'suggested',
      time: lower(a.group.elapsed, b.group.elapsed),
      tokens: lower(a.group.totals, b.group.totals),
    };
  }
  /// Os filtros, na ordem em que valem. Os três primeiros barram; os dois últimos ordenam.
  const filters = {
    allowed: 'IAs permitidas',
    cli: 'CLI e modelo',
    quota: 'Saldo',
    need: 'Necessidade da tarefa',
    evidence: 'Histórico local',
  };
  const stages = Object.keys(filters);
  const pool = {
    lead: [
      ['claude', 'claude-opus-5-6'],
      ['codex', 'gpt-6.3-astra'],
      ['agy', 'gemini-4-neon'],
    ],
    build: [
      ['agy', 'gemini-helium'],
      ['codex', 'gpt-6.2-sol'],
      ['claude', 'claude-sonnet-5-5'],
      ['agy', 'gemini-4-neon'],
      ['codex', 'gpt-6.3-astra'],
      ['claude', 'claude-opus-5-6'],
    ],
  };
  pool.review = pool.advisor = [pool.lead[1], pool.lead[2], pool.lead[0]];
  /// O ponto em que esta opção mais perdeu para a escolhida.
  function behind(c, best) {
    const gap = (k) => best.part[k] - c.part[k];
    const filter = ['quota', 'evidence'].reduce((top, k) => (gap(k) > gap(top) ? k : top), 'need');
    const low = c.rows.slice().sort((a, b) => a.left - b.left)[0];
    const text = {
      quota: () =>
        c.left === null
          ? 'Saldo não consultado'
          : c.left < 35
            ? `Saldo menor · ${low.label} ${low.left.toLocaleString('pt-BR', { maximumFractionDigits: 1 })}%`
            : 'Falta ler uma das janelas de saldo',
      need: () =>
        c.shared
          ? 'Já está em outra etapa'
          : c.cfg.model === best.cfg.model
            ? 'Outro esforço combina mais com esta tarefa'
            : 'A regra local prefere a escolhida',
      evidence: () =>
        c.effect < 0
          ? `Só ${c.sample.ok} de ${c.sample.n} aprovadas de primeira aqui`
          : 'A escolhida tem histórico melhor aqui',
    }[filter]();
    return { id: c.id, model: c.cfg.model, level: c.cfg.effort, out: false, filter, text };
  }
  function propose({
    kind,
    allowed,
    catalog,
    status,
    runs,
    current = null,
    blocked = {},
    missing = [],
    now = Date.now(),
  }) {
    /// A primeira barreira desta combinação, ou nada.
    function barred(id, { model, effort } = {}) {
      const out = (filter, text) => ({ id, model, level: effort, out: true, filter, text });
      if (blocked[id]) return out('allowed', blocked[id]);
      if (missing.includes(id)) return out('cli', 'CLI não encontrada neste PC');
      if (!allowed.includes(id)) return out('allowed', 'Desmarcada por você neste pedido');
      const known = catalog.find((m) => m.agent === id && m.id === model);
      if (model && !(known && (known.levels.length ? known.levels.includes(effort) : !effort)))
        return out('cli', 'Modelo ou esforço indisponível');
      const empty = quota(status.get(id), id, model, now).filter((x) => x.left === 0);
      return empty.length
        ? out('quota', 'Sem saldo · ' + empty.map((x) => x.label).join(' e '))
        : null;
    }
    const plan = { lead: '', build: '', advisor: '', review: '', tuning: {} },
      history = stats(runs, kind);
    const needed =
      kind === 'small'
        ? ['build']
        : kind === 'investigate'
          ? ['lead', 'advisor', 'build']
          : ['lead', 'build', 'review'];
    const explanations = {},
      excluded = {},
      influence = [],
      unavailable = new Set();
    for (const role of needed) {
      const custom =
        role === 'build'
          ? kind === 'small'
            ? ['codex', 'agy', 'claude']
            : ['agy', 'codex', 'claude']
          : role === 'lead' && kind === 'critical'
            ? ['codex', 'claude', 'agy']
            : null;
      const effort =
        role !== 'build'
          ? 'high'
          : kind === 'small'
            ? 'low'
            : kind === 'critical'
              ? 'high'
              : 'medium';
      let best;
      const scored = [];
      excluded[role] = [];
      const candidates = pool[role].map(([id, model], index) => ({
        id,
        model,
        index,
        level: effort,
      }));
      // A manually tuned effort can earn a place again. Never escalate to
      // premium effort tiers, or lower the critical profile, from history.
      if (role === 'build')
        for (const g of history) {
          const index = pool.build.findIndex(([id, m]) => id === g.agent && m === g.choice.model);
          const level = g.choice.effort;
          if (
            index >= 0 &&
            insight(g) > 0 &&
            level !== effort &&
            kind !== 'critical' &&
            ['low', 'medium', 'high'].includes(level)
          ) {
            candidates.push({ id: g.agent, model: g.choice.model, index, level });
          }
        }
      for (const { id, model, index, level } of candidates) {
        const cfg = { model, effort: level };
        const stop = barred(id, cfg);
        if (stop) {
          excluded[role].push(stop);
          if (stop.filter === 'quota') unavailable.add(model);
          continue;
        }
        const rows = quota(status.get(id), id, model, now);
        const left = rows.length ? Math.min(...rows.map((x) => x.left)) : null;
        // Account limits have different denominators. Use pressure bands, not
        // a sum of percentages or a made-up price per task.
        const both = ['week', 'window'].every((k) => rows.some((v) => v.key === k));
        const part = { quota: 0, need: 0, evidence: 0 };
        part.quota = left === null ? -22 : left < 10 ? -70 : left < 20 ? -45 : left < 35 ? -15 : 0;
        if (rows.length && !both) part.quota -= 7;
        part.need -= (custom ? custom.indexOf(id) : index) * 3;
        if (role === 'build' && index >= 3) part.need -= 21;
        if (role === 'review' && kind === 'feature' && id === plan.lead) part.need += 12;
        if (role === 'review' && kind === 'critical') {
          if (id === plan.lead) part.need -= 21;
          if (id === plan.build) part.need -= 26;
        }
        if (role === 'advisor' && id === plan.lead) part.need -= 18;
        if (level !== effort) part.need -= 2;
        const g =
          role === 'build'
            ? history.find((g) => keyOf(id, cfg) === keyOf(g.agent, g.choice))
            : null;
        // Só o que pesou na escolha. O uso informado pela pessoa fica de fora.
        const sample = g && { agent: g.agent, choice: g.choice, n: g.n, ok: g.ok };
        const effect = insight(sample);
        if (effect) influence.push(sample);
        part.evidence = effect;
        // Só vale como motivo onde repetir a IA tira pontos.
        const shared =
          (role === 'advisor' && id === plan.lead) ||
          (role === 'review' && kind === 'critical' && [plan.lead, plan.build].includes(id));
        const score = part.quota + part.need + part.evidence;
        const item = { id, cfg, score, part, rows, left, sample, effect, shared };
        scored.push(item);
        if (!best || score > best.score) best = item;
      }
      const inOrder = () =>
        excluded[role].sort((a, b) => stages.indexOf(a.filter) - stages.indexOf(b.filter));
      if (!best)
        return {
          error: 'Nenhuma opção disponível para esta etapa. Confira as cotas e as IAs permitidas.',
          excluded: { [role]: inOrder() },
        };
      for (const c of scored) if (c !== best) excluded[role].push(behind(c, best));
      inOrder();
      plan[role] = best.id;
      plan.tuning[role] = best.cfg;
      explanations[role] = best;
    }
    const warnings = [];
    if (Object.values(explanations).some((c) => c.left === null))
      warnings.push('Há saldo desconhecido. Confira antes de abrir.');
    if (Object.values(explanations).some((c) => c.left !== null && c.left < 20))
      warnings.push('Há uma cota abaixo de 20% na equipe.');
    if (kind === 'critical' && [plan.build, plan.lead].includes(plan.review))
      warnings.push('A revisão compartilha um provedor com outra etapa.');
    if (unavailable.size) warnings.push('Opções sem saldo foram descartadas.');
    for (const id of allowed.filter((id) => !needed.some((r) => plan[r] === id))) {
      const readings = quota(status.get(id), id, id === 'agy' ? 'gemini-helium' : '', now);
      const min = Math.min(...readings.map((x) => x.left));
      if (min > 0 && min < 20)
        warnings.push(
          `${{ codex: 'Codex', claude: 'Claude Code', agy: 'Gemini no AGY' }[id]} ficou de reserva com ${min.toLocaleString('pt-BR', { maximumFractionDigits: 1 })}% restantes.`,
        );
    }
    const issues = current
      ? ['lead', 'advisor', 'build', 'review'].flatMap((role) => {
          const stop = current[role] && barred(current[role], current.tuning?.[role]);
          return stop ? [{ role, ...stop }] : [];
        })
      : [];
    const compare = current && versus(history, current, plan);
    return { kind, plan, explanations, excluded, warnings, influence, issues, compare };
  }
  return {
    types,
    filters,
    ENOUGH,
    classify,
    quota,
    balance,
    meter,
    median,
    stats,
    leftOut,
    deliveryUse,
    insight,
    propose,
  };
})();
if (typeof module !== 'undefined') module.exports = strategy;
