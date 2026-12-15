'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const sanitizeModule = require('../../web/sanitize.js');
const { createMockEnv } = require('./helpers/dom');
const { createTabsDom, createTabsWorkspaceEnv } = require('./helpers/panels');

test('steps: style.css scopes .steps > li styling and uses counter(list-item) without custom counters', () => {
  const css = fs.readFileSync(path.join(__dirname, '..', '..', 'web', 'style.css'), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '');

  const beforeMatch = /\.body-content\s+ol\.steps\s*>\s*li::before\s*\{([^}]*)\}/.exec(css);
  assert.ok(beforeMatch, '.body-content ol.steps > li::before rule should exist');
  assert.match(beforeMatch[1], /content:\s*counter\(list-item\)/);

  assert.doesNotMatch(css, /counter-reset\s*:/, 'steps must use native list-item counter instead of counter-reset');
  assert.doesNotMatch(css, /\.steps\s+li\b/, 'steps item rules must be direct-child scoped (.steps > li), never descendant (.steps li)');
});

test('steps: sanitizeBodyHtml preserves class="steps paged" and strips author-supplied data-steps-ready and data-step-active attributes', () => {
  const { TabsNode, doc, parseHtmlToNode } = createTabsDom();
  const prevDOMParser = globalThis.DOMParser;
  globalThis.DOMParser = class MockDOMParser {
    parseFromString(html) {
      const body = new TabsNode(1, 'BODY');
      parseHtmlToNode(html, body, doc);
      return { body };
    }
  };

  let fragment;
  try {
    const html = `
      <ol class="steps paged" start="3" data-steps-ready data-custom="x" onclick="alert(1)">
        <li data-step-active data-step-number="99"><h4>手順A</h4><p>説明A</p></li>
        <li data-step-active="true"><p>説明B</p><script>alert(2)</script></li>
      </ol>
    `;
    const { env } = createMockEnv();
    fragment = sanitizeModule.sanitizeBodyHtml(html, env.document);
  } finally {
    if (prevDOMParser === undefined) delete globalThis.DOMParser;
    else globalThis.DOMParser = prevDOMParser;
  }

  const elements = (node) => (node.childNodes || []).filter((c) => c.nodeType === 1);
  const steps = elements(fragment)[0];
  assert.ok(steps, 'sanitized fragment must contain <ol>');
  assert.equal(steps.tagName, 'OL');
  assert.equal(steps.getAttribute('class'), 'steps paged');
  assert.equal(steps.getAttribute('start'), '3');
  assert.equal(steps.getAttribute('onclick'), null, 'event handlers must be stripped');
  assert.equal(steps.hasAttribute('data-steps-ready'), false, 'author data-steps-ready must be stripped');
  assert.equal(steps.hasAttribute('data-custom'), false, 'all author data-* attributes must be stripped');

  const items = elements(steps);
  assert.equal(items.length, 2);
  assert.equal(items[0].tagName, 'LI');
  assert.equal(items[0].hasAttribute('data-step-active'), false, 'author data-step-active must be stripped');
  assert.equal(items[0].hasAttribute('data-step-number'), false, 'author data-step-number must be stripped');
  assert.equal(items[1].hasAttribute('data-step-active'), false, 'author data-step-active must be stripped');
  assert.equal(
    elements(items[1]).some((el) => el.tagName === 'SCRIPT'),
    false,
    'scripts inside paged steps must be stripped',
  );
});

test('steps: renderNew enhances multi-step paged ol with .step-nav, active state, start numbering, and skips static/single-step ol idempotently', () => {
  const html = `
    <ol id="paged-steps" class="steps paged" start="3">
      <li id="is-1"><h4>準備</h4><p>手順3</p></li>
      <li id="is-2"><h4>実行</h4><p>手順4</p></li>
      <li id="is-3"><h4>確認</h4><p>手順5</p></li>
    </ol>
    <ol id="static-steps" class="steps">
      <li id="ss-1"><p>静的1</p></li>
      <li id="ss-2"><p>静的2</p></li>
    </ol>
    <ol id="single-steps" class="steps paged">
      <li id="single-1"><p>単独ステップ</p></li>
    </ol>
  `;

  const env = createTabsWorkspaceEnv(html);
  assert.equal(env.stepsApi.renderNew(env.body), 1, 'only multi-step paged ol should be enhanced');

  const paged = env.body.querySelector('#paged-steps');
  assert.equal(paged.hasAttribute('data-steps-ready'), true);

  const nav = paged.children[0];
  assert.ok(nav && nav.classList.contains('step-nav'), '.step-nav must be inserted as the first child element');
  assert.equal(nav.getAttribute('role'), 'group');
  assert.equal(nav.querySelectorAll('img, svg').length, 0, '.step-nav must never create img or svg');
  assert.equal(nav.children.length, 3);

  const [prevBtn, countEl, nextBtn] = nav.children;
  assert.equal(prevBtn.classList.contains('step-nav-btn'), true);
  assert.equal(prevBtn.textContent, '前へ');
  assert.equal(prevBtn.disabled, true);
  assert.equal(countEl.classList.contains('step-count'), true);
  assert.equal(countEl.textContent, '1 / 3');
  assert.equal(nextBtn.classList.contains('step-nav-btn'), true);
  assert.equal(nextBtn.textContent, '次へ');
  assert.equal(nextBtn.disabled, false);

  const items = paged.children.slice(1);
  assert.equal(items.length, 3);
  assert.equal(
    JSON.stringify(items.map((li) => li.hasAttribute('data-step-active'))),
    JSON.stringify([true, false, false]),
    'only the first li receives data-step-active initially',
  );
  assert.equal(
    JSON.stringify(items.map((li) => li.getAttribute('aria-current'))),
    JSON.stringify(['step', null, null]),
  );
  assert.equal(
    JSON.stringify(items.map((li) => li.getAttribute('data-step-number'))),
    JSON.stringify(['3', '4', '5']),
    'data-step-number must respect start="3" in document order',
  );

  // Static <ol class="steps"> and single-step <ol class="steps paged"> are left untouched
  const staticOl = env.body.querySelector('#static-steps');
  assert.equal(staticOl.hasAttribute('data-steps-ready'), false);
  assert.equal(staticOl.querySelector('.step-nav'), null);
  assert.equal(env.body.querySelector('#ss-1').hasAttribute('data-step-active'), false);
  assert.equal(env.body.querySelector('#ss-1').hasAttribute('data-step-number'), false);

  const singleOl = env.body.querySelector('#single-steps');
  assert.equal(singleOl.hasAttribute('data-steps-ready'), false);
  assert.equal(singleOl.querySelector('.step-nav'), null);
  assert.equal(env.body.querySelector('#single-1').hasAttribute('data-step-active'), false);
  assert.equal(env.body.querySelector('#single-1').hasAttribute('data-step-number'), false);

  // Re-running renderNew / enhanceContainer is idempotent and preserves state
  nextBtn.emit('click', {});
  assert.equal(countEl.textContent, '2 / 3');
  assert.equal(env.stepsApi.renderNew(env.body), 0);
  assert.equal(env.stepsApi.enhanceContainer(paged, env.doc), false);
  assert.equal(
    paged.children.filter((c) => c.classList.contains('step-nav')).length,
    1,
    '.step-nav must not be duplicated',
  );
  assert.equal(
    JSON.stringify(items.map((li) => li.hasAttribute('data-step-active'))),
    JSON.stringify([false, true, false]),
    're-running renderNew must not reset the active step',
  );
});

