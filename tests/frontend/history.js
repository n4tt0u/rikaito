'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const appModule = require('../../web/app.js');
const { declarations, stylesheet } = require('./helpers/styles');
const sanitizeModule = require('../../web/sanitize.js');
const drawRenderModule = require('../../web/draw-render.js');
const historyModule = require('../../web/history.js');
const { MockNode, createMockEnv } = require('./helpers/dom');
const { createZoomDom } = require('./helpers/figure');
const { createTabsDom } = require('./helpers/panels');

// ---------------------------------------------------------------------------
// Extracted modules (sanitize.js / draw-render.js) & History Page (history.html / history.js)
// ---------------------------------------------------------------------------

test('extraction: index.html loads sanitize.js before app.js and draw-render.js before draw.js', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', '..', 'web', 'index.html'), 'utf8');
  const sanitizeAt = html.indexOf('src="/sanitize.js"');
  const drawRenderAt = html.indexOf('src="/draw-render.js"');
  const drawAt = html.indexOf('src="/draw.js"');
  const appAt = html.indexOf('src="/app.js"');
  assert.ok(sanitizeAt >= 0, 'index.html must load /sanitize.js');
  assert.ok(drawRenderAt >= 0, 'index.html must load /draw-render.js');
  assert.ok(appAt > sanitizeAt, '/sanitize.js must load before /app.js');
  assert.ok(drawAt > drawRenderAt, '/draw-render.js must load before /draw.js');
  assert.equal('sanitizeBodyHtml' in appModule, false, 'sanitizeBodyHtml should live in sanitize.js, not app.js exports');
  assert.equal(typeof sanitizeModule.sanitizeBodyHtml, 'function');
  assert.equal(typeof drawRenderModule.buildOverlay, 'function');
});

test('history: history.html and history.js omit forms, SSE, #body-content, close button, zoom, and live comment scripts', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', '..', 'web', 'history.html'), 'utf8');
  const js = fs.readFileSync(path.join(__dirname, '..', '..', 'web', 'history.js'), 'utf8');

  assert.equal(html.includes('id="body-content"'), false, 'history.html must not contain #body-content');
  assert.equal(html.includes('<form'), false, 'history.html must not contain any <form>');
  assert.equal(html.includes('id="response-form"'), false);
  assert.equal(html.includes('id="close-session-btn"'), false);
  assert.equal(html.includes('id="connection-status"'), false);
  assert.equal(html.includes('id="image-lightbox"'), false);
  assert.equal(html.includes('id="comment-bar"'), false);
  assert.equal(html.includes('id="comment-sheet"'), false);
  assert.equal(html.includes('id="draw-bar"'), false);
  assert.equal(html.includes('src="/app.js"'), false);
  assert.equal(html.includes('src="/comments.js"'), false);
  assert.equal(html.includes('src="/draw.js"'), false);

  assert.ok(html.includes('href="/style.css"'));
  assert.ok(html.includes('id="theme-toggle-btn"'));
  for (const script of [
    '/sanitize.js',
    '/draw-render.js',
    '/charts.js',
    '/code.js',
    '/table.js',
    '/tabs.js',
    '/steps.js',
    '/vendor/mermaid.min.js',
    '/mermaid.js',
    '/history.js',
  ]) {
    assert.ok(html.includes(`src="${script}"`), `history.html must load ${script}`);
  }
  assert.doesNotMatch(js, /\bEventSource\b/, 'history.js must not open SSE connections');
});

function createHistoryTestEnv({
  pathname = '/sessions',
  fetchImpl,
  renderers = {},
  storageMap = new Map(),
} = {}) {
  const { ZoomNode, doc, parseHtmlToNode } = createZoomDom();
  const byId = new Map();
  const register = (id, tag = 'div', classes = []) => {
    const el = new ZoomNode(1, tag.toUpperCase());
    el.id = id;
    for (const c of classes) el.classList.add(c);
    byId.set(id, el);
    return el;
  };

  const documentElement = new ZoomNode(1, 'HTML');
  register('history-title', 'h1');
  const liveLink = register('history-live-link', 'a', ['history-back-link', 'hidden']);
  liveLink.setAttribute('href', '/');
  register('theme-toggle-btn', 'button');
  register('history-subbar', 'div', ['hidden']);
  register('history-back-link', 'a');
  register('history-compare-end', 'button', ['hidden']).focus = () => {};
  const statusBadge = register('history-status-badge', 'div');
  const badgeText = new ZoomNode(1, 'SPAN');
  badgeText.className = 'badge-text';
  statusBadge.appendChild(badgeText);
  register('history-meta-info', 'span');
  register('history-loading', 'div');
  register('history-error', 'div', ['hidden']);
  register('history-error-text', 'p');
  register('history-content', 'div');

  const documentMock = {
    title: '対話履歴 - rikaito',
    documentElement,
    getElementById: (id) => byId.get(id) || null,
    createElement: doc.createElement,
    createElementNS: doc.createElementNS,
    createTextNode: doc.createTextNode,
    createDocumentFragment: doc.createDocumentFragment,
  };

  const winListeners = new Map();
  const storage = {
    getItem: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
    setItem: (k, v) => storageMap.set(k, String(v)),
    removeItem: (k) => storageMap.delete(k),
  };
  const windowMock = {
    scrollY: 0,
    scrollTo(x, y) { this.scrollY = y; },
    localStorage: storage,
    location: { pathname },
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, []);
      winListeners.get(type).push(fn);
    },
    emit(type, ev = {}) {
      for (const fn of winListeners.get(type) || []) fn(ev);
    },
  };

  const sanitizeBodyHtml = (html, targetDoc) => {
    const prevDOMParser = globalThis.DOMParser;
    globalThis.DOMParser = class MockDOMParser {
      parseFromString(raw) {
        const body = new ZoomNode(1, 'BODY');
        parseHtmlToNode(raw, body, doc);
        return { body };
      }
    };
    try {
      return sanitizeModule.sanitizeBodyHtml(html, targetDoc);
    } finally {
      if (prevDOMParser === undefined) delete globalThis.DOMParser;
      else globalThis.DOMParser = prevDOMParser;
    }
  };

  const app = historyModule.createHistoryApp({
    document: documentMock,
    window: windowMock,
    fetch: fetchImpl,
    storage,
    location: windowMock.location,
    sanitizeBodyHtml,
    buildOverlay: drawRenderModule.buildOverlay,
    renderers,
  });

  return {
    app,
    byId,
    doc,
    ZoomNode,
    documentElement,
    windowMock,
    storageMap,
    window: windowMock,
    parseHtmlToNode,
  };
}

