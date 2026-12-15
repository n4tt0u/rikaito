'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createTableDom } = require('./tables');

function createTabsDom() {
  const { TableNode, parseHtmlToNode } = createTableDom();

  const matchSelectorPart = (el, part) => {
    if (!el || el.nodeType !== 1) return false;
    let rest = part.trim();
    if (!rest) return false;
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
    if (tagPart && (el.tagName || '').toLowerCase() !== tagPart.toLowerCase()) return false;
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

  class TabsNode extends TableNode {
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
  }

  const doc = {
    createElement: (tag) => new TabsNode(1, tag.toUpperCase()),
    createElementNS: (ns, tag) => new TabsNode(1, tag, null, ns),
    createTextNode: (text) => new TabsNode(3, null, String(text)),
    createDocumentFragment: () => new TabsNode(11),
  };

  return { TabsNode, doc, parseHtmlToNode };
}

function createTabsWorkspaceEnv(html = '', { fetchImpl } = {}) {
  const vm = require('node:vm');
  const tabsSrc = fs.readFileSync(path.join(__dirname, '..', '..', '..', 'web', 'tabs.js'), 'utf8');
  const stepsSrc = fs.readFileSync(path.join(__dirname, '..', '..', '..', 'web', 'steps.js'), 'utf8');
  const commentsSrc = fs.readFileSync(path.join(__dirname, '..', '..', '..', 'web', 'comments.js'), 'utf8');
  const drawRenderSrc = fs.readFileSync(path.join(__dirname, '..', '..', '..', 'web', 'draw-render.js'), 'utf8');
  const drawSrc = fs.readFileSync(path.join(__dirname, '..', '..', '..', 'web', 'draw.js'), 'utf8');
  const { TabsNode, doc, parseHtmlToNode } = createTabsDom();

  const byId = new Map();
  const getEl = (id) => {
    if (!byId.has(id)) {
      const el = new TabsNode(1, 'DIV');
      el.id = id;
      byId.set(id, el);
    }
    return byId.get(id);
  };

  const docBody = new TabsNode(1, 'BODY');
  const body = getEl('body-content');
  body._rect = { left: 0, top: 0, width: 800, height: 600 };

  const formEl = getEl('comment-form');
  formEl.appendChild(new TabsNode(1, 'BUTTON'));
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
  const dispatchedEvents = [];

  const documentMock = {
    readyState: 'complete',
    body: docBody,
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
    scrollX: 0,
    scrollY: 0,
    scrollTo() {},
    CSS: css,
    Highlight: HighlightMock,
    Event: EventMock,
    CustomEvent: CustomEventMock,
    getSelection: () => selectionMock,
    addEventListener(type, fn) {
      winListeners.set(type, [...(winListeners.get(type) || []), fn]);
    },
    dispatchEvent(ev) {
      dispatchedEvents.push(ev);
      for (const fn of winListeners.get(ev.type) || []) fn(ev);
      return true;
    },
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
    Event: EventMock,
    CustomEvent: CustomEventMock,
    console,
    fetch: fetchImpl || defaultFetch,
    setTimeout,
    queueMicrotask,
  };
  vm.createContext(sandbox);
  vm.runInContext(tabsSrc, sandbox);
  vm.runInContext(stepsSrc, sandbox);
  vm.runInContext(commentsSrc, sandbox);
  vm.runInContext(drawRenderSrc, sandbox);
  vm.runInContext(drawSrc, sandbox);

  if (html) parseHtmlToNode(html, body, doc);

  const fireSelectionChange = () => {
    for (const fn of docListeners.get('selectionchange') || []) fn();
  };

  const setRangeSelection = (startNode, startOff, endNode, endOff) => {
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
  };

  const measureSelection = async (startNode, startOff, endNode, endOff) => {
    setRangeSelection(startNode, startOff, endNode, endOff);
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
    tabsApi: windowMock.rikaitoTabs,
    stepsApi: windowMock.rikaitoSteps,
    commentsApi: windowMock.rikaitoComments,
    drawApi: windowMock.rikaitoDraw,
    window: windowMock,
    body,
    docBody,
    doc,
    getEl,
    sheet,
    registry,
    postedComments,
    dispatchedEvents,
    CustomEventMock,
    EventMock,
    parseHtmlToNode: (markup, target = body) => parseHtmlToNode(markup, target, doc),
    setRangeSelection,
    clearSelection: () => { activeSelection = null; fireSelectionChange(); },
    measureSelection,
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

module.exports = { createTabsDom, createTabsWorkspaceEnv };
