'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const appModule = require('../../web/app.js');
const { createMockEnv, tabStore, flushComments } = require('./helpers/dom');
const { createFigureZoomEnv } = require('./helpers/figure');

test('reload restores editable answers and note per tab until accepted or replaced', async () => {
  const store = tabStore();
  const turn = { session_id: 's', turn_id: 1, status: 'awaiting_input',
    screen: { questions: [{ id: 'q', text: '?', options: ['yes'] }] } };
  function load(storage = store, state = turn, ok = false) {
    const { env, byId, getEventSource } = createMockEnv(async () => ({ ok, status: 500 }));
    env.window.sessionStorage = storage;
    const app = appModule.createApp(env);
    app.init();
    getEventSource().emit('state', state);
    const root = byId.get('questions-container');
    return { app, input: root.querySelector('.question-input'), option: root.querySelector('.option-btn'),
      note: byId.get('note-input'), emit: s => getEventSource().emit('state', s) };
  }
  const first = load();
  first.option.emit('click');
  first.note.value = ' note ';
  first.note.emit('input');
  await first.app.submitResponse();
  assert.equal(load(tabStore()).input.value, '');
  const restored = load(store, turn, true);
  assert.equal(restored.input.value, 'yes');
  assert.ok(restored.option.classList.contains('active'));
  assert.equal(restored.note.value, ' note ');
  await restored.app.submitResponse();
  assert.equal(load().input.value, '');
  for (const change of [{ session_id: 'other' }, { turn_id: 2 }, { status: 'closed' }]) {
    const tab = load();
    tab.input.value = 'typed';
    tab.input.emit('input');
    assert.equal(load().input.value, 'typed');
    tab.emit({ ...turn, ...change });
    assert.equal(load().input.value, '');
  }
  store.setItem = () => { throw Error('quota'); };
  const limited = load(store, turn, true);
  limited.option.emit('click');
  await limited.app.submitResponse();
  assert.equal(limited.input.value, 'yes');
});

test('reload keeps page drawing and comment edits, removing only sent shapes', async () => {
  const store = tabStore();
  const turn = { session_id: 's', turn_id: 1, status: 'awaiting_input', threads: [],
    screen: { body_html: '<p>Body</p>', questions: [] } };
  let resolve;
  function load() {
    const env = createFigureZoomEnv(() => new Promise(done => { resolve = done; }));
    env.window.sessionStorage = store;
    env.emitState(turn);
    return env;
  }
  const env = load();
  env.click(env.pageDrawBtn);
  const overlay = env.pageOverlay();
  env.dispatch(overlay, 'pointerdown', { button: 0, pointerId: 1, clientX: 80, clientY: 40 });
  env.dispatch(overlay, 'pointermove', { pointerId: 1, clientX: 240, clientY: 160 });
  env.dispatch(overlay, 'pointerup', { pointerId: 1 });
  const drawing = env.drawApi.collect().page_drawing;
  env.commentsApi.openPageDrawingComment(drawing);
  env.input.value = 'first';
  env.input.oninput();
  const restored = load();
  assert.equal(restored.drawApi.collect().page_drawing?.shapes.length, 1);
  restored.commentsApi.openPageDrawingComment(drawing);
  assert.equal(restored.input.value, 'first');
  restored.form.onsubmit({ preventDefault() {} });
  restored.emitState(turn);
  const accepted = { ...turn, threads: [{ page_drawing: drawing, messages: ['first'] }] };
  const reconnected = load();
  reconnected.emitState(accepted);
  assert.equal(reconnected.drawApi.collect().page_drawing, undefined);
  reconnected.commentsApi.openPageDrawingComment(drawing);
  assert.equal(reconnected.input.value, '');
  restored.input.value = 'next';
  restored.input.oninput();
  resolve({ ok: true });
  await flushComments();
  const after = load();
  assert.equal(after.drawApi.collect().page_drawing, undefined);
  after.commentsApi.openPageDrawingComment(drawing);
  assert.equal(after.input.value, 'next');
});

