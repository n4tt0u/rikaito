'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const appModule = require('../../web/app.js');
const { declarations, stylesheet } = require('./helpers/styles');
const { createDrawApi } = require('./helpers/drawing');
const { createMockEnv } = require('./helpers/dom');

test('exports only active helpers without removed saved-response helpers', () => {
  assert.equal('formatSavedResponseForCopy' in appModule, false);
});

test('HTML export tracks the displayed turn, including a retained closed screen', async () => {
  const { env, byId } = createMockEnv();
  const saved = [];
  env.window.rikaitoExport = { download: (screen, theme) => saved.push([screen, theme]) };
  env.window.rikaitoSanitize = { sanitizeBodyHtml(text, doc) {
    const fragment = doc.createDocumentFragment();
    fragment.appendChild(doc.createTextNode(text));
    return fragment;
  } };
  const app = appModule.createApp(env);
  app.init();
  const button = byId.get('export-btn');
  app.updateUI({ status: 'idle', turn_id: 0 });
  assert.ok(button.classList.contains('hidden'));
  const screen = { title: '説明', body_html: '本文', questions: [{ id: 'a', text: '質問' }] };
  app.updateUI({ status: 'awaiting_input', turn_id: 1, screen });
  assert.ok(!button.classList.contains('hidden'));
  await button.onclick();
  const questionsOnly = { title: '質問のみ', questions: screen.questions };
  for (const status of ['awaiting_input', 'submitted']) {
    app.updateUI({ status, turn_id: 2, screen: questionsOnly });
    assert.ok(button.classList.contains('hidden'));
    assert.equal(byId.get('questions-container').querySelector('.question-title').textContent, '質問');
  }
  const next = { title: '次の画面', body_html: '次の本文', questions: [] };
  app.updateUI({ status: 'submitted', turn_id: 3, screen: next });
  app.updateUI({ status: 'closed', turn_id: 3, screen: null });
  assert.ok(!button.classList.contains('hidden'));
  byId.get('theme-toggle-btn').emit('click');
  await button.onclick();
  assert.deepEqual(saved, [[screen, 'dark'], [next, 'light']]);
});

test('HTML export keeps the title and sanitized body without questions or choices', async () => {
  const { buildDocument, filename } = require('../../web/export.js');
  const { env } = createMockEnv();
  const doc = env.document;
  doc.head = doc.createElement('head');
  doc.body = doc.createElement('body');
  const calls = [];
  const screen = {
    body_html: '<script>unsafe</script><p>説明</p>',
    questions: [{ text: '<質問>', options: ['A', 'B'] }],
    note: 'private',
  };
  await buildDocument(doc, screen, 'light', 'p { color: blue; }', {
    rikaitoSanitize: { sanitizeBodyHtml(html) {
      assert.equal(html, screen.body_html);
      return doc.createTextNode('説明');
    } },
    rikaitoCharts: { renderNew: () => calls.push('chart') },
    rikaitoCode: { renderNew: () => calls.push('code') },
    rikaitoTable: { renderSparklines: () => calls.push('sparklines') },
    rikaitoMermaid: { renderQueued: async (root, options) => {
      assert.deepEqual(options, { snapshotTheme: true });
      await Promise.resolve();
      root.appendChild(doc.createTextNode('図'));
    } },
  });
  assert.equal(doc.documentElement.getAttribute('data-theme'), 'light');
  assert.match(doc.head.textContent, /color: blue/);
  assert.equal(doc.body.textContent, 'rikaito説明図');
  assert.equal(doc.body.querySelector('.question-card'), null);
  assert.deepEqual(calls, ['chart', 'code', 'sparklines']);
  assert.equal(filename(' 案A/B:比較? '), '案A_B_比較_.html');
  assert.equal(filename('  '), 'rikaito.html');
});

test('late POST completion from turn 1 does not disable turn 2 UI', async () => {
  let resolvePost;
  const postPromise = new Promise((resolve) => {
    resolvePost = resolve;
  });

  const { env, byId, getEventSource } = createMockEnv(() => postPromise);
  const app = appModule.createApp(env);
  app.init();

  const es = getEventSource();
  es.emit('state', {
    status: 'awaiting_input',
    turn_id: 1,
    screen: {
      title: 'Turn 1',
      body_html: null,
      questions: [{ id: 'q1', text: 'Question 1' }],
    },
  });

  const submitPromise = app.submitResponse();
  assert.equal(byId.get('submit-btn').disabled, true);

  // Turn 2 arrives over SSE before Turn 1's HTTP POST resolves
  es.emit('state', {
    status: 'awaiting_input',
    turn_id: 2,
    screen: {
      title: 'Turn 2',
      body_html: null,
      questions: [{ id: 'q2', text: 'Question 2' }],
    },
  });
  assert.equal(byId.get('submit-btn').disabled, false);
  assert.equal(byId.get('screen-title').textContent, 'Turn 2');

  // Now Turn 1's POST finally resolves
  resolvePost({ ok: true, status: 200 });
  await submitPromise;

  // Turn 2 must remain active and submittable
  assert.equal(app.getState().currentTurnId, 2);
  assert.equal(app.getState().currentStatus, 'awaiting_input');
  assert.equal(byId.get('submit-btn').disabled, false);
  assert.equal(byId.get('response-form').classList.contains('hidden'), false);
  assert.equal(byId.get('status-badge').classList.contains('badge-awaiting'), true);
});

