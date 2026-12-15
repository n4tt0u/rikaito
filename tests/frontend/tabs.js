'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const sanitizeModule = require('../../web/sanitize.js');
const { createMockEnv } = require('./helpers/dom');
const { createTabsDom, createTabsWorkspaceEnv } = require('./helpers/panels');

// ---------------------------------------------------------------------------
// Tabs and steps (<div class="tabs">, <ol class="steps">, web/tabs.js)
// ---------------------------------------------------------------------------

test('tabs: sanitizeBodyHtml preserves .tabs panels and .steps ol/li/start while stripping unsafe markup', () => {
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
      <div class="tabs" onclick="alert(1)">
        <div>
          <h3>概要</h3>
          <p>タブ1の説明</p>
        </div>
        <div>
          <h3>詳細</h3>
          <p>タブ2の説明</p>
          <script>alert(2)</script>
        </div>
      </div>
      <ol class="steps" start="3" onclick="alert(3)">
        <li><h4>手順3</h4><p>設定を確認する</p></li>
        <li>完了する</li>
      </ol>
    `;
    const { env } = createMockEnv();
    fragment = sanitizeModule.sanitizeBodyHtml(html, env.document);
  } finally {
    if (prevDOMParser === undefined) delete globalThis.DOMParser;
    else globalThis.DOMParser = prevDOMParser;
  }

  const elements = (node) => (node.childNodes || []).filter((c) => c.nodeType === 1);
  const topEls = elements(fragment);
  assert.equal(topEls.length, 2);

  const tabs = topEls[0];
  assert.equal(tabs.tagName, 'DIV');
  assert.equal(tabs.getAttribute('class'), 'tabs');
  assert.equal(tabs.getAttribute('onclick'), null, 'event handlers must be stripped');
  const panels = elements(tabs);
  assert.equal(panels.length, 2);
  assert.deepEqual(
    elements(panels[0]).map((el) => [el.tagName, el.textContent]),
    [['H3', '概要'], ['P', 'タブ1の説明']],
  );
  assert.deepEqual(
    elements(panels[1]).map((el) => [el.tagName, el.textContent]),
    [['H3', '詳細'], ['P', 'タブ2の説明']],
  );
  assert.equal(
    elements(panels[1]).some((el) => el.tagName === 'SCRIPT'),
    false,
    'scripts inside tab panels must be stripped',
  );

  const steps = topEls[1];
  assert.equal(steps.tagName, 'OL');
  assert.equal(steps.getAttribute('class'), 'steps');
  assert.equal(steps.getAttribute('start'), '3');
  assert.equal(steps.getAttribute('onclick'), null);
  const items = elements(steps);
  assert.equal(items.length, 2);
  assert.equal(items[0].tagName, 'LI');
  assert.deepEqual(
    elements(items[0]).map((el) => [el.tagName, el.textContent]),
    [['H4', '手順3'], ['P', '設定を確認する']],
  );
  assert.equal(items[1].tagName, 'LI');
  assert.equal(items[1].textContent, '完了する');
});

test('tabs: sanitizeBodyHtml strips author-supplied data-tabs-ready and data-tab-active attributes', () => {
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
      <div class="tabs" data-tabs-ready data-custom="x">
        <div data-tab-active><p>パネル1</p></div>
        <div data-tab-active="true"><p>パネル2</p></div>
      </div>
    `;
    const { env } = createMockEnv();
    fragment = sanitizeModule.sanitizeBodyHtml(html, env.document);
  } finally {
    if (prevDOMParser === undefined) delete globalThis.DOMParser;
    else globalThis.DOMParser = prevDOMParser;
  }

  const elements = (node) => (node.childNodes || []).filter((c) => c.nodeType === 1);
  const tabs = elements(fragment)[0];
  assert.equal(tabs.getAttribute('class'), 'tabs');
  assert.equal(tabs.hasAttribute('data-tabs-ready'), false, 'author data-tabs-ready must be stripped');
  assert.equal(tabs.hasAttribute('data-custom'), false, 'all author data-* attributes must be stripped');
  const panels = elements(tabs);
  assert.equal(panels.length, 2);
  assert.equal(panels[0].hasAttribute('data-tab-active'), false, 'author data-tab-active must be stripped');
  assert.equal(panels[1].hasAttribute('data-tab-active'), false, 'author data-tab-active must be stripped');
});

test('tabs: renderNew enhances multi-panel .tabs with .tab-bar, heading/fallback labels, nested isolation, and initial state', () => {
  const html = `
    <div id="outer-tabs" class="tabs">
      <div id="p1">
        <div id="inner-tabs" class="tabs">
          <div><h3>入れ子A</h3><p>内側1</p></div>
          <div><p>見出しなし内側</p></div>
        </div>
        <h4>親見出し1</h4>
        <p>外側1</p>
      </div>
      <div id="p2">
        <div class="tabs">
          <div><h3>入れ子B</h3><p>内側B1</p></div>
          <div><h3>入れ子C</h3><p>内側B2</p></div>
        </div>
        <p>見出しなしの親パネル</p>
      </div>
      <div id="p3">
        <h2>  トリム済み見出し  </h2>
        <p>外側3</p>
      </div>
      <div id="p4">
        <h3>   </h3>
        <p>空白見出しフォールバック</p>
      </div>
    </div>
  `;

  const env = createTabsWorkspaceEnv(html);
  const enhancedCount = env.tabsApi.renderNew(env.body);
  assert.equal(enhancedCount, 3, 'outer .tabs and both nested .tabs should be enhanced');

  const outer = env.body.querySelector('#outer-tabs');
  assert.equal(outer.hasAttribute('data-tabs-ready'), true, 'container must receive data-tabs-ready');
  const outerTabBar = outer.children[0];
  assert.ok(outerTabBar && outerTabBar.classList.contains('tab-bar'), '.tab-bar must be first direct child element');
  assert.equal(outerTabBar.getAttribute('role'), 'tablist');
  assert.equal(outerTabBar.querySelectorAll('img, svg').length, 0, '.tab-bar must never create img or svg');

  const outerButtons = outerTabBar.children;
  assert.deepEqual(
    outerButtons.map((b) => b.textContent),
    ['親見出し1', 'セクション2', 'トリム済み見出し', 'セクション4'],
    'labels must ignore nested .tabs headings and fall back to セクションN when missing or whitespace-only',
  );
  assert.deepEqual(
    outerButtons.map((b) => b.getAttribute('aria-selected')),
    ['true', 'false', 'false', 'false'],
  );

  const panels = outer.children.slice(1);
  assert.equal(panels.length, 4);
  assert.equal(panels[0].hasAttribute('data-tab-active'), true, 'only the first panel is active initially');
  assert.equal(panels[1].hasAttribute('data-tab-active'), false);
  assert.equal(panels[2].hasAttribute('data-tab-active'), false);
  assert.equal(panels[3].hasAttribute('data-tab-active'), false);

  const inner = env.body.querySelector('#inner-tabs');
  assert.equal(inner.hasAttribute('data-tabs-ready'), true);
  assert.deepEqual(
    inner.children[0].children.map((b) => b.textContent),
    ['入れ子A', 'セクション2'],
  );
  assert.equal(inner.children[1].hasAttribute('data-tab-active'), true);
  assert.equal(inner.children[2].hasAttribute('data-tab-active'), false);
});