test('reload preserves multiple selections, quick replies and untrimmed supplement', () => {
  const storage = tabStore();
  function load() {
    const { env, byId, getEventSource } = createMockEnv();
    env.window.sessionStorage = storage;
    appModule.createApp(env).init();
    getEventSource().emit('state', { session_id: 's', turn_id: 1, status: 'awaiting_input',
      screen: { questions: [{ id: 'q', text: '?', multiple: true, options: ['A', 'B'] }] } });
    const root = byId.get('questions-container');
    return { input: root.querySelector('.question-input'), options: root.querySelectorAll('.option-btn'),
      quick: root.querySelectorAll('.helper-btn')[2] };
  }
  const first = load();
  first.input.value = ' memo ';
  first.options.forEach(btn => btn.emit('click'));
  const second = load();
  assert.equal(second.input.value, ' memo ');
  assert.ok(second.options.every(btn => btn.classList.contains('active')));
  second.quick.emit('click');
  const third = load();
  assert.ok(third.quick.classList.contains('active'));
  assert.ok(third.options.every(btn => !btn.classList.contains('active')));
  assert.equal(third.input.value, ' memo ');
});

test('mixed questions restore raw drafts, submit by type and show the accepted answers', async () => {
  const storage = tabStore();
  const state = { session_id: 's', turn_id: 1, screen: { questions: [
    { id: 'text', text: 'Text' },
    { id: 'single', text: 'Choose', options: ['A', 'B'] },
    { id: 'row', text: 'Row', matrix: 'm', options: ['A', 'B'] },
    { id: 'multi', text: 'Select', multiple: true, options: ['A', 'B'] },
    { id: 'rank', text: 'Rank', ranking: true, options: ['A', 'B'] },
    { id: 'score', text: 'Score', rating: { 1: 'Low', 5: 'High' } },
    { id: 'count', text: 'Count', number: { unit: '人' } },
  ] } };
  let sent;
  function load() {
    const { env, byId, getEventSource } = createMockEnv(async (_, init) => {
      sent = JSON.parse(init.body).answers;
      return { ok: true };
    });
    env.window.sessionStorage = storage;
    const app = appModule.createApp(env);
    app.init();
    const es = getEventSource();
    es.emit('state', { ...state, status: 'awaiting_input' });
    return { app, es, cards: byId.get('questions-container').querySelectorAll('.question-card') };
  }
  const [text, single, row, multi, rank, score, count] = load().cards;
  function type(card, value) {
    const input = card.querySelector('.question-input');
    input.value = value;
    input.emit('input');
  }
  type(text, ' draft ');
  single.querySelector('.option-btn').emit('click');
  row.querySelectorAll('.option-btn')[1].emit('click');
  type(multi, ' memo ');
  multi.querySelectorAll('.option-btn').reverse().forEach(btn => btn.emit('click'));
  rank.querySelector('.rank-down').emit('click');
  score.querySelector('.helper-btn').emit('click');
  type(count, '007');
  const { app, es, cards } = load();
  assert.equal(cards[0].querySelector('.question-input').value, ' draft ');
  await app.submitResponse();
  assert.deepEqual(sent, {
    text: 'draft', single: 'A', row: 'B',
    multi: { selected: ['A', 'B'], supplement: 'memo', quick: null },
    rank: { selected: ['B', 'A'], supplement: '', quick: null },
    score: '詳しく', count: { value: '007', unit: '人', quick: null },
  });
  assert.deepEqual(cards.map(card => card.querySelector('.question-input').value),
    ['draft', 'A', 'B', 'memo', '', '詳しく', '007']);
  const answers = Object.entries({ ...sent, count: { value: null, unit: '人', quick: '無回答' } })
    .map(([id, answer]) => ({ id, answer }));
  es.emit('state', { ...state, status: 'submitted', response: { answers, note: '' } });
  assert.equal(cards[6].querySelector('.question-input').value, '');
  assert.equal(cards[6].querySelectorAll('.helper-btn')[3].getAttribute('aria-pressed'), 'true');
  assert.ok(cards.every(card => card.querySelector('.question-input').disabled));
});

test('a withdrawal supersedes the locked form and stale SSE and POST completions', async () => {
  let finish;
  const { env, byId, getEventSource } = createMockEnv(() => new Promise(resolve => { finish = resolve; }));
  const app = appModule.createApp(env);
  app.init();
  const emit = s => getEventSource().emit('state', s);
  const state = { session_id: 's', turn_id: 1, status: 'awaiting_input',
    screen: { questions: [{ id: 'q', text: '?' }] } };
  const response = { answers: [{ id: 'q', answer: 'original' }], note: 'note' };
  emit(state);
  const pending = app.submitResponse();
  const sent = { ...state, status: 'submitted', response };
  emit(sent);
  emit({ ...state, answer_revision: 1, withdrawn: response });
  const input = byId.get('questions-container').querySelector('.question-input');
  assert.equal(input.value, 'original');
  input.value = 'edited';
  input.emit('input');
  emit(sent);
  finish({ ok: true });
  await pending;
  assert.equal(input.value, 'edited');
  assert.equal(input.disabled, false);
});