test('stale snapshots never regress turn or erase in-progress draft', () => {
  const { env, byId, getEventSource } = createMockEnv();
  const app = appModule.createApp(env);
  app.init();

  const es = getEventSource();
  es.emit('state', {
    status: 'awaiting_input',
    turn_id: 2,
    screen: {
      title: 'Turn 2',
      body_html: null,
      questions: [{ id: 'q1', text: 'Pick' }],
    },
  });

  // User starts typing draft
  const input = byId.get('questions-container').querySelector('.question-input');
  input.value = 'My draft';
  byId.get('note-input').value = 'My note';

  // Stale turn 1 snapshot arrives -> must be ignored
  es.emit('state', {
    status: 'awaiting_input',
    turn_id: 1,
    screen: {
      title: 'Stale Turn 1',
      body_html: null,
      questions: [{ id: 'old', text: 'Old' }],
    },
  });
  assert.equal(app.getState().currentTurnId, 2);
  assert.equal(byId.get('screen-title').textContent, 'Turn 2');
  assert.equal(byId.get('questions-container').querySelector('.question-input').value, 'My draft');

  // Same turn 2 awaiting_input arrives again (e.g. SSE reconnect) -> draft preserved
  es.emit('state', {
    status: 'awaiting_input',
    turn_id: 2,
    screen: {
      title: 'Turn 2',
      body_html: null,
      questions: [{ id: 'q1', text: 'Pick' }],
    },
  });
  assert.equal(byId.get('questions-container').querySelector('.question-input').value, 'My draft');
  assert.equal(byId.get('note-input').value, 'My note');
});

for (const sseFirst of [true, false]) {
  test(`accepted response replaces drafts across tabs and reload (SSE first: ${sseFirst})`, async () => {
    const turn = {
      session_id: 's', turn_id: 1, status: 'awaiting_input',
      screen: { title: 'Review', questions: [{ id: 'q', text: 'OK?', options: ['承認', '却下'] }] },
    };
    const submitted = {
      ...turn, status: 'submitted',
      response: { answers: [{ id: 'q', answer: '承認' }], note: '確定' },
    };
    function tab(fetch) {
      const { env, byId, getEventSource } = createMockEnv(fetch);
      const app = appModule.createApp(env);
      app.init();
      const questions = byId.get('questions-container');
      return {
        app, emit: state => getEventSource().emit('state', state),
        input: () => questions.querySelector('.question-input'),
        option: () => questions.querySelector('.option-btn'),
        note: byId.get('note-input'),
      };
    }
    let resolve;
    const sender = tab(() => new Promise(done => { resolve = done; }));
    const other = tab();
    sender.emit(turn);
    other.emit(turn);
    sender.input().value = ' 承認 ';
    sender.note.value = ' 確定 ';
    other.input().value = '却下';
    other.note.value = '未送信';
    other.emit(turn);
    assert.equal(other.input().value, '却下');
    const pending = sender.app.submitResponse();
    if (sseFirst) sender.emit(submitted);
    resolve({ ok: true });
    await pending;
    assert.equal(sender.input().value, '承認');
    if (!sseFirst) sender.emit(submitted);
    const reload = tab();
    other.emit(submitted);
    reload.emit(submitted);
    for (const t of [sender, other, reload]) {
      assert.equal(t.input().value, '承認');
      assert.equal(t.option().classList.contains('active'), true);
      assert.equal(t.note.value, '確定');
      assert.equal(t.input().disabled, true);
      assert.equal(t.note.disabled, true);
    }
    other.emit({ ...turn, turn_id: 2 });
    other.input().value = '次の回答';
    other.emit(submitted);
    assert.equal(other.input().value, '次の回答');
    assert.equal(other.input().disabled, false);
  });
}

test('reconnected wait handoff and explicit progress stay on the submitted turn', () => {
  const { env, byId, getEventSource } = createMockEnv();
  const app = appModule.createApp(env);
  app.init();
  const emit = state => getEventSource().emit('state', state);
  const screen = { title: 'T', questions: [] };
  const delivered = { session_id: 's', turn_id: 1, screen, status: 'submitted',
    answer_delivered: true, progress: '<b>確認中</b>' };
  emit(delivered);
  const progress = byId.get('ai-progress');
  assert.equal(byId.get('status-badge').querySelector('.badge-text').textContent, 'wait に引き渡し済み');
  assert.equal(progress.textContent, 'AI の進捗　<b>確認中</b>');
  assert.equal(progress.classList.contains('hidden'), false);
  emit({ session_id: 's', turn_id: 2, screen, status: 'awaiting_input' });
  emit(delivered);
  assert.equal(progress.textContent, '');
  assert.equal(progress.classList.contains('hidden'), true);
  assert.equal(byId.get('status-badge').querySelector('.badge-text').textContent, '入力待ち');
});