test('steps: clicking next and prev buttons updates active step, aria-current, .step-count, and disabled states without wrapping', () => {
  const html = `
    <ol id="nav-steps" class="steps paged">
      <li><p>ステップ1</p></li>
      <li><p>ステップ2</p></li>
      <li><p>ステップ3</p></li>
    </ol>
  `;

  const env = createTabsWorkspaceEnv(html);
  assert.equal(env.stepsApi.renderNew(env.body), 1);

  const container = env.body.querySelector('#nav-steps');
  const [prevBtn, countEl, nextBtn] = container.children[0].children;
  const items = container.children.slice(1);

  const activeFlags = () => JSON.stringify(items.map((li) => li.hasAttribute('data-step-active')));
  const ariaCurrents = () => JSON.stringify(items.map((li) => li.getAttribute('aria-current')));

  assert.equal(activeFlags(), JSON.stringify([true, false, false]));
  assert.equal(ariaCurrents(), JSON.stringify(['step', null, null]));
  assert.equal(countEl.textContent, '1 / 3');
  assert.equal(prevBtn.disabled, true);
  assert.equal(prevBtn.hasAttribute('disabled'), true);
  assert.equal(nextBtn.disabled, false);
  assert.equal(nextBtn.hasAttribute('disabled'), false);

  // Clicking prev at the beginning must not wrap or change state
  prevBtn.emit('click', {});
  assert.equal(activeFlags(), JSON.stringify([true, false, false]));
  assert.equal(ariaCurrents(), JSON.stringify(['step', null, null]));
  assert.equal(countEl.textContent, '1 / 3');
  assert.equal(prevBtn.disabled, true);
  assert.equal(nextBtn.disabled, false);

  // Step 1 -> Step 2
  nextBtn.emit('click', {});
  assert.equal(activeFlags(), JSON.stringify([false, true, false]));
  assert.equal(ariaCurrents(), JSON.stringify([null, 'step', null]));
  assert.equal(countEl.textContent, '2 / 3');
  assert.equal(prevBtn.disabled, false);
  assert.equal(prevBtn.hasAttribute('disabled'), false);
  assert.equal(nextBtn.disabled, false);
  assert.equal(nextBtn.hasAttribute('disabled'), false);

  // Step 2 -> Step 3
  nextBtn.emit('click', {});
  assert.equal(activeFlags(), JSON.stringify([false, false, true]));
  assert.equal(ariaCurrents(), JSON.stringify([null, null, 'step']));
  assert.equal(countEl.textContent, '3 / 3');
  assert.equal(prevBtn.disabled, false);
  assert.equal(nextBtn.disabled, true);
  assert.equal(nextBtn.hasAttribute('disabled'), true);

  // Clicking next at the end must not wrap or change state
  nextBtn.emit('click', {});
  assert.equal(activeFlags(), JSON.stringify([false, false, true]));
  assert.equal(ariaCurrents(), JSON.stringify([null, null, 'step']));
  assert.equal(countEl.textContent, '3 / 3');
  assert.equal(prevBtn.disabled, false);
  assert.equal(nextBtn.disabled, true);

  // Step 3 -> Step 2
  prevBtn.emit('click', {});
  assert.equal(activeFlags(), JSON.stringify([false, true, false]));
  assert.equal(ariaCurrents(), JSON.stringify([null, 'step', null]));
  assert.equal(countEl.textContent, '2 / 3');
  assert.equal(prevBtn.disabled, false);
  assert.equal(nextBtn.disabled, false);
});

test('steps: index.html loads /steps.js after /tabs.js and before comments, draw, and app', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', '..', 'web', 'index.html'), 'utf8');
  const tabsAt = html.indexOf('src="/tabs.js"');
  const stepsAt = html.indexOf('src="/steps.js"');
  const commentsAt = html.indexOf('src="/comments.js"');
  const drawAt = html.indexOf('src="/draw.js"');
  const appAt = html.indexOf('src="/app.js"');
  assert.ok(tabsAt >= 0, 'index.html should load /tabs.js');
  assert.ok(stepsAt >= 0, 'index.html should load /steps.js');
  assert.ok(stepsAt > tabsAt, '/steps.js loads after /tabs.js');
  assert.ok(commentsAt > stepsAt, '/steps.js loads before /comments.js');
  assert.ok(drawAt > stepsAt, '/steps.js loads before /draw.js');
  assert.ok(appAt > stepsAt, '/steps.js loads before /app.js');
});

