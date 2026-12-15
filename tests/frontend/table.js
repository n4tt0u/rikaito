'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const sanitizeModule = require('../../web/sanitize.js');
const { createMockEnv, createKeyEvent } = require('./helpers/dom');
const { createTableDom, createTableCommentsEnv } = require('./helpers/tables');

// ---------------------------------------------------------------------------
// Table extensions (web/table.js) & table comment offset invariance (web/comments.js)
// ---------------------------------------------------------------------------

test('table: sortTable compares numeric columns numerically, string/mixed columns as strings, keeps empty cells last, and preserves ties', () => {
  const html = `
    <table class="sortable">
      <thead>
        <tr><th>Name</th><th>Num</th><th>Mixed</th><th>Tie</th></tr>
      </thead>
      <tbody>
        <tr><td>d</td><td>10</td><td>10</td><td>same</td></tr>
        <tr><td>b</td><td></td><td></td><td>same</td></tr>
        <tr><td>a</td><td>2</td><td>2</td><td>other</td></tr>
        <tr><td>c</td><td>9</td><td>N/A</td><td>same</td></tr>
        <tr><td>e</td><td>1,200</td><td>10</td><td>other</td></tr>
        <tr><td>f</td><td>-3</td><td>   </td><td>same</td></tr>
        <tr><td>g</td><td><span class="spark">1,2</span></td><td>10</td><td>other</td></tr>
      </tbody>
    </table>
  `;
  const env = createTableCommentsEnv(html);
  env.tableApi.renderNew(env.body);
  const table = env.body.querySelector('table.sortable');
  const tbody = table.querySelector('tbody');
  const colNames = () => tbody.children.map((tr) => tr.children[0].textContent);

  // Numeric column: -3 < 2 < 9 < 10 < 1,200; empty & spark-only cells stay last in original order (b before g)
  env.tableApi.sortTable(table, 1, 'asc');
  assert.deepEqual(colNames(), ['f', 'a', 'c', 'd', 'e', 'b', 'g']);

  env.tableApi.sortTable(table, 1, 'desc');
  assert.deepEqual(colNames(), ['e', 'd', 'c', 'a', 'f', 'b', 'g']);

  // Mixed column: contains 'N/A', so falls back to string order ('10' < '2' < 'N/A'), ties keep order, empty cells last (b before f)
  env.tableApi.sortTable(table, 2, 'asc');
  assert.deepEqual(colNames(), ['d', 'e', 'g', 'a', 'c', 'b', 'f']);

  // Pure string column
  env.tableApi.sortTable(table, 0, 'asc');
  assert.deepEqual(colNames(), ['a', 'b', 'c', 'd', 'e', 'f', 'g']);

  // Tie stability in both asc and desc ('other' rows: a, e, g; 'same' rows: d, b, c, f)
  env.tableApi.sortTable(table, 3, 'asc');
  assert.deepEqual(colNames(), ['a', 'e', 'g', 'd', 'b', 'c', 'f']);
  env.tableApi.sortTable(table, 3, 'desc');
  assert.deepEqual(colNames(), ['d', 'b', 'c', 'f', 'a', 'e', 'g']);
});

