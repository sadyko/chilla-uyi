// PATIENT_SEARCH_ORDER_V1 — почему регистратура «не находит» только что
// заведённого пациента.
//
// Поиск в окне госпитализации брал LIMIT 8 и НЕ задавал порядок. Компилятор
// (query-compiler.js) добавляет ORDER BY только когда был .order(), поэтому
// SQLite отдавал строки в порядке rowid — то есть САМЫЕ СТАРЫЕ карточки.
//
// На боевой базе 72 017 активных пациентов, и почти любой кусок узбекского
// имени встречается у сотен: «Абдул» — 1329 совпадений, «Мух» — 2996. Пациент,
// заведённый сегодня, стоит в конце этого списка и в восьмёрку не попадал
// НИКОГДА. Со стойки это выглядит как «часть пациентов видна, часть нет».
//
// Тест держит обе половины правила: свежая карточка обязана быть в выдаче, и
// выдача обязана быть ограничена (72 тысячи строк в выпадающий список не
// отдают). Одного ORDER BY мало — без лимита экран ляжет, без порядка не
// найдётся человек.

import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../db/connection.js';
import { migrate } from '../db/migrate.js';
import { hashPassword } from '../services/auth.js';
import { createApp } from '../app.js';

// Двадцать однофамильцев: восемь старых с запасом перекрывают лимит, и только
// двадцатый — тот, кого регистратор завёл минуту назад и ищет.
const NAMESAKES = 20;
const TARGET = 'Абдуллаев Бекзод Зафарович';

function startServer() {
  const db = openDb(':memory:');
  migrate(db);
  db.prepare('INSERT INTO users (username, password_hash, full_name, role) VALUES (?,?,?,?)')
    .run('reg', hashPassword('password1'), 'Регистратор', 'registrar');
  const ins = db.prepare('INSERT INTO patients (full_name, mrn) VALUES (?,?)');
  for (let i = 1; i < NAMESAKES; i++) ins.run(`Абдуллаев Однофамилец ${i}`, `P-OLD-${i}`);
  ins.run(TARGET, 'P-NEW-1');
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

async function query(base, cookie, body) {
  const res = await fetch(base + '/api/db', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({ table: 'patients', op: 'select', columns: 'id, mrn, full_name', ...body }),
  });
  const json = await res.json().catch(() => ({}));
  assert.equal(res.status, 200, JSON.stringify(json));
  return (json.data || []).map((p) => p.full_name);
}

const MATCH = [{ or: [
  { col: 'full_name', op: 'ilike', val: '%Абдул%' },
  { col: 'mrn',       op: 'ilike', val: '%Абдул%' },
] }];

// Сначала фиксируем саму ловушку: без порядка лимит режет с ХВОСТА, а не по
// релевантности. Если однажды компилятор начнёт сортировать сам, этот тест
// упадёт и скажет, что страховка ниже больше не нужна.
test('без ORDER BY лимит отдаёт самые старые карточки — свежей в выдаче нет', async (t) => {
  const { db, server, base } = await startServer();
  t.after(() => { server.close(); db.close(); });
  const cookie = await login(base);

  const found = await query(base, cookie, { filters: MATCH, limit: 8 });

  assert.equal(found.length, 8);
  assert.ok(!found.includes(TARGET),
    'так и выглядел баг: восемь старейших однофамильцев вместо нужного человека');
});

test('новые карточки идут первыми — только что заведённый пациент находится', async (t) => {
  const { db, server, base } = await startServer();
  t.after(() => { server.close(); db.close(); });
  const cookie = await login(base);

  const found = await query(base, cookie, {
    filters: MATCH, limit: 12, order: [{ col: 'id', asc: false }],   // компилятор ждёт asc, не ascending
  });

  assert.equal(found[0], TARGET, 'свежая карточка обязана быть первой');
  assert.ok(found.length <= 12, 'выдача остаётся ограниченной: 72 тысячи строк в список не отдают');
});

// ARCHIVED_PATIENTS_VISIBLE_V1 — карточка со снятой отметкой «активен» обязана
// НАХОДИТЬСЯ, иначе со стойки это неотличимо от «такого пациента нет», и
// регистратор заводит человеку вторую карточку.
//
// Порядок — только по свежести. Первая версия уводила архивных в конец
// («активные сначала»), и тест показал, чем это кончается: при лимите в 12
// строк и распространённой фамилии архивная карточка не попадала в выдачу
// вовсе — та же невидимость, только другим способом.
test('архивная карточка находится наравне с активными', async (t) => {
  const { db, server, base } = await startServer();
  t.after(() => { server.close(); db.close(); });
  const cookie = await login(base);
  db.prepare("INSERT INTO patients (full_name, mrn, active) VALUES ('Абдуллаев Архивный','P-ARCH-1',0)").run();

  const found = await query(base, cookie, {
    filters: MATCH, limit: 12, order: [{ col: 'id', asc: false }],
  });

  assert.equal(found[0], 'Абдуллаев Архивный',
    'самая свежая карточка первая, даже если она архивная');
  assert.ok(found.includes(TARGET), 'активные никуда не делись');
});