test('steps: .step-nav controls are excluded from comment text offsets before and after enhancement', async () => {
  const html = [
    '<p>前文テキスト</p>',
    '<ol class="steps paged">',
    '  <li><h4>手順1</h4><p>ステップ1本文</p></li>',
    '  <li><h4>手順2</h4><p>ステップ2本文</p></li>',
    '</ol>',
    '<p>後文テキスト</p>',
  ].join('\n');

  const env = createTabsWorkspaceEnv(html);
  env.commentsApi.update({ session_id: 's1', turn_id: 1, status: 'awaiting_input', threads: [] });

  const introNode = env.textNodesWith('前文テキスト')[0];
  const step1Node = env.textNodesWith('ステップ1本文')[0];
  const outroNode = env.textNodesWith('後文テキスト')[0];

  const baselineStep1 = await env.measureSelection(step1Node, 0, step1Node, step1Node.length);
  const baselineOutro = await env.measureSelection(outroNode, 0, outroNode, outroNode.length);
  const baselineCrossNav = await env.measureSelection(introNode, 0, step1Node, step1Node.length);

  assert.equal(env.stepsApi.renderNew(env.body), 1);
  const stepNav = env.body.querySelector('.step-nav');
  assert.ok(stepNav, '.step-nav should be inserted');

  const afterStep1 = await env.measureSelection(step1Node, 0, step1Node, step1Node.length);
  const afterOutro = await env.measureSelection(outroNode, 0, outroNode, outroNode.length);
  const afterCrossNav = await env.measureSelection(introNode, 0, step1Node, step1Node.length);

  assert.deepEqual(afterStep1, baselineStep1, 'active step offset must stay invariant after .step-nav insertion');
  assert.deepEqual(afterOutro, baselineOutro, 'trailing prose offset must stay invariant after .step-nav insertion');
  assert.deepEqual(afterCrossNav, baselineCrossNav, 'selection crossing .step-nav must exclude navigation labels');
  assert.equal(
    afterCrossNav.quote.includes('前へ') || afterCrossNav.quote.includes('次へ'),
    false,
    'quote must never include .step-nav button labels',
  );

  // Moving to step 2 keeps trailing prose offsets invariant and excludes .step-nav from highlights
  stepNav.children[2].emit('click', {});
  const afterSwitchOutro = await env.measureSelection(outroNode, 0, outroNode, outroNode.length);
  assert.deepEqual(afterSwitchOutro, baselineOutro);

  env.commentsApi.update({
    session_id: 's1',
    turn_id: 1,
    status: 'awaiting_input',
    threads: [{ ...baselineOutro, messages: ['ここは？'] }],
  });
  const ranges = env.registry.get('questions').ranges;
  assert.equal(ranges.length, 1);
  assert.equal(ranges[0].startNode, outroNode);
  assert.equal(ranges[0].startOffset, 0);
  assert.equal(ranges[0].endOffset, outroNode.length);
});

test('steps: captureSelection rejects selections covering hidden steps while allowing active step selections', async () => {
  const html = [
    '<p>導入</p>',
    '<ol class="steps paged">',
    '  <li><h3>手順1</h3><p>表示ステップ</p></li>',
    '  <li><h3>手順2</h3><p>非表示ステップ</p></li>',
    '</ol>',
    '<p>結び</p>',
  ].join('\n');

  const env = createTabsWorkspaceEnv(html);
  assert.equal(env.stepsApi.renderNew(env.body), 1);
  env.commentsApi.update({ session_id: 's1', turn_id: 1, status: 'awaiting_input', threads: [] });

  const introNode = env.textNodesWith('導入')[0];
  const visibleNode = env.textNodesWith('表示ステップ')[0];
  const hiddenNode = env.textNodesWith('非表示ステップ')[0];
  const outroNode = env.textNodesWith('結び')[0];

  // Valid selection wholly within the active step
  env.setRangeSelection(visibleNode, 0, visibleNode, visibleNode.length);
  assert.equal(env.getEl('comment-detail').hidden, false);
  assert.equal(env.getEl('comment-write').hidden, false);
  assert.equal(env.getEl('comment-bar').hidden, false);

  // Cross-step selections covering the hidden step must all be rejected
  for (const [startNode, startOff, endNode, endOff, label] of [
    [introNode, 0, outroNode, outroNode.length, 'intro to outro across paged steps'],
    [visibleNode, 0, outroNode, outroNode.length, 'active step across hidden step to outro'],
    [introNode, 0, hiddenNode, hiddenNode.length, 'intro into hidden step'],
    [hiddenNode, 0, hiddenNode, hiddenNode.length, 'inside hidden step'],
  ]) {
    env.setRangeSelection(startNode, startOff, endNode, endOff);
    assert.equal(env.getEl('comment-detail').hidden, true, `${label}: comment-detail must stay hidden`);
    assert.equal(env.getEl('comment-write').hidden, true, `${label}: comment-write must stay hidden`);
    assert.equal(env.getEl('comment-bar').hidden, true, `${label}: comment-bar must stay hidden`);
  }

  // Clicking Next flips which step is selectable
  const nextBtn = env.body.querySelector('.step-nav').children[2];
  nextBtn.emit('click', {});

  env.setRangeSelection(visibleNode, 0, visibleNode, visibleNode.length);
  assert.equal(env.getEl('comment-detail').hidden, true, 'now-hidden first step cannot be selected');

  const step2Sel = await env.measureSelection(hiddenNode, 0, hiddenNode, hiddenNode.length);
  assert.equal(step2Sel.quote, '非表示ステップ');
});

test('steps: openSheet dispatches rikaito:reveal with detail.anchor for a hidden-step thread and not for openSheet(null)', async () => {
  const html = [
    '<p>先頭</p>',
    '<ol class="steps paged">',
    '  <li><h3>手順1</h3><p>表の文章</p></li>',
    '  <li><h3>手順2</h3><p>隠れた文章</p></li>',
    '</ol>',
  ].join('\n');

  const env = createTabsWorkspaceEnv(html);
  assert.equal(env.stepsApi.renderNew(env.body), 1);
  env.commentsApi.update({ session_id: 's1', turn_id: 1, status: 'awaiting_input', threads: [] });

  const visibleNode = env.textNodesWith('表の文章')[0];
  const hiddenNode = env.textNodesWith('隠れた文章')[0];
  const [prevBtn, , nextBtn] = env.body.querySelector('.step-nav').children;

  // Measure offsets while each step is active
  const visibleThread = { ...(await env.measureSelection(visibleNode, 0, visibleNode, visibleNode.length)), messages: ['表への質問'] };
  nextBtn.emit('click', {});
  const hiddenThread = { ...(await env.measureSelection(hiddenNode, 0, hiddenNode, hiddenNode.length)), messages: ['隠れた質問'] };
  prevBtn.emit('click', {});

  // 1-thread inbox click calls openSheet(hiddenThread) -> dispatches rikaito:reveal with anchor
  env.commentsApi.update({ session_id: 's1', turn_id: 1, status: 'awaiting_input', threads: [hiddenThread] });
  env.dispatchedEvents.length = 0;
  env.getEl('comment-inbox').onclick();
  assert.equal(env.sheet.open, true);
  const revealEvents1 = env.dispatchedEvents.filter((e) => e.type === 'rikaito:reveal');
  assert.equal(revealEvents1.length, 1);
  assert.equal(revealEvents1[0].detail.anchor, hiddenNode);
  env.sheet.close();

  // 2-thread inbox click calls openSheet(null) -> must NOT dispatch rikaito:reveal
  prevBtn.emit('click', {});
  env.commentsApi.update({ session_id: 's1', turn_id: 1, status: 'awaiting_input', threads: [visibleThread, hiddenThread] });
  env.dispatchedEvents.length = 0;
  env.getEl('comment-inbox').onclick();
  assert.equal(env.sheet.open, true);
  assert.equal(
    env.dispatchedEvents.filter((e) => e.type === 'rikaito:reveal').length,
    0,
    'openSheet(null) must not dispatch rikaito:reveal',
  );

  // Choosing the hidden-step thread from the list calls openSheet(hiddenThread) -> dispatches rikaito:reveal
  env.getEl('comment-history').children[1].onclick();
  const revealEvents2 = env.dispatchedEvents.filter((e) => e.type === 'rikaito:reveal');
  assert.equal(revealEvents2.length, 1);
  assert.equal(revealEvents2[0].detail.anchor, hiddenNode);
});

