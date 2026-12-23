// SETTINGS_FOLD_V1 — сворачиваемые группы на главной «Настроек».
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFolded, writeFolded, toggleFolded, isFolded } from '../views/settings-fold.js';

const memStore = () => {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)) };
};

test('по умолчанию все группы раскрыты', () => {
  assert.deepEqual([...readFolded(memStore())], []);
});

test('свёрнутая группа запоминается между открытиями', () => {
  const st = memStore();
  writeFolded(st, toggleFolded(readFolded(st), 'staff'));
  assert.equal(isFolded(readFolded(st), 'staff', ''), true);
  assert.equal(isFolded(readFolded(st), 'patients', ''), false);
});

test('повторный клик разворачивает обратно', () => {
  const once = toggleFolded(new Set(), 'staff');
  const twice = toggleFolded(once, 'staff');
  assert.equal(twice.has('staff'), false);
  assert.equal(once.has('staff'), true, 'исходный набор не мутируется');
});

test('при поиске группа с совпадением показывается раскрытой, даже если свёрнута', () => {
  const folded = new Set(['staff']);
  assert.equal(isFolded(folded, 'staff', 'роли'), false);
  assert.equal(isFolded(folded, 'staff', '   '), true, 'пробелы — это не поиск');
});

test('хранилище недоступно или испорчено — всё раскрыто, без исключений', () => {
  const broken = { getItem: () => { throw new Error('blocked'); }, setItem: () => { throw new Error('blocked'); } };
  assert.deepEqual([...readFolded(broken)], []);
  assert.doesNotThrow(() => writeFolded(broken, new Set(['x'])));
  const junk = { getItem: () => '{not json', setItem() {} };
  assert.deepEqual([...readFolded(junk)], []);
  assert.deepEqual([...readFolded(null)], []);
});
