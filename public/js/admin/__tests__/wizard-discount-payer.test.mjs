// EASYMED_REVIEW clinical-visits-queue-1 — скидка мастера записи при плательщике.
//
// Скидка лояльности/промокода считалась процентом от ВСЕЙ сметы (cartTotal()),
// включая строки, которые покрывает плательщик, а уходила только в счёт
// ПАЦИЕНТА (create_invoice_for_visit, job.payer === null). Сервер зажимал её
// суммой счёта пациента — и сохранял счёт на 0 со статусом «оплачен».
// Страховая покрывает МРТ на 900 000, пациент платит консультацию 100 000,
// лояльность 10 %: скидка должна быть 10 000 (к оплате 90 000), а уходило
// 100 000 — клиника теряла 90 000. Печатный счёт пациента вычитал ту же сумму.
//
// Мастер без DOM не импортируется, поэтому функции итогов берутся из исходника
// как есть (тот же приём, что в finance-nav.test.mjs) и считаются на настоящем
// состоянии мастера; итог уходит в настоящий create_invoice_for_visit.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb } from '../../../../server/db/connection.js';
import { migrate } from '../../../../server/db/migrate.js';
import { createInvoiceForVisit } from '../../../../server/services/rpc/billing.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
const SRC = fs.readFileSync(path.join(ROOT, 'public', 'js', 'admin', 'views', 'visit-wizard.js'), 'utf8');

// `function name(...) { ... }` целиком: скобки считаются вне строк и комментариев.
function fnSource(name) {
    const at = SRC.indexOf('function ' + name + '(');
    assert.ok(at > -1, 'в мастере есть function ' + name);
    let i = SRC.indexOf('{', SRC.indexOf(')', at));
    let depth = 0;
    for (; i < SRC.length; i++) {
        const ch = SRC[i];
        if (ch === '/' && SRC[i + 1] === '/') { i = SRC.indexOf('\n', i); continue; }
        if (ch === "'" || ch === '"' || ch === '`') {
            for (i++; i < SRC.length && SRC[i] !== ch; i++) if (SRC[i] === '\\') i++;
            continue;
        }
        if (ch === '{') depth++;
        if (ch === '}' && --depth === 0) return SRC.slice(at, i + 1);
    }
    assert.fail('не нашли конец function ' + name);
}
// `const name = (...) => ...;` — однострочное объявление.
function constSource(name) {
    const m = new RegExp('const\\s+' + name + '\\s*=[^\\n]*;').exec(SRC);
    assert.ok(m, 'в мастере есть const ' + name);
    return m[0];
}

const FNS = ['linePrice', 'visibleCart', 'cartTotal', 'loyaltyDiscount', 'discountAmount', 'grandTotal'];
const CONSTS = ['cartLinePrice', 'isCovered', 'coveredTotal', 'patientTotal'];
const body = [...CONSTS.map(constSource), ...FNS.map(fnSource)].join('\n')
    + '\nreturn { cartTotal, coveredTotal, patientTotal, loyaltyDiscount, discountAmount, grandTotal };';
const totalsFor = (wiz) => new Function('wiz', body)(wiz);

const CONSULT = { id: 10, name: 'Консультация', price: 100000, requires_doctor: 1 };
const MRI = { id: 11, name: 'МРТ', price: 900000, requires_doctor: 0 };
// Состояние мастера после «Кто платит»: страховая, МРТ покрыто, консультацию снята галочка.
function wizard(over = {}) {
    return {
        doctors: [], payKind: 'insurance', payerId: '7',
        cart: [
            { svc: CONSULT, qty: 1, doctorId: '3', covered: false },
            { svc: MRI, qty: 1 },
        ],
        discountMode: 'pct', discountPct: 10, discountAbs: 0, promo: null,
        ...over,
    };
}

test('скидка 10 % при плательщике — от доли пациента, а не от всей сметы', () => {
    const t = totalsFor(wizard());
    assert.equal(t.cartTotal(), 1000000, 'смета целиком');
    assert.equal(t.patientTotal(), 100000, 'доля пациента — консультация');
    assert.equal(t.discountAmount(), 10000, '10 % от 100 000, а не от 1 000 000');
});

