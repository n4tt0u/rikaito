'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const sanitizeModule = require('../../web/sanitize.js');
const { createMockEnv } = require('./helpers/dom');
const { createTableDom, createTableCommentsEnv } = require('./helpers/tables');

// ---------------------------------------------------------------------------
// Two-column / side-by-side layout (<div class="cols">)
// ---------------------------------------------------------------------------

test('columns: sanitizeBodyHtml preserves .cols container and column structure while stripping unsafe markup', () => {
  const { TableNode, doc, parseHtmlToNode } = createTableDom();
  const prevDOMParser = globalThis.DOMParser;
  globalThis.DOMParser = class MockDOMParser {
    parseFromString(html) {
      const body = new TableNode(1, 'BODY');
      parseHtmlToNode(html, body, doc);
      return { body };
    }
  };

  let fragment;
  try {
    const html = `
      <div class="cols" onclick="alert(1)">
        <div>
          <h3>案A</h3>
          <p>メリットの説明</p>
        </div>
        <div>
          <h3>案B</h3>
          <p>デメリットの説明</p>
          <script>alert(2)</script>
        </div>
      </div>
    `;
    const { env } = createMockEnv();
    fragment = sanitizeModule.sanitizeBodyHtml(html, env.document);
  } finally {
    if (prevDOMParser === undefined) delete globalThis.DOMParser;
    else globalThis.DOMParser = prevDOMParser;
  }

  const elements = (node) => (node.childNodes || []).filter((c) => c.nodeType === 1);
  const topEls = elements(fragment);
  assert.equal(topEls.length, 1);
  const cols = topEls[0];
  assert.equal(cols.tagName, 'DIV');
  assert.equal(cols.getAttribute('class'), 'cols');
  assert.equal(cols.getAttribute('onclick'), null, 'event handlers must still be stripped');

  const columns = elements(cols);
  assert.equal(columns.length, 2);
  assert.equal(columns[0].tagName, 'DIV');
  assert.equal(columns[1].tagName, 'DIV');
  assert.deepEqual(
    elements(columns[0]).map((el) => [el.tagName, el.textContent]),
    [['H3', '案A'], ['P', 'メリットの説明']],
  );
  assert.deepEqual(
    elements(columns[1]).map((el) => [el.tagName, el.textContent]),
    [['H3', '案B'], ['P', 'デメリットの説明']],
  );
  assert.equal(
    elements(columns[1]).some((el) => el.tagName === 'SCRIPT'),
    false,
    'scripts inside columns must still be stripped',
  );
});