test('table: header click, Enter, and Space toggle asc/desc, switch columns from asc, skip colspan>1, and add no text nodes', () => {
  const html = `
    <table class="sortable">
      <thead>
        <tr><th colspan="2">Group</th><th>Label</th><th>Score</th></tr>
      </thead>
      <tbody>
        <tr><td>x</td><td>y</td><td>Beta</td><td>20</td></tr>
        <tr><td>x</td><td>y</td><td>Alpha</td><td>5</td></tr>
        <tr><td>x</td><td>y</td><td>Cara</td><td>100</td></tr>
      </tbody>
    </table>
  `;
  const env = createTableCommentsEnv(html);
  assert.equal(env.tableApi.renderNew(env.body), 1);

  const table = env.body.querySelector('table.sortable');
  const thead = table.querySelector('thead');
  const tbody = table.querySelector('tbody');
  const ths = thead.querySelectorAll('th');
  const [groupTh, labelTh, scoreTh] = ths;
  const labels = () => tbody.children.map((tr) => tr.children[2].textContent);

  assert.equal(groupTh.classList.contains('sortable-th'), false, 'colspan > 1 header is not sortable');
  assert.equal(groupTh.getAttribute('tabindex'), null);
  assert.equal(labelTh.classList.contains('sortable-th'), true);
  assert.equal(labelTh.getAttribute('tabindex'), '0');
  assert.equal(labelTh.getAttribute('aria-sort'), 'none');

  // Non-collapsed selection suppresses click sort
  env.setSelectionCollapsed(false);
  scoreTh.emit('click', {});
  assert.deepEqual(labels(), ['Beta', 'Alpha', 'Cara']);
  env.setSelectionCollapsed(true);

  // Click scoreTh -> ascending (5, 20, 100)
  scoreTh.emit('click', {});
  assert.deepEqual(labels(), ['Alpha', 'Beta', 'Cara']);
  assert.equal(scoreTh.classList.contains('sort-asc'), true);
  assert.equal(scoreTh.getAttribute('aria-sort'), 'ascending');
  assert.equal(scoreTh.textContent, 'Score');
  assert.equal(scoreTh.childNodes.length, 1, 'no text node added for sort indicator');

  // Enter on scoreTh -> toggles descending (100, 20, 5)
  const enterEv = createKeyEvent({ key: 'Enter' });
  scoreTh.emit('keydown', enterEv);
  assert.equal(enterEv.defaultPrevented, true);
  assert.deepEqual(labels(), ['Cara', 'Beta', 'Alpha']);
  assert.equal(scoreTh.classList.contains('sort-desc'), true);
  assert.equal(scoreTh.classList.contains('sort-asc'), false);
  assert.equal(scoreTh.getAttribute('aria-sort'), 'descending');

  // Space on labelTh -> switches column and starts from ascending (Alpha, Beta, Cara)
  const spaceEv = createKeyEvent({ key: ' ', keyCode: 32 });
  labelTh.emit('keydown', spaceEv);
  assert.equal(spaceEv.defaultPrevented, true);
  assert.deepEqual(labels(), ['Alpha', 'Beta', 'Cara']);
  assert.equal(labelTh.classList.contains('sort-asc'), true);
  assert.equal(labelTh.getAttribute('aria-sort'), 'ascending');
  assert.equal(scoreTh.classList.contains('sort-desc'), false);
  assert.equal(scoreTh.getAttribute('aria-sort'), 'none');
});

test('table: comment offsets stay invariant before and after sorting even with whitespace text nodes between rows', async () => {
  const html = [
    '<p>導入テキスト</p>',
    '<table class="sortable">',
    '  <thead>',
    '    <tr>',
    '      <th>名前</th>',
    '      <th>値</th>',
    '    </tr>',
    '  </thead>',
    '  <tbody>',
    '    <tr>',
    '      <td>Bob</td>',
    '      <td>20</td>',
    '    </tr>',
    '    <tr>',
    '      <td>Alice</td>',
    '      <td>5</td>',
    '    </tr>',
    '    <tr>',
    '      <td>Cara</td>',
    '      <td>100</td>',
    '    </tr>',
    '  </tbody>',
    '</table>',
    '<p>結論テキスト</p>',
  ].join('\n');

  const env = createTableCommentsEnv(html);
  env.tableApi.renderNew(env.body);
  env.commentsApi.update({ session_id: 's1', turn_id: 1, status: 'awaiting_input', threads: [] });

  const targets = ['導入テキスト', 'Bob', '20', 'Alice', '5', 'Cara', '100', '結論テキスト'].map((text) => {
    const nodes = env.textNodesWith(text);
    assert.equal(nodes.length, 1, `expected single text node for ${text}`);
    return nodes[0];
  });

  const measureAll = async () => {
    const out = [];
    for (const node of targets) {
      out.push(await env.measureSelection(node, 0, node, node.length));
    }
    return out;
  };

  const baseline = await measureAll();

  const ths = env.body.querySelector('thead').querySelectorAll('th');
  // Sort by 値 ascending (Alice 5, Bob 20, Cara 100)
  ths[1].emit('click', {});
  assert.deepEqual(await measureAll(), baseline, 'offsets must stay identical after ascending sort');

  // Sort by 値 descending (Cara 100, Bob 20, Alice 5)
  ths[1].emit('click', {});
  assert.deepEqual(await measureAll(), baseline, 'offsets must stay identical after descending sort');

  // Sort by 名前 ascending (Alice, Bob, Cara)
  ths[0].emit('click', {});
  assert.deepEqual(await measureAll(), baseline, 'offsets must stay identical after switching sort column');
});

