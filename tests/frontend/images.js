'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const sanitizeModule = require('../../web/sanitize.js');
const { MockNode, createMockEnv } = require('./helpers/dom');
const { createFigureZoomEnv } = require('./helpers/figure');

test('images: data URI raster images survive the sanitizer, SVG and malformed ones do not', () => {
  const { env } = createMockEnv();
  const doc = env.document;
  const fragment = doc.createDocumentFragment();
  const root = new MockNode(1, 'BODY');

  const png = new MockNode(1, 'IMG');
  png.setAttribute('src', 'data:image/png;base64,iVBORw0KGgo=');
  png.setAttribute('alt', 'dot');
  root.appendChild(png);

  const svg = new MockNode(1, 'IMG');
  svg.setAttribute('src', 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=');
  root.appendChild(svg);

  const badB64 = new MockNode(1, 'IMG');
  badB64.setAttribute('src', 'data:image/png;base64,AAA');
  root.appendChild(badB64);

  const link = new MockNode(1, 'A');
  link.setAttribute('href', 'data:image/png;base64,iVBORw0KGgo=');
  link.appendChild(new MockNode(3, null, 'x'));
  root.appendChild(link);

  for (const child of root.childNodes) {
    sanitizeModule.sanitizeNodeInto(child, fragment, doc, false);
  }

  const imgs = fragment.childNodes.filter((n) => n.tagName === 'IMG');
  assert.equal(imgs.length, 3);
  assert.equal(imgs[0].getAttribute('src'), 'data:image/png;base64,iVBORw0KGgo=');
  assert.equal(imgs[1].getAttribute('src'), null, 'SVG data URIs are rejected');
  assert.equal(imgs[2].getAttribute('src'), null, 'malformed base64 is rejected');
  const outLink = fragment.childNodes.find((n) => n.tagName === 'A');
  assert.equal(outLink.getAttribute('href'), null, 'data URIs are not allowed on links');
});

test('images: isSafeImageDataUri enforces type, base64 shape, and the size cap', () => {
  assert.equal(sanitizeModule.isSafeImageDataUri('data:image/jpeg;base64,/9j/4AAQ'), true);
  assert.equal(sanitizeModule.isSafeImageDataUri('data:image/webp;base64,UklGRg=='), true);
  assert.equal(sanitizeModule.isSafeImageDataUri('data:image/png;base64,AAAA===='), false);
  assert.equal(sanitizeModule.isSafeImageDataUri('data:image/png;base64,AAA AAAA'), false);
  assert.equal(sanitizeModule.isSafeImageDataUri('data:image/png;base64,' + 'A'.repeat(8388608)), false);
  assert.equal(sanitizeModule.isSafeImageDataUri('https://example.com/x.png'), false);
  assert.equal(sanitizeModule.isSafeImageDataUri(null), false);
});

test('images: lightbox and draw-bar markup are removed from index.html while page-draw-bar stays', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', '..', 'web', 'index.html'), 'utf8');
  assert.equal(html.includes('id="image-lightbox"'), false, 'lightbox dialog must be removed');
  assert.equal(html.includes('class="lightbox-stage"'), false, 'lightbox stage must be removed');
  assert.equal(html.includes('id="lightbox-figure"'), false, 'lightbox figure container must be removed');
  assert.equal(html.includes('id="lightbox-draw"'), false, 'lightbox draw layer must be removed');
  assert.equal(html.includes('id="lightbox-close"'), false, 'lightbox close button must be removed');
  assert.equal(html.includes('id="draw-bar"'), false, 'figure draw toolbar must be removed');
  assert.equal(html.includes('id="lightbox-img"'), false, 'obsolete #lightbox-img must remain removed');
  assert.ok(html.includes('id="page-draw-bar"'), 'page draw toolbar must remain');
});

test('images: clicking body images or svgs does not zoom or open comment sheet, while linked images pass through', () => {
  const env = createFigureZoomEnv();
  env.emitState({
    session_id: 's1',
    turn_id: 1,
    status: 'awaiting_input',
    screen: { title: 'Inline Figures', body_html: null, questions: [] },
    threads: [],
  });

  const img = env.createEl(
    'img',
    { src: 'data:image/png;base64,iVBORw0KGgo=', alt: 'dot' },
    { left: 0, top: 0, width: 200, height: 100 }
  );
  const broken = env.createEl('img', { alt: 'stripped' }, { left: 0, top: 120, width: 80, height: 24 });
  const link = env.createEl('a', { href: 'https://example.com' });
  const linkedImg = env.createEl(
    'img',
    { src: 'data:image/png;base64,iVBORw0KGgo=', alt: 'linked' },
    { left: 0, top: 160, width: 120, height: 60 }
  );
  link.appendChild(linkedImg);
  env.body.appendChild(img);
  env.body.appendChild(broken);
  env.body.appendChild(link);

  assert.equal(env.window.rikaitoFigureZoom, undefined, 'rikaitoFigureZoom API must not exist');
  const imgEv = env.click(img, { clientX: 50, clientY: 50 });
  assert.equal(imgEv.defaultPrevented, false);
  assert.equal(env.sheet.open, false);

  const brokenEv = env.click(broken, { clientX: 20, clientY: 130 });
  assert.equal(brokenEv.defaultPrevented, false);
  assert.equal(env.sheet.open, false);

  const linkEv = env.click(linkedImg, { clientX: 40, clientY: 180 });
  assert.equal(linkEv.defaultPrevented, false, 'linked image click passes through as a normal link');
  assert.equal(env.sheet.open, false);
});

test('images: style.css removes lightbox, draw-bar, and cursor: zoom-in rules', () => {
  const css = fs.readFileSync(path.join(__dirname, '..', '..', 'web', 'style.css'), 'utf8');
  for (const token of [
    '#image-lightbox',
    '.lightbox-stage',
    '#lightbox-figure',
    '#lightbox-draw',
    '.lightbox-close',
    '#draw-bar',
    'zoom-in',
  ]) {
    assert.equal(css.includes(token), false, `style.css must not contain ${token}`);
  }
});