test('history: restores the live theme and persists the reverse toggle for a new live page', async () => {
  const storageMap = new Map([['rikaito-theme', 'light']]);
  const { app, byId, documentElement } = createHistoryTestEnv({
    storageMap,
    fetchImpl: async () => ({ ok: true, json: async () => ({ sessions: [] }) }),
  });
  await app.init();
  const button = byId.get('theme-toggle-btn');
  assert.equal(app.getState().currentTheme, 'light');
  assert.equal(documentElement.getAttribute('data-theme'), 'light');
  assert.equal(button.textContent, '☾');
  button.emit('click');
  assert.equal(button.textContent, '☀');
  assert.equal(documentElement.getAttribute('data-theme'), null);
  assert.deepEqual([...storageMap], [['rikaito-theme', 'dark']]);
  const { env } = createMockEnv(undefined, storageMap);
  const live = appModule.createApp(env);
  live.init();
  assert.equal(live.getState().currentTheme, 'dark');
});

test('history: denied storage does not prevent theme changes or diagram refresh', async () => {
  const blocked = () => { throw new Error('blocked'); };
  let refreshes = 0;
  const { app, documentElement } = createHistoryTestEnv({
    pathname: '/sessions/record',
    storageMap: { has: blocked, set: blocked },
    fetchImpl: async () => ({
      ok: true,
      json: async () => ({ turns: [{ turn_id: 1, screen: { body_html: '<p>test</p>' } }] }),
    }),
    renderers: { mermaid: { renderQueued() {}, refresh() { refreshes++; } } },
  });
  await app.init();
  assert.equal(app.getState().currentTheme, 'dark');
  await app.toggleTheme();
  assert.equal(documentElement.getAttribute('data-theme'), 'light');
  assert.equal(refreshes, 1);
});

test('history: compare adjacent screens across interrupted turns and restore the reading position', async () => {
  const { app, byId, windowMock } = createHistoryTestEnv();
  const content = byId.get('history-content');
  const end = byId.get('history-compare-end');
  const turns = [
    { turn_id: 1, screen: { title: '初案', body_html: '<svg id="plot"></svg>' } },
    { turn_id: 2, screen: null },
    { turn_id: 3, screen: { title: '修正案', body_html: '<svg id="plot"></svg>' } },
    { turn_id: 4, screen: { title: '質問のみ', questions: [{ text: 'どうですか？' }] } },
  ];
  await app.renderSessionDetail({ turns: turns.slice(0, 2) });
  assert.equal(content.querySelectorAll('.history-compare').length, 0);
  await app.renderSessionDetail({ turns });
  const cards = content.querySelectorAll('.history-turn');
  const buttons = content.querySelectorAll('.history-compare');
  assert.equal(buttons.length, 2);
  for (const [i, before, after] of [[0, 0, 2], [1, 2, 3]]) {
    windowMock.scrollY = 420;
    let buttonY = 640;
    buttons[i].getBoundingClientRect = () => ({ top: buttonY - windowMock.scrollY });
    buttons[i].focus = () => {};
    buttons[i].emit('click');
    assert.equal(windowMock.scrollY, 0);
    assert.equal(end.classList.contains('hidden'), false);
    assert.equal(content.querySelector('.compare-before'), cards[before]);
    assert.equal(content.querySelector('.compare-after'), cards[after]);
    assert.ok(cards[0].querySelector('#h1-plot'));
    assert.ok(cards[2].querySelector('#h3-plot'));
    assert.match(cards[3].textContent, /どうですか/);
    // Expanding a disclosure in the earlier card shifts the trigger down.
    if (i === 1) buttonY += 500;
    end.onclick();
    assert.equal(buttons[i].getBoundingClientRect().top, 220);
    assert.equal(end.classList.contains('hidden'), true);
    assert.equal(content.querySelector('.compare-before'), null);
    assert.equal(content.querySelector('.compare-after'), null);
  }
});

test('history: title search and favorites preserve API order and follow record IDs across reloads', async () => {
  const sessions = [
    { record_id: 'a', title: '設計 API', session_id: 'a' },
    { record_id: 'b', title: 'メモ', session_id: 'b' },
    { record_id: 'c', title: '設計 API', session_id: 'c' },
  ];
  const calls = [];
  async function open(live) {
    const env = createHistoryTestEnv({ fetchImpl: async (url, options) => {
      if (url === '/') return { ok: live };
      if (options?.method === 'POST') {
        const session = sessions.find(s => url === '/api/favorites/' + s.record_id);
        session.favorite = JSON.parse(options.body).favorite;
        return { ok: true };
      }
      calls.push(url);
      return { ok: true, json: async () => ({ sessions, can_edit_favorites: live }) };
    } });
    await env.app.init();
    const root = env.byId.get('history-content');
    assert.match(root.textContent, /再開ID: c/);
    const search = root.querySelector('.history-search');
    const only = root.querySelector('.history-only-favorites');
    return {
      search(value) { search.value = value; search.emit('input'); },
      only(value) { only.checked = value; only.emit('change'); },
      visible: () => root.querySelectorAll('.history-session-item')
        .filter(row => !row.classList.contains('hidden'))
        .map(row => row.querySelector('a').getAttribute('href')),
      stars: root.querySelectorAll('.history-favorite'),
      status: root.querySelector('.history-results'),
    };
  }
  const list = await open(true);
  list.search('設計');
  assert.deepEqual(list.visible(), ['/sessions/a', '/sessions/c']);
  list.stars[2].emit('click');
  list.stars[1].emit('click');
  await new Promise(resolve => setImmediate(resolve));
  list.search(' api ');
  list.only(true);
  assert.deepEqual(list.visible(), ['/sessions/c']);
  list.search('なし');
  assert.deepEqual(list.visible(), []);
  assert.match(list.status.textContent, /0件/);
  list.search('');
  list.only(false);
  assert.deepEqual(list.visible(), ['/sessions/a', '/sessions/b', '/sessions/c']);
  sessions.splice(1, 1); // Expired records disappear from the API.
  sessions[1].session_id = 'resumed';
  const reopened = await open(false);
  reopened.only(true);
  assert.deepEqual(reopened.visible(), ['/sessions/c']);
  assert.equal(reopened.stars[1].disabled, true);
  const editable = await open(true);
  editable.only(true);
  editable.stars[1].emit('click');
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(editable.visible(), []);
  const again = await open(false);
  again.only(true);
  assert.deepEqual(again.visible(), []);
  assert.deepEqual(calls, Array(4).fill('/api/sessions'));
});