test('table: comment highlights follow their cell text across table sorting', async () => {
  const html = [
    '<p>前文</p>',
    '<table class="sortable">',
    '  <thead>',
    '    <tr><th>名前</th><th>値</th></tr>',
    '  </thead>',
    '  <tbody>',
    '    <tr><td>Bob</td><td>20</td></tr>',
    '    <tr><td>Alice</td><td>5</td></tr>',
    '    <tr><td>Cara</td><td>100</td></tr>',
    '  </tbody>',
    '</table>',
    '<p>結論テキスト</p>',
  ].join('\n');

  const env = createTableCommentsEnv(html);
  env.tableApi.renderNew(env.body);
  env.commentsApi.update({ session_id: 's1', turn_id: 1, status: 'awaiting_input', threads: [] });

  const bobNode = env.textNodesWith('Bob')[0];
  const hundredNode = env.textNodesWith('100')[0];
  const outroNode = env.textNodesWith('結論テキスト')[0];

  const bobSel = await env.measureSelection(bobNode, 0, bobNode, bobNode.length);
  const hundredSel = await env.measureSelection(hundredNode, 0, hundredNode, hundredNode.length);
  const outroSel = await env.measureSelection(outroNode, 0, outroNode, outroNode.length);

  env.commentsApi.update({
    session_id: 's1',
    turn_id: 1,
    status: 'awaiting_input',
    threads: [
      { ...bobSel, messages: ['Bobへの質問'] },
      { ...hundredSel, messages: ['100への質問'] },
      { ...outroSel, messages: ['結論への質問'] },
    ],
  });

  const assertHighlightsMatch = (label) => {
    const ranges = env.registry.get('questions').ranges;
    assert.equal(ranges.length, 3, `expected 3 highlight ranges (${label})`);
    const texts = ranges.map((r) => ({
      node: r.startNode,
      slice: r.startNode.nodeValue.slice(r.startOffset, r.endOffset),
      sameEnd: r.endNode === r.startNode,
    }));
    assert.equal(texts[0].node, bobNode, `Bob highlight stays on Bob node (${label})`);
    assert.equal(texts[0].slice, 'Bob');
    assert.equal(texts[0].sameEnd, true);
    assert.equal(texts[1].node, hundredNode, `100 highlight stays on 100 node (${label})`);
    assert.equal(texts[1].slice, '100');
    assert.equal(texts[1].sameEnd, true);
    assert.equal(texts[2].node, outroNode, `trailing prose highlight stays on outro node (${label})`);
    assert.equal(texts[2].slice, '結論テキスト');
    assert.equal(texts[2].sameEnd, true);
  };

  assertHighlightsMatch('before sort');

  const valueTh = env.body.querySelector('thead').querySelectorAll('th')[1];
  valueTh.emit('click', {});
  assertHighlightsMatch('after ascending sort');

  valueTh.emit('click', {});
  assertHighlightsMatch('after descending sort');
});

