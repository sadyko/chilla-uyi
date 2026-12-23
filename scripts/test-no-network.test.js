// TEST_NO_NETWORK_V1 — сторож из test-safe-ports.mjs: чужие хосты отклоняются,
// loopback идёт в настоящий fetch.
import test from 'node:test';
import assert from 'node:assert/strict';

test('fetch к внешнему сайту отклоняется сторожем', async () => {
  await assert.rejects(fetch('https://ofb.uz/'), /test tried to reach the network: ofb\.uz/);
  await assert.rejects(fetch(new URL('https://example.com/x')), /example\.com/);
});

test('fetch на loopback доходит до настоящего fetch (ошибка соединения, не сторожа)', async () => {
  for (const url of ['http://127.0.0.1:1/', 'http://localhost:1/', 'http://[::1]:1/']) {
    await assert.rejects(fetch(url), (e) => !/test tried to reach the network/.test(String(e && e.message)));
  }
});
