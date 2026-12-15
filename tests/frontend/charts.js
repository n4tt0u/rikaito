'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { flushComments } = require('./helpers/dom');
const { mockSvgDoc, collectByTag } = require('./helpers/svg');
const { createFigureZoomEnv } = require('./helpers/figure');

// ---------------------------------------------------------------------------
// Charts (<pre class="chart"> JSON blocks, web/charts.js)
// ---------------------------------------------------------------------------

function createChartsApi() {
  const vm = require('node:vm');
  const src = fs.readFileSync(path.join(__dirname, '..', '..', 'web', 'charts.js'), 'utf8');
  const windowMock = {};
  const documentMock = {
    readyState: 'complete',
    getElementById: () => null,
    addEventListener() {},
    createElement: () => { throw new Error('not used by pure helpers'); },
    createElementNS: () => { throw new Error('not used by pure helpers'); },
  };
  const sandbox = { window: windowMock, document: documentMock, console };
  vm.createContext(sandbox);
  vm.runInContext(src, sandbox);
  return windowMock.rikaitoCharts;
}

function collectTexts(node, out = []) {
  if (node.tagName === 'text') out.push(node.textContent);
  for (const child of node.children || []) collectTexts(child, out);
  return out;
}

test('charts: parseSpec accepts the documented chart forms', () => {
  const api = createChartsApi();
  // Values built inside the vm realm need a JSON round-trip before
  // deepStrictEqual can compare them with local literals.
  const plain = (v) => JSON.parse(JSON.stringify(v));
  const bar = api.parseSpec('{"type":"bar","labels":["A","B"],"series":[{"name":"売上","values":[3,5]}]}');
  assert.equal(bar.type, 'bar');
  assert.deepEqual(plain(bar.labels), ['A', 'B']);
  assert.deepEqual(plain(bar.series), [{ name: '売上', values: [3, 5] }]);
  const pie = api.parseSpec('{"type":"pie","donut":true,"labels":["X"],"series":[{"values":[2]}]}');
  assert.equal(pie.donut, true);
  const scatter = api.parseSpec('{"type":"scatter","series":[{"points":[[1,2],[3,4]]}]}');
  assert.deepEqual(plain(scatter.series[0].points), [[1, 2], [3, 4]]);
  // Numeric labels are coerced (years are natural category labels).
  const years = api.parseSpec('{"type":"line","labels":[2024,2025],"series":[{"values":[1,2]}]}');
  assert.deepEqual(plain(years.labels), ['2024', '2025']);
});

test('charts: parseSpec rejects broken data so the block stays readable source', () => {
  const api = createChartsApi();
  const bad = [
    'not json',
    '[1,2]',
    '{"type":"radar","labels":["A"],"series":[{"values":[1]}]}',
    '{"type":"bar","labels":[],"series":[{"values":[]}]}',
    '{"type":"bar","labels":["A"],"series":[]}',
    '{"type":"bar","labels":["A","B"],"series":[{"values":[1]}]}',
    '{"type":"bar","labels":["A"],"series":[{"values":["3"]}]}',
    '{"type":"bar","labels":["A"],"series":[{"values":[null]}]}',
    '{"type":"pie","labels":["A","B"],"series":[{"values":[3,-1]}]}',
    '{"type":"pie","labels":["A","B"],"series":[{"values":[0,0]}]}',
    '{"type":"scatter","series":[{"points":[[1]]}]}',
    '{"type":"scatter","series":[{"points":[["a",1]]}]}',
    '{"type":"scatter","series":[{"values":[1]}]}',
  ];
  for (const text of bad) {
    assert.equal(api.parseSpec(text), null, `should reject: ${text}`);
  }
  const tooManySeries = JSON.stringify({
    type: 'bar', labels: ['A'],
    series: Array.from({ length: 6 }, () => ({ values: [1] })),
  });
  assert.equal(api.parseSpec(tooManySeries), null, 'series are capped at the palette size');
});

