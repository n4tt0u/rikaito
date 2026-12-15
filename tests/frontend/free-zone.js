'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const appModule = require('../../web/app.js');
const sanitizeModule = require('../../web/sanitize.js');
const { MockNode, createMockEnv } = require('./helpers/dom');
const { createFigureZoomEnv } = require('./helpers/figure');
const { createTabsWorkspaceEnv } = require('./helpers/panels');

// ---------------------------------------------------------------------------
// Free zone sanitizer (web/sanitize.js)
// ---------------------------------------------------------------------------

test('free zone: style is stripped outside .free and on .free itself, but kept on descendants inside .free', () => {
  const { env } = createMockEnv();
  const doc = env.document;
  const fragment = doc.createDocumentFragment();

  const outsideP = new MockNode(1, 'P');
  outsideP.setAttribute('style', 'display:flex;gap:12px');
  outsideP.appendChild(new MockNode(3, null, 'outside'));

  const nearMatchDiv = new MockNode(1, 'DIV');
  nearMatchDiv.setAttribute('class', 'free-card');
  const nearMatchChild = new MockNode(1, 'P');
  nearMatchChild.setAttribute('style', 'color:var(--diagram-muted)');
  nearMatchDiv.appendChild(nearMatchChild);

  const freeDiv = new MockNode(1, 'DIV');
  freeDiv.setAttribute('class', 'card free hero');
  freeDiv.setAttribute('style', 'color:red');

  const safeP = new MockNode(1, 'P');
  safeP.setAttribute('style', 'display:flex;gap:12px');
  safeP.appendChild(new MockNode(3, null, 'inside'));
  freeDiv.appendChild(safeP);

  const nestedSvg = new MockNode(1, 'SVG');
  nestedSvg.setAttribute('style', 'animation:free-fade-up .6s ease both');
  const nestedRect = new MockNode(1, 'RECT');
  nestedRect.setAttribute('style', 'color:var(--diagram-muted)');
  nestedSvg.appendChild(nestedRect);
  freeDiv.appendChild(nestedSvg);

  const svgWithFreeClass = new MockNode(1, 'SVG');
  svgWithFreeClass.setAttribute('class', 'free');
  svgWithFreeClass.setAttribute('style', 'display:flex');
  const rectInFreeClassSvg = new MockNode(1, 'RECT');
  rectInFreeClassSvg.setAttribute('style', 'display:flex');
  svgWithFreeClass.appendChild(rectInFreeClassSvg);

  for (const node of [outsideP, nearMatchDiv, freeDiv, svgWithFreeClass]) {
    sanitizeModule.sanitizeNodeInto(node, fragment, doc, false);
  }

  assert.equal(fragment.childNodes[0].getAttribute('style'), null);
  assert.equal(fragment.childNodes[1].childNodes[0].getAttribute('style'), null);

  const outFreeDiv = fragment.childNodes[2];
  assert.equal(outFreeDiv.getAttribute('class'), 'card free hero');
  assert.equal(outFreeDiv.getAttribute('style'), null);
  assert.equal(outFreeDiv.childNodes[0].getAttribute('style'), 'display:flex;gap:12px');
  assert.equal(outFreeDiv.childNodes[1].getAttribute('style'), 'animation:free-fade-up .6s ease both');
  assert.equal(outFreeDiv.childNodes[1].childNodes[0].getAttribute('style'), 'color:var(--diagram-muted)');

  const outFreeClassSvg = fragment.childNodes[3];
  assert.equal(outFreeClassSvg.getAttribute('style'), null);
  assert.equal(outFreeClassSvg.childNodes[0].getAttribute('style'), null);
});

