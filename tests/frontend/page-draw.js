'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const appModule = require('../../web/app.js');
const { declarations, stylesheet } = require('./helpers/styles');
const { createMockEnv, createKeyEvent, flushComments } = require('./helpers/dom');
const { createZoomDom, createFigureZoomEnv } = require('./helpers/figure');

test('page draw: accepted response replaces a local drawing draft', () => {
  const env = createFigureZoomEnv();
  const turn = {
    session_id: 's1', turn_id: 1, threads: [],
    screen: { title: 'Drawing', body_html: '<p>Body</p>', questions: [] },
  };
  env.emitState({ ...turn, status: 'awaiting_input' });
  env.click(env.pageDrawBtn);
  const overlay = env.pageOverlay();
  env.dispatch(overlay, 'pointerdown', { button: 0, pointerId: 1, clientX: 80, clientY: 40 });
  env.dispatch(overlay, 'pointermove', { pointerId: 1, clientX: 240, clientY: 160 });
  env.dispatch(overlay, 'pointerup', { pointerId: 1 });
  const drawing = env.drawApi.collect().page_drawing;
  assert.equal(drawing.shapes.length, 1);
  const response = { answers: [], note: '' };
  env.emitState({ ...turn, status: 'submitted', response });
  assert.equal(env.drawApi.collect().page_drawing, undefined);
  assert.equal(env.body.querySelector('.draw-layer').childNodes.length, 0);
  const reload = createFigureZoomEnv();
  reload.emitState({ ...turn, status: 'submitted', response: { ...response, page_drawing: drawing } });
  assert.equal(reload.body.querySelector('.draw-layer').childNodes.length, 1);
});

test('page draw: transitioning to closed status exits active page drawing mode cleanly', () => {
  const env = createFigureZoomEnv();
  const screen = { title: 'Closing Page Mode', body_html: '<p>Body</p>', questions: [] };
  env.emitState({
    session_id: 's1',
    turn_id: 1,
    status: 'awaiting_input',
    screen,
    threads: [],
  });

  env.click(env.pageDrawBtn);
  assert.equal(env.drawApi.isPageMode(), true);
  assert.equal(env.pageDrawBar.hidden, false);
  const overlay = env.pageOverlay();
  env.dispatch(overlay, 'pointerdown', { button: 0, pointerId: 1, clientX: 80, clientY: 40 });
  env.dispatch(overlay, 'pointermove', { pointerId: 1, clientX: 240, clientY: 160 });
  env.dispatch(overlay, 'pointerup', { pointerId: 1 });
  assert.equal(env.drawApi.collect().page_drawing.shapes.length, 1);

  env.emitState({
    session_id: 's1',
    turn_id: 1,
    status: 'closed',
    screen,
    threads: [],
  });

  assert.equal(env.drawApi.isPageMode(), false);
  assert.equal(env.pageDrawBar.hidden, true);
  assert.equal(env.docBody.classList.contains('drawing-active'), false);
  assert.equal(env.docBody.classList.contains('page-drawing-active'), false);
  assert.equal(env.documentElement.classList.contains('page-drawing-active'), false);
  assert.equal(env.drawApi.collect().page_drawing.shapes.length, 1, 'drawn page shapes remain preserved after close');
});

test('submit shortcut: Ctrl+Enter submits directly without zoom guard', async () => {
  const env = createFigureZoomEnv();
  env.emitState({
    session_id: 's1',
    turn_id: 1,
    status: 'awaiting_input',
    screen: { title: 'Shortcut', body_html: null, questions: [] },
    threads: [],
  });
  const svg = env.createSvgEl('svg', {}, { left: 0, top: 0, width: 200, height: 100 });
  env.body.appendChild(svg);

  // Tapping the figure does not open any modal guard before Ctrl+Enter.
  env.click(svg, { clientX: 50, clientY: 50 });
  env.getEl('note-input').value = '図を確認しました';

  const ctrlEnter = createKeyEvent({ key: 'Enter', ctrlKey: true });
  env.window.emit('keydown', ctrlEnter);
  assert.equal(ctrlEnter.defaultPrevented, true);
  await Promise.resolve();
  assert.equal(env.fetchCalls.length, 1);
  assert.equal(env.fetchCalls[0].url, '/api/respond');
});

// ---------------------------------------------------------------------------
// Page drawing mode, header entry button, and threads (PR #59 follow-up)
// ---------------------------------------------------------------------------

test('page draw: index.html has #page-draw-btn in .header-actions with pencil SVG and 描く, and #page-draw-bar without #image-lightbox', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', '..', 'web', 'index.html'), 'utf8');
  const { ZoomNode, doc, parseHtmlToNode } = createZoomDom();
  const root = new ZoomNode(1, 'ROOT');
  parseHtmlToNode(html, root, doc);

  const headerActions = root.querySelector('.header-actions');
  assert.ok(headerActions, '.header-actions should exist');
  const btn = headerActions.querySelector('#page-draw-btn');
  assert.ok(btn, '#page-draw-btn must live inside .header-actions');
  assert.equal(btn.disabled || btn.hasAttribute('disabled'), true, '#page-draw-btn starts disabled');
  assert.equal(btn.textContent.trim(), '描く', '#page-draw-btn shows 描く label');

  const btnSvg = btn.querySelector('svg');
  assert.ok(btnSvg, '#page-draw-btn contains a pencil SVG icon');
  const pageBar = root.querySelector('#page-draw-bar');
  assert.ok(pageBar, '#page-draw-bar should exist');
  const pageBarPenSvg = pageBar.querySelector('[data-tool="pen"]').querySelector('svg');
  assert.ok(pageBarPenSvg, '#page-draw-bar pen SVG should exist');
  assert.equal(btnSvg.getAttribute('stroke-width'), pageBarPenSvg.getAttribute('stroke-width'));
  assert.equal(btnSvg.getAttribute('stroke-linecap'), pageBarPenSvg.getAttribute('stroke-linecap'));
  assert.equal(btnSvg.getAttribute('stroke-linejoin'), pageBarPenSvg.getAttribute('stroke-linejoin'));
  assert.equal(
    btnSvg.querySelector('path').getAttribute('d'),
    pageBarPenSvg.querySelector('path').getAttribute('d'),
    '#page-draw-btn must reuse the exact same pencil SVG path as #page-draw-bar',
  );

  assert.equal(root.querySelector('#image-lightbox'), null, '#image-lightbox must not exist');
  assert.equal(root.querySelector('#draw-bar'), null, '#draw-bar must not exist');
  assert.deepEqual(
    pageBar.querySelectorAll('.draw-tool-btn').map((b) => b.getAttribute('data-tool')),
    ['pen', 'rect', 'line'],
  );
  assert.equal(pageBar.querySelector('#page-draw-comment').textContent, 'コメントを書く');
  assert.equal(pageBar.querySelector('#page-draw-return').textContent, '残して回答に戻る');
});