test('промокод процентом и скидка суммой — тоже от доли пациента', () => {
    const promo = totalsFor(wizard({ discountPct: 0, promo: { name: 'КОД', percent: 20 } }));
    assert.equal(promo.discountAmount(), 20000, 'промокод 20 % — от 100 000');
    const abs = totalsFor(wizard({ discountMode: 'abs', discountAbs: 250000 }));
    assert.equal(abs.discountAmount(), 100000, 'сумма не больше того, что платит пациент');
});

test('самооплата — как раньше: скидка от всей сметы', () => {
    const t = totalsFor(wizard({ payKind: 'self', payerId: 'self' }));
    assert.equal(t.patientTotal(), 1000000);
    assert.equal(t.discountAmount(), 100000);
    assert.equal(t.grandTotal(), 900000);
});

test('врачебная услуга без врача в смету не входит — и в базу скидки тоже', () => {
    const t = totalsFor(wizard({ cart: [{ svc: CONSULT, qty: 1, covered: false }, { svc: MRI, qty: 1 }] }));
    assert.equal(t.patientTotal(), 0, 'консультация без врача ещё «не добавлена»');
    assert.equal(t.discountAmount(), 0);
});

// Сквозь настоящий сервер: скидка мастера уходит в счёт пациента.
test('счёт пациента: 100 000 − 10 000 = 90 000, не оплачен; счёт страховой 900 000', () => {
    const t = totalsFor(wizard());
    const db = openDb(':memory:'); migrate(db);
    db.prepare("INSERT INTO users (id, username, password_hash, role) VALUES (2,'reg','x','registrar'),(3,'doc','x','doctor')").run();
    db.prepare("INSERT INTO patients (id, full_name) VALUES (1,'Выдуманова Анна')").run();
    db.prepare("INSERT INTO payers (id, name, kind, active) VALUES (7,'Страховая Тест','insurance',1)").run();
    db.prepare("INSERT INTO services (id, name, price, requires_doctor, active) VALUES (10,'Консультация',100000,1,1),(11,'МРТ',900000,0,1)").run();
    const vid = db.prepare("INSERT INTO visits (patient_id, visit_date, status) VALUES (1,'2026-12-24T05:00:00Z','scheduled')").run().lastInsertRowid;
    const ins = db.prepare("INSERT INTO visit_services (visit_id, service_id, doctor_id, quantity, unit_price, total, status) VALUES (?,?,?,1,?,?,'added')");
    const vsPatient = ins.run(vid, 10, 3, 100000, 100000).lastInsertRowid;
    const vsCovered = ins.run(vid, 11, null, 900000, 900000).lastInsertRowid;
    const REG = { id: 2, role: 'registrar' };

    // Ровно то, что шлёт createVisit(): вся скидка — на счёт пациента, плательщику 0.
    const p = createInvoiceForVisit(db, { visit_id: vid, visit_service_ids: [vsPatient], discount_amount: t.discountAmount(), payer_id: null }, REG).invoice;
    const q = createInvoiceForVisit(db, { visit_id: vid, visit_service_ids: [vsCovered], discount_amount: 0, payer_id: 7 }, REG).invoice;
    assert.deepEqual([p.subtotal, p.discount_amount, p.total_amount, p.status], [100000, 10000, 90000, 'unpaid'],
        'пациент должен 90 000 — счёт не может уйти «оплаченным» на 0');
    assert.deepEqual([q.total_amount, q.status], [900000, 'unpaid']);
    db.close();
});

// Печатный счёт пациента берёт «к оплате» из тех же функций.
test('печатный счёт пациента: итог — доля пациента минус та же скидка', () => {
    const at = SRC.indexOf("printableSheet({ type: 'invoice'");
    assert.ok(at > -1, 'печать счёта в createVisit');
    const call = SRC.slice(at, SRC.indexOf('} });', at));
    assert.match(call, /subtotal:\s*patientTotal\(\)/, 'подытог — доля пациента');
    assert.match(call, /total:\s*Math\.max\(0,\s*patientTotal\(\)\s*-\s*discountAmount\(\)\)/, 'итог — доля пациента минус скидка');
    const t = totalsFor(wizard());
    assert.equal(Math.max(0, t.patientTotal() - t.discountAmount()), 90000);
});
