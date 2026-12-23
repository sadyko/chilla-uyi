import test from 'node:test';
import assert from 'node:assert/strict';
import { canonical } from './canonical.js';

test('canonical sorts keys at every depth and drops undefined', () => {
  assert.equal(canonical({ b: 1, a: [1, { d: 2, c: 3 }], u: undefined }), '{"a":[1,{"c":3,"d":2}],"b":1}');
});

test('canonical gives the same text for the same data in any key order', () => {
  assert.equal(canonical({ x: 1, y: 'é' }), canonical({ y: 'é', x: 1 }));
});

// If this test fails, you changed the signed format - every installed clinic will refuse updates. Revert.
test('canonical golden bytes (frozen format)', () => {
  const p = {
    v: 1, version: '1.3.0', min_from: '1.0.0', kind: 'chilla-release', size: 10,
    sha256: 'a'.repeat(64), created_at: '2026-12-21T00:00:00Z',
    notes: 'caf\u00e9 \u{1F600} lone:\uD800',
  };
  assert.equal(canonical(p), "{\"created_at\":\"2026-12-21T00:00:00Z\",\"kind\":\"chilla-release\",\"min_from\":\"1.0.0\",\"notes\":\"café 😀 lone:\\ud800\",\"sha256\":\"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\",\"size\":10,\"v\":1,\"version\":\"1.3.0\"}");
});

test('canonical refuses non-finite numbers and -0', () => {
  for (const bad of [Infinity, -Infinity, NaN, -0]) {
    assert.throws(() => canonical({ a: bad }), TypeError, String(bad));
    assert.throws(() => canonical([bad]), TypeError, String(bad));
  }
  assert.equal(canonical({ a: 0, b: 1.5, c: -2 }), '{"a":0,"b":1.5,"c":-2}');
});
