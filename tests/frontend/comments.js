'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { flushComments } = require('./helpers/dom');
const { createFigureZoomEnv } = require('./helpers/figure');

test('comment sheet: no close button remains in markup or script', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', '..', 'web', 'index.html'), 'utf8');
  const js = fs.readFileSync(path.join(__dirname, '..', '..', 'web', 'comments.js'), 'utf8');
  assert.ok(html.includes('id="comment-sheet"'), 'comment sheet dialog should still exist');
  assert.ok(!html.includes('comment-close'), 'sheet markup should not contain a close button');
  assert.ok(!js.includes('comment-close'), 'comments.js should not reference a close button');
});

test('comment sheet: backdrop press closes, inside press does not, draft survives backdrop close', () => {
  const vm = require('node:vm');
  const src = fs.readFileSync(path.join(__dirname, '..', '..', 'web', 'comments.js'), 'utf8');

  const makeEl = (id) => {
    const listeners = new Map();
    return {
      id, hidden: false, value: '', textContent: '', children: [],
      classList: { toggle() {}, add() {}, remove() {}, contains: () => false },
      setAttribute() {}, getAttribute: () => null,
      append(node) { this.children.push(node); },
      replaceChildren() { this.children = []; },
      addEventListener(type, fn) { listeners.set(type, [...(listeners.get(type) || []), fn]); },
      emit(type, ev = {}) { (listeners.get(type) || []).forEach((fn) => fn(ev)); },
      querySelector: () => makeEl('child'),
      focus() {},
    };
  };
  const byId = new Map();
  const getEl = (id) => { if (!byId.has(id)) byId.set(id, makeEl(id)); return byId.get(id); };
  const formEl = getEl('comment-form');
  formEl.querySelector = () => makeEl('submit-button', 'BUTTON');

  const sheet = getEl('comment-sheet');
  sheet.open = false;
  sheet.showModal = function () { this.open = true; };
  sheet.close = function () { this.open = false; if (this.onclose) this.onclose(); };
  sheet.getBoundingClientRect = () => ({ left: 100, top: 100, right: 500, bottom: 400 });
  const documentMock = {
    getElementById: getEl,
    addEventListener() {},
    createElement: (tag) => makeEl(tag),
    createRange: () => ({ selectNodeContents() {}, setEnd() {}, toString: () => '' }),
    createTreeWalker: () => ({ nextNode: () => null }),
  };
  const windowMock = {
    getSelection: () => ({ rangeCount: 0, isCollapsed: true, removeAllRanges() {} }),
  };
  const sandbox = { window: windowMock, document: documentMock, NodeFilter: { SHOW_TEXT: 4 }, console };
  vm.createContext(sandbox);
  vm.runInContext(src, sandbox);

  const api = windowMock.rikaitoComments;
  assert.ok(api, 'comments module should expose rikaitoComments');
  api.update({ session_id: 's1', turn_id: 1, status: 'awaiting_input', threads: [{ start: 0, end: 5, quote: '引用', messages: [] }] });

  const input = getEl('comment-input');
  getEl('comment-inbox').onclick();
  assert.equal(sheet.open, true, 'sheet should open from the inbox');
  input.value = '下書きテスト';
  input.oninput();

  sheet.emit('pointerdown', { button: 0, clientX: 300, clientY: 200 });
  sheet.emit('click', { detail: 1, clientX: 300, clientY: 200 });
  assert.equal(sheet.open, true, 'inside click should not close the sheet');

  sheet.emit('pointerdown', { button: 0, clientX: 300, clientY: 200 });
  sheet.emit('click', { detail: 1, clientX: 10, clientY: 10 });
  assert.equal(sheet.open, true, 'a press begun inside should not close even if released outside');

  // A right-button press on the backdrop must not arm the flag, and a
  // keyboard-generated click (detail 0 at 0,0) must never count as a backdrop click.
  sheet.emit('pointerdown', { button: 2, clientX: 10, clientY: 10 });
  sheet.emit('click', { detail: 0, clientX: 0, clientY: 0 });
  assert.equal(sheet.open, true, 'keyboard click after a right-button press should not close the sheet');

  sheet.emit('pointerdown', { button: 0, clientX: 10, clientY: 10 });
  sheet.emit('click', { detail: 1, clientX: 10, clientY: 10 });
  assert.equal(sheet.open, false, 'backdrop click should close the sheet');

  getEl('comment-inbox').onclick();
  assert.equal(sheet.open, true, 'sheet should reopen from the inbox');
  assert.equal(input.value, '下書きテスト', 'draft should survive a backdrop close');
});
function createSendEnv(fetchImpl, { selectionText = null, selectionOnElement = false } = {}) {
  const vm = require('node:vm');
  const src = fs.readFileSync(path.join(__dirname, '..', '..', 'web', 'comments.js'), 'utf8');

  const makeEl = (id) => {
    const listeners = new Map();
    return {
      id, hidden: false, value: '', textContent: '', children: [],
      classList: { toggle() {}, add() {}, remove() {}, contains: () => false },
      setAttribute() {}, getAttribute: () => null,
      append(node) { this.children.push(node); },
      replaceChildren() { this.children = []; },
      addEventListener(type, fn) { listeners.set(type, [...(listeners.get(type) || []), fn]); },
      emit(type, ev = {}) { (listeners.get(type) || []).forEach((fn) => fn(ev)); },
      querySelector: () => makeEl('child'),
      focus() {},
    };
  };
  const byId = new Map();
  const getEl = (id) => { if (!byId.has(id)) byId.set(id, makeEl(id)); return byId.get(id); };
  const body = getEl('body-content');
  body.contains = () => true;
  const formEl = getEl('comment-form');
  formEl.querySelector = () => makeEl('submit-button', 'BUTTON');

  const sheet = getEl('comment-sheet');
  sheet.open = false;
  sheet.showModal = function () { this.open = true; };
  sheet.close = function () { this.open = false; if (this.onclose) this.onclose(); };
  sheet.getBoundingClientRect = () => ({ left: 100, top: 100, right: 500, bottom: 400 });
  const docListeners = new Map();
  const selNode = selectionText === null
    ? null
    : { nodeType: 3, nodeValue: selectionText, textContent: selectionText, length: selectionText.length, parentNode: null };
  const documentMock = {
    getElementById: getEl,
    addEventListener(type, fn) { docListeners.set(type, [...(docListeners.get(type) || []), fn]); },
    createElement: (tag) => makeEl(tag),
    createRange: () => ({ selectNodeContents() {}, setStart() {}, setEnd() {}, toString: () => '' }),
    createTreeWalker: () => {
      let yielded = false;
      return {
        currentNode: null,
        nextNode() {
          if (!selNode || yielded) return (this.currentNode = null);
          yielded = true;
          return (this.currentNode = selNode);
        },
      };
    },
  };
  const selParent = selNode === null
    ? null
    : {
        nodeType: 1,
        childNodes: [selNode],
        compareDocumentPosition: (other) => (other === selNode ? 16 : 0),
      };
  if (selNode) selNode.compareDocumentPosition = () => 0;
  const selection = selectionText === null
    ? { rangeCount: 0, isCollapsed: true, removeAllRanges() {}, toString: () => '' }
    : {
        rangeCount: 1, isCollapsed: false, removeAllRanges() {},
        getRangeAt: () => (selectionOnElement
          ? {
              // A triple-click style range: both boundaries sit on the
              // paragraph element, as child indexes.
              commonAncestorContainer: body,
              startContainer: selParent, startOffset: 0,
              endContainer: selParent, endOffset: 1,
              toString: () => selectionText,
            }
          : {
              commonAncestorContainer: body,
              startContainer: selNode, startOffset: 0,
              endContainer: selNode, endOffset: selectionText.length,
              toString: () => selectionText,
            }),
        toString: () => selectionText,
      };
  const windowMock = { getSelection: () => selection };
  const sandbox = { window: windowMock, document: documentMock, NodeFilter: { SHOW_TEXT: 4 }, console, fetch: fetchImpl };
  vm.createContext(sandbox);
  vm.runInContext(src, sandbox);
  return {
    api: windowMock.rikaitoComments,
    getEl,
    sheet,
    input: getEl('comment-input'),
    form: getEl('comment-form'),
    fireSelectionChange: () => (docListeners.get('selectionchange') || []).forEach((fn) => fn()),
    historyTexts: () => getEl('comment-history').children.map((c) => c.textContent),
  };
}

