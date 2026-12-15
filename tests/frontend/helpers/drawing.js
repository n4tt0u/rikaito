'use strict';

const fs = require('node:fs');
const path = require('node:path');

function createDrawApi() {
  const vm = require('node:vm');
  const renderSrc = fs.readFileSync(path.join(__dirname, '..', '..', '..', 'web', 'draw-render.js'), 'utf8');
  const src = fs.readFileSync(path.join(__dirname, '..', '..', '..', 'web', 'draw.js'), 'utf8');
  const windowMock = {};
  const documentMock = {
    readyState: 'complete',
    getElementById: () => null,
    addEventListener() {},
    createElement: () => { throw new Error('not used by pure helpers'); },
    createElementNS: () => { throw new Error('not used by pure helpers'); },
  };
  const sandbox = { window: windowMock, document: documentMock, console };
  vm.createContext(sandbox);
  vm.runInContext(renderSrc, sandbox);
  vm.runInContext(src, sandbox);
  return windowMock.rikaitoDraw;
}

module.exports = { createDrawApi };
