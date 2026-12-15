'use strict';

// Reconstruct or verify the vendored UMD from the pinned npm input without executing it.
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const patch = require('./patch.json');
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

function check(bytes, expected, label) {
  if (bytes.length !== expected.bytes || sha256(bytes) !== expected.sha256) {
    throw new Error(label + ': unexpected size or SHA-256');
  }
}

function apply(input) {
  check(input, patch.upstream, 'npm UMD');
  const chunks = [];
  let cursor = 0;
  for (const edit of patch.edits) {
    const end = edit.offset + edit.remove.bytes;
    if (!Number.isSafeInteger(edit.offset) || edit.offset < cursor ||
        !Number.isSafeInteger(end) || end > input.length || end <= edit.offset) {
      throw new Error('bad edit range');
    }
    check(input.subarray(edit.offset, end), edit.remove, 'original range');
    chunks.push(input.subarray(cursor, edit.offset));
    if (edit.insert) {
      const source = fs.readFileSync(path.join(__dirname, 'decoder.js'));
      check(source, edit.insert, 'local decoder');
      chunks.push(source);
    }
    cursor = end;
  }
  chunks.push(input.subarray(cursor));
  const output = Buffer.concat(chunks);
  check(output, patch.derived, 'derived UMD');
  return output;
}

if (require.main === module) {
  const [mode, original, destination] = process.argv.slice(2);
  if (!['--check', '--create'].includes(mode) || process.argv.length !== 5) {
    throw new Error('Usage: node apply.cjs --check|--create UPSTREAM_UMD DERIVED_UMD');
  }
  const output = apply(fs.readFileSync(original));
  if (mode === '--create') fs.writeFileSync(destination, output, { flag: 'wx' });
  if (!output.equals(fs.readFileSync(destination))) throw new Error('output differs');
  console.log('Verified derived UMD SHA-256: ' + sha256(output));
}
