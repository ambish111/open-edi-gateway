/**
 * The browser playground, served at `/`.
 *
 * Deliberately self-contained: no CDN, no build step, no framework. It is a
 * development tool for exercising the engine by hand, not a product surface.
 *
 * Note it contains no transaction-set literal of its own — it asks
 * `/api/mappings` what exists and builds its controls from the answer, so a new
 * mapping file shows up here with no change to this page.
 */

export const PLAYGROUND_HTML = String.raw`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>EDI Engine</title>
<style>
  :root {
    --bg: #fbfbfd; --panel: #ffffff; --ink: #14161a; --muted: #6b7280;
    --line: #e3e5ea; --accent: #2f5fd0; --ok: #197a45; --err: #c02626;
    --warn: #96690a; --code: #f5f6f8;
    --mono: ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, monospace;
  }
  @media (prefers-color-scheme: dark) {
    :root {
      --bg: #0f1115; --panel: #161920; --ink: #e6e8ec; --muted: #939aa6;
      --line: #272b34; --accent: #6f9bff; --ok: #4ec27e; --err: #ff7b72;
      --warn: #e3b341; --code: #10131a;
    }
  }
  * { box-sizing: border-box; }
  body {
    margin: 0; background: var(--bg); color: var(--ink);
    font: 14px/1.5 system-ui, -apple-system, "Segoe UI", sans-serif;
  }
  header {
    display: flex; flex-wrap: wrap; gap: 10px; align-items: center;
    padding: 12px 16px; border-bottom: 1px solid var(--line); background: var(--panel);
    position: sticky; top: 0; z-index: 5;
  }
  h1 { font-size: 15px; margin: 0 12px 0 0; font-weight: 650; letter-spacing: -.01em; }
  h1 span { color: var(--muted); font-weight: 400; }
  label { color: var(--muted); font-size: 12px; }
  select, input[type=text] {
    font: inherit; padding: 5px 8px; border-radius: 7px;
    border: 1px solid var(--line); background: var(--bg); color: var(--ink);
  }
  input[type=text] { width: 130px; }
  button {
    font: inherit; padding: 6px 12px; border-radius: 7px; cursor: pointer;
    border: 1px solid var(--line); background: var(--bg); color: var(--ink);
  }
  button:hover { border-color: var(--accent); color: var(--accent); }
  button.primary { background: var(--accent); border-color: var(--accent); color: #fff; }
  button.primary:hover { filter: brightness(1.08); color: #fff; }
  button.demo { background: var(--ok); border-color: var(--ok); color: #fff; font-weight: 550; }
  button.demo:hover { filter: brightness(1.08); color: #fff; }
  .spacer { flex: 1; }

  /* Scenario bar: one labelled row per group, label in its own column so the
     rows line up and the groups stop running together. */
  #scenarios {
    display: grid; grid-template-columns: max-content 1fr;
    gap: 0; padding: 4px 16px 10px;
    border-bottom: 1px solid var(--line); background: var(--bg);
  }
  #scenarios .row-label {
    font-size: 10.5px; font-weight: 600; text-transform: uppercase;
    letter-spacing: .07em; color: var(--muted);
    padding: 11px 14px 0 0; text-align: right; white-space: nowrap;
  }
  #scenarios .row-chips {
    display: flex; flex-wrap: wrap; gap: 6px;
    padding: 7px 0; border-top: 1px solid var(--line);
  }
  #scenarios .row-label + .row-chips { border-top: 1px solid var(--line); }
  #scenarios .row-label.first, #scenarios .row-chips.first { border-top: 0; }
  #scenarios .row-label.first { padding-top: 8px; }
  @media (max-width: 720px) {
    #scenarios { grid-template-columns: 1fr; }
    #scenarios .row-label { text-align: left; padding: 9px 0 2px; }
    #scenarios .row-chips { border-top: 0; padding-top: 0; }
  }

  .chip {
    font: inherit; font-size: 12.5px; padding: 4px 11px; border-radius: 999px;
    border: 1px solid var(--line); background: var(--panel); color: var(--ink);
    cursor: pointer; white-space: nowrap; border-left-width: 3px;
  }
  .chip:hover { border-color: var(--accent); border-left-color: var(--accent); color: var(--accent); }
  .chip.on { background: var(--accent); border-color: var(--accent); color: #fff; }
  .chip.g-Valid { border-left-color: var(--ok); }
  .chip.g-Structure, .chip.g-Content { border-left-color: var(--err); }
  .chip.g-Rules { border-left-color: var(--warn); }
  .chip.g-Junk { border-left-color: var(--muted); }

  /* Planned transaction sets */
  select option.planned { color: var(--muted); }
  .planned-panel { max-width: 680px; }
  .planned-panel h2 { font-size: 19px; margin: 4px 0 2px; letter-spacing: -.01em; }
  .planned-panel .lede { color: var(--muted); margin: 0 0 18px; }
  .planned-panel .card {
    border: 1px solid var(--line); border-radius: 10px; padding: 14px 16px;
    background: var(--code); margin-bottom: 14px;
  }
  .planned-panel .card h3 { margin: 0 0 6px; font-size: 13px; color: var(--muted);
    text-transform: uppercase; letter-spacing: .06em; font-weight: 600; }
  .planned-panel .card p { margin: 0 0 8px; }
  .planned-panel .card p:last-child { margin-bottom: 0; }
  .planned-panel ul { margin: 6px 0 0; padding-left: 18px; }
  .planned-panel li { margin-bottom: 4px; }
  .planned-panel .actions { display: flex; flex-wrap: wrap; gap: 10px; margin-top: 18px; }
  .planned-panel a.cta {
    display: inline-block; text-decoration: none; font-weight: 600;
    padding: 9px 16px; border-radius: 8px;
    background: var(--accent); color: #fff; border: 1px solid var(--accent);
  }
  .planned-panel a.cta:hover { filter: brightness(1.08); }
  .planned-panel a.ghost {
    display: inline-block; text-decoration: none;
    padding: 9px 16px; border-radius: 8px;
    border: 1px solid var(--line); color: var(--ink);
  }
  .planned-panel a.ghost:hover { border-color: var(--accent); color: var(--accent); }
  .badge {
    display: inline-block; font-size: 11px; font-weight: 600; padding: 2px 8px;
    border-radius: 999px; background: var(--warn); color: #1b1500; margin-left: 8px;
    vertical-align: middle;
  }

  main { display: grid; grid-template-columns: 1fr 1fr; gap: 1px; background: var(--line);
         height: calc(100vh - 104px); }
  @media (max-width: 900px) { main { grid-template-columns: 1fr; height: auto; } }
  section { background: var(--panel); display: flex; flex-direction: column; min-height: 0; }
  .bar {
    display: flex; align-items: center; gap: 8px; padding: 8px 12px;
    border-bottom: 1px solid var(--line); font-size: 12px; color: var(--muted);
  }
  .tab {
    padding: 3px 9px; border-radius: 6px; cursor: pointer; border: 1px solid transparent;
  }
  .tab.on { background: var(--code); border-color: var(--line); color: var(--ink); }
  textarea {
    flex: 1; min-height: 320px; resize: none; border: 0; outline: 0; padding: 12px;
    font-family: var(--mono); font-size: 12.5px; line-height: 1.55;
    background: var(--panel); color: var(--ink); white-space: pre; overflow: auto;
  }
  .out { flex: 1; overflow: auto; padding: 12px; min-height: 320px; }
  pre { margin: 0; font-family: var(--mono); font-size: 12.5px; line-height: 1.55;
        white-space: pre; overflow-x: auto; }

  .status { padding: 9px 12px; border-top: 1px solid var(--line); font-size: 12.5px; }
  .status.ok { color: var(--ok); } .status.bad { color: var(--err); }

  ul.errs { list-style: none; margin: 0; padding: 0; }
  ul.errs li { padding: 8px 10px; border: 1px solid var(--line); border-radius: 8px;
               margin-bottom: 7px; background: var(--code); }
  .tag { display: inline-block; font-family: var(--mono); font-size: 11px;
         padding: 1px 6px; border-radius: 5px; margin-right: 6px;
         border: 1px solid var(--line); }
  .t-err { color: var(--err); } .t-warn { color: var(--warn); }
  .path { font-family: var(--mono); font-size: 12px; color: var(--accent); }
  .msg { display: block; margin-top: 3px; }
  .meta { color: var(--muted); font-size: 11.5px; }
  .empty { color: var(--muted); padding: 24px 4px; }
  .tree { font-family: var(--mono); font-size: 12.5px; }
  .tree .seg { color: var(--accent); } .tree .loop { color: var(--warn); }
  .tree .el { color: var(--muted); }
  .rule { padding: 6px 0; border-bottom: 1px solid var(--line); }
</style>
</head>
<body>
<header>
  <h1>EDI Engine <span>playground</span></h1>
  <label for="ts">transaction set</label>
  <select id="ts"></select>
  <label for="partner">partner</label>
  <input id="partner" type="text" placeholder="(none)">
  <span class="spacer"></span>
  <button id="clear">Clear</button>
  <button id="parse">Parse</button>
  <button id="validate" class="primary">Validate</button>
  <button id="demo" class="demo">Load demo</button>
</header>

<div id="scenarios"><div class="row-label first">…</div><div class="row-chips first">loading scenarios</div></div>

<main>
  <section>
    <div class="bar">EDI input</div>
    <textarea id="edi" spellcheck="false" placeholder="Paste EDI here, or pick a scenario above."></textarea>
    <div class="status" id="inputStatus">&nbsp;</div>
  </section>

  <section>
    <div class="bar">
      <span class="tab on" data-tab="errors">Errors</span>
      <span class="tab" data-tab="json">JSON</span>
      <span class="tab" data-tab="mapping">Mapping</span>
      <span class="spacer"></span>
      <span id="counts"></span>
    </div>
    <div class="out" id="out"><div class="empty">Pick a scenario above, or paste EDI and press Validate.</div></div>
    <div class="status" id="status">&nbsp;</div>
  </section>
</main>

<script>
(function () {
  var $ = function (id) { return document.getElementById(id); };
  var state = { tab: 'errors', result: null, json: null, mapping: null, scenarios: [],
               planned: [], contact: {}, plannedSelected: null };

  function esc(s) {
    return String(s).replace(/[&<>"]/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
    });
  }
  function params(extra) {
    var q = 'transactionSet=' + encodeURIComponent($('ts').value);
    var p = $('partner').value.trim();
    if (p) q += '&partner=' + encodeURIComponent(p);
    return q + (extra ? '&' + extra : '');
  }
  function setStatus(el, text, cls) {
    el.className = 'status' + (cls ? ' ' + cls : '');
    el.innerHTML = text || '&nbsp;';
  }

  async function api(path, options) {
    var res = await fetch(path, options);
    var data = await res.json();
    if (!res.ok) throw new Error(data.error || ('HTTP ' + res.status));
    return data;
  }

  // The page learns which transaction sets exist from the engine itself.
  async function boot() {
    try {
      var data = await api('/api/mappings');
      state.planned = data.planned || [];
      state.contact = data.contact || {};

      var html = '';
      if (data.mappings.length) {
        html += '<optgroup label="Available">';
        html += data.mappings.map(function (m) {
          return '<option value="' + esc(m.transactionSet) + '">' +
            esc(m.transactionSet) + '</option>';
        }).join('');
        html += '</optgroup>';
      }
      if (state.planned.length) {
        html += '<optgroup label="Planned — not implemented">';
        html += state.planned.map(function (p) {
          return '<option class="planned" value="' + esc(p.transactionSet) + '">' +
            esc(p.transactionSet + ' — ' + p.name) + '</option>';
        }).join('');
        html += '</optgroup>';
      }
      $('ts').innerHTML = html;

      if (!data.mappings.length) {
        setStatus($('status'), 'No mappings found on disk.', 'bad');
        return;
      }
      selectionChanged();
    } catch (e) { setStatus($('status'), esc(e.message), 'bad'); }
  }

  function plannedFor(code) {
    var found = null;
    (state.planned || []).forEach(function (p) {
      if (p.transactionSet === code) found = p;
    });
    return found;
  }

  // Selecting a planned set switches the whole page into "not built yet" mode
  // rather than firing requests that can only fail.
  function selectionChanged() {
    var planned = plannedFor($('ts').value);
    state.plannedSelected = planned;

    ['validate', 'parse', 'demo', 'clear'].forEach(function (id) {
      $(id).disabled = !!planned;
      $(id).style.opacity = planned ? '.45' : '';
      $(id).style.cursor = planned ? 'not-allowed' : '';
    });
    $('edi').disabled = !!planned;
    $('scenarios').style.display = planned ? 'none' : '';

    if (planned) {
      state.result = null; state.json = null; state.mapping = null;
      $('edi').value = '';
      $('counts').textContent = '';
      setStatus($('inputStatus'), esc(planned.transactionSet + ' has no mapping file yet.'));
      setStatus($('status'), '');
      state.tab = 'errors';
      syncTabs();
      renderPlanned(planned);
      return;
    }

    setStatus($('inputStatus'), '');
    loadMapping();
    loadScenarios();
    render();
  }

  function renderPlanned(p) {
    var c = state.contact || {};
    var notes = (p.notes || []).map(function (n) { return '<li>' + esc(n) + '</li>'; }).join('');
    var issueUrl = c.issuesUrl || '';
    if (issueUrl) {
      // Pre-fill the issue title so the request arrives already labelled.
      issueUrl += (issueUrl.indexOf('?') === -1 ? '?' : '&') +
        'title=' + encodeURIComponent('Mapping request: ' + p.transactionSet + ' ' + p.name);
    }

    var actions = '';
    if (issueUrl) {
      actions += '<a class="cta" href="' + esc(issueUrl) + '" target="_blank" rel="noopener">' +
        esc(c.buttonLabel || 'Open an issue') + '</a>';
    }
    if (c.repositoryUrl) {
      actions += '<a class="ghost" href="' + esc(c.repositoryUrl) +
        '" target="_blank" rel="noopener">View the repository</a>';
    }

    $('out').innerHTML =
      '<div class="planned-panel">' +
        '<h2>' + esc(p.transactionSet + ' — ' + p.name) +
          '<span class="badge">planned</span></h2>' +
        '<p class="lede">' + esc(c.headline || 'Not implemented yet.') + '</p>' +
        (p.summary ? '<div class="card"><h3>What it is</h3><p>' + esc(p.summary) + '</p></div>' : '') +
        (p.audience ? '<div class="card"><h3>Why it matters</h3><p>' + esc(p.audience) + '</p></div>' : '') +
        (notes ? '<div class="card"><h3>Notes for the mapping</h3><ul>' + notes + '</ul></div>' : '') +
        (c.message ? '<div class="card"><h3>Want this?</h3><p>' + esc(c.message) + '</p></div>' : '') +
        (actions ? '<div class="actions">' + actions + '</div>' : '') +
      '</div>';
  }

  async function loadMapping() {
    try { state.mapping = await api('/api/mapping?' + params()); }
    catch (e) { state.mapping = null; setStatus($('status'), esc(e.message), 'bad'); }
    if (state.tab === 'mapping') render();
  }

  // The scenario buttons are built from whatever the engine says it can
  // produce for the current mapping — nothing here is document-type specific.
  async function loadScenarios() {
    var bar = $('scenarios');
    try {
      var data = await api('/api/scenarios?' + params());
      state.scenarios = data.scenarios;
      // One labelled row per group, so the categories read as categories
      // instead of one long wrapped strip of buttons.
      var order = [];
      var byGroup = {};
      data.scenarios.forEach(function (s) {
        if (!byGroup[s.group]) { byGroup[s.group] = []; order.push(s.group); }
        byGroup[s.group].push(s);
      });

      var html = '';
      order.forEach(function (group, i) {
        var first = i === 0 ? ' first' : '';
        html += '<div class="row-label' + first + '">' + esc(group) + '</div>';
        html += '<div class="row-chips' + first + '">' +
          byGroup[group].map(function (s) {
            return '<button class="chip g-' + esc(s.group) + '" data-id="' + esc(s.id) +
              '" title="' + esc(s.expect) + '">' + esc(s.label) + '</button>';
          }).join('') +
          '</div>';
      });
      bar.innerHTML = html;
      [].forEach.call(bar.querySelectorAll('.chip'), function (chip) {
        chip.onclick = function () { fill(chip.dataset.id); };
      });
    } catch (e) {
      bar.innerHTML = '<div class="row-label first">—</div>' +
        '<div class="row-chips first">scenarios unavailable: ' + esc(e.message) + '</div>';
    }
  }

  // Fill the editor from a scenario, then validate it straight away so the
  // result is visible without a second click.
  async function fill(id) {
    setStatus($('inputStatus'), 'Loading scenario...');
    try {
      var data = await api('/api/scenario?id=' + encodeURIComponent(id) + '&' + params());
      $('edi').value = data.text;

      [].forEach.call(document.querySelectorAll('.chip'), function (c) {
        c.className = c.className.replace(' on', '') + (c.dataset.id === id ? ' on' : '');
      });

      var meta = null;
      (state.scenarios || []).forEach(function (s) { if (s.id === id) meta = s; });
      var note = (data.note ? data.note + '  ' : '') +
        (meta ? '· expect: ' + meta.expect : '');
      setStatus($('inputStatus'), esc(note) || '&nbsp;');

      if (data.text.trim()) validate();
      else { state.result = null; render(); setStatus($('status'), 'Empty input.', 'bad'); }
    } catch (e) { setStatus($('inputStatus'), esc(e.message), 'bad'); }
  }

  async function validate() {
    var text = $('edi').value;
    if (!text.trim()) { setStatus($('status'), 'Nothing to validate.', 'bad'); return; }
    try {
      state.result = await api('/api/validate?' + params(), { method: 'POST', body: text });
      state.json = state.result.documents.length === 1
        ? state.result.documents[0].json
        : state.result.documents.map(function (d) { return d.json; });
      state.tab = 'errors';
      syncTabs();
      render();
    } catch (e) { setStatus($('status'), esc(e.message), 'bad'); }
  }

  async function parse() {
    var text = $('edi').value;
    if (!text.trim()) { setStatus($('status'), 'Nothing to parse.', 'bad'); return; }
    try {
      var data = await api('/api/parse?' + params(), { method: 'POST', body: text });
      state.json = data.documents.length === 1 ? data.documents[0] : data.documents;
      state.tab = 'json';
      syncTabs();
      render();
    } catch (e) { setStatus($('status'), esc(e.message), 'bad'); }
  }

  function errorItem(kind, e) {
    var isWarn = e.severity === 'warning';
    var cls = isWarn ? 't-warn' : 't-err';
    var where = e.path
      ? '<span class="path">' + esc(e.path) + '</span>'
      : '<span class="path">' + esc([e.segmentTag, e.line ? 'line ' + e.line : null]
          .filter(Boolean).join(' · ')) + '</span>';
    var meta = [];
    if (e.segmentTag && e.path) {
      meta.push(e.segmentTag + (e.elementPosition
        ? String(e.elementPosition).padStart(2, '0') : ''));
    }
    if (e.expected !== undefined) meta.push('expected ' + e.expected);
    if (e.actual !== undefined) meta.push('found ' + e.actual);
    if (e.ruleId) meta.push('rule ' + e.ruleId);
    return '<li><span class="tag ' + cls + '">' + esc(kind) + '</span>' +
      '<span class="tag">' + esc(e.rule) + '</span>' + where +
      '<span class="msg">' + esc(e.message) + '</span>' +
      (meta.length ? '<span class="meta">' + esc(meta.join('  ·  ')) + '</span>' : '') +
      '</li>';
  }

  function renderTree(nodes, depth) {
    return nodes.map(function (n) {
      var pad = '&nbsp;&nbsp;'.repeat(depth);
      var occurs = '[' + n.minOccurs + '..' +
        (n.maxOccurs >= 100000 ? '∞' : n.maxOccurs) + ']';
      if (n.kind === 'loop') {
        return '<div>' + pad + '<span class="loop">' + esc(n.id) + '</span> ' + occurs +
          ' <span class="el">trigger ' + esc(n.trigger) + ' &rarr; ' + esc(n.jsonPath) +
          '</span></div>' + renderTree(n.children, depth + 1);
      }
      var els = n.elements.map(function (el) {
        var bits = [el.type, el.required ? 'required' : null,
          el.codes ? 'codes:' + el.codes : null, el.format].filter(Boolean);
        return '<div>' + pad + '&nbsp;&nbsp;<span class="el">' +
          String(el.position).padStart(2, '0') + ' ' + esc(el.field) +
          (bits.length ? ' (' + esc(bits.join(', ')) + ')' : '') + '</span></div>';
      }).join('');
      return '<div>' + pad + '<span class="seg">' + esc(n.id) + '</span> ' + occurs +
        (n.jsonPath ? ' <span class="el">&rarr; ' + esc(n.jsonPath) + '</span>' : '') +
        '</div>' + els;
    }).join('');
  }

  function render() {
    var out = $('out');
    if (state.tab === 'json') {
      out.innerHTML = state.json
        ? '<pre>' + esc(JSON.stringify(state.json, null, 2)) + '</pre>'
        : '<div class="empty">Press Validate or Parse first.</div>';
      return;
    }
    if (state.tab === 'mapping') {
      var m = state.mapping;
      if (!m) { out.innerHTML = '<div class="empty">No mapping loaded.</div>'; return; }
      var rules = m.conditionalRules.map(function (r) {
        return '<div class="rule"><span class="tag ' +
          (r.severity === 'warning' ? 't-warn' : '') + '">' + esc(r.severity) + '</span>' +
          '<span class="path">' + esc(r.id) + '</span><span class="msg">' +
          esc(r.description || '') + '</span></div>';
      }).join('');
      out.innerHTML =
        '<p class="meta">' + esc(m.transactionSet + ' — ' + m.name + '  ·  version ' + m.version) +
        (m.partner ? esc('  ·  partner overlay ' + m.partner) : '') +
        esc('  ·  ' + m.codeLists.length + ' code lists') + '</p>' +
        '<div class="tree">' + renderTree(m.root, 0) + '</div>' +
        (rules.length ? '<h3>Conditional rules</h3>' + rules : '');
      return;
    }

    var r = state.result;
    if (!r) { out.innerHTML = '<div class="empty">Press Validate first.</div>'; return; }

    var structural = r.structuralErrors.map(function (e) {
      return errorItem('structure', e);
    });
    var content = r.validationErrors.map(function (e) {
      return errorItem(e.severity === 'warning' ? 'warning' : 'content', e);
    });

    out.innerHTML = (structural.length + content.length)
      ? '<ul class="errs">' + structural.join('') + content.join('') + '</ul>'
      : '<div class="empty">No problems found. The document conforms to the mapping.</div>';

    var errs = r.structuralErrors.length +
      r.validationErrors.filter(function (e) { return e.severity !== 'warning'; }).length;
    var warns = r.validationErrors.filter(function (e) { return e.severity === 'warning'; }).length;
    $('counts').textContent = errs + ' error' + (errs === 1 ? '' : 's') +
      (warns ? ', ' + warns + ' warning' + (warns === 1 ? '' : 's') : '');

    var envelope = (r.interchanges || []).map(function (i) {
      return i.senderId + ' → ' + i.receiverId + ' (' + i.transactionSets.length + ' set(s))';
    }).join('; ');
    setStatus($('status'),
      (r.valid ? '✔ Valid' : '✖ Invalid') + (envelope ? ' — ' + esc(envelope) : ''),
      r.valid ? 'ok' : 'bad');
  }

  function syncTabs() {
    [].forEach.call(document.querySelectorAll('.tab'), function (t) {
      t.className = 'tab' + (t.dataset.tab === state.tab ? ' on' : '');
    });
  }

  [].forEach.call(document.querySelectorAll('.tab'), function (t) {
    t.onclick = function () { state.tab = t.dataset.tab; syncTabs(); render(); };
  });
  $('validate').onclick = validate;
  $('parse').onclick = parse;
  // "Load demo": fetch the stored example document, validate it, and land the
  // user on the JSON tab — the point of the demo is seeing EDI become data.
  async function loadDemo() {
    setStatus($('inputStatus'), 'Loading demo document...');
    try {
      var data = await api('/api/sample?' + params());
      $('edi').value = data.text;
      [].forEach.call(document.querySelectorAll('.chip'), function (c) {
        c.className = c.className.replace(' on', '');
      });
      setStatus($('inputStatus'), esc(data.note || 'Demo document loaded.'));
      await validate();
      state.tab = 'json';
      syncTabs();
      render();
    } catch (e) { setStatus($('inputStatus'), esc(e.message), 'bad'); }
  }

  $('demo').onclick = loadDemo;
  $('clear').onclick = function () {
    $('edi').value = '';
    state.result = null; state.json = null;
    [].forEach.call(document.querySelectorAll('.chip'), function (c) {
      c.className = c.className.replace(' on', '');
    });
    setStatus($('inputStatus'), '');
    setStatus($('status'), '');
    $('counts').textContent = '';
    render();
  };
  $('ts').onchange = selectionChanged;
  $('partner').onchange = function () {
    if (!state.plannedSelected) { loadMapping(); loadScenarios(); }
  };
  document.addEventListener('keydown', function (e) {
    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') { e.preventDefault(); validate(); }
  });

  boot();
})();
</script>
</body>
</html>
`;