const editable = { session_id: 's', turn_id: 1, status: 'awaiting_input', record_id: 'r',
  threads: [], screen: { questions: [] } };
const withdrawn = { ...editable, answer_revision: 1, withdrawn: { answers: [], note: '', image_path: 'reply-1.png' } };

test('a conflicting correction remains recoverable after the next turn arrives', async () => {
  let finish;
  const { env, byId, getEventSource } = createMockEnv(() => new Promise(resolve => { finish = resolve; }));
  appModule.createApp(env).init();
  getEventSource().emit('state', { ...editable, status: 'submitted', answer_delivered: true,
    response: { answers: [], note: '' } });
  byId.get('correction').value = '変更点';
  byId.get('correct').emit('click');
  getEventSource().emit('state', { ...editable, turn_id: 2 });
  finish({ ok: false, status: 409, json: async () => ({ error: '競合' }) });
  await flushComments();
  const drafts = byId.get('previous-drafts');
  assert.match(drafts.childNodes.at(-1)?.textContent ?? '', /訂正.*変更点/);
  assert.equal(drafts.classList.contains('hidden'), false);
});

test('a skipped submission never substitutes a stale local PNG, and removal survives reload', async () => {
  const storage = tabStore();
  const sent = [];
  function load() {
    const { env, byId, getEventSource } = createMockEnv(async (_, options) => {
      sent.push(JSON.parse(options.body));
      return { ok: false, status: 409 };
    });
    env.window.sessionStorage = storage;
    const app = appModule.createApp(env);
    app.init();
    return { app, byId, emit: state => getEventSource().emit('state', state) };
  }
  const tab = load();
  tab.emit(editable);
  tab.byId.get('note-input').emit('paste', { preventDefault() {},
    clipboardData: { files: [new Blob(['old'], { type: 'image/png' })] } });
  tab.emit(withdrawn);
  await tab.app.submitResponse();
  assert.equal(sent[0].image_png, undefined);
  assert.equal(sent[0].keep_image, true);
  const keep = tab.byId.get('keep-image');
  keep.checked = false;
  keep.emit('change');
  const reloaded = load();
  reloaded.emit(withdrawn);
  await reloaded.app.submitResponse();
  assert.equal(sent[1].keep_image, undefined);
});

test('clearing a withdrawn page drawing survives reload', () => {
  const storage = tabStore();
  function load() {
    const env = createFigureZoomEnv();
    env.window.sessionStorage = storage;
    env.emitState({ ...withdrawn, screen: { questions: [], body_html: '<p>Body</p>' }, withdrawn: { answers: [], note: '', page_drawing: {
      ref_width: 500, ref_height: 500, shapes: [{ kind: 'pen', points: [[0.2, 0.3]] }],
    } } });
    return env;
  }
  const tab = load();
  assert.ok(tab.drawApi.collect().page_drawing);
  tab.click(tab.pageDrawBtn);
  tab.click(tab.getEl('page-draw-clear'));
  assert.equal(tab.drawApi.collect().page_drawing, undefined);
  assert.equal(load().drawApi.collect().page_drawing, undefined);
});

test('a conflict after a skipped submission saves the losing draft separately from the withdrawal', async () => {
  let finish;
  const { env, byId } = createMockEnv(() => new Promise(resolve => { finish = resolve; }));
  const app = appModule.createApp(env);
  app.init();
  app.updateUI(editable);
  const note = byId.get('note-input');
  note.value = 'local';
  note.emit('input');
  const pending = app.submitResponse();
  app.updateUI({ ...withdrawn, withdrawn: { answers: [], note: 'winner' } });
  finish({ ok: false, status: 409 });
  await pending;
  assert.equal(note.value, 'winner');
  assert.match(byId.get('previous-drafts').textContent, /local/);
});

