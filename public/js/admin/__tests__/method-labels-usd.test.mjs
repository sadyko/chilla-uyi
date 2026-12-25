// USD_PAY_V1 — у способа оплаты «usd» должна быть подпись везде, где экран печатает
// способ словами. Забытая копия карты способов печатала «usd» на чеке и в карточке
// пациента. Тест обходит весь public/js: любая карта «способ → подпись» (ключи cash
// и acquiring в одном объекте) обязана знать 'usd' — или это общая карта.

import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');   // public/js
function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'vendor' || e.name === '__tests__' || e.name === 'node_modules') continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (/\.m?js$/.test(e.name) && !/\.test\./.test(e.name)) out.push(p);
  }
  return out;
}

// «{ cash: 'Наличные', … acquiring: … }» — объект, где есть и cash, и acquiring.
const MAP = /\{[^{}]*\bcash\s*:\s*['"][^'"]*['"][^{}]*\bacquiring\s*:\s*['"][^'"]*['"][^{}]*\}/g;

test('каждая карта «способ → подпись» знает usd', () => {
  const bad = [];
  let seen = 0;
  for (const file of walk(ROOT)) {
    const src = fs.readFileSync(file, 'utf8');
    for (const m of src.matchAll(MAP)) {
      seen++;
      if (!/\busd\s*:/.test(m[0])) bad.push(path.relative(ROOT, file) + ': ' + m[0].replace(/\s+/g, ' ').slice(0, 90));
    }
  }
  // METHOD_RU_WALLET_V1 (cashier-5) — своя копия кассы (cashier-desk.js) убрана в пользу
  // общей карты, поэтому карта осталась одна: shared/payment-methods.js.
  assert.ok(seen >= 1, 'проверка нашла карты способов (иначе регулярка устарела): ' + seen);
  assert.deepEqual(bad, [], 'карты без usd:\n' + bad.join('\n'));
});

test('печатающие экраны берут общую карту или свою с usd', () => {
  for (const f of ['admin/views/receipt-print.js', 'admin/views/patient-card.js', 'admin/views/cashier-desk.js']) {
    const src = fs.readFileSync(path.join(ROOT, f), 'utf8');
    assert.match(src, /import \{[^}]*METHOD_RU[^}]*\} from '[./]*\/shared\/payment-methods\.js\?v=wc1'/, f + ' берёт общую карту (тот же адрес, что у кассы)');
  }
});
