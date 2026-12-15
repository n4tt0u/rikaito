'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { mockSvgDoc, collectByTag } = require('./helpers/svg');
const { createDrawApi } = require('./helpers/drawing');

// ---------------------------------------------------------------------------
// Figure drawings (web/draw.js)
// ---------------------------------------------------------------------------

test('draw: pointAt maps client coordinates into the figure relative space', () => {
  const api = createDrawApi();
  const rect = { left: 100, top: 50, width: 200, height: 100 };
  assert.deepEqual([...api.pointAt(rect, 150, 100)], [0.25, 0.5]);
  assert.deepEqual([...api.pointAt(rect, 100, 50)], [0, 0]);
  // Positions outside the figure clamp to its edges.
  assert.deepEqual([...api.pointAt(rect, 400, -10)], [1, 0]);
  // Coordinates land on the server's 4-decimal grid.
  assert.deepEqual([...api.pointAt(rect, 100 + 200 * 0.123456, 50 + 100 * 0.987654)], [0.1235, 0.9877]);
  // A figure without area has no drawable point.
  assert.equal(api.pointAt({ left: 0, top: 0, width: 0, height: 100 }, 10, 10), null);
  assert.equal(api.pointAt(null, 10, 10), null);
});

test('draw: strokePath paints a dot for a single point and a polyline for many', () => {
  const api = createDrawApi();
  assert.equal(api.strokePath([]), '');
  assert.equal(api.strokePath([[0.1, 0.2]]), 'M0.1 0.2 L0.1 0.2');
  assert.equal(api.strokePath([[0, 0], [0.5, 0.5], [1, 1]]), 'M0 0 L0.5 0.5 L1 1');
});

test('draw: buildOverlay paints every shape as a dark halo under a light core', () => {
  const api = createDrawApi();
  const doc = mockSvgDoc();
  const svg = api.buildOverlay(doc, [
    { kind: 'pen', points: [[0.1, 0.2], [0.3, 0.4]] },
    { kind: 'line', from: [0.5, 0.5], to: [0.9, 0.1] },
    { kind: 'rect', from: [0.75, 0.875], to: [0.25, 0.375] },
    { kind: 'pen', points: [] },
  ]);
  assert.equal(svg.tagName, 'svg');
  assert.equal(svg.attrs.viewBox, '0 0 1 1');
  assert.equal(svg.attrs.preserveAspectRatio, 'none');
  const paths = collectByTag(svg, 'path');
  assert.equal(paths.length, 4, 'each path shape is drawn twice (halo + core), empty shapes are skipped');
  assert.equal(paths[0].attrs.d, 'M0.1 0.2 L0.3 0.4');
  assert.equal(paths[0].attrs.class, 'draw-shape draw-shape-halo');
  assert.equal(paths[1].attrs.class, 'draw-shape draw-shape-core');
  assert.equal(paths[1].attrs.d, 'M0.1 0.2 L0.3 0.4', 'the core repeats the halo geometry');
  assert.equal(paths[2].attrs.d, 'M0.5 0.5 L0.9 0.1', 'a line is a two-point path');
  const rects = collectByTag(svg, 'rect');
  assert.equal(rects.length, 2, 'a rectangle is drawn as a halo + core pair too');
  assert.equal(rects[0].attrs.x, '0.25');
  assert.equal(rects[0].attrs.y, '0.375');
  assert.equal(rects[0].attrs.width, '0.5');
  assert.equal(rects[0].attrs.height, '0.5');
  assert.equal(rects[0].attrs.class, 'draw-shape draw-shape-halo');
});

test('draw: shapePath covers pen and line, rectangles have none', () => {
  const api = createDrawApi();
  assert.equal(api.shapePath({ kind: 'pen', points: [[0, 0], [1, 1]] }), 'M0 0 L1 1');
  assert.equal(api.shapePath({ kind: 'line', from: [0.25, 0.75], to: [0.75, 0.25] }), 'M0.25 0.75 L0.75 0.25');
  assert.equal(api.shapePath({ kind: 'rect', from: [0, 0], to: [1, 1] }), '');
});

test('draw: serialize keeps only figures with shapes, in target order', () => {
  const api = createDrawApi();
  const plain = (v) => JSON.parse(JSON.stringify(v));
  const drawings = new Map([
    [2, [{ kind: 'pen', points: [[0, 0], [1, 1]] }]],
    [0, []],
    [1, [{ kind: 'pen', points: [[0.5, 0.5]] }, { kind: 'blob', points: [[0, 0]] }, { kind: 'pen', points: [] }]],
  ]);
  assert.deepEqual(plain(api.serialize(drawings)), [
    { target: 1, shapes: [{ kind: 'pen', points: [[0.5, 0.5]] }] },
    { target: 2, shapes: [{ kind: 'pen', points: [[0, 0], [1, 1]] }] },
  ]);
  assert.deepEqual(plain(api.serialize(new Map())), []);
});