test('history: an open favorites filter tracks changes in another tab', async () => {
  let favorite = false;
  let id = 'a';
  const b = createHistoryTestEnv({ fetchImpl: async (url, options) => ({
    ok: options?.method !== 'POST',
    json: async () => ({ can_edit_favorites: true, sessions: [{ record_id: id, title: '設計', favorite }] }),
  }) });
  await b.app.init();
  const root = b.byId.get('history-content');
  const only = root.querySelector('.history-only-favorites');
  only.checked = true;
  only.emit('change');
  root.querySelector('.history-search').value = '設計';
  id = 'new';
  favorite = true;
  b.window.emit('focus');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(root.querySelector('.history-favorite').getAttribute('aria-pressed'), 'true');
  assert.equal(root.querySelector('.history-session-item').classList.contains('hidden'), false);
  assert.equal(root.querySelector('a').getAttribute('href'), '/sessions/new');
  assert.equal(root.querySelector('.history-search').value, '設計');
  assert.equal(root.querySelector('.history-only-favorites').checked, true);
  assert.equal(root.querySelector('.history-results').textContent, '1件 / 全1件');
  const star = root.querySelector('.history-favorite');
  star.emit('click');
  await new Promise(resolve => setImmediate(resolve));
  assert.match(b.byId.get('history-error-text').textContent, /保存できません/);
  assert.equal(star.getAttribute('aria-pressed'), 'true');
  assert.equal(star.disabled, false);
  favorite = false;
  b.window.emit('focus');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(root.querySelector('.history-session-item').classList.contains('hidden'), true);
});

test('history: a late focus refresh cannot undo a confirmed favorite', async () => {
  let finishRefresh;
  const env = createHistoryTestEnv({ fetchImpl: async (url, options) => {
    if (url !== '/api/sessions') return { ok: true };
    const data = { can_edit_favorites: true, sessions: [{ record_id: 'a', favorite: false }] };
    if (options?.cache === 'no-store') await new Promise(resolve => { finishRefresh = resolve; });
    return { ok: true, json: async () => data };
  } });
  await env.app.init();
  const root = env.byId.get('history-content');
  env.window.emit('focus');
  root.querySelector('.history-favorite').emit('click');
  await new Promise(resolve => setImmediate(resolve));
  finishRefresh();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(root.querySelector('.history-favorite').getAttribute('aria-pressed'), 'true');
});

test('history: list failure is distinct from an empty result', async () => {
  const env = createHistoryTestEnv({ fetchImpl: async () => ({ ok: false, status: 500 }) });
  await env.app.init();
  assert.match(env.byId.get('history-error-text').textContent, /失敗/);
  assert.equal(env.byId.get('history-content').textContent, '');
});

test('history: /sessions lists session records with links, status, and turn counts without SSE', async () => {
  const fetchCalls = [];
  const env = createHistoryTestEnv({
    pathname: '/sessions',
    fetchImpl: async (url, init) => {
      fetchCalls.push({ url, method: (init && init.method) || 'GET' });
      if (url === '/') {
        return { ok: true, status: 200 };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          sessions: [
            {
              record_id: 'rec-1',
              session_id: 'sid-1',
              title: '設計レビュー',
              status: 'closed',
              close_reason: 'user_ended',
              updated_at: 1700000000000,
              turn_count: 3,
            },
            {
              record_id: 'rec-2',
              session_id: 'sid-2',
              title: null,
              status: 'submitted',
              close_reason: null,
              updated_at: 1700000100000,
              turn_count: 1,
            },
          ],
        }),
      };
    },
  });

  await env.app.init();
  assert.deepEqual(fetchCalls, [
    { url: '/api/sessions', method: 'GET' },
    { url: '/', method: 'HEAD' },
  ]);

  const content = env.byId.get('history-content');
  assert.equal(content.querySelectorAll('form').length, 0, 'list view must have no forms');
  const links = content.querySelectorAll('.history-session-link');
  assert.equal(links.length, 2);
  assert.equal(links[0].getAttribute('href'), '/sessions/rec-1');
  assert.equal(links[0].querySelector('.history-session-title').textContent, '設計レビュー');
  assert.ok(links[0].textContent.includes('ターン数: 3'));
  assert.ok(links[0].textContent.includes('終了済み'));
  assert.equal(links[1].getAttribute('href'), '/sessions/rec-2');
  assert.equal(links[1].querySelector('.history-session-title').textContent, '(無題)');
});

