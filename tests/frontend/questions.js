'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const appModule = require('../../web/app.js');
const { createMockEnv, createKeyEvent, tabStore } = require('./helpers/dom');

test('question inputs render as auto-resizing single-row textareas and preserve multiline answers', async () => {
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
      title: 'Multiline Question',
      body_html: null,
      questions: [{ id: 'q1', text: 'Details', options: ['Option A', 'Option B'] }],
    },
  });

  const input = byId.get('questions-container').querySelector('.question-input');
  assert.ok(input);
  assert.equal(input.tagName, 'TEXTAREA');
  assert.equal(input.rows, 1);

  input.value = 'Line 1\nLine 2';
  input.scrollHeight = 64;
  input.emit('input');
  assert.equal(input.style.height, '64px');

  // Window resize recalculates wrapped question textarea height
  input.scrollHeight = 96;
  env.window.emit('resize');
  assert.equal(input.style.height, '96px');

  await app.submitResponse();
  const parsed = JSON.parse(sentBody);
  assert.equal(parsed.answers.q1, 'Line 1\nLine 2');
});

test('question inputs render without a placeholder regardless of options', () => {
  const { env, byId, getEventSource } = createMockEnv();
  const app = appModule.createApp(env);
  app.init();

  getEventSource().emit('state', {
    status: 'awaiting_input',
    turn_id: 1,
    screen: {
      title: 'No Placeholder',
      body_html: null,
      questions: [
        { id: 'q1', text: 'With options', options: ['A', 'B'] },
        { id: 'q2', text: 'Free text' },
      ],
    },
  });

  const inputs = byId.get('questions-container').querySelectorAll('.question-input');
  assert.equal(inputs.length, 2);
  for (const input of inputs) {
    assert.equal('placeholder' in input, false, 'question input must not set a placeholder');
    assert.equal(input.getAttribute('placeholder'), null);
  }
});

test('static page markup defines no placeholder on any input field', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', '..', 'web', 'index.html'), 'utf8');
  assert.doesNotMatch(html, /\splaceholder\s*=/i);
});

test('each question input is named by its own question text via aria-label', () => {
  const { env, byId, getEventSource } = createMockEnv();
  const app = appModule.createApp(env);
  app.init();

  const texts = ['First question', 'Second question'];
  getEventSource().emit('state', {
    status: 'awaiting_input',
    turn_id: 1,
    screen: {
      title: 'Labelled Inputs',
      body_html: null,
      questions: [
        { id: 'q1', text: texts[0] },
        { id: 'q2', text: texts[1], options: ['A', 'B'] },
      ],
    },
  });

  const inputs = byId.get('questions-container').querySelectorAll('.question-input');
  assert.equal(inputs.length, 2);
  inputs.forEach((input, i) => {
    assert.equal(input.getAttribute('aria-label'), texts[i]);
    assert.equal(input.getAttribute('aria-labelledby'), null);
  });
});

test('plain Enter is suppressed while Shift+Enter allows newline in both question and note textareas', () => {
  let submitCount = 0;
  const { env, byId, getEventSource } = createMockEnv(async () => {
    submitCount += 1;
    return { ok: true, status: 200 };
  });
  const app = appModule.createApp(env);
  app.init();

  getEventSource().emit('state', {
    status: 'awaiting_input',
    turn_id: 1,
    screen: {
      title: 'Key Behavior',
      body_html: null,
      questions: [{ id: 'q1', text: 'Q1' }],
    },
  });

  const qInput = byId.get('questions-container').querySelector('.question-input');
  const noteInput = byId.get('note-input');

  for (const field of [qInput, noteInput]) {
    const plainEnter = createKeyEvent({ key: 'Enter' });
    field.emit('keydown', plainEnter);
    assert.equal(plainEnter.defaultPrevented, true);

    const shiftEnter = createKeyEvent({ key: 'Enter', shiftKey: true });
    field.emit('keydown', shiftEnter);
    assert.equal(shiftEnter.defaultPrevented, false);

    const composingEnter = createKeyEvent({ key: 'Enter', isComposing: true });
    field.emit('keydown', composingEnter);
    assert.equal(composingEnter.defaultPrevented, false);

    const legacyImeEnter = createKeyEvent({ key: 'Enter', keyCode: 229 });
    field.emit('keydown', legacyImeEnter);
    assert.equal(legacyImeEnter.defaultPrevented, false);
  }

  assert.equal(submitCount, 0);
});

