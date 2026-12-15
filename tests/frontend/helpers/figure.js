'use strict';

const fs = require('node:fs');
const path = require('node:path');
const appModule = require('../../../web/app.js');

function createZoomDom() {
  const matchSelectorPart = (el, part) => {
    if (!el || el.nodeType !== 1) return false;
    let rest = part.trim();
    if (!rest) return false;
    if (rest === '*') return true;
    const attrs = [];
    rest = rest.replace(/\[([^\]]+)\]/g, (_, expr) => {
      attrs.push(expr);
      return '';
    });
    let idPart = null;
    const hashIdx = rest.indexOf('#');
    if (hashIdx >= 0) {
      const afterHash = rest.slice(hashIdx + 1);
      const dotInId = afterHash.indexOf('.');
      idPart = dotInId >= 0 ? afterHash.slice(0, dotInId) : afterHash;
      rest = rest.slice(0, hashIdx) + (dotInId >= 0 ? afterHash.slice(dotInId) : '');
    }
    const parts = rest.split('.');
    const tagPart = parts[0];
    if (tagPart && tagPart !== '*' && (el.tagName || '').toLowerCase() !== tagPart.toLowerCase()) return false;
    if (idPart && el.id !== idPart) return false;
    for (let i = 1; i < parts.length; i += 1) {
      if (!el.classList || !el.classList.contains(parts[i])) return false;
    }
    for (const attr of attrs) {
      const eqIdx = attr.indexOf('=');
      if (eqIdx >= 0) {
        const key = attr.slice(0, eqIdx).trim();
        const val = attr.slice(eqIdx + 1).trim().replace(/^["']|["']$/g, '');
        if (el.getAttribute(key) !== val) return false;
      } else if (!el.hasAttribute(attr)) {
        return false;
      }
    }
    return true;
  };

  const matchSelectorList = (el, selector) =>
    String(selector)
      .split(',')
      .some((part) => matchSelectorPart(el, part));

  class ZoomClassList {
    constructor(el) {
      this.el = el;
      this.set = new Set();
    }
    _sync() {
      const val = [...this.set].join(' ');
      if (val) this.el._attrs.set('class', { name: 'class', value: val, namespaceURI: null });
      else this.el._attrs.delete('class');
    }
    add(...names) {
      for (const n of names) if (n) this.set.add(n);
      this._sync();
    }
    remove(...names) {
      for (const n of names) this.set.delete(n);
      this._sync();
    }
    contains(name) {
      return this.set.has(name);
    }
    toggle(name, force) {
      const on = force === undefined ? !this.set.has(name) : !!force;
      if (on) this.set.add(name);
      else this.set.delete(name);
      this._sync();
    }
  }

  class ZoomStyle {
    setProperty(name, value) {
      this[name] = String(value);
    }
    getPropertyValue(name) {
      return Object.prototype.hasOwnProperty.call(this, name) ? this[name] : '';
    }
    removeProperty(name) {
      const prev = this.getPropertyValue(name);
      delete this[name];
      return prev;
    }
  }

  class ZoomNode {
    constructor(nodeType, tagName = null, nodeValue = null, namespace = null) {
      this.nodeType = nodeType;
      this.tagName = tagName;
      this.nodeValue = nodeValue;
      this.namespaceURI = namespace;
      this.childNodes = [];
      this.parentNode = null;
      this._attrs = new Map();
      this.dataset = {};
      this.style = new ZoomStyle();
      this.listeners = new Map();
      this.hidden = false;
      this.open = false;
      this.disabled = false;
      this.value = '';
      this.type = '';
      this.rows = 0;
      this.autocomplete = '';
      this.scrollHeight = 0;
      this.blurred = false;
      this.classList = new ZoomClassList(this);
    }
    get id() {
      return this._attrs.has('id') ? this._attrs.get('id').value : '';
    }
    set id(val) {
      const str = val === null || val === undefined ? '' : String(val);
      if (str) this._attrs.set('id', { name: 'id', value: str, namespaceURI: null });
      else this._attrs.delete('id');
    }
    get parentElement() {
      return this.parentNode && this.parentNode.nodeType === 1 ? this.parentNode : null;
    }
    get children() {
      return this.childNodes.filter((c) => c.nodeType === 1);
    }
    get firstChild() {
      return this.childNodes[0] || null;
    }
    get length() {
      return this.nodeType === 3 ? (this.nodeValue || '').length : 0;
    }
    get attributes() {
      return Array.from(this._attrs.values());
    }
    get className() {
      return [...this.classList.set].join(' ');
    }
    set className(val) {
      this.setAttribute('class', val);
    }
    get textContent() {
      if (this.nodeType === 3) return this.nodeValue || '';
      return this.childNodes.map((c) => c.textContent).join('');
    }
    set textContent(val) {
      for (const c of [...this.childNodes]) this.removeChild(c);
      if (val !== '' && val !== null && val !== undefined) {
        this.appendChild(new ZoomNode(3, null, String(val)));
      }
    }
    setAttribute(name, value) {
      this.setAttributeNS(null, name, value);
    }
    setAttributeNS(namespaceURI, name, value) {
      const str = String(value);
      this._attrs.set(name, { name, value: str, namespaceURI: namespaceURI || null });
      if (name === 'class') {
        this.classList.set.clear();
        for (const cls of str.split(/\s+/).filter(Boolean)) this.classList.set.add(cls);
      }
    }
    getAttribute(name) {
      return this._attrs.has(name) ? this._attrs.get(name).value : null;
    }
    hasAttribute(name) {
      return this._attrs.has(name);
    }
    removeAttribute(name) {
      this._attrs.delete(name);
      if (name === 'class') this.classList.set.clear();
    }
    _detach(node) {
      if (node.parentNode && typeof node.parentNode.removeChild === 'function') {
        node.parentNode.removeChild(node);
      }
    }
    appendChild(child) {
      if (child.nodeType === 11) {
        for (const c of [...child.childNodes]) this.appendChild(c);
        return child;
      }
      this._detach(child);
      child.parentNode = this;
      this.childNodes.push(child);
      return child;
    }
    insertBefore(newNode, refNode) {
      if (!refNode) return this.appendChild(newNode);
      if (newNode === refNode) return newNode;
      if (newNode.nodeType === 11) {
        for (const c of [...newNode.childNodes]) this.insertBefore(c, refNode);
        return newNode;
      }
      this._detach(newNode);
      const idx = this.childNodes.indexOf(refNode);
      if (idx < 0) return this.appendChild(newNode);
      newNode.parentNode = this;
      this.childNodes.splice(idx, 0, newNode);
      return newNode;
    }
    removeChild(child) {
      const idx = this.childNodes.indexOf(child);
      if (idx >= 0) {
        this.childNodes.splice(idx, 1);
        child.parentNode = null;
      }
      return child;
    }
    replaceChildren(...nodes) {
      for (const c of [...this.childNodes]) this.removeChild(c);
      for (const n of nodes) {
        this.appendChild(typeof n === 'string' ? new ZoomNode(3, null, n) : n);
      }
    }
    append(...nodes) {
      for (const n of nodes) {
        this.appendChild(typeof n === 'string' ? new ZoomNode(3, null, n) : n);
      }
    }
    remove() {
      if (this.parentNode) this.parentNode.removeChild(this);
    }
    cloneNode(deep = false) {
      const copy = new ZoomNode(this.nodeType, this.tagName, this.nodeValue, this.namespaceURI);
      for (const [k, entry] of this._attrs.entries()) {
        copy._attrs.set(k, { ...entry });
      }
      for (const cls of this.classList.set) {
        copy.classList.set.add(cls);
      }
      copy.dataset = { ...this.dataset };
      copy.style = Object.assign(new ZoomStyle(), this.style);
      if (deep) {
        for (const child of this.childNodes) {
          const childCopy = child.cloneNode(true);
          childCopy.parentNode = copy;
          copy.childNodes.push(childCopy);
        }
      }
      return copy;
    }
    contains(other) {
      for (let cur = other; cur; cur = cur.parentNode) {
        if (cur === this) return true;
      }
      return false;
    }
    compareDocumentPosition(other) {
      if (this === other) return 0;
      if (!other) return 1;
      for (let p = other.parentNode; p; p = p.parentNode) {
        if (p === this) return 4 | 16;
      }
      for (let p = this.parentNode; p; p = p.parentNode) {
        if (p === other) return 2 | 8;
      }
      return 1;
    }
    addEventListener(type, fn, capture = false) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push({ fn, capture: Boolean(capture) });
    }
    emit(type, ev = {}) {
      for (const entry of this.listeners.get(type) || []) entry.fn(ev);
    }
    querySelectorAll(selector) {
      const out = [];
      const walk = (node) => {
        for (const child of node.childNodes) {
          if (child.nodeType === 1) {
            if (matchSelectorList(child, selector)) out.push(child);
            walk(child);
          }
        }
      };
      walk(this);
      return out;
    }
    querySelector(selector) {
      return this.querySelectorAll(selector)[0] || null;
    }
    closest(selector) {
      for (let cur = this; cur && cur.nodeType === 1; cur = cur.parentNode) {
        if (matchSelectorList(cur, selector)) return cur;
      }
      return null;
    }
    getBoundingClientRect() {
      if (this._rect) return this._rect;
      if (this.parentNode && typeof this.parentNode.getBoundingClientRect === 'function') {
        return this.parentNode.getBoundingClientRect();
      }
      return { left: 0, top: 0, width: 0, height: 0 };
    }
    focus() {}
    blur() {
      this.blurred = true;
    }
  }

  const doc = {
    createElement: (tag) => new ZoomNode(1, tag.toUpperCase()),
    createElementNS: (ns, tag) => new ZoomNode(1, tag, null, ns),
    createTextNode: (text) => new ZoomNode(3, null, String(text)),
    createDocumentFragment: () => new ZoomNode(11),
  };

  const parseHtmlToNode = (html, container, targetDoc = doc) => {
    const VOID = new Set(['br', 'hr', 'img', 'input', 'meta', 'link', 'base', 'col']);
    const stack = [container];
    let i = 0;
    while (i < html.length) {
      const lt = html.indexOf('<', i);
      if (lt === -1) {
        const tail = html.slice(i);
        if (tail) stack[stack.length - 1].appendChild(targetDoc.createTextNode(tail));
        break;
      }
      if (lt > i) {
        stack[stack.length - 1].appendChild(targetDoc.createTextNode(html.slice(i, lt)));
      }
      if (html.startsWith('<!--', lt)) {
        const endComment = html.indexOf('-->', lt + 4);
        i = endComment === -1 ? html.length : endComment + 3;
        continue;
      }
      const gt = html.indexOf('>', lt + 1);
      if (gt === -1) {
        stack[stack.length - 1].appendChild(targetDoc.createTextNode(html.slice(lt)));
        break;
      }
      const raw = html.slice(lt + 1, gt).trim();
      i = gt + 1;
      if (!raw) continue;
      if (raw.startsWith('/')) {
        const closeTag = raw.slice(1).trim().toLowerCase();
        for (let s = stack.length - 1; s >= 1; s -= 1) {
          if ((stack[s].tagName || '').toLowerCase() === closeTag) {
            stack.length = s;
            break;
          }
        }
        continue;
      }
      const selfClose = raw.endsWith('/');
      const bodyRaw = selfClose ? raw.slice(0, -1).trim() : raw;
      const spaceIdx = bodyRaw.search(/\s/);
      const tagName = (spaceIdx === -1 ? bodyRaw : bodyRaw.slice(0, spaceIdx)).toLowerCase();
      const attrStr = spaceIdx === -1 ? '' : bodyRaw.slice(spaceIdx + 1);
      const parent = stack[stack.length - 1];
      const inSvg = parent.namespaceURI === 'http://www.w3.org/2000/svg' || tagName === 'svg';
      const el = inSvg
        ? targetDoc.createElementNS('http://www.w3.org/2000/svg', tagName)
        : targetDoc.createElement(tagName);
      const attrRe = /([a-zA-Z0-9:-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
      let m;
      while ((m = attrRe.exec(attrStr)) !== null) {
        const val = m[2] ?? m[3] ?? m[4] ?? '';
        el.setAttribute(m[1], val);
      }
      parent.appendChild(el);
      if (!selfClose && !VOID.has(tagName)) {
        stack.push(el);
      }
    }
    return container;
  };

  return { ZoomNode, doc, parseHtmlToNode };
}

function createFigureZoomEnv(fetchImpl) {
  const vm = require('node:vm');
  const commentsSrc = fs.readFileSync(path.join(__dirname, '..', '..', '..', 'web', 'comments.js'), 'utf8');
  const drawRenderSrc = fs.readFileSync(path.join(__dirname, '..', '..', '..', 'web', 'draw-render.js'), 'utf8');
  const drawSrc = fs.readFileSync(path.join(__dirname, '..', '..', '..', 'web', 'draw.js'), 'utf8');
  const { ZoomNode, doc, parseHtmlToNode } = createZoomDom();

  const byId = new Map();
  const register = (id, tag = 'div', classes = []) => {
    const el = new ZoomNode(1, tag.toUpperCase());
    el.id = id;
    for (const c of classes) el.classList.add(c);
    byId.set(id, el);
    return el;
  };

  const documentElement = new ZoomNode(1, 'HTML');
  const docBody = new ZoomNode(1, 'BODY');

  register('screen-title', 'h1');
  const pageDrawBtn = register('page-draw-btn', 'button', ['page-draw-btn', 'hidden']);
  pageDrawBtn.disabled = true;
  register('theme-toggle-btn', 'button');
  register('close-session-btn', 'button');
  const statusBadge = register('status-badge', 'div');
  const badgeText = new ZoomNode(1, 'SPAN');
  badgeText.className = 'badge-text';
  statusBadge.appendChild(badgeText);

  const connStatus = register('connection-status', 'div');
  const statusText = new ZoomNode(1, 'SPAN');
  statusText.className = 'status-text';
  connStatus.appendChild(statusText);

  register('idle-banner', 'div', ['hidden']);
  register('closed-banner', 'div', ['hidden']);
  const bodySection = register('body-section', 'section', ['hidden']);
  const bodyContent = register('body-content', 'div');
  bodyContent._rect = { left: 0, top: 0, width: 800, height: 600 };
  bodySection.appendChild(bodyContent);
  docBody.appendChild(bodySection);

  register('response-form', 'form', ['hidden']);
  register('questions-container', 'div');
  register('image-preview', 'img');
  register('image-remove', 'button');
  register('image-undo', 'button');
  register('image-overlay', 'canvas');
  register('image-editor', 'div');
  register('note-input', 'textarea');
  register('error-message', 'div', ['hidden']);
  register('error-text', 'p');
  register('dismiss-error-btn', 'button');
  register('submit-btn', 'button');
  register('submit-btn-text', 'span');
  register('submit-spinner', 'span', ['hidden']);
  const shortcutMod = register('submit-shortcut-mod', 'kbd');
  shortcutMod.textContent = 'Ctrl';

  const makeDialog = (id, rect) => {
    const dlg = register(id, 'dialog');
    dlg._rect = rect;
    dlg.open = false;
    dlg.showModal = function () {
      this.open = true;
      this.setAttribute('open', '');
    };
    dlg.close = function () {
      if (!this.open && !this.hasAttribute('open')) return;
      this.open = false;
      this.removeAttribute('open');
      if (typeof this.onclose === 'function') this.onclose();
      this.emit('close', {});
    };
    return dlg;
  };

  const pageDrawBar = register('page-draw-bar', 'aside');
  pageDrawBar.hidden = true;
  for (const toolName of ['pen', 'rect', 'line']) {
    const btn = new ZoomNode(1, 'BUTTON');
    btn.type = 'button';
    btn.className = 'draw-tool-btn';
    btn.dataset.tool = toolName;
    pageDrawBar.appendChild(btn);
  }
  for (const id of ['page-draw-undo', 'page-draw-clear', 'page-draw-return', 'page-draw-comment']) {
    const btn = register(id, 'button');
    btn.type = 'button';
    pageDrawBar.appendChild(btn);
  }
  docBody.appendChild(pageDrawBar);

  const commentBar = register('comment-bar', 'aside');
  commentBar.hidden = true;
  commentBar.appendChild(register('comment-detail', 'button'));
  commentBar.appendChild(register('comment-write', 'button'));
  commentBar.appendChild(register('comment-inbox', 'button'));
  docBody.appendChild(commentBar);

  const sheet = makeDialog('comment-sheet', { left: 100, top: 100, right: 500, bottom: 400, width: 400, height: 300 });
  sheet.appendChild(register('comment-title', 'strong'));
  sheet.appendChild(register('comment-history', 'div'));
  const commentForm = register('comment-form', 'form');
  const commentInput = register('comment-input', 'textarea');
  const commentSubmit = new ZoomNode(1, 'BUTTON');
  commentSubmit.type = 'submit';
  commentForm.appendChild(commentInput);
  commentForm.appendChild(commentSubmit);
  sheet.appendChild(commentForm);
  docBody.appendChild(sheet);

  const registry = new Map();
  class HighlightMock {
    constructor(...ranges) {
      this.ranges = ranges;
    }
  }
  const css = { highlights: registry };

  let selectionCollapsed = true;
  const selectionMock = {
    get rangeCount() { return selectionCollapsed ? 0 : 1; },
    get isCollapsed() { return selectionCollapsed; },
    removeAllRanges() { selectionCollapsed = true; },
    getRangeAt() { return null; },
  };

  const docListeners = new Map();
  const winListeners = new Map();
  const storageMap = new Map();
  const storage = {
    getItem: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
    setItem: (k, v) => storageMap.set(k, String(v)),
  };

  const documentMock = {
    title: 'rikaito',
    readyState: 'complete',
    documentElement,
    body: docBody,
    getElementById: (id) => byId.get(id) || null,
    querySelector: (sel) => docBody.querySelector(sel),
    querySelectorAll: (sel) => docBody.querySelectorAll(sel),
    addEventListener(type, fn) {
      docListeners.set(type, [...(docListeners.get(type) || []), fn]);
    },
    createElement: doc.createElement,
    createElementNS: doc.createElementNS,
    createTextNode: doc.createTextNode,
    createDocumentFragment: doc.createDocumentFragment,
    createRange: () => ({
      setStart() {},
      setEnd() {},
      selectNodeContents() {},
      getClientRects: () => [],
      toString: () => '',
    }),
    createTreeWalker(root, whatToShow) {
      const nodes = [];
      const walk = (n) => {
        for (const child of n.childNodes || []) {
          if (whatToShow === 4 && child.nodeType === 3) nodes.push(child);
          else if (whatToShow === 1 && child.nodeType === 1) nodes.push(child);
          walk(child);
        }
      };
      walk(root);
      let i = -1;
      return {
        currentNode: null,
        nextNode() {
          i += 1;
          this.currentNode = nodes[i] || null;
          return this.currentNode;
        },
      };
    },
  };

  class EventMock {
    constructor(type) {
      this.type = type;
    }
  }
  class CustomEventMock {
    constructor(type, init = {}) {
      this.type = type;
      this.detail = init.detail;
    }
  }

  const windowMock = {
    localStorage: storage,
    scrollX: 0,
    scrollY: 0,
    scrollTo(opts) {
      if (opts && typeof opts === 'object') {
        this.scrollX = opts.left ?? this.scrollX;
        this.scrollY = opts.top ?? this.scrollY;
      }
    },
    CSS: css,
    Highlight: HighlightMock,
    Event: EventMock,
    CustomEvent: CustomEventMock,
    getSelection: () => selectionMock,
    addEventListener(type, fn) {
      winListeners.set(type, [...(winListeners.get(type) || []), fn]);
    },
    emit(type, ev = {}) {
      for (const fn of winListeners.get(type) || []) fn(ev);
    },
    dispatchEvent(ev) {
      for (const fn of winListeners.get(ev.type) || []) fn(ev);
      return true;
    },
  };

  let lastEventSource = null;
  class MockEventSource {
    constructor(url) {
      this.url = url;
      this.closed = false;
      this.listeners = new Map();
      lastEventSource = this;
    }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    }
    emit(type, payload) {
      for (const fn of this.listeners.get(type) || []) fn({ data: JSON.stringify(payload) });
    }
    close() {
      this.closed = true;
    }
  }

  const fetchCalls = [];
  const defaultFetch = async (url, init) => {
    fetchCalls.push({ url, init });
    return { ok: true, status: 200, json: async () => ({ ok: true }) };
  };
  const actualFetch = fetchImpl || defaultFetch;

  const sandbox = {
    window: windowMock,
    document: documentMock,
    NodeFilter: { SHOW_TEXT: 4, SHOW_ELEMENT: 1 },
    CSS: css,
    Highlight: HighlightMock,
    Event: EventMock,
    CustomEvent: CustomEventMock,
    console,
    fetch: actualFetch,
    setTimeout,
    queueMicrotask,
  };
  vm.createContext(sandbox);
  vm.runInContext(commentsSrc, sandbox);
  vm.runInContext(drawRenderSrc, sandbox);
  vm.runInContext(drawSrc, sandbox);

  const app = appModule.createApp({
    document: documentMock,
    window: windowMock,
    navigator: { sendBeacon: () => true },
    fetch: actualFetch,
    EventSource: MockEventSource,
    storage,
  });
  app.init();

  const dispatch = (target, type, props = {}) => {
    const path = [];
    for (let cur = target; cur; cur = cur.parentNode) path.unshift(cur);
    let stopped = false;
    const ev = {
      type,
      target,
      bubbles: true,
      defaultPrevented: false,
      preventDefault() { this.defaultPrevented = true; },
      stopPropagation() { stopped = true; },
      ...props,
    };
    for (let i = 0; i < path.length; i += 1) {
      ev.currentTarget = path[i];
      for (const entry of path[i].listeners.get(type) || []) {
        if (entry.capture) entry.fn(ev);
      }
      if (stopped) return ev;
    }
    for (let i = path.length - 1; i >= 0; i -= 1) {
      ev.currentTarget = path[i];
      for (const entry of path[i].listeners.get(type) || []) {
        if (!entry.capture) entry.fn(ev);
      }
      if (type === 'click' && typeof path[i].onclick === 'function') {
        path[i].onclick(ev);
      }
      if (stopped || ev.bubbles === false) return ev;
    }
    return ev;
  };

  const emitState = (snapshot) => {
    const prevDOMParser = globalThis.DOMParser;
    globalThis.DOMParser = class MockDOMParser {
      parseFromString(html) {
        const parsedBody = new ZoomNode(1, 'BODY');
        parseHtmlToNode(html, parsedBody, doc);
        return { body: parsedBody };
      }
    };
    try {
      lastEventSource.emit('state', snapshot);
    } finally {
      if (prevDOMParser === undefined) delete globalThis.DOMParser;
      else globalThis.DOMParser = prevDOMParser;
    }
  };

  return {
    app,
    window: windowMock,
    document: documentMock,
    documentElement,
    docBody,
    body: bodyContent,
    pageDrawBtn,
    pageDrawBar,
    sheet,
    input: commentInput,
    form: commentForm,
    history: byId.get('comment-history'),
    commentsApi: windowMock.rikaitoComments,
    drawApi: windowMock.rikaitoDraw,
    fetchCalls,
    getEl: (id) => byId.get(id) || null,
    getEventSource: () => lastEventSource,
    emitState,
    emitDocument: (type, ev = {}) => {
      for (const fn of docListeners.get(type) || []) fn(ev);
    },
    dispatch,
    click: (target, props = {}) => dispatch(target, 'click', { detail: 1, ...props }),
    pageToolBtn: (toolName) => pageDrawBar.querySelectorAll('.draw-tool-btn').find((b) => b.dataset.tool === toolName),
    bodyDrawLayer: () => bodyContent.children.find((c) => c.classList && c.classList.contains('draw-layer')),
    pageOverlay: () => {
      const layer = bodyContent.children.find((c) => c.classList && c.classList.contains('draw-layer'));
      return layer ? layer.querySelector('.page-draw-overlay') : null;
    },
    setSelectionCollapsed: (collapsed) => { selectionCollapsed = collapsed; },
    createEl: (tag, attrs = {}, rect = null) => {
      const node = doc.createElement(tag);
      for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
      if (rect) node._rect = rect;
      return node;
    },
    createSvgEl: (tag, attrs = {}, rect = null) => {
      const node = doc.createElementNS('http://www.w3.org/2000/svg', tag);
      for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
      if (rect) node._rect = rect;
      return node;
    },
    parseHtml: (html, target = bodyContent) => parseHtmlToNode(html, target, doc),
  };
}

module.exports = { createZoomDom, createFigureZoomEnv };
