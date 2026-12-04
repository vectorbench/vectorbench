// The zip writer (scripts/zip.mjs), read back by the browser's reader (src/unzip.js),
// which is what /partners opens a partner's zip with.

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { zip, zipFolder } from '../scripts/zip.mjs';
import { unzip } from '../src/unzip.js';

const read = (buffer) => unzip(buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength));

test('what it writes, the site reads back: deflated, stored and non-ASCII names', async () => {
  const big = `<svg xmlns="http://www.w3.org/2000/svg">${'<circle r="1"/>'.repeat(500)}</svg>`;
  const packed = zip([
    { name: 'drawings/fox.svg', data: big },
    { name: 'drawings/café.svg', data: '<svg/>' },
    { name: 'drawings/empty.svg', data: Buffer.alloc(0) },
  ]);
  assert.ok(packed.length < big.length, 'the big one is deflated');
  const files = await read(packed);
  assert.deepEqual(files.map((f) => f.name), ['drawings/fox.svg', 'drawings/café.svg', 'drawings/empty.svg']);
  assert.equal(await files[0].text(), big);
  assert.equal(files[0].size, big.length);
  assert.equal(await files[1].text(), '<svg/>');
  assert.equal(await files[2].text(), '');
});

test('a folder is zipped whole, paths starting at its name, the same bytes every time', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'vb zip-'));
  try {
    mkdirSync(join(dir, 'kit', 'requests'), { recursive: true });
    writeFileSync(join(dir, 'kit', 'requests', 'b.txt'), 'second\n');
    writeFileSync(join(dir, 'kit', 'requests', 'a.txt'), 'first\n');
    writeFileSync(join(dir, 'beside.txt'), 'not in the zip');
    const packed = zipFolder(dir, 'kit');
    assert.deepEqual(packed, zipFolder(dir, 'kit'));
    const files = await read(packed);
    assert.deepEqual(files.map((f) => f.name), ['kit/requests/a.txt', 'kit/requests/b.txt']);
    assert.equal(await files[1].text(), 'second\n');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