test('free zone: isSafeInlineStyle blocks dangerous values and allows safe values', () => {
  const { env } = createMockEnv();
  const doc = env.document;

  const dangerousStyles = [
    'background:url(https://x)',
    'background:u\\rl(https://x)',
    'color:red; /* comment */',
    'background:image-set("https://x" 1x)',
    '--p:fixed',
    'position:var(--p)',
    'position:var(--diagram-x, fixed)',
    'position:var(--diagram-blue)',
    'position:fixed',
    'position: sticky',
    'position:fixed !important',
    '@import "https://x"',
    'background:src("https://x")',
    'background:cross-fade(red, blue)',
    'background:element(#id)',
    'width:expression(alert(1))',
    'background:javascript:alert(1)',
    'behavior:url(#default#VML)',
    '-moz-binding:none',
  ];

  assert.equal(sanitizeModule.isSafeInlineStyle(null), false);
  assert.equal(sanitizeModule.isSafeInlineStyle(123), false);

  for (const bad of dangerousStyles) {
    assert.equal(sanitizeModule.isSafeInlineStyle(bad), false, `expected unsafe: ${bad}`);

    const fragment = doc.createDocumentFragment();
    const freeDiv = new MockNode(1, 'DIV');
    freeDiv.setAttribute('class', 'free');
    const child = new MockNode(1, 'P');
    child.setAttribute('style', bad);
    freeDiv.appendChild(child);

    sanitizeModule.sanitizeNodeInto(freeDiv, fragment, doc, false);
    assert.equal(fragment.childNodes[0].childNodes[0].getAttribute('style'), null, `expected stripped: ${bad}`);
  }

  const safeStyles = [
    'display:flex;gap:12px',
    'color:var(--diagram-muted)',
    'animation:free-fade-up .6s ease both',
    'position:static',
    'position:relative',
    'position:absolute',
  ];

  for (const good of safeStyles) {
    assert.equal(sanitizeModule.isSafeInlineStyle(good), true, `expected safe: ${good}`);

    const fragment = doc.createDocumentFragment();
    const freeDiv = new MockNode(1, 'DIV');
    freeDiv.setAttribute('class', 'free');
    const child = new MockNode(1, 'P');
    child.setAttribute('style', good);
    freeDiv.appendChild(child);

    sanitizeModule.sanitizeNodeInto(freeDiv, fragment, doc, false);
    assert.equal(fragment.childNodes[0].childNodes[0].getAttribute('style'), good, `expected kept: ${good}`);
  }
});

test('sanitizer allows video and audio with controls and safe poster/src while stripping unsafe or disallowed attributes', () => {
  const { env } = createMockEnv();
  const doc = env.document;
  const fragment = doc.createDocumentFragment();

  const videoGood = new MockNode(1, 'VIDEO');
  videoGood.setAttribute('src', 'https://example.com/clip.mp4');
  videoGood.setAttribute('controls', 'controls');
  videoGood.setAttribute('poster', 'https://example.com/poster.jpg');
  videoGood.setAttribute('autoplay', '');
  videoGood.setAttribute('loop', '');
  videoGood.setAttribute('muted', '');
  videoGood.setAttribute('preload', 'auto');

  const videoBad = new MockNode(1, 'VIDEO');
  videoBad.setAttribute('src', 'data:image/png;base64,iVBORw0KGgo=');
  videoBad.setAttribute('poster', 'data:image/png;base64,iVBORw0KGgo=');

  const videoJsPoster = new MockNode(1, 'VIDEO');
  videoJsPoster.setAttribute('poster', 'javascript:alert(1)');

  const videoFtpPoster = new MockNode(1, 'VIDEO');
  videoFtpPoster.setAttribute('poster', 'ftp://example.com/poster.jpg');

  const audioGood = new MockNode(1, 'AUDIO');
  audioGood.setAttribute('src', 'https://example.com/sound.mp3');
  audioGood.setAttribute('controls', '');
  audioGood.setAttribute('poster', 'https://example.com/ignored.jpg');
  audioGood.setAttribute('autoplay', '');

  const divControls = new MockNode(1, 'DIV');
  divControls.setAttribute('controls', '');

  for (const node of [videoGood, videoBad, videoJsPoster, videoFtpPoster, audioGood, divControls]) {
    sanitizeModule.sanitizeNodeInto(node, fragment, doc, false);
  }

  const outVideoGood = fragment.childNodes[0];
  assert.equal(outVideoGood.tagName, 'VIDEO');
  assert.equal(outVideoGood.getAttribute('src'), 'https://example.com/clip.mp4');
  assert.equal(outVideoGood.hasAttribute('controls'), true);
  assert.equal(outVideoGood.getAttribute('controls'), '');
  assert.equal(outVideoGood.getAttribute('poster'), 'https://example.com/poster.jpg');
  assert.equal(outVideoGood.getAttribute('autoplay'), null);
  assert.equal(outVideoGood.getAttribute('loop'), null);
  assert.equal(outVideoGood.getAttribute('muted'), null);
  assert.equal(outVideoGood.getAttribute('preload'), null);

  const outVideoBad = fragment.childNodes[1];
  assert.equal(outVideoBad.getAttribute('src'), null);
  assert.equal(outVideoBad.getAttribute('poster'), null);

  assert.equal(fragment.childNodes[2].getAttribute('poster'), null);
  assert.equal(fragment.childNodes[3].getAttribute('poster'), null);

  const outAudioGood = fragment.childNodes[4];
  assert.equal(outAudioGood.tagName, 'AUDIO');
  assert.equal(outAudioGood.getAttribute('src'), 'https://example.com/sound.mp3');
  assert.equal(outAudioGood.hasAttribute('controls'), true);
  assert.equal(outAudioGood.getAttribute('controls'), '');
  assert.equal(outAudioGood.getAttribute('poster'), null);
  assert.equal(outAudioGood.getAttribute('autoplay'), null);

  assert.equal(fragment.childNodes[5].hasAttribute('controls'), false);
});