test('submitted status preserves body, shows the submitted badge without send controls, and matches reload', async () => {
  const screen = { title: 'Turn 1', body_html: null, questions: [{ id: 'q1', text: 'Q1' }] };

  const { env: envSubmit, byId: byIdSubmit, getEventSource: getEsSubmit } = createMockEnv(
    async () => ({ ok: true, status: 200, json: async () => ({ ok: true }) })
  );
  const appSubmit = appModule.createApp(envSubmit);
  appSubmit.init();
  getEsSubmit().emit('state', {
    status: 'awaiting_input',
    turn_id: 1,
    screen,
  });
  // Simulate rendered body content already visible
  byIdSubmit.get('body-section').classList.remove('hidden');
  byIdSubmit.get('body-content').textContent = 'Important explanation';
  byIdSubmit.get('questions-container').querySelector('.question-input').value = 'My answer';
  const pending = appSubmit.submitResponse();
  assert.equal(byIdSubmit.get('status-badge').querySelector('.badge-text').textContent, '送信中');
  await pending;

  // Body, title, and disabled form must stay visible after submit; status shown in header badge
  assert.equal(appSubmit.getState().currentStatus, 'submitted');
  assert.equal(byIdSubmit.get('screen-title').textContent, 'Turn 1');
  assert.equal(byIdSubmit.get('status-badge').classList.contains('badge-submitted'), true);
  assert.equal(byIdSubmit.get('status-badge').querySelector('.badge-text').textContent, 'サーバー受理済み');
  assert.equal(byIdSubmit.get('body-section').classList.contains('hidden'), false);
  assert.equal(byIdSubmit.get('body-content').textContent, 'Important explanation');
  assert.equal(byIdSubmit.get('response-form').classList.contains('hidden'), false);
  assert.equal(byIdSubmit.get('submit-btn').disabled, true);
  assert.equal(byIdSubmit.get('submit-actions').classList.contains('hidden'), true);
  assert.equal(byIdSubmit.get('questions-container').querySelector('.question-input').value, 'My answer');
  assert.equal(byIdSubmit.get('questions-container').querySelector('.question-input').disabled, true);

  // Stale awaiting_input for the same turn must not regress submitted
  getEsSubmit().emit('state', {
    status: 'awaiting_input',
    turn_id: 1,
    screen,
  });
  assert.equal(appSubmit.getState().currentStatus, 'submitted');

  const { env: envReload, byId: byIdReload, getEventSource: getEsReload } = createMockEnv();
  const appReload = appModule.createApp(envReload);
  appReload.init();
  getEsReload().emit('state', {
    status: 'submitted',
    turn_id: 1,
    screen,
  });

  for (const id of ['screen-title', 'response-form']) {
    assert.equal(
      byIdSubmit.get(id).classList.contains('hidden'),
      byIdReload.get(id).classList.contains('hidden'),
      `hidden state mismatch for #${id}`
    );
  }
  assert.equal(byIdReload.get('status-badge').classList.contains('badge-submitted'), true);
  assert.equal(byIdReload.get('status-badge').querySelector('.badge-text').textContent, 'サーバー受理済み');
  assert.equal(byIdSubmit.get('screen-title').textContent, byIdReload.get('screen-title').textContent);
  assert.equal(
    byIdSubmit.get('questions-container').childNodes.length,
    byIdReload.get('questions-container').childNodes.length
  );
  assert.equal(byIdReload.get('submit-btn').disabled, true);
  assert.equal(byIdReload.get('submit-actions').classList.contains('hidden'), true);
});

test('delayed 409 error body read does not show stale error on newer turn', async () => {
  let resolveErrJson;
  const errJsonPromise = new Promise((resolve) => {
    resolveErrJson = resolve;
  });

  const { env, byId, getEventSource } = createMockEnv(async () => ({
    ok: false,
    status: 409,
    json: () => errJsonPromise,
  }));
  const app = appModule.createApp(env);
  app.init();

  const es = getEventSource();
  es.emit('state', {
    status: 'awaiting_input',
    turn_id: 1,
    screen: { title: 'Turn 1', body_html: null, questions: [] },
  });

  const submitPromise = app.submitResponse();
  // Wait a microtask so fetch resolves and submitResponse awaits res.json()
  await Promise.resolve();

  // Turn 2 arrives over SSE while Turn 1's 409 JSON body is still pending
  es.emit('state', {
    status: 'awaiting_input',
    turn_id: 2,
    screen: { title: 'Turn 2', body_html: null, questions: [] },
  });

  resolveErrJson({ error: 'stale turn 1 conflict' });
  await submitPromise;

  assert.equal(byId.get('error-message').classList.contains('hidden'), true);
  assert.equal(byId.get('error-text').textContent, '');
});