test('charts: niceScale picks round steps and formatNumber trims noise', () => {
  const api = createChartsApi();
  assert.deepEqual([...api.niceScale(0, 5).ticks], [0, 1, 2, 3, 4, 5]);
  assert.deepEqual([...api.niceScale(3, 97).ticks], [0, 20, 40, 60, 80, 100]);
  const flat = api.niceScale(5, 5);
  assert.ok(flat.min < 5 && flat.max > 5, 'a flat range is padded');
  const zeroCross = api.niceScale(-0.00001, 0.00001);
  assert.ok(zeroCross.ticks.includes(0), 'a zero-crossing micro scale has an exact 0 tick');
  assert.ok(
    zeroCross.ticks.every((t) => t === 0 || Math.abs(t) >= 4e-6),
    'no float residue survives as a tick label',
  );
  assert.equal(api.formatNumber(3), '3');
  assert.equal(api.formatNumber(3.456), '3.46');
  assert.equal(api.formatNumber(0.30000000004), '0.3');
  assert.equal(api.formatNumber(-0), '0');
});

test('charts: buildChart draws bars, ticks, and category labels as SVG', () => {
  const api = createChartsApi();
  const doc = mockSvgDoc();
  const spec = api.parseSpec('{"type":"bar","title":"売上","labels":["A","B"],"series":[{"name":"2024","values":[3,5]}]}');
  const svg = api.buildChart(spec, doc);
  assert.equal(svg.tagName, 'svg');
  assert.match(svg.attrs.viewBox, /^0 0 640 /);
  const bars = collectByTag(svg, 'rect').filter((r) => r.attrs.class === 'chart-fill-0');
  assert.equal(bars.length, 2, 'one bar per value');
  assert.ok(Number(bars[1].attrs.height) > Number(bars[0].attrs.height), 'bar heights follow the values');
  const texts = collectTexts(svg);
  assert.ok(texts.includes('A') && texts.includes('B'), 'category labels are drawn');
  assert.ok(texts.includes('売上'), 'the chart title is drawn');
  assert.equal(collectByTag(svg, 'title')[0].textContent, '売上', 'the svg title carries the chart title for drawing labels');
});

test('charts: buildChart draws pie slices with values and percents in the legend', () => {
  const api = createChartsApi();
  const doc = mockSvgDoc();
  const spec = api.parseSpec('{"type":"pie","labels":["X","Y"],"series":[{"values":[1,3]}]}');
  const svg = api.buildChart(spec, doc);
  assert.equal(collectByTag(svg, 'path').length, 2, 'one slice per value');
  const texts = collectTexts(svg);
  assert.ok(texts.some((t) => t.includes('X') && t.includes('25%')), 'legend shows the X share');
  assert.ok(texts.some((t) => t.includes('Y') && t.includes('75%')), 'legend shows the Y share');
  const donut = api.buildChart(api.parseSpec('{"type":"pie","donut":true,"labels":["X"],"series":[{"values":[5]}]}'), doc);
  const ring = collectByTag(donut, 'path');
  assert.equal(ring.length, 1, 'a single-value donut is one ring');
  assert.equal(ring[0].attrs['fill-rule'], 'evenodd');
});

test('charts: buildChart draws lines with points and scatter dots', () => {
  const api = createChartsApi();
  const doc = mockSvgDoc();
  const line = api.buildChart(api.parseSpec('{"type":"line","labels":["a","b","c"],"series":[{"values":[1,4,2]}]}'), doc);
  assert.equal(collectByTag(line, 'path').filter((p) => p.attrs.class === 'chart-line-0').length, 1);
  assert.equal(collectByTag(line, 'circle').filter((c) => c.attrs.class === 'chart-fill-0').length, 3);
  const scatter = api.buildChart(api.parseSpec('{"type":"scatter","series":[{"points":[[1,2],[3,4]]}]}'), doc);
  assert.equal(collectByTag(scatter, 'circle').length, 2, 'one dot per point');
});

