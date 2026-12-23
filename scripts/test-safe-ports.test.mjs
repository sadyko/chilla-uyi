// Tests for the TEST_SAFE_PORTS_V1 preload. Importing it here is idempotent
// when the suite already preloaded it.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { once } from 'node:events';
import './test-safe-ports.mjs';

// WHATWG fetch "bad ports" list.
const BAD = new Set([1, 7, 9, 11, 13, 15, 17, 19, 20, 21, 22, 23, 25, 37, 42, 43, 53, 69, 77, 79, 87, 95, 101, 102, 103, 104, 109, 110, 111, 113, 115, 117, 119, 123, 135, 137, 139, 143, 161, 179, 389, 427, 465, 512, 513, 514, 515, 526, 530, 531, 532, 540, 548, 554, 556, 563, 587, 601, 636, 989, 990, 993, 995, 1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669, 6679, 6697, 10080]);

const handler = (req, res) => res.end('ok');
const closeIt = (s) => new Promise((r) => s.close(r));

test('ephemeral listen forms never land on a blocked port, callbacks fire once', async () => {
  const forms = [
    (s, cb) => s.listen(0, cb),
    (s, cb) => s.listen(0, '127.0.0.1', cb),
    (s, cb) => s.listen('0', '127.0.0.1', cb),
    (s, cb) => s.listen({ port: 0, host: '127.0.0.1' }, cb),
    (s, cb) => s.listen({ host: '127.0.0.1' }, cb),
    (s, cb) => s.listen(cb),
  ];
  for (let i = 0; i < 40; i++) {
    const server = http.createServer(handler);
    let calls = 0;
    await new Promise((resolve) => forms[i % forms.length](server, () => { calls++; resolve(); }));
    const { port } = server.address();
    assert.ok(!BAD.has(port), `blocked port ${port}`);
    assert.ok(port >= 20000 && port <= 47199, `unexpected port ${port}`);
    await new Promise((r) => setImmediate(r));
    assert.equal(calls, 1);
    await closeIt(server);
  }
});

test('once(server, "listening") works and fetch reaches the server', async () => {
  const server = http.createServer(handler);
  const p = once(server, 'listening');
  server.listen(0, '127.0.0.1');
  await p;
  const res = await fetch(`http://127.0.0.1:${server.address().port}/`);
  assert.equal(await res.text(), 'ok');
  await closeIt(server);
});

test('EADDRINUSE on an explicitly requested busy port still errors', async () => {
  const a = http.createServer(handler);
  await new Promise((r) => a.listen(0, '127.0.0.1', r));
  const busy = a.address().port;
  const b = http.createServer(handler);
  const err = await new Promise((resolve) => {
    b.once('error', resolve);
    b.listen(busy, '127.0.0.1');
  });
  assert.equal(err.code, 'EADDRINUSE');
  await closeIt(a);
});

test('random pick colliding with a busy port is retried invisibly', async () => {
  // Occupy many ports, then listen(0) repeatedly: no error may surface.
  const blockers = [];
  for (let i = 0; i < 20; i++) {
    const s = net.createServer();
    await new Promise((r) => s.listen(0, '127.0.0.1', r));
    blockers.push(s);
  }
  const s = http.createServer(handler);
  s.on('error', (e) => assert.fail(`error leaked: ${e.message}`));
  await new Promise((r) => s.listen(0, '127.0.0.1', r));
  await closeIt(s);
  await Promise.all(blockers.map(closeIt));
});

test('pipe/path listen is untouched', async () => {
  const path = process.platform === 'win32'
    ? `\\\\.\\pipe\\tsp-${process.pid}-${Date.now()}`
    : `${process.env.TMPDIR || '/tmp'}/tsp-${process.pid}.sock`;
  const s = net.createServer();
  await new Promise((r) => s.listen(path, r));
  assert.equal(s.address(), path);
  await closeIt(s);
});
