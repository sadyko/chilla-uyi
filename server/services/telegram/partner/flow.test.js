// TELEGRAM_PARTNER_BOT_V1 — привязка врача по контакту и уведомление о приходе.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../../db/connection.js';
import { migrate } from '../../../db/migrate.js';
import { handlePartnerUpdate, activePartnerLink } from './flow.js';
import { runReferralScan, pendingReferralVisits } from './notify.js';

const TOKEN = '1:x';

// Подставной Telegram: запоминает вызовы, отвечает как Bot API.
function fakeTg({ failWith } = {}) {
  const calls = [];
  let mid = 100;
  const fetchImpl = async (url, init) => {
    const method = url.split('/').pop();
    const body = JSON.parse(init.body);
    calls.push({ method, body });
    if (failWith && method === 'sendMessage') {
      return { ok: false, status: failWith, json: async () => ({ ok: false, description: 'Forbidden: bot was blocked by the user' }) };
    }
    return { ok: true, status: 200, json: async () => ({ ok: true, result: { message_id: ++mid } }) };
  };
  return { calls, deps: { fetchImpl, settleSeconds: 0 } };
}

function seed() {
  const db = openDb(':memory:'); migrate(db);
  db.prepare(`INSERT INTO referral_sources (id, name, code, phone, active) VALUES
    (1,'Абдуллаев Ахмад','0002','+998 90 111 99 00',1),
    (2,'Неактивный','0003','998901119911',0)`).run();
  db.prepare("INSERT INTO users (id,username,password_hash,role,full_name,phone,is_active) VALUES (5,'rep','x','medrep','Пред Иван','900000021',1)").run();
  db.prepare("INSERT INTO patients (id, full_name, referral_source_id) VALUES (1,'Каримов Азиз',1),(2,'Другой',NULL)").run();
  db.prepare("INSERT INTO services (id, name, price) VALUES (1,'УЗИ брюшной полости',100000),(2,'Консультация терапевта',80000)").run();
  return db;
}

const contactMsg = (chatId, phone, userId = 77) => ({ message: {
  chat: { id: chatId, type: 'private' }, from: { id: userId, first_name: 'Ахмад' },
  contact: { phone_number: phone, user_id: userId },
} });

test('свой контакт с номером врача привязывает чат к врачу', async () => {
  const db = seed(); const tg = fakeTg();
  await handlePartnerUpdate(db, TOKEN, contactMsg(500, '998901119900'), tg.deps);
  const l = activePartnerLink(db, 500);
  assert.equal(l.kind, 'doctor');
  assert.equal(l.referral_source_id, 1);
  assert.match(tg.calls.at(-1).body.text, /Абдуллаев Ахмад/);
});

test('чужой контакт и неизвестный номер не привязывают', async () => {
  const db = seed(); const tg = fakeTg();
  const foreign = contactMsg(501, '998901119900');
  foreign.message.contact.user_id = 999;
  await handlePartnerUpdate(db, TOKEN, foreign, tg.deps);
  await handlePartnerUpdate(db, TOKEN, contactMsg(502, '998909999999'), tg.deps);
  await handlePartnerUpdate(db, TOKEN, contactMsg(503, '998901119911'), tg.deps);   // источник выключен
  assert.equal(activePartnerLink(db, 501), undefined);
  assert.equal(activePartnerLink(db, 502), undefined);
  assert.equal(activePartnerLink(db, 503), undefined);
});

test('медпредставитель привязывается по номеру сотрудника', async () => {
  const db = seed(); const tg = fakeTg();
  await handlePartnerUpdate(db, TOKEN, contactMsg(600, '+998 90 000 00 21'), tg.deps);
  assert.equal(activePartnerLink(db, 600).kind, 'medrep');
});