test('comment sheet: a successful reply send keeps the sheet open and follows the snapshot', async () => {
  const calls = [];
  const env = createSendEnv(async (url, init) => { calls.push({ url, init }); return { ok: true }; });
  const thread = { start: 0, end: 5, quote: 'alpha', messages: ['質問', '回答'] };
  env.api.update({ session_id: 's1', turn_id: 1, status: 'awaiting_input', threads: [thread] });
  env.getEl('comment-inbox').onclick();
  assert.equal(env.sheet.open, true, 'sheet should open from the inbox');
  env.input.value = '追加の質問';
  env.input.oninput();
  env.form.onsubmit({ preventDefault() {} });
  await flushComments();
  assert.equal(calls.length, 1, 'the comment should be posted once');
  assert.equal(calls[0].url, '/api/comment');
  assert.equal(env.sheet.open, true, 'sheet should stay open after a successful send');
  assert.equal(env.input.value, '', 'the sent text should leave the input once the send succeeds');
  env.api.update({ session_id: 's1', turn_id: 1, status: 'awaiting_input', threads: [{ ...thread, messages: ['質問', '回答', '追加の質問'] }] });
  assert.equal(env.sheet.open, true, 'sheet should still be open after the snapshot arrives');
  assert.equal(env.form.hidden, true, 'form should hide while awaiting the reply');
  assert.ok(!env.historyTexts().includes('回答待ち…'), 'sheet should not show any awaiting-reply text');
  env.api.update({ session_id: 's1', turn_id: 1, status: 'awaiting_input', threads: [{ ...thread, messages: ['質問', '回答', '追加の質問', '追加の回答'] }] });
  assert.equal(env.sheet.open, true, 'sheet should still be open after the reply arrives');
  assert.equal(env.form.hidden, false, 'form should be back once the reply arrives');
  assert.equal(env.input.value, '', 'the sent text should not resurface when the form returns');
});