test('steps: rikaito:reveal activates the target step and opens both outer and inner steps for nested paged ol', () => {
  const html = `
    <ol id="outer-steps" class="steps paged">
      <li id="outer-s1"><h3>外側1</h3><p>表の内容</p></li>
      <li id="outer-s2">
        <h3>外側2</h3>
        <ol id="inner-steps" class="steps paged">
          <li id="inner-s1"><h3>内側1</h3><p>内側表</p></li>
          <li id="inner-s2"><h3>内側2</h3><p id="deep-step-target">深いアンカー</p></li>
        </ol>
      </li>
    </ol>
  `;
  const env = createTabsWorkspaceEnv(html);
  assert.equal(env.stepsApi.renderNew(env.body), 2);

  const outer = env.body.querySelector('#outer-steps');
  const outerS1 = env.body.querySelector('#outer-s1');
  const outerS2 = env.body.querySelector('#outer-s2');
  const inner = env.body.querySelector('#inner-steps');
  const innerS1 = env.body.querySelector('#inner-s1');
  const innerS2 = env.body.querySelector('#inner-s2');
  const deepEl = env.body.querySelector('#deep-step-target');

  assert.equal(outerS1.hasAttribute('data-step-active'), true);
  assert.equal(outerS2.hasAttribute('data-step-active'), false);
  assert.equal(innerS1.hasAttribute('data-step-active'), true);
  assert.equal(innerS2.hasAttribute('data-step-active'), false);

  env.window.dispatchEvent(new env.CustomEventMock('rikaito:reveal', { detail: { anchor: deepEl } }));

  assert.equal(outerS1.hasAttribute('data-step-active'), false);
  assert.equal(outerS2.hasAttribute('data-step-active'), true, 'outer target step must open');
  assert.equal(outerS2.getAttribute('aria-current'), 'step');
  assert.equal(outer.children[0].children[1].textContent, '2 / 2');
  assert.equal(outer.children[0].children[0].disabled, false);
  assert.equal(outer.children[0].children[2].disabled, true);

  assert.equal(innerS1.hasAttribute('data-step-active'), false);
  assert.equal(innerS2.hasAttribute('data-step-active'), true, 'inner target step must also open');
  assert.equal(innerS2.getAttribute('aria-current'), 'step');
  assert.equal(inner.children[0].children[1].textContent, '2 / 2');

  // Text node anchor directly inside a paged step also activates its step
  const outer1Text = env.textNodesWith('表の内容')[0];
  env.window.dispatchEvent(new env.CustomEventMock('rikaito:reveal', { detail: { anchor: outer1Text } }));
  assert.equal(outerS1.hasAttribute('data-step-active'), true);
  assert.equal(outerS2.hasAttribute('data-step-active'), false);
  assert.equal(outer.children[0].children[1].textContent, '1 / 2');
});

test('steps: opening a thread spanning from outside paged steps into step 1 from inbox reveals step 1', async () => {
  const html = [
    '<p>外側の導入段落</p>',
    '<ol id="cross-steps" class="steps paged">',
    '  <li id="cross-s1"><h3>手順1</h3><p>先頭ステップ本文</p></li>',
    '  <li id="cross-s2"><h3>手順2</h3><p>二番目ステップ本文</p></li>',
    '</ol>',
  ].join('\n');

  const env = createTabsWorkspaceEnv(html);
  assert.equal(env.stepsApi.renderNew(env.body), 1);
  env.commentsApi.update({ session_id: 's1', turn_id: 1, status: 'awaiting_input', threads: [] });

  const introNode = env.textNodesWith('外側の導入段落')[0];
  const s1BodyNode = env.textNodesWith('先頭ステップ本文')[0];
  const s2BodyNode = env.textNodesWith('二番目ステップ本文')[0];
  const s1 = env.body.querySelector('#cross-s1');
  const s2 = env.body.querySelector('#cross-s2');
  const [prevBtn, countEl, nextBtn] = env.body.querySelector('#cross-steps').children[0].children;

  const crossThread = {
    ...(await env.measureSelection(introNode, 0, s1BodyNode, s1BodyNode.length)),
    messages: ['跨ぎの質問'],
  };
  assert.equal(crossThread.quote.includes('外側の導入段落'), true);
  assert.equal(crossThread.quote.includes('先頭ステップ本文'), true);

  nextBtn.emit('click', {});
  assert.equal(s1.hasAttribute('data-step-active'), false);
  assert.equal(s2.hasAttribute('data-step-active'), true);

  const step2Thread = {
    ...(await env.measureSelection(s2BodyNode, 0, s2BodyNode, s2BodyNode.length)),
    messages: ['手順2の質問'],
  };

  env.commentsApi.update({
    session_id: 's1',
    turn_id: 1,
    status: 'awaiting_input',
    threads: [crossThread, step2Thread],
  });

  env.dispatchedEvents.length = 0;
  env.getEl('comment-inbox').onclick();
  assert.equal(env.sheet.open, true);
  assert.equal(s1.hasAttribute('data-step-active'), false, 'opening the thread list alone must not switch steps');

  env.getEl('comment-history').children[0].onclick();
  const revealEvents = env.dispatchedEvents.filter((e) => e.type === 'rikaito:reveal');
  assert.equal(revealEvents.length, 1);
  assert.equal(
    s1.contains(revealEvents[0].detail.anchor),
    true,
    'anchor must prioritize the hidden step segment over the outside start segment',
  );
  assert.equal(s1.hasAttribute('data-step-active'), true, 'step 1 must be revealed when opening the spanning thread');
  assert.equal(s2.hasAttribute('data-step-active'), false);
  assert.equal(countEl.textContent, '1 / 2');
  assert.equal(prevBtn.disabled, true);
  assert.equal(nextBtn.disabled, false);
});