test('charts: renderNew replaces a valid block and marks an invalid one as an error', () => {
  const vm = require('node:vm');
  const src = fs.readFileSync(path.join(__dirname, '..', '..', 'web', 'charts.js'), 'utf8');
  const doc = mockSvgDoc();
  const windowMock = {};
  const documentMock = {
    readyState: 'complete',
    getElementById: () => null,
    addEventListener() {},
    createElement: (tag) => doc.createElement(tag),
    createElementNS: (ns, tag) => doc.createElementNS(ns, tag),
  };
  const sandbox = { window: windowMock, document: documentMock, console };
  vm.createContext(sandbox);
  vm.runInContext(src, sandbox);
  const api = windowMock.rikaitoCharts;

  const makePre = (json) => {
    const classes = new Set(['chart']);
    return {
      nodeType: 1, tagName: 'PRE', dataset: {},
      childNodes: [{ nodeType: 3, nodeValue: json }],
      classList: { add: (c) => classes.add(c), contains: (c) => classes.has(c) },
      replacedBy: null,
      replaceWith(node) { this.replacedBy = node; },
    };
  };
  const good = makePre('{"type":"bar","labels":["A"],"series":[{"values":[3]}]}');
  const bad = makePre('{"type":"bar","labels":["A"],"series":[{"values":["x"]}]}');
  // A block whose JSON text holds a live element (an unescaped <img>
  // inside a string) must not render: the element stays in the document
  // so the server's figure count stays true.
  const withElement = makePre('{"type":"bar","labels":["A"],"series":[{"values":[3]}]}');
  withElement.childNodes = [...withElement.childNodes, { nodeType: 1, tagName: 'IMG' }];
  const root = { querySelectorAll: (sel) => (sel === 'pre.chart' ? [good, bad, withElement] : []) };
  assert.equal(api.renderNew(root), 1, 'only the valid block renders');
  assert.equal(withElement.dataset.chartState, 'error');
  assert.equal(withElement.replacedBy, null, 'a block with live elements is left in place');
  assert.equal(good.dataset.chartState, 'done');
  assert.ok(good.replacedBy, 'the valid block is replaced');
  assert.equal(good.replacedBy.className, 'rikaito-chart');
  assert.equal(good.replacedBy.children[0].tagName, 'svg');
  assert.equal(bad.dataset.chartState, 'error');
  assert.equal(bad.replacedBy, null, 'the invalid block keeps its source text in place');
  assert.ok(bad.classList.contains('chart-error'), 'the invalid block is marked as an error');
  // A second pass must not reprocess either block.
  const again = { querySelectorAll: (sel) => (sel === 'pre.chart' ? [good, bad] : []) };
  assert.equal(api.renderNew(again), 0);
});

test('charts: generated markup never comes from data strings (no innerHTML)', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', '..', 'web', 'charts.js'), 'utf8');
  assert.ok(!src.includes('innerHTML'), 'chart labels go through textContent, never markup');
  const html = fs.readFileSync(path.join(__dirname, '..', '..', 'web', 'index.html'), 'utf8');
  assert.ok(html.includes('src="/charts.js"'), 'index loads the charts module');
});