test('option button leaves Enter to the browser, blurs on pointer click, keeps Space operable, and lets Ctrl+Enter submit', () => {
  const requests = [];
  const { env, byId, emitWindow, getEventSource } = createMockEnv(async (url, init) => {
    requests.push({ url, init });
    return { ok: true, status: 200 };
  });
  const app = appModule.createApp(env);
  app.init();

  getEventSource().emit('state', {
    status: 'awaiting_input',
    turn_id: 1,
    screen: {
      title: 'Options',
      body_html: null,
      questions: [{ id: 'q1', text: 'Pick', options: ['First option', 'Second option'] }],
    },
  });

  const btn = byId.get('questions-container').querySelector('.option-btn');
  const input = byId.get('questions-container').querySelector('.question-input');
  input.scrollHeight = 42;

  // Pointer click selects option, resizes textarea, and blurs button
  btn.emit('click', { detail: 1 });
  assert.equal(btn.classList.contains('active'), true);
  assert.equal(input.value, 'First option');
  assert.equal(input.style.height, '42px');
  assert.equal(btn.blurred, true);

  // Keyboard click (detail === 0, e.g. Space) toggles without blurring
  btn.blurred = false;
  btn.emit('click', { detail: 0 });
  assert.equal(btn.classList.contains('active'), false);
  assert.equal(input.value, '');
  assert.equal(btn.blurred, false);

  // Plain Enter and Shift+Enter on the focused button are left to the browser, which
  // fires its native click and toggles the option
  const plainEnter = createKeyEvent({ key: 'Enter' });
  btn.emit('keydown', plainEnter);
  assert.equal(plainEnter.defaultPrevented, false);

  const shiftEnter = createKeyEvent({ key: 'Enter', shiftKey: true });
  btn.emit('keydown', shiftEnter);
  assert.equal(shiftEnter.defaultPrevented, false);

  // Space is allowed so keyboard users can toggle options
  const spaceKey = createKeyEvent({ key: ' ', keyCode: 32 });
  btn.emit('keydown', spaceKey);
  assert.equal(spaceKey.defaultPrevented, false);
  btn.emit('click', { detail: 0 }); // Native Space activation is simulated in this mock.
  assert.equal(input.value, 'First option');

  // Ctrl+Enter is not blocked at button level, and after bubbling to the window it submits
  const ctrlEnter = createKeyEvent({ key: 'Enter', ctrlKey: true });
  btn.emit('keydown', ctrlEnter);
  assert.equal(ctrlEnter.defaultPrevented, false);
  emitWindow('keydown', ctrlEnter);
  assert.equal(ctrlEnter.defaultPrevented, true);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, '/api/respond');
  assert.equal(requests[0].init.headers['X-Rikaito-Request'], '1');
});

test('Ctrl+Enter / Cmd+Enter submits only without Shift/Alt or IME composition and adapts Mac hint', async () => {
  const requests = [];
  const { env, byId, emitWindow, getEventSource } = createMockEnv(
    async (url, init) => {
      requests.push({ url, init });
      return { ok: true, status: 200 };
    },
    new Map(),
    { navigator: { platform: 'MacIntel', sendBeacon: () => true } }
  );
  const app = appModule.createApp(env);
  app.init();

  assert.equal(byId.get('submit-shortcut-mod').textContent, '⌘');

  getEventSource().emit('state', {
    status: 'awaiting_input',
    turn_id: 1,
    screen: { title: 'Submit Shortcut', body_html: null, questions: [] },
  });

  const emptyCtrlEnter = createKeyEvent({ key: 'Enter', ctrlKey: true });
  emitWindow('keydown', emptyCtrlEnter);
  assert.equal(emptyCtrlEnter.defaultPrevented, false);
  assert.equal(requests.length, 0);
  byId.get('note-input').value = 'テストの回答';

  // Composing Ctrl+Enter must not submit
  const composingCtrlEnter = createKeyEvent({ key: 'Enter', ctrlKey: true, isComposing: true });
  emitWindow('keydown', composingCtrlEnter);
  assert.equal(composingCtrlEnter.defaultPrevented, false);
  assert.equal(requests.length, 0);

  // Ctrl+Shift+Enter must not submit
  const ctrlShiftEnter = createKeyEvent({ key: 'Enter', ctrlKey: true, shiftKey: true });
  emitWindow('keydown', ctrlShiftEnter);
  assert.equal(ctrlShiftEnter.defaultPrevented, false);
  assert.equal(requests.length, 0);

  // Cmd+Enter submits
  const cmdEnter = createKeyEvent({ key: 'Enter', metaKey: true });
  emitWindow('keydown', cmdEnter);
  assert.equal(cmdEnter.defaultPrevented, true);
  await Promise.resolve();
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, '/api/respond');
});

