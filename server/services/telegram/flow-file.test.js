// EASYMED_REVIEW telegram-2 — загруженный файл пациента уходит в бота.
//
// Файлы из карты пациента (patient-card.js) браузер кладёт в корзину
// clinic-docs (storage.js BRANCH_BUCKET), туда же пишет /api/storage. Бот читал
// их из storage/patient-docs — корзины, которой нет даже в списке разрешённых, —
// и на любой «📎» отвечал «Не удалось подготовить документ».
//
// И второе: file_path — значение из базы, то есть то, что когда-то прислал
// браузер. Путь, выводящий за корзину, читать нельзя: рядом лежит база клиники.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb } from '../../db/connection.js';
import { migrate } from '../../db/migrate.js';
import { deliver, activeLink } from './flow.js';

// Данные клиники не трогаем: папку данных сервер берёт из EASYMED_DATA_DIR
// при каждом вызове.
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'em-flow-file-'));
process.env.EASYMED_DATA_DIR = DATA;
test.after(() => { fs.rmSync(DATA, { recursive: true, force: true }); });

const TOKEN = 'x';

function seed() {
  const db = openDb(':memory:');
  migrate(db);
  const pid = db.prepare("INSERT INTO patients (full_name, phone, mrn) VALUES ('Тестов Тест', '+998 90 000 00 21', 'P-1')")
    .run().lastInsertRowid;
  db.prepare("INSERT INTO telegram_links (chat_id, phone, tg_name) VALUES ('100', '998900000021', 'Тест')").run();
  db.prepare("UPDATE telegram_settings SET doc_kinds = 'lab,conclusion,diag,invoice,file' WHERE id = 1").run();
  return { db, pid };
}

// Файл кладём ровно туда, куда его кладёт /api/storage: <data>/storage/<bucket>/<path>.
function upload(bucket, rel, bytes) {
  const abs = path.join(DATA, 'storage', bucket, ...rel.split('/'));
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, bytes);
}

function addFile(db, pid, filePath) {
  return db.prepare(
    `INSERT INTO visit_documents (patient_id, title, file_name, file_path, doc_type)
     VALUES (?, 'Скан', 'scan.pdf', ?, 'upload')`).run(pid, filePath).lastInsertRowid;
}

function harness() {
  const calls = [];
  return {
    calls,
    deps: {
      fetchImpl: async (url, opts) => {
        const method = String(url).split('/').pop();
        let doc = null;
        if (opts.body instanceof FormData) {
          const f = opts.body.get('document');
          if (f) doc = Buffer.from(await f.arrayBuffer()).toString();
        }
        calls.push({ method, doc });
        return { ok: true, status: 200, json: async () => ({ ok: true, result: { message_id: 1 } }) };
      },
    },
  };
}

test('загруженный в карту файл находится там, куда его положил браузер', async () => {
  const { db, pid } = seed();
  const rel = `patients/${pid}/docs/1700000000000-abc123-scan.pdf`;
  upload('clinic-docs', rel, '%PDF-1.4 test-scan');
  const id = addFile(db, pid, rel);
  const { calls, deps } = harness();

  await deliver(db, TOKEN, '100', activeLink(db, '100'), pid, 'file:' + id, deps);

  const sentDoc = calls.find((c) => c.method === 'sendDocument');
  assert.ok(sentDoc, 'файл должен уйти документом: ' + calls.map((c) => c.method).join(','));
  assert.equal(sentDoc.doc, '%PDF-1.4 test-scan', 'ушли байты того самого файла');
  const row = db.prepare("SELECT status, error FROM telegram_deliveries WHERE doc_kind = 'file'").get();
  assert.equal(row.status, 'sent', 'выдача записана как отправленная: ' + row.error);
  db.close();
});

test('путь из базы, выводящий за корзину, не читается', async () => {
  const { db, pid } = seed();
  // Файл рядом с корзиной: дотянуться до него можно только через '..'.
  upload('telegram-media', 'secret.txt', 'outside-the-bucket');
  const id = addFile(db, pid, '../telegram-media/secret.txt');
  const { calls, deps } = harness();

  await assert.rejects(
    deliver(db, TOKEN, '100', activeLink(db, '100'), pid, 'file:' + id, deps));

  assert.equal(calls.find((c) => c.method === 'sendDocument'), undefined, 'чужой файл не уходит');
  const row = db.prepare("SELECT status FROM telegram_deliveries WHERE doc_kind = 'file'").get();
  assert.equal(row.status, 'failed');
  db.close();
});