test('charts: chart styles use theme tokens only', () => {
  const css = fs.readFileSync(path.join(__dirname, '..', '..', 'web', 'style.css'), 'utf8');
  for (const cls of ['.chart-fill-0', '.chart-line-0', '.chart-area-0', '.chart-axis', '.chart-tick']) {
    const start = css.indexOf(cls + ' {');
    assert.ok(start >= 0, `${cls} rule should exist`);
    const block = css.slice(start, css.indexOf('}', start));
    assert.match(block, /var\(--diagram-/, `${cls} should use a diagram token`);
    assert.doesNotMatch(block, /#[0-9a-fA-F]{3,8}\b|rgba?\(/, `${cls} must not hardcode colors`);
  }
});

test('charts: a chart block counts as a figure before rendering', () => {
  const env = createFigureZoomEnv();
  const drawing = { target: 2, shapes: [{ kind: 'rect', from: [0.1, 0.2], to: [0.5, 0.6] }] };
  const snapshot = {
    session_id: 's1',
    turn_id: 1,
    status: 'awaiting_input',
    screen: { title: 'Chart Figure', body_html: null, questions: [] },
    threads: [{ start: 0, end: 0, quote: '図への描き込み', drawing, messages: ['ここは何？'] }],
  };
  env.emitState(snapshot);

  const svg = env.createSvgEl('svg', {}, { left: 100, top: 50, width: 200, height: 100 });
  const img = env.createEl('img', { src: 'data:image/png;base64,AA', alt: '写真' }, { left: 0, top: 200, width: 400, height: 200 });
  const chartPre = env.createEl('pre', { id: 'fig-chart', class: 'chart' }, { left: 40, top: 450, width: 300, height: 120 });
  env.body.appendChild(svg);
  env.body.appendChild(img);
  env.body.appendChild(chartPre);
  env.emitState(snapshot);

  const figs = env.commentsApi.figures();
  assert.equal(figs.length, 3);
  assert.equal(figs[2], chartPre);
  const layer = env.bodyDrawLayer();
  assert.ok(layer, 'a draw layer should exist');
  assert.equal(layer.children.length, 1, 'the drawing on the unrendered chart block gets an overlay');
  const overlay = layer.children[0];
  assert.equal(overlay.style.left, '40px');
  assert.equal(overlay.style.top, '450px');
  assert.equal(overlay.style.width, '300px');
  assert.equal(overlay.style.height, '120px');
});

// Text offsets must skip chart blocks entirely: the JSON source of a chart
// (and, after rendering, the generated SVG's text) is not prose, so a quote
// after a chart keeps the offsets it would have if the chart were not text.
function createChartTextEnv(fetchImpl, sel = {}) {
  const vm = require('node:vm');
  const src = fs.readFileSync(path.join(__dirname, '..', '..', 'web', 'comments.js'), 'utf8');
  const registry = { ranges: [], highlightSets: new Map() };
  class HighlightMock {
    constructor(...ranges) { this.ranges = ranges; registry.ranges.push(...ranges); }
  }
  const makeEl = (id, tagName = 'DIV') => {
    const listeners = new Map();
    const classes = new Set();
    const el = {
      id, tagName, nodeType: 1, hidden: false, value: '', textContent: '', children: [], parentNode: null,
      style: {}, dataset: {},
      classList: {
        toggle(name, force) { const on = force === undefined ? !classes.has(name) : !!force; if (on) classes.add(name); else classes.delete(name); },
        add(name) { classes.add(name); },
        remove(name) { classes.delete(name); },
        contains: (name) => classes.has(name),
      },
      setAttribute() {}, getAttribute: () => null,
      append(node) { node.parentNode = this; this.children.push(node); },
      appendChild(node) { this.append(node); return node; },
      replaceChildren() { this.children = []; },
      remove() {},
      addEventListener(type, fn) { listeners.set(type, [...(listeners.get(type) || []), fn]); },
      emit(type, ev = {}) { (listeners.get(type) || []).forEach((fn) => fn(ev)); },
      querySelector: () => null,
      closest: () => null,
      focus() {},
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 100, height: 100 }),
    };
    return el;
  };
  const byId = new Map();
  const getEl = (id) => { if (!byId.has(id)) byId.set(id, makeEl(id)); return byId.get(id); };
  const body = getEl('body-content');
  body.contains = () => true;
  const chartPre = makeEl('chart-pre', 'PRE');
  chartPre.classList.add('chart');
  chartPre.parentNode = body;
  const textNode = (text, parentNode) => ({
    nodeType: 3, nodeValue: text, textContent: text, length: text.length, parentNode,
  });
  const beforeText = textNode('before ', body);
  const jsonText = textNode('{"type":"bar","labels":["A"],"series":[{"values":[3]}]}', chartPre);
  const afterText = textNode(' after', body);
  body.childNodes = [beforeText, chartPre, afterText];
  chartPre.childNodes = [jsonText];
  // Document-order positions for compareDocumentPosition: the flattened
  // order of the mock tree (body contains everything).
  const docOrder = new Map([[body, -1], [beforeText, 0], [chartPre, 1], [jsonText, 2], [afterText, 3]]);
  const compare = function (other) {
    if (this === other) return 0;
    if (this === body) return 4 | 16; // other follows and is contained
    if (other === body) return 2 | 8; // body precedes and contains this
    return docOrder.get(other) > docOrder.get(this) ? 4 : 2;
  };
  for (const node of [body, beforeText, jsonText, afterText, chartPre]) {
    node.compareDocumentPosition = compare;
  }
  const formEl = getEl('comment-form');
  formEl.querySelector = () => makeEl('submit-button', 'BUTTON');
  const sheet = getEl('comment-sheet');
  sheet.open = false;
  sheet.showModal = function () { this.open = true; };
  sheet.close = function () { this.open = false; if (this.onclose) this.onclose(); };
  const docListeners = new Map();
  const documentMock = {
    getElementById: getEl,
    addEventListener(type, fn) { docListeners.set(type, [...(docListeners.get(type) || []), fn]); },
    createElement: (tag) => makeEl('', tag.toUpperCase()),
    createRange: () => ({
      startNode: null, startOff: null, endNode: null, endOff: null,
      setStart(node, off) { this.startNode = node; this.startOff = off; },
      setEnd(node, off) { this.endNode = node; this.endOff = off; },
      selectNodeContents() {}, toString: () => '',
    }),
    createTreeWalker: (root, whatToShow) => {
      const nodes = whatToShow === 4 ? [beforeText, jsonText, afterText] : [];
      let i = -1;
      return { currentNode: null, nextNode() { return (this.currentNode = nodes[(i += 1)] || null); } };
    },
  };
  const nodeByKey = { before: beforeText, json: jsonText, after: afterText, body };
  const selStart = nodeByKey[sel.startKey || 'after'];
  const selEnd = nodeByKey[sel.endKey || 'after'];
  const selText = sel.text !== undefined ? sel.text : ' after';
  const selection = {
    rangeCount: 1, isCollapsed: false, removeAllRanges() {},
    getRangeAt: () => ({
      commonAncestorContainer: body,
      startContainer: selStart, startOffset: sel.startOffset || 0,
      endContainer: selEnd, endOffset: sel.endOffset !== undefined ? sel.endOffset : selEnd.length,
      toString: () => selText,
    }),
    toString: () => selText,
  };
  const windowMock = {
    scrollX: 0, scrollY: 0,
    scrollTo() {},
    getSelection: () => selection,
    addEventListener() {},
    CSS: { highlights: { set: (name, h) => registry.highlightSets.set(name, h), delete: (name) => registry.highlightSets.delete(name) } },
    Highlight: HighlightMock,
  };
  const sandbox = {
    window: windowMock, document: documentMock,
    NodeFilter: { SHOW_TEXT: 4, SHOW_ELEMENT: 1 },
    console, fetch: fetchImpl, Highlight: HighlightMock, CSS: windowMock.CSS,
  };
  vm.createContext(sandbox);
  vm.runInContext(src, sandbox);
  return {
    api: windowMock.rikaitoComments, registry, beforeText, jsonText, afterText,
    writeBtn: getEl('comment-write'),
    sheet, input: getEl('comment-input'), form: formEl,
    fireSelectionChange: () => (docListeners.get('selectionchange') || []).forEach((fn) => fn()),
  };
}
// (writeBtn and form are driven through their onclick / onsubmit properties,
// like the other comment envs.)

