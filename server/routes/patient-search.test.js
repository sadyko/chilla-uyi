// PATIENT_SEARCH_TOKENS_V1 / _DOB_V1 — поиск пациента через настоящий /api/db.
//
// Клиентский разбор строки проверен отдельно; здесь проверяется то, что из него
// получается в SQL: OR-группа по трём полям на каждое слово, И между словами.
// Именно эта часть была сломана — прежний поиск умел только непрерывную
// подстроку full_name, а по ID и телефону не искал вовсе, хотя обещал в
// плейсхолдере.

import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../db/connection.js';
import { migrate } from '../db/migrate.js';
import { hashPassword } from '../services/auth.js';
import { createApp } from '../app.js';
import { repairPhoneKeys } from '../db/phone-key.js';   // PHONE_KEY_V1
import { phoneSearchKey } from '../../public/js/admin/patient-search.js';

// Люди, номера карт, телефоны и даты выдуманы. Взято с картотеки только то,
// что важно поиску: узбекские буквы и отчества на «ўғли» / «қизи», однофамильцы
// (Тестов / Тестова), тёзки, родившиеся в один день, фамилия, которая сидит в
// чужом отчестве (Образцов / Образцовна).
const PEOPLE = [
  ['Тестов Демобек Синовбек Ўғли',      'P-26-99002', '998940000031', '2000-01-01'],
  ['Ўрнакова Пациентка Намунабек Қизи', 'P-26-99001', '998900000032', '1990-01-01'],
  ['Ғояева Намуна Синововна',           'P-26-99000', '998910000033', '1970-01-01'],
  ['Тестова Пациентка Образцовна',      'P-26-98990', '998900000021', '1990-01-01'],
  // PHONE_KEY_V1 — половина картотеки записана с плюсом и пробелами: так в базе
  // и бывает, это два разных источника (старая выгрузка и форма регистрации).
  ['Образцов Пример Синович',           'P-26-98980', '+998 95 000 00 20', '1980-01-01'],
  ['Ҳужжатова Синовгуль Примеровна',    'P-26-98970', '+998 90 000 00 32', '1975-01-01'],
];

function startServer() {
  const db = openDb(':memory:');
  migrate(db);
  db.prepare('INSERT INTO users (username, password_hash, full_name, role) VALUES (?,?,?,?)')
    .run('reg', hashPassword('password1'), 'Регистратор', 'registrar');
  for (const [full_name, mrn, phone, dob] of PEOPLE) {
    db.prepare('INSERT INTO patients (full_name, mrn, phone, date_of_birth) VALUES (?,?,?,?)').run(full_name, mrn, phone, dob);
  }
  // Карточки заведены сырым INSERT, в обход компилятора, который считает ключ
  // сам, — досчитываем так же, как это делает старт сервера.
  repairPhoneKeys(db);
  return new Promise((resolve) => {
    const server = createApp(db).listen(0, '127.0.0.1', () => {
      resolve({ db, server, base: `http://127.0.0.1:${server.address().port}` });
    });
  });
}
async function login(base) {
  const res = await fetch(base + '/api/auth/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'reg', password: 'password1' }),
  });
  assert.equal(res.status, 200);
  return res.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
}
// Exactly what data.js builds: one .or() group per word.
async function search(base, cookie, words, dob) {
  const filters = words.map((w) => ({ or: [
    { col: 'full_name', op: 'ilike', val: `%${w}%` },
    { col: 'mrn',       op: 'ilike', val: `%${w}%` },
    { col: 'phone',     op: 'ilike', val: `%${w}%` },
  ] }));
  if (dob) filters.push({ col: 'date_of_birth', op: 'eq', val: dob });
  const res = await fetch(base + '/api/db', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({ table: 'patients', op: 'select', columns: '*', filters }),
  });
  const json = await res.json().catch(() => ({}));
  assert.equal(res.status, 200, JSON.stringify(json));
  return (json.data || []).map((p) => p.full_name);
}

test('кусок фамилии + кусок имени находит пациента', async (t) => {
  const { db, server, base } = await startServer();
  t.after(() => { server.close(); db.close(); });
  const cookie = await login(base);

  const found = await search(base, cookie, ['Тес', 'Дем']);

  assert.deepEqual(found, ['Тестов Демобек Синовбек Ўғли'],
    'прежний поиск искал «Тес Дем» одной подстрокой и не находил никого');
});

test('порядок слов не важен — фамилию и имя часто путают местами', async (t) => {
  const { db, server, base } = await startServer();
  t.after(() => { server.close(); db.close(); });
  const cookie = await login(base);
  assert.deepEqual(await search(base, cookie, ['Дем', 'Тес']), ['Тестов Демобек Синовбек Ўғли']);
});

// И между словами: одно «Тес» даёт двух однофамильцев, «Тес Дем» — одного.
test('каждое слово сужает выборку', async (t) => {
  const { db, server, base } = await startServer();
  t.after(() => { server.close(); db.close(); });
  const cookie = await login(base);
  assert.equal((await search(base, cookie, ['Тес'])).length, 2);
  assert.equal((await search(base, cookie, ['Тес', 'Пациентка'])).length, 1);
});