test('submit preserves __proto__ and U+FEFF question IDs in outgoing JSON', async () => {
  let sentBody = null;
  const { env, byId, getEventSource } = createMockEnv(async (_url, init) => {
    sentBody = init.body;
    return { ok: true, status: 200 };
  });
  const app = appModule.createApp(env);
  app.init();

  getEventSource().emit('state', {
    status: 'awaiting_input',
    turn_id: 1,
    screen: {
      title: 'Edge IDs',
      body_html: null,
      questions: [
        { id: '__proto__', text: 'Proto key' },
        { id: '\uFEFF', text: 'BOM key' },
      ],
    },
  });

  const inputs = byId.get('questions-container').querySelectorAll('.question-input');
  assert.equal(inputs.length, 2);
  inputs[0].value = 'safe-value';
  inputs[1].value = 'bom-value';

  await app.submitResponse();

  const parsed = JSON.parse(sentBody);
  assert.equal(Object.prototype.hasOwnProperty.call(parsed.answers, '__proto__'), true);
  assert.equal(parsed.answers['__proto__'], 'safe-value');
  assert.equal(parsed.answers['\uFEFF'], 'bom-value');
});

test('theme: a blocked localStorage getter still allows a page-local toggle', () => {
  const { env, byId, documentElement } = createMockEnv();
  delete env.storage;
  Object.defineProperty(env.window, 'localStorage', { get() { throw new Error('blocked'); } });
  const app = appModule.createApp(env);
  app.init();
  const button = byId.get('theme-toggle-btn');
  assert.equal(app.getState().currentTheme, 'dark');
  button.emit('click');
  assert.equal(documentElement.getAttribute('data-theme'), 'light');
  assert.equal(button.textContent, '☾');
});

test('theme defaults to Gruvbox dark and toggles/persists light and dark', () => {
  const { env, byId, documentElement, storageMap } = createMockEnv();
  const app = appModule.createApp(env);
  app.init();

  assert.equal(app.getState().currentTheme, 'dark');
  assert.equal(documentElement.getAttribute('data-theme'), null);
  assert.equal(byId.get('theme-toggle-btn').textContent, '☀');

  app.toggleTheme();
  assert.equal(app.getState().currentTheme, 'light');
  assert.equal(documentElement.getAttribute('data-theme'), 'light');
  assert.equal(byId.get('theme-toggle-btn').textContent, '☾');
  assert.equal(storageMap.get('rikaito-theme'), 'light');

  const restored = createMockEnv(undefined, storageMap);
  const app2 = appModule.createApp(restored.env);
  app2.init();
  assert.equal(app2.getState().currentTheme, 'light');
  assert.equal(restored.documentElement.getAttribute('data-theme'), 'light');

  app2.toggleTheme();
  assert.equal(app2.getState().currentTheme, 'dark');
  assert.equal(restored.documentElement.getAttribute('data-theme'), null);
  assert.equal(storageMap.get('rikaito-theme'), 'dark');
});

test('idle state without screen shows idle banner and loading badge', () => {
  const { env, byId, getEventSource } = createMockEnv();
  const app = appModule.createApp(env);
  app.init();

  getEventSource().emit('state', {
    status: 'idle',
    turn_id: 0,
    screen: null,
  });

  assert.equal(app.getState().currentStatus, 'idle');
  assert.equal(byId.get('idle-banner').classList.contains('hidden'), false);
  assert.equal(byId.get('status-badge').classList.contains('badge-loading'), true);
  assert.equal(byId.get('response-form').classList.contains('hidden'), true);
  assert.equal(byId.get('close-session-btn').disabled, true);
});

test('closing while SSE reconnects displays the accepted response including extra answers', async () => {
  const turn = {
    session_id: 's', turn_id: 1, threads: [],
    screen: { title: 'Review', questions: [{ id: 'q', text: 'OK?' }] },
  };
  const response = {
    answers: [{ id: 'q', answer: '承認' }, { id: 'extra', answer: '追加回答' }],
    note: '確定',
  };
  const { env, byId, getEventSource } = createMockEnv(async () => ({
    ok: true, json: async () => ({ ...turn, status: 'closed', response }),
  }));
  const app = appModule.createApp(env);
  app.init();
  getEventSource().emit('state', { ...turn, status: 'awaiting_input' });
  const questions = byId.get('questions-container');
  questions.querySelector('.question-input').value = '却下';
  getEventSource().onerror();
  await app.closeSession();
  assert.equal(app.getState().currentStatus, 'closed');
  assert.equal(byId.get('note-input').value, '確定');
  const inputs = questions.querySelectorAll('.question-input');
  assert.deepEqual(inputs.map(input => input.value), ['承認', '追加回答']);
  assert.ok(inputs.every(input => input.disabled));
});