test('each question card renders the fixed default choices below the input', () => {
  const { env, byId, getEventSource } = createMockEnv();
  const app = appModule.createApp(env);
  app.init();

  getEventSource().emit('state', {
    status: 'awaiting_input',
    turn_id: 1,
    screen: {
      title: 'Default Choices',
      body_html: null,
      questions: [
        { id: 'q1', text: 'Pick', options: ['A', 'B'] },
        { id: 'q2', text: 'Free text' },
      ],
    },
  });

  const cards = byId.get('questions-container').querySelectorAll('.question-card');
  assert.equal(cards.length, 2);
  for (const card of cards) {
    const group = card.querySelector('.helper-group');
    assert.ok(group, 'question card should have a .helper-group');
    const labels = group.querySelectorAll('.helper-btn').map((btn) => btn.textContent);
    assert.deepEqual(labels, ['詳しく', '他の案', 'おまかせ', '無回答']);
    assert.equal(card.childNodes[card.childNodes.length - 1], group);
    for (const btn of group.querySelectorAll('.helper-btn')) {
      assert.equal(btn.type, 'button');
    }
  }
});

test('default choices fill the input with their label, toggle off, and stay exclusive with option pills', () => {
  const { env, byId, getEventSource } = createMockEnv();
  const app = appModule.createApp(env);
  app.init();

  getEventSource().emit('state', {
    status: 'awaiting_input',
    turn_id: 1,
    screen: {
      title: 'Default Choices',
      body_html: null,
      questions: [{ id: 'q1', text: 'Pick', options: ['A', 'B'] }],
    },
  });

  const card = byId.get('questions-container').querySelector('.question-card');
  const input = card.querySelector('.question-input');
  const helpers = card.querySelectorAll('.helper-btn');
  const options = card.querySelectorAll('.option-btn');
  input.scrollHeight = 30;

  // Pointer click sets the label as the answer, activates the button, resizes, and blurs
  helpers[2].emit('click', { detail: 1 });
  assert.equal(input.value, 'おまかせ');
  assert.equal(helpers[2].classList.contains('active'), true);
  assert.equal(input.style.height, '30px');
  assert.equal(helpers[2].blurred, true);

  // Option pill replaces the default choice
  options[0].emit('click', { detail: 1 });
  assert.equal(input.value, 'A');
  assert.equal(options[0].classList.contains('active'), true);
  assert.equal(helpers[2].classList.contains('active'), false);

  // Default choice replaces the option pill
  helpers[0].emit('click', { detail: 0 });
  assert.equal(input.value, '詳しく');
  assert.equal(options[0].classList.contains('active'), false);
  assert.equal(helpers[0].classList.contains('active'), true);
  assert.equal(helpers[0].blurred, false);

  // Clicking the active default choice clears the answer
  helpers[0].emit('click', { detail: 1 });
  assert.equal(input.value, '');
  assert.equal(helpers[0].classList.contains('active'), false);

  // Editing the answer so it no longer matches deactivates the default choice
  helpers[3].emit('click', { detail: 1 });
  assert.equal(helpers[3].classList.contains('active'), true);
  input.value = '無回答（今回は見送り）';
  input.emit('input');
  assert.equal(helpers[3].classList.contains('active'), false);
});

