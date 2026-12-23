// USD_PAY_V1 — перепечатка чека по оплаченному в долларах счёту (карточка пациента,
// «Печать чека» в кассе): способ называется «Доллары», а не «usd», и на первом чеке
// стоит строка «Получено $… по курсу … = … сум, сдача … сум» из записанных платежей.

import { test } from 'node:test';
import assert from 'node:assert';
import { printInvoiceCheck } from '../views/receipt-print.js';

const q = (rows) => {
  const b = {
    select: () => b, eq: () => b, in: () => b,
    single: async () => ({ data: Array.isArray(rows) ? rows[0] : rows, error: null }),
    then: (res) => res({ data: rows, error: null }),
  };
  return b;
};
async function reprint(payments) {
  const tables = {
    invoices: { id: 1, invoice_number: 'INV-1', subtotal: 1100000, discount_amount: 0, total_amount: 1100000, paid_amount: 1100000, patient_id: 1 },
    invoice_items: [{ id: 10, description: 'Приём', quantity: 1, unit_price: 1100000, total: 1100000 }],
    patients: { full_name: 'Тестов', mrn: '1', date_of_birth: null, gender: '' },
    payments,
    visit_services: [],
  };
  const supabase = { from: (t) => q(tables[t]), rpc: async () => ({ data: [], error: null }) };
  let sheet = null;
  const res = await printInvoiceCheck({ supabase, printableSheet: (s) => { sheet = s; }, invoiceId: 1 });
  assert.equal(res.ok, true);
  return sheet.dataList[0];
}
const sp = (s) => String(s).replace(/\u00a0/g, ' ');

test('перепечатка: доллары — строка про получено, курс и сдачу', async () => {
  const c = await reprint([{ method: 'usd', amount: 1100000, usd_amount: 100, fx_rate: 12000, change_uzs: 100000 }]);
  assert.equal(sp(c.payMethod), 'Получено $100 по курсу 12 000 = 1 200 000 сум, сдача 100 000 сум');
  assert.equal(c.method, 'Доллары', 'способ — по-русски, не «usd»');
});

test('перепечатка: старый платёж «usd» без цифр — просто «Доллары»', async () => {
  const c = await reprint([{ method: 'usd', amount: 1100000 }]);
  assert.equal(c.payMethod, 'Доллары');
});

test('перепечатка: обычная оплата не изменилась', async () => {
  const c = await reprint([{ method: 'cash', amount: 1100000 }]);
  assert.equal(c.payMethod, 'Наличные');
  assert.equal(c.method, 'Наличные');
});