test('steps: openSheet dispatches rikaito:reveal synchronously before renderSheet updates comment-history DOM', async () => {
  const html = [
    '<ol class="steps paged">',
    '  <li id="ord-s1"><h3>手順1</h3><p>表のテキスト</p></li>',
    '  <li id="ord-s2"><h3>手順2</h3><p>非表示のテキスト</p></li>',
    '</ol>',
  ].join('\n');

  const env = createTabsWorkspaceEnv(html);
  assert.equal(env.stepsApi.renderNew(env.body), 1);
  env.commentsApi.update({ session_id: 's1', turn_id: 1, status: 'awaiting_input', threads: [] });

  const s1Node = env.textNodesWith('表のテキスト')[0];
  const s2Node = env.textNodesWith('非表示のテキスト')[0];
  const [prevBtn, , nextBtn] = env.body.querySelector('.step-nav').children;

  const visibleThread = {
    ...(await env.measureSelection(s1Node, 0, s1Node, s1Node.length)),
    messages: ['手順1への質問'],
  };
  nextBtn.emit('click', {});
  const hiddenThread = {
    ...(await env.measureSelection(s2Node, 0, s2Node, s2Node.length)),
    messages: ['手順2への質問'],
  };
  prevBtn.emit('click', {});

  env.commentsApi.update({
    session_id: 's1',
    turn_id: 1,
    status: 'awaiting_input',
    threads: [visibleThread, hiddenThread],
  });

  env.getEl('comment-inbox').onclick();
  assert.equal(env.sheet.open, true);
  const history = env.getEl('comment-history');
  assert.equal(history.children.length, 2, 'thread list should show two thread buttons');

  const s2 = env.body.querySelector('#ord-s2');
  const observations = [];
  env.window.addEventListener('rikaito:reveal', (ev) => {
    observations.push({
      anchor: ev.detail && ev.detail.anchor,
      stepActiveDuringEvent: s2.hasAttribute('data-step-active'),
      blockquotesDuringEvent: history.querySelectorAll('blockquote').length,
      listButtonsDuringEvent: history.querySelectorAll('button').length,
      historyTextDuringEvent: history.textContent,
    });
  });

  history.children[1].onclick();

  assert.equal(observations.length, 1);
  assert.equal(observations[0].anchor, s2Node);
  assert.equal(
    observations[0].stepActiveDuringEvent,
    true,
    'steps.js listener activates the hidden step synchronously during rikaito:reveal',
  );
  assert.equal(
    observations[0].blockquotesDuringEvent,
    0,
    'renderSheet must not have rendered the thread blockquote when rikaito:reveal fires',
  );
  assert.equal(
    observations[0].listButtonsDuringEvent,
    2,
    'thread list buttons must still be in #comment-history when rikaito:reveal fires',
  );
  assert.equal(
    observations[0].historyTextDuringEvent.includes('手順2への質問'),
    false,
    'thread messages must not yet be rendered when rikaito:reveal fires',
  );

  assert.equal(history.querySelectorAll('blockquote').length, 1);
  assert.equal(history.querySelector('blockquote').textContent, '非表示のテキスト');
  assert.equal(history.textContent.includes('手順2への質問'), true);
});

test('steps: opening a drawing thread on a hidden-step figure from inbox reveals that step', async () => {
  const html = [
    '<ol class="steps paged">',
    '  <li id="fig-s1"><h3>手順1</h3><p>表の文章</p></li>',
    '  <li id="fig-s2">',
    '    <h3>手順2</h3>',
    '    <svg id="hidden-step-svg" viewBox="0 0 100 100"><title>隠れたステップ図</title><rect x="0" y="0" width="50" height="50" /></svg>',
    '    <img id="hidden-step-img" alt="隠れたステップ画像" src="data:image/png;base64,iVBORw0KGgo=" />',
    '  </li>',
    '</ol>',
  ].join('\n');

  const env = createTabsWorkspaceEnv(html);
  assert.equal(env.stepsApi.renderNew(env.body), 1);
  env.commentsApi.update({ session_id: 's1', turn_id: 1, status: 'awaiting_input', threads: [] });

  const s1 = env.body.querySelector('#fig-s1');
  const s2 = env.body.querySelector('#fig-s2');
  const [prevBtn, countEl, nextBtn] = env.body.querySelector('.step-nav').children;
  const svg = env.body.querySelector('#hidden-step-svg');
  const img = env.body.querySelector('#hidden-step-img');
  svg.getBoundingClientRect = () =>
    s2.hasAttribute('data-step-active') ? { left: 10, top: 20, width: 100, height: 80 } : { left: 0, top: 0, width: 0, height: 0 };
  img.getBoundingClientRect = () =>
    s2.hasAttribute('data-step-active') ? { left: 10, top: 120, width: 100, height: 80 } : { left: 0, top: 0, width: 0, height: 0 };

  const s1Text = env.textNodesWith('表の文章')[0];
  const textThread = {
    ...(await env.measureSelection(s1Text, 0, s1Text, s1Text.length)),
    messages: ['表の質問'],
  };
  const svgDrawingThread = {
    start: 0,
    end: 0,
    quote: '隠れたステップ図への描き込み',
    drawing: { target: 0, shapes: [{ kind: 'rect', from: [0.1, 0.1], to: [0.4, 0.4] }] },
    messages: ['図への質問'],
  };
  const drawingThread = {
    start: 0,
    end: 0,
    quote: '隠れたステップ画像への描き込み',
    drawing: { target: 1, shapes: [{ kind: 'rect', from: [0.1, 0.1], to: [0.4, 0.4] }] },
    messages: ['描き込みの質問'],
  };

  const snapshot = {
    session_id: 's1',
    turn_id: 1,
    status: 'awaiting_input',
    threads: [textThread, svgDrawingThread, drawingThread],
  };
  env.commentsApi.update(snapshot);
  env.drawApi.update(snapshot);

  // 1) Open SVG drawing thread from inbox while step 1 is active
  assert.equal(s1.hasAttribute('data-step-active'), true);
  assert.equal(s2.hasAttribute('data-step-active'), false);
  env.dispatchedEvents.length = 0;
  env.getEl('comment-inbox').onclick();
  assert.equal(env.sheet.open, true);
  env.getEl('comment-history').children[1].onclick();

  const revealSvg = env.dispatchedEvents.filter((e) => e.type === 'rikaito:reveal');
  assert.equal(revealSvg.length, 1);
  assert.equal(revealSvg[0].detail.anchor, svg);
  assert.equal(s1.hasAttribute('data-step-active'), false);
  assert.equal(s2.hasAttribute('data-step-active'), true, 'hidden step must become active when opening figure drawing thread');
  assert.equal(s2.getAttribute('aria-current'), 'step');
  assert.equal(countEl.textContent, '2 / 2');
  assert.equal(prevBtn.disabled, false);
  assert.equal(nextBtn.disabled, true);
  const drawLayer = env.body.children.find((c) => c.classList.contains('draw-layer'));
  assert.ok(drawLayer && drawLayer.children.length === 2, 'drawing overlays render in the same pass after reveal');

  env.sheet.close();

  // 2) Switch back to step 1, then open image drawing thread from inbox
  prevBtn.emit('click', {});
  assert.equal(s1.hasAttribute('data-step-active'), true);
  assert.equal(s2.hasAttribute('data-step-active'), false);

  env.dispatchedEvents.length = 0;
  env.getEl('comment-inbox').onclick();
  env.getEl('comment-history').children[2].onclick();

  const revealDraw = env.dispatchedEvents.filter((e) => e.type === 'rikaito:reveal');
  assert.equal(revealDraw.length, 1);
  assert.equal(revealDraw[0].detail.anchor, img);
  assert.equal(s1.hasAttribute('data-step-active'), false);
  assert.equal(s2.hasAttribute('data-step-active'), true, 'hidden step must become active when opening figure drawing thread');
  assert.equal(countEl.textContent, '2 / 2');
});