test('default choices are enabled only while awaiting_input and submit their label as the answer', async () => {
  let sentBody = null;
  const { env, byId, getEventSource } = createMockEnv(async (_url, init) => {
    sentBody = init.body;
    return { ok: true, status: 200 };
  });
  const app = appModule.createApp(env);
  app.init();
  const es = getEventSource();
  const screen = {
    title: 'Default Choices',
    body_html: null,
    questions: [{ id: 'q1', text: 'Free text' }],
  };

  es.emit('state', { status: 'awaiting_input', turn_id: 1, screen });
  const helpers = byId
    .get('questions-container')
    .querySelectorAll('.question-card')[0]
    .querySelectorAll('.helper-btn');
  assert.equal(helpers.every((btn) => btn.disabled === false), true);

  helpers[1].emit('click', { detail: 1 });
  await app.submitResponse();
  assert.equal(JSON.parse(sentBody).answers.q1, '他の案');
  assert.equal(helpers.every((btn) => btn.disabled), true);

  // Reload straight into submitted / closed states also locks the default choices
  for (const status of ['submitted', 'closed']) {
    const reload = createMockEnv();
    const reloadApp = appModule.createApp(reload.env);
    reloadApp.init();
    reload.getEventSource().emit('state', { status, turn_id: 1, screen });
    const reloadHelpers = reload
      .byId.get('questions-container')
      .querySelectorAll('.question-card')[0]
      .querySelectorAll('.helper-btn');
    assert.equal(reloadHelpers.length, 4);
    assert.equal(
      reloadHelpers.every((btn) => btn.disabled),
      true,
      `default choices must be disabled in ${status}`
    );
  }
});

test('default choice leaves Enter to the browser, keeps Space operable, and does not block Ctrl+Enter', () => {
  const { env, byId, getEventSource } = createMockEnv();
  const app = appModule.createApp(env);
  app.init();

  getEventSource().emit('state', {
    status: 'awaiting_input',
    turn_id: 1,
    screen: { title: 'Keys', body_html: null, questions: [{ id: 'q1', text: 'Q1' }] },
  });

  const helper = byId.get('questions-container').querySelector('.helper-btn');

  const plainEnter = createKeyEvent({ key: 'Enter' });
  helper.emit('keydown', plainEnter);
  assert.equal(plainEnter.defaultPrevented, false);

  const composingEnter = createKeyEvent({ key: 'Enter', isComposing: true });
  helper.emit('keydown', composingEnter);
  assert.equal(composingEnter.defaultPrevented, false);

  const spaceKey = createKeyEvent({ key: ' ', keyCode: 32 });
  helper.emit('keydown', spaceKey);
  assert.equal(spaceKey.defaultPrevented, false);

  const ctrlEnter = createKeyEvent({ key: 'Enter', ctrlKey: true });
  helper.emit('keydown', ctrlEnter);
  assert.equal(ctrlEnter.defaultPrevented, false);
});

test('option labels containing CRLF still toggle because textarea normalizes line endings', () => {
  const { env, byId, getEventSource } = createMockEnv();
  const app = appModule.createApp(env);
  app.init();

  getEventSource().emit('state', {
    status: 'awaiting_input',
    turn_id: 1,
    screen: {
      title: 'CRLF',
      body_html: null,
      questions: [{ id: 'q1', text: 'Pick', options: ['Line1\r\nLine2'] }],
    },
  });

  const card = byId.get('questions-container').querySelector('.question-card');
  const input = card.querySelector('.question-input');
  const btn = card.querySelector('.option-btn');

  // Real <textarea> normalizes CRLF/CR to LF when read back via .value
  let raw = '';
  Object.defineProperty(input, 'value', {
    get: () => raw.replace(/\r\n?/g, '\n'),
    set: (v) => {
      raw = String(v);
    },
  });

  btn.emit('click', { detail: 1 });
  assert.equal(input.value, 'Line1\nLine2');
  assert.equal(btn.classList.contains('active'), true);

  btn.emit('click', { detail: 1 });
  assert.equal(input.value, '');
  assert.equal(btn.classList.contains('active'), false);
});