test('page draw: #page-draw-btn is shown and enabled only while status is awaiting_input with a visible body', () => {
  const { ZoomNode, doc: zoomDoc, parseHtmlToNode } = createZoomDom();
  const prevDOMParser = globalThis.DOMParser;
  globalThis.DOMParser = class MockDOMParser {
    parseFromString(html) {
      const body = new ZoomNode(1, 'BODY');
      parseHtmlToNode(html, body, zoomDoc);
      return { body };
    }
  };

  try {
    const { env, byId, getEventSource } = createMockEnv();
    const app = appModule.createApp(env);
    app.init();

    const btn = byId.get('page-draw-btn');
    assert.equal(btn.disabled, true);
    assert.equal(btn.classList.contains('hidden'), true);

    const es = getEventSource();
    es.emit('state', { status: 'idle', turn_id: 0, screen: null });
    assert.equal(btn.disabled, true);
    assert.equal(btn.classList.contains('hidden'), true);

    // awaiting_input with screen: null behaves as idle and keeps button hidden/disabled
    es.emit('state', { status: 'awaiting_input', turn_id: 1, screen: null });
    assert.equal(btn.disabled, true);
    assert.equal(btn.classList.contains('hidden'), true);

    // awaiting_input without body (null, empty, or sanitized to empty) keeps button hidden/disabled
    let turnId = 2;
    for (const emptyBody of [null, '', '   ', '<script>alert(1)</script>']) {
      es.emit('state', {
        status: 'awaiting_input',
        turn_id: turnId++,
        screen: { title: 'Questions Only', body_html: emptyBody, questions: [{ id: 'q1', text: 'Q1' }] },
      });
      assert.equal(byId.get('body-section').classList.contains('hidden'), true);
      assert.equal(byId.get('export-btn').classList.contains('hidden'), true);
      assert.equal(btn.disabled, true);
      assert.equal(btn.classList.contains('hidden'), true);
    }

    const screen = { title: 'Draw Screen', body_html: '<p>説明</p>', questions: [] };
    es.emit('state', { status: 'awaiting_input', turn_id: turnId, screen });
    assert.equal(byId.get('body-section').classList.contains('hidden'), false);
    assert.equal(btn.disabled, false);
    assert.equal(btn.classList.contains('hidden'), false);

    es.emit('state', { status: 'submitted', turn_id: turnId, screen });
    assert.equal(btn.disabled, true);
    assert.equal(btn.classList.contains('hidden'), true);

    es.emit('state', { status: 'closed', turn_id: turnId, screen });
    assert.equal(btn.disabled, true);
    assert.equal(btn.classList.contains('hidden'), true);
  } finally {
    if (prevDOMParser === undefined) delete globalThis.DOMParser;
    else globalThis.DOMParser = prevDOMParser;
  }
});

test('page draw: entering page mode shows overlay + toolbar, locks scroll & blocks selection and body clicks, and preserves scroll on exit', () => {
  const env = createFigureZoomEnv();
  env.emitState({
    session_id: 's1',
    turn_id: 1,
    status: 'awaiting_input',
    screen: { title: 'Page Mode', body_html: '<p>Body</p>', questions: [] },
    threads: [],
  });
  const svg = env.createSvgEl('svg', {}, { left: 20, top: 30, width: 200, height: 100 });
  env.body.appendChild(svg);

  env.window.scrollX = 12;
  env.window.scrollY = 340;
  env.click(env.pageDrawBtn);

  assert.equal(env.drawApi.isPageMode(), true);
  assert.equal(env.pageDrawBar.hidden, false);
  assert.equal(env.docBody.classList.contains('drawing-active'), true);
  assert.equal(env.docBody.classList.contains('page-drawing-active'), true);
  assert.equal(env.documentElement.classList.contains('page-drawing-active'), true);
  assert.equal(env.pageDrawBtn.classList.contains('active'), true);
  assert.equal(env.pageDrawBtn.getAttribute('aria-pressed'), 'true');

  const overlay = env.pageOverlay();
  assert.ok(overlay, 'page overlay must render inside .draw-layer');
  assert.equal(overlay.classList.contains('is-editing'), true);
  assert.equal(overlay.style.width, '800px');
  assert.equal(overlay.style.height, '600px');

  // Clicks on body figures while in page mode are blocked rather than triggering comments or zoom.
  const figClick = env.click(svg, { clientX: 60, clientY: 60 });
  assert.equal(figClick.defaultPrevented, true);
  assert.equal(env.drawApi.isPageMode(), true);
  assert.equal(env.sheet.open, false);

  // selectstart is prevented while page mode is active
  const selEv = { defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } };
  env.emitDocument('selectstart', selEv);
  assert.equal(selEv.defaultPrevented, true, 'text selection cannot start during page mode');

  // Leaving via やめる restores scroll position even if scroll shifted while locked
  env.window.scrollY = 0;
  env.click(env.getEl('page-draw-return'));
  assert.equal(env.drawApi.isPageMode(), false);
  assert.equal(env.pageDrawBar.hidden, true);
  assert.equal(env.docBody.classList.contains('page-drawing-active'), false);
  assert.equal(env.documentElement.classList.contains('page-drawing-active'), false);
  assert.equal(env.window.scrollX, 12);
  assert.equal(env.window.scrollY, 340, 'scroll position is preserved when leaving page mode');
});

test('page draw: shapes use page-relative coords with measured ref dims, accumulate across re-entries, drop degenerate shapes, and respect submit exclusivity', async () => {
  const env = createFigureZoomEnv();
  env.body._rect = { left: 0, top: 0, width: 800, height: 600 };
  env.body.scrollHeight = 2000;
  env.emitState({
    session_id: 's1',
    turn_id: 1,
    status: 'awaiting_input',
    screen: { title: 'Collect Page Draw', body_html: '<p>Body</p>', questions: [] },
    threads: [],
  });

  // 1) Enter page mode and draw a rect + a degenerate zero-width rect + a small vertical pen step
  env.click(env.pageDrawBtn);
  const overlay1 = env.pageOverlay();
  env.dispatch(overlay1, 'pointerdown', { button: 0, pointerId: 1, clientX: 80, clientY: 200 });
  env.dispatch(overlay1, 'pointermove', { pointerId: 1, clientX: 400, clientY: 1000 });
  env.dispatch(overlay1, 'pointerup', { pointerId: 1 });

  // Degenerate zero-width rect (x unchanged)
  const overlayAfterRect = env.pageOverlay();
  env.dispatch(overlayAfterRect, 'pointerdown', { button: 0, pointerId: 2, clientX: 100, clientY: 300 });
  env.dispatch(overlayAfterRect, 'pointermove', { pointerId: 2, clientX: 100, clientY: 500 });
  env.dispatch(overlayAfterRect, 'pointerup', { pointerId: 2 });

  // Vertical pen move of 3px on 2000px tall page (0.0015 < raw MIN_STEP 0.002) must be kept
  env.click(env.pageToolBtn('pen'));
  const overlayForPen = env.pageOverlay();
  env.dispatch(overlayForPen, 'pointerdown', { button: 0, pointerId: 3, clientX: 200, clientY: 400 });
  env.dispatch(overlayForPen, 'pointermove', { pointerId: 3, clientX: 200, clientY: 403 });
  env.dispatch(overlayForPen, 'pointerup', { pointerId: 3 });

  let collected = JSON.parse(JSON.stringify(env.drawApi.collect()));
  assert.deepEqual(collected, [], 'no figure drawings exist yet');
  assert.deepEqual(
    JSON.parse(JSON.stringify(env.drawApi.collect().page_drawing)),
    {
      shapes: [
        { kind: 'rect', from: [0.1, 0.1], to: [0.5, 0.5] },
        { kind: 'pen', points: [[0.25, 0.2], [0.25, 0.2015]] },
      ],
      ref_width: 800,
      ref_height: 2000,
    },
  );

  // 2) Return to the answer, re-enter, and draw a line -> shapes accumulate
  env.click(env.getEl('page-draw-return'));
  assert.equal(env.drawApi.isPageMode(), false);
  env.click(env.pageDrawBtn);
  env.click(env.pageToolBtn('line'));
  const overlay2 = env.pageOverlay();
  env.dispatch(overlay2, 'pointerdown', { button: 0, pointerId: 4, clientX: 160, clientY: 1200 });
  env.dispatch(overlay2, 'pointermove', { pointerId: 4, clientX: 640, clientY: 1800 });
  env.dispatch(overlay2, 'pointerup', { pointerId: 4 });

  // 3) Pending mid-gesture degenerate line is dropped when collect() finalizes
  const overlay3 = env.pageOverlay();
  env.dispatch(overlay3, 'pointerdown', { button: 0, pointerId: 5, clientX: 300, clientY: 500 });
  const collectedAfterReentry = env.drawApi.collect();
  assert.equal(collectedAfterReentry.page_drawing.shapes.length, 3, 'valid shapes accumulate and degenerate pending line is dropped');

  // 4) The comment button opens the sheet anchored to the full accumulated page_drawing; closing keeps shapes
  env.click(env.getEl('page-draw-comment'));
  assert.equal(env.drawApi.isPageMode(), false);
  assert.equal(env.sheet.open, true);
  assert.equal(env.history.querySelector('blockquote').textContent, 'ページへの描き込み');
  env.sheet.close();
  assert.equal(env.drawApi.collect().page_drawing.shapes.length, 3, 'closing comment sheet preserves page shapes');

  // 5) Submit with ONLY page shapes sends page_drawing and omits drawings
  await env.app.submitResponse();
  const firstRespond = env.fetchCalls.find((c) => c.url === '/api/respond');
  assert.ok(firstRespond);
  const payload1 = JSON.parse(firstRespond.init.body);
  assert.equal('drawings' in payload1, false);
  assert.equal(payload1.page_drawing.shapes.length, 3);
  assert.equal(payload1.page_drawing.ref_width, 800);
  assert.equal(payload1.page_drawing.ref_height, 2000);

  // 6) Turn 2: resets turn 1 page shapes; tapping a figure produces no figure drawings,
  //    and drawing on the page sends page_drawing without drawings.
  env.emitState({
    session_id: 's1',
    turn_id: 2,
    status: 'awaiting_input',
    screen: { title: 'Turn Two Drawings', body_html: '<p>Body</p>', questions: [] },
    threads: [],
  });
  const turn2Collected = env.drawApi.collect();
  assert.equal(turn2Collected.length, 0);
  assert.equal(turn2Collected.page_drawing, undefined, 'turn transition resets page shapes');

  const svg = env.createSvgEl('svg', {}, { left: 10, top: 10, width: 200, height: 100 });
  env.body.appendChild(svg);

  // Tapping figure 0 does nothing and produces no session figure drawings
  env.click(svg, { clientX: 50, clientY: 50 });
  assert.equal(env.window.rikaitoFigureZoom, undefined);
  assert.equal(env.sheet.open, false);
  assert.equal(env.drawApi.collect().length, 0);

  // Draw on the page
  env.click(env.pageDrawBtn);
  env.click(env.pageToolBtn('rect'));
  const pOverlay = env.pageOverlay();
  env.dispatch(pOverlay, 'pointerdown', { button: 0, pointerId: 7, clientX: 80, clientY: 200 });
  env.dispatch(pOverlay, 'pointermove', { pointerId: 7, clientX: 400, clientY: 600 });
  env.dispatch(pOverlay, 'pointerup', { pointerId: 7 });
  env.click(env.getEl('page-draw-return'));

  const pageOnlyCollected = env.drawApi.collect();
  assert.equal(pageOnlyCollected.length, 0);
  assert.equal(pageOnlyCollected.page_drawing.shapes.length, 1);

  await env.app.submitResponse();
  const respondCalls = env.fetchCalls.filter((c) => c.url === '/api/respond');
  assert.equal(respondCalls.length, 2);
  const payload2 = JSON.parse(respondCalls[1].init.body);
  assert.equal('drawings' in payload2, false);
  assert.equal(payload2.page_drawing.shapes.length, 1);
  assert.ok(env.pageOverlay(), 'page shapes remain rendered in the session after submit');
});