test('steps: resync invokes rikaitoComments.refresh() and dispatches window resize on initial enhance, next/prev click, and reveal', () => {
  const html = `
    <ol id="resync-steps" class="steps paged">
      <li id="rs1"><h3>手順1</h3><p id="rs1-anchor">内容1</p></li>
      <li id="rs2"><h3>手順2</h3><p id="rs2-anchor">内容2</p></li>
    </ol>
  `;
  const env = createTabsWorkspaceEnv(html);
  env.commentsApi.update({ session_id: 's1', turn_id: 1, status: 'awaiting_input', threads: [] });

  let refreshCalls = 0;
  const origRefresh = env.commentsApi.refresh;
  env.commentsApi.refresh = (...args) => {
    refreshCalls += 1;
    return origRefresh(...args);
  };

  let resizeEvents = 0;
  env.window.addEventListener('resize', () => {
    resizeEvents += 1;
  });

  const resetCounters = () => {
    refreshCalls = 0;
    resizeEvents = 0;
    env.dispatchedEvents.length = 0;
  };

  // 1) Initial enhancement via renderNew
  resetCounters();
  assert.equal(env.stepsApi.renderNew(env.body), 1);
  assert.equal(refreshCalls, 1, 'initial renderNew must call rikaitoComments.refresh()');
  assert.equal(resizeEvents, 1, 'initial renderNew must dispatch window resize');
  assert.equal(env.dispatchedEvents.filter((e) => e.type === 'resize').length, 1);

  const [prevBtn, , nextBtn] = env.body.querySelector('#resync-steps').children[0].children;
  const rs1Anchor = env.body.querySelector('#rs1-anchor');
  const rs2Anchor = env.body.querySelector('#rs2-anchor');

  // 2) Next click switch (step 1 -> step 2)
  resetCounters();
  nextBtn.emit('click', {});
  assert.equal(refreshCalls, 1, 'next button click must call rikaitoComments.refresh()');
  assert.equal(resizeEvents, 1, 'next button click must dispatch window resize');
  assert.equal(env.dispatchedEvents.filter((e) => e.type === 'resize').length, 1);

  // Clicking Next at the end is a no-op
  resetCounters();
  nextBtn.emit('click', {});
  assert.equal(refreshCalls, 0);
  assert.equal(resizeEvents, 0);

  // 3) Prev click switch (step 2 -> step 1)
  resetCounters();
  prevBtn.emit('click', {});
  assert.equal(refreshCalls, 1, 'prev button click must call rikaitoComments.refresh()');
  assert.equal(resizeEvents, 1, 'prev button click must dispatch window resize');
  assert.equal(env.dispatchedEvents.filter((e) => e.type === 'resize').length, 1);

  // Clicking Prev at the beginning is a no-op
  resetCounters();
  prevBtn.emit('click', {});
  assert.equal(refreshCalls, 0);
  assert.equal(resizeEvents, 0);

  // 4) Step switch via rikaito:reveal (step 1 -> step 2)
  resetCounters();
  env.window.dispatchEvent(new env.CustomEventMock('rikaito:reveal', { detail: { anchor: rs2Anchor } }));
  assert.equal(refreshCalls, 1, 'reveal step switch must call rikaitoComments.refresh()');
  assert.equal(resizeEvents, 1, 'reveal step switch must dispatch window resize');
  assert.equal(env.dispatchedEvents.filter((e) => e.type === 'resize').length, 1);

  // Revealing an already-active step is a no-op
  resetCounters();
  assert.equal(env.stepsApi.reveal(rs2Anchor), false);
  assert.equal(refreshCalls, 0);
  assert.equal(resizeEvents, 0);

  // Direct stepsApi.reveal() on a hidden step also resyncs
  resetCounters();
  assert.equal(env.stepsApi.reveal(rs1Anchor), true);
  assert.equal(refreshCalls, 1);
  assert.equal(resizeEvents, 1);
});