test('comment sheet: a draft typed while a send is in flight survives the send', async () => {
  let resolveFetch;
  const env = createSendEnv(() => new Promise((r) => { resolveFetch = r; }));
  const thread = { start: 0, end: 5, quote: 'alpha', messages: ['質問', '回答'] };
  env.api.update({ session_id: 's1', turn_id: 1, status: 'awaiting_input', threads: [thread] });
  env.getEl('comment-inbox').onclick();
  env.input.value = '最初の質問';
  env.input.oninput();
  env.form.onsubmit({ preventDefault() {} });
  env.input.value = '次の下書き';
  env.input.oninput();
  resolveFetch({ ok: true });
  await flushComments();
  assert.equal(env.sheet.open, true, 'sheet should stay open after a successful send');
  assert.equal(env.input.value, '次の下書き', 'a draft typed during the send should stay in the input');
});

test('comment sheet: a successful new-comment send keeps the sheet open', async () => {
  const env = createSendEnv(async () => ({ ok: true }), { selectionText: 'alpha' });
  env.api.update({ session_id: 's1', turn_id: 1, status: 'awaiting_input', threads: [] });
  env.fireSelectionChange();
  env.getEl('comment-write').onclick();
  assert.equal(env.sheet.open, true, 'sheet should open for a new comment');
  env.input.value = '新しいコメント';
  env.input.oninput();
  env.form.onsubmit({ preventDefault() {} });
  await flushComments();
  assert.equal(env.sheet.open, true, 'sheet should stay open after a successful send');
});

test('comment sheet: a selection bounded by an element still opens the sheet', async () => {
  const env = createSendEnv(async () => ({ ok: true }), { selectionText: 'alpha', selectionOnElement: true });
  env.api.update({ session_id: 's1', turn_id: 1, status: 'awaiting_input', threads: [] });
  env.fireSelectionChange();
  env.getEl('comment-write').onclick();
  assert.equal(env.sheet.open, true, 'sheet should open for an element-bounded selection');
  env.input.value = '要素境界のコメント';
  env.input.oninput();
  env.form.onsubmit({ preventDefault() {} });
  await flushComments();
  assert.equal(env.sheet.open, true, 'sheet should stay open after a successful send');
});

test('comment sheet: a failed send keeps the sheet open and shows the error', async () => {
  const env = createSendEnv(async () => ({ ok: false }));
  const thread = { start: 0, end: 5, quote: 'alpha', messages: ['質問', '回答'] };
  env.api.update({ session_id: 's1', turn_id: 1, status: 'awaiting_input', threads: [thread] });
  env.getEl('comment-inbox').onclick();
  env.input.value = '届かない質問';
  env.input.oninput();
  env.form.onsubmit({ preventDefault() {} });
  await flushComments();
  assert.equal(env.sheet.open, true, 'sheet should stay open after a failed send');
  assert.ok(env.historyTexts().includes('送信できませんでした。もう一度お試しください。'), 'sheet should show the send error');
});


function createCommentsEnv({ css = { highlights: new Map() } } = {}) {
  const vm = require('node:vm');
  const src = fs.readFileSync(path.join(__dirname, '..', '..', 'web', 'comments.js'), 'utf8');
  const registry = css?.highlights;
  const byId = new Map();
  const mutations = [];
  const record = (name) => function () {
    mutations.push(name);
  };
  const newEl = () => {
    const listeners = new Map();
    return {
      id: '', hidden: false, open: false, value: '', children: [],
      classList: {
        set: new Set(),
        toggle(name, force) { const on = force === undefined ? !this.set.has(name) : !!force; if (on) this.set.add(name); else this.set.delete(name); },
        add(name) { this.set.add(name); },
        remove(name) { this.set.delete(name); },
        contains(name) { return this.set.has(name); },
      },
      setAttribute() {}, getAttribute: () => null,
      append(node) { this.children.push(node); },
      replaceChildren() { this.children = []; },
      addEventListener(type, fn) { listeners.set(type, [...(listeners.get(type) || []), fn]); },
      emit(type, ev = {}) { (listeners.get(type) || []).forEach((fn) => fn(ev)); },
      querySelector: () => newEl(),
      focus() {},
    };
  };
  const getEl = (id) => {
    if (!byId.has(id)) byId.set(id, Object.assign(newEl(), { id }));
    return byId.get(id);
  };
  const body = Object.assign(getEl('body-content'), {
    contains: () => true,
    append: record('append'),
    appendChild: record('appendChild'),
    prepend: record('prepend'),
    insertBefore: record('insertBefore'),
    insertAdjacentElement: record('insertAdjacentElement'),
    insertAdjacentHTML: record('insertAdjacentHTML'),
  });
  for (const prop of ['textContent', 'innerHTML']) {
    Object.defineProperty(body, prop, { set: record(prop), get: () => '' });
  }
  const sheet = getEl('comment-sheet');
  sheet.showModal = function () {
    this.open = true;
  };
  sheet.close = function () {
    this.open = false;
    if (this.onclose) this.onclose();
  };
  const text = (index, nodeValue) => ({ nodeType: 3, index, nodeValue, length: nodeValue.length });
  const textNodes = [text(0, 'alpha beta'), text(1, ' gamma'), text(2, ' delta')];
  const documentMock = {
    getElementById: getEl,
    addEventListener() {},
    createElement: (tag) => Object.assign(newEl(), { tag }),
    createRange: () => ({
      setStart(node, offset) { this.startNode = node; this.startOffset = offset; },
      setEnd(node, offset) { this.endNode = node; this.endOffset = offset; },
      getClientRects() {
        const top = (this.startNode.index * 10 + this.startOffset) * 4;
        return [{ left: 0, right: 100, top, bottom: top + 20 }];
      },
      toString: () => '',
    }),
    createTreeWalker: () => {
      let i = -1;
      return { currentNode: null, nextNode() { return (this.currentNode = textNodes[(i += 1)] || null); } };
    },
  };
  class MockHighlight {
    constructor(...ranges) {
      this.ranges = ranges;
    }
  }
  const windowMock = {
    CSS: css,
    Highlight: MockHighlight,
    getSelection: () => ({ rangeCount: 0, isCollapsed: true, removeAllRanges() {} }),
  };
  const sandbox = {
    window: windowMock, document: documentMock, NodeFilter: { SHOW_TEXT: 4 }, console, Highlight: MockHighlight,
  };
  if (css) sandbox.CSS = css;
  vm.createContext(sandbox);
  vm.runInContext(src, sandbox);

  const bounds = (r) => [[r.startNode.index, r.startOffset], [r.endNode.index, r.endOffset]];
  return {
    api: windowMock.rikaitoComments,
    registry,
    mutations,
    sheet,
    inbox: getEl('comment-inbox'),
    history: getEl('comment-history'),
    boundsOf: (name) => Array.from(registry.get(name).ranges, bounds),
    tap: (clientY) =>
      body.emit('click', { clientX: 50, clientY, target: { closest: () => null }, preventDefault() {} }),
  };
}

