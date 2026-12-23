// public/js/admin/views/baby-hourly.js
// BABY_HOURLY_V1 — «Почасовое наблюдение ребёнка» в карточке койки младенца.
//
// Когда у ребёнка есть проблемы, сестра ведёт по нему бумажный лист «по часам»:
// столбцы — часы суток (8 … 24, 1 … 7), строки — вес, кормление грудью и смесью,
// температура, билирубин, моча, стул, купание, смена памперса, фотолампа.
// Карточка повторяет этот лист и стоит сразу под «Витальными показателями
// ребёнка» (ward-beds.js):
//
//   · пока лист не начат, она свёрнута в одну строку с кнопкой «Начать почасовое
//     наблюдение» — лист ведут не по каждому ребёнку;
//   · развёрнутая показывает ОДНИ сутки листа, с 08:00 до 07:00 следующего утра;
//     сутки листаются стрелками и выбором даты;
//   · щелчок по часу (или «Записать за час») открывает форму этого часа по месту,
//     внутри карточки: у окна койки свой Escape, и второе модальное окно поверх
//     закрывалось бы вместе с ним (см. admission-health.js);
//   · «Печать» печатает выбранные сутки в раскладке бумажного листа.
//
// Какие в листе строки, решает не этот файл, а описание в shared/baby-hourly.js:
// таблица и форма рисуются по нему, сервер им же проверяет запрос, печать по
// нему же собирает лист.
//
// Запись хранит НАСТОЯЩИЕ день и час: 03:00 седьмого числа — это 7-е, час 3, и
// в форме стоит именно так. На листе шестого числа она оказывается потому, что
// сутки листа начинаются в 08:00.
//
// Карточка показывается пациентам младше года — по той же границе, что блок
// «Мать» и лист показателей. Уже начатый лист не прячется, даже если ребёнку за
// время госпитализации исполнился год.

import { supabase } from '../../supabase.js';
import { h, Icon, clear, toast, fmtDateTime } from '../ui.js';
import { tr, trTo } from '../i18n.js';
import { isBaby } from '../../shared/mother-link.js';
import { ymdLocal, addDays, isYmd, initialsOf } from '../../shared/baby-sheet.js';
import {
    ROWS, SHEET_START_HOUR, MARK, hourLabel, hourClock, sheetDayOf, sheetDayOfSlot, slotsOfSheetDay, slotOf, slotKey,
    isFutureSlot, cleanHourly, cellText, isRowBad,
} from '../../shared/baby-hourly.js';
import { buildHourlyPrintHtml } from '../../shared/baby-hourly-print.js';
import { formatYmd } from '../../shared/admission-forms.js';

const TITLE = 'Почасовое наблюдение ребёнка';
const PLACEHOLDER = { weight_g: '3250', formula_ml: '30', temp_c: '36.6' };
const PILL_ON = { background: 'var(--primary-600, #1f7a72)', borderColor: 'var(--primary-600, #1f7a72)', color: '#fff', fontWeight: 700 };
// Двадцать четыре столбца: клетки уже, чем в недельном листе.
const CELL_STYLE = { padding: '5px 1px', fontSize: '11.5px' };
// Подпись строки переносится, а не обрезается: узбекские подписи длиннее русских
// («Aralashma bilan oziqlantirish, ml»), а колонка подписей — фиксированной ширины.
const LABEL_STYLE = { whiteSpace: 'normal', lineHeight: '1.25' };
const WARN = { bg: 'var(--warn-50, #fffbeb)', border: 'var(--warn-200, #fde68a)' };

const errText = (e) => (e && e.message) || String(e);

// Отказ проверки — словами, на языке интерфейса.
function refusalText(e) {
    const fill = (s) => tr(s).replace('{field}', tr(e.field)).replace('{min}', e.min).replace('{max}', e.max);
    switch (e.code) {
        case 'range':   return fill('Проверьте значение: {field} ({min}–{max}).');
        case 'number':  return fill('{field}: нужно число.');
        case 'integer': return fill('{field}: нужно целое число.');
        default:        return fill('{field}: недопустимое значение.');
    }
}

// Сохранённая запись — в том виде, в каком её держит форма: числа строками
// (поля ввода хранят строки), галочки — true.
function valsOf(data) {
    const vals = {};
    for (const row of ROWS) {
        const v = data ? data[row.key] : undefined;
        if (v === undefined || v === null) continue;
        vals[row.key] = row.type === 'mark' ? true : String(v);
    }
    return vals;
}