test('page draw: page-drawing thread renders overlay, figure interior taps inside the page rect open it, and reply copies thread page_drawing', async () => {
  const env = createFigureZoomEnv();
  env.body._rect = { left: 0, top: 0, width: 800, height: 2000 };

  const figDrawing = { target: 0, shapes: [{ kind: 'rect', from: [0.1, 0.1], to: [0.9, 0.9] }] };
  const pageDrawing = {
    shapes: [
      { kind: 'rect', from: [0.05, 0.05], to: [0.9, 0.35] },
      { kind: 'line', from: [0.1, 0.6], to: [0.9, 0.6] },
      { kind: 'pen', points: [[0.15, 0.42], [0.35, 0.42]] },
    ],
    ref_width: 400,
    ref_height: 1000,
  };
  const snapshot = {
    session_id: 's1',
    turn_id: 1,
    status: 'awaiting_input',
    screen: { title: 'Thread Priority', body_html: '<p>Plain body</p>', questions: [] },
    threads: [
      { start: 0, end: 0, quote: '図0への描き込み', drawing: figDrawing, messages: ['図への質問', '図への回答'] },
      { start: 0, end: 0, quote: 'ページ全体の配置', page_drawing: pageDrawing, messages: ['配置質問', '配置回答'] },
    ],
  };

  env.emitState(snapshot);
  const fig0 = env.createSvgEl('svg', { id: 'fig0' }, { left: 100, top: 150, width: 200, height: 150 });
  const fig1 = env.createSvgEl('svg', { id: 'fig1' }, { left: 100, top: 400, width: 200, height: 500 });
  env.body.appendChild(fig0);
  env.body.appendChild(fig1);
  env.emitState(snapshot);

  // Overlay renders sized to #body-content box
  const pOverlay = env.pageOverlay();
  assert.ok(pOverlay, 'page-drawing thread renders an overlay in .draw-layer');
  assert.equal(pOverlay.style.width, '800px');
  assert.equal(pOverlay.style.height, '2000px');
  assert.equal(pOverlay.classList.contains('is-editing'), false, 'display overlay stays non-editing');

  // Thread list shows page-drawing thread like drawing threads using its quote as label
  env.click(env.getEl('comment-inbox'));
  assert.equal(env.sheet.open, true);
  assert.equal(env.history.children.length, 2);
  assert.equal(env.history.children[1].textContent, 'ページ全体の配置');
  assert.equal(env.history.children[1].classList.contains('is-drawing'), true);
  env.sheet.close();

  // 1) Tap on fig0 inside the page rect -> hits fig0's figure drawing (figure drawing > page drawing)
  env.click(fig0, { clientX: 200, clientY: 225 });
  assert.equal(env.sheet.open, true);
  assert.equal(env.history.querySelector('blockquote').textContent, '図0への描き込み');
  env.sheet.close();

  // 2) Tap on fig1 interior inside the page rect [100..700] (no figure drawing on fig1) -> opens the page-drawing thread (figures have no tap behavior of their own, and there is no zoom)
  env.click(fig1, { clientX: 200, clientY: 500 });
  assert.equal(env.window.rikaitoFigureZoom, undefined);
  assert.equal(env.sheet.open, true);
  assert.equal(env.history.querySelector('blockquote').textContent, 'ページ全体の配置');
  env.sheet.close();

  // 3) Tap on a plain body area inside the page rect -> opens page-drawing thread
  const plainPara = env.body.querySelector('p');
  assert.ok(plainPara, 'plain body paragraph should exist');
  env.click(plainPara, { clientX: 500, clientY: 500 });
  assert.equal(env.sheet.open, true);
  assert.equal(env.history.querySelector('blockquote').textContent, 'ページ全体の配置');

  // Reply to the page-drawing thread copies thread.page_drawing (preserving ref_width/ref_height)
  env.input.value = '追加の確認です';
  env.input.oninput();
  env.form.onsubmit({ preventDefault() {} });
  await flushComments();
  const commentPost = env.fetchCalls.find((c) => c.url === '/api/comment');
  assert.ok(commentPost);
  const commentBody = JSON.parse(commentPost.init.body);
  assert.equal('drawing' in commentBody, false);
  assert.deepEqual(commentBody.page_drawing, pageDrawing);
  assert.equal(commentBody.start, 0);
  assert.equal(commentBody.end, 0);
  assert.equal(commentBody.quote, 'ページ全体の配置');
  env.sheet.close();

  // 4) Pixel-based hit tolerance on tall page (y = 0.6 => 1200px): 40px away (0.02 rel) must NOT hit!
  env.click(env.body, { clientX: 400, clientY: 1240 });
  assert.equal(env.sheet.open, false, '40px vertical offset on 2000px page is outside pixel hit tolerance');
  // 10px away from y=1200 hits the page line
  env.click(env.body, { clientX: 400, clientY: 1210 });
  assert.equal(env.sheet.open, true, '10px vertical offset on 2000px page is within pixel hit tolerance');
  env.sheet.close();

  // 5) Tap on fig1 OUTSIDE the page rect (y = 800 is outside [100..700]) and away from pen stroke (y = 840) -> does nothing
  env.click(fig1, { clientX: 200, clientY: 800 });
  assert.equal(env.sheet.open, false);

  // 6) Tap ON the page rect bottom border crossing fig1 (y = 0.35 => 700px) -> opens page-drawing thread
  env.click(fig1, { clientX: 200, clientY: 700 });
  assert.equal(env.sheet.open, true);
  assert.equal(env.history.querySelector('blockquote').textContent, 'ページ全体の配置');
  env.sheet.close();

  // 7) Tap ON the page pen stroke drawn over fig1 (y = 0.42 => 840px) -> opens page-drawing thread
  env.click(fig1, { clientX: 200, clientY: 840 });
  assert.equal(env.sheet.open, true);
  assert.equal(env.history.querySelector('blockquote').textContent, 'ページ全体の配置');
  env.sheet.close();

  // 8) Tapping fig1 outside the page rect and away from any stroke still does nothing
  env.click(fig1, { clientX: 200, clientY: 800 });
  assert.equal(env.sheet.open, false);
});

