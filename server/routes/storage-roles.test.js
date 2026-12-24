// STORAGE_ROLES_V1 — кто может записать, заменить и стереть файл в /api/storage.
//
// Раньше маршрут проверял только вход: кладовщик стирал скан из карты пациента
// (clinic-docs/patients/<id>/docs/…), колл-центр подменял его своим файлом, финансист
// удалял картинки публичного сайта. Строку visit_documents те же роли через /api/db
// тронуть не могли — оставалась ссылка на пустое место.
// Теперь права на файл — те же, что на запись, которая его описывает:
//   • clinic-docs/patients/…   — загрузить: кто вносит visit_documents; стереть: кто их
//     удаляет; открыть: кто их читает;
//   • clinic-docs/fund-cases/… — admin и менеджер фондов (как RPC фондов);
//   • прочее в clinic-docs     — записывает и стирает только admin;
//   • telegram-media/chat/…    — кому выдан ответ в «Чате с пациентами»; прочее — admin
//     (рассылки, push, ссылки-приглашения — админские RPC);
//   • website                  — admin и роль с «Веб-сайт» на уровне «Редактирование».
// Картинки сайта и Telegram открывает любой вошедший, как раньше.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { openDb } from '../db/connection.js';
import { migrate } from '../db/migrate.js';
import { attachUser, requireAuth } from '../middleware/auth.js';
import { storageRoutes } from './storage.js';
import { createApp } from '../app.js';
import { STRINGS } from '../../public/js/admin/i18n-strings.js';

const ROLES = ['admin', 'doctor', 'nurse', 'registrar', 'cashier', 'lab', 'inventory', 'finance', 'medrep', 'callcenter', 'fund_manager'];

async function start() {
  const db = openDb(':memory:');
  migrate(db);
  const cookies = {};
  for (const role of ROLES) {
    const id = db.prepare("INSERT INTO users (username, password_hash, full_name, role) VALUES (?, 'x', ?, ?)")
      .run('u_' + role, 'Тест ' + role, role).lastInsertRowid;
    db.prepare("INSERT INTO sessions (id, user_id, expires_at) VALUES (?, ?, '2099-01-01T00:00:00Z')").run('sid-' + role, id);
    cookies[role] = 'emsid=sid-' + role;
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'emstore-roles-'));
  const app = express();
  app.use(attachUser(db));
  app.use('/api/storage', requireAuth, storageRoutes(dir, db));
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const base = `http://127.0.0.1:${server.address().port}/api/storage`;
  const req = async (role, method, p, body) => {
    const res = await fetch(`${base}/${p}`, {
      method, headers: { Cookie: cookies[role], 'Content-Type': 'application/pdf' },
      body: method === 'POST' ? Buffer.from(body || '%PDF-1 ' + role) : undefined,
    });
    const text = await res.text();
    return { status: res.status, text };
  };
  const stop = () => { server.close(); db.close(); fs.rmSync(dir, { recursive: true, force: true }); };
  return { db, dir, req, stop };
}

const DOC = 'clinic-docs/patients/7/docs/1700000000000-abc123-scan.pdf';

test('документ пациента: не-медицинские роли не подменяют, не стирают и не открывают', async (t) => {
  const { req, stop } = await start();
  t.after(stop);
  assert.equal((await req('doctor', 'POST', DOC, 'original')).status, 200);

  for (const role of ['callcenter', 'inventory', 'finance', 'medrep', 'fund_manager', 'cashier', 'lab']) {
    assert.equal((await req(role, 'POST', DOC, 'replaced by ' + role)).status, 403, role + ' POST');
  }
  for (const role of ['inventory', 'finance', 'medrep', 'callcenter', 'fund_manager', 'cashier', 'lab', 'nurse', 'registrar']) {
    assert.equal((await req(role, 'DELETE', DOC)).status, 403, role + ' DELETE');
  }
  for (const role of ['inventory', 'finance', 'medrep', 'callcenter', 'fund_manager']) {
    assert.equal((await req(role, 'GET', DOC)).status, 403, role + ' GET');
  }
  // Другое написание папки (на Windows это та же папка) — не обход: закрыто всем, кроме admin.
  for (const alt of [DOC.replace('/patients/', '/Patients/'), DOC.replace('/patients/', '/patients./')]) {
    assert.equal((await req('inventory', 'GET', alt)).status, 403, alt);
    assert.equal((await req('callcenter', 'DELETE', alt)).status, 403, alt);
  }
  const back = await req('doctor', 'GET', DOC);
  assert.equal(back.status, 200);
  assert.equal(back.text, 'original', 'файл не подменён');
  for (const role of ['admin', 'nurse', 'registrar', 'lab', 'cashier']) {
    assert.equal((await req(role, 'GET', DOC)).status, 200, role + ' GET');
  }
});