test('explicit close button calls POST /api/close, preserves content, locks form, and stops SSE', async () => {
  const requests = [];
  const { env, byId, getEventSource } = createMockEnv(async (url, init) => {
    requests.push({ url, init });
    return { ok: true, status: 200, json: async () => ({ status: 'closed', turn_id: 1 }) };
  });
  const app = appModule.createApp(env);
  app.init();

  const es = getEventSource();
  es.emit('state', {
    status: 'awaiting_input',
    turn_id: 1,
    screen: {
      title: 'Architecture Review',
      body_html: null,
      questions: [{ id: 'q1', text: 'Pick one', options: ['A', 'B'] }],
    },
  });
  byId.get('body-section').classList.remove('hidden');
  byId.get('body-content').textContent = 'Detailed diagram';
  byId.get('questions-container').querySelector('.question-input').value = 'draft';

  assert.equal(byId.get('close-session-btn').disabled, false);
  assert.equal(byId.get('close-session-btn').classList.contains('hidden'), false);

  await app.closeSession();

  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, '/api/close');
  assert.equal(requests[0].init.method, 'POST');

  assert.equal(app.getState().currentStatus, 'closed');
  assert.equal(byId.get('closed-banner').classList.contains('hidden'), false);
  assert.equal(byId.get('status-badge').classList.contains('badge-closed'), true);
  assert.equal(byId.get('status-badge').querySelector('.badge-text').textContent, '終了済み');
  assert.equal(byId.get('body-section').classList.contains('hidden'), false);
  assert.equal(byId.get('body-content').textContent, 'Detailed diagram');
  assert.equal(byId.get('response-form').classList.contains('hidden'), false);
  assert.equal(byId.get('questions-container').querySelector('.question-input').disabled, true);
  assert.equal(byId.get('questions-container').querySelector('.option-btn').disabled, true);
  assert.equal(byId.get('note-input').disabled, true);
  assert.equal(byId.get('submit-btn').disabled, true);
  assert.equal(byId.get('submit-actions').classList.contains('hidden'), true);
  assert.equal(byId.get('close-session-btn').disabled, true);
  assert.equal(byId.get('close-session-btn').classList.contains('hidden'), true);
  assert.equal(es.closed, true);
  assert.equal(byId.get('connection-status').classList.contains('status-closed'), true);

  // Subsequent EventSource onerror after shutdown must not revert to reconnecting
  if (typeof es.onerror === 'function') {
    es.onerror();
  }
  assert.equal(byId.get('connection-status').classList.contains('status-closed'), true);
});

test('close button works in submitted state too', async () => {
  const requests = [];
  const { env, byId, getEventSource } = createMockEnv(async (url, init) => {
    requests.push({ url, init });
    return { ok: true, status: 200, json: async () => ({ status: 'closed', turn_id: 2 }) };
  });
  const app = appModule.createApp(env);
  app.init();

  getEventSource().emit('state', {
    status: 'submitted',
    turn_id: 2,
    screen: { title: 'Submitted Turn', body_html: null, questions: [] },
  });

  assert.equal(byId.get('close-session-btn').disabled, false);
  assert.equal(byId.get('close-session-btn').classList.contains('hidden'), false);

  await app.closeSession();
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, '/api/close');
  assert.equal(app.getState().currentStatus, 'closed');
});

test('SSE closed snapshot locks form, preserves content, stops SSE, and prevents regression', () => {
  const { env, byId, getEventSource } = createMockEnv();
  const app = appModule.createApp(env);
  app.init();

  const es = getEventSource();
  const screen = {
    title: 'AI Closed Session',
    body_html: null,
    questions: [{ id: 'q1', text: 'Q1' }],
  };
  es.emit('state', { status: 'awaiting_input', turn_id: 1, screen });
  byId.get('body-section').classList.remove('hidden');
  byId.get('body-content').textContent = 'Keep readable';

  es.emit('state', { status: 'closed', turn_id: 1, screen });

  assert.equal(app.getState().currentStatus, 'closed');
  assert.equal(es.closed, true);
  assert.equal(byId.get('closed-banner').classList.contains('hidden'), false);
  assert.equal(byId.get('body-content').textContent, 'Keep readable');
  assert.equal(byId.get('submit-btn').disabled, true);
  assert.equal(byId.get('submit-actions').classList.contains('hidden'), true);
  assert.equal(byId.get('close-session-btn').classList.contains('hidden'), true);

  // Stale awaiting_input or submitted for same turn must not regress closed
  es.emit('state', { status: 'awaiting_input', turn_id: 1, screen });
  assert.equal(app.getState().currentStatus, 'closed');
  es.emit('state', { status: 'submitted', turn_id: 1, screen });
  assert.equal(app.getState().currentStatus, 'closed');
});

