// REFERRAL_SOURCE_SPECIALTY_V1 — специальность внешнего врача-источника.
//
// «Невролог», «Кардиолог» — свободный текст: колонка без CHECK, как workplace
// и district из 058. Подсказки и нормализацию делает форма (settings-hub.js),
// база хранит то, что решили сохранить.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../connection.js';
import { migrate } from '../migrate.js';

const fresh = () => { const db = openDb(':memory:'); migrate(db); return db; };

test('у источника направления есть специальность, и она сохраняется', () => {
  const db = fresh();
  const id = db.prepare(
    "INSERT INTO referral_sources (name, category, specialty) VALUES ('Внешний', 'К', 'Невролог')"
  ).run().lastInsertRowid;
  assert.equal(db.prepare('SELECT specialty FROM referral_sources WHERE id = ?').get(id).specialty, 'Невролог');
  db.close();
});

test('старые источники живут без специальности — NULL, не пустая строка-ловушка', () => {
  const db = fresh();
  const id = db.prepare("INSERT INTO referral_sources (name, category) VALUES ('Старый', 'К')").run().lastInsertRowid;
  assert.equal(db.prepare('SELECT specialty FROM referral_sources WHERE id = ?').get(id).specialty, null);
  db.close();
});
