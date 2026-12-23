// TELEGRAM_PARTNER_BOT_V1 — кто звонит: сотрудник, врач или никто.

import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../../db/connection.js';
import { migrate } from '../../../db/migrate.js';
import { resolveByPhone, identityKey, IDENTITY_MIN_DIGITS } from './identity.js';

function seed() {
  const db = openDb(':memory:'); migrate(db);
  db.prepare("INSERT INTO users (id,username,password_hash,role,full_name,phone,is_active) VALUES (1,'rep','x','medrep','Пред Иван','+998 90 000 00 21',1)").run();
  db.prepare("INSERT INTO users (id,username,password_hash,role,full_name,phone,is_active) VALUES (2,'old','x','medrep','Уволен','+998 90 111 22 44',0)").run();
  db.prepare("INSERT INTO users (id,username,password_hash,role,full_name,phone,is_active) VALUES (3,'reg','x','registrar','Регистратор','+998 90 111 22 55',1)").run();
  // Сотрудник без телефона: в users.phone лежит ПУСТАЯ СТРОКА, а не NULL.
  db.prepare("INSERT INTO users (id,username,password_hash,role,full_name,phone,is_active) VALUES (4,'nophone','x','medrep','Без телефона','',1)").run();
  db.prepare("INSERT INTO referral_sources (id,name,phone,active) VALUES (1,'Абдуллаев Ахмад','998901119900',1)").run();
  db.prepare("INSERT INTO referral_sources (id,name,phone,active) VALUES (2,'Неактивный','998901119911',0)").run();
  return db;
}

test('медпредставитель узнаётся в любом формате номера', () => {
  const db = seed();
  for (const form of ['+998900000021', '998900000021', '900000021', '90 000 00 21']) {
    const r = resolveByPhone(db, form);
    assert.equal(r && r.kind, 'medrep', form);
    assert.equal(r.user.id, 1, form);
  }
});

test('врач-источник узнаётся', () => {
  const db = seed();
  const r = resolveByPhone(db, '+998 90 111 99 00');
  assert.equal(r && r.kind, 'doctor');
  assert.equal(r.source.id, 1);
});

test('уволенный сотрудник и неактивный источник не узнаются', () => {
  const db = seed();
  assert.equal(resolveByPhone(db, '901112244'), null, 'is_active = 0');
  assert.equal(resolveByPhone(db, '901119911'), null, 'active = 0');
});

test('чужая роль не даёт доступа', () => {
  const db = seed();
  assert.equal(resolveByPhone(db, '901112255'), null, 'регистратор — не медпредставитель');
});

// Самая опасная строка во всём боте. users.phone объявлен NOT NULL DEFAULT '',
// то есть у сотрудника без телефона там ПУСТАЯ СТРОКА. Сравнение пустых ключей
// привязало бы Telegram случайного человека к такому сотруднику.
test('пустой и короткий номер не совпадают ни с кем', () => {
  const db = seed();
  for (const bad of ['', '   ', '+998', '1234', '12345678']) {
    assert.equal(identityKey(bad), '', JSON.stringify(bad));
    assert.equal(resolveByPhone(db, bad), null, JSON.stringify(bad));
  }
  assert.equal(IDENTITY_MIN_DIGITS, 9);
});

test('неизвестный номер — null, а не исключение', () => {
  const db = seed();
  assert.equal(resolveByPhone(db, '900000000'), null);
});