test('table: sparklines render line and bar SVGs and leave invalid data intact with spark-error', () => {
  const valid64 = Array.from({ length: 64 }, (_, i) => i + 1).join(',');
  const invalid65 = Array.from({ length: 65 }, (_, i) => i + 1).join(',');
  const html = `
    <table class="sortable">
      <thead><tr><th>Kind</th><th>Chart</th></tr></thead>
      <tbody>
        <tr><td>line</td><td><span id="sp-line" class="spark">3,5,2,8</span></td></tr>
        <tr><td>bar</td><td><span id="sp-bar" class="spark spark-bar">-2, 0, 5, 10</span></td></tr>
        <tr><td>min</td><td><span id="sp-min" class="spark">1\n2</span></td></tr>
        <tr><td>max</td><td><span id="sp-max" class="spark">${valid64}</span></td></tr>
        <tr><td>bad-alpha</td><td><span id="bad-alpha" class="spark">3,abc,8</span></td></tr>
        <tr><td>bad-empty</td><td><span id="bad-empty" class="spark"></span></td></tr>
        <tr><td>bad-space</td><td><span id="bad-space" class="spark">   </span></td></tr>
        <tr><td>bad-one</td><td><span id="bad-one" class="spark">42</span></td></tr>
        <tr><td>bad-65</td><td><span id="bad-65" class="spark">${invalid65}</span></td></tr>
        <tr><td>bad-lead</td><td><span id="bad-lead" class="spark">,1,2</span></td></tr>
        <tr><td>bad-trail</td><td><span id="bad-trail" class="spark">1,2,</span></td></tr>
        <tr><td>bad-double</td><td><span id="bad-double" class="spark">1, ,2</span></td></tr>
        <tr><td>bad-nan</td><td><span id="bad-nan" class="spark">1,NaN,3</span></td></tr>
        <tr><td>bad-inf</td><td><span id="bad-inf" class="spark">1,Infinity,3</span></td></tr>
        <tr><td>bad-elem</td><td><span id="bad-elem" class="spark">1,<b>2</b>,3</span></td></tr>
      </tbody>
    </table>
    <pre><code><span id="in-pre" class="spark">1,2,3</span></code></pre>
    <svg><span id="in-svg" class="spark">1,2,3</span></svg>
  `;

  const env = createTableCommentsEnv(html);
  const rendered = env.tableApi.renderNew(env.body);
  assert.equal(rendered, 5, '1 sortable table + 4 valid sparklines should render');
  assert.equal(env.tableApi.renderNew(env.body), 0, 'second pass must not re-render processed elements');

  const findById = (id) => {
    let hit = null;
    const walk = (n) => {
      if (n.nodeType === 1 && n.id === id) hit = n;
      for (const c of n.childNodes || []) if (!hit) walk(c);
    };
    walk(env.body);
    return hit;
  };

  const spLine = findById('sp-line');
  assert.equal(spLine.dataset.sparkState, 'done');
  assert.equal(spLine.classList.contains('spark-error'), false);
  const lineSvg = spLine.children[0];
  assert.equal(lineSvg.tagName, 'svg');
  assert.equal(lineSvg.classList.contains('spark-svg'), true);
  assert.equal(lineSvg.querySelectorAll('path.spark-line').length, 1);
  assert.equal(lineSvg.querySelectorAll('circle.spark-dot').length, 1);

  const spBar = findById('sp-bar');
  const barSvg = spBar.children[0];
  assert.equal(barSvg.tagName, 'svg');
  assert.equal(barSvg.querySelectorAll('rect.spark-bar-item').length, 4);

  assert.equal(findById('sp-min').children[0].tagName, 'svg');
  assert.equal(findById('sp-max').children[0].tagName, 'svg');

  for (const [id, expectedText] of [
    ['bad-alpha', '3,abc,8'],
    ['bad-empty', ''],
    ['bad-space', '   '],
    ['bad-one', '42'],
    ['bad-65', invalid65],
    ['bad-lead', ',1,2'],
    ['bad-trail', '1,2,'],
    ['bad-double', '1, ,2'],
    ['bad-nan', '1,NaN,3'],
    ['bad-inf', '1,Infinity,3'],
  ]) {
    const span = findById(id);
    assert.equal(span.dataset.sparkState, 'error', `${id} should be marked error`);
    assert.equal(span.classList.contains('spark-error'), true, `${id} should get spark-error`);
    assert.equal(span.querySelector('svg'), null, `${id} must not render an svg`);
    assert.equal(span.textContent, expectedText, `${id} must preserve original text`);
  }

  const badElem = findById('bad-elem');
  assert.equal(badElem.dataset.sparkState, 'error');
  assert.equal(badElem.classList.contains('spark-error'), true);
  assert.equal(badElem.querySelector('svg'), null);
  assert.ok(badElem.querySelector('b'), 'child element stays intact on error');

  assert.equal(findById('in-pre').dataset.sparkState, undefined, 'sparkline inside <pre> is ignored');
  assert.equal(findById('in-svg').dataset.sparkState, undefined, 'sparkline inside <svg> is ignored');
});