test('history: /sessions/{record_id} renders turns sequentially in order with read-only threads and responses', async () => {
  const renderOrder = [];
  let resolveTurn1Mermaid;
  const turn1MermaidGate = new Promise((resolve) => {
    resolveTurn1Mermaid = resolve;
  });

  const renderers = {
    charts: { renderNew: (root) => { renderOrder.push(`charts:${root.parentNode.dataset.turnId}`); } },
    code: { renderNew: (root) => { renderOrder.push(`code:${root.parentNode.dataset.turnId}`); } },
    table: { renderNew: (root) => { renderOrder.push(`table:${root.parentNode.dataset.turnId}`); } },
    tabs: { renderNew: (root) => { renderOrder.push(`tabs:${root.parentNode.dataset.turnId}`); } },
    steps: { renderNew: (root) => { renderOrder.push(`steps:${root.parentNode.dataset.turnId}`); } },
    mermaid: {
      renderQueued: async (root) => {
        const tid = root.parentNode.dataset.turnId;
        renderOrder.push(`mermaid-start:${tid}`);
        if (tid === '1') {
          await turn1MermaidGate;
        }
        renderOrder.push(`mermaid-end:${tid}`);
      },
    },
  };

  const env = createHistoryTestEnv({
    pathname: '/sessions/rec-seq',
    renderers,
    fetchImpl: async (url, init) => {
      if (url === '/') {
        assert.equal(init && init.method, 'HEAD');
        return { ok: true, status: 200 };
      }
      assert.equal(url, '/api/sessions/rec-seq');
      return {
        ok: true,
        status: 200,
        json: async () => ({
          record_id: 'rec-seq',
          session_id: 'sid-seq',
          created_at: 1700000000000,
          updated_at: 1700000010000,
          status: 'closed',
          close_reason: 'ai_closed',
          turns: [
            {
              turn_id: 1,
              screen: {
                title: '最初の画面',
                body_html: '<p>ターン1の本文</p>',
                questions: [{ id: 'q1', text: 'どの方針にしますか？' }, { id: 'r', ranking: true }],
              },
              threads: [
                {
                  start: 0,
                  end: 3,
                  quote: 'ターン1',
                  messages: ['これは何ですか？', '設計方針の説明です。'],
                },
              ],
              response: {
                title: '最初の画面',
                answers: [{ id: 'q1', text: 'どの方針にしますか？', answer: '案Aで進める' },
                  { id: 'q2', text: '機能', answer: { selected: ['A,B', 'C\nD'], supplement: '同時', quick: null } },
                  { id: 'n', text: '人数', answer: { value: '0', unit: '人', quick: null } },
                  { id: 'q3', text: '評価', rating: { 1: '低', 5: '高' }, answer: '3' },
                  { id: 'r', text: '順位', answer: { selected: ['C', 'A,B', 'B'], supplement: '', quick: null } }],
                note: '補足コメントです',
                drawings: [],
              },
            },
            {
              turn_id: 2,
              screen: null,
              threads: [],
              response: null,
            },
            {
              turn_id: 3,
              screen: {
                title: '次の画面',
                sections: [
                  { id: 'a', html: '<p>ターン3の本文</p>' },
                  { id: 'b', html: '<p>更新後</p><script>unsafe()</script>' },
                ],
                questions: [],
              },
              threads: [],
              response: null,
            },
          ],
        }),
      };
    },
  });

  const initPromise = env.app.init();
  await new Promise((r) => setImmediate(r));

  // While turn 1's async mermaid render is still pending, turn 3 must not have started rendering.
  assert.equal(renderOrder.includes('mermaid-start:1'), true);
  assert.equal(
    renderOrder.some((entry) => entry.endsWith(':3')),
    false,
    'turn 3 must wait until turn 1 finishes rendering',
  );

  resolveTurn1Mermaid();
  await initPromise;

  assert.deepEqual(renderOrder, [
    'charts:1', 'code:1', 'table:1', 'tabs:1', 'steps:1', 'mermaid-start:1', 'mermaid-end:1',
    'charts:3', 'code:3', 'table:3', 'tabs:3', 'steps:3', 'mermaid-start:3', 'mermaid-end:3',
  ]);

  const content = env.byId.get('history-content');
  assert.equal(content.querySelectorAll('form').length, 0, 'detail view must contain no forms');
  const turns = content.querySelectorAll('.history-turn');
  assert.equal(turns.length, 3);
  assert.equal(turns[0].dataset.turnId, '1');
  assert.equal(turns[1].dataset.turnId, '2');
  assert.equal(turns[2].dataset.turnId, '3');
  assert.equal(turns[2].querySelector('.history-turn-body').textContent, 'ターン3の本文更新後');

  // Read-only thread display
  const threadQuotes = turns[0].querySelectorAll('.history-thread-quote');
  assert.equal(threadQuotes.length, 1);
  assert.equal(threadQuotes[0].textContent, 'ターン1');
  assert.ok(turns[0].textContent.includes('これは何ですか？'));
  assert.ok(turns[0].textContent.includes('設計方針の説明です。'));

  // Read-only response display
  assert.ok(turns[0].textContent.includes('どの方針にしますか？'));
  assert.ok(turns[0].textContent.includes('案Aで進める'));
  assert.deepEqual(Array.from(turns[0].querySelectorAll('.history-answer-a'), el => el.textContent),
    ['案Aで進める', '✓ A,B', '✓ C\nD', '補足：同時', '0 人', '1＝低、5＝高', '3点', '1位 C', '2位 A,B', '3位 B']);
  assert.ok(turns[0].textContent.includes('補足コメントです'));

  // Aborted turn (screen: null)
  assert.ok(turns[1].textContent.includes('未表示'));
});

