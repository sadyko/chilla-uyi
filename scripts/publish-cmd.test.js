// PUBLISH_CMD_V1 — Publish.cmd: the owner publishes a version by double-click,
// without typing «npm run release -- X.Y.Z» (in PowerShell npm can drop the «--»).
// It only asks for the number and hands it to scripts/release.mjs, which does
// every check and asks «Publish to the clinic? (y/N)» itself.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const FILE = path.join(REPO, 'Publish.cmd');

test('Publish.cmd asks for the version and runs the release script from the repo folder', () => {
  const t = fs.readFileSync(FILE, 'utf8').replace(/\r\n/g, '\n');
  assert.match(t, /^@echo off\n/);
  assert.match(t, /\ncd \/d "%~dp0"\n/, 'runs from its own folder, wherever it is started from');
  assert.match(t, /\nset \/p "V=[^"]*"\n/);
  assert.match(t, /\nif "%V%"=="" goto :end\n/, 'an empty answer publishes nothing');
  assert.match(t, /\nnode scripts\\release\.mjs "%V%"\n/);
  assert.match(t, /\n:end\n[\s\S]*\npause\n?$/, 'the window stays open so the result can be read');
});

test('Publish.cmd is stored with CRLF line endings (cmd.exe mis-reads labels otherwise)', () => {
  const attrs = fs.readFileSync(path.join(REPO, '.gitattributes'), 'utf8');
  assert.match(attrs, /^\*\.cmd text eol=crlf$/m);
});
