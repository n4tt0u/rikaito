'use strict';

const fs = require('node:fs');
const path = require('node:path');

// Tests of control styles need both shared declarations and per-control rules.
function declarations(css, selector) {
  return Array.from(css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g))
    .filter(([, list]) => list.split(',').some(item => item.trim() === selector))
    .map(([, , body]) => body)
    .join('\n');
}

function stylesheet(name = 'style.css') {
  return fs.readFileSync(path.join(__dirname, '..', '..', '..', 'web', name), 'utf8');
}

module.exports = { declarations, stylesheet };
