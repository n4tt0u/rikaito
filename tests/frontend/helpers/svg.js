'use strict';

function mockSvgDoc() {
  const make = (tag) => ({
    tagName: tag, attrs: {}, children: [], textContent: '',
    setAttribute(name, value) { this.attrs[name] = String(value); },
    appendChild(child) { this.children.push(child); return child; },
  });
  return { createElementNS: (ns, tag) => make(tag), createElement: (tag) => make(tag) };
}

function collectByTag(node, tag, out = []) {
  if (node.tagName === tag) out.push(node);
  for (const child of node.children || []) collectByTag(child, tag, out);
  return out;
}

module.exports = { mockSvgDoc, collectByTag };