test('tabs: single-panel and empty .tabs containers are left unenhanced', () => {
  const html = `
    <div id="single-tabs" class="tabs">
      <div id="only-panel"><h3>単独パネル</h3><p>内容</p></div>
    </div>
    <div id="empty-tabs" class="tabs"></div>
  `;
  const env = createTabsWorkspaceEnv(html);
  assert.equal(env.tabsApi.renderNew(env.body), 0);

  const single = env.body.querySelector('#single-tabs');
  const onlyPanel = env.body.querySelector('#only-panel');
  assert.equal(single.querySelector('.tab-bar'), null, 'no .tab-bar for single-panel .tabs');
  assert.equal(single.hasAttribute('data-tabs-ready'), false);
  assert.equal(onlyPanel.hasAttribute('data-tab-active'), false);

  const empty = env.body.querySelector('#empty-tabs');
  assert.equal(empty.querySelector('.tab-bar'), null);
  assert.equal(empty.hasAttribute('data-tabs-ready'), false);
});

test('tabs: clicking a tab button switches active panel and aria-selected, and re-running renderNew is idempotent', () => {
  const html = `
    <div id="tabs-idemp" class="tabs">
      <div id="p1"><h3>案1</h3><p>内容1</p></div>
      <div id="p2"><h3>案2</h3><p>内容2</p></div>
    </div>
  `;
  const env = createTabsWorkspaceEnv(html);
  assert.equal(env.tabsApi.renderNew(env.body), 1);

  const container = env.body.querySelector('#tabs-idemp');
  const tabBar = container.children[0];
  const buttons = tabBar.children;
  const p1 = env.body.querySelector('#p1');
  const p2 = env.body.querySelector('#p2');

  buttons[1].emit('click', {});
  assert.equal(p1.hasAttribute('data-tab-active'), false);
  assert.equal(p2.hasAttribute('data-tab-active'), true, 'second panel becomes active on second button click');
  assert.equal(buttons[0].getAttribute('aria-selected'), 'false');
  assert.equal(buttons[1].getAttribute('aria-selected'), 'true');

  // Re-running enhancement (e.g. MutationObserver / renderNew) must be a no-op
  assert.equal(env.tabsApi.renderNew(env.body), 0);
  assert.equal(env.tabsApi.enhanceContainer(container, env.doc), false);
  assert.equal(
    container.children.filter((c) => c.classList.contains('tab-bar')).length,
    1,
    '.tab-bar must not be duplicated',
  );
  assert.equal(p1.hasAttribute('data-tab-active'), false);
  assert.equal(p2.hasAttribute('data-tab-active'), true, 'active panel must not reset to the first panel');
  assert.equal(buttons[0].getAttribute('aria-selected'), 'false');
  assert.equal(buttons[1].getAttribute('aria-selected'), 'true');
});

test('tabs: index.html loads /tabs.js before comments, draw, and app', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', '..', 'web', 'index.html'), 'utf8');
  const tabsAt = html.indexOf('src="/tabs.js"');
  const commentsAt = html.indexOf('src="/comments.js"');
  const drawAt = html.indexOf('src="/draw.js"');
  const appAt = html.indexOf('src="/app.js"');
  assert.ok(tabsAt >= 0, 'index.html should load /tabs.js');
  assert.ok(commentsAt > tabsAt, '/tabs.js loads before /comments.js');
  assert.ok(drawAt > tabsAt, '/tabs.js loads before /draw.js');
  assert.ok(appAt > tabsAt, '/tabs.js loads before /app.js');
});