test('steps: figures() enumerates figures inside and outside paged steps in document order regardless of active step', () => {
  const html = [
    '<img id="before-step-img" alt="導入図" src="data:image/png;base64,iVBORw0KGgo=" />',
    '<ol id="fig-steps" class="steps paged">',
    '  <li id="fs-1">',
    '    <h3>手順1</h3>',
    '    <svg id="step1-svg" viewBox="0 0 100 100"><rect x="0" y="0" width="50" height="50" /></svg>',
    '    <pre id="step1-mermaid" class="mermaid">flowchart TD\n  A --> B</pre>',
    '  </li>',
    '  <li id="fs-2">',
    '    <h3>手順2</h3>',
    '    <pre id="step2-chart" class="chart">{"type":"bar","labels":["X"],"series":[{"values":[1]}]}</pre>',
    '    <img id="step2-img" alt="比較図" src="data:image/png;base64,iVBORw0KGgo=" />',
    '  </li>',
    '</ol>',
    '<svg id="after-step-svg" viewBox="0 0 100 100"><circle cx="50" cy="50" r="20" /></svg>',
  ].join('\n');

  const env = createTabsWorkspaceEnv(html);
  const expectedIds = ['before-step-img', 'step1-svg', 'step1-mermaid', 'step2-chart', 'step2-img', 'after-step-svg'];

  // Before enhancement
  assert.equal(JSON.stringify(env.commentsApi.figures().map((f) => f.id)), JSON.stringify(expectedIds));

  // After enhancement (step 1 active, step 2 hidden)
  assert.equal(env.stepsApi.renderNew(env.body), 1);
  assert.equal(JSON.stringify(env.commentsApi.figures().map((f) => f.id)), JSON.stringify(expectedIds));

  const s1 = env.body.querySelector('#fs-1');
  const s2 = env.body.querySelector('#fs-2');
  const figs = env.commentsApi.figures();
  figs[1].getBoundingClientRect = () =>
    s1.hasAttribute('data-step-active') ? { left: 20, top: 100, width: 200, height: 100 } : { left: 0, top: 0, width: 0, height: 0 };
  figs[4].getBoundingClientRect = () =>
    s2.hasAttribute('data-step-active') ? { left: 420, top: 200, width: 200, height: 100 } : { left: 0, top: 0, width: 0, height: 0 };

  const snapshot = {
    session_id: 's1',
    turn_id: 1,
    status: 'awaiting_input',
    threads: [
      { start: 0, end: 0, quote: '手順1のSVGへの描き込み', drawing: { target: 1, shapes: [{ kind: 'rect', from: [0.1, 0.2], to: [0.5, 0.6] }] }, messages: ['手順1'] },
      { start: 0, end: 0, quote: '比較図への描き込み', drawing: { target: 4, shapes: [{ kind: 'line', from: [0.2, 0.3], to: [0.8, 0.7] }] }, messages: ['手順2'] },
    ],
  };
  env.commentsApi.update(snapshot);
  env.drawApi.update(snapshot);

  const drawLayer = () => env.body.children.find((c) => c.classList.contains('draw-layer'));
  let layer = drawLayer();
  assert.ok(layer && layer.children.length === 1, 'only active step 1 drawing should render initially');
  assert.equal(layer.children[0].style.left, '20px');
  assert.equal(layer.children[0].style.top, '100px');

  // Click Next to switch to step 2 (step 1 hidden, step 2 active)
  const nextBtn = env.body.querySelector('#fig-steps').children[0].children[2];
  nextBtn.emit('click', {});
  assert.equal(JSON.stringify(env.commentsApi.figures().map((f) => f.id)), JSON.stringify(expectedIds));

  layer = drawLayer();
  assert.ok(layer && layer.children.length === 1, 'only active step 2 drawing should render after switching');
  assert.equal(layer.children[0].style.left, '420px');
  assert.equal(layer.children[0].style.top, '200px');
});

test('steps: style.css defines paged step hiding, data-step-number badge override, .step-nav controls, and focus-visible', () => {
  const css = fs.readFileSync(path.join(__dirname, '..', '..', 'web', 'style.css'), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '');

  // Inactive step hiding rule
  const hideMatch = /\.body-content\s+ol\.steps\.paged\[data-steps-ready\]\s*>\s*li:not\(\[data-step-active\]\)\s*\{([^}]*)\}/.exec(css);
  assert.ok(hideMatch, 'inactive paged step hiding rule should exist');
  assert.match(hideMatch[1], /display:\s*none\b/);

  // Badge number override via attr(data-step-number)
  const badgeMatch = /\.body-content\s+ol\.steps\.paged\[data-steps-ready\]\s*>\s*li::before\s*\{([^}]*)\}/.exec(css);
  assert.ok(badgeMatch, 'paged step badge override rule should exist');
  assert.match(badgeMatch[1], /content:\s*attr\(data-step-number\)/);

  // .step-nav, .step-nav-btn, .step-nav-btn:disabled, .step-count rules
  const navMatch = /\.body-content\s+\.step-nav\s*\{([^}]*)\}/.exec(css);
  assert.ok(navMatch, '.body-content .step-nav rule should exist');
  assert.match(navMatch[1], /display:\s*flex\b/);

  const btnMatch = /\.body-content\s+\.step-nav-btn\s*\{([^}]*)\}/.exec(css);
  assert.ok(btnMatch, '.body-content .step-nav-btn rule should exist');
  assert.match(btnMatch[1], /cursor:\s*pointer\b/);

  const disabledMatch = /\.body-content\s+\.step-nav-btn:disabled\s*\{([^}]*)\}/.exec(css);
  assert.ok(disabledMatch, '.body-content .step-nav-btn:disabled rule should exist');
  assert.match(disabledMatch[1], /opacity:\s*[^;]+/);

  const countMatch = /\.body-content\s+\.step-count\s*\{([^}]*)\}/.exec(css);
  assert.ok(countMatch, '.body-content .step-count rule should exist');
  assert.match(countMatch[1], /font-variant-numeric:\s*tabular-nums\b/);

  // :focus-visible enumeration includes .step-nav-btn:focus-visible
  const focusRules = Array.from(css.matchAll(/([^{}]+:focus-visible[^{}]*)\{([^}]*)\}/g), (m) => m[1]);
  assert.ok(
    focusRules.some((sel) => /\.step-nav-btn:focus-visible\b/.test(sel)),
    ':focus-visible selector list must include .step-nav-btn:focus-visible',
  );
});

