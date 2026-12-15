'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { flushComments } = require('./helpers/dom');

// ---------------------------------------------------------------------------
// Code highlighting and diffs (web/code.js)
// ---------------------------------------------------------------------------

function createCodeApi() {
  const vm = require('node:vm');
  const src = fs.readFileSync(path.join(__dirname, '..', '..', 'web', 'code.js'), 'utf8');
  const windowMock = {};
  const documentMock = {
    readyState: 'complete',
    getElementById: () => null,
    addEventListener() {},
    createElement: () => { throw new Error('not used by pure helpers'); },
    createTextNode: () => { throw new Error('not used by pure helpers'); },
  };
  const sandbox = { window: windowMock, document: documentMock, console };
  vm.createContext(sandbox);
  vm.runInContext(src, sandbox);
  return windowMock.rikaitoCode;
}

test('code: language names and aliases normalize, unknown languages do not', () => {
  const api = createCodeApi();
  assert.equal(api.normalizeLanguage('rust'), 'rust');
  assert.equal(api.normalizeLanguage('rs'), 'rust');
  assert.equal(api.normalizeLanguage('JS'), 'javascript');
  assert.equal(api.normalizeLanguage('ts'), 'typescript');
  assert.equal(api.normalizeLanguage('py'), 'python');
  assert.equal(api.normalizeLanguage('sh'), 'bash');
  assert.equal(api.normalizeLanguage('shell'), 'bash');
  assert.equal(api.normalizeLanguage('xml'), 'html');
  assert.equal(api.normalizeLanguage('cobol'), null);
  assert.equal(api.tokenize('x = 1', 'cobol'), null, 'an unsupported language has no tokens');
});

test('code: tokenizers partition the source exactly for every language', () => {
  const api = createCodeApi();
  const samples = {
    rust: [
      'fn main() { let s = r#"raw"#; let c = \'a\'; let l: &\'static str = "x"; /* a /* b */ c */ if a != b { println!("{}", 0xFF); } }',
      'let s = "unterminated',
      '/* unterminated',
      "let q = '",
      'let x = a / b / c;',
      'let multi = "line1\nline2";',
    ],
    javascript: [
      'const re = /a\\/b[cd]/gi; let x = 1 / 2; const t = `tpl ${name + `nested`} end`; // c\nfunction f() { return "s"; }',
      'const s = "unterminated',
      'x = y / z;',
      'const u = `unterminated ${x}',
    ],
    typescript: [
      'interface Foo { bar: string } const x: Foo = { bar: "v" }; enum E { A }',
      'type Id = string | number;',
    ],
    python: [
      '@app.route("/x")\ndef f(s: str = f"val {1}") -> None:\n    # comment\n    x = 0x1F + 3.14\n    return \'\'\'triple \'\'\'',
      's = """unterminated',
      "t = 'lone",
      'x = f"{a}"',
    ],
    json: [
      '{"key": [1, 2.5e3, true, null, "s\\"x"], "n": -42}',
      '{"a":}',
      '"lone',
    ],
    bash: [
      'echo "hi $USER"; x=${arr[0]}; y=$(cmd arg); if [ -f $1 ]; then echo ok; fi # done',
      'echo "unterminated',
      'a=${x',
      'echo $',
      'echo a#b $# $$',
    ],
    html: [
      '<div class="a" data-x=1>text &lt; <span>inner</span></div><!-- c --><!DOCTYPE html>',
      '<div',
      '<a href=',
      'a < b && c > d',
    ],
    css: [
      '@media (max-width: 600px) { .a:hover { color: #fb4934; margin: 0.5rem; content: "x"; } }',
      '.a { color:',
      '@media {',
      '/* x',
    ],
  };
  for (const [lang, texts] of Object.entries(samples)) {
    for (const text of texts) {
      const tokens = api.tokenize(text, lang);
      assert.ok(Array.isArray(tokens), `${lang} tokenizes`);
      assert.equal(
        tokens.map((tok) => tok.text).join(''),
        text,
        `${lang} tokens must concatenate back to the exact source: ${JSON.stringify(text)}`,
      );
    }
  }
});