test('page draw: session pen stroke over figure opens sheet, figure interior inside enclosing page rect opens it too, and non-figure blocks reach page hit', () => {
  const env = createFigureZoomEnv();
  env.body._rect = { left: 0, top: 0, width: 800, height: 1000 };

  const pageDrawing = {
    shapes: [{ kind: 'rect', from: [0.05, 0.05], to: [0.9, 0.5] }],
    ref_width: 800,
    ref_height: 1000,
  };
  env.emitState({
    session_id: 's1',
    turn_id: 1,
    status: 'awaiting_input',
    screen: { title: 'Figure vs Page Stroke', body_html: '<p>Body</p>', questions: [] },
    threads: [
      { start: 0, end: 0, quote: 'ページ枠', page_drawing: pageDrawing, messages: ['枠の質問'] },
    ],
  });

  const chartPre = env.createEl('pre', { class: 'chart' }, { left: 100, top: 100, width: 200, height: 80 });
  const mermaidPre = env.createEl('pre', { class: 'mermaid' }, { left: 100, top: 200, width: 200, height: 80 });
  const brokenImg = env.createEl('img', { alt: 'broken' }, { left: 100, top: 300, width: 200, height: 80 });
  const inlineImg = env.createEl(
    'img',
    { src: 'data:image/png;base64,iVBORw0KGgo=', alt: 'ok' },
    { left: 100, top: 450, width: 200, height: 100 },
  );
  env.body.appendChild(chartPre);
  env.body.appendChild(mermaidPre);
  env.body.appendChild(brokenImg);
  env.body.appendChild(inlineImg);

  assert.equal(env.commentsApi.figures().length, 4, 'figures() ordinal counting stays unchanged');

  // Unrendered chart/mermaid/broken-img inside the page rect reach normal resolution (page rect interior hit)
  for (const [el, x, y, label] of [
    [chartPre, 200, 140, 'pre.chart'],
    [mermaidPre, 200, 240, 'pre.mermaid'],
    [brokenImg, 200, 340, 'img without src'],
  ]) {
    env.click(el, { clientX: x, clientY: y });
    assert.equal(env.sheet.open, true, `${label} inside page rect must open page-drawing sheet`);
    assert.equal(env.history.querySelector('blockquote').textContent, 'ページ枠');
    env.sheet.close();
  }

  // Inline img inside page rect: interior tap opens the page-drawing thread (no zoom; figures have no tap behavior of their own), and so does the rect border (y=500)
  env.click(inlineImg, { clientX: 200, clientY: 470 });
  assert.equal(env.window.rikaitoFigureZoom, undefined);
  assert.equal(env.sheet.open, true, 'tapping rect interior over inline img opens page-drawing thread');
  assert.equal(env.history.querySelector('blockquote').textContent, 'ページ枠');
  env.sheet.close();

  env.click(inlineImg, { clientX: 200, clientY: 500 });
  assert.equal(env.sheet.open, true, 'tapping rect border over inline img opens page-drawing thread');
  assert.equal(env.history.querySelector('blockquote').textContent, 'ページ枠');
  env.sheet.close();

  // Draw an uncommitted session pen stroke over inlineImg (at y=530) and exit via やめる
  env.click(env.pageDrawBtn);
  env.click(env.pageToolBtn('pen'));
  const overlay = env.bodyDrawLayer().querySelectorAll('.page-draw-overlay').find((o) => o.classList.contains('is-editing'));
  env.dispatch(overlay, 'pointerdown', { button: 0, pointerId: 1, clientX: 120, clientY: 530 });
  env.dispatch(overlay, 'pointermove', { pointerId: 1, clientX: 280, clientY: 530 });
  env.dispatch(overlay, 'pointerup', { pointerId: 1 });
  env.click(env.getEl('page-draw-return'));
  assert.equal(env.drawApi.isPageMode(), false);

  env.click(inlineImg, { clientX: 200, clientY: 530 });
  assert.equal(env.sheet.open, true, 'tapping uncommitted page pen stroke over figure opens page-drawing sheet');
  assert.equal(env.history.querySelector('blockquote').textContent, 'ページへの描き込み');
  env.sheet.close();
  // Closing a never-saved page drawing returns to page edit mode; exit so
  // the following tap resolves through normal page-drawing hit testing.
  env.drawApi.exitPageMode();

  env.click(inlineImg, { clientX: 200, clientY: 470 });
  assert.equal(env.sheet.open, true, 'tapping figure away from session pen stroke but inside the stored page rect opens the stored page-drawing thread');
  assert.equal(env.history.querySelector('blockquote').textContent, 'ページ枠');
  env.sheet.close();
});

test('draw 3-state: stored page threads use .is-stored overlay while session drafts use active overlay and deduplicate against active', () => {
  const env = createFigureZoomEnv();
  env.body._rect = { left: 0, top: 0, width: 800, height: 1000 };
  const storedPageThread = {
    start: 0,
    end: 0,
    quote: 'ページへの描き込み',
    page_drawing: {
      shapes: [{ kind: 'rect', from: [0.1, 0.1], to: [0.4, 0.4] }],
      ref_width: 800,
      ref_height: 1000,
    },
    messages: ['配置の確認'],
  };
  env.emitState({
    session_id: 's1',
    turn_id: 1,
    status: 'awaiting_input',
    screen: { title: '3-State Page', body_html: '<p>Body</p>', questions: [] },
    threads: [storedPageThread],
  });

  let overlays = env.bodyDrawLayer().querySelectorAll('.page-draw-overlay');
  assert.equal(overlays.length, 1);
  assert.equal(overlays[0].classList.contains('is-stored'), true);
  assert.equal(overlays[0].querySelectorAll('rect').length, 2);

  env.click(env.pageDrawBtn);
  env.click(env.pageToolBtn('line'));
  const editOverlay = env.bodyDrawLayer().querySelectorAll('.page-draw-overlay')
    .find((o) => o.classList.contains('is-editing'));
  assert.equal(editOverlay.classList.contains('is-stored'), false);
  env.dispatch(editOverlay, 'pointerdown', { button: 0, pointerId: 1, clientX: 80, clientY: 600 });
  env.dispatch(editOverlay, 'pointermove', { pointerId: 1, clientX: 400, clientY: 800 });
  env.dispatch(editOverlay, 'pointerup', { pointerId: 1 });
  env.click(env.getEl('page-draw-return'));

  overlays = env.bodyDrawLayer().querySelectorAll('.page-draw-overlay');
  assert.equal(overlays.length, 2);
  assert.equal(overlays[0].classList.contains('is-stored'), true);
  assert.equal(overlays[0].querySelectorAll('rect').length, 2);
  assert.equal(overlays[0].querySelectorAll('path').length, 0);
  assert.equal(overlays[1].classList.contains('is-stored'), false);
  assert.equal(overlays[1].querySelectorAll('path').length, 2);
  assert.equal(overlays[1].querySelectorAll('rect').length, 0);

  env.click(env.pageDrawBtn);
  env.click(env.pageToolBtn('rect'));
  const editOverlay2 = env.bodyDrawLayer().querySelectorAll('.page-draw-overlay')
    .find((o) => o.classList.contains('is-editing'));
  env.dispatch(editOverlay2, 'pointerdown', { button: 0, pointerId: 2, clientX: 320, clientY: 400 });
  env.dispatch(editOverlay2, 'pointermove', { pointerId: 2, clientX: 80, clientY: 100 });
  env.dispatch(editOverlay2, 'pointerup', { pointerId: 2 });
  env.click(env.getEl('page-draw-return'));

  overlays = env.bodyDrawLayer().querySelectorAll('.page-draw-overlay');
  assert.equal(overlays.length, 1);
  assert.equal(overlays[0].classList.contains('is-stored'), false);
  assert.equal(overlays[0].querySelectorAll('rect').length, 2);
  assert.equal(overlays[0].querySelectorAll('path').length, 2);
});

