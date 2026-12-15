'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const appModule = require('../../web/app.js');
const sanitizeModule = require('../../web/sanitize.js');
const { MockNode, createMockEnv } = require('./helpers/dom');

test('section update retains surrounding panels and reading position and exports the full turn', async t => {
  const { env, byId } = createMockEnv();
  const saved = [], scroll = [];
  env.window.scrollTo = p => scroll.push(p);
  env.window.scrollBy = (_, y) => scroll.push(y);
  env.window.rikaitoExport = { download: screen => saved.push(screen) };
  env.window.rikaitoSanitize = sanitizeModule;
  const previous = globalThis.DOMParser;
  t.after(() => { globalThis.DOMParser = previous; });
  globalThis.DOMParser = class {
    parseFromString(html) { return { body: { childNodes: [new MockNode(3, null, html)] } }; }
  };
  const app = appModule.createApp(env);
  app.init();
  const screen = html => ({ title: 'Test', sections: ['first', html, 'last'].map((html, i) => ({ id: String(i), html })), questions: [] });
  const state = { session_id: 's', status: 'awaiting_input', turn_id: 1, screen: screen('short') };
  app.updateUI(state);
  const body = byId.get('body-content');
  assert.equal(body.textContent, 'firstshortlast');
  const [first, middle, last] = body.childNodes;
  first.dataset.activeTab = '2';
  middle.getBoundingClientRect = () => ({ bottom: -10 });
  last.getBoundingClientRect = () => ({ top: body.textContent.includes('short') ? 10 : 110 });
  const next = { ...state, turn_id: 2, updated_from: 1, screen: screen('longer') };
  byId.get('note-input').value = 'disconnected draft';
  byId.get('note-input').emit('input');
  scroll.length = 0;
  app.updateUI(next);
  assert.equal(body.textContent, 'firstlongerlast');
  assert.equal(byId.get('note-input').value, 'disconnected draft');
  assert.equal(body.childNodes[0].dataset.activeTab, '2');
  assert.equal(body.childNodes[2], last);
  assert.deepEqual(scroll, [100]);
  await byId.get('export-btn').onclick();
  assert.deepEqual(saved, [next.screen]);
  const fresh = createMockEnv();
  fresh.env.window.rikaitoSanitize = sanitizeModule;
  const reconnected = appModule.createApp(fresh.env);
  reconnected.init();
  reconnected.updateUI(next);
  assert.equal(fresh.byId.get('body-content').textContent, 'firstlongerlast');

  const doc = fresh.env.document;
  doc.head = doc.createElement('head');
  doc.body = doc.createElement('body');
  await require('../../web/export.js').buildDocument(doc, saved[0], 'dark', '', {
    rikaitoSanitize: sanitizeModule,
    rikaitoCharts: { renderNew() {} },
    rikaitoCode: { renderNew() {} },
    rikaitoTable: { renderSparklines() {} },
    rikaitoMermaid: { async renderQueued() {} },
  });
  assert.equal(doc.body.textContent, 'Testfirstlongerlast');
  byId.get('note-input').value = 'draft';
  app.updateUI(next);
  assert.equal(byId.get('note-input').value, 'draft');
  byId.get('note-input').emit('input');
  scroll.length = 0;
  app.updateUI({ ...next, updated_from: 2, turn_id: 3, status: 'submitted',
    screen: screen('final'), response: { answers: [], note: 'other tab' } });
  assert.equal(body.childNodes[2], last);
  assert.equal(first.dataset.activeTab, '2');
  assert.ok(!scroll.some(p => p.top === 0));
  assert.equal(byId.get('note-input').value, 'other tab');
  assert.match(byId.get('previous-drafts').textContent, /draft/);
});