test('number questions keep invalid drafts, distinguish blank, zero and quick, and restore accepted answers', async () => {
  const storage = tabStore();
  const posts = [];
  const screen = { questions: [{ id: 'q', text: '人数', number: { unit: '人', min: 0, max: 100 } }, { id: 'a', text: '備考' }] };
  function load() {
    const { env, byId, getEventSource } = createMockEnv(async (_, init) => {
      posts.push(JSON.parse(init.body).answers);
      return { ok: false, status: 400 };
    });
    env.window.sessionStorage = storage;
    const app = appModule.createApp(env);
    app.init();
    const es = getEventSource();
    es.emit('state', { session_id: 's', turn_id: 1, status: 'awaiting_input', screen });
    const root = byId.get('questions-container');
    assert.match(root.textContent, /0.*100.*人/);
    const [input, other] = root.querySelectorAll('.question-input');
    return { app, es, input, other, quick: root.querySelectorAll('.helper-btn')[3] };
  }
  const first = load();
  first.other.value = 'memo';
  for (const bad of ['101', '-1', '1.5', '1e1', ' 1', '+1', '0000000000000000']) {
    first.input.value = bad;
    first.input.emit('input');
    await first.app.submitResponse();
    assert.equal(first.input.value, bad);
    assert.equal(posts.length, 0);
  }
  const { app, input, quick, es } = load();
  assert.equal(input.value, first.input.value);
  async function check(value, reply = null) {
    await app.submitResponse();
    assert.deepEqual(posts.pop(), { q: { value, unit: '人', quick: reply }, a: 'memo' });
  }
  quick.emit('click');
  await check(null, '無回答');
  assert.ok(load().quick.classList.contains('active'));
  for (const value of ['0', '100', '']) {
    input.value = value;
    input.emit('input');
    await check(value || null);
  }
  es.emit('state', { session_id: 's', turn_id: 1, status: 'submitted', screen,
    response: { answers: [{ id: 'q', answer: { value: '0', unit: '人', quick: null } }] } });
  assert.equal(input.value, '0');
  assert.ok(input.disabled);
});

test('number questions accept signed values and optional bounds without changing digits', async () => {
  let posted;
  const { env, byId, getEventSource } = createMockEnv(async (_, init) => {
    posted = JSON.parse(init.body).answers;
    return { ok: false, status: 400 };
  });
  const app = appModule.createApp(env);
  app.init();
  const questions = [{ min: -10 }, { max: 0 }, {}].map((bounds, i) => ({
    id: String(i), text: '差額', number: { unit: '円', ...bounds },
  }));
  getEventSource().emit('state', { status: 'awaiting_input', turn_id: 1, screen: { questions } });
  const root = byId.get('questions-container');
  assert.match(root.textContent, /-10 円以上/);
  assert.match(root.textContent, /0 円以下/);
  const values = ['-10', '-001', '999999999999999'];
  root.querySelectorAll('.question-input').forEach((input, i) => { input.value = values[i]; });
  await app.submitResponse();
  assert.deepEqual(Object.values(posted).map(answer => answer.value), values);
});

test('multiple choices preserve supplement and exclude quick replies', async () => {
  let posted;
  const { env, byId, getEventSource } = createMockEnv(async (_, init) => {
    posted = JSON.parse(init.body);
    return { ok: false, status: 400 };
  });
  const app = appModule.createApp(env);
  app.init();
  const screen = { title: 'T', questions: [{ id: 'q', text: 'Pick', multiple: true, options: ['A,B', 'B', 'C\nD'] }] };
  const es = getEventSource();
  es.emit('state', { status: 'awaiting_input', turn_id: 1, screen });
  const card = byId.get('questions-container').querySelector('.question-card');
  const input = card.querySelector('.question-input');
  const [a, , c] = card.querySelectorAll('.option-btn');
  const delegate = card.querySelectorAll('.helper-btn')[2];
  async function check(selected, supplement, quick = null) {
    await app.submitResponse();
    assert.deepEqual(posted.answers.q, { selected, supplement, quick });
  }
  await check([], '');
  input.value = 'memo';
  await check([], 'memo');
  a.emit('click', { detail: 0 });
  c.emit('click', { detail: 0 });
  assert.equal(a.getAttribute('aria-pressed'), 'true');
  assert.ok(!a.blurred);
  await check(['A,B', 'C\nD'], 'memo');
  c.emit('click', {});
  await check(['A,B'], 'memo');
  delegate.emit('click', {});
  await check([], 'memo', 'おまかせ');
  c.emit('click', {});
  await check(['C\nD'], 'memo');
  const answer = { selected: ['A,B'], supplement: 'saved', quick: null };
  es.emit('state', { status: 'submitted', turn_id: 1, screen, response: { answers: [{ id: 'q', answer }], note: '' } });
  assert.equal(input.value, 'saved');
  assert.equal(a.getAttribute('aria-pressed'), 'true');
  assert.equal(c.getAttribute('aria-pressed'), 'false');
});