test('table: sparkline subtrees are excluded from comment offsets before and after rendering', async () => {
  const html = [
    '<p>前文</p>',
    '<table class="sortable">',
    '  <thead><tr><th>項目</th><th>値</th></tr></thead>',
    '  <tbody>',
    '    <tr><td>項目A <span class="spark">3,5,2,8</span> 補足</td><td>99</td></tr>',
    '    <tr><td><span class="spark">bad</span>後続</td><td>10</td></tr>',
    '  </tbody>',
    '</table>',
    '<p>後文</p>',
  ].join('\n');

  const env = createTableCommentsEnv(html);
  env.commentsApi.update({ session_id: 's1', turn_id: 1, status: 'awaiting_input', threads: [] });

  const itemANode = env.textNodesWith('項目A ')[0];
  const suppNode = env.textNodesWith(' 補足')[0];
  const val99Node = env.textNodesWith('99')[0];
  const followNode = env.textNodesWith('後続')[0];
  const outroNode = env.textNodesWith('後文')[0];

  const measure = async () => ({
    supp: await env.measureSelection(suppNode, 0, suppNode, suppNode.length),
    val99: await env.measureSelection(val99Node, 0, val99Node, val99Node.length),
    follow: await env.measureSelection(followNode, 0, followNode, followNode.length),
    outro: await env.measureSelection(outroNode, 0, outroNode, outroNode.length),
    spanning: await env.measureSelection(itemANode, 0, suppNode, suppNode.length),
  });

  const before = await measure();
  assert.equal(before.spanning.quote, '項目A  補足', 'spanning quote excludes sparkline text before render');
  assert.equal(before.spanning.end - before.spanning.start, 7);

  env.commentsApi.update({
    session_id: 's1',
    turn_id: 1,
    status: 'awaiting_input',
    threads: [{ ...before.spanning, messages: ['ここ', '回答'] }],
  });
  const rangesBefore = env.registry.get('questions').ranges;
  assert.equal(rangesBefore.length, 2, 'unrendered sparkline splits spanning highlight around sparkline source text');
  assert.equal(rangesBefore[0].startNode, itemANode);
  assert.equal(rangesBefore[1].startNode, suppNode);

  // Now render the table and sparklines (valid -> SVG, invalid -> spark-error)
  env.tableApi.renderNew(env.body);
  env.commentsApi.refresh();

  const after = await measure();
  assert.deepEqual(after, before, 'all offsets and spanning quote must stay identical after sparkline rendering');

  const rangesAfter = env.registry.get('questions').ranges;
  assert.equal(rangesAfter.length, 1);
  assert.equal(rangesAfter[0].startNode, itemANode);
  assert.equal(rangesAfter[0].startOffset, 0);
  assert.equal(rangesAfter[0].endNode, suppNode);
  assert.equal(rangesAfter[0].endOffset, suppNode.length);
});

