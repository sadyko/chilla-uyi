// FIN_LEDGER_V1 — старый текст статьи кассы → статья. Миграция 116 переводит
// старые строки на SQL, а tillCategoryFor — строки, которые предыдущая версия
// запишет после отката (category_id NULL). Перевод обязан совпадать.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb } from '../../db/connection.js';
import { migrate } from '../../db/migrate.js';
import { tillCategoryFor, LEGACY_TILL_TEXTS, TILL_CATEGORY } from './till-map.js';

const MIG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'db', 'migrations');

function beforeMigration() {
  const tmp = fs.mkdtempSync(path.join(process.env.TEMP || '/tmp', 'tillmap-'));
  try {
    for (const f of fs.readdirSync(MIG).filter((x) => x.endsWith('.sql') && x < '116')) {
      fs.copyFileSync(path.join(MIG, f), path.join(tmp, f));
    }
    const db = openDb(':memory:');
    migrate(db, tmp);
    return db;
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

// Каждый текст из списков кассы 1.2.0 (cashier-desk.js), тексты возврата и приёма
// старого депозита (deposits.js), и то, чего в списках нет.
const UNKNOWN = ['', ' ', 'Прочее', 'Что-то своё', 'Реклама', 'инкассация', 'ИНКАССАЦИЯ', '  Инкассация  ',
  'Инкассация.', 'Аренда помещения (фотограф)', 'Возврат', 'Депо', 'Возврат депозита', 'Возврат депозита #12',
  'Депозит DEP-000045', 'Депозиты пациентов', 'Заработная плата', 'Хозяйственные расходы ', 'Аренда\t', 'x'.repeat(200)];

test('tillCategoryFor = SQL миграции 116 на каждом тексте, приход и расход', () => {
  const texts = [...new Set([...LEGACY_TILL_TEXTS, ...UNKNOWN])];
  const db = beforeMigration();
  db.prepare("INSERT INTO users (id, username, password_hash, full_name, role) VALUES (1,'k','x','Кассир Тестов','cashier')").run();
  const sh = db.prepare("INSERT INTO cash_shifts (cashier_id, opening_float, status) VALUES (1, 0, 'closed')").run().lastInsertRowid;
  const ins = db.prepare('INSERT INTO cash_movements (shift_id, kind, amount, article) VALUES (?, ?, 1, ?)');
  for (const t of texts) for (const k of ['in', 'out']) ins.run(sh, k, t);
  migrate(db, MIG);

  const rows = db.prepare('SELECT article, kind, category_id FROM cash_movements').all();
  assert.equal(rows.length, texts.length * 2);
  const off = rows.filter((r) => r.category_id !== tillCategoryFor(r.article, r.kind))
    .map((r) => `«${r.article}» ${r.kind}: SQL ${r.category_id}, функция ${tillCategoryFor(r.article, r.kind)}`);
  assert.deepEqual(off, []);
  db.close();
});

test('tillCategoryFor: перевод по таблице §3', () => {
  const db = openDb(':memory:'); migrate(db);
  const name = (article, kind) => db.prepare('SELECT name FROM fin_categories WHERE id = ?').get(tillCategoryFor(article, kind)).name;
  assert.equal(name('Хозяйственные расходы', 'out'), 'Хозяйственные товары');
  assert.equal(name('Закуп медикаментов', 'out'), 'Медицинские расходники');
  assert.equal(name('Коммунальные платежи', 'out'), 'Коммунальные услуги');
  assert.equal(name('Канцелярия', 'out'), 'Канцтовары');
  assert.equal(name('Зарплата / аванс', 'out'), 'Заработная плата');
  assert.equal(name('Аренда помещений', 'in'), 'Прочие поступления');
  assert.equal(name('Возврат депозита DEP-000001', 'out'), 'Депозиты пациентов');
  assert.equal(name('Депозит DEP-000001', 'in'), 'Депозиты пациентов');
  for (const same of ['Аренда', 'Транспорт', 'Инкассация', 'Трансфер в казначейство', 'Спонсорская помощь',
    'Продажа ТМЦ / имущества', 'Поступление от партнёра', 'Возврат подотчётных средств']) {
    assert.equal(name(same, 'out'), same);
    assert.equal(name(same, 'in'), same);
  }
  assert.equal(name('Прочее', 'in'), 'Прочие поступления');
  assert.equal(name('Прочее', 'out'), 'Прочие расходы');
  assert.equal(name('Новый текст', 'in'), 'Прочие поступления');
  assert.equal(name(null, 'out'), 'Прочие расходы');
  db.close();
});

test('TILL_CATEGORY: id статей совпадают с посевом миграции 116 — и после переименования', () => {
  const db = openDb(':memory:'); migrate(db);
  const seedName = {
    household: 'Хозяйственные товары', medical: 'Медицинские расходники', utilities: 'Коммунальные услуги',
    stationery: 'Канцтовары', rent: 'Аренда', transport: 'Транспорт', sponsorship: 'Спонсорская помощь',
    asset_sale: 'Продажа ТМЦ / имущества', partner: 'Поступление от партнёра', other_in: 'Прочие поступления',
    other_out: 'Прочие расходы', salary: 'Заработная плата', deposits: 'Депозиты пациентов',
    collection: 'Инкассация', treasury: 'Трансфер в казначейство', return: 'Возврат подотчётных средств',
  };
  assert.deepEqual(Object.keys(TILL_CATEGORY).sort(), Object.keys(seedName).sort());
  for (const [k, id] of Object.entries(TILL_CATEGORY)) {
    assert.equal(db.prepare('SELECT name FROM fin_categories WHERE id = ?').get(id).name, seedName[k], k);
  }
  // Переименование статьи перевод не ломает: функция смотрит на id, не на имя.
  db.prepare("UPDATE fin_categories SET name = 'Инкассация в банк' WHERE system_code = 'till_collection'").run();
  assert.equal(db.prepare('SELECT system_code FROM fin_categories WHERE id = ?').get(tillCategoryFor('Инкассация', 'out')).system_code,
    'till_collection');
  db.close();
});