test('columns: comment offsets in second column and across columns match sanitized DOM text order', async () => {
  const { TableNode, doc, parseHtmlToNode } = createTableDom();
  const prevDOMParser = globalThis.DOMParser;
  globalThis.DOMParser = class MockDOMParser {
    parseFromString(html) {
      const body = new TableNode(1, 'BODY');
      parseHtmlToNode(html, body, doc);
      return { body };
    }
  };

  const env = createTableCommentsEnv('');
  try {
    const html = [
      '<p>導入の段落</p>',
      '<div class="cols">',
      '  <div>',
      '    <h3>案A</h3>',
      '    <p>第1カラムの本文末尾</p>',
      '  </div>',
      '  <div>',
      '    <h3>案B</h3>',
      '    <p>第2カラムの先頭段落</p>',
      '    <p>第2カラムの比較対象テキスト</p>',
      '  </div>',
      '</div>',
      '<p>結びの段落</p>',
    ].join('\n');
    const fragment = sanitizeModule.sanitizeBodyHtml(html, env.doc);
    env.body.appendChild(fragment);
  } finally {
    if (prevDOMParser === undefined) delete globalThis.DOMParser;
    else globalThis.DOMParser = prevDOMParser;
  }

  env.commentsApi.update({ session_id: 's1', turn_id: 1, status: 'awaiting_input', threads: [] });

  // Derive expected offsets and quotes directly from the sanitized DOM's text content
  // (whitespace/newline text nodes between tags are part of the offset space).
  const fullText = env.body.textContent;
  const col2Target = '第2カラムの比較対象テキスト';
  const col2Node = env.textNodesWith(col2Target)[0];
  assert.ok(col2Node, 'expected text node in second column');

  const expectedCol2Start = fullText.indexOf(col2Target);
  assert.ok(expectedCol2Start > 0);
  const expectedCol2End = expectedCol2Start + col2Target.length;
  const col2Sel = await env.measureSelection(col2Node, 0, col2Node, col2Node.length);
  assert.deepEqual(col2Sel, {
    start: expectedCol2Start,
    end: expectedCol2End,
    quote: fullText.slice(expectedCol2Start, expectedCol2End),
  });

  // Partial selection inside the second column
  const partialSel = await env.measureSelection(col2Node, 2, col2Node, 8);
  assert.deepEqual(partialSel, {
    start: expectedCol2Start + 2,
    end: expectedCol2Start + 8,
    quote: fullText.slice(expectedCol2Start + 2, expectedCol2Start + 8),
  });

  // Trailing prose after .cols
  const outroText = '結びの段落';
  const outroNode = env.textNodesWith(outroText)[0];
  assert.ok(outroNode, 'expected trailing text node after .cols');
  const expectedOutroStart = fullText.indexOf(outroText);
  const outroSel = await env.measureSelection(outroNode, 0, outroNode, outroNode.length);
  assert.deepEqual(outroSel, {
    start: expectedOutroStart,
    end: expectedOutroStart + outroText.length,
    quote: fullText.slice(expectedOutroStart, expectedOutroStart + outroText.length),
  });

  // Cross-column selection (end of column 1 -> start of column 2) concatenates in DOM order
  const col1TailText = '第1カラムの本文末尾';
  const col2HeadText = '第2カラムの先頭段落';
  const col1TailNode = env.textNodesWith(col1TailText)[0];
  const col2HeadNode = env.textNodesWith(col2HeadText)[0];
  assert.ok(col1TailNode && col2HeadNode);

  const crossStart = fullText.indexOf(col1TailText) + 5; // 'の本文末尾'
  const crossEnd = fullText.indexOf(col2HeadText) + 5; // '第2カラム'
  const crossSel = await env.measureSelection(col1TailNode, 5, col2HeadNode, 5);
  const expectedCrossQuote = fullText.slice(crossStart, crossEnd);
  assert.deepEqual(crossSel, {
    start: crossStart,
    end: crossEnd,
    quote: expectedCrossQuote,
  });
  assert.ok(crossSel.quote.startsWith('の本文末尾'));
  assert.ok(crossSel.quote.includes('案B'));
  assert.ok(crossSel.quote.endsWith('第2カラム'));

  // Highlight restoration maps the second-column thread back to the exact text node
  env.commentsApi.update({
    session_id: 's1',
    turn_id: 1,
    status: 'awaiting_input',
    threads: [{ ...col2Sel, messages: ['ここは？'] }],
  });
  const ranges = env.registry.get('questions').ranges;
  assert.equal(ranges.length, 1);
  assert.equal(ranges[0].startNode, col2Node);
  assert.equal(ranges[0].startOffset, 0);
  assert.equal(ranges[0].endNode, col2Node);
  assert.equal(ranges[0].endOffset, col2Node.length);
});