test('free zone: <style> is dropped inside .free, unwrapped unknown tags do not start free zone, and SMIL tags are stripped', () => {
  const { env } = createMockEnv();
  const doc = env.document;
  const fragment = doc.createDocumentFragment();

  const freeDiv = new MockNode(1, 'DIV');
  freeDiv.setAttribute('class', 'free');
  const styleNode = new MockNode(1, 'STYLE');
  styleNode.appendChild(new MockNode(3, null, 'body { color: red; }'));
  const keptP = new MockNode(1, 'P');
  keptP.setAttribute('style', 'color:var(--diagram-muted)');
  keptP.appendChild(new MockNode(3, null, 'ok'));
  freeDiv.appendChild(styleNode);
  freeDiv.appendChild(keptP);

  const unknownFree = new MockNode(1, 'WIDGET');
  unknownFree.setAttribute('class', 'free');
  const childOfUnknown = new MockNode(1, 'P');
  childOfUnknown.setAttribute('style', 'display:flex');
  childOfUnknown.appendChild(new MockNode(3, null, 'unwrapped'));
  unknownFree.appendChild(childOfUnknown);

  const svg = new MockNode(1, 'SVG');
  const animate = new MockNode(1, 'ANIMATE');
  animate.setAttribute('attributeName', 'x');
  const setEl = new MockNode(1, 'SET');
  setEl.setAttribute('attributeName', 'y');
  const rect = new MockNode(1, 'RECT');
  rect.setAttribute('width', '10');
  const svgWrappedDiv = new MockNode(1, 'DIV');
  svgWrappedDiv.setAttribute('class', 'free');
  const innerRect = new MockNode(1, 'RECT');
  innerRect.setAttribute('style', 'display:flex');
  svgWrappedDiv.appendChild(innerRect);
  svg.appendChild(animate);
  svg.appendChild(setEl);
  svg.appendChild(rect);
  svg.appendChild(svgWrappedDiv);

  for (const node of [freeDiv, unknownFree, svg]) {
    sanitizeModule.sanitizeNodeInto(node, fragment, doc, false);
  }

  const outFree = fragment.childNodes[0];
  assert.equal(outFree.childNodes.length, 1);
  assert.equal(outFree.childNodes[0].tagName, 'P');
  assert.equal(outFree.childNodes[0].getAttribute('style'), 'color:var(--diagram-muted)');

  const outUnwrappedP = fragment.childNodes[1];
  assert.equal(outUnwrappedP.tagName, 'P');
  assert.equal(outUnwrappedP.getAttribute('style'), null);
  assert.equal(outUnwrappedP.textContent, 'unwrapped');

  const outSvg = fragment.childNodes[2];
  assert.equal(
    outSvg.childNodes.some((n) => n.tagName && (n.tagName.toLowerCase() === 'animate' || n.tagName.toLowerCase() === 'set')),
    false
  );
  assert.equal(outSvg.childNodes.length, 2);
  assert.equal(outSvg.childNodes[0].tagName, 'rect');
  assert.equal(outSvg.childNodes[1].tagName, 'rect');
  assert.equal(outSvg.childNodes[1].getAttribute('style'), null);
});

// ---------------------------------------------------------------------------
// Free zone text exclusion and figure inclusion (web/comments.js)
// ---------------------------------------------------------------------------

