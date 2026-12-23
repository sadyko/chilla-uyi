// .github/workflows/release.yml cannot run here: these keep its safety rules from being
// lost in an edit. Read as text (no YAML parser in the dependencies).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const yml = fs.readFileSync(new URL('../.github/workflows/release.yml', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const job = (name) => {
  const m = yml.match(new RegExp(`\\n  ${name}:\\n([\\s\\S]*?)(?=\\n  [a-z][\\w-]*:\\n|$)`));
  assert.ok(m, `job ${name} not found`);
  return m[1];
};

test('release.yml: actions pinned to a commit, no token left in .git/config, the clinic\'s Node', () => {
  const uses = [...yml.matchAll(/^\s*(?:- )?uses: (.*)$/gm)].map((m) => m[1]);
  assert.ok(uses.length >= 4);
  for (const u of uses) assert.match(u, /^actions\/(checkout|setup-node)@[0-9a-f]{40} # v\d+$/, u);
  const checkouts = yml.split('uses: actions/checkout@').slice(1);
  for (const c of checkouts) assert.match(c.split('\n      - ')[0], /persist-credentials: false/);
  const nodes = [...yml.matchAll(/node-version: (.*)$/gm)].map((m) => m[1]);
  assert.ok(nodes.length >= 2);
  for (const n of nodes) assert.equal(n, "'24.24.0'");
});

test('release.yml: read-only by default; the secret and the write only in the release job', () => {
  assert.match(yml, /\npermissions:\n  contents: read\n/);
  const t = job('test');
  const r = job('release');
  assert.doesNotMatch(t, /secrets\.|environment:|contents: write|github\.token/);
  assert.match(r, /\n    needs: test\n/);
  assert.match(r, /\n    environment: release\n/);
  assert.match(r, /\n    permissions:\n      contents: write\n/);
  assert.equal(yml.match(/secrets\./g).length, 1);
});

test('release.yml: tests, then build, smoke test and only then publish', () => {
  const t = job('test');
  for (const step of ['Refuse a tag that is not on main', 'Tag must match package.json', 'npm test']) assert.ok(t.includes(step), step);
  const r = job('release');
  const at = (s) => { const i = r.indexOf(s); assert.ok(i >= 0, s); return i; };
  assert.ok(at('run: node scripts/build-bundle.mjs --out dist') < at('run: node scripts/smoke-bundle.mjs "dist/chilla-${GITHUB_REF_NAME#v}.tar.gz"'));
  assert.ok(at('run: node scripts/smoke-bundle.mjs') < at('gh release create "$GITHUB_REF_NAME"'));
  assert.ok(r.includes('--latest=false'));
});
