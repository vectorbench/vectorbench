// The browser's zip reader (src/unzip.js), against zips made by the `zip` tool.

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { ZipError, unzip } from '../src/unzip.js';

test('reads deflated and stored members, and leaves folders out', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'vb-unzip-'));
  try {
    mkdirSync(join(dir, 'drawings'));
    const big = `<svg xmlns="http://www.w3.org/2000/svg">${'<circle r="1"/>'.repeat(500)}</svg>`;
    writeFileSync(join(dir, 'drawings', 'fox.svg'), big);
    writeFileSync(join(dir, 'drawings', 'café.svg'), '<svg/>');
    execFileSync('zip', ['-qr', 'a.zip', 'drawings'], { cwd: dir });
    execFileSync('zip', ['-qr0', 'stored.zip', 'drawings'], { cwd: dir });
    for (const name of ['a.zip', 'stored.zip']) {
      const bytes = readFileSync(join(dir, name));
      const files = await unzip(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
      assert.deepEqual(files.map((f) => f.name).sort(), ['drawings/café.svg', 'drawings/fox.svg']);
      const fox = files.find((f) => f.name.endsWith('fox.svg'));
      assert.equal(fox.size, big.length);
      assert.equal(await fox.text(), big);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('something that is not a zip is refused', async () => {
  await assert.rejects(unzip(new TextEncoder().encode('<svg/>'.repeat(10)).buffer), ZipError);
});