test('history: SVG ids, refs, and <style> selectors are namespaced per turn with h{turn_id}- and re-applied after mermaid refresh', async () => {
  let mermaidSeq = 0;
  let env;
  const renderers = {
    mermaid: {
      renderQueued: async (root) => {
        for (const pre of root.querySelectorAll('pre.mermaid')) {
          mermaidSeq += 1;
          const diag = env.doc.createElement('div');
          diag.className = 'mermaid-diagram';
          diag.dataset.mermaidSource = pre.textContent;
          const mId = `rikaito-mermaid-${mermaidSeq}`;
          const svg = env.doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
          svg.setAttribute('id', mId);
          const styleEl = env.doc.createElementNS('http://www.w3.org/2000/svg', 'style');
          styleEl.textContent = `#${mId} .node rect { fill: red; } #external-only { stroke: blue; }`;
          const defs = env.doc.createElementNS('http://www.w3.org/2000/svg', 'defs');
          const marker = env.doc.createElementNS('http://www.w3.org/2000/svg', 'marker');
          marker.setAttribute('id', 'arrow-1');
          defs.appendChild(marker);
          const pathEl = env.doc.createElementNS('http://www.w3.org/2000/svg', 'path');
          pathEl.setAttribute('id', 'edge-1');
          pathEl.setAttribute('marker-end', 'url(#arrow-1)');
          const useEl = env.doc.createElementNS('http://www.w3.org/2000/svg', 'use');
          useEl.setAttribute('href', '#arrow-1');
          useEl.setAttributeNS('http://www.w3.org/1999/xlink', 'xlink:href', '#edge-1');
          svg.appendChild(styleEl);
          svg.appendChild(defs);
          svg.appendChild(pathEl);
          svg.appendChild(useEl);
          diag.appendChild(svg);
          pre.parentNode.insertBefore(diag, pre);
          pre.remove();
        }
      },
      refresh: async (root) => {
        for (const diag of root.querySelectorAll('.mermaid-diagram')) {
          mermaidSeq += 1;
          const mId = `rikaito-mermaid-${mermaidSeq}`;
          const svg = env.doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
          svg.setAttribute('id', mId);
          const styleEl = env.doc.createElementNS('http://www.w3.org/2000/svg', 'style');
          styleEl.textContent = `#${mId} .node rect { fill: green; }`;
          svg.appendChild(styleEl);
          diag.replaceChildren(svg);
        }
      },
    },
  };

  env = createHistoryTestEnv({
    pathname: '/sessions/rec-svg',
    renderers,
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        record_id: 'rec-svg',
        session_id: 'sid-svg',
        created_at: 1700000000000,
        updated_at: 1700000005000,
        status: 'submitted',
        close_reason: null,
        turns: [
          {
            turn_id: 1,
            screen: {
              title: 'Turn 1 Diagrams',
              body_html:
                '<svg id="inline-fig" viewBox="0 0 10 10"><defs><linearGradient id="g1"></linearGradient></defs><rect fill="url(#g1)" /></svg>' +
                '<pre class="mermaid">flowchart TD\nA-->B</pre>',
              questions: [],
            },
            threads: [],
            response: null,
          },
          {
            turn_id: 2,
            screen: {
              title: 'Turn 2 Diagrams',
              body_html: '<pre class="mermaid">flowchart TD\nC-->D</pre>',
              questions: [],
            },
            threads: [],
            response: null,
          },
        ],
      }),
    }),
  });

  await env.app.init();

  const turns = env.byId.get('history-content').querySelectorAll('.history-turn');
  assert.equal(turns.length, 2);

  // Turn 1 inline SVG namespacing
  const inlineSvg = turns[0].querySelector('#h1-inline-fig');
  assert.ok(inlineSvg, 'inline SVG in turn 1 must be prefixed with h1-');
  assert.equal(inlineSvg.querySelector('linearGradient').getAttribute('id'), 'h1-g1');
  assert.equal(inlineSvg.querySelector('rect').getAttribute('fill'), 'url(#h1-g1)');

  // Turn 1 Mermaid SVG namespacing (initial render: mermaidSeq=1)
  const m1 = turns[0].querySelector('.mermaid-diagram').querySelector('svg');
  assert.equal(m1.getAttribute('id'), 'h1-rikaito-mermaid-1');
  assert.equal(m1.querySelector('marker').getAttribute('id'), 'h1-arrow-1');
  assert.equal(m1.querySelector('path').getAttribute('id'), 'h1-edge-1');
  assert.equal(m1.querySelector('path').getAttribute('marker-end'), 'url(#h1-arrow-1)');
  assert.equal(m1.querySelector('use').getAttribute('href'), '#h1-arrow-1');
  assert.equal(m1.querySelector('use').getAttribute('xlink:href'), '#h1-edge-1');
  const m1Style = m1.querySelector('style').textContent;
  assert.ok(m1Style.includes('#h1-rikaito-mermaid-1 .node rect'));
  assert.ok(!m1Style.includes('#rikaito-mermaid-1 '));
  assert.ok(m1Style.includes('#external-only'));

  // Turn 2 Mermaid SVG namespacing (initial render: mermaidSeq=2)
  const m2 = turns[1].querySelector('.mermaid-diagram').querySelector('svg');
  assert.equal(m2.getAttribute('id'), 'h2-rikaito-mermaid-2');
  assert.ok(m2.querySelector('style').textContent.includes('#h2-rikaito-mermaid-2 .node rect'));

  // Toggle theme -> mermaid.refresh replaces SVGs -> h{turn_id}- must be re-applied without double-prefixing inline SVG
  await env.app.toggleTheme();
  assert.equal(env.documentElement.getAttribute('data-theme'), 'light');

  const m1Refreshed = turns[0].querySelector('.mermaid-diagram').querySelector('svg');
  assert.equal(m1Refreshed.getAttribute('id'), 'h1-rikaito-mermaid-3');
  assert.ok(m1Refreshed.querySelector('style').textContent.includes('#h1-rikaito-mermaid-3 .node rect'));

  const m2Refreshed = turns[1].querySelector('.mermaid-diagram').querySelector('svg');
  assert.equal(m2Refreshed.getAttribute('id'), 'h2-rikaito-mermaid-4');
  assert.ok(m2Refreshed.querySelector('style').textContent.includes('#h2-rikaito-mermaid-4 .node rect'));

  // Inline SVG must keep single h1- prefix
  assert.ok(turns[0].querySelector('#h1-inline-fig'));
  assert.equal(turns[0].querySelector('#h1-h1-inline-fig'), null);
});

