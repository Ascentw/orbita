'use strict';
const documents = new Map(),
  opened = new Map(),
  expanded = new Set();
function reportButton(p) {
  const shown = opened.get(p.id) > 0;
  return `<button class="toolbar ${shown ? 'accent' : ''}" data-action="report" title="${shown ? 'Ocultar painel' : 'Abrir painel HTML ou relatório Markdown'}" aria-label="Painel" aria-pressed="${shown}">${icon('BookOpen')}<span>Painel</span></button>`;
}
function markdown(source) {
  const lines = source.split(/\r?\n/),
    out = [];
  const line = (s) =>
    esc(s)
      .replace(/`([^`]+)`/g, '<code>$1</code>')
      .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>');
  const row = (s, tag) =>
    '<tr>' +
    s
      .trim()
      .replace(/^\||\|$/g, '')
      .split('|')
      .map((v) => `<${tag}>${line(v.trim())}</${tag}>`)
      .join('') +
    '</tr>';
  for (let i = 0; i < lines.length; i++) {
    const s = lines[i],
      h = s.match(/^(#{1,4})\s+(.+)/);
    if (s.startsWith('```')) {
      const block = [];
      while (++i < lines.length && !lines[i].startsWith('```')) block.push(lines[i]);
      out.push('<pre>' + esc(block.join('\n')) + '</pre>');
    } else if (h) out.push(`<h${h[1].length}>${line(h[2])}</h${h[1].length}>`);
    else if (
      s.includes('|') &&
      /^[| :\t-]+$/.test(lines[i + 1] || '') &&
      lines[i + 1].includes('---')
    ) {
      out.push('<div class="wrap"><table>' + row(s, 'th'));
      i++;
      while (i + 1 < lines.length && lines[i + 1].includes('|')) out.push(row(lines[++i], 'td'));
      out.push('</table></div>');
    } else if (/^\s*[-*] /.test(s)) out.push(`<div>• ${line(s.trim().slice(2))}</div>`);
    else if (s.trim()) out.push('<p>' + line(s) + '</p>');
  }
  return out.join('');
}
// Parse inertly. Copy presentation markup only. Scripts, navigation, embeds,
// form submission and remote resources stay disabled even for local files.
function safeHTML(html) {
  const template = document.createElement('template');
  template.innerHTML = html;
  const tags = new Set(
    'article main nav menu header footer section aside div span style p pre code i em b strong small sup sub br hr a h1 h2 h3 h4 h5 h6 ol ul li dl dt dd figure figcaption img table caption thead tbody tr th td tfoot colgroup col time details summary label input blockquote mark s u del ins progress meter svg g rect circle path line polyline polygon ellipse title desc text tspan defs lineargradient stop'.split(
      ' ',
    ),
  );
  const attrs = new Set(
    'id class style dir lang title alt hidden open width height colspan rowspan for name type checked value max min viewbox stroke stroke-width fill x y cx cy r rx ry x1 y1 x2 y2 d transform points opacity offset stop-color text-anchor'.split(
      ' ',
    ),
  );
  for (const e of template.content.querySelectorAll('*')) {
    const tag = e.localName.toLowerCase();
    if (!tags.has(tag) || (tag === 'input' && !['checkbox', 'radio'].includes(e.type))) {
      e.remove();
      continue;
    }
    for (const a of [...e.attributes]) {
      if (
        tag === 'img' &&
        a.name === 'src' &&
        /^data:image\/(png|jpeg|gif|webp);base64,/i.test(a.value)
      )
        continue;
      if (!attrs.has(a.name.toLowerCase())) e.removeAttribute(a.name);
    }
  }
  return template.innerHTML;
}
function renderReport({ project: id, token, file }) {
  if (!project(id)) return;
  const frame = documents.get(token)?.frame || document.createElement('iframe');
  const html = ['html', 'htm'].includes(file.ext);
  const body = html
    ? safeHTML(file.text)
    : file.ext === 'txt'
      ? `<pre>${esc(file.text)}</pre>`
      : markdown(file.text);
  // Um HTML traz as próprias cores e espera a folha branca do navegador. O branco fica
  // no quadro para o fundo do relatório ainda cobrir a folha inteira.
  // Markdown e texto não têm estilo e seguem o tema do app.
  const theme = html
    ? 'html{color-scheme:light;color:#1c2128}td,th{border-bottom:1px solid #8886}'
    : ':root{color-scheme:dark}body{background:#101318;color:#e2e6ed}pre,code{background:#1d232c;color:#b4f1da}td,th{border-bottom:1px solid #39404b}th{color:#95e3ca}';
  frame.style.background = html ? '#fff' : '';
  frame.setAttribute('sandbox', '');
  frame.referrerPolicy = 'no-referrer';
  frame.title = file.name;
  frame.srcdoc = `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; script-src 'none'; form-action 'none'; base-uri 'none'; connect-src 'none'; frame-src 'none'; object-src 'none'"><style>
 ${theme}body{margin:0;padding:20px;font:14px/1.6 'Segoe UI',sans-serif;overflow-wrap:anywhere}pre,code{white-space:pre-wrap;padding:2px 5px;border-radius:4px}pre{padding:12px}h1,h2,h3{line-height:1.3}h1{font-size:24px}h2{font-size:18px;margin-top:22px}h3{font-size:15px}table{border-collapse:collapse;width:100%}td,th{font-size:13px;text-align:left;padding:8px}.wrap{overflow:auto}img{max-width:100%}summary{cursor:pointer}
 </style></head><body>${body}</body></html>`;
  if (!frame.parentNode) $('#pages').append(frame);
  documents.set(token, { id, name: file.name, frame, html });
  opened.set(id, token);
  showReports();
  if (current === id) draw();
}
function discardReports() {
  for (const [key, doc] of documents)
    if (!project(doc.id)) {
      doc.frame.remove();
      documents.delete(key);
      opened.delete(doc.id);
      expanded.delete(doc.id);
    }
}
function showReports() {
  const token = opened.get(current),
    doc = documents.get(token),
    reader = $('#reader');
  reader.hidden = !!grid.length || home || !doc;
  $('#desk').hidden = !reader.hidden && expanded.has(current);
  if (reader.hidden) return;
  const docs = [...documents].filter(([, x]) => x.id === current);
  $('#docs').innerHTML =
    `<div class="files flex">${docs.map(([i, x]) => `<button data-action="doc" data-id="${i}" title="${esc(x.name)}" aria-pressed="${token === i}"><span class="cut">${esc(x.name)}</span></button>`).join('')}</div>
 ${tool('Plus', 'add-file', 'Abrir outro relatório')}${tool('RotateCw', 'refresh-file', 'Recarregar arquivo', token)}${tool(expanded.has(current) ? 'Minimize2' : 'Maximize2', 'expand-file', 'Alternar tamanho')}${tool('X', 'close-file', 'Fechar arquivo', token)}`;
  $('#docs [aria-pressed=true]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  for (const [i, x] of documents) x.frame.hidden = token !== i;
  $('#safe-note').textContent =
    doc.note ||
    (doc.html
      ? 'HTML local · scripts e recursos externos bloqueados'
      : 'Relatório local · somente leitura');
  if (token < 0) footChanges(-token);
}
const reportActions = {
  report: () => {
    // A aba Mudanças tem o próprio botão e não conta como relatório aberto.
    const existing = [...documents].find(([i, x]) => i > 0 && x.id === current);
    if (!existing) return send('report_open', current);
    if (opened.get(current) > 0) {
      opened.delete(current);
      expanded.delete(current);
    } else opened.set(current, existing[0]);
    draw();
  },
  doc: (i) => {
    opened.set(current, i);
    showReports();
  },
  'add-file': () => send('report_open', current),
  'refresh-file': (i) => (i < 0 ? readChanges(-i) : send('report_refresh', i)),
  'expand-file': () => {
    expanded[expanded.has(current) ? 'delete' : 'add'](current);
    draw();
  },
  'close-file': (i) => {
    documents.get(i).frame.remove();
    documents.delete(i);
    if (i > 0) send('report_close', i);
    const next = [...documents].find(([, x]) => x.id === current);
    if (next) opened.set(current, next[0]);
    else {
      opened.delete(current);
      expanded.delete(current);
    }
    draw();
  },
};
const grip = document.querySelector('#divider');
function sizeReport(v) {
  const space = $('#space');
  space.style.setProperty('--doc-size', Math.round(Math.max(26, Math.min(71, v))) + '%');
}
grip.onpointerdown = (e) => {
  grip.setPointerCapture(e.pointerId);
  grip.classList.add('resizing');
};
grip.onpointermove = (e) => {
  if (grip.hasPointerCapture(e.pointerId)) {
    const box = $('#space').getBoundingClientRect();
    sizeReport(((box.right - e.clientX) * 100) / box.width);
  }
};
grip.onlostpointercapture = () => grip.classList.remove('resizing');
grip.ondblclick = () => sizeReport(43);
grip.onkeydown = (e) => {
  if (['ArrowLeft', 'ArrowRight'].includes(e.key)) {
    e.preventDefault();
    sizeReport(
      ($('#reader').clientWidth * 100) / $('#space').clientWidth + (e.key === 'ArrowLeft' ? 3 : -3),
    );
  }
};
