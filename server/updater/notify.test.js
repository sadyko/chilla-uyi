import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { notify } from './notify.js';
import { listenOnTestPort } from './testkit.js';

const cfg = { telegram: { token: '123:abc', chatId: '42' } };

test('notify posts the text to the owner chat through the bot API', async () => {
  const calls = [];
  const fetchImpl = async (url, init) => { calls.push({ url, body: JSON.parse(init.body) }); return { ok: true }; };
  assert.equal(await notify(cfg, 'hello', { fetchImpl }), true);
  assert.equal(calls[0].url, 'https://api.telegram.org/bot123:abc/sendMessage');
  assert.equal(calls[0].body.chat_id, '42');
  assert.equal(calls[0].body.text, 'hello');
});

test('without a telegram config nothing is sent', async () => {
  const fetchImpl = async () => { throw new Error('must not be called'); };
  assert.equal(await notify({ telegram: null }, 'x', { fetchImpl }), false);
});

test('notify never throws', async () => {
  assert.equal(await notify(cfg, 'x', { fetchImpl: async () => { throw new Error('offline'); } }), false);
  assert.equal(await notify(cfg, 'x', { fetchImpl: async () => ({ ok: false }) }), false);
});

test('a failed send reports only the HTTP status, never the token', async () => {
  const reasons = [];
  for (const status of [401, 403, 429]) {
    assert.equal(await notify(cfg, 'x', { fetchImpl: async () => ({ ok: false, status }), onFail: (r) => reasons.push(r) }), false);
  }
  assert.deepEqual(reasons, ['http 401', 'http 403', 'http 429']);
  await notify(cfg, 'x', { fetchImpl: async () => { throw new Error('connect to https://api.telegram.org/bot123:abc/sendMessage'); }, onFail: (r) => reasons.push(r) });
  assert.equal(reasons[3], 'network');
  assert.ok(!reasons.join(' ').includes('123:abc'));
});

test('a hung fetch gives up within timeoutMs', async () => {
  const fetchImpl = (url, init) => new Promise((_, reject) => {
    init.signal.addEventListener('abort', () => reject(new Error('aborted')));
  });
  const t0 = Date.now();
  assert.equal(await notify(cfg, 'x', { fetchImpl, timeoutMs: 100 }), false);
  assert.ok(Date.now() - t0 < 3000);
});

test('text is capped at 3500 characters without cutting an emoji', async () => {
  let body;
  const fetchImpl = async (u, init) => { body = JSON.parse(init.body); return { ok: true }; };
  await notify(cfg, '\u{1F600}'.repeat(4000), { fetchImpl });
  assert.equal(Array.from(body.text).length, 3500);
  assert.ok(!/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(body.text), 'no lone surrogate');
});

test('no parse_mode is sent', async () => {
  let body;
  await notify(cfg, '<b>x</b>', { fetchImpl: async (u, init) => { body = JSON.parse(init.body); return { ok: true }; } });
  assert.equal('parse_mode' in body, false);
});

test('the reply body is never left open: cancelled, so no socket keeps an update-cli process alive', async () => {
  let cancelled = 0;
  const reply = (ok) => ({ ok, status: ok ? 200 : 500, body: { cancel: async () => { cancelled += 1; } } });
  assert.equal(await notify(cfg, 'x', { fetchImpl: async () => reply(true) }), true);
  assert.equal(await notify(cfg, 'x', { fetchImpl: async () => reply(false) }), false);
  assert.equal(cancelled, 2);
  const throwing = { ok: true, body: { cancel: () => { throw new TypeError('locked'); } } };
  assert.equal(await notify(cfg, 'x', { fetchImpl: async () => throwing }), true, 'a body that cannot be cancelled changes nothing');
  assert.equal(await notify(cfg, 'x', { fetchImpl: async () => ({ ok: true, body: { cancel: () => Promise.reject(new Error('x')) } }) }), true);

  // a real reply whose body never ends (a broken proxy): the connection is closed at once
  let closedAt = null;
  const srv = http.createServer((req, res) => {
    req.resume();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.write('{"ok":true');   // ... and never ends
    req.socket.on('close', () => { closedAt = Date.now(); });
  });
  const port = await listenOnTestPort(srv);
  try {
    const t0 = Date.now();
    assert.equal(await notify(cfg, 'hi', { apiBase: `http://127.0.0.1:${port}`, timeoutMs: 10000 }), true);
    for (let i = 0; i < 40 && closedAt === null; i++) await new Promise((r) => setTimeout(r, 50));
    assert.ok(closedAt !== null && closedAt - t0 < 2000, 'closed long before the 10 s timeout');
  } finally {
    srv.closeAllConnections();
    await new Promise((r) => srv.close(r));
  }
});
