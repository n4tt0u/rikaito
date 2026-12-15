'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createDrawApi } = require('./helpers/drawing');
const { createZoomDom, createFigureZoomEnv } = require('./helpers/figure');

// ---------------------------------------------------------------------------
// Inline figures (zoom/figure-edit removed) and stored figure_drawing threads
// ---------------------------------------------------------------------------

test('figure zoom removed: tapping figures does nothing and no zoom/figure-edit APIs are exposed', () => {
  const env = createFigureZoomEnv();
  env.emitState({
    session_id: 's1',
    turn_id: 1,
    status: 'awaiting_input',
    screen: { title: 'No Zoom', body_html: null, questions: [] },
    threads: [],
  });
  const svg = env.createSvgEl('svg', {}, { left: 10, top: 20, width: 200, height: 100 });
  const rect = env.createSvgEl('rect', {});
  svg.appendChild(rect);
  const img = env.createEl(
    'img',
    { src: 'data:image/png;base64,iVBORw0KGgo=', alt: '図' },
    { left: 10, top: 140, width: 200, height: 100 }
  );
  env.body.appendChild(svg);
  env.body.appendChild(img);

  assert.equal(env.window.rikaitoFigureZoom, undefined);
  assert.equal(env.drawApi.setZoomTarget, undefined);
  assert.equal(env.drawApi.exitZoomEdit, undefined);

  for (const status of ['awaiting_input', 'submitted', 'closed']) {
    env.emitState({
      session_id: 's1',
      turn_id: 1,
      status,
      screen: { title: 'No Zoom', body_html: null, questions: [] },
      threads: [],
    });
    const svgEv = env.click(rect, { clientX: 50, clientY: 50 });
    assert.equal(svgEv.defaultPrevented, false);
    assert.equal(env.sheet.open, false);

    const imgEv = env.click(img, { clientX: 50, clientY: 180 });
    assert.equal(imgEv.defaultPrevented, false);
    assert.equal(env.sheet.open, false);
    assert.equal(env.docBody.classList.contains('drawing-active'), false);
    assert.deepEqual(JSON.parse(JSON.stringify(env.drawApi.collect())), []);
  }
});

test('figure drawings display: stored figure_drawing threads render on body layer and open comment sheet across states', () => {
  const env = createFigureZoomEnv();
  const storedDrawing = { target: 0, shapes: [{ kind: 'line', from: [0.1, 0.1], to: [0.9, 0.9] }] };
  const makeSnapshot = (status) => ({
    session_id: 's1',
    turn_id: 1,
    status,
    screen: { title: 'Stored Figure Drawings', body_html: null, questions: [] },
    threads: [
      { start: 0, end: 0, quote: '図への描き込み', drawing: storedDrawing, messages: ['線質問', '線回答'] },
    ],
  });
  env.emitState(makeSnapshot('awaiting_input'));

  const svg = env.createSvgEl('svg', {}, { left: 10, top: 20, width: 200, height: 100 });
  env.body.appendChild(svg);
  env.emitState(makeSnapshot('awaiting_input'));

  const initialBodyOverlay = env.bodyDrawLayer().querySelector('.draw-overlay');
  assert.ok(initialBodyOverlay);
  assert.equal(initialBodyOverlay.querySelectorAll('path').length, 2, 'stored line has halo + core paths');

  // Tapping away from the stored stroke does nothing (no zoom, no sheet).
  env.click(svg, { clientX: 180, clientY: 30 });
  assert.equal(env.sheet.open, false);

  for (const status of ['awaiting_input', 'submitted', 'closed']) {
    env.emitState(makeSnapshot(status));
    env.click(svg, { clientX: 110, clientY: 70 });
    assert.equal(env.sheet.open, true, `tapping stored stroke in ${status} state opens sheet`);
    assert.equal(env.history.querySelector('blockquote').textContent, '図への描き込み');
    assert.equal(env.form.hidden, status !== 'awaiting_input');
    env.sheet.close();
  }
});

test('figure zoom: no .draw-button pencil button is generated when rendering figures', () => {
  const env = createFigureZoomEnv();
  const svg = env.createSvgEl('svg', {}, { left: 0, top: 0, width: 200, height: 100 });
  const img = env.createEl('img', { src: 'data:image/png;base64,iVBORw0KGgo=' }, { left: 0, top: 120, width: 200, height: 100 });
  const chartDiv = env.createEl('div', { class: 'rikaito-chart' });
  const chartSvg = env.createSvgEl('svg', {}, { left: 0, top: 240, width: 300, height: 150 });
  chartDiv.appendChild(chartSvg);
  env.body.appendChild(svg);
  env.body.appendChild(img);
  env.body.appendChild(chartDiv);

  env.emitState({
    session_id: 's1',
    turn_id: 1,
    status: 'awaiting_input',
    screen: { title: 'No Pencil', body_html: null, questions: [] },
    threads: [],
  });

  assert.equal(env.body.querySelectorAll('.draw-button').length, 0);
  assert.equal(env.docBody.querySelectorAll('.draw-button').length, 0);
});

