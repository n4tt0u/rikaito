'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createFigureZoomEnv } = require('./helpers/figure');

// --- Mermaid diagrams ---

function createMermaidEnv({ lib = null, vars = {} } = {}) {
  const vm = require('node:vm');
  const src = fs.readFileSync(path.join(__dirname, '..', '..', 'web', 'mermaid.js'), 'utf8');

  const makeEl = (tagName) => {
    const classes = new Set();
    const el = {
      nodeType: 1,
      tagName: tagName.toUpperCase(),
      childNodes: [],
      dataset: {},
      attrs: {},
      innerHTML: '',
      parentNode: null,
      setAttribute(name, value) { this.attrs[name] = String(value); },
      getAttribute(name) { return this.attrs[name] ?? null; },
      removeAttribute(name) { delete this.attrs[name]; },
      querySelectorAll() { return this.linked || []; },
      classList: {
        add: (name) => classes.add(name),
        remove: (name) => classes.delete(name),
        contains: (name) => classes.has(name),
        toggle(name, force) {
          const on = force === undefined ? !classes.has(name) : !!force;
          if (on) classes.add(name);
          else classes.delete(name);
        },
      },
      replaceWith(newNode) {
        const parent = this.parentNode;
        if (!parent) return;
        const idx = parent.childNodes.indexOf(this);
        if (idx >= 0) parent.childNodes.splice(idx, 1, newNode);
        newNode.parentNode = parent;
        this.parentNode = null;
      },
    };
    Object.defineProperty(el, 'className', {
      get() {
        return [...classes].join(' ');
      },
      set(v) {
        classes.clear();
        String(v).split(/\s+/).filter(Boolean).forEach((c) => classes.add(c));
      },
    });
    return el;
  };
  const textNode = (value) => ({ nodeType: 3, nodeValue: value });
  const makePre = (children) => {
    const pre = makeEl('pre');
    pre.classList.add('mermaid');
    pre.childNodes = children;
    return pre;
  };
  const parent = makeEl('div');
  const adopt = (node) => {
    node.parentNode = parent;
    parent.childNodes.push(node);
    return node;
  };

  const documentMock = {
    readyState: 'complete',
    documentElement: {},
    getElementById: () => null,
    addEventListener: () => {},
    createElement: (tag) => makeEl(tag),
  };
  const windowMock = {
    mermaid: lib === null ? undefined : lib,
    getComputedStyle: () => ({ getPropertyValue: (name) => vars[name] || '' }),
    dispatchEvent: () => true,
  };
  const sandbox = { window: windowMock, document: documentMock, console };
  vm.createContext(sandbox);
  vm.runInContext(src, sandbox);
  return { api: windowMock.rikaitoMermaid, makeEl, makePre, textNode, adopt, parent, vars };
}

test('mermaid: extractSource flattens markup and turns <br> into a line break', () => {
  const env = createMermaidEnv();
  const code = env.makeEl('code');
  code.childNodes = [env.textNode('A --> B')];
  const pre = env.makePre([
    env.textNode('flowchart TD\n  '),
    code,
    { nodeType: 1, tagName: 'BR', childNodes: [] },
    env.textNode('  B --> C'),
  ]);
  assert.equal(env.api.extractSource(pre), 'flowchart TD\n  A --> B\n  B --> C');
});

test('mermaid: normalizeSource trims the block and removes the shared indent', () => {
  const env = createMermaidEnv();
  const source = '\n    flowchart TD\n      A --> B\n    \n    B --> C\n  ';
  assert.equal(env.api.normalizeSource(source), 'flowchart TD\n  A --> B\n\nB --> C');
  assert.equal(env.api.normalizeSource('sequenceDiagram\n  A->>B: hi'), 'sequenceDiagram\n  A->>B: hi');
  assert.equal(env.api.normalizeSource('   \n  '), '');
});

