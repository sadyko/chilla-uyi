// FUND_STAGES_V2 (mig 101) — этапы «Фондов»: «На лечении» → «Госпитализация»,
// новый «Выписан», «Завершено» → «Отправлено в фонд».
//
// SQLite не умеет менять CHECK — таблица пересобирается. У случая есть
// документы и история, которые ссылаются на него внешним ключом, и сервер
// работает с foreign_keys = ON: прямой DROP TABLE упал бы при запуске сервера.
// Тест держит именно этот путь — пересборку случая, у которого есть дети.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb } from '../connection.js';
import { migrate } from '../migrate.js';

const DIR = path.dirname(fileURLToPath(import.meta.url));

// База в состоянии ДО миграции 101: все миграции, кроме неё.
function beforeMigration() {
  const tmp = fs.mkdtempSync(path.join(process.env.TEMP || '/tmp', 'mig101-'));
  for (const f of fs.readdirSync(DIR).filter((x) => x.endsWith('.sql') && !x.startsWith('101'))) {
    fs.copyFileSync(path.join(DIR, f), path.join(tmp, f));
  }
  const db = openDb(':memory:');
  migrate(db, tmp);
  return db;
}

function seedOldStages(db) {
  db.prepare("INSERT INTO patients (id, full_name) VALUES (1,'П')").run();
  const ins = db.prepare("INSERT INTO fund_cases (id, patient_id, fund, stage) VALUES (?,1,'vaqf',?)");
  ins.run(1, 'treatment');
  ins.run(2, 'done');
  ins.run(3, 'collecting');
  db.prepare("INSERT INTO fund_case_documents (case_id, doc_key, file_name, file_path) VALUES (2,'passport','p.pdf','fund-cases/2/passport/p.pdf')").run();
  db.prepare("INSERT INTO fund_case_events (case_id, kind, detail) VALUES (2,'stage','treatment → done'),(1,'stage','ready → treatment'),(2,'created','')").run();
}

test('101 переносит старые этапы на новые ключи', () => {
  const db = beforeMigration();
  seedOldStages(db);
  migrate(db, DIR);
  const st = Object.fromEntries(db.prepare('SELECT id, stage FROM fund_cases').all().map((r) => [r.id, r.stage]));
  assert.deepEqual(st, { 1: 'hospitalized', 2: 'sent', 3: 'collecting' });
  db.close();
});

test('пересборка не ломает документы и историю случая (внешние ключи)', () => {
  const db = beforeMigration();
  seedOldStages(db);
  migrate(db, DIR);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM fund_case_documents WHERE case_id = 2').get().n, 1);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  // Новые строки по-прежнему ссылаются на случаи.
  assert.throws(() => db.prepare("INSERT INTO fund_case_documents (case_id, doc_key, file_name, file_path) VALUES (999,'x','x','x')").run(), /FOREIGN KEY/);
  db.close();
});

test('история этапов переписана на новые ключи', () => {
  const db = beforeMigration();
  seedOldStages(db);
  migrate(db, DIR);
  const details = db.prepare("SELECT detail FROM fund_case_events WHERE kind='stage' ORDER BY id").all().map((r) => r.detail);
  assert.deepEqual(details, ['hospitalized → sent', 'ready → hospitalized']);
  db.close();
});

test('новый набор этапов и защита CHECK', () => {
  const db = openDb(':memory:'); migrate(db);
  db.prepare("INSERT INTO patients (id, full_name) VALUES (1,'П')").run();
  for (const s of ['new', 'collecting', 'ready', 'hospitalized', 'discharged', 'sent', 'rejected']) {
    db.prepare('INSERT INTO fund_cases (patient_id, fund, stage) VALUES (1,?,?)').run('vaqf', s);
  }
  for (const old of ['treatment', 'done']) {
    assert.throws(() => db.prepare('INSERT INTO fund_cases (patient_id, fund, stage) VALUES (1,?,?)').run('vaqf', old), /CHECK/, old);
  }
  const id = db.prepare("INSERT INTO fund_cases (patient_id, fund) VALUES (1,'saxovat')").run().lastInsertRowid;
  assert.equal(db.prepare('SELECT stage FROM fund_cases WHERE id=?').get(id).stage, 'new');
  db.close();
});