test('figure zoom removed: neither #image-lightbox nor #draw-bar exists in index.html', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', '..', 'web', 'index.html'), 'utf8');
  const { ZoomNode, doc, parseHtmlToNode } = createZoomDom();
  const root = new ZoomNode(1, 'ROOT');
  parseHtmlToNode(html, root, doc);

  assert.equal(root.querySelector('#image-lightbox'), null, '#image-lightbox must not exist in index.html');
  assert.equal(root.querySelector('#draw-bar'), null, '#draw-bar must not exist in index.html');
});

test('figure zoom removed: unrendered pre.chart and pre.mermaid keep figure ordinals intact and tapping figures does nothing', () => {
  const env = createFigureZoomEnv();
  env.emitState({
    session_id: 's1',
    turn_id: 1,
    status: 'awaiting_input',
    screen: { title: 'Pre Figures', body_html: null, questions: [] },
    threads: [],
  });

  const preChart = env.createEl('pre', { class: 'chart' }, { left: 0, top: 0, width: 300, height: 100 });
  const preMermaid = env.createEl('pre', { class: 'mermaid' }, { left: 0, top: 120, width: 300, height: 100 });
  const svgAfter = env.createSvgEl('svg', {}, { left: 0, top: 240, width: 200, height: 100 });
  env.body.appendChild(preChart);
  env.body.appendChild(preMermaid);
  env.body.appendChild(svgAfter);

  const figs = env.commentsApi.figures();
  assert.equal(figs.length, 3, 'both unrendered <pre> blocks count in figures()');
  assert.equal(figs[0], preChart);
  assert.equal(figs[1], preMermaid);
  assert.equal(figs[2], svgAfter);

  env.click(preChart, { clientX: 50, clientY: 50 });
  env.click(preMermaid, { clientX: 50, clientY: 150 });
  env.click(svgAfter, { clientX: 50, clientY: 260 });
  assert.equal(env.window.rikaitoFigureZoom, undefined);
  assert.equal(env.sheet.open, false);
});

test('figures: style.css has no .lightbox-stage or zoom-in cursor while preserving pointer on links and auto on sparklines', () => {
  const css = fs.readFileSync(path.join(__dirname, '..', '..', 'web', 'style.css'), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '');

  assert.equal(/\.lightbox-stage\b/.test(css), false, '.lightbox-stage rule must be removed');
  assert.equal(/cursor:\s*zoom-in\b/.test(css), false, 'cursor: zoom-in must be removed');

  const rules = Array.from(css.matchAll(/([^{}@]+)\{([^{}]*)\}/g), (m, index) => ({
    selectors: m[1].split(',').map((s) => s.trim()).filter(Boolean),
    body: m[2],
    index,
  }));

  const linkRule = rules.find(
    (r) =>
      r.selectors.includes('.body-content a[href] img[src]') &&
      r.selectors.includes('.body-content a[href] svg:not(svg svg)') &&
      /cursor:\s*pointer\b/.test(r.body),
  );
  assert.ok(linkRule, 'link-wrapped figures must keep cursor: pointer');

  const sparkRule = rules.find(
    (r) =>
      r.selectors.some((s) => /^\.body-content\s+\.spark\s+svg\b/.test(s)) &&
      /cursor:\s*auto\b/.test(r.body),
  );
  assert.ok(sparkRule, 'sparkline svg must keep cursor: auto');

  assert.equal(
    rules.some(
      (r) =>
        r.selectors.some((s) => /\.free\b.*\b(img|svg)\b/.test(s)) &&
        /cursor:\s*auto\b/.test(r.body),
    ),
    false,
    'no .free figure rule needs to reset cursor to auto',
  );
});

test('draw: toolbar offers only pen, rect, and line without a pin button or #lightbox-pins', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', '..', 'web', 'index.html'), 'utf8');
  const { ZoomNode, doc, parseHtmlToNode } = createZoomDom();
  const root = new ZoomNode(1, 'ROOT');
  parseHtmlToNode(html, root, doc);

  const pageDrawBar = root.querySelector('#page-draw-bar');
  assert.ok(pageDrawBar, '#page-draw-bar should exist in index.html');
  const toolButtons = pageDrawBar.querySelectorAll('.draw-tool-btn');
  assert.deepEqual(
    toolButtons.map((btn) => btn.getAttribute('data-tool')),
    ['pen', 'rect', 'line'],
    'draw toolbar must have only pen, rect, and line tool buttons',
  );
  assert.equal(
    pageDrawBar.querySelector('[data-tool="pin"]'),
    null,
    'data-tool="pin" button must not exist in index.html',
  );
  assert.equal(root.querySelector('#draw-bar'), null, '#draw-bar must not exist in index.html');
  assert.equal(root.querySelector('#lightbox-pins'), null, '#lightbox-pins must not exist in index.html');

  const drawApi = createDrawApi();
  assert.deepEqual([...drawApi.TOOLS], ['pen', 'rect', 'line']);
});