test('draw: serialize normalizes rectangle corners and drops degenerate corner shapes', () => {
  const api = createDrawApi();
  const plain = (v) => JSON.parse(JSON.stringify(v));
  const drawings = new Map([
    [0, [
      { kind: 'rect', from: [0.8, 0.9], to: [0.2, 0.1] },
      { kind: 'rect', from: [0.5, 0.5], to: [0.5, 0.5] },
      { kind: 'rect', from: [0.5, 0.2], to: [0.5, 0.8] },
      { kind: 'rect', from: [0.2, 0.5], to: [0.8, 0.5] },
      { kind: 'line', from: [0.9, 0.9], to: [0.1, 0.1] },
      { kind: 'line', from: [0.3, 0.3], to: [0.3, 0.3] },
    ]],
  ]);
  assert.deepEqual(plain(api.serialize(drawings)), [
    {
      target: 0,
      shapes: [
        { kind: 'rect', from: [0.2, 0.1], to: [0.8, 0.9] },
        { kind: 'line', from: [0.9, 0.9], to: [0.1, 0.1] },
      ],
    },
  ], 'rectangles are stored from the min corner, lines keep their direction, zero-extent shapes are dropped');
});

test('draw: serialize trims the payload to the total point budget', () => {
  const api = createDrawApi();
  const plain = (v) => JSON.parse(JSON.stringify(v));
  const pen = n => ({ kind: 'pen', points: Array.from({ length: n }, () => [0.5, 0.5]) });
  const full = () => Array.from({ length: 6 }, () => pen(2000));
  const drawings = new Map([
    [0, full()],
    [1, full()],
  ]);
  const out = plain(api.serialize(drawings));
  const spent = s => (s.kind === 'pen' ? s.points.length : 2);
  const total = out.reduce((n, e) => n + e.shapes.reduce((m, s) => m + spent(s), 0), 0);
  assert.equal(total, 20000, 'the payload never exceeds the server total cap');
  assert.equal(out[0].shapes.length, 6);
  assert.equal(out[1].shapes.length, 4, 'the later figure keeps only what the budget leaves');
});

test('draw: hitTest finds taps on pen, line, and rectangle shapes', () => {
  const api = createDrawApi();
  const tol = 0.04;
  const penShape = { kind: 'pen', points: [[0.1, 0.1], [0.5, 0.1]] };
  assert.equal(api.hitTest([penShape], 0.3, 0.12, tol), true, 'near a pen segment');
  assert.equal(api.hitTest([penShape], 0.3, 0.4, tol), false, 'far from the pen');
  const dot = { kind: 'pen', points: [[0.2, 0.2]] };
  assert.equal(api.hitTest([dot], 0.21, 0.2, tol), true, 'a single-point pen is a dot');
  const lineShape = { kind: 'line', from: [0, 0], to: [1, 1] };
  assert.equal(api.hitTest([lineShape], 0.5, 0.52, tol), true, 'near the diagonal');
  assert.equal(api.hitTest([lineShape], 0.5, 0.1, tol), false, 'off the diagonal');
  const rectShape = { kind: 'rect', from: [0.7, 0.8], to: [0.2, 0.3] };
  assert.equal(api.hitTest([rectShape], 0.45, 0.55, tol), true, 'inside the rectangle frame');
  assert.equal(api.hitTest([rectShape], 0.19, 0.55, tol), true, 'just outside the border still counts');
  assert.equal(api.hitTest([rectShape], 0.05, 0.55, tol), false, 'well outside the rectangle');
  assert.equal(api.hitTest([], 0.5, 0.5, tol), false);
});

test('draw: index loads the draw module with page-draw-bar only and app.js keeps drawing collection contract', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', '..', 'web', 'index.html'), 'utf8');
  assert.ok(html.includes('src="/draw.js"'), 'index loads the draw module');
  assert.equal(html.includes('id="draw-bar"'), false, 'index removes the figure draw toolbar');
  assert.ok(html.includes('id="page-draw-bar"'), 'index carries the page draw toolbar');
  const barStart = html.indexOf('id="page-draw-bar"');
  const bar = html.slice(barStart, html.indexOf('</aside>', barStart));
  assert.equal((bar.match(/<svg/g) || []).length, 5, 'every icon button in #page-draw-bar is a line-icon svg');
  assert.ok(!/[✎▭╱↩✕✓]/.test(bar), 'the toolbar does not fall back to font glyphs');
  const app = fs.readFileSync(path.join(__dirname, '..', '..', 'web', 'app.js'), 'utf8');
  assert.ok(app.includes('rikaitoDraw'), 'app.js consults the draw module');
  assert.ok(app.includes('drawings'), 'app.js preserves the drawings payload contract');
});