test('only show relevant actions and populated notes after submission', () => {
  const { env, byId } = createMockEnv();
  const app = appModule.createApp(env);
  const visible = id => !byId.get(id).classList.contains('hidden');
  const sent = { ...editable, status: 'submitted', response: { answers: [], note: '' } };
  app.updateUI(editable);
  assert.ok(visible('submit-actions') && visible('note-card'));
  app.updateUI(sent);
  assert.ok(visible('withdraw') && !visible('submit-actions') && !visible('note-card'));
  app.updateUI({ ...sent, answer_delivered: true });
  assert.ok(visible('correct-form') && !visible('withdraw') && !visible('submit-actions'));
  app.updateUI({ ...sent, status: 'closed', response: { answers: [], note: '確認済み' } });
  assert.ok(visible('note-card') && !visible('submit-actions') && !visible('answer-actions'));
});

test('image-only submissions keep the attachment notice and withdrawal restores the form', () => {
  const { env, byId } = createMockEnv();
  const app = appModule.createApp(env);
  app.updateUI({ ...editable, status: 'submitted', response: withdrawn.withdrawn });
  assert.equal(byId.get('note-card').classList.contains('hidden'), false);
  assert.equal(byId.get('submit-actions').classList.contains('hidden'), true);
  app.updateUI(withdrawn);
  assert.equal(byId.get('submit-actions').classList.contains('hidden'), false);
  assert.equal(byId.get('note-card').classList.contains('hidden'), false);
});

for (const end of ['next', 'closed']) {
  test('unsent correction remains accessible on ' + end, () => {
    const { env, byId } = createMockEnv();
    const app = appModule.createApp(env);
    const sent = { ...editable, status: 'submitted', answer_delivered: true, response: { answers: [], note: '' } };
    app.updateUI(sent);
    byId.get('correction').value = '納品日は金曜';
    app.updateUI({ ...sent, progress: '確認中' });
    assert.equal(byId.get('correction').value, '納品日は金曜');
    app.updateUI(end === 'closed' ? { ...sent, status: 'closed' } : { ...editable, turn_id: 2 });
    assert.match(byId.get('previous-drafts').childNodes.at(-1)?.textContent ?? '', /未送信.*納品日は金曜/);
    assert.equal(byId.get('correction').value, '');
  });
}

test('a delayed correction POST does not suppress identical draft text on another turn', async () => {
  let finish;
  const { env, byId } = createMockEnv(() => new Promise(resolve => { finish = resolve; }));
  const app = appModule.createApp(env);
  const sent = { ...editable, status: 'submitted', answer_delivered: true, response: { answers: [], note: '' } };
  app.updateUI(sent);
  byId.get('correction').value = '案B';
  byId.get('correct').emit('click');
  app.updateUI({ ...sent, response: { ...sent.response, corrections: ['案B'] } });
  app.updateUI({ ...sent, turn_id: 2 });
  assert.equal(byId.get('previous-drafts').childNodes.length, 0);
  byId.get('correction').value = '案B';
  app.updateUI({ ...sent, turn_id: 2, status: 'closed' });
  finish({ ok: true });
  await flushComments();
  assert.match(byId.get('previous-drafts').childNodes.at(-1)?.textContent ?? '', /ターン 2.*未送信.*案B/);
});

for (const action of ['correct', 'withdraw']) {
  test('a late ' + action + ' cannot lock or unlock the next answer', async () => {
    const requests = [];
    const { env, byId } = createMockEnv(() => new Promise(resolve => requests.push(resolve)));
    const app = appModule.createApp(env);
    const sent = { ...editable, status: 'submitted', answer_delivered: action === 'correct',
      response: { answers: [], note: '' } };
    const button = byId.get(action);
    for (const turn_id of [1, 2]) {
      app.updateUI({ ...sent, turn_id });
      assert.equal(button.disabled, false);
      byId.get('correction').value = '案B';
      button.emit('click');
      assert.equal(button.disabled, true);
    }
    requests[0]({ ok: true });
    await flushComments();
    assert.equal(button.disabled, true);
    assert.equal(byId.get('correction').value, '案B');
    requests[1]({ ok: true });
    await flushComments();
    assert.equal(button.disabled, false);
  });
}

test('switching sessions discards the previous correction even for the same turn number', () => {
  const { env, byId } = createMockEnv();
  const app = appModule.createApp(env);
  app.updateUI({ ...editable, status: 'submitted', answer_delivered: true,
    response: { answers: [], note: '' } });
  byId.get('correction').value = '前のセッション';
  app.updateUI({ ...editable, session_id: 'new' });
  assert.equal(byId.get('previous-drafts').childNodes.length, 0);
  assert.equal(byId.get('correction').value, '');
});