test('history: response.drawings and drawing threads render as overlays on their target figures', async () => {
  const renderers = {
    // Assign bounding rects after body_html is sanitized into the turn container.
    charts: {
      renderNew: (root) => {
        const imgs = root.querySelectorAll('img');
        const svgs = root.querySelectorAll('svg');
        if (imgs[0]) imgs[0]._rect = { left: 10, top: 20, width: 200, height: 100 };
        if (svgs[0]) svgs[0]._rect = { left: 10, top: 150, width: 300, height: 120 };
      },
    },
  };

  const env = createHistoryTestEnv({
    pathname: '/sessions/rec-draw',
    renderers,
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        record_id: 'rec-draw',
        session_id: 'sid-draw',
        created_at: 1700000000000,
        updated_at: 1700000005000,
        status: 'submitted',
        close_reason: null,
        turns: [
          {
            turn_id: 1,
            screen: {
              title: 'Drawings in History',
              body_html:
                '<img alt="図0" src="data:image/png;base64,iVBORw0KGgo=" />' +
                '<svg viewBox="0 0 100 100"><rect x="0" y="0" width="50" height="50" /></svg>',
              questions: [],
            },
            threads: [
              {
                start: 0,
                end: 0,
                quote: '図0への描き込み',
                drawing: {
                  target: 0,
                  shapes: [{ kind: 'line', from: [0.1, 0.2], to: [0.8, 0.9] }],
                },
                messages: ['ここの線について'],
              },
            ],
            response: {
              title: 'Drawings in History',
              answers: [],
              note: '',
              drawings: [
                {
                  target: 1,
                  shapes: [
                    { kind: 'rect', from: [0.2, 0.3], to: [0.6, 0.7] },
                    { kind: 'pen', points: [[0.1, 0.1], [0.4, 0.4]] },
                  ],
                },
              ],
            },
          },
        ],
      }),
    }),
  });

  await env.app.init();

  const turnBody = env.byId.get('history-content').querySelector('.history-turn-body');
  const layer = turnBody.querySelector('.draw-layer');
  assert.ok(layer, 'draw layer must be created inside the turn body');

  const overlays = layer.querySelectorAll('.draw-overlay');
  assert.equal(overlays.length, 2, 'both thread drawing (target 0) and response.drawings (target 1) must render overlays');

  // Target 0 overlay (from thread.drawing)
  assert.equal(overlays[0].style.left, '10px');
  assert.equal(overlays[0].style.top, '20px');
  assert.equal(overlays[0].style.width, '200px');
  assert.equal(overlays[0].style.height, '100px');
  assert.equal(overlays[0].querySelectorAll('path').length, 2, 'line renders halo + core paths');

  // Target 1 overlay (from response.drawings)
  assert.equal(overlays[1].style.left, '10px');
  assert.equal(overlays[1].style.top, '150px');
  assert.equal(overlays[1].style.width, '300px');
  assert.equal(overlays[1].style.height, '120px');
  assert.equal(overlays[1].querySelectorAll('rect').length, 2, 'rect renders halo + core rects');
  assert.equal(overlays[1].querySelectorAll('path').length, 2, 'pen renders halo + core paths');
});

test('history: history.html overrides live zoom-in cursor to auto on .history-turn-body figures', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', '..', 'web', 'history.html'), 'utf8');
  const styleCss = fs.readFileSync(path.join(__dirname, '..', '..', 'web', 'style.css'), 'utf8');
  const historyJs = fs.readFileSync(path.join(__dirname, '..', '..', 'web', 'history.js'), 'utf8');

  const stylesheetIdx = html.indexOf('href="/style.css"');
  const styleMatch = /<style>([\s\S]*?)<\/style>/i.exec(html);
  assert.ok(stylesheetIdx >= 0, 'history.html must link /style.css');
  assert.ok(styleMatch, 'history.html must define inline <style>');
  assert.ok(
    styleMatch.index > stylesheetIdx,
    'history.html inline <style> must appear after /style.css to override figure cursor',
  );

  assert.match(
    historyJs,
    /className\s*=\s*['"][^'"]*\bbody-content\b[^'"]*\bhistory-turn-body\b[^'"]*['"]/,
    'history.js must attach .history-turn-body to turn body containers',
  );
  assert.equal(
    styleCss.includes('history-turn-body'),
    false,
    'style.css must stay scoped to live view without history-specific overrides',
  );

  const inlineCss = styleMatch[1].replace(/\/\*[\s\S]*?\*\//g, '');
  const rules = Array.from(inlineCss.matchAll(/([^{}@]+)\{([^{}]*)\}/g), (m) => ({
    selectors: m[1].split(',').map((s) => s.trim()).filter(Boolean),
    body: m[2],
  }));
  const cursorRule = rules.find(
    (r) =>
      r.selectors.includes('.history-turn-body img[src]') &&
      r.selectors.includes('.history-turn-body svg:not(svg svg)') &&
      /cursor:\s*auto\b/.test(r.body),
  );
  assert.ok(
    cursorRule,
    'history.html must override cursor to auto on .history-turn-body img[src] and .history-turn-body svg:not(svg svg)',
  );
});

test('history: index.html includes a header link to /sessions labeled 履歴', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', '..', 'web', 'index.html'), 'utf8');
  const { TabsNode, doc, parseHtmlToNode } = createTabsDom();
  const root = new TabsNode(1, 'ROOT');
  parseHtmlToNode(html, root, doc);

  const actions = root.querySelector('.header-actions');
  assert.ok(actions, '.header-actions should exist in index.html');

  const historyLink = actions.querySelector('a[href="/sessions"]');
  assert.ok(historyLink, '.header-actions must contain <a href="/sessions">');
  assert.equal(historyLink.classList.contains('history-link-btn'), true);
  assert.equal(historyLink.getAttribute('target'), '_blank');
  assert.equal(historyLink.getAttribute('rel'), 'noopener');
  assert.equal(historyLink.textContent.trim(), '履歴');

  const themeIdx = actions.children.findIndex((el) => el.id === 'theme-toggle-btn');
  const historyIdx = actions.children.indexOf(historyLink);
  const closeIdx = actions.children.findIndex((el) => el.id === 'close-session-btn');
  assert.ok(themeIdx >= 0 && closeIdx >= 0);
  assert.ok(themeIdx < historyIdx && historyIdx < closeIdx, 'history link should sit between theme and close buttons');
});