test('explicit matrix rows toggle independently, submit blanks and lock alongside ordinary questions', async () => {
  let sent;
  const { env, byId, getEventSource } = createMockEnv(async (_, init) => {
    sent = JSON.parse(init.body);
    return { ok: true, status: 200 };
  });
  const app = appModule.createApp(env);
  app.init();
  const options = ['採用', '保留', '却下'];
  const questions = ['z', 'b', 'a'].map(id => ({ id, text: '同名の提案', matrix: 'plans', options }));
  questions.push({ id: 'normal', text: '別件', options });
  getEventSource().emit('state', { status: 'awaiting_input', turn_id: 1, screen: { title: '判断', questions } });
  const root = byId.get('questions-container');
  assert.equal(root.querySelectorAll('.question-matrix').length, 1);
  const rows = root.querySelectorAll('.matrix-row');
  assert.equal(rows.length, 3);
  assert.equal(root.querySelectorAll('.helper-group').length, 1);
  const buttons = rows.map(row => row.querySelectorAll('.option-btn'));
  buttons[0][0].emit('click');
  buttons[1][2].emit('click');
  buttons[1][1].emit('click');
  buttons[2][2].emit('click');
  buttons[2][2].emit('click');
  assert.equal(buttons[1][2].getAttribute('aria-pressed'), 'false');
  assert.equal(buttons[1][1].getAttribute('aria-pressed'), 'true');
  await app.submitResponse();
  assert.deepEqual(sent.answers, { z: '採用', b: '保留', a: '', normal: '' });
  assert.ok(buttons.flat().every(button => button.disabled));
});

test('matrix choices preserve distinct labels even when JS trim would merge them', async () => {
  let sent;
  const { env, byId, getEventSource } = createMockEnv(async (_, init) => {
    sent = JSON.parse(init.body);
    return { ok: true, status: 200 };
  });
  const app = appModule.createApp(env);
  app.init();
  const options = ['A', '\uFEFFA'];
  const questions = [{ id: 'q', text: '長い項目名'.repeat(50), matrix: 'plans', options }];
  getEventSource().emit('state', { status: 'awaiting_input', turn_id: 1, screen: { title: '判断', questions } });
  const buttons = byId.get('questions-container').querySelectorAll('.option-btn');
  buttons[1].emit('click');
  assert.deepEqual(buttons.map(b => b.getAttribute('aria-pressed')), ['false', 'true']);
  await app.submitResponse();
  assert.equal(sent.answers.q, options[1]);
});