test('mermaid: themeVariables reads the diagram palette and falls back to Gruvbox dark', () => {
  const env = createMermaidEnv();
  const vars = env.api.themeVariables((name) => ({ '--diagram-surface': '#ebdbb2', '--diagram-text': '#3c3836' })[name] || '');
  assert.equal(vars.primaryColor, '#ebdbb2', 'node fill follows --diagram-surface');
  assert.equal(vars.primaryTextColor, '#3c3836');
  assert.equal(vars.background, '#1d2021', 'missing variables fall back to the dark palette');
  assert.equal(vars.lineColor, '#a89984');
  assert.equal(vars.noteBorderColor, '#fabd2f');
});

test('mermaid: a valid block renders in place as a themed SVG container', async () => {
  const calls = { initialize: [], parse: [], render: [] };
  const lib = {
    initialize: (config) => calls.initialize.push(config),
    parse: async (source) => calls.parse.push(source),
    render: async (id, source) => {
      calls.render.push({ id, source });
      return { svg: '<svg data-rendered="1"></svg>' };
    },
  };
  const env = createMermaidEnv({ lib, vars: { '--diagram-surface': '#3c3836' } });
  const pre = env.adopt(env.makePre([env.textNode('\n  flowchart TD\n    A --> B\n')]));
  const root = {
    querySelectorAll: (sel) => (sel === 'pre.mermaid' ? [pre] : []),
  };
  const rendered = await env.api.renderNew(root);
  assert.equal(rendered, 1);
  assert.equal(calls.initialize.length, 1);
  assert.equal(calls.initialize[0].securityLevel, 'strict', 'rendering must stay in strict mode');
  assert.ok(calls.initialize[0].secure.includes('dompurifyConfig'), 'diagram directives cannot override the sanitizer configuration');
  assert.equal(calls.initialize[0].theme, 'base');
  assert.equal(calls.initialize[0].themeVariables.primaryColor, '#3c3836', 'theme variables come from the page palette');
  assert.equal(calls.initialize[0].flowchart.htmlLabels, false, 'labels stay plain SVG text');
  assert.deepEqual(calls.parse, ['flowchart TD\n  A --> B'], 'the source is dedented before parsing');
  assert.equal(calls.render.length, 1);
  const container = env.parent.childNodes[0];
  assert.notEqual(container, pre, 'the block is replaced by its rendering');
  assert.equal(container.className, 'mermaid-diagram');
  assert.equal(container.dataset.mermaidSource, 'flowchart TD\n  A --> B', 'the source is kept for theme re-renders');
  assert.equal(container.innerHTML, '<svg data-rendered="1"></svg>');
});

test('mermaid: neutralize strips links and external images from the rendered SVG', () => {
  const env = createMermaidEnv();
  const container = env.makeEl('div');
  const anchor = env.makeEl('a');
  anchor.setAttribute('href', 'https://example.com');
  anchor.setAttribute('target', '_top');
  const extImage = env.makeEl('image');
  extImage.setAttribute('xlink:href', 'https://example.com/x.png');
  const dataImage = env.makeEl('image');
  dataImage.setAttribute('href', 'data:image/png;base64,AA');
  container.linked = [anchor, extImage, dataImage];
  env.api.neutralize(container);
  assert.equal(anchor.getAttribute('href'), null, 'click-directive links are removed');
  assert.equal(anchor.getAttribute('target'), null, 'anchor targets are removed too');
  assert.equal(extImage.getAttribute('xlink:href'), null, 'external image references are removed');
  assert.equal(dataImage.getAttribute('href'), 'data:image/png;base64,AA', 'data: images stay');
});

test('mermaid: an invalid block keeps its source text and is marked as an error', async () => {
  const lib = {
    initialize: () => {},
    parse: async () => {
      throw new Error('Parse error');
    },
    render: async () => {
      throw new Error('render must not be reached');
    },
  };
  const env = createMermaidEnv({ lib });
  const pre = env.adopt(env.makePre([env.textNode('flowchart TD\n  A -->')]));
  const root = { querySelectorAll: (sel) => (sel === 'pre.mermaid' ? [pre] : []) };
  const rendered = await env.api.renderNew(root);
  assert.equal(rendered, 0);
  assert.equal(env.parent.childNodes[0], pre, 'the block stays in place');
  assert.equal(pre.dataset.mermaidState, 'error');
  assert.ok(pre.classList.contains('mermaid-error'), 'the failed block is marked');
  assert.equal(env.api.extractSource(pre), 'flowchart TD\n  A -->', 'the source text stays readable');
});

