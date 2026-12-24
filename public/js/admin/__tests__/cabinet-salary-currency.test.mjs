// PAYROLL_V1 — кабинет врача показывает оклад в валюте оклада (users.salary_currency).
// Сумовой оклад — как раньше; оклад в $ с сумовым гонораром не складывается.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { salaryCurrency, periodTotal, fixedMonthText, usdSalaryTotalText } from '../views/salary-money.js';
import { openDb } from '../../../../server/db/connection.js';
import { migrate } from '../../../../server/db/migrate.js';
import { compile } from '../../../../server/db/query-compiler.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SRC = fs.readFileSync(path.join(HERE, '..', 'views', 'consultation.js'), 'utf8');
const flat = (s) => s.replace(/[\s\u00a0\u202f]+/g, ' ');

test('валюта оклада: доллары только явно, иначе сумы', () => {
    assert.equal(salaryCurrency({ salary_currency: 'USD' }), 'USD');
    for (const d of [{ salary_currency: 'UZS' }, {}, null, { salary_currency: 'usd' }]) assert.equal(salaryCurrency(d), 'UZS');
});

test('итог периода: у сумового оклада — как было, у оклада в $ — только сумовая часть', () => {
    const base = { fixed: 1000, variable: 300, variableAll: 500 };
    assert.deepEqual(periodTotal({ ...base, type: 'fixed', currency: 'UZS' }), { total: 1000, fixed_in_total: true });
    assert.deepEqual(periodTotal({ ...base, type: 'fix_plus_kpi', currency: 'UZS' }), { total: 1300, fixed_in_total: true });
    assert.deepEqual(periodTotal({ ...base, type: 'percentage', currency: 'UZS' }), { total: 500, fixed_in_total: false });
    assert.deepEqual(periodTotal({ ...base, type: '', currency: 'UZS' }), { total: 500, fixed_in_total: false });
    assert.deepEqual(periodTotal({ ...base, type: 'fixed', currency: 'USD' }), { total: 0, fixed_in_total: true });
    assert.deepEqual(periodTotal({ ...base, type: 'fix_plus_kpi', currency: 'USD' }), { total: 300, fixed_in_total: true });
    assert.deepEqual(periodTotal({ ...base, type: 'percentage', currency: 'USD' }), { total: 500, fixed_in_total: false });
});

test('надписи: оклад в своей валюте, итог при окладе в $ — две части', () => {
    assert.equal(flat(fixedMonthText({ salary_fixed: 700, salary_currency: 'USD' })), '700 USD / month');
    assert.equal(flat(fixedMonthText({ salary_fixed: 3000000 })), '3 000 000 UZS / month');
    assert.equal(flat(usdSalaryTotalText({ fixed: 700, total: 150000, fixed_in_total: true })), '700 USD + 150 000 UZS');
    assert.equal(flat(usdSalaryTotalText({ fixed: 700, total: 0, fixed_in_total: true })), '700 USD');
    assert.equal(flat(usdSalaryTotalText({ fixed: 700, total: 90000, fixed_in_total: false })), '90 000 UZS');
    assert.equal(flat(usdSalaryTotalText({ fixed: 0, total: 0, fixed_in_total: true })), '0 UZS');
});

test('кабинет читает salary_currency и считает итог одним правилом', () => {
    const sel = SRC.match(/from\('users'\)\s*\.select\('([^']+)'\)/);
    assert.ok(sel, 'нет запроса врачей кабинета');
    const cols = sel[1].split(',').map((c) => c.trim());
    assert.equal(cols.indexOf('salary_currency'), cols.indexOf('salary_fixed') + 1, 'salary_currency рядом с salary_fixed');
    // запрос кабинета проходит проекцию users как есть (врач — тот, кто его шлёт)
    const db = openDb(':memory:'); migrate(db);
    const c = compile({ table: 'users', op: 'select', columns: sel[1], filters: [{ col: 'active', op: 'eq', val: true }] },
        { id: 2, role: 'doctor', extra_roles: [] });
    assert.doesNotThrow(() => db.prepare(c.sql).all(...c.params));
    db.close();
    assert.match(SRC, /periodTotal\(\{/);
    assert.match(SRC, /fixedMonthText\(doc\)/);
    // три места, где печатается итог, знают про оклад в $
    assert.equal((SRC.match(/usdSalaryTotalText\(salary\)/g) || []).length, 3);
    assert.ok(!/salary_fixed \|\| 0\)\.toLocaleString\('ru-RU'\) \+ ' UZS \/ month'/.test(SRC), 'оклад больше не подписан сумами всегда');
});