test('ranking distinguishes blank, confirmed order, moves and quick replies across reload and submission', async () => {
  const storage = tabStore();
  const options = ['A,B', 'B', 'C'];
  const screen = { title: 'T', questions: [{ id: 'r', text: 'Rank', ranking: true, options }] };
  const state = { session_id: 's', turn_id: 1, screen };
  function load() {
    let posted;
    const { env, byId, getEventSource } = createMockEnv(async (_, init) => {
      posted = JSON.parse(init.body);
      return { ok: false, status: 400 };
    });
    env.window.sessionStorage = storage;
    const app = appModule.createApp(env);
    app.init();
    const es = getEventSource();
    es.emit('state', { ...state, status: 'awaiting_input' });
    const root = byId.get('questions-container');
    return { es, root, async check(selected, quick = null) {
      await app.submitResponse();
      assert.deepEqual(posted.answers.r, { selected, quick, supplement: 'memo' });
    } };
  }
  const first = load();
  first.root.querySelector('.question-input').value = 'memo';
  await first.check([]);
  const toggle = first.root.querySelector('.rank-toggle');
  toggle.emit('click');
  await first.check(options);
  toggle.emit('click');
  await first.check([]);
  const up = first.root.querySelectorAll('.rank-up');
  up[2].emit('click', { detail: 0 });
  assert.ok(up[1].focused);
  up[1].emit('click', { detail: 0 });
  const order = ['C', 'A,B', 'B'];
  await first.check(order);
  const { es, root, check } = load();
  await check(order);
  const labels = () => Array.from(root.querySelectorAll('.rank-label'), el => el.textContent);
  assert.deepEqual(labels(), ['1位 C', '2位 A,B', '3位 B']);
  const down = root.querySelectorAll('.rank-down');
  down[0].emit('click');
  down[1].emit('click');
  await check(options);
  root.querySelectorAll('.helper-btn')[2].emit('click');
  await check([], 'おまかせ');
  down[0].emit('click');
  await check(['B', 'A,B', 'C']);
  const answer = { selected: order, quick: null, supplement: '' };
  es.emit('state', { ...state, status: 'submitted', response: { answers: [{ id: 'r', answer }], note: '' } });
  assert.deepEqual(labels(), ['1位 C', '2位 A,B', '3位 B']);
  assert.ok(down.every(btn => btn.disabled));
});

test('rating toggles scores and quick replies, restores draft and locks accepted score', async () => {
  const storage = tabStore();
  let sent;
  function load() {
    const { env, byId, getEventSource } = createMockEnv(async (_, init) => {
      sent = JSON.parse(init.body);
      return { ok: false, status: 400 };
    });
    env.window.sessionStorage = storage;
    const app = appModule.createApp(env);
    app.init();
    const screen = { title: 'T', questions: [
      { id: 'q', text: '評価', rating: { 1: '低', 5: '高' } },
      { id: 'ordinary', text: '数字', options: ['1','2','3','4','5'] },
    ] };
    const state = { session_id: 's', turn_id: 1, screen };
    const es = getEventSource();
    es.emit('state', { ...state, status: 'awaiting_input' });
    const [card, ordinary] = byId.get('questions-container').querySelectorAll('.question-card');
    assert.ok(!ordinary.querySelector('.rating-scale'));
    assert.ok(!ordinary.querySelector('.question-input').hidden);
    assert.equal(card.querySelector('.rating-scale').textContent, '1＝低、5＝高');
    assert.ok(card.querySelector('.question-input').hidden);
    const scores = card.querySelectorAll('.option-btn');
    assert.equal(scores[0].getAttribute('aria-label'), '1点');
    assert.ok(card.querySelector('.rating-options').getAttribute('aria-label').includes('1＝低、5＝高'));
    assert.deepEqual(scores.map(b => b.textContent), ['1','2','3','4','5']);
    return { app, scores, quick: card.querySelector('.helper-btn'), es, state };
  }
  const { app, scores, quick } = load();
  for (const [btn, expected] of [[null, ''], [scores[0], '1'], [scores[2], '3'],
    [scores[2], ''], [scores[4], '5'], [quick, '詳しく'], [scores[2], '3']]) {
    btn?.emit('click', { detail: 0 });
    await app.submitResponse();
    assert.equal(sent.answers.q, expected);
    for (const b of [...scores, quick]) assert.equal(b.getAttribute('aria-pressed'), String(b.textContent === expected));
  }
  const restored = load();
  assert.equal(restored.scores[2].getAttribute('aria-pressed'), 'true');
  restored.es.emit('state', { ...restored.state, status: 'submitted', response: { answers: [{ id: 'q', answer: '1' }] } });
  assert.equal(restored.scores[0].getAttribute('aria-pressed'), 'true');
  assert.ok(restored.scores[0].disabled);
});