const snapshotWith = (threads) => ({ session_id: 's1', turn_id: 1, status: 'awaiting_input', threads });
const ALPHA = { start: 0, end: 5, quote: 'alpha', messages: ['質問', '回答'] };
const BETA = { start: 6, end: 11, quote: 'beta g', messages: ['質問'] };
const DELTA = { start: 16, end: 22, quote: ' delta', messages: ['質問', '回答', '追問', '回答'] };
const ALL_BOUNDS = [[[0, 0], [0, 5]], [[0, 6], [1, 1]], [[2, 0], [2, 6]]];
const OUTER = { start: 1, end: 9, quote: 'lpha be', messages: ['質問'] };
const INNER = { start: 3, end: 7, quote: 'ha b', messages: ['質問', '回答'] };
const LEFT = { start: 2, end: 8, quote: 'pha be', messages: ['質問', '回答'] };
const RIGHT = { start: 4, end: 10, quote: 'a beta', messages: ['質問', '回答'] };

test('comment unread: a replied thread marks only its own range and clears once the sheet shows it', () => {
  const { api, registry, sheet, inbox, history, boundsOf, tap } = createCommentsEnv();
  api.update(snapshotWith([ALPHA, BETA, DELTA]));
  assert.deepEqual(
    [...registry.keys()],
    ['questions', 'questions-pending', 'questions-unread'],
    'questions-unread must be registered last so that it stacks on top of the base and pending highlights'
  );
  assert.deepEqual(boundsOf('questions'), ALL_BOUNDS);
  assert.deepEqual(
    boundsOf('questions-unread'),
    [[[0, 0], [0, 5]], [[2, 0], [2, 6]]],
    'only threads with unread replies are marked'
  );

  tap(10);
  assert.equal(sheet.open, true);
  assert.deepEqual(
    boundsOf('questions-unread'),
    [[[2, 0], [2, 6]]],
    'opening the thread clears its unread highlight without waiting for SSE'
  );

  api.update(snapshotWith([ALPHA, { ...BETA, messages: ['質問', '回答'] }, DELTA]));
  assert.deepEqual(
    boundsOf('questions-unread'),
    [[[0, 6], [1, 1]], [[2, 0], [2, 6]]],
    'a reply arriving over SSE marks its own range'
  );

  sheet.close();
  tap(30);
  assert.deepEqual(boundsOf('questions-unread'), [[[2, 0], [2, 6]]]);

  sheet.close();
  inbox.onclick();
  history.children[2].onclick();
  assert.equal(sheet.open, true);
  assert.equal(history.children[0].textContent, ' delta', 'the chosen thread opens');
  assert.ok(registry.get('questions-unread'), 'questions-unread stays registered');
  assert.equal(registry.get('questions-unread').ranges.length, 0, 'no unread replies leaves no highlight behind');
  assert.deepEqual(boundsOf('questions'), ALL_BOUNDS, 'every thread keeps its base highlight');

  api.update(snapshotWith([ALPHA, BETA, { ...DELTA, messages: [...DELTA.messages, '追問'] }]));
  assert.equal(registry.get('questions-unread').ranges.length, 0, "the user's own follow-up is not an unread reply");

  sheet.close();
  tap(30);
  assert.equal(sheet.open, true);
  assert.equal(history.children[0].textContent, 'beta g', 'a read thread still opens from its highlight');
});