test('tabs: .tab-bar labels are excluded from comment text offsets before and after tab enhancement', async () => {
  const html = [
    '<p>前文テキスト</p>',
    '<div class="tabs">',
    '  <div><h3>タブ甲</h3><p>パネル1本文</p></div>',
    '  <div><h3>タブ乙</h3><p>パネル2本文</p></div>',
    '</div>',
    '<p>後文テキスト</p>',
  ].join('\n');

  const env = createTabsWorkspaceEnv(html);
  env.commentsApi.update({ session_id: 's1', turn_id: 1, status: 'awaiting_input', threads: [] });

  const introNode = env.textNodesWith('前文テキスト')[0];
  const panel1Node = env.textNodesWith('パネル1本文')[0];
  const outroNode = env.textNodesWith('後文テキスト')[0];

  const baselinePanel1 = await env.measureSelection(panel1Node, 0, panel1Node, panel1Node.length);
  const baselineOutro = await env.measureSelection(outroNode, 0, outroNode, outroNode.length);
  const baselineCrossBar = await env.measureSelection(introNode, 0, panel1Node, panel1Node.length);

  assert.equal(env.tabsApi.renderNew(env.body), 1);
  const tabBar = env.body.querySelector('.tab-bar');
  assert.ok(tabBar, '.tab-bar should be inserted');

  const afterPanel1 = await env.measureSelection(panel1Node, 0, panel1Node, panel1Node.length);
  const afterOutro = await env.measureSelection(outroNode, 0, outroNode, outroNode.length);
  const afterCrossBar = await env.measureSelection(introNode, 0, panel1Node, panel1Node.length);

  assert.deepEqual(afterPanel1, baselinePanel1, 'active panel offset must stay invariant after .tab-bar insertion');
  assert.deepEqual(afterOutro, baselineOutro, 'trailing prose offset must stay invariant after .tab-bar insertion');
  assert.deepEqual(afterCrossBar, baselineCrossBar, 'selection crossing .tab-bar must exclude tab button labels');
  assert.equal(
    afterCrossBar.quote.includes('タブ甲タブ乙'),
    false,
    'quote must never concatenate .tab-bar button labels',
  );

  // Switching to tab 2 keeps trailing prose offsets invariant and excludes .tab-bar from highlights
  tabBar.children[1].emit('click', {});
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

test('tabs: captureSelection rejects selections covering hidden tab panels while allowing active panel selections', async () => {
  const html = [
    '<p>導入</p>',
    '<div class="tabs">',
    '  <div><h3>タブ1</h3><p>表示パネル</p></div>',
    '  <div><h3>タブ2</h3><p>非表示パネル</p></div>',
    '</div>',
    '<p>結び</p>',
  ].join('\n');

  const env = createTabsWorkspaceEnv(html);
  assert.equal(env.tabsApi.renderNew(env.body), 1);
  env.commentsApi.update({ session_id: 's1', turn_id: 1, status: 'awaiting_input', threads: [] });

  const introNode = env.textNodesWith('導入')[0];
  const visibleNode = env.textNodesWith('表示パネル')[0];
  const hiddenNode = env.textNodesWith('非表示パネル')[0];
  const outroNode = env.textNodesWith('結び')[0];

  // Valid selection wholly within the active panel
  env.setRangeSelection(visibleNode, 0, visibleNode, visibleNode.length);
  assert.equal(env.getEl('comment-detail').hidden, false);
  assert.equal(env.getEl('comment-write').hidden, false);
  assert.equal(env.getEl('comment-bar').hidden, false);

  // Cross-tab selections covering the hidden panel must all be rejected
  for (const [startNode, startOff, endNode, endOff, label] of [
    [introNode, 0, outroNode, outroNode.length, 'intro to outro across .tabs'],
    [visibleNode, 0, outroNode, outroNode.length, 'active panel across hidden panel to outro'],
    [introNode, 0, hiddenNode, hiddenNode.length, 'intro into hidden panel'],
    [hiddenNode, 0, hiddenNode, hiddenNode.length, 'inside hidden panel'],
  ]) {
    env.setRangeSelection(startNode, startOff, endNode, endOff);
    assert.equal(env.getEl('comment-detail').hidden, true, `${label}: comment-detail must stay hidden`);
    assert.equal(env.getEl('comment-write').hidden, true, `${label}: comment-write must stay hidden`);
    assert.equal(env.getEl('comment-bar').hidden, true, `${label}: comment-bar must stay hidden`);
  }

  // Switching to tab 2 flips which panel is selectable
  const tabBtns = env.body.querySelector('.tab-bar').children;
  tabBtns[1].emit('click', {});

  env.setRangeSelection(visibleNode, 0, visibleNode, visibleNode.length);
  assert.equal(env.getEl('comment-detail').hidden, true, 'now-hidden first panel cannot be selected');

  const tab2Sel = await env.measureSelection(hiddenNode, 0, hiddenNode, hiddenNode.length);
  assert.equal(tab2Sel.quote, '非表示パネル');
});

test('tabs: openSheet dispatches rikaito:reveal with detail.anchor for a hidden-panel thread and not for openSheet(null)', async () => {
  const html = [
    '<p>先頭</p>',
    '<div class="tabs">',
    '  <div><h3>タブ1</h3><p>表の文章</p></div>',
    '  <div><h3>タブ2</h3><p>隠れた文章</p></div>',
    '</div>',
  ].join('\n');

  const env = createTabsWorkspaceEnv(html);
  assert.equal(env.tabsApi.renderNew(env.body), 1);
  env.commentsApi.update({ session_id: 's1', turn_id: 1, status: 'awaiting_input', threads: [] });

  const visibleNode = env.textNodesWith('表の文章')[0];
  const hiddenNode = env.textNodesWith('隠れた文章')[0];

  // Measure offsets while each panel is active (avoiding cross-tab guard)
  const visibleThread = { ...(await env.measureSelection(visibleNode, 0, visibleNode, visibleNode.length)), messages: ['表への質問'] };
  const tabBtns = env.body.querySelector('.tab-bar').children;
  tabBtns[1].emit('click', {});
  const hiddenThread = { ...(await env.measureSelection(hiddenNode, 0, hiddenNode, hiddenNode.length)), messages: ['隠れた質問'] };
  // Switch back to tab 1 so tab 2 is hidden again
  tabBtns[0].emit('click', {});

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
  tabBtns[0].emit('click', {});
  env.commentsApi.update({ session_id: 's1', turn_id: 1, status: 'awaiting_input', threads: [visibleThread, hiddenThread] });
  env.dispatchedEvents.length = 0;
  env.getEl('comment-inbox').onclick();
  assert.equal(env.sheet.open, true);
  assert.equal(
    env.dispatchedEvents.filter((e) => e.type === 'rikaito:reveal').length,
    0,
    'openSheet(null) must not dispatch rikaito:reveal',
  );

  // Choosing the hidden-panel thread from the list calls openSheet(hiddenThread) -> dispatches rikaito:reveal
  env.getEl('comment-history').children[1].onclick();
  const revealEvents2 = env.dispatchedEvents.filter((e) => e.type === 'rikaito:reveal');
  assert.equal(revealEvents2.length, 1);
  assert.equal(revealEvents2[0].detail.anchor, hiddenNode);
});

test('tabs: rikaito:reveal activates the target panel and opens both outer and inner panels for nested .tabs', () => {
  const html = `
    <div id="outer" class="tabs">
      <div id="outer-p1"><h3>外側1</h3><p>表の内容</p></div>
      <div id="outer-p2">
        <h3>外側2</h3>
        <div id="inner" class="tabs">
          <div id="inner-p1"><h3>内側1</h3><p>内側表</p></div>
          <div id="inner-p2"><h3>内側2</h3><p id="deep-target">深いアンカー</p></div>
        </div>
      </div>
    </div>
  `;
  const env = createTabsWorkspaceEnv(html);
  assert.equal(env.tabsApi.renderNew(env.body), 2);

  const outer = env.body.querySelector('#outer');
  const outerP1 = env.body.querySelector('#outer-p1');
  const outerP2 = env.body.querySelector('#outer-p2');
  const inner = env.body.querySelector('#inner');
  const innerP1 = env.body.querySelector('#inner-p1');
  const innerP2 = env.body.querySelector('#inner-p2');
  const deepEl = env.body.querySelector('#deep-target');

  assert.equal(outerP1.hasAttribute('data-tab-active'), true);
  assert.equal(outerP2.hasAttribute('data-tab-active'), false);
  assert.equal(innerP1.hasAttribute('data-tab-active'), true);
  assert.equal(innerP2.hasAttribute('data-tab-active'), false);

  env.window.dispatchEvent(new env.CustomEventMock('rikaito:reveal', { detail: { anchor: deepEl } }));

  assert.equal(outerP1.hasAttribute('data-tab-active'), false);
  assert.equal(outerP2.hasAttribute('data-tab-active'), true, 'outer target panel must open');
  assert.equal(outer.children[0].children[1].getAttribute('aria-selected'), 'true');

  assert.equal(innerP1.hasAttribute('data-tab-active'), false);
  assert.equal(innerP2.hasAttribute('data-tab-active'), true, 'inner target panel must also open');
  assert.equal(inner.children[0].children[1].getAttribute('aria-selected'), 'true');

  // Text node anchor directly inside a single .tabs panel also activates its panel
  const outer1Text = env.textNodesWith('表の内容')[0];
  env.window.dispatchEvent(new env.CustomEventMock('rikaito:reveal', { detail: { anchor: outer1Text } }));
  assert.equal(outerP1.hasAttribute('data-tab-active'), true);
  assert.equal(outerP2.hasAttribute('data-tab-active'), false);
});

test('tabs: reveal updates .tab-bar scrollLeft without calling scrollIntoView and skips resync when already active', () => {
  const html = `
    <div id="scroll-tabs" class="tabs">
      <div id="sp1"><h3>タブ1</h3><p id="sp1-target">パネル1</p></div>
      <div id="sp2"><h3>タブ2</h3><p id="sp2-target">パネル2</p></div>
      <div id="sp3"><h3>タブ3</h3><p id="sp3-target">パネル3</p></div>
      <div id="sp4"><h3>タブ4</h3><p id="sp4-target">パネル4</p></div>
    </div>
  `;
  const env = createTabsWorkspaceEnv(html);
  assert.equal(env.tabsApi.renderNew(env.body), 1);

  const container = env.body.querySelector('#scroll-tabs');
  const tabBar = container.children[0];
  const buttons = tabBar.children;
  const panels = container.children.slice(1);

  tabBar.clientWidth = 200;
  tabBar.scrollLeft = 0;
  const layout = [
    [0, 80],
    [90, 80],
    [180, 80],
    [270, 80],
  ];
  let scrollIntoViewCalls = 0;
  buttons.forEach((btn, idx) => {
    btn.offsetLeft = layout[idx][0];
    btn.offsetWidth = layout[idx][1];
    btn.scrollIntoView = () => {
      scrollIntoViewCalls += 1;
    };
  });

  // 1) Reveal hidden tab 4 (off-screen to the right): scrolls minimally so button right edge aligns to bar width
  env.dispatchedEvents.length = 0;
  const p4Target = env.body.querySelector('#sp4-target');
  assert.equal(env.tabsApi.reveal(p4Target), true);
  assert.equal(scrollIntoViewCalls, 0, 'reveal must never call scrollIntoView');
  assert.equal(panels[3].hasAttribute('data-tab-active'), true);
  assert.equal(tabBar.scrollLeft, 150, 'scrollLeft moves minimally to bring [270, 350] into 200px viewport');
  assert.equal(
    env.dispatchedEvents.filter((e) => e.type === 'resize').length,
    1,
    'switching panel on reveal dispatches one resize resync',
  );

  // 2) Reveal already-active panel 4: no scroll update and no resize resync
  tabBar.scrollLeft = 0;
  env.dispatchedEvents.length = 0;
  assert.equal(env.tabsApi.reveal(p4Target), false);
  assert.equal(scrollIntoViewCalls, 0);
  assert.equal(tabBar.scrollLeft, 0, 'already-active panel must not change scrollLeft');
  assert.equal(
    env.dispatchedEvents.filter((e) => e.type === 'resize').length,
    0,
    'already-active panel must not trigger resize resync',
  );

  // 3) Reveal hidden tab 1 while scrolled right: scrolls left minimally to button offsetLeft
  tabBar.scrollLeft = 150;
  env.dispatchedEvents.length = 0;
  const p1Target = env.body.querySelector('#sp1-target');
  assert.equal(env.tabsApi.reveal(p1Target), true);
  assert.equal(scrollIntoViewCalls, 0);
  assert.equal(panels[0].hasAttribute('data-tab-active'), true);
  assert.equal(tabBar.scrollLeft, 0);
  assert.equal(env.dispatchedEvents.filter((e) => e.type === 'resize').length, 1);

  // 4) Reveal hidden tab 2 whose button [90, 170] is already within [0, 200]: switches panel without changing scrollLeft
  env.dispatchedEvents.length = 0;
  const p2Target = env.body.querySelector('#sp2-target');
  assert.equal(env.tabsApi.reveal(p2Target), true);
  assert.equal(scrollIntoViewCalls, 0);
  assert.equal(panels[1].hasAttribute('data-tab-active'), true);
  assert.equal(tabBar.scrollLeft, 0, 'button already inside bar viewport must not change scrollLeft');
  assert.equal(env.dispatchedEvents.filter((e) => e.type === 'resize').length, 1);
});

test('tabs: opening a thread spanning from outside .tabs into the first panel from inbox reveals the first panel', async () => {
  const html = [
    '<p>外側の導入段落</p>',
    '<div id="cross-tabs" class="tabs">',
    '  <div id="cross-p1"><h3>タブ1</h3><p>先頭パネル本文</p></div>',
    '  <div id="cross-p2"><h3>タブ2</h3><p>二番目パネル本文</p></div>',
    '</div>',
  ].join('\n');

  const env = createTabsWorkspaceEnv(html);
  assert.equal(env.tabsApi.renderNew(env.body), 1);
  env.commentsApi.update({ session_id: 's1', turn_id: 1, status: 'awaiting_input', threads: [] });

  const introNode = env.textNodesWith('外側の導入段落')[0];
  const p1BodyNode = env.textNodesWith('先頭パネル本文')[0];
  const p2BodyNode = env.textNodesWith('二番目パネル本文')[0];
  const p1 = env.body.querySelector('#cross-p1');
  const p2 = env.body.querySelector('#cross-p2');
  const tabBtns = env.body.querySelector('#cross-tabs').children[0].children;

  // Create a spanning thread from outside .tabs into the active first panel
  const crossThread = {
    ...(await env.measureSelection(introNode, 0, p1BodyNode, p1BodyNode.length)),
    messages: ['跨ぎの質問'],
  };
  assert.equal(crossThread.quote.includes('外側の導入段落'), true);
  assert.equal(crossThread.quote.includes('先頭パネル本文'), true);

  // Switch to tab 2 and also add a second thread so the inbox shows the thread list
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

  // Open inbox list, then select the cross-boundary thread
  env.dispatchedEvents.length = 0;
  env.getEl('comment-inbox').onclick();
  assert.equal(env.sheet.open, true);
  assert.equal(p1.hasAttribute('data-tab-active'), false, 'opening the thread list alone must not switch tabs');

  env.getEl('comment-history').children[0].onclick();
  const revealEvents = env.dispatchedEvents.filter((e) => e.type === 'rikaito:reveal');
  assert.equal(revealEvents.length, 1);
  assert.equal(
    p1.contains(revealEvents[0].detail.anchor),
    true,
    'anchor must prioritize the hidden panel segment over the outside start segment',
  );
  assert.equal(p1.hasAttribute('data-tab-active'), true, 'first panel must be revealed when opening the spanning thread');
  assert.equal(p2.hasAttribute('data-tab-active'), false);
  assert.equal(tabBtns[0].getAttribute('aria-selected'), 'true');
  assert.equal(tabBtns[1].getAttribute('aria-selected'), 'false');
});

test('tabs: stored figure_drawing overlay hides across hidden tab switches and reappears without zoom', () => {
  const html = `
    <div id="draw-tabs" class="tabs">
      <div id="tab-fig-panel">
        <h3>図タブ</h3>
        <svg id="tab-fig" viewBox="0 0 100 100"><rect x="10" y="10" width="80" height="80" /></svg>
      </div>
      <div id="tab-other-panel">
        <h3>テキストタブ</h3>
        <p>別の説明</p>
      </div>
    </div>
  `;
  const env = createTabsWorkspaceEnv(html);
  assert.equal(env.tabsApi.renderNew(env.body), 1);

  const tabBtns = env.body.querySelector('.tab-bar').children;
  const figPanel = env.body.querySelector('#tab-fig-panel');
  const fig = env.body.querySelector('#tab-fig');
  fig.getBoundingClientRect = () =>
    figPanel.hasAttribute('data-tab-active')
      ? { left: 20, top: 40, width: 200, height: 100 }
      : { left: 0, top: 0, width: 0, height: 0 };

  const snapshot = {
    session_id: 's1',
    turn_id: 1,
    status: 'awaiting_input',
    threads: [
      {
        start: 0,
        end: 0,
        quote: '図への描き込み',
        drawing: { target: 0, shapes: [{ kind: 'rect', from: [0.1, 0.1], to: [0.5, 0.5] }] },
        messages: ['質問'],
      },
    ],
  };
  env.commentsApi.update(snapshot);
  env.drawApi.update(snapshot);
  assert.equal(env.body.querySelector('.draw-button'), null, 'no pencil button is rendered on figures');
  assert.equal(env.drawApi.setZoomTarget, undefined, 'setZoomTarget API must not exist');
  assert.equal(env.drawApi.exitZoomEdit, undefined, 'exitZoomEdit API must not exist');
  assert.ok(env.body.querySelector('.draw-overlay'), 'stored drawing overlay renders on active tab');

  // Tapping the figure away from the stored rect does nothing.
  env.body.emit('click', { target: fig, clientX: 180, clientY: 130, preventDefault() {}, stopPropagation() {} });
  assert.equal(env.sheet.open, false);

  // Tapping the stored rect opens the comment sheet.
  env.body.emit('click', { target: fig, clientX: 60, clientY: 70, preventDefault() {}, stopPropagation() {} });
  assert.equal(env.sheet.open, true, 'tapping stored drawing rect on active tab opens sheet');
  env.sheet.close();

  // Switch to the second tab: fig's getBoundingClientRect() returns 0x0 so body overlay hides.
  tabBtns[1].emit('click', {});
  assert.equal(env.body.querySelector('.draw-overlay'), null, 'hidden tab figure has no body overlay');

  // Switching back re-renders the stored drawing overlay cleanly.
  tabBtns[0].emit('click', {});
  assert.equal(env.docBody.classList.contains('drawing-active'), false);
  assert.ok(env.body.querySelector('.draw-overlay'), 'stored shapes re-render when panel returns');
  assert.equal(env.body.querySelector('.draw-overlay.is-editing'), null);
});

test('tabs: openSheet dispatches rikaito:reveal synchronously before renderSheet updates comment-history DOM', async () => {
  const html = [
    '<div class="tabs">',
    '  <div id="ord-p1"><h3>タブ1</h3><p>表のテキスト</p></div>',
    '  <div id="ord-p2"><h3>タブ2</h3><p>非表示のテキスト</p></div>',
    '</div>',
  ].join('\n');

  const env = createTabsWorkspaceEnv(html);
  assert.equal(env.tabsApi.renderNew(env.body), 1);
  env.commentsApi.update({ session_id: 's1', turn_id: 1, status: 'awaiting_input', threads: [] });

  const p1Node = env.textNodesWith('表のテキスト')[0];
  const p2Node = env.textNodesWith('非表示のテキスト')[0];
  const tabBtns = env.body.querySelector('.tab-bar').children;

  const visibleThread = {
    ...(await env.measureSelection(p1Node, 0, p1Node, p1Node.length)),
    messages: ['タブ1への質問'],
  };
  tabBtns[1].emit('click', {});
  const hiddenThread = {
    ...(await env.measureSelection(p2Node, 0, p2Node, p2Node.length)),
    messages: ['タブ2への質問'],
  };
  tabBtns[0].emit('click', {});

  env.commentsApi.update({
    session_id: 's1',
    turn_id: 1,
    status: 'awaiting_input',
    threads: [visibleThread, hiddenThread],
  });

  // Open thread list from inbox
  env.getEl('comment-inbox').onclick();
  assert.equal(env.sheet.open, true);
  const history = env.getEl('comment-history');
  assert.equal(history.children.length, 2, 'thread list should show two thread buttons');

  const p2 = env.body.querySelector('#ord-p2');
  const observations = [];
  env.window.addEventListener('rikaito:reveal', (ev) => {
    observations.push({
      anchor: ev.detail && ev.detail.anchor,
      panelActiveDuringEvent: p2.hasAttribute('data-tab-active'),
      blockquotesDuringEvent: history.querySelectorAll('blockquote').length,
      listButtonsDuringEvent: history.querySelectorAll('button').length,
      historyTextDuringEvent: history.textContent,
    });
  });

  // Click the second thread (in hidden tab 2) from the list
  history.children[1].onclick();

  assert.equal(observations.length, 1);
  assert.equal(observations[0].anchor, p2Node);
  assert.equal(
    observations[0].panelActiveDuringEvent,
    true,
    'tabs.js listener activates the hidden panel synchronously during rikaito:reveal',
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
    observations[0].historyTextDuringEvent.includes('タブ2への質問'),
    false,
    'thread messages must not yet be rendered when rikaito:reveal fires',
  );

  // After openSheet completes, renderSheet has updated #comment-history
  assert.equal(history.querySelectorAll('blockquote').length, 1);
  assert.equal(history.querySelector('blockquote').textContent, '非表示のテキスト');
  assert.equal(history.textContent.includes('タブ2への質問'), true);
});

test('tabs: opening a drawing thread on a hidden-panel figure from inbox reveals that panel', async () => {
  const html = [
    '<div class="tabs">',
    '  <div id="fig-p1"><h3>タブ1</h3><p>表の文章</p></div>',
    '  <div id="fig-p2">',
    '    <h3>タブ2</h3>',
    '    <svg id="hidden-svg" viewBox="0 0 100 100"><title>隠れた図</title><rect x="0" y="0" width="50" height="50" /></svg>',
    '    <img id="hidden-img" alt="隠れた画像" src="data:image/png;base64,iVBORw0KGgo=" />',
    '  </div>',
    '</div>',
  ].join('\n');

  const env = createTabsWorkspaceEnv(html);
  assert.equal(env.tabsApi.renderNew(env.body), 1);
  env.commentsApi.update({ session_id: 's1', turn_id: 1, status: 'awaiting_input', threads: [] });

  const p1 = env.body.querySelector('#fig-p1');
  const p2 = env.body.querySelector('#fig-p2');
  const tabBtns = env.body.querySelector('.tab-bar').children;
  const svg = env.body.querySelector('#hidden-svg');
  const img = env.body.querySelector('#hidden-img');
  svg.getBoundingClientRect = () =>
    p2.hasAttribute('data-tab-active') ? { left: 10, top: 20, width: 100, height: 80 } : { left: 0, top: 0, width: 0, height: 0 };
  img.getBoundingClientRect = () =>
    p2.hasAttribute('data-tab-active') ? { left: 10, top: 120, width: 100, height: 80 } : { left: 0, top: 0, width: 0, height: 0 };

  const p1Text = env.textNodesWith('表の文章')[0];
  const textThread = {
    ...(await env.measureSelection(p1Text, 0, p1Text, p1Text.length)),
    messages: ['表の質問'],
  };
  const svgDrawingThread = {
    start: 0,
    end: 0,
    quote: '隠れた図への描き込み',
    drawing: { target: 0, shapes: [{ kind: 'rect', from: [0.1, 0.1], to: [0.4, 0.4] }] },
    messages: ['図への質問'],
  };
  const drawingThread = {
    start: 0,
    end: 0,
    quote: '隠れた画像への描き込み',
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

  // 1) Open SVG drawing thread from inbox while tab 1 is active
  assert.equal(p1.hasAttribute('data-tab-active'), true);
  assert.equal(p2.hasAttribute('data-tab-active'), false);
  env.dispatchedEvents.length = 0;
  env.getEl('comment-inbox').onclick();
  assert.equal(env.sheet.open, true);
  env.getEl('comment-history').children[1].onclick();

  const revealSvg = env.dispatchedEvents.filter((e) => e.type === 'rikaito:reveal');
  assert.equal(revealSvg.length, 1);
  assert.equal(revealSvg[0].detail.anchor, svg);
  assert.equal(p1.hasAttribute('data-tab-active'), false);
  assert.equal(p2.hasAttribute('data-tab-active'), true, 'hidden panel must become active when opening figure drawing thread');
  assert.equal(tabBtns[1].getAttribute('aria-selected'), 'true');
  const drawLayer = env.body.children.find((c) => c.classList.contains('draw-layer'));
  assert.ok(drawLayer && drawLayer.children.length === 2, 'drawing overlays render in the same pass after reveal');

  env.sheet.close();

  // 2) Switch back to tab 1, then open image drawing thread from inbox
  tabBtns[0].emit('click', {});
  assert.equal(p1.hasAttribute('data-tab-active'), true);
  assert.equal(p2.hasAttribute('data-tab-active'), false);

  env.dispatchedEvents.length = 0;
  env.getEl('comment-inbox').onclick();
  env.getEl('comment-history').children[2].onclick();

  const revealDraw = env.dispatchedEvents.filter((e) => e.type === 'rikaito:reveal');
  assert.equal(revealDraw.length, 1);
  assert.equal(revealDraw[0].detail.anchor, img);
  assert.equal(p1.hasAttribute('data-tab-active'), false);
  assert.equal(p2.hasAttribute('data-tab-active'), true, 'hidden panel must become active when opening figure drawing thread');
  assert.equal(tabBtns[1].getAttribute('aria-selected'), 'true');
});

test('tabs: resync invokes rikaitoComments.refresh() and dispatches window resize on initial enhance, tab click, and reveal', () => {
  const html = `
    <div id="resync-tabs" class="tabs">
      <div id="rp1"><h3>タブ1</h3><p id="rp1-anchor">内容1</p></div>
      <div id="rp2"><h3>タブ2</h3><p id="rp2-anchor">内容2</p></div>
    </div>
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
  assert.equal(env.tabsApi.renderNew(env.body), 1);
  assert.equal(refreshCalls, 1, 'initial renderNew must call rikaitoComments.refresh()');
  assert.equal(resizeEvents, 1, 'initial renderNew must dispatch window resize');
  assert.equal(env.dispatchedEvents.filter((e) => e.type === 'resize').length, 1);

  const tabBtns = env.body.querySelector('#resync-tabs').children[0].children;
  const rp1Anchor = env.body.querySelector('#rp1-anchor');
  const rp2Anchor = env.body.querySelector('#rp2-anchor');

  // 2) Tab click switch (tab 1 -> tab 2)
  resetCounters();
  tabBtns[1].emit('click', {});
  assert.equal(refreshCalls, 1, 'tab click switch must call rikaitoComments.refresh()');
  assert.equal(resizeEvents, 1, 'tab click switch must dispatch window resize');
  assert.equal(env.dispatchedEvents.filter((e) => e.type === 'resize').length, 1);

  // Clicking the already-active tab is a no-op
  resetCounters();
  tabBtns[1].emit('click', {});
  assert.equal(refreshCalls, 0);
  assert.equal(resizeEvents, 0);

  // 3) Panel switch via rikaito:reveal (back to tab 1)
  resetCounters();
  env.window.dispatchEvent(new env.CustomEventMock('rikaito:reveal', { detail: { anchor: rp1Anchor } }));
  assert.equal(refreshCalls, 1, 'reveal panel switch must call rikaitoComments.refresh()');
  assert.equal(resizeEvents, 1, 'reveal panel switch must dispatch window resize');
  assert.equal(env.dispatchedEvents.filter((e) => e.type === 'resize').length, 1);

  // Direct tabsApi.reveal() on a hidden panel also resyncs
  resetCounters();
  assert.equal(env.tabsApi.reveal(rp2Anchor), true);
  assert.equal(refreshCalls, 1);
  assert.equal(resizeEvents, 1);
});

test('tabs: ArrowRight and ArrowLeft wrap around tabs, updating active panel, aria-selected, and focus', () => {
  const html = `
    <div id="key-tabs" class="tabs">
      <div id="kp1"><h3>タブA</h3><p>A</p></div>
      <div id="kp2"><h3>タブB</h3><p>B</p></div>
      <div id="kp3"><h3>タブC</h3><p>C</p></div>
    </div>
  `;
  const env = createTabsWorkspaceEnv(html);
  assert.equal(env.tabsApi.renderNew(env.body), 1);

  const container = env.body.querySelector('#key-tabs');
  const tabBar = container.children[0];
  const buttons = tabBar.children;
  const panels = container.children.slice(1);

  let focused = buttons[0];
  buttons.forEach((btn) => {
    btn.focus = () => {
      focused = btn;
    };
  });

  const sendKey = (btn, key) => {
    const ev = {
      key,
      target: btn,
      defaultPrevented: false,
      preventDefault() {
        this.defaultPrevented = true;
      },
    };
    btn.emit('keydown', ev);
    return ev;
  };

  const activeStates = () => panels.map((p) => p.hasAttribute('data-tab-active'));
  const selectedStates = () => buttons.map((b) => b.getAttribute('aria-selected'));

  assert.deepEqual(activeStates(), [true, false, false]);
  assert.deepEqual(selectedStates(), ['true', 'false', 'false']);

  // ArrowRight: 0 -> 1 -> 2 -> 0 (wrap)
  const ev1 = sendKey(buttons[0], 'ArrowRight');
  assert.equal(ev1.defaultPrevented, true);
  assert.deepEqual(activeStates(), [false, true, false]);
  assert.deepEqual(selectedStates(), ['false', 'true', 'false']);
  assert.equal(focused, buttons[1]);

  const ev2 = sendKey(buttons[1], 'ArrowRight');
  assert.equal(ev2.defaultPrevented, true);
  assert.deepEqual(activeStates(), [false, false, true]);
  assert.deepEqual(selectedStates(), ['false', 'false', 'true']);
  assert.equal(focused, buttons[2]);

  const ev3 = sendKey(buttons[2], 'ArrowRight');
  assert.equal(ev3.defaultPrevented, true);
  assert.deepEqual(activeStates(), [true, false, false]);
  assert.deepEqual(selectedStates(), ['true', 'false', 'false']);
  assert.equal(focused, buttons[0]);

  // ArrowLeft: 0 -> 2 (wrap) -> 1
  const ev4 = sendKey(buttons[0], 'ArrowLeft');
  assert.equal(ev4.defaultPrevented, true);
  assert.deepEqual(activeStates(), [false, false, true]);
  assert.deepEqual(selectedStates(), ['false', 'false', 'true']);
  assert.equal(focused, buttons[2]);

  const ev5 = sendKey(buttons[2], 'ArrowLeft');
  assert.equal(ev5.defaultPrevented, true);
  assert.deepEqual(activeStates(), [false, true, false]);
  assert.deepEqual(selectedStates(), ['false', 'true', 'false']);
  assert.equal(focused, buttons[1]);
});

test('tabs: figures() enumerates figures inside and outside .tabs in document order regardless of active panel', () => {
  const html = [
    '<img id="before-img" alt="導入図" src="data:image/png;base64,iVBORw0KGgo=" />',
    '<div id="fig-tabs" class="tabs">',
    '  <div id="ft-p1">',
    '    <h3>タブ1</h3>',
    '    <svg id="tab1-svg" viewBox="0 0 100 100"><rect x="0" y="0" width="50" height="50" /></svg>',
    '    <pre id="tab1-mermaid" class="mermaid">flowchart TD\n  A --> B</pre>',
    '  </div>',
    '  <div id="ft-p2">',
    '    <h3>タブ2</h3>',
    '    <pre id="tab2-chart" class="chart">{"type":"bar","labels":["X"],"series":[{"values":[1]}]}</pre>',
    '    <img id="tab2-img" alt="比較図" src="data:image/png;base64,iVBORw0KGgo=" />',
    '  </div>',
    '</div>',
    '<svg id="after-svg" viewBox="0 0 100 100"><circle cx="50" cy="50" r="20" /></svg>',
  ].join('\n');

  const env = createTabsWorkspaceEnv(html);
  const expectedIds = ['before-img', 'tab1-svg', 'tab1-mermaid', 'tab2-chart', 'tab2-img', 'after-svg'];

  // Before enhancement
  assert.equal(JSON.stringify(env.commentsApi.figures().map((f) => f.id)), JSON.stringify(expectedIds));

  // After enhancement (tab 1 active, tab 2 hidden)
  assert.equal(env.tabsApi.renderNew(env.body), 1);
  assert.equal(JSON.stringify(env.commentsApi.figures().map((f) => f.id)), JSON.stringify(expectedIds));

  const p1 = env.body.querySelector('#ft-p1');
  const p2 = env.body.querySelector('#ft-p2');
  const figs = env.commentsApi.figures();
  figs[1].getBoundingClientRect = () =>
    p1.hasAttribute('data-tab-active') ? { left: 20, top: 100, width: 200, height: 100 } : { left: 0, top: 0, width: 0, height: 0 };
  figs[4].getBoundingClientRect = () =>
    p2.hasAttribute('data-tab-active') ? { left: 420, top: 200, width: 200, height: 100 } : { left: 0, top: 0, width: 0, height: 0 };

  const snapshot = {
    session_id: 's1',
    turn_id: 1,
    status: 'awaiting_input',
    threads: [
      { start: 0, end: 0, quote: 'タブ1のSVGへの描き込み', drawing: { target: 1, shapes: [{ kind: 'rect', from: [0.1, 0.2], to: [0.5, 0.6] }] }, messages: ['タブ1'] },
      { start: 0, end: 0, quote: '比較図への描き込み', drawing: { target: 4, shapes: [{ kind: 'line', from: [0.2, 0.3], to: [0.8, 0.7] }] }, messages: ['タブ2'] },
    ],
  };
  env.commentsApi.update(snapshot);
  env.drawApi.update(snapshot);

  const drawLayer = () => env.body.children.find((c) => c.classList.contains('draw-layer'));
  let layer = drawLayer();
  assert.ok(layer && layer.children.length === 1, 'only active tab 1 drawing should render initially');
  assert.equal(layer.children[0].style.left, '20px');
  assert.equal(layer.children[0].style.top, '100px');

  // Switch to tab 2 (tab 1 hidden, tab 2 active)
  const tabBtns = env.body.querySelector('#fig-tabs').children[0].children;
  tabBtns[1].emit('click', {});
  assert.equal(JSON.stringify(env.commentsApi.figures().map((f) => f.id)), JSON.stringify(expectedIds));

  layer = drawLayer();
  assert.ok(layer && layer.children.length === 1, 'only active tab 2 drawing should render after switching');
  assert.equal(layer.children[0].style.left, '420px');
  assert.equal(layer.children[0].style.top, '200px');
});

test('tabs: style.css defines panel hiding, scrollable tab-bar, ellipsis tab-btn, mobile fade mask, and focus-visible', () => {
  const css = fs.readFileSync(path.join(__dirname, '..', '..', 'web', 'style.css'), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '');

  const extractBraceBlock = (src, openIdx) => {
    let depth = 0;
    for (let i = openIdx; i < src.length; i += 1) {
      if (src[i] === '{') depth += 1;
      else if (src[i] === '}') {
        depth -= 1;
        if (depth === 0) return src.slice(openIdx + 1, i);
      }
    }
    return '';
  };

  // Inactive panel hiding rule
  const hideMatch = /\.body-content\s+\.tabs\[data-tabs-ready\]\s*>\s*:not\(\[data-tab-active\]\):not\(\.tab-bar\)\s*\{([^}]*)\}/.exec(css);
  assert.ok(hideMatch, 'inactive tab panel hiding rule should exist');
  assert.match(hideMatch[1], /display:\s*none\b/);

  // .tab-bar single-row horizontal scroll
  const barMatch = /\.body-content\s+\.tab-bar\s*\{([^}]*)\}/.exec(css);
  assert.ok(barMatch, '.body-content .tab-bar rule should exist');
  assert.match(barMatch[1], /overflow-x:\s*auto\b/);
  assert.match(barMatch[1], /flex-wrap:\s*nowrap\b/);

  // .tab-btn truncation with max-width and text-overflow: ellipsis
  const btnMatch = /\.body-content\s+\.tab-btn\s*\{([^}]*)\}/.exec(css);
  assert.ok(btnMatch, '.body-content .tab-btn rule should exist');
  assert.match(btnMatch[1], /max-width:\s*[^;]+/);
  assert.match(btnMatch[1], /text-overflow:\s*ellipsis\b/);

  // @media (max-width: 640px) .tab-bar fade mask
  const mediaMatch = /@media\s*\(\s*max-width:\s*640px\s*\)\s*\{/.exec(css);
  assert.ok(mediaMatch, '@media (max-width: 640px) block should exist');
  const mediaBody = extractBraceBlock(css, mediaMatch.index + mediaMatch[0].length - 1);
  const mobileTabBarMatch = /\.tab-bar\s*\{([^}]*)\}/.exec(mediaBody);
  assert.ok(mobileTabBarMatch, '@media (max-width: 640px) should define a .tab-bar rule');
  assert.match(mobileTabBarMatch[1], /mask-image\s*:/);

  // :focus-visible enumeration includes .tab-btn:focus-visible
  const focusRules = Array.from(css.matchAll(/([^{}]+:focus-visible[^{}]*)\{([^}]*)\}/g), (m) => m[1]);
  assert.ok(
    focusRules.some((sel) => /\.tab-btn:focus-visible\b/.test(sel)),
    ':focus-visible selector list must include .tab-btn:focus-visible',
  );
});

test('tabs: switching or revealing panels pauses video and audio elements inside hidden panels and guards missing methods', () => {
  const html = `
    <div id="media-tabs" class="tabs">
      <div id="mp1">
        <h3>タブ1</h3>
        <video id="t1-video" src="https://example.com/1.mp4"></video>
        <audio id="t1-audio" src="https://example.com/1.mp3"></audio>
      </div>
      <div id="mp2">
        <h3>タブ2</h3>
        <video id="t2-video" src="https://example.com/2.mp4"></video>
      </div>
      <div id="mp3">
        <h3>タブ3</h3>
        <audio id="t3-audio" src="https://example.com/3.mp3"></audio>
      </div>
    </div>
  `;
  const env = createTabsWorkspaceEnv(html);
  assert.equal(env.tabsApi.renderNew(env.body), 1);

  const container = env.body.querySelector('#media-tabs');
  const tabBtns = container.children[0].children;
  const mp1 = env.body.querySelector('#mp1');
  const mp2 = env.body.querySelector('#mp2');
  const mp3 = env.body.querySelector('#mp3');
  const t1Video = env.body.querySelector('#t1-video');
  const t1Audio = env.body.querySelector('#t1-audio');
  const t2Video = env.body.querySelector('#t2-video');
  const t3Audio = env.body.querySelector('#t3-audio');

  let t1VideoPauses = 0;
  let t1AudioPauses = 0;
  let t2VideoPauses = 0;
  let t3AudioPauses = 0;
  t1Video.pause = () => { t1VideoPauses += 1; };
  t1Audio.pause = () => { t1AudioPauses += 1; };
  t2Video.pause = () => { t2VideoPauses += 1; };
  t3Audio.pause = () => { t3AudioPauses += 1; };

  // Switch tab 1 -> tab 2: panel 1 media pauses, active panel 2 media does not
  tabBtns[1].emit('click', {});
  assert.equal(mp2.hasAttribute('data-tab-active'), true);
  assert.equal(t1VideoPauses, 1);
  assert.equal(t1AudioPauses, 1);
  assert.equal(t2VideoPauses, 0);
  assert.equal(t3AudioPauses, 1);

  // Reveal tab 1 (from tab 2 -> tab 1): panel 2 media pauses, panel 1 media does not
  assert.equal(env.tabsApi.reveal(t1Video), true);
  assert.equal(mp1.hasAttribute('data-tab-active'), true);
  assert.equal(t2VideoPauses, 1);
  assert.equal(t1VideoPauses, 1);
  assert.equal(t1AudioPauses, 1);

  // Defensive guards: missing querySelectorAll on panel or missing pause on media does not throw
  mp1.querySelectorAll = undefined;
  delete t3Audio.pause;
  assert.doesNotThrow(() => {
    tabBtns[2].emit('click', {});
    tabBtns[1].emit('click', {});
  });
  assert.equal(mp2.hasAttribute('data-tab-active'), true);
});