test('history: style.css styles .history-link-btn to match .close-session-btn', () => {
  const ruleBody = declarations(stylesheet(), '.history-link-btn');
  assert.match(ruleBody, /(?:^|[;\s])height:\s*36px\b/);
  assert.match(ruleBody, /(?:^|[;\s])border-radius:\s*8px\b/);
  assert.match(ruleBody, /(?:^|[;\s])background-color:\s*var\(\s*--bg-subtle\s*\)/);
  assert.match(ruleBody, /(?:^|[;\s])text-decoration:\s*none\b/);
});

test('history: back links share the header button style with .history-link-btn', () => {
  const css = stylesheet();
  const ruleBody = declarations(css, '.history-back-link');
  assert.match(ruleBody, /(?:^|[;\s])height:\s*36px\b/);
  assert.match(ruleBody, /(?:^|[;\s])border-radius:\s*8px\b/);
  assert.match(ruleBody, /(?:^|[;\s])background-color:\s*var\(\s*--bg-subtle\s*\)/);
  assert.match(ruleBody, /(?:^|[;\s])border:\s*1px\s+solid\s+var\(\s*--border-medium\s*\)/);
  assert.match(ruleBody, /(?:^|[;\s])text-decoration:\s*none\b/);

  const hoverBody = declarations(css, '.history-back-link:hover');
  assert.match(hoverBody, /(?:^|[;\s])border-color:\s*var\(\s*--border-focus\s*\)/);
  assert.match(hoverBody, /(?:^|[;\s])color:\s*var\(\s*--primary-accent-text\s*\)/);
  assert.doesNotMatch(hoverBody, /text-decoration:\s*underline\b/);
});

test('history: history.html includes a hidden #history-live-link to / in .header-actions styled with .history-back-link', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', '..', 'web', 'history.html'), 'utf8');
  const { TabsNode, doc, parseHtmlToNode } = createTabsDom();
  const root = new TabsNode(1, 'ROOT');
  parseHtmlToNode(html, root, doc);

  const actions = root.querySelector('.header-actions');
  assert.ok(actions, '.header-actions should exist in history.html');

  const liveLink = actions.querySelector('#history-live-link');
  assert.ok(liveLink, '.header-actions must contain #history-live-link');
  assert.equal((liveLink.tagName || '').toLowerCase(), 'a');
  assert.equal(liveLink.getAttribute('href'), '/');
  assert.equal(liveLink.classList.contains('history-back-link'), true);
  assert.equal(liveLink.classList.contains('hidden'), true, '#history-live-link must be hidden initially');
  assert.ok(liveLink.textContent.includes('ライブ画面へ戻る'));
});

test('history: #history-live-link is shown only when live server probe succeeds and stays hidden on serve-history or errors', async () => {
  const listPayload = {
    sessions: [
      {
        record_id: 'rec-1',
        session_id: 'sid-1',
        title: '保存済み対話',
        status: 'closed',
        close_reason: 'user_ended',
        updated_at: 1700000000000,
        turn_count: 1,
      },
    ],
  };

  // 1) Live server: HEAD / returns 200 OK -> link becomes visible
  const liveProbes = [];
  const liveEnv = createHistoryTestEnv({
    pathname: '/sessions',
    fetchImpl: async (url, init) => {
      if (url === '/') {
        liveProbes.push(init);
        return { ok: true, status: 200 };
      }
      return { ok: true, status: 200, json: async () => listPayload };
    },
  });
  assert.equal(liveEnv.byId.get('history-live-link').classList.contains('hidden'), true);
  await liveEnv.app.init();
  assert.equal(liveProbes.length, 1);
  assert.equal(liveProbes[0].method, 'HEAD');
  assert.equal(liveEnv.byId.get('history-live-link').classList.contains('hidden'), false);

  // 2) serve-history: HEAD / returns 404 Not Found -> link remains hidden
  const historyOnlyEnv = createHistoryTestEnv({
    pathname: '/sessions',
    fetchImpl: async (url) => {
      if (url === '/') {
        return { ok: false, status: 404 };
      }
      return { ok: true, status: 200, json: async () => listPayload };
    },
  });
  await historyOnlyEnv.app.init();
  assert.equal(historyOnlyEnv.byId.get('history-live-link').classList.contains('hidden'), true);

  // 3) Probe rejection (network failure) -> fail closed, link stays hidden, list still renders
  const errorProbeEnv = createHistoryTestEnv({
    pathname: '/sessions',
    fetchImpl: async (url) => {
      if (url === '/') {
        throw new Error('network error');
      }
      return { ok: true, status: 200, json: async () => listPayload };
    },
  });
  await errorProbeEnv.app.init();
  assert.equal(errorProbeEnv.byId.get('history-live-link').classList.contains('hidden'), true);
  assert.equal(errorProbeEnv.byId.get('history-content').querySelectorAll('.history-session-link').length, 1);
});

function liveHistoryEnv(fetchImpl) {
  const ctx = createMockEnv(fetchImpl);
  for (const id of ['turn-open', 'turn-dialog', 'turn-prev', 'turn-position', 'turn-next',
    'turn-latest', 'turn-message', 'history-content']) {
    ctx.byId.set(id, new MockNode(1, 'DIV'));
  }
  const get = id => ctx.byId.get(id);
  const dialog = get('turn-dialog');
  dialog.showModal = () => { dialog.open = true; };
  dialog.close = () => { dialog.open = false; dialog.emit('close'); };
  ctx.env.window.rikaitoHistory = historyModule;
  const app = appModule.createApp(ctx.env);
  const source = app.init();
  const present = (turn_id, record_id = 'original', session_id = 'resumed') =>
    source.emit('state', { session_id, record_id, turn_id, status: 'awaiting_input',
      screen: { title: 'live', questions: [{ id: 'q', text: 'Q' }] } });
  const click = async id => {
    get(id).emit('click');
    await new Promise(resolve => setImmediate(resolve));
  };
  return { ...ctx, app, get, source, dialog, present, click };
}