test('code: tokenizers classify the tokens each language is documented for', () => {
  const api = createCodeApi();
  const typeOf = (tokens, text) => {
    const tok = tokens.find((entry) => entry.text === text);
    return tok ? tok.type : undefined;
  };
  const rust = api.tokenize('fn main() { let s: String = "x"; // note\n let y = 0xFF; println!("{}", y); }', 'rust');
  assert.equal(typeOf(rust, 'fn'), 'keyword');
  assert.equal(typeOf(rust, 'main'), 'func');
  assert.equal(typeOf(rust, 'String'), 'type');
  assert.equal(typeOf(rust, '"x"'), 'string');
  assert.equal(typeOf(rust, '// note'), 'comment');
  assert.equal(typeOf(rust, '0xFF'), 'number');
  assert.equal(typeOf(rust, 'println'), 'func', 'a macro call is a function token');
  const rustChar = api.tokenize("let c = 'a';", 'rust');
  assert.equal(typeOf(rustChar, "'a'"), 'string', 'a char literal is a string token');
  const rustLife = api.tokenize("let r: &'a str = \"x\";", 'rust');
  assert.ok(
    rustLife.every((tok) => tok.type !== 'string' || tok.text === '"x"'),
    'a lifetime is not mistaken for a char literal',
  );
  const js = api.tokenize('const re = /ab+c/gi; const q = 1 / 2;', 'javascript');
  assert.equal(typeOf(js, '/ab+c/gi'), 'string', 'a regex literal is a string token');
  assert.ok(
    js.every((tok) => tok.type !== 'string' || tok.text === '/ab+c/gi'),
    'division is not mistaken for a regex',
  );
  const tpl = api.tokenize('const t = `a ${f(`b`)} c`;', 'javascript');
  assert.deepEqual(
    JSON.parse(JSON.stringify(tpl.filter((tok) => tok.type === 'string').map((tok) => tok.text))),
    ['`a ${f(`b`)} c`'],
    'a template literal with a nested template stays one string token',
  );
  const ts = api.tokenize('interface Foo { x: string }', 'typescript');
  assert.equal(typeOf(ts, 'interface'), 'keyword');
  assert.equal(typeOf(ts, 'Foo'), 'type');
  assert.equal(typeOf(ts, 'string'), 'type');
  const py = api.tokenize('@app.route("/x")\ndef f():\n    return True  # yes', 'python');
  assert.equal(typeOf(py, '@app.route'), 'func', 'a decorator is a function token');
  assert.equal(typeOf(py, 'def'), 'keyword');
  assert.equal(typeOf(py, 'True'), 'keyword');
  assert.equal(typeOf(py, '# yes'), 'comment');
  const json = api.tokenize('{"a": "b", "n": null, "v": 1.5}', 'json');
  assert.equal(typeOf(json, '"a"'), 'attr', 'an object key is an attribute token');
  assert.equal(typeOf(json, '"b"'), 'string');
  assert.equal(typeOf(json, 'null'), 'keyword');
  assert.equal(typeOf(json, '1.5'), 'number');
  const bash = api.tokenize('if [ -n "$HOME" ]; then echo $1; fi', 'bash');
  assert.equal(typeOf(bash, 'if'), 'keyword');
  assert.equal(typeOf(bash, '"$HOME"'), 'string');
  assert.equal(typeOf(bash, '$1'), 'var');
  assert.equal(typeOf(bash, 'fi'), 'keyword');
  const html = api.tokenize('<div class="a">x</div>', 'html');
  assert.equal(typeOf(html, 'div'), 'type');
  assert.equal(typeOf(html, 'class'), 'attr');
  assert.equal(typeOf(html, '"a"'), 'string');
  const css = api.tokenize('.a { color: #fff; width: 10px; }', 'css');
  assert.equal(typeOf(css, '.a'), 'type');
  assert.equal(typeOf(css, 'color'), 'attr');
  assert.equal(typeOf(css, '#fff'), 'number');
  assert.equal(typeOf(css, '10px'), 'number');
});