test('table: semantic cell color classes do not affect comment offsets', async () => {
  const plainHtml = [
    '<p>先頭</p>',
    '<table class="sortable">',
    '  <thead><tr><th>指標</th><th>結果</th></tr></thead>',
    '  <tbody>',
    '    <tr><td>速度</td><td>10</td></tr>',
    '    <tr><td>警告</td><td>5</td></tr>',
    '    <tr><td>異常</td><td>1</td></tr>',
    '  </tbody>',
    '</table>',
    '<p>末尾</p>',
  ].join('\n');

  const coloredHtml = [
    '<p>先頭</p>',
    '<table class="sortable">',
    '  <thead><tr><th class="cell-accent">指標</th><th class="cell-good">結果</th></tr></thead>',
    '  <tbody>',
    '    <tr><td class="cell-good">速度</td><td class="cell-accent">10</td></tr>',
    '    <tr><td class="cell-warn">警告</td><td class="cell-warn">5</td></tr>',
    '    <tr><td class="cell-bad">異常</td><td class="cell-bad">1</td></tr>',
    '  </tbody>',
    '</table>',
    '<p>末尾</p>',
  ].join('\n');

  const tokens = ['先頭', '指標', '結果', '速度', '10', '警告', '5', '異常', '1', '末尾'];
  const collect = async (html) => {
    const env = createTableCommentsEnv(html);
    env.tableApi.renderNew(env.body);
    env.commentsApi.update({ session_id: 's1', turn_id: 1, status: 'awaiting_input', threads: [] });
    const out = [];
    for (const tok of tokens) {
      const n = env.textNodesWith(tok)[0];
      out.push(await env.measureSelection(n, 0, n, n.length));
    }
    return out;
  };

  assert.deepEqual(await collect(coloredHtml), await collect(plainHtml));
});