test('live history: browse a resumed record without submitting or losing the current draft', async () => {
  const requests = [];
  const turns = [
    { turn_id: 1, screen: null },
    { turn_id: 2, screen: { title: '比較' }, threads: [{ messages: ['質問です'] }],
      response: { note: '案B' } },
    { turn_id: 3, screen: { title: '第三案' } },
  ];
  const { get, dialog, present, click, emitWindow, app, source } = liveHistoryEnv(async url => {
    requests.push(url);
    return { ok: true, json: async () => ({ record_id: 'original', session_id: 'resumed', turns }) };
  });
  present(3);
  get('note-input').value = '下書き';
  const input = get('questions-container').querySelector('.question-input');
  input.value = '途中';
  await click('turn-open');
  assert.equal(dialog.open, true);
  assert.equal(get('turn-position').textContent, '2 / 3');
  assert.match(get('history-content').textContent, /比較.*質問です.*案B/);
  for (const mod of ['ctrlKey', 'metaKey']) {
    emitWindow('keydown', { key: 'Enter', [mod]: true, preventDefault() {} });
  }
  await app.submitResponse();
  assert.deepEqual(requests, ['/api/sessions/original']);
  await click('turn-prev');
  assert.match(get('history-content').textContent, /未表示・中断/);
  assert.equal(get('turn-prev').disabled, true);
  await click('turn-next');
  present(3);
  await click('turn-next');
  assert.equal(dialog.open, false);
  assert.equal(get('note-input').value, '下書き');
  assert.equal(get('questions-container').querySelector('.question-input').value, '途中');
  await click('turn-open');
  turns.push({ turn_id: 4, screen: { title: '第四案' } });
  present(4);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(source.closed, false);
  assert.equal(get('turn-position').textContent, '2 / 4');
  assert.match(get('history-content').textContent, /比較/);
  await click('turn-next');
  assert.match(get('history-content').textContent, /第三案/);
  await click('turn-latest');
  assert.equal(dialog.open, false);
  assert.equal(get('note-input').value, '');
});

test('live history: disabled storage, no earlier turn, failed fetch and session switch', async () => {
  let calls = 0;
  let resolve;
  const { get, dialog, present, click } = liveHistoryEnv(async () => {
    calls++;
    if (calls === 1) throw new Error('offline');
    if (calls === 2) return { ok: true, json: async () => ({ record_id: 'original', session_id: 'resumed', turns: [] }) };
    return new Promise(done => { resolve = done; });
  });
  present(1, null);
  assert.equal(get('turn-open').hidden, true);
  present(1);
  assert.equal(get('turn-open').hidden, true);
  present(2);
  for (let i = 0; i < 2; i++) {
    await click('turn-open');
    assert.ok(get('turn-message').textContent);
    await click('turn-latest');
    assert.equal(get('note-input').disabled, false);
  }
  await click('turn-open');
  present(1, 'new', 'next-session');
  resolve({ ok: true, json: async () => ({ record_id: 'original', session_id: 'resumed',
    turns: [{ turn_id: 1, screen: { title: 'old' } }] }) });
  await new Promise(done => setImmediate(done));
  assert.equal(dialog.open, false);
  assert.equal(get('history-content').textContent, '');
});

test('history: only attached replies link to the record and turn, never the local path', async () => {
  const { app, byId } = createHistoryTestEnv();
  await app.renderSessionDetail({ record_id: 'original', session_id: 'resumed', turns: [
    { turn_id: 1, screen: null, response: {} },
    { turn_id: 3, screen: null, response: { image_path: '/private/reply-3.png' } },
  ] });
  const content = byId.get('history-content');
  const images = content.querySelectorAll('img');
  assert.equal(images.length, 1);
  assert.equal(images[0].src, '/api/sessions/original/turns/3/image');
  images[0].emit('error');
  assert.match(content.textContent, /添付画像を読み込めません/);
  assert.equal(content.querySelectorAll('img').length, 0);
});

test('history: page drawings from both comments and submitted responses cover the turn body', async () => {
  const { app, byId } = createHistoryTestEnv();
  const line = { kind: 'line', from: [0, 0], to: [1, 1] };
  await app.renderSessionDetail({ turns: [{
    turn_id: 1, screen: { body_html: '<p>本文</p>' },
    threads: [{ page_drawing: { shapes: [line] } }],
    response: { page_drawing: { shapes: [{ ...line, to: [0, 1] }] } },
  }] });
  const overlay = byId.get('history-content').querySelector('.draw-overlay');
  assert.ok(overlay);
  assert.equal(overlay.querySelectorAll('.draw-shape-core').length, 2);
});

test('live history: next waits at the old boundary while a new turn loads', async () => {
  let calls = 0;
  let finish;
  const { present, click, get, dialog } = liveHistoryEnv(async () => {
    const turns = [1, 2, 3].map(turn_id => ({ turn_id, screen: null }));
    const detail = { record_id: 'original', session_id: 'resumed', turns };
    if (++calls === 1) {
      return { ok: true, json: async () => detail };
    }
    return new Promise(resolve => {
      finish = () => resolve({ ok: true, json: async () => detail });
    });
  });
  present(3);
  await click('turn-open');
  present(4);
  assert.equal(get('turn-next').disabled, true);
  assert.equal(get('turn-latest').disabled, false);
  finish();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(get('turn-next').disabled, false);
  await click('turn-next');
  assert.equal(dialog.open, true);
  assert.equal(get('turn-position').textContent, '3 / 4');
});