test('comment unread: a browser without the Custom Highlight API keeps working', () => {
  for (const css of [null, {}]) {
    const { api, sheet, history, tap } = createCommentsEnv({ css });
    api.update(snapshotWith([ALPHA, BETA, DELTA]));
    tap(10);
    assert.equal(sheet.open, true);
    assert.equal(history.children[0].textContent, 'alpha');
    sheet.close();
    tap(30);
    assert.equal(sheet.open, true);
    assert.equal(history.children[0].textContent, 'beta g');
  }
});

test('comment unread: threads never insert anything into the page body', () => {
  const { api, sheet, inbox, history, mutations, tap } = createCommentsEnv();
  api.update(snapshotWith([ALPHA, BETA, DELTA]));
  tap(10);
  api.update(snapshotWith([ALPHA, BETA, DELTA]));
  sheet.close();
  inbox.onclick();
  history.children[0].onclick();
  sheet.close();
  assert.deepEqual(mutations, []);
});

test('comment drawing: a drawing thread gets no text highlight and opens by its drawing', () => {
  const { api, sheet, history, boundsOf } = createCommentsEnv();
  const drawing = {
    target: 0,
    shapes: [{ kind: 'rect', from: [0.1, 0.2], to: [0.5, 0.6] }],
  };
  const DRAWN = {
    start: 0, end: 0, quote: '図への描き込み', drawing,
    messages: ['ここが気になる', '凡例です'],
  };
  api.update(snapshotWith([ALPHA, DRAWN]));
  assert.deepEqual(boundsOf('questions'), [[[0, 0], [0, 5]]],
    'only the prose thread paints a highlight; the drawing thread is skipped');
  api.openDrawingComment(drawing);
  assert.equal(sheet.open, true, 'the sheet opens for the drawing');
  assert.equal(history.children[0].textContent, '図への描き込み',
    'the sheet quotes the drawing label');
  assert.equal(history.children.length, 5,
    'the stored thread messages render in the sheet (quote + speaker/text per message)');
  sheet.close();
});

test('comment tap: a tap where a read and an unread highlight overlap opens the unread thread', () => {
  for (const threads of [[OUTER, INNER], [INNER, OUTER]]) {
    const { api, sheet, history, boundsOf, tap } = createCommentsEnv();
    api.update(snapshotWith(threads));
    assert.deepEqual(boundsOf('questions-unread'), [[[0, 3], [0, 7]]], 'only the inner thread is unread');
    tap(18);
    assert.equal(sheet.open, true);
    assert.equal(history.children[0].textContent, 'ha b', 'a tap on the overlap opens the unread thread');
    sheet.close();
    tap(8);
    assert.equal(history.children[0].textContent, 'lpha be', 'a tap on the part only the read range covers opens it');
    sheet.close();
    tap(28);
    assert.equal(history.children[0].textContent, 'ha b', 'a tap on the part only the inner range covers opens it');
  }
});

test('comment tap: where highlights of the same kind overlap, the narrower range opens', () => {
  const replied = (t) => ({ ...t, messages: ['質問', '回答'] });
  const pending = (t) => ({ ...t, messages: ['質問'] });
  for (const [mark, fresh] of [[replied, 2], [pending, 0]]) {
    for (const threads of [[mark(OUTER), mark(INNER)], [mark(INNER), mark(OUTER)]]) {
      const { api, sheet, history, boundsOf, tap } = createCommentsEnv();
      api.update(snapshotWith(threads));
      assert.equal(boundsOf('questions-unread').length, fresh, 'both threads are of the same kind');
      const opens = (clientY, quote, why) => {
        tap(clientY);
        assert.equal(sheet.open, true);
        assert.equal(history.children[0].textContent, quote, why);
        sheet.close();
      };
      opens(18, INNER.quote, 'a tap on the shared part opens the narrower range');
      opens(8, OUTER.quote, 'a tap on the part only the wider range covers opens it');
      opens(28, INNER.quote, 'a tap on the part only the narrower range covers opens it');
    }
  }
});

test('comment tap: where same-kind highlights of equal length overlap, the one created later opens', () => {
  const replied = (t) => ({ ...t, messages: ['質問', '回答'] });
  const pending = (t) => ({ ...t, messages: ['質問'] });
  for (const mark of [replied, pending]) {
    for (const [threads, quote] of [
      [[mark(LEFT), mark(RIGHT)], RIGHT.quote],
      [[mark(RIGHT), mark(LEFT)], LEFT.quote],
    ]) {
      const { api, sheet, history, tap } = createCommentsEnv();
      api.update(snapshotWith(threads));
      tap(20);
      assert.equal(sheet.open, true);
      assert.equal(history.children[0].textContent, quote, 'an equal-length overlap goes to the range created later');
    }
  }
});

