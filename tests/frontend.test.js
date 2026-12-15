'use strict';

const fs = require('node:fs');
const path = require('node:path');

const directory = path.join(__dirname, 'frontend');
for (const file of fs.readdirSync(directory).sort()) {
  if (file.endsWith('.js')) require(path.join(directory, file));
}