test('draw 3-state: setFocusThread promotes page thread to active overlay, clears on null/text/turn change, and keeps focus across same-turn update', () => {
  const env = createFigureZoomEnv();
  env.body._rect = { left: 0, top: 0, width: 800, height: 1000 };
  const thread1 = {
    start: 0,
    end: 0,
    quote: 'ページ枠1',
    page_drawing: { shapes: [{ kind: 'rect', from: [0.1, 0.1], to: [0.3, 0.3] }], ref_width: 800, ref_height: 1000 },
    messages: ['枠1'],
  };
  const thread2 = {
    start: 0,
    end: 0,
    quote: 'ページ線2',
    page_drawing: { shapes: [{ kind: 'line', from: [0.5, 0.5], to: [0.8, 0.8] }], ref_width: 800, ref_height: 1000 },
    messages: ['線2'],
  };
  env.emitState({
    session_id: 's1',
    turn_id: 1,
    status: 'awaiting_input',
    screen: { title: 'Focus Page', body_html: '<p>Body</p>', questions: [] },
    threads: [thread1, thread2],
  });

  env.drawApi.setFocusThread(thread1);
  let overlays = env.bodyDrawLayer().querySelectorAll('.page-draw-overlay');
  assert.equal(overlays.length, 2);
  assert.equal(overlays[0].classList.contains('is-stored'), true);
  assert.equal(overlays[0].querySelectorAll('rect').length, 0);
  assert.equal(overlays[0].querySelectorAll('path').length, 2);
  assert.equal(overlays[1].classList.contains('is-stored'), false);
  assert.equal(overlays[1].querySelectorAll('rect').length, 2);
  assert.equal(overlays[1].querySelectorAll('path').length, 0);

  env.emitState({
    session_id: 's1',
    turn_id: 1,
    status: 'awaiting_input',
    screen: { title: 'Focus Page', body_html: '<p>Body</p>', questions: [] },
    threads: [{ ...thread1, messages: ['枠1', '回答'] }, thread2],
  });
  overlays = env.bodyDrawLayer().querySelectorAll('.page-draw-overlay');
  assert.equal(overlays.length, 2);
  assert.equal(overlays[0].classList.contains('is-stored'), true);
  assert.equal(overlays[0].querySelectorAll('path').length, 2);
  assert.equal(overlays[1].classList.contains('is-stored'), false);
  assert.equal(overlays[1].querySelectorAll('rect').length, 2);

  env.drawApi.setFocusThread(null);
  overlays = env.bodyDrawLayer().querySelectorAll('.page-draw-overlay');
  assert.equal(overlays.length, 2);
  assert.equal(overlays[0].classList.contains('is-stored'), true);
  assert.equal(overlays[0].classList.contains('is-unread'), false);
  assert.equal(overlays[0].querySelectorAll('rect').length, 0);
  assert.equal(overlays[0].querySelectorAll('path').length, 2);
  assert.equal(overlays[1].classList.contains('is-stored'), true);
  assert.equal(overlays[1].classList.contains('is-unread'), true);
  assert.equal(overlays[1].querySelectorAll('rect').length, 2);
  assert.equal(overlays[1].querySelectorAll('path').length, 0);

  env.drawApi.setFocusThread(thread2);
  assert.equal(env.bodyDrawLayer().querySelectorAll('.page-draw-overlay').length, 2);
  env.drawApi.setFocusThread({ start: 0, end: 4, quote: 'Body', messages: ['text'] });
  overlays = env.bodyDrawLayer().querySelectorAll('.page-draw-overlay');
  assert.equal(overlays.length, 2);
  assert.equal(overlays[0].classList.contains('is-stored'), true);
  assert.equal(overlays[0].classList.contains('is-unread'), false);
  assert.equal(overlays[1].classList.contains('is-stored'), true);
  assert.equal(overlays[1].classList.contains('is-unread'), true);

  env.drawApi.setFocusThread(thread1);
  assert.equal(env.bodyDrawLayer().querySelectorAll('.page-draw-overlay').length, 2);
  env.emitState({
    session_id: 's1',
    turn_id: 2,
    status: 'awaiting_input',
    screen: { title: 'Turn 2', body_html: '<p>Turn 2</p>', questions: [] },
    threads: [thread1],
  });
  overlays = env.bodyDrawLayer().querySelectorAll('.page-draw-overlay');
  assert.equal(overlays.length, 1);
  assert.equal(overlays[0].classList.contains('is-stored'), true);
});

test('draw 3-state: entering page edit mode clears focus and setFocusThread while editing exits edit mode', () => {
  const env = createFigureZoomEnv();
  env.body._rect = { left: 0, top: 0, width: 800, height: 1000 };
  const pageThread = {
    start: 0,
    end: 0,
    quote: 'ページ枠',
    page_drawing: { shapes: [{ kind: 'rect', from: [0.1, 0.1], to: [0.3, 0.3] }], ref_width: 800, ref_height: 1000 },
    messages: ['枠'],
  };
  env.emitState({
    session_id: 's1',
    turn_id: 1,
    status: 'awaiting_input',
    screen: { title: 'Edit Clears Focus', body_html: '<p>Body</p>', questions: [] },
    threads: [pageThread],
  });

  assert.equal(env.drawApi.isEditing(), false);
  env.drawApi.setFocusThread(pageThread);
  let overlays = env.bodyDrawLayer().querySelectorAll('.page-draw-overlay');
  assert.equal(overlays.length, 1);
  assert.equal(overlays[0].classList.contains('is-stored'), false);

  assert.equal(env.drawApi.enterPageMode(), true);
  assert.equal(env.drawApi.isEditing(), true);
  overlays = env.bodyDrawLayer().querySelectorAll('.page-draw-overlay');
  assert.equal(overlays.length, 2);
  assert.equal(overlays[0].classList.contains('is-stored'), true);
  assert.equal(overlays[0].classList.contains('is-editing'), false);
  assert.equal(overlays[1].classList.contains('is-stored'), false);
  assert.equal(overlays[1].classList.contains('is-editing'), true);
  env.drawApi.exitPageMode();
  assert.equal(env.drawApi.isEditing(), false);

  env.window.scrollY = 180;
  assert.equal(env.drawApi.enterPageMode(), true);
  env.window.scrollY = 0;
  env.drawApi.setFocusThread(pageThread);
  assert.equal(env.drawApi.isEditing(), false, 'setFocusThread must exit page edit mode');
  assert.equal(env.drawApi.isPageMode(), false);
  assert.equal(env.pageDrawBar.hidden, true);
  assert.equal(env.window.scrollY, 180, 'exiting page mode restores scroll');
  overlays = env.bodyDrawLayer().querySelectorAll('.page-draw-overlay');
  assert.equal(overlays.length, 1);
  assert.equal(overlays[0].classList.contains('is-stored'), false);
  assert.equal(overlays[0].classList.contains('is-editing'), false);
});

test('page draw unread: a stored page thread with an unread reply uses both .is-stored and .is-unread', () => {
  const env = createFigureZoomEnv();
  env.body._rect = { left: 0, top: 0, width: 800, height: 1000 };
  const pageDrawing = {
    shapes: [{ kind: 'rect', from: [0.1, 0.1], to: [0.4, 0.4] }],
    ref_width: 800,
    ref_height: 1000,
  };
  env.emitState({
    session_id: 's1',
    turn_id: 1,
    status: 'awaiting_input',
    screen: { title: 'Unread Page', body_html: '<p>Body</p>', questions: [] },
    threads: [
      { start: 0, end: 0, quote: 'ページへの描き込み', page_drawing: pageDrawing, messages: ['配置の質問', '配置の回答'] },
    ],
  });

  const overlays = env.bodyDrawLayer().querySelectorAll('.page-draw-overlay');
  assert.equal(overlays.length, 1);
  assert.equal(overlays[0].classList.contains('is-stored'), true, 'unread stored shapes stay dimmed');
  assert.equal(overlays[0].classList.contains('is-unread'), true, 'the unread reply colors the stored shapes');
});