test('code: diff lines classify by their unified-diff prefix', () => {
  const api = createCodeApi();
  assert.equal(api.classifyDiffLine('diff --git a/x b/x'), 'file');
  assert.equal(api.classifyDiffLine('--- a/x'), 'file');
  assert.equal(api.classifyDiffLine('+++ b/x'), 'file');
  assert.equal(api.classifyDiffLine('@@ -1,3 +1,4 @@ fn main()'), 'hunk');
  assert.equal(api.classifyDiffLine('+added'), 'add');
  assert.equal(api.classifyDiffLine('-removed'), 'del');
  assert.equal(api.classifyDiffLine('\\ No newline at end of file'), 'meta');
  assert.equal(api.classifyDiffLine('index 1234567..89abcde 100644'), 'meta');
  assert.equal(api.classifyDiffLine(' context'), 'context');
  assert.equal(api.classifyDiffLine(''), 'context');
});

test('code: splitLines keeps every line and terminator so lines rebuild the source', () => {
  const api = createCodeApi();
  for (const source of ['', 'a', 'a\n', 'a\nb', 'a\n\nb\n', '\n', '\n\n']) {
    const lines = api.splitLines(source);
    assert.equal(
      lines.map((line) => line.text + line.eol).join(''),
      source,
      `lines must rebuild ${JSON.stringify(source)}`,
    );
  }
  assert.deepEqual(JSON.parse(JSON.stringify(api.splitLines('a\nb'))), [
    { text: 'a', eol: '\n' },
    { text: 'b', eol: '' },
  ]);
});

// --- code.js rendering against a mock DOM ---

function createCodeDom() {
  const collectText = (node) => {
    if (node.nodeType === 3) return node.nodeValue || '';
    return (node.childNodes || []).map(collectText).join('');
  };
  const makeText = (value) => ({ nodeType: 3, nodeValue: value, parentNode: null });
  const makeEl = (tagName) => {
    const classes = new Set();
    const el = {
      nodeType: 1,
      tagName: tagName.toUpperCase(),
      childNodes: [],
      dataset: {},
      parentNode: null,
      attrs: {},
      classList: {
        add: (c) => classes.add(c),
        remove: (c) => classes.delete(c),
        contains: (c) => classes.has(c),
      },
      getAttribute(name) { return this.attrs[name] ?? null; },
      setAttribute(name, value) { this.attrs[name] = String(value); },
      appendChild(node) { node.parentNode = this; this.childNodes.push(node); return node; },
      removeChild(node) {
        const idx = this.childNodes.indexOf(node);
        if (idx >= 0) this.childNodes.splice(idx, 1);
        node.parentNode = null;
        return node;
      },
    };
    Object.defineProperty(el, 'firstChild', { get() { return this.childNodes[0] || null; } });
    Object.defineProperty(el, 'className', {
      get() { return [...classes].join(' '); },
      set(v) {
        classes.clear();
        String(v).split(/\s+/).filter(Boolean).forEach((c) => classes.add(c));
        this.attrs.class = String(v);
      },
    });
    Object.defineProperty(el, 'textContent', {
      get() { return collectText(this); },
      set(v) {
        this.childNodes = [];
        if (v) {
          const tn = makeText(String(v));
          tn.parentNode = this;
          this.childNodes.push(tn);
        }
      },
    });
    return el;
  };
  return { makeEl, makeText, collectText };
}

