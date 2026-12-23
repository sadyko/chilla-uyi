// COMPANY_REQUISITES_V1 — ИНН и юридическое название в PDF, которые бот
// отправляет пациенту.
//
// Браузер берёт их из doc_settings после входа (doc-settings.js); серверу,
// который собирает PDF для бота, они достаются оттуда же. Без этого документ
// из Telegram выходил без ИНН и юридического названия, а тот же документ,
// напечатанный в клинике, — с ними.
//
// Chrome здесь не нужен: проверяются настройки и HTML, из которого делается PDF.
// Значения реквизитов — заведомо выдуманные.

import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../db/connection.js';
import { migrate } from '../../db/migrate.js';
import { loadServerDocSettings } from './render.js';
import { buildSheetHtml } from '../../../public/js/shared/doc-render.js';

function seed({ legal = '', tax = '', branding = null } = {}) {
  const db = openDb(':memory:'); migrate(db);
  db.prepare("UPDATE doc_settings SET clinic_name = 'Тестовая клиника', legal_name = ?, tax_id = ? WHERE id = 1").run(legal, tax);
  if (branding) db.prepare('INSERT INTO doc_branding (company_id, settings) VALUES (1, ?)').run(JSON.stringify(branding));
  return db;
}
const ACT = { docNo: 'ACT-26-00001', patient: [['ФИО', 'Тестов Т.']], items: [{ name: 'Консультация', qty: 1, price: 100000 }], subtotal: 100000, total: 100000 };

test('PDF для бота несёт ИНН и юридическое название из «Компании»', () => {
  const db = seed({ legal: 'ООО «ТЕСТ»', tax: ' 000 000 000 ' });
  const s = loadServerDocSettings(db);
  assert.equal(s.legalName, 'ООО «ТЕСТ»');
  assert.equal(s.taxId, '000 000 000', 'пробелы по краям срезаны, как в браузере');
  const html = buildSheetHtml({ type: 'act', s, data: ACT });
  assert.ok(html.includes('ООО «ТЕСТ»'), 'юридическое название в подвале акта');
  assert.ok(html.includes('000 000 000'), 'и ИНН');
  db.close();
});

test('стёртый в «Компании» ИНН не доживает в старой копии конструктора', () => {
  const db = seed({ branding: { taxId: 'СТАРЫЙ ИНН', legalName: 'СТАРОЕ НАЗВАНИЕ' } });
  const s = loadServerDocSettings(db);
  assert.equal(s.taxId, '');
  assert.equal(s.legalName, '');
  assert.ok(!buildSheetHtml({ type: 'act', s, data: ACT }).includes('СТАРЫЙ ИНН'));
  db.close();
});

test('своя шапка конструктора остаётся своей', () => {
  const db = seed({ legal: 'ООО «ТЕСТ»', tax: '000 000 000', branding: { useCompanyIdentity: false, taxId: 'СВОЙ ИНН' } });
  const s = loadServerDocSettings(db);
  assert.equal(s.taxId, 'СВОЙ ИНН');
  assert.ok(!s.legalName);
  db.close();
});