for (const [kind, body] of Object.entries({
  plain: { body_html: '<p>text</p>' },
  sectioned: { sections: [{ id: 'a', html: 'text' }] },
})) {
  test(kind + ' screen asks before dropping an unsent comment on submission', async () => {
    let sent = 0;
    const { env } = createMockEnv(async () => { sent++; return { ok: true }; });
    env.window.sessionStorage = env.storage;
    env.storage.setItem('rikaito.draft', JSON.stringify({
      session_id: 's', turn_id: 1, comments: [['quote', '未送信']],
    }));
    env.window.rikaitoSanitize = { sanitizeBodyHtml: () => env.document.createDocumentFragment() };
    const app = appModule.createApp(env);
    app.init();
    app.updateUI({ session_id: 's', turn_id: 1, status: 'awaiting_input',
      screen: { ...body, questions: [] } });
    env.window.confirm = () => false;
    await app.submitResponse();
    assert.equal(sent, 0);
    assert.match(env.storage.getItem('rikaito.draft'), /未送信/);
    env.window.confirm = () => true;
    await app.submitResponse();
    assert.equal(sent, 1);
  });

  for (const order of ['other tab', '409 first', 'SSE first', 'own SSE first']) {
    test(kind + ' protects the local draft on submission: ' + order, async () => {
      let finish;
      const { env, byId } = createMockEnv(() => new Promise(resolve => { finish = resolve; }));
      env.window.rikaitoSanitize = { sanitizeBodyHtml: () => env.document.createDocumentFragment() };
      const app = appModule.createApp(env);
      app.init();
      const state = { session_id: 's', turn_id: 1, status: 'awaiting_input', screen: { ...body, questions: [] } };
      app.updateUI(state);
      const note = byId.get('note-input');
      note.value = 'local';
      note.emit('input');
      const own = order === 'own SSE first';
      const pending = order === 'other tab' ? null : app.submitResponse();
      const result = { ok: own, status: own ? 200 : 409 };
      if (order === '409 first') {
        finish(result);
        await pending;
      }
      const response = { answers: [], note: own ? 'local' : 'winner' };
      app.updateUI({ ...state, status: 'submitted', response });
      if (pending && order !== '409 first') {
        finish(result);
        await pending;
      }
      app.updateUI({ ...state, status: 'submitted', response });
      assert.equal(note.value, response.note);
      const drafts = byId.get('previous-drafts');
      assert.equal(drafts.childNodes.length, own ? 0 : 1);
      if (!own) assert.match(drafts.textContent, /local/);
    });
  }
}

test('empty comments do not create a recovered draft', () => {
  const { env, byId } = createMockEnv();
  env.window.sessionStorage = env.storage;
  env.storage.setItem('rikaito.draft', JSON.stringify({
    session_id: 's', turn_id: 1, comments: [['quote', '']],
  }));
  const app = appModule.createApp(env);
  app.init();
  const state = { session_id: 's', turn_id: 1, screen: { questions: [] } };
  app.updateUI({ ...state, status: 'awaiting_input' });
  app.updateUI({ ...state, status: 'submitted', response: { answers: [], note: 'winner' } });
  assert.equal(byId.get('previous-drafts').childNodes.length, 0);
});

for (const edit of ['', 'new input']) {
  test('conflict after reconnect to updated section preserves ' + (edit || 'old input'), async () => {
    let finish;
    const { env, byId } = createMockEnv(() => new Promise(resolve => { finish = resolve; }));
    env.window.rikaitoSanitize = { sanitizeBodyHtml: () => env.document.createDocumentFragment() };
    const app = appModule.createApp(env);
    app.init();
    const state = { session_id: 's', turn_id: 1, status: 'awaiting_input',
      screen: { sections: [{ id: 'a', html: 'text' }], questions: [] } };
    app.updateUI(state);
    const note = byId.get('note-input');
    note.value = 'old input';
    note.emit('input');
    const pending = app.submitResponse();
    app.updateUI({ ...state, turn_id: 2, updated_from: 1 });
    if (edit) {
      note.value = edit;
      note.emit('input');
    }
    finish({ ok: false, status: 409 });
    await pending;
    assert.equal(note.value, edit || 'old input');
    assert.match(byId.get('previous-drafts').textContent, /old input/);
  });
}
