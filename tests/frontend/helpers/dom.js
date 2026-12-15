'use strict';

// Minimal DOM mock sufficient to exercise createApp and sanitizeNodeInto without external deps
class MockClassList {
  constructor(initial = []) {
    this.set = new Set(initial);
  }
  add(...names) {
    names.forEach((n) => this.set.add(n));
  }
  remove(...names) {
    names.forEach((n) => this.set.delete(n));
  }
  contains(name) {
    return this.set.has(name);
  }
  toggle(name, force) {
    if (force === undefined) {
      if (this.set.has(name)) this.set.delete(name);
      else this.set.add(name);
    } else if (force) {
      this.set.add(name);
    } else {
      this.set.delete(name);
    }
  }
}

class MockNode {
  constructor(nodeType, tagName = null, nodeValue = null, namespace = null) {
    this.nodeType = nodeType;
    this.tagName = tagName;
    this.nodeValue = nodeValue;
    this.namespaceURI = namespace;
    this.childNodes = [];
    this.attributes = [];
    this.dataset = {};
    this.classList = new MockClassList();
    this.disabled = false;
    this.value = '';
    this.id = '';
    this.type = '';
    this.rows = 0;
    this.autocomplete = '';
    this.style = {};
    this.scrollHeight = 0;
    this.blurred = false;
    this.listeners = new Map();
  }
  focus() {
    this.focused = true;
  }
  blur() {
    this.blurred = true;
  }
  emit(type, event = {}) {
    const fns = this.listeners.get(type) || [];
    fns.forEach((fn) => fn(event));
  }
  dispatchEvent(event) {
    this.emit(event.type, event);
  }
  set className(val) {
    this.classList = new MockClassList(String(val).split(/\s+/).filter(Boolean));
  }
  get className() {
    return Array.from(this.classList.set).join(' ');
  }
  set textContent(val) {
    this.childNodes = [];
    if (val !== '' && val !== null && val !== undefined) {
      this.childNodes.push(new MockNode(3, null, String(val)));
    }
  }
  get textContent() {
    if (this.nodeType === 3) return this.nodeValue || '';
    return this.childNodes.map((c) => c.textContent).join('');
  }
  appendChild(child) {
    if (child.nodeType === 11) {
      this.childNodes.push(...child.childNodes);
      child.childNodes = [];
      return child;
    }
    this.childNodes.push(child);
    return child;
  }
  setAttribute(name, value) {
    const existing = this.attributes.find((a) => a.name === name);
    if (existing) existing.value = String(value);
    else this.attributes.push({ name, value: String(value) });
  }
  getAttribute(name) {
    const found = this.attributes.find((a) => a.name === name);
    return found ? found.value : null;
  }
  hasAttribute(name) {
    return this.attributes.some((a) => a.name === name);
  }
  removeAttribute(name) {
    this.attributes = this.attributes.filter((a) => a.name !== name);
  }
  addEventListener(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push(fn);
  }
  querySelector(selector) {
    return this.querySelectorAll(selector)[0] || null;
  }
  querySelectorAll(selector) {
    const cls = selector.startsWith('.') ? selector.slice(1) : null;
    const out = [];
    const walk = (node) => {
      for (const child of node.childNodes) {
        if (child.nodeType === 1) {
          if (cls && child.classList.contains(cls)) out.push(child);
          walk(child);
        }
      }
    };
    walk(this);
    return out;
  }
}