test('поиск по номеру карты и по телефону — то, что обещает плейсхолдер', async (t) => {
  const { db, server, base } = await startServer();
  t.after(() => { server.close(); db.close(); });
  const cookie = await login(base);
  assert.deepEqual(await search(base, cookie, ['99001']), ['Ўрнакова Пациентка Намунабек Қизи']);
  assert.deepEqual(await search(base, cookie, ['9100000']), ['Ғояева Намуна Синововна']);
});

test('дата рождения находит тёзок и сужается вместе с именем', async (t) => {
  const { db, server, base } = await startServer();
  t.after(() => { server.close(); db.close(); });
  const cookie = await login(base);

  const sameDay = await search(base, cookie, [], '1990-01-01');
  assert.equal(sameDay.length, 2, 'в один день родились двое');
  assert.deepEqual(await search(base, cookie, ['Пациентка'], '1990-01-01').then(r => r.sort()),
    ['Ўрнакова Пациентка Намунабек Қизи', 'Тестова Пациентка Образцовна']);
  assert.deepEqual(await search(base, cookie, ['Тес'], '1990-01-01'), ['Тестова Пациентка Образцовна']);
});


// --- PHONE_KEY_V1 — поиск по номеру телефона ---------------------------------
//
// Это и было главной жалобой: номер в базе записан по-разному, и поиск находил
// только те карточки, чьё написание случайно совпало с набранным. Здесь
// проверяется, что написание больше не имеет значения.

// То, что строит data.js для цифрового запроса.
async function searchPhone(base, cookie, typed) {
  const key = phoneSearchKey(typed);
  const or = [
    { col: 'full_name', op: 'ilike', val: `%${typed}%` },
    { col: 'mrn',       op: 'ilike', val: `%${typed}%` },
    { col: 'phone',     op: 'ilike', val: `%${typed}%` },
  ];
  if (key) or.push({ col: 'phone_local', op: 'like', val: key + '%' });
  const res = await fetch(base + '/api/db', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({ table: 'patients', op: 'select', columns: '*', filters: [{ or }] }),
  });
  const json = await res.json().catch(() => ({}));
  assert.equal(res.status, 200, JSON.stringify(json));
  return (json.data || []).map((p) => p.full_name).sort();
}

test('номер, записанный с пробелами, находится набранным подряд', async (t) => {
  const { db, server, base } = await startServer();
  t.after(() => { server.close(); db.close(); });
  const cookie = await login(base);

  // В базе «+998 95 000 00 20» — раньше такой запрос не находил ничего.
  for (const typed of ['998950000020', '950000020', '0950000020']) {
    assert.deepEqual(await searchPhone(base, cookie, typed), ['Образцов Пример Синович'], typed);
  }
});

test('номер, записанный подряд, находится и по частям', async (t) => {
  const { db, server, base } = await startServer();
  t.after(() => { server.close(); db.close(); });
  const cookie = await login(base);

  // В базе «998940000031».
  for (const typed of ['998940000031', '940000031', '94000']) {
    assert.deepEqual(await searchPhone(base, cookie, typed), ['Тестов Демобек Синовбек Ўғли'], typed);
  }
});

// Два человека с одинаковым номером в РАЗНОМ написании — регистратура должна
// увидеть обоих, иначе заведёт третью карточку тому же человеку.
test('одинаковый номер в разных написаниях находит обе карточки', async (t) => {
  const { db, server, base } = await startServer();
  t.after(() => { server.close(); db.close(); });
  const cookie = await login(base);

  // '998900000032' и '+998 90 000 00 32' — один номер, два написания.
  assert.deepEqual(await searchPhone(base, cookie, '998900000032'),
    ['Ўрнакова Пациентка Намунабек Қизи', 'Ҳужжатова Синовгуль Примеровна']);
});

test('поиск по фамилии от нового условия не пострадал', async (t) => {
  const { db, server, base } = await startServer();
  t.after(() => { server.close(); db.close(); });
  const cookie = await login(base);

  // «Образцов» сидит и в отчестве «Образцовна» — обе карточки верны.
  assert.deepEqual(await searchPhone(base, cookie, 'Образцов'),
    ['Образцов Пример Синович', 'Тестова Пациентка Образцовна']);
});

// Ключ считает сервер. Если бы его можно было задать запросом, поиск уводился
// бы на чужую карточку — поэтому в белом списке на запись его нет.
test('ключ телефона нельзя записать через /api/db', async (t) => {
  const { db, server, base } = await startServer();
  t.after(() => { server.close(); db.close(); });
  const cookie = await login(base);

  const res = await fetch(base + '/api/db', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({ table: 'patients', op: 'insert',
      values: { full_name: 'Подставной', mrn: 'X-1', phone: '998911111111', phone_local: '940000031' } }),
  });
  assert.equal(res.status, 200);
  const row = db.prepare("SELECT phone_local FROM patients WHERE mrn = 'X-1'").get();
  assert.equal(row.phone_local, '911111111', 'сервер обязан посчитать ключ сам');
});