test('pagehide notifies /api/tab-closing via sendBeacon or keepalive fetch unless already closed', () => {
  const { env, beacons, emitWindow, getEventSource } = createMockEnv();
  const app = appModule.createApp(env);
  app.init();

  const sseQuery = getEventSource().url.split('?')[1];
  assert.match(sseQuery, /^client_id=.+/);

  // Closing before receiving a session_id via SSE must NOT send a session-less tab-closing beacon
  emitWindow('pagehide', { persisted: false });
  assert.equal(beacons.length, 0);

  getEventSource().emit('state', {
    session_id: 'sid-1',
    status: 'awaiting_input',
    turn_id: 1,
    screen: { title: 'Active', body_html: null, questions: [] },
  });

  emitWindow('blur', {});
  assert.equal(beacons.length, 0);
  emitWindow('pagehide', { persisted: false });
  assert.equal(beacons.length, 1);
  assert.equal(beacons[0].url, `/api/tab-closing?${sseQuery}&turn_id=1&session_id=sid-1`);

  // Once closed, pagehide does not send another beacon
  getEventSource().emit('state', {
    session_id: 'sid-1',
    status: 'closed',
    turn_id: 1,
    screen: { title: 'Active', body_html: null, questions: [] },
  });
  emitWindow('pagehide', { persisted: false });
  assert.equal(beacons.length, 1);

  // Fallback to keepalive fetch when navigator.sendBeacon is absent
  const fetchCalls = [];
  const fallback = createMockEnv(
    async (url, init) => {
      fetchCalls.push({ url, init });
      return { ok: true, status: 202 };
    },
    new Map(),
    { navigator: {} }
  );
  const app2 = appModule.createApp(fallback.env);
  app2.init();
  fallback.getEventSource().emit('state', {
    session_id: 'sid-2',
    status: 'submitted',
    turn_id: 1,
    screen: { title: 'Submitted', body_html: null, questions: [] },
  });
  const sseQuery2 = fallback.getEventSource().url.split('?')[1];
  assert.match(sseQuery2, /^client_id=.+/);
  fallback.emitWindow('pagehide', { persisted: false });
  assert.equal(fetchCalls.length, 1);
  assert.equal(fetchCalls[0].url, `/api/tab-closing?${sseQuery2}&turn_id=1&session_id=sid-2`);
  assert.equal(fetchCalls[0].init.method, 'POST');
  assert.equal(fetchCalls[0].init.keepalive, true);
  assert.equal(fetchCalls[0].init.headers['X-Rikaito-Request'], '1');
});

test('closeSession uses keepalive POST so pagehide while closing does not drop close signal', async () => {
  let resolveClose;
  const closePromise = new Promise((resolve) => {
    resolveClose = resolve;
  });
  const fetchCalls = [];
  const { env, beacons, emitWindow, getEventSource } = createMockEnv((url, init) => {
    fetchCalls.push({ url, init });
    return closePromise;
  });
  const app = appModule.createApp(env);
  app.init();

  getEventSource().emit('state', {
    session_id: 'sid-close',
    status: 'awaiting_input',
    turn_id: 1,
    screen: { title: 'Closing Quickly', body_html: null, questions: [] },
  });

  const pendingClose = app.closeSession();
  assert.equal(fetchCalls.length, 1);
  assert.equal(fetchCalls[0].url, '/api/close?session_id=sid-close');
  assert.equal(fetchCalls[0].init.method, 'POST');
  assert.equal(fetchCalls[0].init.keepalive, true);
  assert.equal(fetchCalls[0].init.headers['X-Rikaito-Request'], '1');

  // User immediately closes the tab while /api/close is still in flight
  emitWindow('pagehide', { persisted: false });
  assert.equal(beacons.length, 0);

  resolveClose({ ok: true, status: 200, json: async () => ({ status: 'closed', turn_id: 1, session_id: 'sid-close' }) });
  await pendingClose;
  assert.equal(app.getState().currentStatus, 'closed');

  // If /api/close fails while tab stays open, a later pagehide still falls back to /api/tab-closing
  const failing = createMockEnv(async () => {
    throw new Error('temporary network error');
  });
  const app2 = appModule.createApp(failing.env);
  app2.init();
  failing.getEventSource().emit('state', {
    session_id: 'sid-fail',
    status: 'awaiting_input',
    turn_id: 1,
    screen: { title: 'Failed Close', body_html: null, questions: [] },
  });
  await app2.closeSession();
  failing.emitWindow('pagehide', { persisted: false });
  assert.equal(failing.beacons.length, 1);
  assert.equal(
    failing.beacons[0].url,
    `/api/tab-closing?${failing.getEventSource().url.split('?')[1]}&turn_id=1&session_id=sid-fail`
  );
});

test('session_id is sent on respond, close, and tab-closing, and switching session resets turn guard', async () => {
  const requests = [];
  const { env, byId, beacons, getEventSource, emitWindow } = createMockEnv(async (url, opts) => {
    requests.push({ url, opts });
    return { ok: true, status: 200, json: async () => ({ status: 'closed', turn_id: 1, session_id: 'sess-2' }) };
  });
  const app = appModule.createApp(env);

  app.init();
  const sse = getEventSource();

  // Session 1 reaches turn 5
  sse.emit('state', {
    session_id: 'sess-1',
    status: 'awaiting_input',
    turn_id: 5,
    screen: { title: 'Session 1 Turn 5', body_html: null, questions: [] },
  });
  assert.equal(app.getState().currentSessionId, 'sess-1');
  assert.equal(app.getState().currentTurnId, 5);

  // pagehide includes session_id=sess-1
  emitWindow('pagehide', {});
  assert.ok(beacons[0].url.includes('&turn_id=5&session_id=sess-1'), `got: ${beacons[0].url}`);

  // Session 2 starts at turn 1 on the same fixed port -> must NOT be blocked as stale turn (< 5)
  sse.emit('state', {
    session_id: 'sess-2',
    status: 'awaiting_input',
    turn_id: 1,
    screen: { title: 'Session 2 Turn 1', body_html: null, questions: [] },
  });
  assert.equal(app.getState().currentSessionId, 'sess-2');
  assert.equal(app.getState().currentTurnId, 1);
  assert.equal(byId.get('screen-title').textContent, 'Session 2 Turn 1');

  // Submitting sends session_id=sess-2 in POST /api/respond body
  await app.submitResponse();
  assert.equal(requests[0].url, '/api/respond');
  assert.equal(JSON.parse(requests[0].opts.body).session_id, 'sess-2');
  assert.equal(JSON.parse(requests[0].opts.body).turn_id, 1);

  // Clicking close sends session_id=sess-2 in POST /api/close query
  await app.closeSession();
  assert.equal(requests[1].url, '/api/close?session_id=sess-2');
});