test('text comments: offsets skip chart JSON before and after the chart', () => {
  const env = createChartTextEnv(async () => ({ ok: true }));
  env.api.update({
    session_id: 's1', turn_id: 1, status: 'awaiting_input',
    threads: [
      { start: 0, end: 13, quote: 'before  after', messages: ['全体'] },
      { start: 7, end: 13, quote: ' after', messages: ['後半'] },
    ],
  });
  const ranges = env.registry.ranges;
  assert.ok(
    ranges.some((r) => r.startNode === env.beforeText && r.startOff === 0 && r.endNode === env.beforeText && r.endOff === 7)
      && ranges.some((r) => r.startNode === env.afterText && r.startOff === 0 && r.endNode === env.afterText && r.endOff === 6),
    'a quote spanning the chart highlights each prose segment separately, never the chart between them',
  );
  assert.ok(
    ranges.some((r) => r.startNode === env.afterText && r.startOff === 0),
    'a quote after the chart starts at the prose offset, not shifted by the JSON length',
  );
  assert.ok(
    ranges.every((r) => r.startNode !== env.jsonText && r.endNode !== env.jsonText),
    'no highlight ever lands inside the chart JSON',
  );
});

test('text comments: a thread outside the prose is skipped, not clamped into a range', () => {
  const env = createChartTextEnv(async () => ({ ok: true }));
  env.api.update({
    session_id: 's1', turn_id: 1, status: 'awaiting_input',
    threads: [
      { start: 0, end: 9999, quote: 'stale', messages: ['古い'] },
      { start: -3, end: 2, quote: 'stale', messages: ['古い'] },
      { start: 7, end: 13, quote: ' after', messages: ['有効'] },
    ],
  });
  const ranges = env.registry.ranges;
  assert.ok(ranges.length >= 1, 'the in-range thread gets a highlight range');
  assert.ok(
    ranges.every((r) => r.startNode === env.afterText && r.endNode === env.afterText),
    'no range is built for the out-of-range threads (they are skipped, not clamped)',
  );
});

