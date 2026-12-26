// SALARY_DISPENSE_V1 — «Финансы → Операции → Выдать зарплату»: выплата одному или
// нескольким сотрудникам разом (решение владельца 2026-12-24).
//
//   Вид        — «Заработная плата» или «Аванс» (поощрение — только во вкладке «Зарплата»).
//   Способ     — «Касса, сум», «Касса, $», «Карта», «Банк»: доллары — только из Кассы.
//   Месяц      — месяц ведомости, к которому относится выплата; Дата — день операции.
//   Сотрудники — работающие и отключённые, у кого есть записи месяца (payroll_month_get):
//                галочка, тип оплаты, оклад, «Осталось» за месяц и сумма.
//   Курс       — только когда в выплате есть доллары (rateMatters, payroll-shared.js).
//
// «Заработная плата» подставляет «Осталось» строки месяца в валюте выплаты: в той же —
// как есть (доллары — вниз до целого), сумы в доллары и доллары в сумы — по курсу в окне
// и вниз до целого. «Аванс» начинается пустым; «Всем одинаково» вписывает сумму всем
// отмеченным. Вписанное рукой подстановка не трогает ни при смене вида, способа той же
// валюты, курса, ни при смене месяца. Сменилась валюта выплаты (сумы ↔ «Касса, $») —
// вписанное рукой и «Всем одинаково» стираются: число, вписанное для сумов, не должно
// молча стать долларами.
//
// «Выплатить» — payroll_payouts_create: всё или ничего, сервер проверяет всё сам. Сначала
// проверка без записи (dry_run): место уйдёт в минус — то же предупреждение, что у других
// окон «Операций», и выплата по второму нажатию (entrySaver, finance-shared.js). Пока идёт
// запрос, поля окна заперты: уходит ровно то, что на экране. Отказ строки сервер
// начинает с имени («ФИО»: причина) — serverText переводит причину.
//
// Запись уходит с номером запроса (request_id, entrySaver idempotent): ответ потерялся —
// «Связь прервалась…», «Операции» и месяц перечитываются, а повтор тех же выплат идёт
// сразу с тем же номером, и сервер второй раз не запишет. Окно закрыли, пока шла
// проверка, — выплаты нет.
//
// seq — номер последней загрузки месяца: ответ месяца, который уже не выбран, не рисуется.
import { supabase } from '../../supabase.js';
import { h, clear, field } from '../ui.js';
import { tr } from '../i18n.js';
import { formatRate, parseRate } from '../../shared/fx.js?v=fx1';   // тот же адрес, что у кассы
import { fmt, PLACES, money, parseAmount, errText, input, checkbox, openModal, entrySaver, rateField } from './finance-shared.js?v=fin2';
import { SALARY_TYPES, salaryCurOf, rateMatters } from './payroll-shared.js?v=fin2';

const TYPES = [['salary', 'Заработная плата'], ['advance', 'Аванс']];
const GREY = 'var(--ink-400, #9aa3ab)';
const WARN = 'var(--warn-700, #b45309)';
const CELL = { padding: '6px', borderBottom: '1px solid var(--ink-100)' };
const NUM = { ...CELL, textAlign: 'right', whiteSpace: 'nowrap' };
const YM = /^\d{4}-\d{2}$/;
const BATCH_MAX = 200;   // как у сервера (payroll.js BATCH_MAX)
const round2 = (n) => Math.round(n * 100) / 100;
const labelOf = (list, v) => (list.find((x) => x[0] === v) || [v, v || '—'])[1];
// Вниз до целого. Запас — доля самого числа: шум дробей (2048,2 × 12 345 во float —
// 25 285 028,999999996) не отнимает целого и у больших сумм, а настоящая дробь
// (14,9999991) вверх не идёт. Не округлять до floor — округление подняло бы её.
const floor = (x) => Math.floor(x + Math.abs(x) * 1e-12);
// Текст, уже переведённый (или имя): мимо tr().
const setText = (el, t) => { clear(el); if (t) el.appendChild(document.createTextNode(t)); };