function createCodeRenderEnv() {
  const vm = require('node:vm');
  const src = fs.readFileSync(path.join(__dirname, '..', '..', 'web', 'code.js'), 'utf8');
  const dom = createCodeDom();
  const windowMock = {};
  const documentMock = {
    readyState: 'complete',
    getElementById: () => null,
    addEventListener() {},
    createElement: (tag) => dom.makeEl(tag),
    createTextNode: (text) => dom.makeText(text),
  };
  const sandbox = { window: windowMock, document: documentMock, console };
  vm.createContext(sandbox);
  vm.runInContext(src, sandbox);
  return { api: windowMock.rikaitoCode, dom };
}

function makeCodeBlock(dom, lang, source) {
  const pre = dom.makeEl('pre');
  const code = dom.makeEl('code');
  code.setAttribute('class', `language-${lang}`);
  code.appendChild(dom.makeText(source));
  pre.appendChild(code);
  return { pre, code };
}

test('code: renderNew highlights a code block in place and preserves its text exactly', () => {
  const { api, dom } = createCodeRenderEnv();
  const source = 'fn main() {\n    println!("hi");\n}';
  const { pre, code } = makeCodeBlock(dom, 'rust', source);
  const root = { querySelectorAll: (sel) => (sel === 'pre code' ? [code] : []) };
  assert.equal(api.renderNew(root), 1);
  assert.equal(code.dataset.codeState, 'done');
  assert.equal(dom.collectText(code), source, 'highlighting must not change the text');
  const spans = code.childNodes.filter((n) => n.nodeType === 1);
  assert.ok(spans.some((s) => s.className === 'tok-keyword' && dom.collectText(s) === 'fn'), 'fn is a keyword span');
  assert.ok(spans.some((s) => s.className === 'tok-func' && dom.collectText(s) === 'println'), 'println! is a function span');
  assert.ok(spans.some((s) => s.className === 'tok-string' && dom.collectText(s) === '"hi"'), 'the string is a string span');
  assert.equal(api.renderNew(root), 0, 'a second pass leaves a highlighted block alone');
  assert.ok(pre.childNodes[0] === code, 'the block itself is not replaced');
});

test('code: renderNew leaves unsupported, markup-bearing, and figure-owned blocks untouched', () => {
  const { api, dom } = createCodeRenderEnv();
  const cobol = makeCodeBlock(dom, 'cobol', 'PERFORM X.');
  const withMarkup = makeCodeBlock(dom, 'rust', 'let x = 1;');
  const bold = dom.makeEl('b');
  bold.appendChild(dom.makeText('bold'));
  withMarkup.code.appendChild(bold);
  const chartOwned = makeCodeBlock(dom, 'rust', 'let y = 2;');
  chartOwned.pre.classList.add('chart');
  const root = {
    querySelectorAll: (sel) => (sel === 'pre code' ? [cobol.code, withMarkup.code, chartOwned.code] : []),
  };
  assert.equal(api.renderNew(root), 0, 'nothing here may be highlighted');
  assert.equal(cobol.code.dataset.codeState, 'unsupported');
  assert.equal(dom.collectText(cobol.code), 'PERFORM X.');
  assert.equal(withMarkup.code.dataset.codeState, 'skip');
  assert.equal(withMarkup.code.childNodes.length, 2, 'live markup inside code is left as written');
  assert.equal(chartOwned.code.dataset.codeState, undefined, 'a chart block owns its code child');
  assert.equal(dom.collectText(chartOwned.code), 'let y = 2;');
});