test('stale closeSession completion does not clear isClosing for a newer session', async () => {
  const resolvers = [];
  const { env, byId, getEventSource } = createMockEnv(
    () =>
      new Promise((resolve) => {
        resolvers.push(resolve);
      })
  );
  const app = appModule.createApp(env);
  app.init();
  const sse = getEventSource();

  sse.emit('state', {
    session_id: 'sess-old',
    status: 'awaiting_input',
    turn_id: 1,
    screen: { title: 'Old', body_html: null, questions: [] },
  });
  const oldClose = app.closeSession();
  assert.equal(byId.get('close-session-btn').disabled, true);

  // Switch to a new session and start closing it while oldClose is still pending
  sse.emit('state', {
    session_id: 'sess-new',
    status: 'awaiting_input',
    turn_id: 1,
    screen: { title: 'New', body_html: null, questions: [] },
  });
  const newClose = app.closeSession();
  assert.equal(byId.get('close-session-btn').disabled, true);

  // Old close resolves first -> must NOT re-enable the close button for sess-new
  resolvers[0]({ ok: false, status: 409, json: async () => ({ error: 'stale' }) });
  await oldClose;
  assert.equal(
    byId.get('close-session-btn').disabled,
    true,
    'close button must remain disabled while sess-new close is still in flight'
  );

  // New close completes -> closes sess-new cleanly
  resolvers[1]({ ok: true, status: 200, json: async () => ({ status: 'closed', turn_id: 1, session_id: 'sess-new' }) });
  await newClose;
  assert.equal(app.getState().currentStatus, 'closed');
});

test('layout B: header markup separates the status strip from the title row', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', '..', 'web', 'index.html'), 'utf8');
  const header = html.slice(html.indexOf('<header'), html.indexOf('</header>'));
  // Row 1 keeps only brand, theme toggle and close; both status elements live in the strip below.
  assert.ok(header.includes('class="header-actions"'), 'title row should use .header-actions');
  assert.ok(header.includes('class="status-strip"'), 'header should contain a .status-strip row');
  const strip = header.slice(header.indexOf('class="status-strip"'));
  assert.ok(strip.includes('id="connection-status"'), 'strip should contain the connection status');
  assert.ok(strip.includes('id="status-badge"'), 'strip should contain the status badge');
  const titleRow = header.slice(0, header.indexOf('class="status-strip"'));
  assert.ok(!titleRow.includes('id="connection-status"'), 'connection status must leave the title row');
  assert.ok(!titleRow.includes('id="status-badge"'), 'status badge must leave the title row');
  // Theme toggle is icon-only in the static markup (app.js swaps the glyph per theme).
  assert.match(header, /id="theme-toggle-btn"[^>]*>☀<\/button>/);
});

test('layout B: button design tokens are squared and unified in style.css', () => {
  const css = stylesheet() + stylesheet('forms.css');
  const block = selector => declarations(css, selector);
  const theme = block('.theme-toggle-btn');
  assert.match(theme, /height:\s*36px/);
  assert.match(theme, /width:\s*36px/);
  assert.match(theme, /border-radius:\s*8px/);
  const close = block('.close-session-btn');
  assert.match(close, /height:\s*36px/);
  assert.match(close, /border-radius:\s*8px/);
  const option = block('.option-btn');
  assert.match(option, /min-height:\s*36px/);
  assert.match(option, /border-radius:\s*8px/);
  const helper = block('.helper-btn');
  assert.match(helper, /min-height:\s*28px/);
  assert.match(helper, /border-radius:\s*6px/);
  assert.ok(!/border-radius:\s*9999px/.test(option), 'option buttons should no longer be pills');
  assert.ok(!/border-radius:\s*9999px/.test(helper), 'quick replies should no longer be pills');
  const strip = block('.status-strip-inner');
  assert.match(strip, /border-radius:\s*8px/);
});

test('layout B: a long screen title is kept whole in the DOM (CSS ellipsis handles overflow)', () => {
  const { env, byId, getEventSource } = createMockEnv();
  const app = appModule.createApp(env);
  app.init();

  const longTitle = 'この進め方で本当に進めてよいか、影響範囲を先に確認したい';
  getEventSource().emit('state', {
    status: 'awaiting_input',
    turn_id: 1,
    screen: {
      title: longTitle,
      body_html: null,
      questions: [{ id: 'q1', text: 'Q1' }],
    },
  });

  assert.equal(byId.get('screen-title').textContent, longTitle);
});