test('table: sanitizeBodyHtml preserves sortable, cell color, and sparkline classes while stripping unsafe markup', () => {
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
      <script>alert(1)</script>
      <table class="sortable">
        <thead>
          <tr>
            <th class="cell-accent" colspan="1">Metric</th>
            <th>Trend</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td class="cell-good" onclick="alert(2)">100</td>
            <td class="cell-warn"><span class="spark">1,2,3</span></td>
          </tr>
          <tr>
            <td class="cell-bad">0</td>
            <td class="cell-accent"><span class="spark spark-bar">4,5,6</span></td>
          </tr>
        </tbody>
      </table>
    `;
    const { env } = createMockEnv();
    fragment = sanitizeModule.sanitizeBodyHtml(html, env.document);
  } finally {
    if (prevDOMParser === undefined) delete globalThis.DOMParser;
    else globalThis.DOMParser = prevDOMParser;
  }

  const findAll = (root, tag) => {
    const out = [];
    const walk = (n) => {
      for (const c of n.childNodes || []) {
        if (c.nodeType === 1) {
          if (c.tagName.toLowerCase() === tag) out.push(c);
          walk(c);
        }
      }
    };
    walk(root);
    return out;
  };

  assert.equal(findAll(fragment, 'script').length, 0, 'script must be stripped');
  const tables = findAll(fragment, 'table');
  assert.equal(tables.length, 1);
  assert.equal(tables[0].getAttribute('class'), 'sortable');

  const ths = findAll(fragment, 'th');
  assert.equal(ths[0].getAttribute('class'), 'cell-accent');
  assert.equal(ths[0].getAttribute('colspan'), '1');

  const tds = findAll(fragment, 'td');
  assert.deepEqual(
    tds.map((td) => td.getAttribute('class')),
    ['cell-good', 'cell-warn', 'cell-bad', 'cell-accent'],
  );
  assert.equal(tds[0].getAttribute('onclick'), null, 'event handler must be stripped');

  const spans = findAll(fragment, 'span');
  assert.deepEqual(
    spans.map((s) => s.getAttribute('class')),
    ['spark', 'spark spark-bar'],
  );
});

test('table: rendered sparkline SVGs are excluded from figures', () => {
  const html = `
    <table class="sortable">
      <thead><tr><th>Name</th><th>Trend</th></tr></thead>
      <tbody>
        <tr><td>A</td><td><span class="spark">1,3,2,5</span></td></tr>
        <tr><td>B</td><td><span class="spark spark-bar">2,4,6</span></td></tr>
      </tbody>
    </table>
    <svg id="real-diagram" viewBox="0 0 100 100"><rect x="10" y="10" width="80" height="80" /></svg>
    <img id="real-img" alt="図" src="data:image/png;base64,iVBORw0KGgo=" />
  `;
  const env = createTableCommentsEnv(html);
  env.tableApi.renderNew(env.body);

  const sparkSvgs = env.body.querySelectorAll('svg.spark-svg');
  assert.equal(sparkSvgs.length, 2, 'both sparklines should render to SVGs');
  for (const s of sparkSvgs) s._rect = { left: 10, top: 10, width: 80, height: 20 };

  const realDiagram = env.body.querySelectorAll('svg').find((s) => s.id === 'real-diagram');
  const realImg = env.body.querySelectorAll('img')[0];
  realDiagram._rect = { left: 50, top: 200, width: 100, height: 100 };
  realImg._rect = { left: 0, top: 350, width: 200, height: 100 };

  const figs = env.commentsApi.figures();
  assert.equal(figs.length, 2, 'sparkline SVGs must not be counted as figures');
  assert.equal(figs[0], realDiagram);
  assert.equal(figs[1], realImg);

  const snapshot = {
    session_id: 's1',
    turn_id: 1,
    status: 'awaiting_input',
    threads: [{
      start: 0,
      end: 0,
      quote: '図への描き込み',
      drawing: { target: 0, shapes: [{ kind: 'rect', from: [0.1, 0.2], to: [0.5, 0.6] }] },
      messages: ['ここ'],
    }],
  };
  env.commentsApi.update(snapshot);
  env.drawApi.update(snapshot);
  const layer = env.bodyDrawLayer();
  assert.ok(layer && layer.children.length === 1);
  assert.equal(layer.children[0].style.left, '50px', 'target 0 drawing must anchor to realDiagram, not sparkline');
  assert.equal(layer.children[0].style.top, '200px');
  assert.equal(layer.children[0].style.width, '100px');
  assert.equal(layer.children[0].style.height, '100px');

  // Tapping inside a sparkline SVG must not open zoom or comment sheet
  const sparkPath = sparkSvgs[0].querySelector('path');
  env.body.emit('click', { target: sparkPath, clientX: 20, clientY: 20, preventDefault() {} });
  assert.equal(env.sheet.open, false, 'clicking a sparkline SVG must not open comment sheet');
  assert.equal(env.window.rikaitoFigureZoom, undefined, 'figure zoom must not exist');
});

function createSortSelectionFixture() {
  const html = [
    '<p>導入テキスト</p>',
    '<table class="sortable">',
    '  <thead>',
    '    <tr><th>名前</th><th>値</th></tr>',
    '  </thead>',
    '  <tbody>',
    '    <tr><td>Bob</td><td>20</td></tr>',
    '    <tr><td>Alice</td><td>5</td></tr>',
    '    <tr><td>Cara</td><td>100</td></tr>',
    '  </tbody>',
    '</table>',
    '<p>結論テキスト</p>',
  ].join('\n');

  const env = createTableCommentsEnv(html);
  env.tableApi.renderNew(env.body);
  env.commentsApi.update({ session_id: 's1', turn_id: 1, status: 'awaiting_input', threads: [] });

  const nodeFor = (text) => {
    const nodes = env.textNodesWith(text);
    assert.equal(nodes.length, 1, `expected single text node for ${text}`);
    return nodes[0];
  };

  const nodes = {
    intro: nodeFor('導入テキスト'),
    bob: nodeFor('Bob'),
    twenty: nodeFor('20'),
    alice: nodeFor('Alice'),
    five: nodeFor('5'),
    cara: nodeFor('Cara'),
    hundred: nodeFor('100'),
    outro: nodeFor('結論テキスト'),
  };
  const valueTh = env.body.querySelector('thead').querySelectorAll('th')[1];

  return { env, nodes, valueTh };
}

test('table: multi-row selection after ascending sort resolves to original row-order span and quote', async () => {
  const { env, nodes, valueTh } = createSortSelectionFixture();

  const baseline = await env.measureSelection(nodes.bob, 0, nodes.five, nodes.five.length);
  assert.ok(baseline.quote.includes('Bob') && baseline.quote.includes('Alice'));
  assert.ok(baseline.quote.indexOf('Bob') < baseline.quote.indexOf('Alice'));
  assert.equal(baseline.quote.includes('Cara'), false);

  // Sort by 値 ascending (Alice 5, Bob 20, Cara 100)
  valueTh.emit('click', {});
  assert.equal(valueTh.classList.contains('sort-asc'), true);

  // Drag in displayed order: Alice -> 20
  const afterAsc = await env.measureSelection(nodes.alice, 0, nodes.twenty, nodes.twenty.length);
  assert.deepEqual(afterAsc, baseline);
  assert.ok(afterAsc.quote.includes('Bob') && afterAsc.quote.includes('Alice'));
  assert.ok(afterAsc.quote.indexOf('Bob') < afterAsc.quote.indexOf('Alice'));
});

test('table: multi-row selection after descending sort resolves to original row-order span and quote', async () => {
  const { env, nodes, valueTh } = createSortSelectionFixture();

  const baseline = await env.measureSelection(nodes.bob, 0, nodes.hundred, nodes.hundred.length);
  assert.ok(
    baseline.quote.includes('Bob') &&
      baseline.quote.includes('Alice') &&
      baseline.quote.includes('Cara'),
  );
  assert.ok(
    baseline.quote.indexOf('Bob') < baseline.quote.indexOf('Alice') &&
      baseline.quote.indexOf('Alice') < baseline.quote.indexOf('Cara'),
  );

  // Sort by 値 descending (Cara 100, Bob 20, Alice 5)
  valueTh.emit('click', {});
  valueTh.emit('click', {});
  assert.equal(valueTh.classList.contains('sort-desc'), true);

  // Drag in displayed order: Cara -> 20
  const afterDesc = await env.measureSelection(nodes.cara, 0, nodes.twenty, nodes.twenty.length);
  assert.deepEqual(afterDesc, baseline);
  assert.ok(
    afterDesc.quote.indexOf('Bob') < afterDesc.quote.indexOf('Alice') &&
      afterDesc.quote.indexOf('Alice') < afterDesc.quote.indexOf('Cara'),
  );
});

test('table: selection spanning a sorted table keeps quote invariant across unsorted, ascending, and descending states', async () => {
  const { env, nodes, valueTh } = createSortSelectionFixture();

  const measureFullSpan = () => env.measureSelection(nodes.intro, 0, nodes.outro, nodes.outro.length);

  const before = await measureFullSpan();
  assert.ok(
    before.quote.includes('導入テキスト') &&
      before.quote.includes('結論テキスト') &&
      before.quote.indexOf('Bob') >= 0 &&
      before.quote.indexOf('Bob') < before.quote.indexOf('Alice') &&
      before.quote.indexOf('Alice') < before.quote.indexOf('Cara'),
    'baseline quote should preserve original row order',
  );

  // Sort by 値 ascending (Alice 5, Bob 20, Cara 100)
  valueTh.emit('click', {});
  assert.equal(valueTh.classList.contains('sort-asc'), true);
  const afterAsc = await measureFullSpan();
  assert.deepEqual(afterAsc, before);

  // Sort by 値 descending (Cara 100, Bob 20, Alice 5)
  valueTh.emit('click', {});
  assert.equal(valueTh.classList.contains('sort-desc'), true);
  const afterDesc = await measureFullSpan();
  assert.deepEqual(afterDesc, before);
});