test('code: renderNew colors diff lines and preserves the diff text exactly', () => {
  const { api, dom } = createCodeRenderEnv();
  const source = [
    '--- a/src/main.rs',
    '+++ b/src/main.rs',
    '@@ -1,3 +1,3 @@',
    ' fn main() {',
    '-    old();',
    '+    new();',
    ' }',
    '\\ No newline at end of file',
  ].join('\n');
  const pre = dom.makeEl('pre');
  pre.classList.add('diff');
  pre.appendChild(dom.makeText(source));
  const root = { querySelectorAll: (sel) => (sel === 'pre.diff' ? [pre] : []) };
  assert.equal(api.renderNew(root), 1);
  assert.equal(pre.dataset.diffState, 'done');
  assert.equal(dom.collectText(pre), source, 'diff coloring must not change the text, newlines included');
  const kinds = pre.childNodes
    .filter((n) => n.nodeType === 1)
    .map((n) => n.className.replace('diff-line diff-', ''));
  assert.deepEqual(kinds, ['file', 'file', 'hunk', 'context', 'del', 'add', 'context', 'meta']);
  assert.equal(api.renderNew(root), 0, 'a second pass leaves a colored diff alone');
});

test('code: the module never builds markup from code text, and styles come from theme variables', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', '..', 'web', 'code.js'), 'utf8');
  assert.ok(!src.includes('innerHTML'), 'highlighting goes through textContent, never markup');
  const html = fs.readFileSync(path.join(__dirname, '..', '..', 'web', 'index.html'), 'utf8');
  assert.ok(html.includes('src="/code.js"'), 'index loads the code module');
  const css = fs.readFileSync(path.join(__dirname, '..', '..', 'web', 'style.css'), 'utf8');
  for (const cls of ['.tok-keyword', '.tok-string', '.tok-comment', '.tok-number', '.tok-func', '.tok-type', '.tok-attr']) {
    const start = css.indexOf(cls + ' {');
    assert.ok(start >= 0, `${cls} rule should exist`);
    const block = css.slice(start, css.indexOf('}', start));
    assert.ok(block.includes('var(--code-'), `${cls} should use a code palette variable`);
  }
  for (const [cls, varName] of [['.diff-add', '--diff-add-bg'], ['.diff-del', '--diff-del-bg'], ['.diff-hunk', '--diff-hunk-bg']]) {
    const start = css.indexOf(cls + ' {');
    assert.ok(start >= 0, `${cls} rule should exist`);
    const block = css.slice(start, css.indexOf('}', start));
    assert.ok(block.includes(`var(${varName})`), `${cls} should use ${varName}`);
  }
  assert.ok(css.includes('--code-keyword: #fb4934'), 'the dark theme defines the code palette');
  assert.ok(css.includes('--code-keyword: #9d0006'), 'the light theme defines the code palette');
});

