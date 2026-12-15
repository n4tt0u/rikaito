'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

function createTableDom() {
  const matchesSimpleSelector = (el, sel) => {
    if (!el || el.nodeType !== 1) return false;
    let rest = sel.trim();
    const attrs = [];
    rest = rest.replace(/\[([^\]]+)\]/g, (_, name) => {
      attrs.push(name);
      return '';
    });
    const parts = rest.split('.');
    const tagPart = parts[0];
    if (tagPart && (el.tagName || '').toLowerCase() !== tagPart.toLowerCase()) return false;
    for (let i = 1; i < parts.length; i += 1) {
      if (!el.classList || !el.classList.contains(parts[i])) return false;
    }
    for (const attr of attrs) {
      if (!el.hasAttribute(attr)) return false;
    }
    return true;
  };

  class TableClassList {
    constructor(el) {
      this.el = el;
      this.set = new Set();
    }
    _sync() {
      const val = [...this.set].join(' ');
      if (val) this.el._attrs.set('class', val);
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

  class TableNode {
    constructor(nodeType, tagName = null, nodeValue = null, namespace = null) {
      this.nodeType = nodeType;
      this.tagName = tagName;
      this.nodeValue = nodeValue;
      this.namespaceURI = namespace;
      this.childNodes = [];
      this.parentNode = null;
      this._attrs = new Map();
      this.dataset = {};
      this.style = {};
      this.listeners = new Map();
      this.hidden = false;
      this.open = false;
      this.value = '';
      this.id = '';
      this.type = '';
      this.classList = new TableClassList(this);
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
      return Array.from(this._attrs.entries(), ([name, value]) => ({ name, value }));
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
        this.appendChild(new TableNode(3, null, String(val)));
      }
    }
    setAttribute(name, value) {
      const str = String(value);
      this._attrs.set(name, str);
      if (name === 'id') this.id = str;
      if (name === 'class') {
        this.classList.set.clear();
        for (const cls of str.split(/\s+/).filter(Boolean)) this.classList.set.add(cls);
      }
    }
    getAttribute(name) {
      return this._attrs.has(name) ? this._attrs.get(name) : null;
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
        this.appendChild(typeof n === 'string' ? new TableNode(3, null, n) : n);
      }
    }
    append(...nodes) {
      for (const n of nodes) {
        this.appendChild(typeof n === 'string' ? new TableNode(3, null, n) : n);
      }
    }
    remove() {
      if (this.parentNode) this.parentNode.removeChild(this);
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
      const rootOf = (n) => {
        let cur = n;
        while (cur.parentNode) cur = cur.parentNode;
        return cur;
      };
      const root = rootOf(this);
      if (root !== rootOf(other)) return 1;
      let posThis = -1;
      let posOther = -1;
      let idx = 0;
      const walk = (n) => {
        if (n === this) posThis = idx;
        if (n === other) posOther = idx;
        idx += 1;
        if (posThis >= 0 && posOther >= 0) return;
        for (const c of n.childNodes || []) {
          walk(c);
          if (posThis >= 0 && posOther >= 0) return;
        }
      };
      walk(root);
      return posOther > posThis ? 4 : 2;
    }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    }
    emit(type, ev = {}) {
      for (const fn of this.listeners.get(type) || []) fn(ev);
    }
    querySelectorAll(selector) {
      const out = [];
      const walk = (node) => {
        for (const child of node.childNodes) {
          if (child.nodeType === 1) {
            if (matchesSimpleSelector(child, selector)) out.push(child);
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
        if (matchesSimpleSelector(cur, selector)) return cur;
      }
      return null;
    }
    getBoundingClientRect() {
      return this._rect || { left: 0, top: 0, width: 100, height: 100 };
    }
    focus() {}
  }

  const doc = {
    createElement: (tag) => new TableNode(1, tag.toUpperCase()),
    createElementNS: (ns, tag) => new TableNode(1, tag, null, ns),
    createTextNode: (text) => new TableNode(3, null, String(text)),
    createDocumentFragment: () => new TableNode(11),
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

  return { TableNode, doc, parseHtmlToNode };
}

function createTableCommentsEnv(html = '', { fetchImpl } = {}) {
  const vm = require('node:vm');
  const tableSrc = fs.readFileSync(path.join(__dirname, '..', '..', '..', 'web', 'table.js'), 'utf8');
  const commentsSrc = fs.readFileSync(path.join(__dirname, '..', '..', '..', 'web', 'comments.js'), 'utf8');
  const drawRenderSrc = fs.readFileSync(path.join(__dirname, '..', '..', '..', 'web', 'draw-render.js'), 'utf8');
  const drawSrc = fs.readFileSync(path.join(__dirname, '..', '..', '..', 'web', 'draw.js'), 'utf8');
  const { TableNode, doc, parseHtmlToNode } = createTableDom();

  const byId = new Map();
  const getEl = (id) => {
    if (!byId.has(id)) {
      const el = new TableNode(1, 'DIV');
      el.id = id;
      byId.set(id, el);
    }
    return byId.get(id);
  };
  const body = getEl('body-content');
  body._rect = { left: 0, top: 0, width: 800, height: 600 };
  const formEl = getEl('comment-form');
  const submitBtn = new TableNode(1, 'BUTTON');
  formEl.appendChild(submitBtn);
  const sheet = getEl('comment-sheet');
  sheet.open = false;
  sheet.showModal = function () { this.open = true; };
  sheet.close = function () { this.open = false; if (this.onclose) this.onclose(); };
  sheet._rect = { left: 100, top: 100, right: 500, bottom: 400 };

  const registry = new Map();
  class HighlightMock {
    constructor(...ranges) {
      this.ranges = ranges;
    }
  }
  const css = { highlights: registry };

  const rangeText = (root, startNode, startOff, endNode, endOff) => {
    if (startNode === endNode && startNode.nodeType === 3) {
      return (startNode.nodeValue || '').slice(startOff, endOff);
    }
    const all = [];
    const walk = (n) => {
      if (n.nodeType === 3) all.push(n);
      for (const c of n.childNodes || []) walk(c);
    };
    walk(root);
    const startBoundary = startNode.nodeType === 3 ? startNode : (startNode.childNodes[startOff] || startNode);
    const endBoundary = endNode.nodeType === 3 ? endNode : (endNode.childNodes[endOff - 1] || endNode);
    let collecting = false;
    let out = '';
    for (const tn of all) {
      if (tn === startBoundary || (startNode.nodeType === 1 && startNode.contains(tn))) {
        collecting = true;
      }
      if (collecting) {
        const s = tn === startNode ? startOff : 0;
        const e = tn === endNode ? endOff : tn.length;
        out += (tn.nodeValue || '').slice(s, e);
      }
      if (tn === endBoundary) break;
    }
    return out;
  };

  let activeSelection = null;
  const selectionMock = {
    get rangeCount() { return activeSelection ? 1 : 0; },
    get isCollapsed() { return !activeSelection || activeSelection.isCollapsed; },
    getRangeAt() { return activeSelection.range; },
    removeAllRanges() { activeSelection = null; },
    toString() { return activeSelection ? activeSelection.text : ''; },
  };

  const docListeners = new Map();
  const winListeners = new Map();
  const documentMock = {
    readyState: 'complete',
    getElementById: getEl,
    addEventListener(type, fn) {
      docListeners.set(type, [...(docListeners.get(type) || []), fn]);
    },
    createElement: doc.createElement,
    createElementNS: doc.createElementNS,
    createTextNode: doc.createTextNode,
    createDocumentFragment: doc.createDocumentFragment,
    createRange: () => ({
      startNode: null,
      startOffset: 0,
      endNode: null,
      endOffset: 0,
      setStart(node, off) { this.startNode = node; this.startOffset = off; },
      setEnd(node, off) { this.endNode = node; this.endOffset = off; },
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

  const windowMock = {
    scrollX: 0,
    scrollY: 0,
    scrollTo() {},
    CSS: css,
    Highlight: HighlightMock,
    getSelection: () => selectionMock,
    addEventListener(type, fn) {
      winListeners.set(type, [...(winListeners.get(type) || []), fn]);
    },
    dispatchEvent() { return true; },
  };

  const postedComments = [];
  const defaultFetch = async (url, init) => {
    if (url === '/api/comment' && init && init.body) {
      postedComments.push(JSON.parse(init.body));
    }
    return { ok: true };
  };

  const sandbox = {
    window: windowMock,
    document: documentMock,
    NodeFilter: { SHOW_TEXT: 4, SHOW_ELEMENT: 1 },
    CSS: css,
    Highlight: HighlightMock,
    Event: class Event { constructor(type) { this.type = type; } },
    console,
    fetch: fetchImpl || defaultFetch,
    setTimeout,
    queueMicrotask,
  };
  vm.createContext(sandbox);
  vm.runInContext(tableSrc, sandbox);
  vm.runInContext(commentsSrc, sandbox);
  vm.runInContext(drawRenderSrc, sandbox);
  vm.runInContext(drawSrc, sandbox);

  if (html) parseHtmlToNode(html, body, doc);

  const fireSelectionChange = () => {
    for (const fn of docListeners.get('selectionchange') || []) fn();
  };

  const measureSelection = async (startNode, startOff, endNode, endOff) => {
    const text = rangeText(body, startNode, startOff, endNode, endOff);
    activeSelection = {
      isCollapsed: false,
      text,
      range: {
        commonAncestorContainer: body,
        startContainer: startNode,
        startOffset: startOff,
        endContainer: endNode,
        endOffset: endOff,
        toString: () => text,
      },
    };
    fireSelectionChange();
    const detailBtn = getEl('comment-detail');
    assert.equal(detailBtn.hidden, false, 'selection should enable comment-detail button');
    detailBtn.onclick();
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));
    activeSelection = null;
    const posted = postedComments[postedComments.length - 1];
    return { start: posted.start, end: posted.end, quote: posted.quote };
  };

  return {
    tableApi: windowMock.rikaitoTable,
    commentsApi: windowMock.rikaitoComments,
    drawApi: windowMock.rikaitoDraw,
    window: windowMock,
    body,
    doc,
    getEl,
    sheet,
    registry,
    postedComments,
    parseHtmlToNode: (markup, target = body) => parseHtmlToNode(markup, target, doc),
    setSelectionCollapsed: (collapsed) => {
      activeSelection = collapsed ? null : { isCollapsed: false, text: 'x', range: null };
    },
    measureSelection,
    bodyDrawLayer: () => body.children.find((c) => c.classList.contains('draw-layer')),
    textNodesWith: (needle) => {
      const found = [];
      const walk = (n) => {
        if (n.nodeType === 3 && n.nodeValue === needle) found.push(n);
        for (const c of n.childNodes || []) walk(c);
      };
      walk(body);
      return found;
    },
  };
}

module.exports = { createTableDom, createTableCommentsEnv };
