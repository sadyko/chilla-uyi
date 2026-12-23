import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { PUBLIC_KEY_FILE, releasePublicKey } from './release-key.js';

test('the committed release public key is an Ed25519 key', () => {
  assert.ok(fs.existsSync(PUBLIC_KEY_FILE), 'run `node scripts/release-keygen.mjs` once and commit the .pem');
  const k = releasePublicKey();
  assert.ok(k);
  assert.equal(k.asymmetricKeyType, 'ed25519');
});