test('документ пациента: загружают admin, регистратор, врач, медсестра; стирают admin и врач', async (t) => {
  const { dir, req, stop } = await start();
  t.after(stop);
  for (const role of ['admin', 'registrar', 'doctor', 'nurse']) {
    assert.equal((await req(role, 'POST', `clinic-docs/patients/9/docs/${role}.pdf`)).status, 200, role);
  }
  assert.equal((await req('doctor', 'DELETE', 'clinic-docs/patients/9/docs/nurse.pdf')).status, 200);
  assert.equal((await req('admin', 'DELETE', 'clinic-docs/patients/9/docs/registrar.pdf')).status, 200);
  assert.ok(!fs.existsSync(path.join(dir, 'clinic-docs', 'patients', '9', 'docs', 'nurse.pdf')));
  assert.ok(fs.existsSync(path.join(dir, 'clinic-docs', 'patients', '9', 'docs', 'doctor.pdf')));
});

test('документы фондов — admin и менеджер фондов', async (t) => {
  const { req, stop } = await start();
  t.after(stop);
  const p = 'clinic-docs/fund-cases/3/passport/1700000000000-x-pass.pdf';
  assert.equal((await req('fund_manager', 'POST', p)).status, 200);
  for (const role of ['nurse', 'doctor', 'inventory', 'callcenter', 'finance']) {
    assert.equal((await req(role, 'POST', p)).status, 403, role + ' POST');
    assert.equal((await req(role, 'DELETE', p)).status, 403, role + ' DELETE');
    assert.equal((await req(role, 'GET', p)).status, 403, role + ' GET');
  }
  assert.equal((await req('admin', 'GET', p)).status, 200);
  assert.equal((await req('fund_manager', 'DELETE', p)).status, 200);
  assert.equal((await req('fund_manager', 'GET', p)).status, 404);
});

test('прочее в clinic-docs записывает и стирает только admin', async (t) => {
  const { req, stop } = await start();
  t.after(stop);
  for (const role of ['doctor', 'registrar', 'inventory', 'fund_manager']) {
    assert.equal((await req(role, 'POST', 'clinic-docs/1/license-x.pdf')).status, 403, role);
  }
  assert.equal((await req('admin', 'POST', 'clinic-docs/1/license-x.pdf')).status, 200);
  assert.equal((await req('doctor', 'DELETE', 'clinic-docs/1/license-x.pdf')).status, 403);
  assert.equal((await req('admin', 'DELETE', 'clinic-docs/1/license-x.pdf')).status, 200);
});

test('сайт: пишет admin и роль с «Веб-сайт» на уровне «Редактирование»; смотрят все', async (t) => {
  const { db, req, stop } = await start();
  t.after(stop);
  const img = 'website/hero/1700000000000-x-banner.png';
  assert.equal((await req('medrep', 'POST', img)).status, 403);
  assert.equal((await req('admin', 'POST', img)).status, 200);
  assert.equal((await req('finance', 'DELETE', img)).status, 403);
  assert.equal((await req('inventory', 'GET', img)).status, 200, 'картинку сайта открывает любой вошедший');

  const grant = (level) => db.prepare('UPDATE role_permissions SET permissions = ? WHERE role = ?').run(JSON.stringify({
    sections: ['patients', 'website'], levels: { patients: 'editor', website: level },
  }), 'registrar');
  grant('viewer');
  assert.equal((await req('registrar', 'POST', 'website/doctors/a.png')).status, 403, 'просмотр — не запись');
  grant('editor');
  assert.equal((await req('registrar', 'POST', 'website/doctors/a.png')).status, 200);
  assert.equal((await req('registrar', 'DELETE', 'website/doctors/a.png')).status, 200);
});