test('mermaid: without the library, blocks stay untouched source text', async () => {
  const env = createMermaidEnv();
  const pre = env.adopt(env.makePre([env.textNode('flowchart TD')]));
  const root = { querySelectorAll: () => [pre] };
  assert.equal(await env.api.renderNew(root), 0);
  assert.equal(env.parent.childNodes[0], pre);
  assert.equal(pre.dataset.mermaidState, undefined);
});

test('mermaid: refresh re-renders diagrams from their source with the new theme', async () => {
  const seen = [];
  const lib = {
    initialize: (config) => seen.push(config),
    parse: async () => {},
    render: async (id, source) => ({ svg: `<svg data-src="${source}"></svg>` }),
  };
  const env = createMermaidEnv({ lib, vars: { '--diagram-surface': '#3c3836' } });
  const container = env.makeEl('div');
  container.className = 'mermaid-diagram';
  container.dataset.mermaidSource = 'flowchart TD\n  A --> B';
  container.innerHTML = '<svg data-old="1"></svg>';
  const root = {
    querySelectorAll: (sel) => (sel === '.mermaid-diagram' ? [container] : []),
  };
  env.vars['--diagram-surface'] = '#ebdbb2';
  await env.api.refresh(root);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].themeVariables.primaryColor, '#ebdbb2', 'the re-render reads the flipped theme');
  assert.equal(container.innerHTML, '<svg data-src="flowchart TD\n  A --> B"></svg>');
});

test('mermaid: the page loads the bundled library and integration before the app', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', '..', 'web', 'index.html'), 'utf8');
  const vendorAt = html.indexOf('/vendor/mermaid.min.js');
  const integrationAt = html.indexOf('/mermaid.js');
  const appAt = html.indexOf('/app.js');
  assert.ok(vendorAt >= 0, 'index.html should load the vendored Mermaid library');
  assert.ok(integrationAt > vendorAt, 'the integration loads after the library');
  assert.ok(appAt > integrationAt, 'the integration loads before the app');
  const vendorPath = path.join(__dirname, '..', '..', 'web', 'vendor', 'mermaid.min.js');
  assert.ok(fs.existsSync(vendorPath), 'the Mermaid library is vendored into the repo');
  assert.ok(fs.statSync(vendorPath).size > 3_000_000, 'the vendored file is the full Mermaid build');
  const integration = fs.readFileSync(path.join(__dirname, '..', '..', 'web', 'mermaid.js'), 'utf8');
  assert.match(integration, /securityLevel: 'strict'/, 'the integration pins strict security mode');
  assert.doesNotMatch(integration, /https?:\/\//, 'the integration must not reference the network');
});

