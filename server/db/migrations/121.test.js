// EASYMED_REVIEW clinical-visits-queue-5 — миграция 121: поля формы регистрации.
//
// Колонки, которых форма «Создать пациента» ждала, а база не имела: значения
// молча выбрасывались. Только добавление — 1.2.0 после отката пишет пациентов
// своим SQL, и новые колонки ей не мешают.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb } from '../connection.js';
import { migrate } from '../migrate.js';
import { readableColumns, writableColumns } from '../schema-registry.js';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const FILE = '121_patient_registration_fields.sql';
const COLS = ['phone_secondary', 'language', 'country', 'region', 'district', 'mahalla',
  'patient_category', 'behavior_note', 'citizenship', 'telegram_opt_in'];

function migrateOnly(db, keep) {
  const tmp = fs.mkdtempSync(path.join(process.env.TEMP || '/tmp', 'mig121-'));
  try {
    for (const f of fs.readdirSync(DIR).filter((x) => x.endsWith('.sql') && keep(x))) {
      fs.copyFileSync(path.join(DIR, f), path.join(tmp, f));
    }
    migrate(db, tmp);
    return db;
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

test('121: колонки формы регистрации есть, допускают NULL, без значения по умолчанию', () => {
  const db = openDb(':memory:'); migrate(db);
  assert.ok(db.prepare('SELECT 1 FROM schema_migrations WHERE name = ?').get(FILE), 'миграция записана');
  const cols = db.prepare('PRAGMA table_info(patients)').all();
  for (const name of COLS) {
    const c = cols.find((x) => x.name === name);
    assert.ok(c, 'нет колонки ' + name);
    assert.equal(c.notnull, 0, name + ' допускает NULL — 1.2.0 их не пишет');
    assert.equal(c.dflt_value, null, name + ' без значения по умолчанию');
  }
  assert.ok(!cols.some((c) => c.name === 'telegram_invited_at'), 'приглашения форма не шлёт — и колонки под его время нет');
  db.close();
});

test('121: только ALTER TABLE patients ADD COLUMN — ни пересборки, ни CHECK, ни триггера', () => {
  const sql = fs.readFileSync(path.join(DIR, FILE), 'utf8').replace(/--[^\n]*/g, '');
  const stmts = sql.split(';').map((s) => s.trim()).filter(Boolean);
  assert.equal(stmts.length, COLS.length);
  for (const s of stmts) assert.match(s, /^ALTER TABLE patients ADD COLUMN \w+ (TEXT|INTEGER)$/, s);
});

test('121: база 1.2.0 (115) с пациентом доводится до конца; пациент цел; 1.2.0 пишет пациента как раньше', () => {
  const db = openDb(':memory:');
  migrateOnly(db, (f) => Number(f.slice(0, 3)) <= 115);
  db.prepare("INSERT INTO patients (id, mrn, full_name, phone) VALUES (1, 'P-1', 'Выдуманова Анна', '+998900000051')").run();
  migrate(db);
  const row = db.prepare('SELECT * FROM patients WHERE id = 1').get();
  assert.deepEqual([row.full_name, row.phone], ['Выдуманова Анна', '+998900000051']);
  for (const name of COLS) assert.equal(row[name], null, name + ' у старого пациента пустая');
  // Вставка 1.2.0 — без новых колонок.
  db.prepare("INSERT INTO patients (mrn, full_name, phone, created_by) VALUES ('P-2', 'Придуманов Борис', '+998900000052', NULL)").run();
  assert.equal(db.prepare("SELECT behavior_note FROM patients WHERE mrn = 'P-2'").get().behavior_note, null);
  db.close();
});

test('121: реестр /api/db читает и пишет новые колонки (иначе их снова выбросят)', () => {
  const read = readableColumns('patients');
  const ins = writableColumns('patients', 'insert');
  const upd = writableColumns('patients', 'update');
  for (const name of COLS) {
    assert.ok(read.includes(name), 'читается: ' + name);
    assert.ok(ins.includes(name), 'пишется при регистрации: ' + name);
    assert.ok(upd.includes(name), 'правится в карточке: ' + name);
  }
});