test('page draw unread: opening then closing the sheet returns the page thread to the plain stored overlay', () => {
  const env = createFigureZoomEnv();
  env.body._rect = { left: 0, top: 0, width: 800, height: 1000 };
  const pageDrawing = {
    shapes: [{ kind: 'rect', from: [0.1, 0.1], to: [0.4, 0.4] }],
    ref_width: 800,
    ref_height: 1000,
  };
  env.emitState({
    session_id: 's1',
    turn_id: 1,
    status: 'awaiting_input',
    screen: { title: 'Read Page', body_html: '<p>Body</p>', questions: [] },
    threads: [
      { start: 0, end: 0, quote: 'ページへの描き込み', page_drawing: pageDrawing, messages: ['配置の質問', '配置の回答'] },
    ],
  });

  env.commentsApi.openPageDrawingComment(pageDrawing);
  assert.equal(env.sheet.open, true);
  env.sheet.close();

  const overlays = env.bodyDrawLayer().querySelectorAll('.page-draw-overlay');
  assert.equal(overlays.length, 1);
  assert.equal(overlays[0].classList.contains('is-stored'), true);
  assert.equal(overlays[0].classList.contains('is-unread'), false, 'showing the sheet marks the reply read');
});

test('page draw unread: a pending page thread with only the user message stays on the plain stored overlay', () => {
  const env = createFigureZoomEnv();
  env.body._rect = { left: 0, top: 0, width: 800, height: 1000 };
  const pageDrawing = {
    shapes: [{ kind: 'line', from: [0.2, 0.2], to: [0.6, 0.6] }],
    ref_width: 800,
    ref_height: 1000,
  };
  env.emitState({
    session_id: 's1',
    turn_id: 1,
    status: 'awaiting_input',
    screen: { title: 'Pending Page', body_html: '<p>Body</p>', questions: [] },
    threads: [
      { start: 0, end: 0, quote: 'ページへの描き込み', page_drawing: pageDrawing, messages: ['配置の質問'] },
    ],
  });

  const overlays = env.bodyDrawLayer().querySelectorAll('.page-draw-overlay');
  assert.equal(overlays.length, 1);
  assert.equal(overlays[0].classList.contains('is-stored'), true);
  assert.equal(overlays[0].classList.contains('is-unread'), false, 'a pending thread has no reply to mark unread');
});

test('page draw unread: a reply arriving in a later snapshot moves the page thread to the unread overlay', () => {
  const env = createFigureZoomEnv();
  env.body._rect = { left: 0, top: 0, width: 800, height: 1000 };
  const pageDrawing = {
    shapes: [{ kind: 'rect', from: [0.1, 0.1], to: [0.4, 0.4] }],
    ref_width: 800,
    ref_height: 1000,
  };
  env.emitState({
    session_id: 's1',
    turn_id: 1,
    status: 'awaiting_input',
    screen: { title: 'Live Page', body_html: '<p>Body</p>', questions: [] },
    threads: [
      { start: 0, end: 0, quote: 'ページへの描き込み', page_drawing: pageDrawing, messages: ['配置の質問'] },
    ],
  });

  let overlays = env.bodyDrawLayer().querySelectorAll('.page-draw-overlay');
  assert.equal(overlays.length, 1);
  assert.equal(overlays[0].classList.contains('is-stored'), true, 'the pending thread starts on the stored overlay');
  assert.equal(overlays[0].classList.contains('is-unread'), false, 'no reply yet means no unread overlay');

  env.emitState({
    session_id: 's1',
    turn_id: 1,
    status: 'awaiting_input',
    screen: { title: 'Live Page', body_html: '<p>Body</p>', questions: [] },
    threads: [
      { start: 0, end: 0, quote: 'ページへの描き込み', page_drawing: pageDrawing, messages: ['配置の質問', '配置の回答'] },
    ],
  });

  overlays = env.bodyDrawLayer().querySelectorAll('.page-draw-overlay');
  assert.equal(overlays.length, 1);
  assert.equal(overlays[0].classList.contains('is-stored'), true);
  assert.equal(overlays[0].classList.contains('is-unread'), true, 'the arriving reply moves the thread to the unread overlay');
});

test('page draw unread: an open page thread paints on the active overlay, not the unread overlay', () => {
  const env = createFigureZoomEnv();
  env.body._rect = { left: 0, top: 0, width: 800, height: 1000 };
  const pageDrawing = {
    shapes: [{ kind: 'rect', from: [0.1, 0.1], to: [0.4, 0.4] }],
    ref_width: 800,
    ref_height: 1000,
  };
  env.emitState({
    session_id: 's1',
    turn_id: 1,
    status: 'awaiting_input',
    screen: { title: 'Focused Page', body_html: '<p>Body</p>', questions: [] },
    threads: [
      { start: 0, end: 0, quote: 'ページへの描き込み', page_drawing: pageDrawing, messages: ['配置の質問', '配置の回答'] },
    ],
  });

  env.commentsApi.openPageDrawingComment(pageDrawing);
  assert.equal(env.sheet.open, true);
  const overlays = env.bodyDrawLayer().querySelectorAll('.page-draw-overlay');
  assert.equal(overlays.length, 1);
  assert.equal(overlays[0].classList.contains('is-stored'), false, 'the focused thread is painted at full opacity');
  assert.equal(overlays[0].classList.contains('is-unread'), false, 'the focused thread is never painted on the unread overlay');
  env.sheet.close();
});

test('page draw: successful comment send clears draft shapes, prevents mixing into next drawing, and renders saved thread in .is-stored', async () => {
  const env = createFigureZoomEnv();
  env.body._rect = { left: 0, top: 0, width: 800, height: 1000 };
  env.emitState({
    session_id: 's1',
    turn_id: 1,
    status: 'awaiting_input',
    screen: { title: 'Page Draft Clear', body_html: '<p>Body</p>', questions: [] },
    threads: [],
  });

  env.click(env.pageDrawBtn);
  const ov1 = env.bodyDrawLayer().querySelectorAll('.page-draw-overlay')
    .find((o) => o.classList.contains('is-editing'));
  env.dispatch(ov1, 'pointerdown', { button: 0, pointerId: 1, clientX: 80, clientY: 100 });
  env.dispatch(ov1, 'pointermove', { pointerId: 1, clientX: 320, clientY: 400 });
  env.dispatch(ov1, 'pointerup', { pointerId: 1 });
  env.click(env.getEl('page-draw-comment'));
  assert.equal(env.sheet.open, true);

  env.input.value = '最初のページ描き込み';
  env.input.oninput();
  env.form.onsubmit({ preventDefault() {} });
  await flushComments();

  assert.equal(env.sheet.open, true, 'sheet remains open on success');
  const commentPost = env.fetchCalls.find((c) => c.url === '/api/comment');
  assert.ok(commentPost);
  const sentPayload = JSON.parse(commentPost.init.body);
  assert.equal(sentPayload.page_drawing.shapes.length, 1);
  assert.equal('page_drawing' in env.drawApi.collect(), false, 'sent page shapes must be cleared from collect()');

  const savedThread = {
    start: 0,
    end: 0,
    quote: sentPayload.quote,
    page_drawing: sentPayload.page_drawing,
    messages: [sentPayload.message],
  };
  env.emitState({
    session_id: 's1',
    turn_id: 1,
    status: 'awaiting_input',
    screen: { title: 'Page Draft Clear', body_html: '<p>Body</p>', questions: [] },
    threads: [savedThread],
  });
  assert.equal('page_drawing' in env.drawApi.collect(), false);

  env.sheet.close();
  const overlays = env.bodyDrawLayer().querySelectorAll('.page-draw-overlay');
  assert.equal(overlays.length, 1);
  assert.equal(overlays[0].classList.contains('is-stored'), true, 'saved shape renders on .is-stored overlay');
  assert.equal(overlays[0].querySelectorAll('rect').length, 2);

  env.click(env.pageDrawBtn);
  env.click(env.pageToolBtn('line'));
  const ov2 = env.bodyDrawLayer().querySelectorAll('.page-draw-overlay')
    .find((o) => o.classList.contains('is-editing'));
  env.dispatch(ov2, 'pointerdown', { button: 0, pointerId: 2, clientX: 400, clientY: 600 });
  env.dispatch(ov2, 'pointermove', { pointerId: 2, clientX: 640, clientY: 800 });
  env.dispatch(ov2, 'pointerup', { pointerId: 2 });

  const nextCollected = JSON.parse(JSON.stringify(env.drawApi.collect().page_drawing));
  assert.equal(nextCollected.shapes.length, 1, 'new drawing must not include already-sent shape');
  assert.equal(nextCollected.shapes[0].kind, 'line');
});