test('comment unread: the questions-unread highlight is stronger and built from existing design tokens only', () => {
  const css = fs.readFileSync(path.join(__dirname, '..', '..', 'web', 'style.css'), 'utf8');
  const block = (selector) => {
    const start = css.indexOf(selector + ' {');
    assert.ok(start >= 0, `${selector} rule should exist`);
    return css.slice(start, css.indexOf('}', start));
  };
  const rootStart = css.indexOf(':root {');
  const tokens = css.slice(rootStart, css.indexOf('}', rootStart));
  const read = block('::highlight(questions)');
  const unread = block('::highlight(questions-unread)');

  assert.match(read, /background-color:\s*var\(--primary-subtle\)/);
  assert.match(unread, /background-color:\s*var\(--highlight-unread-bg\)/, 'unread uses its own solid fill, not the subtle base fill');
  assert.doesNotMatch(unread, /(?<![\w-])color:/, 'unread leaves the text color alone so links keep their own color');
  assert.match(unread, /text-decoration:\s*underline var\(--primary\)/, 'unread stays visibly tappable with the accent underline');
  assert.match(unread, /text-decoration:\s*underline var\(--primary\) 2px;/, 'unread underlines more strongly than the base highlight');
  for (const [, token] of unread.matchAll(/var\((--[\w-]+)\)/g)) {
    assert.ok(tokens.includes(`${token}:`), `${token} should be an existing design token`);
  }
  for (const [theme, fill] of [[':root:not([data-theme="light"])', '--border-light'], [':root', '--bg-subtle']]) {
    assert.ok(block(theme).includes(`--highlight-unread-bg: var(${fill});`), `${theme} should fill unread highlights with ${fill}`);
  }
  assert.doesNotMatch(unread, /#[0-9a-fA-F]{3,8}\b|rgba?\(/, 'unread highlight must not hardcode colors');
});

test('comment unread: text on the unread highlight keeps WCAG AA contrast in both themes', (t) => {
  const css = fs
    .readFileSync(path.join(__dirname, '..', '..', 'web', 'style.css'), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '');
  const declarations = (selector) => {
    const start = css.indexOf(selector + ' {');
    assert.ok(start >= 0, `${selector} rule should exist`);
    const body = css.slice(css.indexOf('{', start) + 1, css.indexOf('}', start));
    return Object.fromEntries(Array.from(body.matchAll(/([\w-]+):\s*([^;]+);/g), ([, name, value]) => [name, value.trim()]));
  };
  const light = declarations(':root');
  const dark = { ...light, ...declarations(':root:not([data-theme="light"])') };
  const themes = { dark, light };
  const unread = declarations('::highlight(questions-unread)');
  const resolve = (tokens, value) =>
    value.replace(/var\((--[\w-]+)\)/g, (_, name) => {
      assert.ok(tokens[name], `${name} should be defined`);
      return resolve(tokens, tokens[name]);
    });
  const luminance = (color) => {
    assert.match(color, /^#[0-9a-f]{6}$/i, `${color} should be an opaque hex color`);
    const [r, g, b] = color.match(/[0-9a-f]{2}/gi).map((channel) => {
      const s = parseInt(channel, 16) / 255;
      return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const foregrounds = ['--text-secondary', '--text-primary'];
  const ratios = Object.fromEntries(
    Object.entries(themes).flatMap(([theme, tokens]) =>
      foregrounds.map((foreground) => {
        const [text, fill] = [`var(${foreground})`, unread['background-color']].map((value) => luminance(resolve(tokens, value)));
        return [`${theme} ${foreground}`, (Math.max(text, fill) + 0.05) / (Math.min(text, fill) + 0.05)];
      })
    )
  );
  for (const [name, ratio] of Object.entries(ratios)) {
    t.diagnostic(`unread highlight contrast: ${name} ${ratio.toFixed(2)}:1`);
    assert.ok(ratio >= 4.5, `${name} contrast ${ratio.toFixed(2)}:1 is below the WCAG AA 4.5:1`);
  }
});

test('comment pending: a thread waiting for a reply gets the pending highlight, not the unread one', () => {
  const { api, registry, boundsOf } = createCommentsEnv();
  api.update(snapshotWith([ALPHA, BETA, DELTA]));
  assert.deepEqual(
    boundsOf('questions-pending'),
    [[[0, 6], [1, 1]]],
    'only the thread whose last message is the user\'s is pending'
  );
  assert.deepEqual(
    boundsOf('questions-unread'),
    [[[0, 0], [0, 5]], [[2, 0], [2, 6]]],
    'pending threads are not double-marked as unread'
  );
  api.update(snapshotWith([ALPHA, { ...BETA, messages: ['質問', '回答'] }, DELTA]));
  assert.equal(registry.get('questions-pending').ranges.length, 0, 'a reply clears the pending highlight');
});

test('comment pending: state shows as frame color classes, never as text', () => {
  const { api, sheet, inbox, history } = createCommentsEnv();
  api.update(snapshotWith([ALPHA, BETA, DELTA]));
  assert.equal(inbox.classList.contains('has-unread'), true, 'bar shows the unread color while unread replies exist');
  assert.equal(inbox.classList.contains('is-pending'), false, 'unread wins over pending on the bar');

  inbox.onclick();
  const [alphaBtn, betaBtn] = history.children;
  assert.equal(alphaBtn.textContent, 'alpha', 'list buttons carry no state text');
  assert.equal(alphaBtn.classList.contains('has-unread'), true);
  assert.equal(alphaBtn.classList.contains('is-pending'), false);
  assert.equal(betaBtn.textContent, 'beta g', 'a pending thread shows no awaiting-reply prefix');
  assert.equal(betaBtn.classList.contains('is-pending'), true, 'pending thread gets the gray frame class');
  assert.equal(betaBtn.classList.contains('has-unread'), false);

  betaBtn.onclick();
  assert.equal(sheet.classList.contains('is-pending'), true, 'the open sheet frame takes the pending color');
  assert.ok(
    !history.children.some((c) => c.textContent.includes('回答待ち')),
    'the thread view shows no awaiting-reply text'
  );
});

test('comment pending: the bar turns gray only when nothing is unread', () => {
  const { api, inbox } = createCommentsEnv();
  api.update(snapshotWith([BETA]));
  assert.equal(inbox.classList.contains('has-unread'), false);
  assert.equal(inbox.classList.contains('is-pending'), true, 'a lone pending thread grays the bar button');
  api.update(snapshotWith([{ ...BETA, messages: ['質問', '回答'] }]));
  assert.equal(inbox.classList.contains('is-pending'), false);
  assert.equal(inbox.classList.contains('has-unread'), true, 'once the reply lands the bar switches to unread');
});

test('comment pending: the pending highlight and frames reuse existing tokens and keep AA contrast', (t) => {
  const css = fs
    .readFileSync(path.join(__dirname, '..', '..', 'web', 'style.css'), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '');
  const declarations = (selector) => {
    const start = css.indexOf(selector + ' {');
    assert.ok(start >= 0, `${selector} rule should exist`);
    const body = css.slice(css.indexOf('{', start) + 1, css.indexOf('}', start));
    return Object.fromEntries(Array.from(body.matchAll(/([\w-]+):\s*([^;]+);/g), ([, name, value]) => [name, value.trim()]));
  };
  const light = declarations(':root');
  const dark = { ...light, ...declarations(':root:not([data-theme="light"])') };
  const themes = { dark, light };
  const pending = declarations('::highlight(questions-pending)');
  assert.equal(pending['background-color'], 'var(--bg-subtle)', 'pending highlight is the quiet gray fill');
  assert.doesNotMatch(css.slice(css.indexOf('::highlight(questions-pending)'), css.indexOf('}', css.indexOf('::highlight(questions-pending)'))), /#[0-9a-fA-F]{3,8}\b|rgba?\(/, 'pending highlight must not hardcode colors');
  for (const [, token] of Object.values(pending).join(' ').matchAll(/var\((--[\w-]+)\)/g)) {
    assert.ok(dark[token], `${token} should be an existing design token`);
  }
  const resolve = (tokens, value) =>
    value.replace(/var\((--[\w-]+)\)/g, (_, name) => resolve(tokens, tokens[name]));
  const luminance = (color) => {
    assert.match(color, /^#[0-9a-f]{6}$/i, `${color} should be an opaque hex color`);
    const [r, g, b] = color.match(/[0-9a-f]{2}/gi).map((channel) => {
      const s = parseInt(channel, 16) / 255;
      return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  for (const [theme, tokens] of Object.entries(themes)) {
    const fill = luminance(resolve(tokens, pending['background-color']));
    for (const foreground of ['--text-secondary', '--text-primary']) {
      const text = luminance(resolve(tokens, `var(${foreground})`));
      const ratio = (Math.max(text, fill) + 0.05) / (Math.min(text, fill) + 0.05);
      t.diagnostic(`pending highlight contrast: ${theme} ${foreground} ${ratio.toFixed(2)}:1`);
      assert.ok(ratio >= 4.5, `${theme} ${foreground} contrast ${ratio.toFixed(2)}:1 is below the WCAG AA 4.5:1`);
    }
    const frame = luminance(resolve(tokens, 'var(--text-muted)'));
    const card = luminance(resolve(tokens, 'var(--bg-card)'));
    const frameRatio = (Math.max(frame, card) + 0.05) / (Math.min(frame, card) + 0.05);
    t.diagnostic(`pending frame contrast: ${theme} ${frameRatio.toFixed(2)}:1`);
    assert.ok(frameRatio >= 3, `${theme} pending frame contrast ${frameRatio.toFixed(2)}:1 is below 3:1 for a UI indicator`);
  }
  const frames = css.slice(css.indexOf('#comment-bar button.is-pending'));
  assert.match(frames, /border-color:\s*var\(--text-muted\)/, 'pending frames use the gray token');
});

test('pin removal: style.css has no .pin-marker or .pin-layer rules', () => {
  const css = fs.readFileSync(path.join(__dirname, '..', '..', 'web', 'style.css'), 'utf8');
  assert.doesNotMatch(css, /\.pin-marker\b/, '.pin-marker rule must not exist in style.css');
  assert.doesNotMatch(css, /\.pin-layer\b/, '.pin-layer rule must not exist in style.css');
});

test('comment sheet: comments.js never focuses the comment input programmatically', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', '..', 'web', 'comments.js'), 'utf8');
  assert.doesNotMatch(src, /input\.focus\(/, 'the comment input may only gain focus when the user taps it, so the keyboard never pops up unasked');
});

test('comment sheet: opening the sheet never focuses the input, for new comments and replies alike', () => {
  const env = createSendEnv(async () => ({ ok: true }), { selectionText: 'alpha' });
  let inputFocused = false;
  env.input.focus = () => { inputFocused = true; };
  env.api.update({ session_id: 's1', turn_id: 1, status: 'awaiting_input', threads: [] });
  env.fireSelectionChange();
  env.getEl('comment-write').onclick();
  assert.equal(env.sheet.open, true, 'sheet should open for a new comment');
  assert.equal(inputFocused, false, 'a new-comment sheet must not focus the input (the keyboard waits for a tap on the input)');
  env.sheet.close();

  const env2 = createSendEnv(async () => ({ ok: true }));
  let replyInputFocused = false;
  env2.input.focus = () => { replyInputFocused = true; };
  const thread = { start: 0, end: 5, quote: 'alpha', messages: ['質問', '回答'] };
  env2.api.update({ session_id: 's1', turn_id: 1, status: 'awaiting_input', threads: [thread] });
  env2.getEl('comment-inbox').onclick();
  assert.equal(env2.sheet.open, true, 'sheet should open from the inbox');
  assert.equal(replyInputFocused, false, 'a reply sheet must not focus the input either');
});

test('comment sheet: comments.js never scrolls the page to open the sheet', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', '..', 'web', 'comments.js'), 'utf8');
  assert.doesNotMatch(src, /scrollIntoView/, 'opening the comment sheet must leave the page behind it exactly where it was');
});

test('comment sheet: opening the sheet restores the scroll position even if the browser moves it', () => {
  const env = createFigureZoomEnv();
  env.window.scrollY = 240;
  const showModal = env.sheet.showModal;
  // Simulate a browser whose modal focusing steps scroll the page to the
  // dialog while the sheet opens.
  env.sheet.showModal = function () { showModal.call(this); env.window.scrollY = 0; };
  env.commentsApi.update({ session_id: 's1', turn_id: 1, status: 'awaiting_input', threads: [] });
  env.commentsApi.openDrawingComment({ target: 0, shapes: [{ kind: 'rect', from: [0.1, 0.2], to: [0.5, 0.6] }] });
  assert.equal(env.sheet.open, true, 'opening a drawing comment opens the comment sheet');
  assert.equal(env.window.scrollY, 240, 'the page behind the sheet must not move when the sheet opens');
});

test('comment sheet: the title focus on open asks the browser not to scroll', () => {
  const env = createFigureZoomEnv();
  let focusOpts = null;
  env.getEl('comment-title').focus = (opts) => { focusOpts = opts; };
  env.commentsApi.update({ session_id: 's1', turn_id: 1, status: 'awaiting_input', threads: [] });
  env.commentsApi.openDrawingComment({ target: 0, shapes: [{ kind: 'rect', from: [0.1, 0.2], to: [0.5, 0.6] }] });
  assert.equal(env.sheet.open, true, 'opening a drawing comment opens the comment sheet');
  assert.ok(focusOpts && focusOpts.preventScroll === true, 'focusing the sheet title must use preventScroll so the page stays put');
});

test('comments: public API has no placePinAt and rendering threads never creates a .pin-layer element', () => {
  const env = createFigureZoomEnv();
  assert.equal('placePinAt' in env.commentsApi, false, 'placePinAt must not exist on rikaitoComments');
  assert.equal(env.commentsApi.placePinAt, undefined);

  env.emitState({
    session_id: 's1',
    turn_id: 1,
    status: 'awaiting_input',
    screen: { title: 'No Pin Layer', body_html: null, questions: [] },
    threads: [],
  });
  const svg = env.createSvgEl('svg', {}, { left: 10, top: 20, width: 200, height: 100 });
  const img = env.createEl(
    'img',
    { src: 'data:image/png;base64,iVBORw0KGgo=', alt: '図' },
    { left: 10, top: 140, width: 200, height: 100 },
  );
  env.body.appendChild(svg);
  env.body.appendChild(img);

  env.emitState({
    session_id: 's1',
    turn_id: 1,
    status: 'awaiting_input',
    screen: { title: 'No Pin Layer', body_html: null, questions: [] },
    threads: [
      { start: 0, end: 5, quote: 'alpha', messages: ['質問'] },
      {
        start: 0,
        end: 0,
        quote: '図への描き込み',
        drawing: { target: 0, shapes: [{ kind: 'rect', from: [0.1, 0.1], to: [0.5, 0.5] }] },
        messages: ['ここは何？'],
      },
    ],
  });
  env.click(svg, { clientX: 180, clientY: 90 });
  assert.equal(env.sheet.open, false);

  assert.equal(env.docBody.querySelector('.pin-layer'), null, 'no .pin-layer element should be created in the DOM');
  assert.equal(env.body.querySelector('.pin-layer'), null, 'no .pin-layer element should be created in #body-content');
});