test('mermaid: stylesheet styles the rendered container and the error block with theme tokens', () => {
  const css = fs.readFileSync(path.join(__dirname, '..', '..', 'web', 'style.css'), 'utf8');
  assert.ok(css.includes('.mermaid-diagram'), 'rendered diagrams get a container rule');
  const start = css.indexOf('pre.mermaid-error');
  assert.ok(start >= 0, 'failed blocks get an error rule');
  const block = css.slice(start, css.indexOf('}', start));
  assert.match(block, /var\(--diagram-red\)/, 'the error edge uses the diagram red token');
  assert.doesNotMatch(block, /#[0-9a-fA-F]{3,8}\b|rgba?\(/, 'the error rule must not hardcode colors');
});

test('mermaid: a mermaid block counts as a figure in document order', () => {
  const env = createFigureZoomEnv();
  const shape = [{ kind: 'rect', from: [0.1, 0.2], to: [0.5, 0.6] }];
  const snapshot = {
    session_id: 's1',
    turn_id: 1,
    status: 'awaiting_input',
    screen: { title: 'Mermaid Order', body_html: null, questions: [] },
    threads: [
      { start: 0, end: 0, quote: '図への描き込み', drawing: { target: 0, shapes: shape }, messages: ['mermaidへの質問'] },
      { start: 0, end: 0, quote: '図への描き込み', drawing: { target: 1, shapes: shape }, messages: ['svgへの質問'] },
      { start: 0, end: 0, quote: '画像への描き込み', drawing: { target: 2, shapes: shape }, messages: ['画像への質問'] },
    ],
  };
  env.emitState(snapshot);

  const pre = env.createEl('pre', { id: 'fig-mermaid', class: 'mermaid' }, { left: 0, top: 0, width: 300, height: 90 });
  const svg = env.createSvgEl('svg', { id: 'fig-svg' }, { left: 100, top: 50, width: 200, height: 100 });
  const img = env.createEl('img', { id: 'fig-img', src: 'data:image/png;base64,AA' }, { left: 0, top: 200, width: 400, height: 200 });
  env.body.appendChild(pre);
  env.body.appendChild(svg);
  env.body.appendChild(img);
  env.emitState(snapshot);

  const expectedIds = ['fig-mermaid', 'fig-svg', 'fig-img'];
  assert.equal(JSON.stringify(env.commentsApi.figures().map((f) => f.id)), JSON.stringify(expectedIds));
  const layer = env.bodyDrawLayer();
  assert.ok(layer, 'a draw layer should be added over the body');
  assert.equal(layer.children.length, 3, 'all three figures carry their overlays');
  assert.equal(layer.children[0].style.left, '0px', 'target 0 is the mermaid block');
  assert.equal(layer.children[0].style.width, '300px');
  assert.equal(layer.children[0].style.height, '90px');
  assert.equal(layer.children[1].style.left, '100px', 'target 1 is the svg after the mermaid block');
  assert.equal(layer.children[1].style.top, '50px');
  assert.equal(layer.children[2].style.left, '0px', 'target 2 is the image');
  assert.equal(layer.children[2].style.top, '200px');
});

// ---------------------------------------------------------------------------
// Drawings on nested figures, and text anchors around Mermaid blocks.
// ---------------------------------------------------------------------------

test('draw: a figure nested inside a diagram is part of the outer figure', () => {
  const env = createFigureZoomEnv();
  const shape = [{ kind: 'rect', from: [0.1, 0.2], to: [0.5, 0.6] }];
  const snapshot = {
    session_id: 's1',
    turn_id: 1,
    status: 'awaiting_input',
    screen: { title: 'Nested Figures', body_html: null, questions: [] },
    threads: [
      { start: 0, end: 0, quote: '図への描き込み', drawing: { target: 0, shapes: shape }, messages: ['outer'] },
      { start: 0, end: 0, quote: '画像への描き込み', drawing: { target: 1, shapes: shape }, messages: ['img'] },
      { start: 0, end: 0, quote: '図への描き込み', drawing: { target: 2, shapes: shape }, messages: ['no such figure'] },
    ],
  };
  env.emitState(snapshot);

  const outerSvg = env.createSvgEl('svg', { id: 'fig-outer' }, { left: 0, top: 0, width: 200, height: 100 });
  const innerSvg = env.createSvgEl('svg', { id: 'fig-inner' }, { left: 10, top: 10, width: 50, height: 50 });
  const innerImg = env.createEl('img', { id: 'fig-inner-img', src: 'data:image/png;base64,AA' }, { left: 20, top: 20, width: 30, height: 30 });
  outerSvg.appendChild(innerSvg);
  outerSvg.appendChild(innerImg);
  const img = env.createEl('img', { id: 'fig-img', src: 'data:image/png;base64,AA' }, { left: 0, top: 200, width: 400, height: 200 });
  env.body.appendChild(outerSvg);
  env.body.appendChild(img);
  env.emitState(snapshot);

  assert.equal(env.commentsApi.figures().length, 2, 'the nested svg/img do not count as figures of their own');
  const layer = env.bodyDrawLayer();
  assert.ok(layer, 'a draw layer should be added over the body');
  assert.equal(layer.children.length, 2, 'only the outer svg and trailing image get overlays');
  assert.equal(layer.children[0].style.width, '200px', 'target 0 is the outer svg (200 wide)');
  assert.equal(layer.children[1].style.top, '200px', 'target 1 is the image after it');
  assert.equal(layer.children[1].style.width, '400px');
});

function createTextAnchorEnv(textNodes) {
  const vm = require('node:vm');
  const src = fs.readFileSync(path.join(__dirname, '..', '..', 'web', 'comments.js'), 'utf8');
  const registry = new Map();
  const byId = new Map();
  const newEl = (tagName = 'DIV') => {
    const listeners = new Map();
    const classes = new Set();
    const el = {
      tagName, nodeType: 1, hidden: false, open: false, value: '', children: [], parentNode: null,
      classList: {
        toggle(name, force) { const on = force === undefined ? !classes.has(name) : !!force; if (on) classes.add(name); else classes.delete(name); },
        add(name) { classes.add(name); },
        remove(name) { classes.delete(name); },
        contains: (name) => classes.has(name),
      },
      setAttribute() {}, getAttribute: () => null,
      append(node) { this.children.push(node); },
      replaceChildren() { this.children = []; },
      addEventListener(type, fn) { listeners.set(type, [...(listeners.get(type) || []), fn]); },
      emit(type, ev = {}) { (listeners.get(type) || []).forEach((fn) => fn(ev)); },
      querySelector: () => newEl(),
      focus() {},
    };
    return el;
  };
  const getEl = (id) => { if (!byId.has(id)) byId.set(id, Object.assign(newEl(), { id })); return byId.get(id); };
  const body = getEl('body-content');
  body.contains = () => true;
  const sheet = getEl('comment-sheet');
  sheet.showModal = function () { this.open = true; };
  sheet.close = function () { this.open = false; if (this.onclose) this.onclose(); };
  const documentMock = {
    getElementById: getEl,
    addEventListener() {},
    createElement: (tag) => Object.assign(newEl(), { tag }),
    createRange: () => ({
      setStart(node, offset) { this.startNode = node; this.startOffset = offset; },
      setEnd(node, offset) { this.endNode = node; this.endOffset = offset; },
      getClientRects: () => [],
      toString: () => '',
    }),
    createTreeWalker: () => {
      let i = -1;
      return { currentNode: null, nextNode() { return (this.currentNode = textNodes[(i += 1)] || null); } };
    },
  };
  class MockHighlight {
    constructor(...ranges) { this.ranges = ranges; }
  }
  const css = { highlights: registry };
  const windowMock = {
    CSS: css,
    Highlight: MockHighlight,
    getSelection: () => ({ rangeCount: 0, isCollapsed: true, removeAllRanges() {} }),
  };
  const sandbox = { window: windowMock, document: documentMock, NodeFilter: { SHOW_TEXT: 4, SHOW_ELEMENT: 1 }, console, Highlight: MockHighlight, CSS: css };
  vm.createContext(sandbox);
  vm.runInContext(src, sandbox);
  return { api: windowMock.rikaitoComments, registry };
}

test('text comments: prose offsets ignore a Mermaid block in every render state', () => {
  const el = (tagName, cls) => {
    const classes = new Set(cls ? [cls] : []);
    return {
      tagName, nodeType: 1, parentNode: null,
      classList: { contains: (name) => classes.has(name) },
    };
  };
  const text = (value, parent) => ({ nodeType: 3, nodeValue: value, textContent: value, length: value.length, parentNode: parent });
  const bodyEl = el('DIV');
  const p1 = el('P'); p1.parentNode = bodyEl;
  const pre = el('PRE', 'mermaid'); pre.parentNode = bodyEl;
  const diagram = el('DIV', 'mermaid-diagram'); diagram.parentNode = bodyEl;
  const styleEl = el('STYLE'); styleEl.parentNode = diagram;
  const labelEl = el('TEXT'); labelEl.parentNode = diagram;
  const p2 = el('P'); p2.parentNode = bodyEl;

  const thread = { start: 2, end: 4, quote: 'CD', messages: ['質問'] };
  const snapshot = { session_id: 's1', turn_id: 1, status: 'awaiting_input', threads: [thread] };

  // Unrendered: the block contributes its Mermaid source text.
  const before = createTextAnchorEnv([
    text('AB', p1),
    text('flowchart TD\n  A --> B', pre),
    text('CD', p2),
  ]);
  before.api.update(snapshot);
  const rangeBefore = before.registry.get('questions').ranges[0];
  assert.equal(rangeBefore.startNode.nodeValue, 'CD');
  assert.equal(rangeBefore.startOffset, 0);
  assert.equal(rangeBefore.endOffset, 2);

  // Rendered: the block contributes generated label and <style> text of
  // a completely different length; the prose range must not move.
  const after = createTextAnchorEnv([
    text('AB', p1),
    text('#rikaito-mermaid-1 .node { fill: red; }'.repeat(10), styleEl),
    text('LBL', labelEl),
    text('CD', p2),
  ]);
  after.api.update(snapshot);
  const rangeAfter = after.registry.get('questions').ranges[0];
  assert.equal(rangeAfter.startNode.nodeValue, 'CD');
  assert.equal(rangeAfter.startOffset, 0);
  assert.equal(rangeAfter.endOffset, 2);
});

test('draw: drawing overlays inside the draw layer are not figures', () => {
  const env = createFigureZoomEnv();
  const svg = env.createSvgEl('svg', { id: 'fig-svg' }, { left: 100, top: 50, width: 200, height: 100 });
  const img = env.createEl('img', { id: 'fig-img', src: 'data:image/png;base64,iVBORw0KGgo=' }, { left: 0, top: 200, width: 400, height: 200 });
  const layer = env.createEl('div', { id: 'draw-layer', class: 'draw-layer' });
  const overlay = env.createSvgEl('svg', { id: 'draw-overlay', class: 'draw-overlay' });
  layer.appendChild(overlay);
  env.body.appendChild(svg);
  env.body.appendChild(img);
  env.body.appendChild(layer);

  const figs = env.commentsApi.figures();
  assert.equal(figs.length, 2, 'the overlay svg is UI chrome, not a figure');
  assert.ok(figs.every((f) => f.id !== 'draw-overlay'));
});

test('text comments: prose offsets ignore the drawing layer chrome', () => {
  const el = (tagName, cls) => {
    const classes = new Set(cls ? [cls] : []);
    return {
      tagName, nodeType: 1, parentNode: null,
      classList: { contains: (name) => classes.has(name) },
    };
  };
  const text = (value, parent) => ({ nodeType: 3, nodeValue: value, textContent: value, length: value.length, parentNode: parent });
  const bodyEl = el('DIV');
  const p1 = el('P'); p1.parentNode = bodyEl;
  const layer = el('DIV', 'draw-layer'); layer.parentNode = bodyEl;
  const overlay = el('svg', 'draw-overlay'); overlay.parentNode = layer;
  const p2 = el('P'); p2.parentNode = bodyEl;

  const thread = { start: 2, end: 4, quote: 'CD', messages: ['質問'] };
  const snapshot = { session_id: 's1', turn_id: 1, status: 'awaiting_input', threads: [thread] };
  const env = createTextAnchorEnv([
    text('AB', p1),
    overlay,
    text('CD', p2),
  ]);
  env.api.update(snapshot);
  const range = env.registry.get('questions').ranges[0];
  assert.equal(range.startNode.nodeValue, 'CD');
  assert.equal(range.startOffset, 0);
  assert.equal(range.endOffset, 2);
});
