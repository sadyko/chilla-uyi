// FIN_ROLE_V1 (mig 115) — роль «Финансист» и закрытый дашборд.
//
// «Дашборд» перестал быть разделом из «Настройки → Роли»: его видят только
// администратор и финансист (постоянное правило hasAnyRole(user, FIN_ROLES)).
// Миграция заводит строку прав финансиста и вычищает 'dashboard' из строк
// остальных ролей, не трогая всё прочее, что в них записано.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb } from '../connection.js';
import { migrate } from '../migrate.js';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const SQL = fs.readFileSync(path.join(DIR, '115_finance_role.sql'), 'utf8');
const raw = (db, role) => db.prepare('SELECT permissions FROM role_permissions WHERE role = ?').get(role).permissions;
const perms = (db, role) => JSON.parse(raw(db, role));

// Прогнать на db только те миграции, имя которых пропускает keep: копия во
// временную папку и migrate(db, tmp), так что schema_migrations записывает их
// так же, как на рабочей базе.
function migrateOnly(db, keep) {
  const tmp = fs.mkdtempSync(path.join(process.env.TEMP || '/tmp', 'mig115-'));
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

// Тесты проверяют ровно 115: 116 и дальше, когда они появятся, сюда не попадают
// и строк ролей под тестом не меняют.
const beforeMigration = () => migrateOnly(openDb(':memory:'), (x) => x < '115');   // ДО 115
const apply115 = (db) => migrateOnly(db, (x) => x <= '115_finance_role.sql');      // до 115 включительно
const fresh115 = () => apply115(openDb(':memory:'));                               // новая установка на 115

test('115: тесты доводят базу ровно до 115', () => {
  const db = fresh115();
  assert.deepEqual(db.prepare("SELECT name FROM schema_migrations WHERE name >= '115' ORDER BY name").all().map((r) => r.name),
    ['115_finance_role.sql']);
  db.close();
});

test('115: у финансиста своя строка — «Отчёты» на просмотр', () => {
  const db = fresh115();
  assert.deepEqual(perms(db, 'finance'), { sections: ['reports-hub'], levels: { 'reports-hub': 'viewer' } });
  db.close();
});

test('115: «Дашборд» остался только у администратора', () => {
  const db = fresh115();
  for (const { role, permissions } of db.prepare('SELECT role, permissions FROM role_permissions').all()) {
    const p = JSON.parse(permissions);
    if (role === 'admin') {
      assert.ok(p.sections.includes('dashboard'), 'админ свой ключ сохраняет');
      continue;
    }
    assert.ok(!p.sections.includes('dashboard'), role + ': dashboard в sections');
    assert.ok(!('dashboard' in (p.levels || {})), role + ': dashboard в levels');
  }
  db.close();
});

const tryParse = (s) => { try { return JSON.parse(s); } catch { return undefined; } };

// Чего ждать от строки роли после 115: тот же JSON без 'dashboard' в sections и levels.
function withoutDashboard(p) {
  const out = { ...p };
  if (Array.isArray(out.sections)) out.sections = out.sections.filter((s) => s !== 'dashboard');
  if (out.levels && typeof out.levels === 'object') {
    out.levels = { ...out.levels };
    delete out.levels.dashboard;
  }
  return out;
}

test('115: каждая строка ролей — как до миграции, только без «Дашборда»', () => {
  const db = beforeMigration();
  const snapshot = db.prepare('SELECT role, permissions FROM role_permissions ORDER BY role').all();
  assert.ok(snapshot.some((r) => r.role !== 'admin' && Array.isArray(tryParse(r.permissions)?.sections)
    && tryParse(r.permissions).sections.includes('dashboard')), 'в снимке есть что вычищать');
  assert.equal(snapshot.some((r) => r.role === 'finance'), false, 'строки финансиста до 115 нет');
  apply115(db);

  const after = new Map(db.prepare('SELECT role, permissions FROM role_permissions').all().map((r) => [r.role, r.permissions]));
  for (const { role, permissions } of snapshot) {
    const p = tryParse(permissions);
    if (role === 'admin' || p === undefined) {
      assert.equal(after.get(role), permissions, role + ': как была');
      continue;
    }
    // остальное у роли на месте и в прежнем порядке
    assert.deepEqual(tryParse(after.get(role)), withoutDashboard(p), role);
  }
  assert.deepEqual([...after.keys()].sort(), [...snapshot.map((r) => r.role), 'finance'].sort(), 'добавлена только строка финансиста');
  assert.deepEqual(perms(db, 'finance'), { sections: ['reports-hub'], levels: { 'reports-hub': 'viewer' } });
  db.close();
});

test('115: уровень «Дашборда» без самого раздела — уровень уходит, sections как были', () => {
  const db = beforeMigration();
  db.prepare('UPDATE role_permissions SET permissions = ? WHERE role = ?')
    .run(JSON.stringify({ sections: ['labs', 'queue'], levels: { labs: 'admin', dashboard: 'viewer' } }), 'lab');
  apply115(db);
  assert.deepEqual(perms(db, 'lab'), { sections: ['labs', 'queue'], levels: { labs: 'admin' } });
  db.close();
});

test('115: на рабочей базе — свои настройки ролей, patient_tabs и битый JSON переживают миграцию', () => {
  const db = beforeMigration();
  db.prepare('UPDATE role_permissions SET permissions = ? WHERE role = ?').run(JSON.stringify({
    sections: ['labs', 'dashboard', 'patients', 'queue'],
    levels: { labs: 'admin', dashboard: 'editor', patients: 'viewer' },
    patient_tabs: { billing: 'none' },
  }), 'nurse');
  db.prepare('UPDATE role_permissions SET permissions = ? WHERE role = ?')
    .run('{"sections":["dashboard"],"levels":{"dashboard":"viewer"}}', 'lab');
  db.prepare('UPDATE role_permissions SET permissions = ? WHERE role = ?').run('{битый json', 'callcenter');
  apply115(db);

  assert.deepEqual(perms(db, 'nurse'), {
    sections: ['labs', 'patients', 'queue'],
    levels: { labs: 'admin', patients: 'viewer' },
    patient_tabs: { billing: 'none' },
  });
  assert.deepEqual(perms(db, 'lab'), { sections: [], levels: {} }, 'пустой список — [], не NULL');
  assert.equal(raw(db, 'callcenter'), '{битый json', 'битая строка — как была');
  assert.ok(perms(db, 'admin').sections.includes('dashboard'));
  assert.deepEqual(perms(db, 'finance').sections, ['reports-hub']);
  db.close();
});

test('115: строку финансиста, если она уже есть, миграция не перезаписывает', () => {
  const db = beforeMigration();
  db.prepare('INSERT INTO role_permissions (role, permissions) VALUES (?, ?)')
    .run('finance', '{"sections":["reports-hub","inventory"],"levels":{"reports-hub":"admin","inventory":"viewer"}}');
  apply115(db);
  assert.deepEqual(perms(db, 'finance').sections, ['reports-hub', 'inventory']);
  db.close();
});

test('115: повторный прогон ничего не меняет', () => {
  const db = fresh115();
  const before = db.prepare('SELECT role, permissions FROM role_permissions ORDER BY role').all();
  db.exec(SQL);
  db.exec(SQL);
  assert.deepEqual(db.prepare('SELECT role, permissions FROM role_permissions ORDER BY role').all(), before);
  db.close();
});