function linkDoctor(db, chatId = 500, at = '2026-01-01T00:00:00Z') {
  db.prepare("INSERT INTO telegram_partner_links (chat_id, kind, referral_source_id, linked_at) VALUES (?, 'doctor', 1, ?)").run(String(chatId), at);
}
function arrivedVisit(db, id, patient, { src = null, date = null, services = [1, 2] } = {}) {
  const d = date || new Date(Date.now() - 3600e3).toISOString().replace(/\.\d+Z$/, 'Z');
  db.prepare("INSERT INTO visits (id, patient_id, visit_date, status, referral_source_id, created_at) VALUES (?,?,?,'arrived',?,?)").run(id, patient, d, src, d);
  for (const s of services) db.prepare('INSERT INTO visit_services (visit_id, service_id, created_at) VALUES (?,?,?)').run(id, s, d);
}

test('пришедший пациент → врачу уходят ФИО и услуги, один раз', async () => {
  const db = seed(); const tg = fakeTg();
  linkDoctor(db);
  arrivedVisit(db, 1, 1);                 // источник из карты пациента
  arrivedVisit(db, 2, 2, { src: 1 });     // источник визита
  arrivedVisit(db, 3, 2, { services: [] });   // не направлен этим врачом
  const r = await runReferralScan(db, TOKEN, tg.deps);
  assert.equal(r.sent, 2);
  const text = tg.calls[0].body.text;
  assert.match(text, /Каримов Азиз/);
  assert.match(text, /УЗИ брюшной полости/);
  assert.match(text, /Консультация терапевта/);
  assert.doesNotMatch(text, /100000|80000/, 'без цен');

  assert.equal((await runReferralScan(db, TOKEN, tg.deps)).sent, 0, 'повторно не уходит');
  assert.equal(db.prepare('SELECT COUNT(*) n FROM referral_notifications').get().n, 2);
});

test('визиты до подключения врача не рассылаются; без услуг — ждём', async () => {
  const db = seed(); const tg = fakeTg();
  linkDoctor(db, 500, '2099-01-01T00:00:00Z');
  arrivedVisit(db, 1, 1);
  assert.equal(pendingReferralVisits(db, tg.deps).length, 0);

  const db2 = seed();
  linkDoctor(db2);
  arrivedVisit(db2, 1, 1, { services: [] });
  assert.equal(pendingReferralVisits(db2, tg.deps).length, 0);
});

test('врач заблокировал бота (403) — помечаем и больше не шлём', async () => {
  const db = seed(); const tg = fakeTg({ failWith: 403 });
  linkDoctor(db);
  arrivedVisit(db, 1, 1);
  await runReferralScan(db, TOKEN, tg.deps);
  assert.ok(db.prepare('SELECT blocked_at FROM telegram_partner_links').get().blocked_at);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM referral_notifications').get().n, 0);
  assert.equal(pendingReferralVisits(db, { settleSeconds: 0 }).length, 0);
});

test('«Понятно»: seen_at ставится один раз и только из своего чата', async () => {
  const db = seed(); const tg = fakeTg();
  linkDoctor(db);
  arrivedVisit(db, 1, 1);
  await runReferralScan(db, TOKEN, tg.deps);
  const n = db.prepare('SELECT * FROM referral_notifications').get();
  const cb = (chat) => ({ callback_query: { id: 'q', data: 'seen:' + n.id, message: { message_id: 1, chat: { id: chat } } } });

  await handlePartnerUpdate(db, TOKEN, cb(999), tg.deps);
  assert.equal(db.prepare('SELECT seen_at FROM referral_notifications').get().seen_at, null, 'чужой чат не отмечает');
  await handlePartnerUpdate(db, TOKEN, cb(500), tg.deps);
  const first = db.prepare('SELECT seen_at FROM referral_notifications').get().seen_at;
  assert.ok(first);
  db.prepare("UPDATE referral_notifications SET seen_at = '2000-01-01T00:00:00Z'").run();
  await handlePartnerUpdate(db, TOKEN, cb(500), tg.deps);
  assert.equal(db.prepare('SELECT seen_at FROM referral_notifications').get().seen_at, '2000-01-01T00:00:00Z');
});
