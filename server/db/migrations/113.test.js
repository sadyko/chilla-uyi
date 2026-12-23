// COMPANY_REQUISITES_V1 (mig 113) — реквизиты компании для договора.
//
// Юридическое название, ИНН, р/с, банк, код банка и директор (две формы)
// живут в doc_settings и вводятся в «Настройки → Компания». Миграция только
// добавляет колонки: предыдущая версия, запущенная на той же базе, работает
// как раньше (docs/RELEASING.md §3).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb } from '../connection.js';
import { migrate } from '../migrate.js';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const COLS = ['legal_name', 'tax_id', 'bank_account', 'bank_name', 'bank_code', 'director', 'director_genitive'];

// База в состоянии ДО миграции 113: все миграции, кроме неё.
function beforeMigration() {
  const tmp = fs.mkdtempSync(path.join(process.env.TEMP || '/tmp', 'mig113-'));
  try {
    for (const f of fs.readdirSync(DIR).filter((x) => x.endsWith('.sql') && !x.startsWith('113'))) {
      fs.copyFileSync(path.join(DIR, f), path.join(tmp, f));
    }
    const db = openDb(':memory:');
    migrate(db, tmp);
    return db;
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

test('113: у doc_settings есть реквизиты компании; пусто по умолчанию', () => {
  const db = openDb(':memory:'); migrate(db);
  const cols = db.prepare('PRAGMA table_info(doc_settings)').all();
  for (const name of COLS) {
    const c = cols.find((x) => x.name === name);
    assert.ok(c, 'нет колонки ' + name);
    assert.equal(c.type, 'TEXT');
    assert.equal(c.notnull, 1, name + ' — NOT NULL');
    assert.equal(c.dflt_value, "''", name + ' — по умолчанию пустая строка');
  }
  const row = db.prepare(`SELECT ${COLS.join(', ')} FROM doc_settings WHERE id = 1`).get();
  assert.deepEqual(row, Object.fromEntries(COLS.map((c) => [c, ''])), 'в репозитории реквизитов нет — их вводят в настройках');
  db.close();
});

test('113: клиника, настроенная до миграции, сохраняет свои данные; реквизиты пустые', () => {
  const db = beforeMigration();
  assert.ok(!db.prepare('PRAGMA table_info(doc_settings)').all().some((c) => c.name === 'legal_name'), 'до 113 колонок нет');
  db.prepare("UPDATE doc_settings SET clinic_name = 'Тестовая клиника', address = 'г. Тест, ул. Тестовая, 0', phone = '+998 00 000 00 00' WHERE id = 1").run();
  migrate(db, DIR);
  const row = db.prepare('SELECT * FROM doc_settings WHERE id = 1').get();
  assert.equal(row.clinic_name, 'Тестовая клиника');
  assert.equal(row.address, 'г. Тест, ул. Тестовая, 0');
  assert.equal(row.phone, '+998 00 000 00 00');
  for (const c of COLS) assert.equal(row[c], '', c);
  db.close();
});

test('113: запись предыдущей версии (без новых колонок) работает и не трогает реквизиты', () => {
  const db = openDb(':memory:'); migrate(db);
  db.prepare("UPDATE doc_settings SET legal_name = 'ООО «ТЕСТ»', tax_id = '000 000 000', director = 'Тестова Т.Т.', director_genitive = 'Тестовой Т.Т.' WHERE id = 1").run();
  // Так сохраняет «Компанию» версия до 113: только старые колонки.
  db.prepare("UPDATE doc_settings SET clinic_name = 'Тест', address = '', phone = '', email = '', license = '', footer_note = '', legal_note = '' WHERE id = 1").run();
  const row = db.prepare('SELECT legal_name, tax_id, director, director_genitive FROM doc_settings WHERE id = 1').get();
  assert.deepEqual(row, { legal_name: 'ООО «ТЕСТ»', tax_id: '000 000 000', director: 'Тестова Т.Т.', director_genitive: 'Тестовой Т.Т.' });
  db.close();
});