test('text comments: selecting prose after a chart posts prose offsets', async () => {
  const calls = [];
  const env = createChartTextEnv(async (url, init) => { calls.push({ url, init }); return { ok: true }; });
  env.api.update({ session_id: 's1', turn_id: 1, status: 'awaiting_input', threads: [] });
  env.fireSelectionChange();
  assert.equal(env.writeBtn.hidden, false, 'selecting prose after the chart arms the comment button');
  env.writeBtn.onclick();
  assert.equal(env.sheet.open, true, 'the comment sheet opens');
  env.input.value = 'ここの説明がほしい';
  env.input.oninput();
  env.form.onsubmit({ preventDefault() {} });
  await flushComments();
  const post = calls.find((c) => c.url === '/api/comment');
  assert.ok(post, 'the comment is posted');
  const body = JSON.parse(post.init.body);
  assert.equal(body.start, 7, 'start counts prose only, skipping the chart JSON');
  assert.equal(body.end, 13);
  assert.equal(body.quote, ' after');
  assert.equal(body.message, 'ここの説明がほしい');
});

test('text comments: a drag ending inside chart JSON clamps to the prose it covered', async () => {
  const calls = [];
  const env = createChartTextEnv(
    async (url, init) => { calls.push({ url, init }); return { ok: true }; },
    { startKey: 'before', startOffset: 3, endKey: 'json', endOffset: 10, text: 'ore {"type":"bar","labels":["A"],"ser' },
  );
  env.api.update({ session_id: 's1', turn_id: 1, status: 'awaiting_input', threads: [] });
  env.fireSelectionChange();
  assert.equal(env.writeBtn.hidden, false, 'the prose part of the drag still arms the comment button');
  env.writeBtn.onclick();
  env.input.value = '前半へのコメント';
  env.input.oninput();
  env.form.onsubmit({ preventDefault() {} });
  await flushComments();
  const post = calls.find((c) => c.url === '/api/comment');
  assert.ok(post, 'the comment is posted');
  const body = JSON.parse(post.init.body);
  assert.equal(body.start, 3);
  assert.equal(body.end, 7, 'the end clamps to the prose boundary before the chart');
  assert.equal(body.quote, 'ore ', 'the quote is the prose slice, without chart text');
});

test('text comments: element-boundary selections resolve against prose segments', async () => {
  const calls = [];
  const env = createChartTextEnv(
    async (url, init) => { calls.push({ url, init }); return { ok: true }; },
    {
      startKey: 'body', startOffset: 0, endKey: 'body', endOffset: 3,
      text: 'before {"type":"bar","labels":["A"],"series":[{"values":[3]}]} after',
    },
  );
  env.api.update({ session_id: 's1', turn_id: 1, status: 'awaiting_input', threads: [] });
  env.fireSelectionChange();
  assert.equal(env.writeBtn.hidden, false, 'a whole-body selection arms the comment button');
  env.writeBtn.onclick();
  env.input.value = '全体へのコメント';
  env.input.oninput();
  env.form.onsubmit({ preventDefault() {} });
  await flushComments();
  const post = calls.find((c) => c.url === '/api/comment');
  assert.ok(post, 'the comment is posted');
  const body = JSON.parse(post.init.body);
  assert.equal(body.start, 0);
  assert.equal(body.end, 13, 'element boundaries count prose only');
  assert.equal(body.quote, 'before  after');
});

test('charts: extreme values stay finite (micro, equal-huge, overflowing pie)', () => {
  const api = createChartsApi();
  const micro = api.niceScale(0, 1e-12);
  assert.ok(micro.max > micro.min, 'a micro range keeps a positive span');
  assert.ok(micro.ticks.every((t) => Number.isFinite(t)), 'micro ticks are finite');
  const huge = api.niceScale(1e20, 1e20);
  assert.ok(huge.min < 1e20 && huge.max > 1e20, 'an equal huge value is padded relatively');
  assert.ok(huge.ticks.every((t) => Number.isFinite(t)), 'huge ticks are finite');
  const doc = mockSvgDoc();
  const hasNaN = (node) => Object.values(node.attrs || {}).some((v) => String(v).includes('NaN'))
    || (node.children || []).some(hasNaN);
  const microChart = api.buildChart(api.parseSpec('{"type":"bar","labels":["a","b"],"series":[{"values":[0,1e-12]}]}'), doc);
  assert.ok(!hasNaN(microChart), 'micro bar chart has no NaN geometry');
  const pie = api.buildChart(api.parseSpec('{"type":"pie","labels":["A","B"],"series":[{"values":[1e308,1e308]}]}'), doc);
  assert.equal(collectByTag(pie, 'path').length + collectByTag(pie, 'circle').length >= 2, true, 'both slices are drawn');
  assert.ok(!hasNaN(pie), 'an overflowing pie sum still draws finite arcs');
  assert.ok(collectTexts(pie).some((t) => t.includes('50%')), 'shares are computed from the normalized total');
});