test('columns: figures() enumerates figures inside and outside .cols in document order', () => {
  const html = [
    '<img id="before-img" alt="導入図" src="data:image/png;base64,iVBORw0KGgo=" />',
    '<div class="cols">',
    '  <div>',
    '    <h3>案A</h3>',
    '    <svg id="col1-svg" viewBox="0 0 100 100"><rect x="0" y="0" width="50" height="50" /></svg>',
    '    <pre id="col1-mermaid" class="mermaid">flowchart TD\n  A --> B</pre>',
    '  </div>',
    '  <div>',
    '    <h3>案B</h3>',
    '    <pre id="col2-chart" class="chart">{"type":"bar","labels":["X"],"series":[{"values":[1]}]}</pre>',
    '    <img id="col2-img" alt="比較図" src="data:image/png;base64,iVBORw0KGgo=" />',
    '  </div>',
    '</div>',
    '<svg id="after-svg" viewBox="0 0 100 100"><circle cx="50" cy="50" r="20" /></svg>',
  ].join('\n');

  const env = createTableCommentsEnv(html);
  const figs = env.commentsApi.figures();
  const expectedIds = ['before-img', 'col1-svg', 'col1-mermaid', 'col2-chart', 'col2-img', 'after-svg'];
  assert.equal(figs.length, expectedIds.length);
  expectedIds.forEach((id, i) => {
    assert.equal(figs[i].id, id);
  });

  // Drawing targets resolve to the corresponding figures inside .cols by document-order ordinal
  figs[1]._rect = { left: 20, top: 100, width: 200, height: 100 };
  figs[4]._rect = { left: 420, top: 200, width: 200, height: 100 };
  const snapshot = {
    session_id: 's1',
    turn_id: 1,
    status: 'awaiting_input',
    threads: [
      { start: 0, end: 0, quote: '図への描き込み', drawing: { target: 1, shapes: [{ kind: 'rect', from: [0.1, 0.2], to: [0.5, 0.6] }] }, messages: ['左列SVG'] },
      { start: 0, end: 0, quote: '比較図への描き込み', drawing: { target: 4, shapes: [{ kind: 'line', from: [0.2, 0.3], to: [0.8, 0.7] }] }, messages: ['右列IMG'] },
    ],
  };
  env.commentsApi.update(snapshot);
  env.drawApi.update(snapshot);
  const layer = env.bodyDrawLayer();
  assert.ok(layer && layer.children.length === 2);
  assert.equal(layer.children[0].style.left, '20px');
  assert.equal(layer.children[0].style.top, '100px');
  assert.equal(layer.children[1].style.left, '420px');
  assert.equal(layer.children[1].style.top, '200px');
});

test('columns: style.css defines .cols grid layout, subtle panel, img/svg exclusion, and 640px stacking', () => {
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

  // .cols container uses grid with column flow and 1fr auto-columns
  const colsMatch = /\.body-content\s+\.cols\s*\{([^}]*)\}/.exec(css);
  assert.ok(colsMatch, '.body-content .cols rule should exist');
  const colsRule = colsMatch[1];
  assert.match(colsRule, /display:\s*grid\b/);
  assert.match(colsRule, /grid-auto-flow:\s*column\b/);
  assert.match(colsRule, /grid-auto-columns:\s*1fr\b/);

  // Direct column panels use var(--bg-subtle), and direct img/svg children are excluded
  const directRules = Array.from(
    css.matchAll(/([^{}]*\.cols\s*>[^>{}]*)\{([^}]*)\}/g),
    ([, selector, body]) => ({ selector: selector.trim(), body }),
  );
  const panelRule = directRules.find((r) => /background(?:-color)?:\s*var\(--bg-subtle\)/.test(r.body));
  assert.ok(panelRule, 'a .cols direct-child panel rule should use var(--bg-subtle)');

  const excludedBySelector =
    /:not\([^)]*\bimg\b[^)]*\)/.test(panelRule.selector) &&
    /:not\([^)]*\bsvg\b[^)]*\)/.test(panelRule.selector);
  const hasExplicitImgReset = directRules.some(
    (r) => /\bimg\b/.test(r.selector) && /padding:\s*0/.test(r.body),
  );
  const hasExplicitSvgReset = directRules.some(
    (r) => /\bsvg\b/.test(r.selector) && /padding:\s*0/.test(r.body),
  );
  assert.ok(
    excludedBySelector || (hasExplicitImgReset && hasExplicitSvgReset),
    'direct img/svg children of .cols must be excluded from panel decoration',
  );

  // @media (max-width: 640px) switches .cols to stacked layout
  const mediaMatch = /@media\s*\(\s*max-width:\s*640px\s*\)\s*\{/.exec(css);
  assert.ok(mediaMatch, '@media (max-width: 640px) block should exist');
  const mediaOpenIdx = mediaMatch.index + mediaMatch[0].length - 1;
  const mediaBody = extractBraceBlock(css, mediaOpenIdx);
  const mobileColsMatch = /\.cols\s*\{([^}]*)\}/.exec(mediaBody);
  assert.ok(mobileColsMatch, '@media (max-width: 640px) should define a .cols rule');
  const mobileColsRule = mobileColsMatch[1];
  assert.ok(
    /grid-auto-flow:\s*row\b/.test(mobileColsRule) &&
      /grid-template-columns:\s*1fr\b/.test(mobileColsRule),
    '@media (max-width: 640px) .cols must set both grid-auto-flow: row and grid-template-columns: 1fr for stacked layout',
  );
});