test('free zone: text inside .free is excluded from comment offsets and surrounding prose offsets stay invariant across content edits', async () => {
  const html = [
    '<p>前文テキスト</p>',
    '<div id="free-slot" class="card free hero"><h3>自由タイトル</h3><p>自由ゾーンの初期テキスト</p></div>',
    '<div class="free-card"><p>通常カード</p></div>',
    '<p>後文テキスト</p>',
  ].join('');

  const env = createTabsWorkspaceEnv(html);
  env.commentsApi.update({ session_id: 's1', turn_id: 1, status: 'awaiting_input', threads: [] });

  const introNode = env.textNodesWith('前文テキスト')[0];
  const freeCardNode = env.textNodesWith('通常カード')[0];
  const outroNode = env.textNodesWith('後文テキスト')[0];

  const introSpan = await env.measureSelection(introNode, 0, introNode, introNode.length);
  const freeCardSpan = await env.measureSelection(freeCardNode, 0, freeCardNode, freeCardNode.length);
  const outroSpan = await env.measureSelection(outroNode, 0, outroNode, outroNode.length);

  assert.deepEqual(introSpan, { start: 0, end: 6, quote: '前文テキスト' });
  assert.deepEqual(
    freeCardSpan,
    { start: 6, end: 11, quote: '通常カード' },
    'non-.free sibling (including partial class name .free-card) keeps counting directly after intro without .free text',
  );
  assert.deepEqual(
    outroSpan,
    { start: 11, end: 17, quote: '後文テキスト' },
    'trailing prose offset must exclude text inside .free',
  );

  // Replace .free contents completely with much longer text and nested markup:
  // surrounding prose offsets must stay identical.
  const freeSlot = env.body.querySelector('#free-slot');
  freeSlot.replaceChildren();
  env.parseHtmlToNode(
    '<div><h4>差し替え後の見出し</h4><p>大幅に長くなった自由ゾーンの新しい本文テキスト1234567890</p><span>追加注釈</span></div>',
    freeSlot,
  );

  const afterIntro = await env.measureSelection(introNode, 0, introNode, introNode.length);
  const afterFreeCard = await env.measureSelection(freeCardNode, 0, freeCardNode, freeCardNode.length);
  const afterOutro = await env.measureSelection(outroNode, 0, outroNode, outroNode.length);

  assert.deepEqual(afterIntro, introSpan);
  assert.deepEqual(afterFreeCard, freeCardSpan);
  assert.deepEqual(afterOutro, outroSpan);

  // Highlight restoration uses the invariant offset space and skips .free completely.
  env.commentsApi.update({
    session_id: 's1',
    turn_id: 1,
    status: 'awaiting_input',
    threads: [{ ...outroSpan, messages: ['ここは？'] }],
  });
  const ranges = env.registry.get('questions').ranges;
  assert.equal(ranges.length, 1);
  assert.equal(ranges[0].startNode, outroNode);
  assert.equal(ranges[0].startOffset, 0);
  assert.equal(ranges[0].endNode, outroNode);
  assert.equal(ranges[0].endOffset, outroNode.length);
});

test('free zone: captureSelection rejects selections crossing or entering .free text while allowing selections ending at (first, 0)', async () => {
  const html = [
    '<p id="p-before">直前段落</p>',
    '<div id="free-box" class="free"><p id="p-free-1">自由一段目</p><p id="p-free-2">自由二段目</p></div>',
    '<p id="p-after">直後段落</p>',
  ].join('');

  const env = createTabsWorkspaceEnv(html);
  env.commentsApi.update({ session_id: 's1', turn_id: 1, status: 'awaiting_input', threads: [] });

  const pBefore = env.body.querySelector('#p-before');
  const freeBox = env.body.querySelector('#free-box');
  const pFree1 = env.body.querySelector('#p-free-1');
  const beforeText = env.textNodesWith('直前段落')[0];
  const freeText1 = env.textNodesWith('自由一段目')[0];
  const freeText2 = env.textNodesWith('自由二段目')[0];
  const afterText = env.textNodesWith('直後段落')[0];

  // Selections crossing or entering .free text must be rejected.
  for (const [startNode, startOff, endNode, endOff, label] of [
    [beforeText, 0, afterText, afterText.length, 'prose before across .free to prose after'],
    [beforeText, 0, freeText1, 1, 'prose before into first .free text node'],
    [freeText2, 1, afterText, afterText.length, 'last .free text node into prose after'],
    [freeText1, 0, freeText1, freeText1.length, 'wholly inside .free'],
  ]) {
    env.setRangeSelection(startNode, startOff, endNode, endOff);
    assert.equal(env.getEl('comment-detail').hidden, true, `${label}: comment-detail must stay hidden`);
    assert.equal(env.getEl('comment-write').hidden, true, `${label}: comment-write must stay hidden`);
    assert.equal(env.getEl('comment-bar').hidden, true, `${label}: comment-bar must stay hidden`);
  }

  // A selection whose end is (first, 0) (e.g. triple-clicking the preceding paragraph) must succeed.
  const endAtFirstZero = await env.measureSelection(beforeText, 0, freeText1, 0);
  assert.deepEqual(endAtFirstZero, { start: 0, end: 4, quote: '直前段落' });

  // Equivalent element-bounded triple-click endpoints before (first, 0) must also succeed.
  const endAtFreeParaZero = await env.measureSelection(pBefore, 0, pFree1, 0);
  assert.deepEqual(endAtFreeParaZero, { start: 0, end: 4, quote: '直前段落' });

  const endAtFreeBoxZero = await env.measureSelection(pBefore, 0, freeBox, 0);
  assert.deepEqual(endAtFreeBoxZero, { start: 0, end: 4, quote: '直前段落' });

  const endAtBodyFreeChild = await env.measureSelection(pBefore, 0, env.body, 1);
  assert.deepEqual(endAtBodyFreeChild, { start: 0, end: 4, quote: '直前段落' });

  // A selection starting at the exact end of .free text (last, last.length) into trailing prose must succeed.
  const startAtLastEnd = await env.measureSelection(freeText2, freeText2.length, afterText, afterText.length);
  assert.deepEqual(startAtLastEnd, { start: 4, end: 8, quote: '直後段落' });

  // A .free block with no text nodes (media-only) does not block selections spanning across it.
  freeBox.replaceChildren();
  env.parseHtmlToNode('<img src="data:image/png;base64,iVBORw0KGgo=" alt="media" />', freeBox);
  const acrossMediaFree = await env.measureSelection(beforeText, 0, afterText, afterText.length);
  assert.deepEqual(acrossMediaFree, { start: 0, end: 8, quote: '直前段落直後段落' });
});