test('layout B: quick replies are labelled as a separate 定型 chip group', () => {
  const { env, byId, getEventSource } = createMockEnv();
  const app = appModule.createApp(env);
  app.init();

  getEventSource().emit('state', {
    status: 'awaiting_input',
    turn_id: 1,
    screen: {
      title: 'Chips',
      body_html: null,
      questions: [{ id: 'q1', text: 'Q1', options: ['A', 'B'] }],
    },
  });

  const card = byId.get('questions-container').querySelector('.question-card');
  const group = card.querySelector('.helper-group');
  assert.ok(group, 'question card should have a .helper-group');
  const label = group.querySelector('.helper-label');
  assert.ok(label, 'helper group should carry a .helper-label marking the separate chip system');
  assert.equal(label.textContent, '定型');
});

test('PNG paste and drop share preview, survive failure and can be removed before retry', async () => {
  const sent = [];
  const { env, byId, getEventSource } = createMockEnv(async (_, options) => {
    sent.push(JSON.parse(options.body));
    return { ok: false, status: 400 };
  });
  const app = appModule.createApp(env);
  app.init();
  const state = { status: 'awaiting_input', turn_id: 1, record_id: 'r', screen: { title: 'T', questions: [] } };
  getEventSource().emit('state', state);
  const fire = (id, type, e) => byId.get(id).listeners.get(type)[0](e);
  const file = new Blob(['png'], { type: 'image/png' });
  const preview = byId.get('image-preview');
  const note = byId.get('note-input');
  note.value = 'ここ';
  fire('note-input', 'paste', { clipboardData: { files: [] }, preventDefault: assert.fail });
  fire('note-input', 'paste', { clipboardData: { files: [file] }, preventDefault() {} });
  assert.match(preview.src, /^blob:/);
  await app.submitResponse();
  assert.equal(sent[0].image_png, 'cG5n');
  assert.equal(note.value, 'ここ');
  assert.equal(preview.hidden, false);
  fire('image-remove', 'click');
  assert.equal(preview.hidden, true);
  fire('note-card', 'drop', { dataTransfer: { files: [file] }, preventDefault() {} });
  assert.equal(preview.hidden, false);
  fire('image-remove', 'click');
  await app.submitResponse();
  assert.equal('image_png' in sent[1], false);
});

test('attachment rectangles use image coordinates, undo, retry and reset on replacement', async () => {
  const sent = [];
  const { env, byId, getEventSource } = createMockEnv(async (_, options) => {
    sent.push(JSON.parse(options.body));
    return { ok: false, status: 400 };
  });
  env.window.rikaitoDraw = createDrawApi();
  const app = appModule.createApp(env);
  app.init();
  getEventSource().emit('state', { status: 'awaiting_input', turn_id: 1, record_id: 'r',
    screen: { title: 'T', questions: [] } });
  const image = byId.get('image-preview');
  const canvas = byId.get('image-overlay');
  const undo = byId.get('image-undo');
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
  const paste = (data = png) => {
    byId.get('note-input').emit('paste', {
      clipboardData: { files: [new Blob([data], { type: 'image/png' })] }, preventDefault() {}
    });
    image.emit('load');
  };
  image.naturalWidth = 800;
  image.naturalHeight = 400;
  let width = 400;
  canvas.getBoundingClientRect = () => ({ left: 10, top: 20, width, height: width / 2 });
  canvas.setPointerCapture = () => {};
  const strokes = [];
  canvas.getContext = () => ({
    drawImage(source) { assert.equal(source, image); strokes.length = 0; },
    strokeRect(...args) { strokes.push(args); }
  });
  canvas.toBlob = callback => callback(new Blob(['marked']));
  const drag = (x, y) => {
    canvas.emit('pointerdown', { pointerId: 1, button: 0, clientX: 10, clientY: 20 });
    canvas.emit('pointerup', { pointerId: 1, clientX: x, clientY: y });
  };
  paste();
  drag(110, 120);
  width = 200;
  drag(210, 120);
  assert.deepEqual(strokes.at(-1), [0, 0, 800, 400]);
  undo.emit('click');
  assert.deepEqual(strokes.at(-1), [0, 0, 200, 200]);
  await app.submitResponse();
  await app.submitResponse();
  assert.equal(sent[0].image_png, btoa('marked'));
  assert.deepEqual(sent[1], sent[0]);
  assert.equal('drawings' in sent[0], false);
  undo.emit('click');
  assert.equal(undo.disabled, true);
  await app.submitResponse();
  assert.equal(sent[2].image_png, png.toString('base64'));
  drag(210, 120);
  paste();
  await app.submitResponse();
  assert.equal(sent[3].image_png, png.toString('base64'));
  paste(Buffer.concat([png.subarray(0, 33), Buffer.from('\0\0\0\x08acTL')]));
  drag(210, 120);
  await app.submitResponse();
  assert.equal(sent.length, 4, 'do not flatten animated PNGs into accepted still images');
  assert.match(byId.get('error-text').textContent, /静止 PNG/);
  paste('GIF89a');
  drag(210, 120);
  await app.submitResponse();
  assert.equal(sent.length, 4, 'a mislabeled GIF must not become an accepted PNG');
  paste();
  image.naturalWidth = 8193;
  drag(210, 120);
  assert.equal(undo.disabled, true, 'do not allocate oversized canvases');
});