/** Кнопки «одно из»: нажатая — btn-primary; onPick(значение) — после смены. { el, btns }. */
function toggles(options, value, attr, onPick) {
    let cur = value;
    const btns = options.map(([v, text]) => h('button', {
        class: 'btn btn-sm', type: 'button', [attr]: v,
        onclick: () => { if (v !== cur) { cur = v; paint(); onPick(v); } },
    }, text));
    const paint = () => btns.forEach((b, i) => {
        const on = options[i][0] === cur;
        b.className = 'btn btn-sm ' + (on ? 'btn-primary' : 'btn-outline');
        b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    paint();
    return { el: h('div', { style: { display: 'flex', gap: '6px', flexWrap: 'wrap' } }, ...btns), btns };
}

/** Окно «Выдать зарплату». c — { today, start, reload } вкладки «Операции». */
export function openDispense(c) {
    const m = openModal('Выдать зарплату', { width: '760px' });
    m.overlay.setAttribute('data-modal', 'dispense');
    let type = 'salary';
    let place = PLACES[0];          // «Касса, сум»
    let d = null;                   // месяц из payroll_month_get; null — грузится или не загрузился
    let failed = null;              // отказ загрузки месяца, уже переведённый
    let seq = 0;
    const picked = new Set();       // отмеченные сотрудники (id)
    const hand = new Map();         // id → сумма, вписанная рукой: подстановка её не трогает
    let rows = new Map();           // id → { box, amount } строки на экране
    let allBox = null;              // «Выбрать всех»
    let amountHead = null;          // заголовок столбца суммы: «Сумма, сум» / «Сумма, $»

    const monthEl = input({ type: 'month', value: c.today.slice(0, 7), max: c.today.slice(0, 7), 'data-field': 'month' });
    const dayEl = input({ type: 'date', value: c.today, min: c.start, max: c.today, 'data-field': 'day' });
    const rateEl = rateField(dayEl, () => { refill(); changed(); });
    const rateBox = h('div', null, field('Курс', rateEl));
    const rateHint = h('div', { class: 'muted', style: { fontSize: '11.5px' }, 'data-rate-hint': '1' });
    const same = input({ type: 'text', inputmode: 'decimal', placeholder: '0', 'data-field': 'same' });
    const sameBox = h('div', null, field('Всем одинаково', same));
    const list = h('div', { 'data-list': '1' });
    const count = h('span', { 'data-count': '1' });
    const sum = h('span', { 'data-sum': '1' });
    const why = h('div', { style: { color: WARN, fontSize: '12px' }, 'data-block': '1' });
    const warn = h('div');

    // Строка месяца сотрудника — только заполненная («Заполнить»): у строки «только
    // выплаты» нет начисления, её «Осталось» — минус выплаченное.
    const lineOf = (id) => (d && d.lines.find((l) => l.employee_id === id && l.filled)) || null;
    const chosen = () => (d ? d.employees.filter((e) => picked.has(e.id)) : []);
    // «Выбрать всех» — работающие и отключённые, кому за месяц ещё должны; остальных
    // отключённых отмечают по одному.
    const forAll = (e) => e.active || ((lineOf(e.id) || {}).left > 0);
    const amountOf = (id) => parseAmount(rows.get(id).amount.value, place.currency);
    // Курс нужен, если он нужен хоть одной отмеченной выплате; никого не отметили — только
    // у выплаты в $. Валюта оклада — строки этого месяца, иначе карточки (salaryCurOf).
    const rateShown = () => {
        const curs = chosen().map((e) => salaryCurOf(d, e.id, d.month));
        return curs.length ? curs.some((s) => rateMatters(place.currency, s)) : rateMatters(place.currency, null);
    };

    /** Что подставить «Заработной плате»: «Осталось» в валюте выплаты; '' — нечего. */
    const prefill = (id) => {
        const l = type === 'salary' ? lineOf(id) : null;
        if (!l || l.left == null || !(l.left > 0)) return '';
        const pay = place.currency;
        let n;
        if (l.currency === pay) n = pay === 'USD' ? floor(l.left) : l.left;
        else {
            const r = parseRate(rateEl.value);
            if (r == null) return '';
            n = floor(pay === 'USD' ? l.left / r : l.left * r);
        }
        if (!(n > 0)) return '';
        return pay === 'USD' ? String(n) : formatRate(n);
    };
    const refill = () => { for (const [id, r] of rows) if (!hand.has(id)) r.amount.value = prefill(id); };

    /** Почему «Выплатить» заперта; null — можно. Текст уже переведён. */
    const problem = () => {
        if (failed) return failed;
        if (!YM.test(monthEl.value)) return tr('Выберите месяц.');
        if (!d) return tr('Загрузка…');
        if (!dayEl.value) return tr('Выберите дату.');
        if (!picked.size) return tr('Выберите хотя бы одного сотрудника.');
        if (chosen().length > BATCH_MAX) return tr('За один раз — не больше 200 сотрудников.');
        if (rateShown() && rateEl.pending()) return tr('Загрузка…');   // в поле ещё курс прежнего дня
        if (rateShown() && rateEl.value.trim() && parseRate(rateEl.value) === null) {
            return tr('Курс — число от 1 000 до 100 000, до двух знаков после запятой.');
        }
        const bad = chosen().find((e) => amountOf(e.id) === null);
        if (bad) {
            return fmt('«{person}»: {r}', { person: bad.full_name || '—', r: tr(place.currency === 'USD'
                ? 'Доллары — целое число больше нуля.' : 'Сумма — число больше нуля, до двух знаков после запятой.') });
        }
        return null;
    };

    const save = entrySaver({
        rpc: 'payroll_payouts_create', label: 'Выплатить', again: 'Выплатить всё равно', warnEl: warn,
        blocked: () => !!problem(),
        onBusy: (on) => { setLocked(on); if (!on) sync(); },
        idempotent: true,
        lostText: 'Связь прервалась. Проверьте «Операции»: выплата могла записаться.',
        // Ответа нет — «Операции» и месяц перечитаны: прошедшая выплата видна в списке
        // операций и меньшим «Осталось».
        onLost: () => { c.reload(); loadMonth(); },
        build: () => {
            if (problem()) return null;
            const args = { type, account: place.account, currency: place.currency, month: d.month, day: dayEl.value,
                rows: chosen().map((e) => ({ employee_id: e.id, amount: amountOf(e.id) })) };
            if (rateShown()) args.rate = rateEl.value.trim();   // виден — уходит; пусто — курс дня решит сервер
            return args;
        },
        done: (r) => fmt('Выдано сотрудникам: {n}, всего {total}', { n: r.count, total: money(r.total, r.currency) }),
        onSaved: () => { m.close(); c.reload(); },
    });

    // Поля, итог, причина запрета — по нынешнему состоянию окна.
    const sync = () => {
        const showRate = rateShown();
        rateBox.style.display = showRate ? '' : 'none';
        rateHint.style.display = showRate ? '' : 'none';
        setText(rateHint, showRate ? tr(place.currency === 'USD'
            ? 'Курс нужен: выплата в долларах.' : 'Курс нужен: у кого-то из выбранных оклад в долларах.') : '');
        sameBox.style.display = type === 'advance' ? '' : 'none';
        if (allBox) { const xs = d.employees.filter(forAll); allBox.checked = xs.length > 0 && xs.every((e) => picked.has(e.id)); }
        if (amountHead) setText(amountHead, tr(place.currency === 'USD' ? 'Сумма, $' : 'Сумма, сум'));
        const ch = chosen();
        let total = 0;
        for (const e of ch) { const n = amountOf(e.id); if (n !== null) total = round2(total + n); }
        setText(count, fmt('Сотрудников: {n}', { n: ch.length }));
        setText(sum, fmt('Итого: {sum}', { sum: money(total, place.currency) }));
        const p = problem();
        setText(why, p || '');
        save.btn.disabled = save.busy() || !!p;
    };
    // Любая правка окна снимает предупреждение проверки: оно было о других цифрах.
    const changed = () => { save.reset(); sync(); };

    // Вид и Способ — кнопки; их тоже запирает запрос.
    const typeT = toggles(TYPES, type, 'data-type', (v) => { type = v; refill(); changed(); });
    const methodT = toggles(PLACES.map((p) => [p.key, p.label]), place.key, 'data-method', (v) => {
        const next = PLACES.find((p) => p.key === v);
        // Другая валюта — вписанное рукой стирается: «1 500 000» сумов не станут $1 500 000.
        // Касса, сум ↔ Карта ↔ Банк — валюта та же, вписанное остаётся.
        if (next.currency !== place.currency) { hand.clear(); same.value = ''; }
        place = next;
        refill();
        changed();
    });
    // Пока идёт запрос (save.busy()), всё, что меняет выплату, заперто: на экране — то, что ушло.
    const setLocked = (on) => {
        const els = [monthEl, dayEl, rateEl, same, ...typeT.btns, ...methodT.btns, ...(allBox ? [allBox] : [])];
        for (const r of rows.values()) els.push(r.box, r.amount);
        for (const el of els) el.disabled = on;
    };

    // Отмеченная строка без своей суммы получает «Всем одинаково» аванса, даже если его
    // вписали до галочки.
    const fillSame = (id) => {
        const r = rows.get(id);
        if (type !== 'advance' || !r || hand.has(id) || !String(same.value).trim()) return;
        r.amount.value = same.value;
        hand.set(id, same.value);
    };
    const pickOne = (id, on) => { if (on) { picked.add(id); fillSame(id); } else picked.delete(id); };

    /** Строка сотрудника: галочка, имя, тип оплаты, оклад, «Осталось» и сумма. */
    const rowOf = (e) => {
        const l = lineOf(e.id);
        const box = checkbox(picked.has(e.id), { 'data-pick': String(e.id) });
        const amount = input({ type: 'text', inputmode: 'decimal', placeholder: '0', 'data-amount': String(e.id),
            value: hand.has(e.id) ? hand.get(e.id) : '', style: { width: '120px', textAlign: 'right' } });
        box.addEventListener('change', () => {
            if (save.busy()) { box.checked = picked.has(e.id); return; }   // заперта — выбор не меняется
            pickOne(e.id, box.checked);
            changed();
        });
        amount.addEventListener('input', () => {
            if (String(amount.value).trim()) hand.set(e.id, amount.value); else hand.delete(e.id);
            changed();
        });
        rows.set(e.id, { box, amount });
        // Оклад месяца — строки, если она есть (её валюту и берёт правило курса), иначе карточки.
        const [fixed, cur] = l ? [l.fixed_amount, l.currency] : [e.salary_fixed, e.salary_currency];
        return h('tr', { 'data-emp': String(e.id) },
            h('td', { style: CELL }, box),
            h('td', { style: CELL }, document.createTextNode(e.full_name || '—'),   // имя — мимо tr()
                !e.active ? h('span', { 'data-inactive': '1', style: { color: WARN, fontSize: '11px', fontWeight: 600 } }, ' · ' + tr('не активен')) : null,
                e.salary_type ? h('div', { style: { color: GREY, fontSize: '11px' } }, labelOf(SALARY_TYPES, e.salary_type)) : null),
            h('td', { style: NUM }, fixed ? money(fixed, cur) : '—'),
            h('td', { style: NUM, 'data-left': String(e.id) }, !l ? '—' : l.left == null ? tr('нет курса') : money(l.left, l.currency)),
            h('td', { style: NUM }, amount));
    };

    const paintList = () => {
        clear(list);
        rows = new Map();
        allBox = null;
        amountHead = null;
        if (!d) {
            setText(list, failed || (YM.test(monthEl.value) ? tr('Загрузка…') : tr('Выберите месяц.')));
            return;
        }
        if (!d.employees.length) { list.appendChild(h('div', { class: 'muted', 'data-empty': '1' }, 'Сотрудников нет.')); return; }
        allBox = checkbox(false, { 'data-pick': 'all' });
        allBox.addEventListener('change', () => {
            if (save.busy()) { sync(); return; }   // заперта — выбор не меняется
            if (allBox.checked) { for (const e of d.employees) if (forAll(e)) pickOne(e.id, true); } else picked.clear();
            for (const [id, r] of rows) r.box.checked = picked.has(id);
            changed();
        });
        const trs = d.employees.map(rowOf);
        amountHead = h('th', { style: { ...CELL, textAlign: 'right' } });
        list.appendChild(h('label', { style: { display: 'flex', gap: '6px', alignItems: 'center', fontSize: '13px', marginBottom: '6px' } },
            allBox, 'Выбрать всех'));
        list.appendChild(h('table', { style: { width: '100%', fontSize: '12.5px', borderCollapse: 'collapse' } },
            h('thead', null, h('tr', null, ...['', 'Сотрудник', 'Оклад', 'Осталось'].map((t, i) =>
                h('th', { style: { ...CELL, textAlign: i >= 2 ? 'right' : 'left' } }, t)), amountHead)),
            h('tbody', null, ...trs)));
        if (save.busy()) setLocked(true);
    };

    // Месяц: его сотрудники, строки и «Осталось». Выбор и вписанное рукой остаются за
    // людьми, которые есть и в новом месяце.
    const loadMonth = async () => {
        const my = ++seq;
        const asked = monthEl.value;
        d = null;
        failed = null;
        paintList();
        changed();
        if (!YM.test(asked)) return;
        const { data, error } = await supabase.rpc('payroll_month_get', { month: asked });
        if (my !== seq || monthEl.value !== asked) return;   // пока шёл ответ, выбрали другой месяц
        if (error || !data || !Array.isArray(data.employees) || !Array.isArray(data.lines)) {
            failed = errText(error, 'Не удалось загрузить зарплату.');
        } else {
            d = data;
            const ids = new Set(d.employees.map((e) => e.id));
            for (const id of [...picked]) if (!ids.has(id)) picked.delete(id);
        }
        paintList();
        refill();
        changed();
    };

    monthEl.addEventListener('change', loadMonth);
    dayEl.addEventListener('change', changed);
    rateEl.addEventListener('input', () => { refill(); changed(); });
    // «Всем одинаково» — как вписать рукой в каждую отмеченную строку.
    same.addEventListener('input', () => {
        for (const id of picked) {
            const r = rows.get(id);
            if (!r) continue;
            r.amount.value = same.value;
            if (String(same.value).trim()) hand.set(id, same.value); else hand.delete(id);
        }
        changed();
    });

    m.body.appendChild(h('div', { style: { display: 'grid', gap: '10px' } },
        field('Вид', typeT.el),
        field('Способ', methodT.el),
        h('div', { style: { display: 'flex', gap: '10px', flexWrap: 'wrap', alignItems: 'flex-end' } },
            field('Месяц', monthEl), field('Дата', dayEl), rateBox),
        rateHint, sameBox,
        field('Сотрудники', list)));
    m.left.appendChild(h('div', { style: { fontSize: '13px' } }, count, document.createTextNode(' · '), sum));
    m.left.appendChild(why);
    m.left.appendChild(warn);
    m.foot.appendChild(h('button', { class: 'btn', type: 'button', onclick: m.close }, 'Закрыть'));
    m.foot.appendChild(save.btn);
    loadMonth();
    return m;
}