test('free zone: captureSelection skips whitespace-only text nodes inside indented .free HTML', async () => {
  const html = [
    '<p id="p-before">直前段落</p>',
    '<div id="free-box" class="free">',
    '  <p id="p-free-1">自由一段目</p>',
    '  <p id="p-free-2">自由二段目</p>',
    '</div>',
    '<p id="p-after">直後段落</p>',
  ].join('\n');

  const env = createTabsWorkspaceEnv(html);
  env.commentsApi.update({ session_id: 's1', turn_id: 1, status: 'awaiting_input', threads: [] });

  const beforeText = env.textNodesWith('直前段落')[0];
  const freeText1 = env.textNodesWith('自由一段目')[0];
  const afterText = env.textNodesWith('直後段落')[0];

  // (a) Selection on preceding prose ending at the first real text node's offset 0 succeeds despite leading indentation whitespace.
  const endAtFirstRealZero = await env.measureSelection(beforeText, 0, freeText1, 0);
  assert.deepEqual(endAtFirstRealZero, { start: 0, end: 5, quote: '直前段落\n' });

  // (b) Selection spanning across .free with real text remains rejected.
  env.setRangeSelection(beforeText, 0, afterText, afterText.length);
  assert.equal(env.getEl('comment-detail').hidden, true);
  assert.equal(env.getEl('comment-write').hidden, true);
  assert.equal(env.getEl('comment-bar').hidden, true);
});

