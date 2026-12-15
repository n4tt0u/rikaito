'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createTableDom, createTableCommentsEnv } = require('./helpers/tables');
const sanitizeModule = require('../../web/sanitize.js');
const { MockNode, createMockEnv } = require('./helpers/dom');

test('sanitizer strips scripts, event handlers, dangerous URLs, and foreignObject while keeping tables and SVG', () => {
  const { env } = createMockEnv();
  const doc = env.document;
  const fragment = doc.createDocumentFragment();

  const root = new MockNode(1, 'BODY');

  const script = new MockNode(1, 'SCRIPT');
  script.appendChild(new MockNode(3, null, 'alert(1)'));
  root.appendChild(script);

  const img = new MockNode(1, 'IMG');
  img.setAttribute('src', 'javascript:alert(1)');
  img.setAttribute('onerror', 'alert(2)');
  img.setAttribute('alt', 'pic');
  root.appendChild(img);

  const badLink = new MockNode(1, 'A');
  badLink.setAttribute('href', '  JaVaScRiPt:alert(3)');
  badLink.appendChild(new MockNode(3, null, 'bad'));
  root.appendChild(badLink);

  const goodLink = new MockNode(1, 'A');
  goodLink.setAttribute('href', 'https://example.com');
  goodLink.appendChild(new MockNode(3, null, 'good'));
  root.appendChild(goodLink);

  const svg = new MockNode(1, 'SVG');
  svg.setAttribute('viewbox', '0 0 100 50');
  svg.setAttribute('onload', 'alert(4)');
  const foreignObj = new MockNode(1, 'FOREIGNOBJECT');
  foreignObj.appendChild(new MockNode(3, null, 'evil'));
  svg.appendChild(foreignObj);
  const path = new MockNode(1, 'PATH');
  path.setAttribute('d', 'M0 0 L10 10');
  path.setAttribute('marker-end', 'url(#arrow)');
  path.setAttribute('stroke', 'url(https://evil.example/x#a)');
  svg.appendChild(path);
  root.appendChild(svg);

  for (const child of root.childNodes) {
    sanitizeModule.sanitizeNodeInto(child, fragment, doc, false);
  }

  assert.equal(
    fragment.childNodes.some((n) => n.tagName && n.tagName.toLowerCase() === 'script'),
    false
  );

  const outImg = fragment.childNodes.find((n) => n.tagName === 'IMG');
  assert.ok(outImg);
  assert.equal(outImg.getAttribute('src'), null);
  assert.equal(outImg.getAttribute('onerror'), null);
  assert.equal(outImg.getAttribute('alt'), 'pic');

  const links = fragment.childNodes.filter((n) => n.tagName === 'A');
  assert.equal(links.length, 2);
  assert.equal(links[0].getAttribute('href'), null);
  assert.equal(links[1].getAttribute('href'), 'https://example.com');
  assert.equal(links[1].getAttribute('rel'), 'noopener noreferrer');

  const outSvg = fragment.childNodes.find((n) => n.tagName === 'svg');
  assert.ok(outSvg);
  assert.equal(outSvg.namespaceURI, 'http://www.w3.org/2000/svg');
  assert.equal(outSvg.getAttribute('viewBox'), '0 0 100 50');
  assert.equal(outSvg.getAttribute('onload'), null);
  assert.equal(outSvg.childNodes.length, 1);
  assert.equal(outSvg.childNodes[0].tagName, 'path');
  assert.equal(outSvg.childNodes[0].getAttribute('marker-end'), 'url(#arrow)');
  assert.equal(outSvg.childNodes[0].getAttribute('stroke'), null);
});

