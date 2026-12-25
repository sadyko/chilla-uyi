// CASH_DEPOSIT_V1 — у каждой новой надписи «Внести» (депозит пациента или без
// пациента), списка «Без пациента», окна «Прикрепить к пациенту», строк X-отчёта и
// «Отчёта кассира» и у новых отказов сервера есть en и uz. Те же проверки, что в
// fin-shift-strings.test.mjs; экраны по-английски рисует cash-deposit-desk.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { STRINGS } from '../i18n-strings.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const source = fs.readFileSync(path.join(HERE, '..', 'i18n-strings.js'), 'utf8');
const ROOT = path.join(HERE, '..', '..', '..', '..');

const DESK = 'public/js/admin/views/cashier-desk.js';
const HUB = 'public/js/admin/views/reports-hub.js';
const REP = 'server/services/rpc/cashier-report.js';
const DEP = 'server/services/rpc/deposits.js';
const MIG = 'server/db/migrations/119_cash_deposit.sql';

// Надпись → файлы, где она стоит буква в букву.
const WHERE = {
  'Нет курса доллара — депозит в долларах не принять. Курс вписывают в «Финансы → Курс доллара».': [DEP],
  'Депозит без пациента не найден — обновите список.': [DEP],
  'Депозит уже прикреплён к пациенту.': [DEP],
  'Укажите сумму больше нуля.': [DEP, DESK],
  'Доллары — целое число от 1 до 100 000.': [DEP],
  'Прочий приход': [DESK],
  'Депозит пациента': [DESK],
  'Пациент (необязательно)': [DESK],
  'Деньги лягут на депозит пациента: счёт и оплата появятся в «Приёме оплат».': [DESK],
  'Без пациента деньги лягут в кассу как «Депозит без пациента» — прикрепить к пациенту можно позже.': [DESK],
  'Депозит {no} — на балансе пациента': [DESK],
  'Депозит без пациента внесён в кассу': [DESK],
  'БЕЗ ПАЦИЕНТА': [DESK],
  'Деньги без пациента лежат в кассе. Прикрепите их к пациенту — они лягут на его депозит.': [DESK],
  'Депозитов без пациента нет.': [DESK],
  'Прикрепить к пациенту': [DESK],
  'Прикрепить депозит к пациенту': [DESK],
  'Прикрепить': [DESK],
  'Деньги уже в кассе: на депозит пациента они лягут оплатой в вашей смене, а остаток кассы не изменится.': [DESK],
  'Депозит {no} прикреплён к пациенту': [DESK],
  'Принял': [REP],
  'Прикреплён': [REP],
  'Депозиты без пациента': [HUB],
  // Имена системных статей 119: их показывают «Финансы» и «Статьи» кассы.
  'Депозит без пациента': [MIG, DESK],
  'Депозит прикреплён к пациенту': [MIG],
  'Депозиты без пациента ({n})': [DESK],
  'Депозиты прикреплены к пациентам ({n})': [DESK],
  'в т. ч. депозиты без пациента {n}': [DESK],
  '{n} шт.': [HUB],
  // EASYMED_REVIEW final-fix F1 — «Отменить» депозит без пациента (cash_deposit_cancel).
  'Депозит без пациента уже отменён.': [DEP],
  'В кассе нет такой суммы — отменить этот депозит нельзя.': [DEP],
  'Отменить депозит без пациента': [DESK],
  'Деньги выйдут из кассы изъятием под статьёй «Депозит без пациента» — это не расход. Ошиблись в сумме — отмените и внесите заново.': [DESK],
  'Отменить депозит': [DESK],
  'Депозит без пациента отменён': [DESK],
};
const NEW = Object.keys(WHERE);
const slots = (s) => (String(s).match(/\{\w+\}/g) || []).sort().join(',');

test('новые надписи переведены', () => {
  for (const s of NEW) {
    assert.ok(STRINGS[s], 'нет строки: ' + s);
    assert.equal(STRINGS[s].ru, s, 'ru должен совпадать с ключом: ' + s);
    assert.ok(STRINGS[s].en && STRINGS[s].uz, 'нет en/uz: ' + s);
    assert.notEqual(STRINGS[s].en, s, 'en не переведён: ' + s);
  }
});

test('в шаблонах те же {поля}, что в русском ключе', () => {
  for (const s of NEW) {
    assert.equal(slots(STRINGS[s].en), slots(s), 'en: ' + s);
    assert.equal(slots(STRINGS[s].uz), slots(s), 'uz: ' + s);
  }
});

test('каждый новый ключ определён в словаре один раз', () => {
  for (const s of NEW) {
    const n = source.split(JSON.stringify(s) + ':').length - 1;
    assert.equal(n, 1, 'ключ встречается ' + n + ' раз: ' + s);
  }
});

test('узбекский — латиницей со знаками ʻ и ʼ, без прямого апострофа', () => {
  for (const s of NEW) {
    const uz = STRINGS[s].uz;
    assert.ok(!/['`’‘]/.test(uz), 'прямой апостроф в uz: ' + uz);
    assert.ok(!/[А-Яа-яЁё]/.test(uz), 'кириллица в uz: ' + uz);
  }
});

// Ключ — ровно та строка, что стоит в коде: переформулировали надпись — словарь
// перестал её находить, и экран снова русский.
test('новые надписи стоят в коде буква в букву', () => {
  for (const s of NEW) {
    for (const file of WHERE[s]) {
      const src = fs.readFileSync(path.join(ROOT, file), 'utf8');
      assert.ok(src.includes("'" + s + "'"), file + ': нет надписи ' + s);
    }
  }
});