test('free zone: figures() includes svg, img, pre.chart, and pre.mermaid inside .free in document order, keeping stored drawings and page drawing support', () => {
  const html = [
    '<img id="before-img" alt="前の画像" src="data:image/png;base64,iVBORw0KGgo=" />',
    '<svg id="before-svg" viewBox="0 0 100 100"><rect x="0" y="0" width="50" height="50" /></svg>',
    '<div id="free-figs" class="free">',
    '  <svg id="free-svg" viewBox="0 0 100 100"><circle cx="50" cy="50" r="20" /></svg>',
    '  <img id="free-img" alt="自由画像" src="data:image/png;base64,iVBORw0KGgo=" />',
    '  <pre id="free-chart" class="chart">{"type":"bar","labels":["A"],"series":[{"values":[1]}]}</pre>',
    '  <pre id="free-mermaid" class="mermaid">flowchart TD\n  A --> B</pre>',
    '</div>',
    '<pre id="after-chart" class="chart">{"type":"bar","labels":["B"],"series":[{"values":[2]}]}</pre>',
    '<img id="after-img" alt="後の画像" src="data:image/png;base64,iVBORw0KGgo=" />',
  ].join('\n');

  const env = createTabsWorkspaceEnv(html);
  const expectedIds = [
    'before-img',
    'before-svg',
    'free-svg',
    'free-img',
    'free-chart',
    'free-mermaid',
    'after-chart',
    'after-img',
  ];
  assert.deepEqual(
    [...env.commentsApi.figures().map((f) => f.id)],
    expectedIds,
    'figures() must include svg, img, pre.chart, and pre.mermaid inside .free in document order',
  );

  // Adding more figures inside .free shifts later figure ordinals in document order.
  const freeFigs = env.body.querySelector('#free-figs');
  env.parseHtmlToNode(
    '<svg id="free-svg-2" viewBox="0 0 50 50"><rect x="0" y="0" width="20" height="20" /></svg><pre id="free-chart-2" class="chart">{}</pre>',
    freeFigs,
  );
  const updatedExpectedIds = [
    'before-img',
    'before-svg',
    'free-svg',
    'free-img',
    'free-chart',
    'free-mermaid',
    'free-svg-2',
    'free-chart-2',
    'after-chart',
    'after-img',
  ];
  assert.deepEqual(
    [...env.commentsApi.figures().map((f) => f.id)],
    updatedExpectedIds,
    'figures added inside .free must shift subsequent ordinals in document order',
  );

  // Drawing targets resolve in document order for both .free figures (#free-img at 3) and later figures (#after-img at 9).
  const freeImg = env.body.querySelector('#free-img');
  freeImg._rect = { left: 20, top: 180, width: 200, height: 100 };
  const afterImg = env.body.querySelector('#after-img');
  afterImg._rect = { left: 40, top: 320, width: 200, height: 100 };
  const snapshot = {
    session_id: 's1',
    turn_id: 1,
    status: 'awaiting_input',
    threads: [
      {
        start: 0,
        end: 0,
        quote: '自由画像への描き込み',
        drawing: { target: 3, shapes: [{ kind: 'rect', from: [0.1, 0.2], to: [0.5, 0.6] }] },
        messages: ['自由図確認'],
      },
      {
        start: 0,
        end: 0,
        quote: '後の画像への描き込み',
        drawing: { target: 9, shapes: [{ kind: 'rect', from: [0.1, 0.2], to: [0.5, 0.6] }] },
        messages: ['確認'],
      },
    ],
  };
  env.commentsApi.update(snapshot);
  env.drawApi.update(snapshot);
  const drawLayer = env.body.children.find((c) => c.classList.contains('draw-layer'));
  assert.ok(drawLayer && drawLayer.children.length === 2);
  assert.equal(drawLayer.children[0].style.left, '20px');
  assert.equal(drawLayer.children[0].style.top, '180px');
  assert.equal(drawLayer.children[1].style.left, '40px');
  assert.equal(drawLayer.children[1].style.top, '320px');

  // Tapping figures inside .free does not zoom, while stored figure_drawing threads inside and after .free render and open comment sheets.
  const freeEnv = createFigureZoomEnv();
  const freeThreads = [
    {
      start: 0,
      end: 0,
      quote: 'free svg drawing',
      drawing: { target: 0, shapes: [{ kind: 'rect', from: [0.1, 0.1], to: [0.5, 0.5] }] },
      messages: ['Q0'],
    },
    {
      start: 0,
      end: 0,
      quote: 'free img drawing',
      drawing: { target: 1, shapes: [{ kind: 'line', from: [0.1, 0.1], to: [0.9, 0.9] }] },
      messages: ['Q1'],
    },
    {
      start: 0,
      end: 0,
      quote: 'after svg drawing',
      drawing: { target: 2, shapes: [{ kind: 'rect', from: [0.2, 0.2], to: [0.8, 0.8] }] },
      messages: ['Q2'],
    },
  ];
  const freeSnap = {
    session_id: 's1',
    turn_id: 1,
    status: 'awaiting_input',
    screen: { title: 'Free Figures', body_html: null, questions: [] },
    threads: freeThreads,
  };
  freeEnv.emitState(freeSnap);
  const zFreeDiv = freeEnv.createEl('div', { class: 'free' });
  const zFreeSvg = freeEnv.createSvgEl('svg', {}, { left: 0, top: 0, width: 200, height: 100 });
  const zFreeImg = freeEnv.createEl('img', { src: 'data:image/png;base64,iVBORw0KGgo=' }, { left: 0, top: 120, width: 200, height: 100 });
  const zAfterSvg = freeEnv.createSvgEl('svg', {}, { left: 0, top: 240, width: 200, height: 100 });
  zFreeDiv.appendChild(zFreeSvg);
  zFreeDiv.appendChild(zFreeImg);
  freeEnv.body.appendChild(zFreeDiv);
  freeEnv.body.appendChild(zAfterSvg);
  freeEnv.emitState(freeSnap);

  assert.equal(freeEnv.window.rikaitoFigureZoom, undefined);
  assert.equal(freeEnv.bodyDrawLayer().querySelectorAll('.draw-overlay').length, 3);

  // Off-stroke clicks on .free and post-.free figures do nothing.
  freeEnv.click(zFreeSvg, { clientX: 180, clientY: 90 });
  assert.equal(freeEnv.sheet.open, false);

  // Stored drawing strokes on each ordinal open the matching comment thread.
  freeEnv.click(zFreeSvg, { clientX: 60, clientY: 30 });
  assert.equal(freeEnv.sheet.open, true);
  assert.equal(freeEnv.history.querySelector('blockquote').textContent, 'free svg drawing');
  freeEnv.sheet.close();

  freeEnv.click(zFreeImg, { clientX: 100, clientY: 170 });
  assert.equal(freeEnv.sheet.open, true);
  assert.equal(freeEnv.history.querySelector('blockquote').textContent, 'free img drawing');
  freeEnv.sheet.close();

  freeEnv.click(zAfterSvg, { clientX: 100, clientY: 290 });
  assert.equal(freeEnv.sheet.open, true);
  assert.equal(freeEnv.history.querySelector('blockquote').textContent, 'after svg drawing');
  freeEnv.sheet.close();
});