test('sanitizer preserves SVG theme CSS variables, currentColor, and color attribute while blocking unsafe url()', () => {
  const { env } = createMockEnv();
  const doc = env.document;
  const fragment = doc.createDocumentFragment();

  const svg = new MockNode(1, 'SVG');
  svg.setAttribute('viewbox', '0 0 200 100');
  svg.setAttribute('color', 'var(--diagram-text)');

  const rect = new MockNode(1, 'RECT');
  rect.setAttribute('fill', 'var(--diagram-surface)');
  rect.setAttribute('stroke', 'var(--diagram-border)');
  svg.appendChild(rect);

  const group = new MockNode(1, 'G');
  group.setAttribute('color', 'var(--diagram-blue)');
  const text = new MockNode(1, 'TEXT');
  text.setAttribute('fill', 'currentColor');
  text.appendChild(new MockNode(3, null, 'Node'));
  group.appendChild(text);
  svg.appendChild(group);

  const defs = new MockNode(1, 'DEFS');
  const grad = new MockNode(1, 'LINEARGRADIENT');
  grad.setAttribute('id', 'g1');
  const stop = new MockNode(1, 'STOP');
  stop.setAttribute('offset', '0%');
  stop.setAttribute('stop-color', 'var(--diagram-green)');
  grad.appendChild(stop);
  defs.appendChild(grad);
  svg.appendChild(defs);

  const badRect = new MockNode(1, 'RECT');
  badRect.setAttribute('fill', 'var(--diagram-bg, url(https://evil.example/x))');
  badRect.setAttribute('color', 'url(https://evil.example/y)');
  svg.appendChild(badRect);

  const badStop = new MockNode(1, 'STOP');
  badStop.setAttribute('stop-color', 'url(https://evil.example/z)');
  svg.appendChild(badStop);

  sanitizeModule.sanitizeNodeInto(svg, fragment, doc, false);

  const outSvg = fragment.childNodes[0];
  assert.equal(outSvg.tagName, 'svg');
  assert.equal(outSvg.getAttribute('color'), 'var(--diagram-text)');

  const outRect = outSvg.childNodes[0];
  assert.equal(outRect.getAttribute('fill'), 'var(--diagram-surface)');
  assert.equal(outRect.getAttribute('stroke'), 'var(--diagram-border)');

  const outGroup = outSvg.childNodes[1];
  assert.equal(outGroup.getAttribute('color'), 'var(--diagram-blue)');
  assert.equal(outGroup.childNodes[0].getAttribute('fill'), 'currentColor');

  const outStop = outSvg.childNodes[2].childNodes[0].childNodes[0];
  assert.equal(outStop.getAttribute('stop-color'), 'var(--diagram-green)');

  const outBadRect = outSvg.childNodes[3];
  assert.equal(outBadRect.getAttribute('fill'), null);
  assert.equal(outBadRect.getAttribute('color'), null);

  const outBadStop = outSvg.childNodes[4];
  assert.equal(outBadStop.getAttribute('stop-color'), null);
});

test('prose revisions: labels stay outside sanitized text and comment ranges', async () => {
  const { doc, parseHtmlToNode } = createTableDom();
  const source = doc.createElement('div');
  parseHtmlToNode('<p>📅会議<ins class="revision" onclick="bad()">オンライン</ins>' +
    '<del class="revision">別館</del>開始<span class="revision">' +
    '<del>9時</del><ins>10時</ins></span>予定</p>', source, doc);
  const env = createTableCommentsEnv();
  sanitizeModule.sanitizeNodeInto(source, env.body, env.doc, false);
  assert.equal(env.body.textContent, '📅会議オンライン別館開始9時10時予定');
  assert.equal(env.body.querySelector('ins.revision').getAttribute('onclick'), null);
  assert.equal(env.body.querySelector('del.revision').textContent, '別館');
  assert.equal(env.body.querySelector('span.revision').textContent, '9時10時');
  env.commentsApi.update({ session_id: 's1', turn_id: 1, status: 'awaiting_input', threads: [] });
  const start = '📅会議オンライン別館開始'.length;
  const selection = await env.measureSelection(env.textNodesWith('9時')[0], 0, env.textNodesWith('予定')[0], 2);
  assert.deepEqual(selection, { start, end: start + '9時10時予定'.length, quote: '9時10時予定' });

  const css = fs.readFileSync(path.join(__dirname, '..', '..', 'web', 'style.css'), 'utf8');
  for (const [tag, label] of [['ins', '追加'], ['del', '削除'], ['span', '変更']]) {
    const rule = css.split(`.body-content ${tag}.revision::before`)[1]?.split('}')[0];
    assert.ok(rule?.includes(label), `missing ${label} label`);
  }
});