test('steps: opening a thread spanning intro prose and step 1 inside a .tabs panel reveals both the panel and step 1', async () => {
  const html = [
    '<div id="combo-tabs" class="tabs">',
    '  <div id="combo-p1">',
    '    <h3>タブ1</h3>',
    '    <p>導入段落</p>',
    '    <ol id="combo-steps" class="steps paged">',
    '      <li id="combo-s1"><h4>手順1</h4><p>手順1の本文</p></li>',
    '      <li id="combo-s2"><h4>手順2</h4><p>手順2の本文</p></li>',
    '    </ol>',
    '  </div>',
    '  <div id="combo-p2">',
    '    <h3>タブ2</h3>',
    '    <p>タブ2の本文</p>',
    '  </div>',
    '</div>',
  ].join('\n');

  const env = createTabsWorkspaceEnv(html);
  assert.equal(env.tabsApi.renderNew(env.body), 1);
  assert.equal(env.stepsApi.renderNew(env.body), 1);
  env.commentsApi.update({ session_id: 's1', turn_id: 1, status: 'awaiting_input', threads: [] });

  const introNode = env.textNodesWith('導入段落')[0];
  const s1BodyNode = env.textNodesWith('手順1の本文')[0];
  const p2BodyNode = env.textNodesWith('タブ2の本文')[0];
  const p1 = env.body.querySelector('#combo-p1');
  const p2 = env.body.querySelector('#combo-p2');
  const s1 = env.body.querySelector('#combo-s1');
  const s2 = env.body.querySelector('#combo-s2');
  const tabBtns = env.body.querySelector('#combo-tabs').children[0].children;
  const [prevBtn, countEl, nextBtn] = env.body.querySelector('#combo-steps').children[0].children;

  // Create a thread spanning panel 1's intro paragraph into step 1 while both are active
  const crossThread = {
    ...(await env.measureSelection(introNode, 0, s1BodyNode, s1BodyNode.length)),
    messages: ['導入から手順1への質問'],
  };
  assert.equal(crossThread.quote.includes('導入段落'), true);
  assert.equal(crossThread.quote.includes('手順1の本文'), true);

  // Move to step 2 inside panel 1, then switch to panel 2
  nextBtn.emit('click', {});
  assert.equal(s1.hasAttribute('data-step-active'), false);
  assert.equal(s2.hasAttribute('data-step-active'), true);

  tabBtns[1].emit('click', {});
  assert.equal(p1.hasAttribute('data-tab-active'), false);
  assert.equal(p2.hasAttribute('data-tab-active'), true);

  const tab2Thread = {
    ...(await env.measureSelection(p2BodyNode, 0, p2BodyNode, p2BodyNode.length)),
    messages: ['タブ2の質問'],
  };

  env.commentsApi.update({
    session_id: 's1',
    turn_id: 1,
    status: 'awaiting_input',
    threads: [crossThread, tab2Thread],
  });

  // Open thread list from inbox, then open the spanning thread
  env.dispatchedEvents.length = 0;
  env.getEl('comment-inbox').onclick();
  assert.equal(env.sheet.open, true);
  assert.equal(p1.hasAttribute('data-tab-active'), false, 'opening the thread list alone must not switch panels');
  assert.equal(s1.hasAttribute('data-step-active'), false, 'opening the thread list alone must not switch steps');

  env.getEl('comment-history').children[0].onclick();
  const revealEvents = env.dispatchedEvents.filter((e) => e.type === 'rikaito:reveal');
  assert.equal(revealEvents.length, 1);
  assert.equal(
    s1.contains(revealEvents[0].detail.anchor),
    true,
    'anchor must select the deepest hidden step segment inside the hidden panel',
  );
  assert.equal(p1.hasAttribute('data-tab-active'), true, 'target panel must become active on reveal');
  assert.equal(p2.hasAttribute('data-tab-active'), false);
  assert.equal(tabBtns[0].getAttribute('aria-selected'), 'true');
  assert.equal(tabBtns[1].getAttribute('aria-selected'), 'false');
  assert.equal(s1.hasAttribute('data-step-active'), true, 'step 1 must become active on reveal');
  assert.equal(s2.hasAttribute('data-step-active'), false);
  assert.equal(s1.getAttribute('aria-current'), 'step');
  assert.equal(countEl.textContent, '1 / 2');
  assert.equal(prevBtn.disabled, true);
  assert.equal(nextBtn.disabled, false);
});

test('steps: applyState pauses video and audio elements inside inactive steps and guards missing methods', () => {
  const html = `
    <ol id="media-steps" class="steps paged">
      <li id="ms1">
        <h4>手順1</h4>
        <video id="s1-video" src="https://example.com/s1.mp4"></video>
        <audio id="s1-audio" src="https://example.com/s1.mp3"></audio>
      </li>
      <li id="ms2">
        <h4>手順2</h4>
        <video id="s2-video" src="https://example.com/s2.mp4"></video>
      </li>
      <li id="ms3">
        <h4>手順3</h4>
        <audio id="s3-audio" src="https://example.com/s3.mp3"></audio>
      </li>
    </ol>
  `;
  const env = createTabsWorkspaceEnv(html);
  assert.equal(env.stepsApi.renderNew(env.body), 1);

  const container = env.body.querySelector('#media-steps');
  const [prevBtn, , nextBtn] = container.children[0].children;
  const ms1 = env.body.querySelector('#ms1');
  const ms2 = env.body.querySelector('#ms2');
  const ms3 = env.body.querySelector('#ms3');
  const s1Video = env.body.querySelector('#s1-video');
  const s1Audio = env.body.querySelector('#s1-audio');
  const s2Video = env.body.querySelector('#s2-video');
  const s3Audio = env.body.querySelector('#s3-audio');

  let s1VideoPauses = 0;
  let s1AudioPauses = 0;
  let s2VideoPauses = 0;
  s1Video.pause = () => { s1VideoPauses += 1; };
  s1Audio.pause = () => { s1AudioPauses += 1; };
  s2Video.pause = () => { s2VideoPauses += 1; };

  // Step 1 -> Step 2: step 1 media pauses, active step 2 media does not
  nextBtn.emit('click', {});
  assert.equal(ms2.hasAttribute('data-step-active'), true);
  assert.equal(s1VideoPauses, 1);
  assert.equal(s1AudioPauses, 1);
  assert.equal(s2VideoPauses, 0);

  // Step 2 -> Step 1 via prevBtn: step 2 media pauses, active step 1 media does not
  prevBtn.emit('click', {});
  assert.equal(ms1.hasAttribute('data-step-active'), true);
  assert.equal(s2VideoPauses, 1);
  assert.equal(s1VideoPauses, 1);
  assert.equal(s1AudioPauses, 1);

  // Reveal Step 3 -> Step 2: step 3 lacks pause on s3Audio and step 1 lacks querySelectorAll; neither throws
  assert.equal(env.stepsApi.reveal(s3Audio), true);
  assert.equal(ms3.hasAttribute('data-step-active'), true);
  ms1.querySelectorAll = undefined;
  delete s3Audio.pause;
  assert.doesNotThrow(() => {
    prevBtn.emit('click', {});
  });
  assert.equal(ms2.hasAttribute('data-step-active'), true);
});