/**
 * Карточка почасового листа. Возвращает один элемент на всё время жизни
 * карточки койки: правую колонку перерисовывают на каждую галочку, и собранная
 * заново карточка теряла бы открытую форму и заново ходила бы на сервер.
 * Пока не известно, что пациент — младенец, элемент скрыт и места не занимает.
 * @param admissionId  admissions.id
 * @param opts         { now } — часы (подменяются в тестах)
 */
// TABLET_FIT_V1 — лист шире экрана планшета (24 часа): после отрисовки
// прокручиваем его к отмеченному часу (data-focus), чтобы сестра видела свою
// запись. Раньше после записи в 18:00 на экране оставались часы 8–12. Колонка
// подписей «Время» закреплена (position: sticky) и при прокрутке остаётся.
function scrollToFocusHour(root) {
    if (typeof requestAnimationFrame !== 'function') return;   // тесты под Node
    requestAnimationFrame(() => {
        const wrap = root.querySelector && root.querySelector('.ahx__sheet-wrap');
        const cell = wrap && wrap.querySelector('th[data-focus]');
        const label = wrap && wrap.querySelector('.ahx__sheet-k');
        if (!wrap || !cell) return;
        const labelW = label ? label.offsetWidth : 0;
        const target = cell.offsetLeft - labelW - (wrap.clientWidth - labelW - cell.offsetWidth) / 2;
        wrap.scrollLeft = Math.max(0, target);
    });
}

