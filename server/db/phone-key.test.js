// PHONE_KEY_V1 — ключ телефона не должен расходиться с самим телефоном.
//
// Быстрый поиск держится на колонке patients.phone_local. Ошибка здесь не
// падает и не логируется — карточка просто перестаёт находиться: ни бот не
// отдаст пациенту его анализ, ни оператор не найдёт человека по номеру.
// Поэтому проверяется не «колонка заполняется», а все три пути, которыми она
// может разъехаться с номером: запись, правка и запись в обход.

import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from './connection.js';
import { migrate } from './migrate.js';
import { compile } from './query-compiler.js';
import { repairPhoneKeys, pendingPhoneKeys } from './phone-key.js';
import { phoneKey } from '../../public/js/admin/views/crm-phone-match.js';

const admin = { id: 1, role: 'admin', extra_roles: [] };

function fresh() {
  const db = openDb(':memory:');
  migrate(db);
  return db;
}

// Прогоняем дескриптор через тот же компилятор, что и /api/db.
function run(db, desc) {
  const c = compile(desc, admin);
  return db.prepare(c.sql).run(...c.params);
}
const keyOf = (db, mrn) =>
  db.prepare('SELECT phone_local FROM patients WHERE mrn = ?').get(mrn).phone_local;

test('запись пациента сразу проставляет ключ', () => {
  const db = fresh();
  run(db, { op: 'insert', table: 'patients', values: { full_name: 'Алиев А.', mrn: 'P-1', phone: '+998 90 000 00 21' } });
  assert.equal(keyOf(db, 'P-1'), '900000021');
  db.close();
});

// Два вида одного номера обязаны дать ОДИН ключ — ради этого всё и затевалось.
test('разные форматы одного номера дают один ключ', () => {
  const db = fresh();
  const forms = ['998900000021', '+998 90 000 00 21', '+998900000021', '90 000 00 21', '0900000021'];
  forms.forEach((phone, i) => run(db, {
    op: 'insert', table: 'patients', values: { full_name: 'Ф' + i, mrn: 'F-' + i, phone },
  }));
  const keys = forms.map((_, i) => keyOf(db, 'F-' + i));
  assert.deepEqual([...new Set(keys)], ['900000021'], 'получилось: ' + keys.join(', '));
  db.close();
});

test('правка телефона пересчитывает ключ той же командой', () => {
  const db = fresh();
  run(db, { op: 'insert', table: 'patients', values: { full_name: 'Алиев А.', mrn: 'P-2', phone: '998900000021' } });
  run(db, {
    op: 'update', table: 'patients', values: { phone: '+998 93 444 55 66' },
    filters: [{ col: 'mrn', op: 'eq', val: 'P-2' }],
  });
  assert.equal(keyOf(db, 'P-2'), '934445566', 'иначе карточка искалась бы по старому номеру');
  db.close();
});

test('правка других полей ключ не трогает', () => {
  const db = fresh();
  run(db, { op: 'insert', table: 'patients', values: { full_name: 'Алиев А.', mrn: 'P-3', phone: '998900000021' } });
  run(db, {
    op: 'update', table: 'patients', values: { full_name: 'Алиев Азиз' },
    filters: [{ col: 'mrn', op: 'eq', val: 'P-3' }],
  });
  assert.equal(keyOf(db, 'P-3'), '900000021');
  db.close();
});

test('стёртый телефон оставляет пустой ключ, а не старый', () => {
  const db = fresh();
  run(db, { op: 'insert', table: 'patients', values: { full_name: 'Алиев А.', mrn: 'P-4', phone: '998900000021' } });
  run(db, {
    op: 'update', table: 'patients', values: { phone: '' },
    filters: [{ col: 'mrn', op: 'eq', val: 'P-4' }],
  });
  assert.equal(keyOf(db, 'P-4'), '', 'по стёртому номеру ничего находиться не должно');
  db.close();
});

// Браузер не вправе объявлять, каким номером карточка ищется: ключ считает
// сервер. Иначе поиск можно было бы увести на чужую карточку.
test('ключ нельзя задать из запроса', () => {
  const db = fresh();
  run(db, {
    op: 'insert', table: 'patients',
    values: { full_name: 'Алиев А.', mrn: 'P-5', phone: '998900000021', phone_local: '000000000' },
  });
  assert.equal(keyOf(db, 'P-5'), '900000021', 'значение из запроса должно быть проигнорировано');
  db.close();
});

// Главная страховка: если однажды появится второй путь записи и он про ключ не
// узнает, ключ обязан стать «не посчитан», а не остаться от старого номера.
test('запись в обход компилятора помечает ключ несосчитанным, а не оставляет старый', () => {
  const db = fresh();
  run(db, { op: 'insert', table: 'patients', values: { full_name: 'Алиев А.', mrn: 'P-6', phone: '998900000021' } });
  assert.equal(keyOf(db, 'P-6'), '900000021');

  // Так сделал бы код, который про phone_local не знает.
  db.prepare("UPDATE patients SET phone = '998934445566' WHERE mrn = 'P-6'").run();
  assert.equal(keyOf(db, 'P-6'), null, 'старый ключ обязан быть сброшен');

  assert.equal(repairPhoneKeys(db).filled, 1);
  assert.equal(keyOf(db, 'P-6'), '934445566', 'досчёт при старте чинит');
  db.close();
});

test('досчёт идемпотентен и не трогает уже посчитанное', () => {
  const db = fresh();
  run(db, { op: 'insert', table: 'patients', values: { full_name: 'Алиев А.', mrn: 'P-7', phone: '998900000021' } });
  assert.equal(pendingPhoneKeys(db), 0);
  assert.equal(repairPhoneKeys(db).filled, 0, 'считать нечего');
  assert.equal(keyOf(db, 'P-7'), '900000021');
  db.close();
});

test('карточки без телефона получают пустой ключ и в поиск не попадают', () => {
  const db = fresh();
  db.prepare("INSERT INTO patients (full_name, mrn, phone) VALUES ('Без номера','P-8','')").run();
  db.prepare("INSERT INTO patients (full_name, mrn, phone) VALUES ('Мусор','P-9','—')").run();
  repairPhoneKeys(db);
  assert.equal(keyOf(db, 'P-8'), '');
  assert.equal(keyOf(db, 'P-9'), '', 'из «—» номера не выходит');
  assert.equal(phoneKey('—'), '');
  db.close();
});