// ---------------------------------------------------------------------------
// Free zone CSS contract, media pause on tabs/steps/details, and print styles
// ---------------------------------------------------------------------------

test('free zone: style.css defines framed containment for .free (dashed border, no label), built-in keyframes, !important hiding, and @media print', () => {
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

  // 1) .free containment and framed rule (dashed border, no background, no ::before/::after content)
  const freeMatch = /\.body-content\s+\.free\s*\{([^}]*)\}/.exec(css);
  assert.ok(freeMatch, '.body-content .free rule should exist');
  const freeRule = freeMatch[1];
  assert.match(freeRule, /display:\s*flow-root\b/);
  assert.match(freeRule, /position:\s*relative\b/);
  assert.match(freeRule, /isolation:\s*isolate\b/);
  assert.match(freeRule, /z-index:\s*0\b/);
  assert.match(freeRule, /overflow:\s*clip\b/);
  assert.match(freeRule, /min-width:\s*0\b/);
  assert.match(freeRule, /border:\s*1px\s+dashed\s+var\(--diagram-border\)/);
  assert.match(freeRule, /border-radius:\s*10px\b/);
  assert.match(freeRule, /padding:\s*16px\b/);
  assert.match(freeRule, /margin:\s*12px\s+0\b/);
  assert.doesNotMatch(freeRule, /\bbackground(?:-|\s*:)/i, '.free must not define a background');
  assert.doesNotMatch(css, /\.free::?(?:before|after)\b/, '.free must not define ::before or ::after pseudo-elements');

  const freeMediaMatch = /\.body-content\s+\.free\s+video\s*,\s*\.body-content\s+\.free\s+audio\s*\{([^}]*)\}/.exec(css);
  assert.ok(freeMediaMatch, '.body-content .free video, .body-content .free audio rule should exist');
  assert.match(freeMediaMatch[1], /max-width:\s*100%/);

  // 2) Built-in keyframes for free zone animations
  for (const [name, expectedPatterns] of [
    ['free-fade-up', [/opacity:\s*0\b/, /translateY\(8px\)/, /opacity:\s*1\b/, /transform:\s*none\b/]],
    ['free-pulse', [/0%\s*,\s*100%\s*\{[^}]*opacity:\s*1\b/, /50%\s*\{[^}]*opacity:\s*0?\.35\b/]],
    ['free-slide-in', [/opacity:\s*0\b/, /translateX\(-8px\)/, /opacity:\s*1\b/, /transform:\s*none\b/]],
  ]) {
    const kfMatch = new RegExp(`@keyframes\\s+${name}\\s*\\{`).exec(css);
    assert.ok(kfMatch, `@keyframes ${name} should exist`);
    const kfBody = extractBraceBlock(css, kfMatch.index + kfMatch[0].length - 1);
    for (const pat of expectedPatterns) {
      assert.match(kfBody, pat, `@keyframes ${name} should match ${pat}`);
    }
  }

  // 3) Tab and paged step hiding rules use !important to beat inline display styles
  const tabHideMatch = /\.body-content\s+\.tabs\[data-tabs-ready\]\s*>\s*:not\(\[data-tab-active\]\):not\(\.tab-bar\)\s*\{([^}]*)\}/.exec(css);
  assert.ok(tabHideMatch, 'inactive tab panel hiding rule should exist');
  assert.match(tabHideMatch[1], /display:\s*none\s*!important\b/);

  const stepHideMatch = /\.body-content\s+ol\.steps\.paged\[data-steps-ready\]\s*>\s*li:not\(\[data-step-active\]\)\s*\{([^}]*)\}/.exec(css);
  assert.ok(stepHideMatch, 'inactive paged step hiding rule should exist');
  assert.match(stepHideMatch[1], /display:\s*none\s*!important\b/);

  // 4) @media print hides interactive UI, sets white body background, and uses the shared light palette
  const printMatch = /@media\s+print\s*\{/.exec(css);
  assert.ok(printMatch, '@media print block should exist');
  const printBody = extractBraceBlock(css, printMatch.index + printMatch[0].length - 1);

  const printRules = Array.from(printBody.matchAll(/([^{}]+)\{([^{}]*)\}/g), (m) => ({
    selector: m[1],
    selectors: m[1].split(',').map((s) => s.trim()).filter(Boolean),
    body: m[2],
  }));

  const hiddenInPrint = new Set();
  for (const rule of printRules) {
    if (/display:\s*none\s*!important\b/.test(rule.body)) {
      for (const sel of rule.selectors) hiddenInPrint.add(sel);
    }
  }
  for (const sel of [
    '.app-header',
    '#response-form',
    '#comment-bar',
    '#comment-sheet',
    '#page-draw-bar',
    '#idle-banner',
    '#closed-banner',
    '.tab-bar',
    '.step-nav',
  ]) {
    assert.equal(hiddenInPrint.has(sel), true, `@media print must hide ${sel} with display: none !important`);
  }
  assert.equal(hiddenInPrint.has('#draw-bar'), false, '@media print must not carry removed #draw-bar selector');
  assert.equal(hiddenInPrint.has('#image-lightbox'), false, '@media print must not carry removed #image-lightbox selector');

  const printBodyRule = printRules.find((r) => r.selectors.includes('body'));
  assert.ok(printBodyRule, '@media print should define a body rule');
  assert.match(printBodyRule.body, /background(?:-color)?:\s*(?:#fff(?:fff)?|white)\b/i);

  const lightRoot = /:root\s*\{([^}]*)\}/.exec(css);
  assert.ok(lightRoot, 'base :root block should exist');
  assert.match(lightRoot[1], /color-scheme:\s*light\b/);
  const screen = /@media\s+not\s+print\s*\{/.exec(css);
  assert.ok(screen, 'the dark palette must not apply when printing');
  const screenBody = extractBraceBlock(css, screen.index + screen[0].length - 1);
  assert.match(screenBody, /:root:not\(\[data-theme="light"\]\)\s*\{[^}]*color-scheme:\s*dark\b/);
  assert.doesNotMatch(printBody, /--[\w-]+\s*:|color-scheme\s*:/, 'print must use the shared light palette');

});

test('app: closing a <details> inside #body-content pauses nested video and audio via capture toggle listener', () => {
  const { env, byId } = createMockEnv();
  const bodyContent = byId.get('body-content');
  const listenerCalls = [];
  const origAdd = bodyContent.addEventListener.bind(bodyContent);
  bodyContent.addEventListener = (type, fn, options) => {
    listenerCalls.push({ type, options });
    return origAdd(type, fn, options);
  };

  const app = appModule.createApp(env);
  app.init();

  const toggleCall = listenerCalls.find((c) => c.type === 'toggle');
  assert.ok(toggleCall, '#body-content must register a toggle listener');
  assert.equal(toggleCall.options, true, 'toggle listener must use capture phase');

  const details = new MockNode(1, 'DETAILS');
  const video = new MockNode(1, 'VIDEO');
  const audio = new MockNode(1, 'AUDIO');
  let videoPauses = 0;
  let audioPauses = 0;
  video.pause = () => { videoPauses += 1; };
  audio.pause = () => { audioPauses += 1; };
  details.appendChild(video);
  details.appendChild(audio);
  details.querySelectorAll = (sel) => {
    const tags = sel.split(',').map((s) => s.trim().toLowerCase());
    return [video, audio].filter((el) => tags.includes(el.tagName.toLowerCase()));
  };
  bodyContent.appendChild(details);

  // Opening <details> must not pause media
  details.open = true;
  bodyContent.emit('toggle', { target: details });
  assert.equal(videoPauses, 0);
  assert.equal(audioPauses, 0);

  // Closing <details> pauses all nested media
  details.open = false;
  bodyContent.emit('toggle', { target: details });
  assert.equal(videoPauses, 1);
  assert.equal(audioPauses, 1);

  // Non-<details> target is ignored
  const nonDetails = new MockNode(1, 'DIV');
  nonDetails.open = false;
  let nonDetailsQueried = false;
  nonDetails.querySelectorAll = () => {
    nonDetailsQueried = true;
    return [];
  };
  bodyContent.emit('toggle', { target: nonDetails });
  assert.equal(nonDetailsQueried, false);

  // Missing #body-content does not throw during init
  const missingEnv = createMockEnv();
  const origGetById = missingEnv.env.document.getElementById;
  missingEnv.env.document.getElementById = (id) => (id === 'body-content' ? null : origGetById(id));
  const missingApp = appModule.createApp(missingEnv.env);
  assert.doesNotThrow(() => missingApp.init());
});