export function babyHourlyCard(admissionId, opts = {}) {
    const now = opts.now || (() => new Date());
    const el = h('div');
    el.style.display = 'none';
    // phase: loading | ready | error
    // open — лист развернули кнопкой «Начать» (пока в нём нет записей);
    // day  — показанные сутки листа; form — открытая форма { obs_date, hour, vals, touched }.
    const st = { phase: 'loading', cells: [], ctx: {}, error: '', open: false, day: null, form: null };

    async function load() {
        try {
            const { data, error } = await supabase.rpc('baby_hourly', { admission_id: admissionId });
            if (error) throw error;
            st.cells = (data && data.cells) || [];
            st.ctx = (data && data.context) || {};
            st.phase = 'ready';
        } catch (e) {
            // Не прочитали — так и говорим. Свёрнутая строка «лист не начат» здесь
            // была бы ложью: по ребёнку могли вести наблюдение всю ночь.
            console.warn('[ward] baby hourly:', errText(e));
            st.phase = 'error';
            st.error = errText(e);
        }
        paint();
    }

    // ---- сутки листа, доступные для просмотра: от поступления до сегодня ----
    const lastDay = () => sheetDayOf(now());
    function firstDay() {
        const d = new Date(st.ctx.admitted_at || '');
        const first = Number.isNaN(d.getTime()) ? lastDay() : sheetDayOf(d);
        return first > lastDay() ? lastDay() : first;
    }
    const clampDay = (day) => (day < firstDay() ? firstDay() : day > lastDay() ? lastDay() : day);
    const cellAt = (obsDate, hour) => st.cells.find((c) => c.obs_date === obsDate && c.hour === hour) || null;

    function setDay(day) {
        if (isYmd(day)) st.day = clampDay(day);
        paint();   // непринятая дата — поле возвращается к показанным суткам
    }

    // Открыть форму часа: с его записью, если она есть.
    function openForm(obsDate, hour) {
        const cur = cellAt(obsDate, hour);
        st.form = { obs_date: obsDate, hour, vals: cur ? valsOf(cur.data) : {}, touched: false };
        st.day = clampDay(sheetDayOfSlot(obsDate, hour));
        paint();
    }

    function print() {
        const day = st.day;
        // Окно открываем СРАЗУ, в обработчике щелчка: открытое после ожидания
        // сервера браузер считает непрошеным и блокирует.
        const w = window.open('', '_blank', 'width=1200,height=850');
        if (!w) { toast(tr('Браузер заблокировал окно печати — разрешите всплывающие окна.'), 'fail'); return; }
        (async () => {
            await load();   // свежие записи: соседний пост мог дописать час минуту назад
            let s = {};
            try { s = (await import('./doc-settings.js?v=sep04cut')).loadDocSettings() || {}; }
            catch (e) { console.warn('[ward] doc settings:', errText(e)); }   // без логотипа лист всё равно печатается
            // Бумажный лист клиники ведётся по-русски, на каком бы языке ни был экран.
            const html = buildHourlyPrintHtml({
                sheetDay: day, cells: st.cells, context: st.ctx,
                logoUrl: s.logoUrl || s.logoDataUrl || null, clinicName: s.clinicName || '', tr: (str) => trTo(str, 'ru'),
            });
            w.document.open(); w.document.write(html); w.document.close();
        })();
    }

    // ---------------------------------------------------------------------
    // Форма часа
    // ---------------------------------------------------------------------
    function formEl() {
        const f = st.form;
        const touch = () => { f.touched = true; };

        // Значения ставим свойством, а не атрибутом: свойство — то, что читает
        // сохранение, и оно одинаково ведёт себя у <input> и у <select>.
        const dateInp = h('input', { type: 'date', class: 'ahx__inp', min: firstDay(), max: ymdLocal(now()), dataset: { field: 'obs_date' } });
        dateInp.value = f.obs_date;
        const hourSel = h('select', { class: 'ahx__inp', dataset: { field: 'hour' } },
            ...Array.from({ length: 24 }, (_, i) => h('option', { value: String(i) }, hourClock(i))));
        hourSel.value = String(f.hour);

        // Другой день или час — другая клетка. Если в ней уже есть запись,
        // показываем её: перенести набранное поверх значило бы молча стереть
        // чужую запись. В пустую клетку набранное переносим — но только
        // набранное: значения открытой ради просмотра записи в соседний час не едут.
        const retarget = () => {
            const obsDate = dateInp.value, hour = Number(hourSel.value);
            if (!isYmd(obsDate) || !Number.isInteger(hour)) return;
            const cur = cellAt(obsDate, hour);
            st.form = cur
                ? { obs_date: obsDate, hour, vals: valsOf(cur.data), touched: false }
                : { obs_date: obsDate, hour, vals: f.touched ? f.vals : {}, touched: f.touched };
            st.day = clampDay(sheetDayOfSlot(obsDate, hour));
            paint();
        };
        dateInp.addEventListener('change', retarget);
        hourSel.addEventListener('change', retarget);

        const fld = (label, input) => h('label', { class: 'ahx__field' }, h('span', { class: 'muted' }, label), input);
        const numberFields = ROWS.filter((r) => r.type === 'number').map((row) => {
            const inp = h('input', { type: 'text', inputmode: 'decimal', autocomplete: 'off', class: 'ahx__inp',
                placeholder: PLACEHOLDER[row.key] || null, dataset: { field: row.key } });
            if (f.vals[row.key] != null) inp.value = String(f.vals[row.key]);
            inp.addEventListener('input', () => { f.vals[row.key] = inp.value; touch(); });
            return fld(row.label, inp);
        });

        // Галочки — кнопками: по ним удобно попадать и видно, что отмечено.
        const marks = h('div', { class: 'row', style: { gap: '6px', flexWrap: 'wrap', marginBottom: '8px' } });
        const paintMarks = () => {
            clear(marks);
            for (const row of ROWS.filter((r) => r.type === 'mark')) {
                const on = f.vals[row.key] === true;
                marks.appendChild(h('button', { type: 'button', class: 'btn btn-sm', 'aria-pressed': on ? 'true' : 'false',
                    dataset: { field: row.key, on: on ? '1' : '' }, style: on ? PILL_ON : {},
                    onclick: () => { if (on) delete f.vals[row.key]; else f.vals[row.key] = true; touch(); paintMarks(); } },
                    on ? MARK + ' ' : null, row.label));
            }
        };
        paintMarks();

        const saveBtn = h('button', { class: 'btn btn-primary btn-sm', type: 'button' }, Icon('Check', { size: 13 }), ' Сохранить');
        saveBtn.addEventListener('click', async () => {
            // Поле даты стёрли или набрали не до конца — форма всё ещё помнит прежний
            // час, и молча сохранить в него было бы неожиданно.
            if (dateInp.value !== f.obs_date || !isYmd(f.obs_date) || sheetDayOfSlot(f.obs_date, f.hour) < firstDay()) {
                toast(tr('Проверьте дату и час.'), 'fail'); return;
            }
            if (isFutureSlot(f.obs_date, f.hour, now())) { toast(tr('Этот час ещё не наступил.'), 'fail'); return; }
            // Та же проверка, что сделает сервер: опечатку видно сразу, без запроса.
            const { data, error } = cleanHourly(f.vals);
            if (error) { toast(refusalText(error), 'fail'); return; }
            // Пустая форма поверх существующей записи — это её удаление; поверх пустого часа — ошибка.
            if (!Object.keys(data).length && !cellAt(f.obs_date, f.hour)) { toast(tr('Заполните хотя бы одно поле.'), 'fail'); return; }
            saveBtn.disabled = true;
            const res = await supabase.rpc('save_baby_hourly', { admission_id: admissionId, obs_date: f.obs_date, hour: f.hour, data });
            saveBtn.disabled = false;
            // Отказ сервера оставляет форму открытой со всем набранным.
            if (res.error) { toast(tr('Не удалось сохранить') + ': ' + errText(res.error), 'fail'); return; }
            toast(tr(res.data && res.data.deleted ? 'Запись удалена.' : 'Запись сохранена.'), 'ok');   // toast текст сам не переводит
            st.form = null;
            st.open = true;   // удалили последнюю запись — лист не сворачиваем под рукой
            st.day = clampDay(sheetDayOfSlot(f.obs_date, f.hour));
            await load();
        });

        return h('div', { class: 'ahx__form' },
            // TABLET_FIT_V1 — колонки по ширине (admin-views.css): на планшете поля переносятся.
            h('div', { class: 'ahx__form-grid ahx__form-grid--hourly' },
                fld('Дата', dateInp), fld('Час', hourSel), ...numberFields),
            marks,
            h('div', { class: 'row', style: { gap: '8px', justifyContent: 'flex-end' } },
                h('button', { class: 'btn btn-sm', type: 'button', onclick: () => { st.form = null; paint(); } }, 'Отмена'),
                saveBtn));
    }

    // ---------------------------------------------------------------------
    // Лист
    // ---------------------------------------------------------------------
    const head = (...right) => h('div', { class: 'ahx__head' },
        h('span', { class: 'ahx__h' }, Icon('Clock', { size: 14 }), ' ', TITLE), ...right);

    function sheetCard() {
        const day = st.day;
        const slots = slotsOfSheetDay(day);
        const byKey = new Map(st.cells.map((c) => [slotKey(c.obs_date, c.hour), c]));
        const cellOf = (s) => byKey.get(slotKey(s.obs_date, s.hour)) || null;
        const cur = slotOf(now());
        const isNow = (s) => s.obs_date === cur.obs_date && s.hour === cur.hour;
        const isOpen = (s) => !!st.form && st.form.obs_date === s.obs_date && st.form.hour === s.hour;
        const cellTitle = (c) => [c.recorded_by_name, fmtDateTime(c.recorded_at)].filter(Boolean).join(' · ');
        // TABLET_FIT_V1 — час, который должен быть виден без пролистывания: открытая
        // запись, иначе текущий час, иначе последняя запись этих суток.
        const focus = slots.find(isOpen) || slots.find(isNow) || [...slots].reverse().find((s) => cellOf(s)) || null;

        // -- шапка: сутки листа, печать, запись --
        const dayInp = h('input', { type: 'date', class: 'ahx__inp', min: firstDay(), max: lastDay(), dataset: { field: 'sheet_day' },
            style: { width: '138px', padding: '4px 8px', fontSize: '12.5px' } });
        dayInp.value = day;
        dayInp.addEventListener('change', () => setDay(dayInp.value));
        const pager = h('span', { class: 'ahx__pager' },
            h('button', { class: 'btn btn-ghost btn-sm', type: 'button', title: 'Предыдущий день', disabled: day <= firstDay(),
                onclick: () => setDay(addDays(day, -1)) }, Icon('ChevronLeft', { size: 13 })),
            dayInp,
            h('button', { class: 'btn btn-ghost btn-sm', type: 'button', title: 'Следующий день', disabled: day >= lastDay(),
                onclick: () => setDay(addDays(day, 1)) }, Icon('ChevronRight', { size: 13 })));
        const printBtn = h('button', { class: 'btn btn-outline btn-sm', type: 'button', onclick: () => print() },
            Icon('Print', { size: 13 }), ' Печать');
        const addBtn = h('button', { class: 'btn btn-outline btn-sm', type: 'button',
            onclick: () => {
                if (st.form) { st.form = null; paint(); return; }
                const s = slotOf(now());
                openForm(s.obs_date, s.hour);
            } }, Icon('Plus', { size: 13 }), ' Записать за час');
        // Пустой лист, развёрнутый по ошибке, можно убрать обратно в строку.
        const foldBtn = st.cells.length ? null : h('button', { class: 'btn btn-ghost btn-sm', type: 'button',
            onclick: () => { st.open = false; st.form = null; paint(); } }, 'Свернуть');

        // -- таблица: над часами их календарные даты, чтобы ночь не путалась с утром --
        const firstDayHours = 24 - SHEET_START_HOUR;
        const thead = h('thead', null,
            h('tr', null,
                h('th', { class: 'ahx__sheet-k', rowspan: '2', style: { width: '172px' } }, 'Время'),
                h('th', { class: 'ahx__sheet-d', colspan: String(firstDayHours), dataset: { day } }, formatYmd(day)),
                h('th', { class: 'ahx__sheet-d', colspan: String(24 - firstDayHours), dataset: { day: addDays(day, 1) } }, formatYmd(addDays(day, 1)))),
            h('tr', null, ...slots.map((s) => h('th', { class: 'ahx__sheet-s', dataset: { hour: String(s.hour), ...(s === focus ? { focus: '1' } : {}) },
                style: isNow(s) ? { background: 'var(--primary-50)', color: 'var(--primary-700)' } : null }, hourLabel(s.hour)))));

        const valueCell = (row, s) => {
            const c = cellOf(s);
            const future = isFutureSlot(s.obs_date, s.hour, now());
            const bad = !!c && isRowBad(row, c.data);
            return h('td', {
                class: 'ahx__sheet-c' + (bad ? ' is-bad' : '') + (future ? ' is-future' : '') + (isOpen(s) ? ' is-open' : ''),
                title: c ? cellTitle(c) : null,
                style: row.type === 'mark' ? { ...CELL_STYLE, color: 'var(--primary-700)' } : CELL_STYLE,
                // Проверяем в момент щелчка, а не отрисовки: карточка может
                // простоять открытой через границу часа, и час успеет наступить.
                onclick: () => { if (!isFutureSlot(s.obs_date, s.hour, now())) openForm(s.obs_date, s.hour); },
            }, c ? cellText(row, c.data) : '');
        };
        const nurseCell = (s) => {
            const c = cellOf(s);
            return h('td', { class: 'ahx__sheet-c ahx__sheet-n', title: c ? cellTitle(c) : null, style: { padding: '5px 1px', fontSize: '10px' } },
                c ? initialsOf(c.recorded_by_name) : '');
        };
        const tbody = h('tbody', null,
            ...ROWS.map((row) => h('tr', null,
                h('th', { class: 'ahx__sheet-k', scope: 'row', style: LABEL_STYLE }, row.label),
                ...slots.map((s) => valueCell(row, s)))),
            h('tr', null,
                h('th', { class: 'ahx__sheet-k', scope: 'row', style: LABEL_STYLE }, 'Медсестра'),
                ...slots.map(nurseCell)));

        return h('div', { class: 'card ahx__card' },
            head(h('span', { class: 'grow' }), h('span', { class: 'ahx__sheet-tools' }, pager, printBtn, addBtn, foldBtn)),
            st.form ? formEl() : null,
            h('div', { class: 'ahx__sheet-wrap' }, h('table', { class: 'ahx__sheet', style: { minWidth: '1080px' } }, thead, tbody)));
    }

    // Лист не начат: одна строка. Нажали «Начать» — сразу форма текущего часа:
    // лист начинают, чтобы что-то записать.
    function foldedCard() {
        const card = head(
            h('span', { class: 'muted', style: { fontSize: '12px', marginLeft: '6px' } }, 'Ведётся, если у ребёнка есть проблемы.'),
            h('span', { class: 'grow' }),
            h('button', { class: 'btn btn-outline btn-sm', type: 'button',
                onclick: () => { st.open = true; const s = slotOf(now()); openForm(s.obs_date, s.hour); } },
                Icon('Plus', { size: 13 }), ' Начать почасовое наблюдение'));
        card.style.marginBottom = '0';
        return h('div', { class: 'card ahx__card' }, card);
    }

    function errorCard() {
        return h('div', { class: 'card ahx__card', style: { background: WARN.bg, border: '1px solid ' + WARN.border } },
            head(
                h('span', { class: 'muted', style: { flex: 1, fontSize: '12.5px', marginLeft: '6px' } }, tr('Не удалось загрузить') + ': ' + st.error),
                h('button', { class: 'btn btn-sm', type: 'button', onclick: () => load() }, 'Повторить')));
    }

    function paint() {
        clear(el);
        if (st.phase === 'loading') { el.style.display = 'none'; return; }
        if (st.phase === 'error') { el.style.display = ''; el.appendChild(errorCard()); return; }
        // Не младенец и листа нет — карточки нет, и места она не занимает.
        if (!isBaby(st.ctx.birth_date, now()) && !st.cells.length) { el.style.display = 'none'; return; }
        el.style.display = '';
        if (!st.cells.length && !st.open) { el.appendChild(foldedCard()); return; }
        st.day = clampDay(st.day || lastDay());
        el.appendChild(sheetCard());
        scrollToFocusHour(el);
    }

    load();
    return el;
}