function createMockEnv(fetchImpl, storageMap = new Map(), options = {}) {
  const byId = new Map();
  const register = (id, tag = 'div', classes = []) => {
    const el = new MockNode(1, tag.toUpperCase());
    el.id = id;
    el.classList = new MockClassList(classes);
    byId.set(id, el);
    return el;
  };

  register('screen-title', 'h1');
  const pageDrawBtn = register('page-draw-btn', 'button', ['page-draw-btn', 'hidden']);
  pageDrawBtn.disabled = true;
  register('theme-toggle-btn', 'button');
  register('export-btn', 'button', ['hidden']);
  register('close-session-btn', 'button');
  const statusBadge = register('status-badge', 'div');
  const badgeText = new MockNode(1, 'SPAN');
  badgeText.className = 'badge-text';
  statusBadge.appendChild(badgeText);

  const connStatus = register('connection-status', 'div');
  const statusText = new MockNode(1, 'SPAN');
  statusText.className = 'status-text';
  connStatus.appendChild(statusText);

  register('ai-progress', 'div', ['hidden']);
  register('idle-banner', 'div', ['hidden']);
  register('closed-banner', 'div', ['hidden']);
  register('body-section', 'section', ['hidden']);
  register('body-content', 'div');
  register('previous-drafts');
  for (const id of ['answer-actions', 'keep-image-row', 'correct-form', 'corrections']) register(id);
  register('keep-image', 'input');
  register('withdraw', 'button');
  register('correct', 'button');
  register('correction', 'textarea');
  register('response-form', 'form', ['hidden']);
  register('questions-container', 'div');
  register('note-card', 'section');
  register('image-preview', 'img');
  register('image-remove', 'button');
  register('image-undo', 'button');
  register('image-overlay', 'canvas');
  register('image-editor', 'div');
  register('image-hint', 'span');
  register('note-input', 'textarea');
  register('error-message', 'div', ['hidden']);
  register('error-text', 'p');
  register('dismiss-error-btn', 'button');
  register('submit-actions');
  register('submit-btn', 'button');
  register('submit-btn-text', 'span');
  register('submit-spinner', 'span', ['hidden']);
  const shortcutMod = register('submit-shortcut-mod', 'kbd');
  shortcutMod.textContent = 'Ctrl';

  const documentElement = new MockNode(1, 'HTML');

  const doc = {
    title: 'rikaito',
    documentElement,
    getElementById: (id) => byId.get(id) || null,
    createElement: (tag) => new MockNode(1, tag.toUpperCase()),
    createElementNS: (ns, tag) => new MockNode(1, tag, null, ns),
    createTextNode: (text) => new MockNode(3, null, String(text)),
    createDocumentFragment: () => new MockNode(11),
  };

  const winListeners = new Map();
  const storage = {
    getItem: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
    setItem: (k, v) => storageMap.set(k, String(v)),
  };
  const win = {
    localStorage: storage,
    scrollTo: () => {},
    addEventListener: (type, fn) => {
      if (!winListeners.has(type)) winListeners.set(type, []);
      winListeners.get(type).push(fn);
    },
    emit: (type, event = {}) => {
      const fns = winListeners.get(type) || [];
      fns.forEach((fn) => fn(event));
    },
  };

  const beacons = [];
  const nav =
    options.navigator !== undefined
      ? options.navigator
      : {
          sendBeacon: (url, data) => {
            beacons.push({ url, data });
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
      const fns = this.listeners.get(type) || [];
      fns.forEach((fn) => fn({ data: JSON.stringify(payload) }));
    }
    close() {
      this.closed = true;
    }
  }

  return {
    env: {
      document: doc,
      window: win,
      navigator: nav,
      fetch: fetchImpl,
      EventSource: MockEventSource,
      storage,
    },
    byId,
    documentElement,
    storageMap,
    beacons,
    emitWindow: (type, event) => win.emit(type, event),
    getEventSource: () => lastEventSource,
  };
}

function createKeyEvent(overrides = {}) {
  const event = {
    key: 'Enter',
    shiftKey: false,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    isComposing: false,
    keyCode: 13,
    defaultPrevented: false,
    preventDefault() {
      this.defaultPrevented = true;
    },
    ...overrides,
  };
  return event;
}

function tabStore() {
  const values = new Map();
  return {
    getItem: k => values.get(k) ?? null,
    setItem: (k, v) => values.set(k, v),
    removeItem: k => values.delete(k),
  };
}

const flushComments = async () => {
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));
};

module.exports = { MockNode, createMockEnv, createKeyEvent, tabStore, flushComments };