test('Telegram: файлы чата — кому выдан ответ пациентам; рассылки и прочее — admin', async (t) => {
  const { req, stop } = await start();
  t.after(stop);
  // По умолчанию «Чат с пациентами» на «Редактировании» у колл-центра и администратора.
  assert.equal((await req('callcenter', 'POST', 'telegram-media/chat/5/1700000000000-x-a.jpg')).status, 200);
  assert.equal((await req('admin', 'POST', 'telegram-media/chat/5/1700000000000-x-b.jpg')).status, 200);
  for (const role of ['inventory', 'nurse', 'finance']) {
    assert.equal((await req(role, 'POST', 'telegram-media/chat/5/x.jpg')).status, 403, role);
  }
  assert.equal((await req('callcenter', 'POST', 'telegram-media/broadcast/x.jpg')).status, 403);
  assert.equal((await req('callcenter', 'POST', 'telegram-media/deeplinks/x.jpg')).status, 403);
  assert.equal((await req('admin', 'POST', 'telegram-media/broadcast/x.jpg')).status, 200);
  assert.equal((await req('inventory', 'GET', 'telegram-media/chat/5/1700000000000-x-a.jpg')).status, 200);
});

test('отказ — по-русски и есть в словаре (en, uz)', async (t) => {
  const { req, stop } = await start();
  t.after(stop);
  const r = await req('inventory', 'DELETE', DOC);
  assert.equal(r.status, 403);
  const msg = JSON.parse(r.text).error.message;
  assert.match(msg, /[а-я]/);
  const e = STRINGS[msg];
  assert.ok(e && e.en && e.uz && e.ru === msg, 'нет в i18n-strings.js: ' + msg);
  assert.ok(!/['\u0400-\u04ff]/.test(e.uz), 'uz: без прямого апострофа и кириллицы');
});

test('программа (createApp) передаёт маршруту базу: права разделов работают', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'emstore-app-'));
  const prev = process.env.EASYMED_DATA_DIR;
  process.env.EASYMED_DATA_DIR = dir;   // хранилище теста — во временной папке
  const db = openDb(':memory:');
  migrate(db);
  const server = await new Promise((resolve) => { const s = createApp(db).listen(0, '127.0.0.1', () => resolve(s)); });
  t.after(() => {
    server.close(); db.close(); fs.rmSync(dir, { recursive: true, force: true });
    if (prev === undefined) delete process.env.EASYMED_DATA_DIR; else process.env.EASYMED_DATA_DIR = prev;
  });
  const id = db.prepare("INSERT INTO users (username, password_hash, full_name, role) VALUES ('u_call', 'x', 'Тест', 'callcenter')").run().lastInsertRowid;
  db.prepare("INSERT INTO sessions (id, user_id, expires_at) VALUES ('sid-call', ?, '2099-01-01T00:00:00Z')").run(id);
  const base = `http://127.0.0.1:${server.address().port}/api/storage`;
  const post = (p) => fetch(`${base}/${p}`, { method: 'POST', headers: { Cookie: 'emsid=sid-call', 'Content-Type': 'image/jpeg' }, body: Buffer.from('jpg') });
  assert.equal((await post('telegram-media/chat/5/a.jpg')).status, 200, 'ответ в чате выдан — файл чата принят');
  assert.ok(fs.existsSync(path.join(dir, 'storage', 'telegram-media', 'chat', '5', 'a.jpg')));
  assert.equal((await post('clinic-docs/patients/7/docs/a.pdf')).status, 403);
});