// --- comment offsets across a highlighted code block ---
//
// The comment system counts prose offsets over the body's text nodes.
// Highlighting splits a code block's single text node into span-wrapped
// token nodes; the offsets of everything — inside the block and after
// it — must be the same in both shapes. This env mirrors the chart
// text env: body = "AB " + <pre><code>fn main() {}</code></pre> + " CD",
// once with the code as one text node (before highlighting) and once
// split the way web/code.js leaves it (after highlighting).
function createCodeTextEnv(split, fetchImpl, sel = {}) {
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
  const textNode = (text, parentNode) => ({
    nodeType: 3, nodeValue: text, textContent: text, length: text.length, parentNode,
  });
  const pre = makeEl('code-pre', 'PRE');
  const code = makeEl('code-el', 'CODE');
  pre.parentNode = body;
  code.parentNode = pre;
  const beforeText = textNode('AB ', body);
  const afterText = textNode(' CD', body);
  let codeText = null;
  let fnText = null;
  let spaceText = null;
  let mainText = null;
  let restText = null;
  let walkNodes;
  const flat = [body, beforeText, pre, code];
  if (split) {
    const fnSpan = makeEl('span-fn', 'SPAN');
    fnSpan.parentNode = code;
    const mainSpan = makeEl('span-main', 'SPAN');
    mainSpan.parentNode = code;
    fnText = textNode('fn', fnSpan);
    spaceText = textNode(' ', code);
    mainText = textNode('main', mainSpan);
    restText = textNode('() {}', code);
    walkNodes = [beforeText, fnText, spaceText, mainText, restText, afterText];
    flat.push(fnSpan, fnText, spaceText, mainSpan, mainText, restText);
  } else {
    codeText = textNode('fn main() {}', code);
    walkNodes = [beforeText, codeText, afterText];
    flat.push(codeText);
  }
  flat.push(afterText);
  body.childNodes = [beforeText, pre, afterText];
  pre.childNodes = [code];
  code.childNodes = split ? [fnText.parentNode, spaceText, mainText.parentNode, restText] : [codeText];
  const docOrder = new Map(flat.map((n, idx) => [n, idx - 1]));
  const compare = function (other) {
    if (this === other) return 0;
    if (this === body) return 4 | 16;
    if (other === body) return 2 | 8;
    return docOrder.get(other) > docOrder.get(this) ? 4 : 2;
  };
  for (const node of flat) node.compareDocumentPosition = compare;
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
      const nodes = whatToShow === 4 ? walkNodes : [];
      let i = -1;
      return { currentNode: null, nextNode() { return (this.currentNode = nodes[(i += 1)] || null); } };
    },
  };
  const nodeByKey = { before: beforeText, code: codeText, fn: fnText, space: spaceText, main: mainText, rest: restText, after: afterText, body };
  const selStart = nodeByKey[sel.startKey || 'after'];
  const selEnd = nodeByKey[sel.endKey || 'after'];
  const selText = sel.text !== undefined ? sel.text : ' CD';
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
    api: windowMock.rikaitoComments, registry, beforeText, afterText,
    writeBtn: getEl('comment-write'),
    sheet, input: getEl('comment-input'), form: formEl,
    fireSelectionChange: () => (docListeners.get('selectionchange') || []).forEach((fn) => fn()),
  };
}

test('text comments: a thread spanning a code block highlights the same range before and after highlighting', () => {
  for (const split of [false, true]) {
    const env = createCodeTextEnv(split, async () => ({ ok: true }));
    env.api.update({
      session_id: 's1', turn_id: 1, status: 'awaiting_input',
      threads: [{ start: 2, end: 16, quote: ' fn main() {} ', messages: ['ここは？'] }],
    });
    assert.ok(env.registry.ranges.length >= 1, `the thread gets a range (split=${split})`);
    for (const range of env.registry.ranges) {
      assert.ok(range.startNode === env.beforeText && range.startOff === 2, `range start is unchanged (split=${split})`);
      assert.ok(range.endNode === env.afterText && range.endOff === 1, `range end is unchanged (split=${split})`);
    }
  }
});

test('text comments: selecting inside a code block posts the same offsets before and after highlighting', async () => {
  const variants = [
    { split: false, sel: { startKey: 'code', startOffset: 3, endKey: 'code', endOffset: 7, text: 'main' } },
    { split: true, sel: { startKey: 'main', startOffset: 0, endKey: 'main', endOffset: 4, text: 'main' } },
  ];
  for (const { split, sel } of variants) {
    const calls = [];
    const env = createCodeTextEnv(split, async (url, init) => { calls.push({ url, init }); return { ok: true }; }, sel);
    env.api.update({ session_id: 's1', turn_id: 1, status: 'awaiting_input', threads: [] });
    env.fireSelectionChange();
    assert.equal(env.writeBtn.hidden, false, `selecting in code arms the comment button (split=${split})`);
    env.writeBtn.onclick();
    assert.equal(env.sheet.open, true, 'the comment sheet opens');
    env.input.value = 'この関数は？';
    env.input.oninput();
    env.form.onsubmit({ preventDefault() {} });
    await flushComments();
    const post = calls.find((c) => c.url === '/api/comment');
    assert.ok(post, 'the comment is posted');
    const body = JSON.parse(post.init.body);
    assert.equal(body.start, 6, `start counts the code text once (split=${split})`);
    assert.equal(body.end, 10);
    assert.equal(body.quote, 'main');
  }
});