test('draw: clearDraftShapes removes only matching sent page shapes and preserves shapes added after returning to edit', async () => {
  let resolveCommentPost;
  const env = createFigureZoomEnv((url) => {
    if (url === '/api/comment') {
      return new Promise((resolve) => {
        resolveCommentPost = resolve;
      });
    }
    return Promise.resolve({ ok: true, status: 200, json: async () => ({ ok: true }) });
  });
  env.body._rect = { left: 0, top: 0, width: 800, height: 1000 };
  env.emitState({
    session_id: 's1',
    turn_id: 1,
    status: 'awaiting_input',
    screen: { title: 'Preserve Added Shapes', body_html: '<p>Body</p>', questions: [] },
    threads: [],
  });

  env.click(env.pageDrawBtn);
  const ov1 = env.bodyDrawLayer().querySelectorAll('.page-draw-overlay')
    .find((o) => o.classList.contains('is-editing'));
  env.dispatch(ov1, 'pointerdown', { button: 0, pointerId: 1, clientX: 80, clientY: 100 });
  env.dispatch(ov1, 'pointermove', { pointerId: 1, clientX: 240, clientY: 300 });
  env.dispatch(ov1, 'pointerup', { pointerId: 1 });
  env.click(env.getEl('page-draw-comment'));

  env.input.value = '送信中テスト';
  env.input.oninput();
  env.form.onsubmit({ preventDefault() {} });

  env.sheet.close();
  assert.equal(env.drawApi.isPageMode(), true);
  env.click(env.pageToolBtn('line'));
  const ov2 = env.bodyDrawLayer().querySelectorAll('.page-draw-overlay')
    .find((o) => o.classList.contains('is-editing'));
  env.dispatch(ov2, 'pointerdown', { button: 0, pointerId: 2, clientX: 400, clientY: 600 });
  env.dispatch(ov2, 'pointermove', { pointerId: 2, clientX: 640, clientY: 800 });
  env.dispatch(ov2, 'pointerup', { pointerId: 2 });
  assert.equal(env.drawApi.collect().page_drawing.shapes.length, 2);

  resolveCommentPost({ ok: true, status: 200 });
  await flushComments();

  const remainingPage = JSON.parse(JSON.stringify(env.drawApi.collect().page_drawing));
  assert.equal(remainingPage.shapes.length, 1, 'added line must survive clearDraftShapes');
  assert.equal(remainingPage.shapes[0].kind, 'line');
  env.drawApi.exitPageMode();
});

test('comment draft return: closing sheet mid-send followed by failure restores return target on reopened sheet, while SSE-stored thread suppresses edit return', async () => {
  let resolveOrRejectPost;
  const env = createFigureZoomEnv((url) => {
    if (url === '/api/comment') {
      return new Promise((resolve) => {
        resolveOrRejectPost = resolve;
      });
    }
    return Promise.resolve({ ok: true, status: 200, json: async () => ({ ok: true }) });
  });
  env.body._rect = { left: 0, top: 0, width: 800, height: 1000 };
  env.emitState({
    session_id: 's1',
    turn_id: 1,
    status: 'awaiting_input',
    screen: { title: 'Inflight Close', body_html: '<p>Body</p>', questions: [] },
    threads: [],
  });

  const draftPageEntry = {
    shapes: [{ kind: 'rect', from: [0.2, 0.2], to: [0.5, 0.5] }],
    ref_width: 800,
    ref_height: 1000,
  };
  env.commentsApi.openPageDrawingComment(draftPageEntry);
  assert.equal(env.sheet.open, true);

  env.input.value = '通信中に閉じる';
  env.input.oninput();
  env.form.onsubmit({ preventDefault() {} });

  env.sheet.close();
  assert.equal(env.sheet.open, false);
  assert.equal(env.drawApi.isPageMode(), true);

  resolveOrRejectPost({ ok: false, status: 500 });
  await flushComments();
  assert.equal(env.sheet.open, true);
  assert.equal(env.drawApi.isPageMode(), false);
  assert.ok(env.history.textContent.includes('送信できませんでした'));

  env.sheet.close();
  assert.equal(env.drawApi.isPageMode(), true, 'closing reopened sheet after mid-send close + failure must return to page mode');
  env.drawApi.exitPageMode();

  env.commentsApi.openPageDrawingComment(draftPageEntry);
  env.emitState({
    session_id: 's1',
    turn_id: 1,
    status: 'awaiting_input',
    screen: { title: 'Inflight Close', body_html: '<p>Body</p>', questions: [] },
    threads: [{
      start: 0,
      end: 0,
      quote: 'ページへの描き込み',
      page_drawing: draftPageEntry,
      messages: ['SSE先行保存'],
    }],
  });
  env.sheet.close();
  assert.equal(env.drawApi.isPageMode(), false, 'closing sheet for already-stored thread must not enter edit mode');
});

test('draw 3-state: style.css defines .draw-overlay.is-stored with opacity .35', () => {
  const css = fs.readFileSync(path.join(__dirname, '..', '..', 'web', 'style.css'), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '');
  const match = /\.draw-overlay\.is-stored\s*\{([^}]*)\}/.exec(css);
  assert.ok(match, '.draw-overlay.is-stored rule should exist');
  assert.match(match[1], /opacity:\s*0?\.35\b/);
});

test('page draw: #page-draw-btn toggles page mode without duplicate listeners across theme toggles', () => {
  const env = createFigureZoomEnv();
  env.emitState({
    session_id: 's1',
    turn_id: 1,
    status: 'awaiting_input',
    screen: { title: 'Toggle Test', body_html: '<p>Body</p>', questions: [] },
    threads: [],
  });

  const themeBtn = env.getEl('theme-toggle-btn');
  env.click(themeBtn);
  env.click(themeBtn);
  env.click(themeBtn);

  env.click(env.pageDrawBtn);
  assert.equal(env.drawApi.isPageMode(), true, 'first click enters page mode');
  assert.equal(env.pageDrawBtn.classList.contains('active'), true);
  assert.equal(env.pageDrawBtn.getAttribute('aria-pressed'), 'true');

  env.click(env.pageDrawBtn);
  assert.equal(env.drawApi.isPageMode(), false, 'second click exits page mode');
  assert.equal(env.pageDrawBtn.classList.contains('active'), false);
  assert.equal(env.pageDrawBtn.getAttribute('aria-pressed'), 'false');
});

test('page draw: enterPageMode refuses when there is no drawable body box', () => {
  const env = createFigureZoomEnv();
  env.body._rect = { left: 0, top: 0, width: 0, height: 0 };
  env.body.scrollHeight = 0;
  env.emitState({
    session_id: 's1',
    turn_id: 1,
    status: 'awaiting_input',
    screen: { title: 'No Box', body_html: null, questions: [] },
    threads: [],
  });

  assert.equal(env.drawApi.enterPageMode(), false);
  assert.equal(env.drawApi.isPageMode(), false);
  assert.equal(env.docBody.classList.contains('page-drawing-active'), false);
  assert.equal(env.documentElement.classList.contains('page-drawing-active'), false);
  assert.equal(env.pageDrawBar.hidden, true);
});

