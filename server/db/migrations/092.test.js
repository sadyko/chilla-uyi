// TELEGRAM_PARTNER_BOT_V1 — схема второго бота.

import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../connection.js';
import { migrate } from '../migrate.js';
import { VALID_ROLES } from '../../services/roles.js';

const fresh = () => { const db = openDb(':memory:'); migrate(db); return db; };

test('таблицы второго бота созданы, настройки — синглтон', () => {
  const db = fresh();
  const n = db.prepare('SELECT COUNT(*) n FROM telegram_partner_settings').get().n;
  assert.equal(n, 1, 'строка настроек создаётся миграцией');
  assert.throws(() => db.prepare('INSERT INTO telegram_partner_settings (id) VALUES (2)').run(),
    /CHECK|UNIQUE/, 'вторая строка настроек невозможна');
});

// Строка, которая и не сотрудник, и не врач, сделала бы уведомления
// неадресуемыми — и обнаружилось бы это только в бою.
test('привязка обязана быть либо сотрудником, либо врачом', () => {
  const db = fresh();
  db.prepare("INSERT INTO users (id,username,password_hash,role,full_name,phone) VALUES (1,'r','x','medrep','Пред','900000021')").run();
  db.prepare("INSERT INTO referral_sources (id,name,phone) VALUES (1,'Врач','901112244')").run();

  assert.throws(() => db.prepare("INSERT INTO telegram_partner_links (chat_id,kind) VALUES ('1','medrep')").run(),
    /CHECK/, 'medrep без user_id запрещён');
  assert.throws(() => db.prepare("INSERT INTO telegram_partner_links (chat_id,kind,user_id,referral_source_id) VALUES ('1','medrep',1,1)").run(),
    /CHECK/, 'сразу и сотрудник, и врач — запрещено');

  db.prepare("INSERT INTO telegram_partner_links (chat_id,kind,user_id) VALUES ('1','medrep',1)").run();
  db.prepare("INSERT INTO telegram_partner_links (chat_id,kind,referral_source_id) VALUES ('2','doctor',1)").run();
  assert.equal(db.prepare('SELECT COUNT(*) n FROM telegram_partner_links').get().n, 2);
});

test('активная привязка у чата одна', () => {
  const db = fresh();
  db.prepare("INSERT INTO referral_sources (id,name,phone) VALUES (1,'Врач','901112244')").run();
  db.prepare("INSERT INTO referral_sources (id,name,phone) VALUES (2,'Врач2','901112255')").run();
  db.prepare("INSERT INTO telegram_partner_links (chat_id,kind,referral_source_id) VALUES ('5','doctor',1)").run();
  assert.throws(() => db.prepare("INSERT INTO telegram_partner_links (chat_id,kind,referral_source_id) VALUES ('5','doctor',2)").run(),
    /UNIQUE/, 'вторая активная привязка того же чата запрещена');
  // Отозванная не мешает подключиться заново.
  db.prepare("UPDATE telegram_partner_links SET revoked_at = '2026-01-01T00:00:00Z' WHERE chat_id = '5'").run();
  db.prepare("INSERT INTO telegram_partner_links (chat_id,kind,referral_source_id) VALUES ('5','doctor',2)").run();
});

// Защита от повторной рассылки живёт в БД, а не в «не забыть проверить».
test('один визит одному врачу — одно уведомление', () => {
  const db = fresh();
  db.prepare("INSERT INTO referral_sources (id,name,phone) VALUES (1,'Врач','901112244')").run();
  db.prepare("INSERT INTO patients (id,full_name) VALUES (1,'Пациент')").run();
  db.prepare("INSERT INTO visits (id,patient_id,visit_date,status,referral_source_id) VALUES (1,1,date('now'),'arrived',1)").run();
  db.prepare("INSERT INTO referral_notifications (visit_id,referral_source_id,chat_id) VALUES (1,1,'7')").run();
  assert.throws(() => db.prepare("INSERT INTO referral_notifications (visit_id,referral_source_id,chat_id) VALUES (1,1,'7')").run(),
    /UNIQUE/);
});

test('авторство источника направления: по умолчанию админка', () => {
  const db = fresh();
  db.prepare("INSERT INTO referral_sources (id,name) VALUES (1,'Врач')").run();
  const r = db.prepare('SELECT created_by_user_id, created_via FROM referral_sources WHERE id = 1').get();
  assert.equal(r.created_by_user_id, null);
  assert.equal(r.created_via, 'admin');
});

// Роль нужна, чтобы завести сотрудника. Но доступа к таблицам ЕРП она не даёт:
// медпредставитель работает только через бота — см. ALL_STAFF в schema-registry.
test('роль medrep объявлена на сервере', () => {
  assert.ok(VALID_ROLES.includes('medrep'));
});