test('draw: default tool is rect', () => {
  const api = createDrawApi();
  assert.ok(api.TOOLS.includes('rect'), 'TOOLS includes rect');
  const src = fs.readFileSync(path.join(__dirname, '..', '..', 'web', 'draw.js'), 'utf8');
  assert.match(src, /\blet tool\s*=\s*'rect';/, 'default drawing tool must be rect');
});

test('draw: style.css resets .draw-overlay margin to 0 with specificity >= .body-content svg while keeping figure margins', () => {
  const css = fs.readFileSync(path.join(__dirname, '..', '..', 'web', 'style.css'), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '');

  const specificity = (selector) => {
    let a = 0;
    let b = 0;
    let c = 0;
    let rest = selector.trim();
    rest = rest.replace(/:(where|not|is)\(([^()]*)\)/g, (_, fn, inner) => {
      if (fn !== 'where') {
        const sub = specificity(inner);
        a += sub[0];
        b += sub[1];
        c += sub[2];
      }
      return '';
    });
    rest = rest.replace(/#[a-zA-Z_-][\w-]*/g, () => { a += 1; return ''; });
    rest = rest.replace(/\[[^\]]*\]/g, () => { b += 1; return ''; });
    rest = rest.replace(/::[a-zA-Z_-][\w-]*/g, () => { c += 1; return ''; });
    rest = rest.replace(/\.[a-zA-Z_-][\w-]*/g, () => { b += 1; return ''; });
    rest = rest.replace(/:[a-zA-Z_-][\w-]*/g, () => { b += 1; return ''; });
    rest = rest.replace(/[>+~*]/g, ' ');
    for (const tok of rest.split(/\s+/).filter(Boolean)) {
      if (/^[a-zA-Z][\w-]*$/.test(tok)) c += 1;
    }
    return [a, b, c];
  };

  const compareSpec = (x, y) => (x[0] - y[0]) || (x[1] - y[1]) || (x[2] - y[2]);

  const rules = Array.from(css.matchAll(/([^{}@]+)\{([^{}]*)\}/g), (m, index) => ({
    selectors: m[1].split(',').map((s) => s.trim()).filter(Boolean),
    body: m[2],
    index,
  }));

  const bodyFigureRule = rules.find((r) =>
    r.selectors.includes('.body-content svg') &&
    r.selectors.includes('.body-content img') &&
    /(?:^|;)\s*margin\s*:\s*1\.25rem\s+auto\s*(?:;|$)/.test(r.body)
  );
  assert.ok(bodyFigureRule, 'generic .body-content svg, .body-content img { margin: 1.25rem auto } rule must remain');

  const baseSpec = specificity('.body-content svg');
  assert.deepEqual(baseSpec, [0, 1, 1]);

  const matchesNormalDrawOverlay = (sel) => {
    const tokens = sel.replace(/\s*([>+~])\s*/g, ' $1 ').trim().split(/\s+/);
    const subject = tokens[tokens.length - 1];
    if (!subject || !/\.draw-overlay\b/.test(subject)) return false;
    const strippedSubject = subject
      .replace(/\.draw-overlay\b/g, '')
      .replace(/^svg\b/i, '');
    if (strippedSubject !== '') return false;

    const ancestors = tokens.slice(0, -1).filter((t) => !['>', '+', '~'].includes(t));
    const allowedAncestors = new Set(['#body-content', '.body-content', '.draw-layer', 'div']);
    return ancestors.every((anc) =>
      anc.split(/(?=[.#])/).every((part) => allowedAncestors.has(part))
    );
  };

  const matchingOverlayRules = rules.filter((r) =>
    /(?:^|;)\s*margin\s*:\s*0(?:\s+0){0,3}\s*(?:;|$)/.test(r.body) &&
    r.selectors.some((sel) => matchesNormalDrawOverlay(sel))
  );

  const winningRule = matchingOverlayRules.find((r) =>
    r.selectors.some((sel) => {
      if (!matchesNormalDrawOverlay(sel)) return false;
      const cmp = compareSpec(specificity(sel), baseSpec);
      return cmp > 0 || (cmp === 0 && r.index > bodyFigureRule.index);
    })
  );
  assert.ok(
    winningRule,
    '.draw-overlay must have a margin: 0 rule matching normal state with specificity >= .body-content svg (0,1,1)',
  );
});
