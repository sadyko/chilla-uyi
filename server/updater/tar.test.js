import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tmpDir } from './testkit.js';
import { packFiles, unpack, tarCommand } from './tar.js';

test('on Windows the System32 tar is used, never whichever tar PATH finds', { skip: process.platform !== 'win32' }, () => {
  assert.match(tarCommand().exe, /System32[\\/]tar\.exe$/i);
});

test('packFiles + unpack round-trip exactly the listed files', () => {
  const src = tmpDir();
  fs.mkdirSync(path.join(src, 'server'));
  fs.writeFileSync(path.join(src, 'server', 'index.js'), 'x');
  fs.writeFileSync(path.join(src, 'secret.txt'), 'must not ship');
  const out = tmpDir();
  const list = path.join(out, 'list.txt');
  fs.writeFileSync(list, 'server/index.js\n');
  const tarPath = path.join(out, 'b.tar.gz');
  packFiles({ cwd: src, listFile: list, outFile: tarPath });
  const dest = path.join(tmpDir(), 'v');
  unpack({ tarPath, destDir: dest });
  assert.equal(fs.readFileSync(path.join(dest, 'server', 'index.js'), 'utf8'), 'x');
  assert.equal(fs.existsSync(path.join(dest, 'secret.txt')), false);
});

import zlib from 'node:zlib';
import { unpackAsync } from './tar.js';

function tarEntry(name, content) {
  const h = Buffer.alloc(512);
  h.write(name, 0);
  h.write('0000644\0', 100); h.write('0000000\0', 108); h.write('0000000\0', 116);
  h.write(content.length.toString(8).padStart(11, '0') + '\0', 124);
  h.write('00000000000\0', 136);
  h.write('        ', 148);
  h.write('0', 156);
  h.write('ustar\0' + '00', 257);
  let sum = 0; for (const b of h) sum += b;
  h.write(sum.toString(8).padStart(6, '0') + '\0 ', 148);
  const body = Buffer.alloc(Math.ceil(content.length / 512) * 512);
  Buffer.from(content).copy(body);
  return Buffer.concat([h, body]);
}

test('a ../ entry never writes outside the target', () => {
  const base = tmpDir();
  const dest = path.join(base, 'dest');
  const tarPath = path.join(base, 'evil.tar.gz');
  fs.writeFileSync(tarPath, zlib.gzipSync(Buffer.concat([tarEntry('ok.txt', 'ok'), tarEntry('../escaped.txt', 'bad'), Buffer.alloc(1024)])));
  try { unpack({ tarPath, destDir: dest }); } catch { /* refusing is fine too */ }
  assert.equal(fs.existsSync(path.join(base, 'escaped.txt')), false);
});

test('a truncated .tar.gz throws', async () => {
  const base = tmpDir();
  const full = zlib.gzipSync(Buffer.concat([tarEntry('a.txt', 'x'.repeat(5000)), Buffer.alloc(1024)]));
  const tarPath = path.join(base, 'cut.tar.gz');
  fs.writeFileSync(tarPath, full.subarray(0, Math.floor(full.length / 2)));
  assert.throws(() => unpack({ tarPath, destDir: path.join(base, 'd1') }));
  await assert.rejects(unpackAsync(tarPath, path.join(base, 'd2')));
});

test('unpackAsync extracts like unpack', async () => {
  const base = tmpDir();
  const tarPath = path.join(base, 'a.tar.gz');
  fs.writeFileSync(tarPath, zlib.gzipSync(Buffer.concat([tarEntry('a.txt', 'hi'), Buffer.alloc(1024)])));
  await unpackAsync(tarPath, path.join(base, 'd'));
  assert.equal(fs.readFileSync(path.join(base, 'd', 'a.txt'), 'utf8'), 'hi');
});