test('page draw: interactive elements and existing text-comment ranges inside a page rect win over page drawing', () => {
  const env = createFigureZoomEnv();
  env.body._rect = { left: 0, top: 0, width: 800, height: 1000 };
  env.document.createRange = () => ({
    setStart() {},
    setEnd() {},
    selectNodeContents() {},
    getClientRects: () => [{ left: 100, right: 300, top: 100, bottom: 140 }],
    toString: () => '',
  });

  const pageDrawing = {
    shapes: [{ kind: 'rect', from: [0.05, 0.05], to: [0.9, 0.9] }],
    ref_width: 800,
    ref_height: 1000,
  };
  env.emitState({
    session_id: 's1',
    turn_id: 1,
    status: 'awaiting_input',
    screen: {
      title: 'Interactive & Text Priority',
      body_html: [
        '<p id="commented-p">コメント対象</p>',
        '<details><summary id="sum">詳細を開く</summary><p>中身</p></details>',
        '<a id="ext-link" href="https://example.com">リンク</a>',
        '<p id="plain-p">通常本文</p>',
      ].join(''),
      questions: [],
    },
    threads: [
      { start: 0, end: 6, quote: 'コメント対象', messages: ['テキスト質問'] },
      { start: 0, end: 0, quote: 'ページ枠', page_drawing: pageDrawing, messages: ['ページ質問'] },
    ],
  });

  const sum = env.body.querySelector('summary');
  const sumChild = env.createEl('span');
  sum.appendChild(sumChild);
  const plainBtn = env.createEl('button', { type: 'button' });
  const tabBtn = env.createEl('button', { type: 'button', class: 'tab-btn' });
  const stepBtn = env.createEl('button', { type: 'button', class: 'step-nav-btn' });
  const sortTh = env.createEl('th', { class: 'sortable-th' });
  const textInput = env.createEl('input', { type: 'text' });
  for (const extra of [plainBtn, tabBtn, stepBtn, sortTh, textInput]) {
    env.body.appendChild(extra);
  }

  const extLink = env.body.querySelector('a[href]');
  for (const el of [sum, sumChild, plainBtn, tabBtn, stepBtn, sortTh, textInput, extLink]) {
    assert.ok(el, 'interactive element should exist');
    const ev = env.click(el, { clientX: 400, clientY: 400 });
    assert.equal(ev.defaultPrevented, false, `${el.tagName} click must pass through untouched`);
    assert.equal(env.sheet.open, false, `${el.tagName} click must not open page-drawing sheet`);
  }

  const paragraphs = env.body.querySelectorAll('p');
  const commentedP = paragraphs.find((p) => p.textContent === 'コメント対象');
  env.click(commentedP, { clientX: 150, clientY: 120 });
  assert.equal(env.sheet.open, true);
  assert.equal(env.history.querySelector('blockquote').textContent, 'コメント対象');
  env.sheet.close();

  const plainP = paragraphs.find((p) => p.textContent === '通常本文');
  env.click(plainP, { clientX: 500, clientY: 500 });
  assert.equal(env.sheet.open, true);
  assert.equal(env.history.querySelector('blockquote').textContent, 'ページ枠');
});

test('page draw: clicking over an existing text-comment highlight while in page mode does not open the sheet', () => {
  const env = createFigureZoomEnv();
  env.body._rect = { left: 0, top: 0, width: 800, height: 600 };
  env.document.createRange = () => ({
    setStart() {},
    setEnd() {},
    selectNodeContents() {},
    getClientRects: () => [{ left: 20, right: 220, top: 20, bottom: 60 }],
    toString: () => '',
  });

  env.emitState({
    session_id: 's1',
    turn_id: 1,
    status: 'awaiting_input',
    screen: { title: 'Page Mode Click Block', body_html: '<p id="target-p">ハイライト本文</p>', questions: [] },
    threads: [{ start: 0, end: 7, quote: 'ハイライト本文', messages: ['質問'] }],
  });

  const targetP = env.body.querySelectorAll('p').find((p) => p.textContent === 'ハイライト本文');
  assert.ok(targetP);

  env.click(env.pageDrawBtn);
  assert.equal(env.drawApi.isPageMode(), true);

  const clickEv = env.click(targetP, { clientX: 80, clientY: 40 });
  assert.equal(clickEv.defaultPrevented, true, 'page mode blocks body click default action');
  assert.equal(env.sheet.open, false, 'clicking a text-comment highlight during page mode must not open the sheet');

  const overlayEv = env.click(env.pageOverlay(), { clientX: 80, clientY: 40 });
  assert.equal(overlayEv.defaultPrevented, true);
  assert.equal(env.sheet.open, false);

  let bubbleDefaultPrevented = false;
  env.body.listeners.get('click')
    .filter((entry) => !entry.capture)
    .forEach((entry) => entry.fn({
      target: targetP,
      clientX: 80,
      clientY: 40,
      preventDefault() { bubbleDefaultPrevented = true; },
    }));
  assert.equal(bubbleDefaultPrevented, false);
  assert.equal(env.sheet.open, false, 'comments.js body click handler must return early during page mode');
});

test('page draw: advancing to a new turn or session during page mode does not restore old turn scroll position', () => {
  const env = createFigureZoomEnv();
  env.emitState({
    session_id: 's1',
    turn_id: 1,
    status: 'awaiting_input',
    screen: { title: 'Turn 1', body_html: '<p>Turn 1 body</p>', questions: [] },
    threads: [],
  });

  env.window.scrollX = 10;
  env.window.scrollY = 450;
  env.click(env.pageDrawBtn);
  assert.equal(env.drawApi.isPageMode(), true);

  env.emitState({
    session_id: 's1',
    turn_id: 2,
    status: 'awaiting_input',
    screen: { title: 'Turn 2', body_html: '<p>Turn 2 body</p>', questions: [] },
    threads: [],
  });

  assert.equal(env.drawApi.isPageMode(), false);
  assert.equal(env.docBody.classList.contains('page-drawing-active'), false);
  assert.equal(env.documentElement.classList.contains('page-drawing-active'), false);
  assert.equal(env.pageDrawBar.hidden, true);
  assert.equal(env.window.scrollY, 0, 'turn change must keep scroll at top instead of restoring old turn scrollY');
});

test('page draw: style.css defines .page-draw-btn in header-button family with theme variables, scroll/selection lock, and #page-draw-bar', () => {
  const css = stylesheet().replace(/\/\*[\s\S]*?\*\//g, '');
  const block = selector => declarations(css, selector);
  const btnRule = block('.page-draw-btn');
  assert.match(btnRule, /height:\s*36px/);
  assert.match(btnRule, /border-radius:\s*8px/);
  assert.match(btnRule, /font-size:\s*0\.82rem/);
  assert.match(btnRule, /background-color:\s*var\(--bg-subtle\)/);
  assert.match(btnRule, /border:\s*1px\s+solid\s+var\(--border-light\)/);
  assert.match(btnRule, /color:\s*var\(--text-secondary\)/);
  assert.doesNotMatch(btnRule, /#[0-9a-fA-F]{3,8}\b|rgba?\(/, '.page-draw-btn must use theme variables, not hardcoded colors');

  const activeRule = block('.page-draw-btn.active');
  assert.match(activeRule, /background-color:\s*var\(--primary-subtle\)/);
  assert.match(activeRule, /border-color:\s*var\(--primary-border\)/);
  assert.match(activeRule, /color:\s*var\(--primary-accent-text\)/);

  const focusRules = Array.from(css.matchAll(/([^{}]+:focus-visible[^{}]*)\{([^}]*)\}/g), (m) => m[1]);
  assert.ok(
    focusRules.some((sel) => /\.page-draw-btn:focus-visible\b/.test(sel)),
    ':focus-visible selector list must include .page-draw-btn:focus-visible',
  );

  assert.match(css, /html\.page-drawing-active[\s\S]*?overflow:\s*hidden/, 'page mode must lock scroll');
  assert.match(css, /body\.page-drawing-active[\s\S]*?user-select:\s*none/, 'page mode must disable text selection');
  assert.ok(css.includes('#page-draw-bar'), 'style.css must style #page-draw-bar');
});
