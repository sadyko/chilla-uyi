// public/js/admin/views/admission-forms.js
// ADMISSION_FORMS_V1 — документ госпитализации в карточке койки.
//
// После поступления сестра заполняет бумажный бланк: на ребёнка — «Справка о
// состоянии ребёнка» (Chaqaloq holati toʻgʻrisida maʼlumotnoma), на мать —
// «Чек-лист состояния после родов» (Tugʻruqdan keyingi holatni baholash uchun
// chek-list). Здесь то же самое делается в карточке койки:
//
//   · карточка в левой колонке, под «Проживанием»: КРАСНАЯ, пока документ не
//     заполнен, ЗЕЛЁНАЯ с номером и главными показателями — после (тот же язык
//     цвета, что у блока «Мать», MOTHER_TONE_V1);
//   · кнопка открывает окно с полями в порядке бумажного бланка. То, что система
//     знает сама (имя, дата рождения, пол, мать, палата, время поступления), уже
//     стоит на месте — набирают только показатели и ответы;
//   · готовый документ печатается в раскладке бумажного бланка, по-узбекски.
//
// Какие в бланке поля, решает не этот файл, а описание в
// shared/admission-forms.js: окно рисуется по нему, сервер им же проверяет
// запрос, печать по нему же собирает лист.
//
// Кому какой документ: младенцу (младше года — та же граница, что у блока
// «Мать») — справка, остальным — чек-лист. Уже начатый документ остаётся на
// карточке, даже если ребёнку за время госпитализации исполнился год.

import { supabase } from '../../supabase.js';
import { h, Icon, clear, toast } from '../ui.js';
import { tr, trTo } from '../i18n.js';
import { isBaby } from '../../shared/mother-link.js';
import {
    FORMS, formKindFor, formFields, fieldKeys, fieldLabel, cleanFormData, summaryRows, yesNoLabels,
    ageYears, todayYmd, formatYmd, isYmd,
} from '../../shared/admission-forms.js';
import { buildFormPrintHtml } from '../../shared/admission-form-print.js';
import { loadPrintBranding } from '../print-branding.js?v=fin2';   // PRINT_BRANDING_V1

// Цвет карточки отвечает на вопрос «документ заполнен?» с одного взгляда.
const TONE = {
    filled:  { bg: 'var(--ok-50, #ecfdf5)',   border: 'var(--ok-200, #bde5cd)',   title: 'var(--ok-700, #047857)' },
    missing: { bg: 'var(--crit-50, #fef2f2)', border: 'var(--crit-200, #fecaca)', title: 'var(--crit-700, #b91c1c)' },
    // Не прочитали — не знаем, заполнен ли: ни зелёный, ни красный не правда.
    unknown: { bg: 'var(--warn-50, #fffbeb)', border: 'var(--warn-200, #fde68a)', title: 'var(--warn-700, #b45309)' },
};

const pad2 = (n) => String(n).padStart(2, '0');
const errText = (e) => (e && e.message) || String(e);

// Момент из базы (UTC) — местной датой и временем: «06.11.2026 12:20».
function localDateTime(iso) {
    const d = new Date(iso || '');
    if (Number.isNaN(d.getTime())) return '';
    return `${pad2(d.getDate())}.${pad2(d.getMonth() + 1)}.${d.getFullYear()} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}
// То же — в виде, который понимает <input type="datetime-local">.
function localInputValue(iso) {
    const d = new Date(iso || '');
    if (Number.isNaN(d.getTime())) return '';
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

// То, что бланк берёт из системы, — готовыми строками. t — перевод: на экране
// это язык интерфейса, в печати — узбекский.
function autoValues(ctx, t = tr) {
    const age = ageYears(ctx.birth_date);
    return {
        patient_name: ctx.patient_name || '',
        birth_date: formatYmd(ctx.birth_date),
        sex: ctx.gender === 'male' ? t('Мальчик') : ctx.gender === 'female' ? t('Девочка') : '',
        mother_name: ctx.mother_name || '',
        admitted_at: localDateTime(ctx.admitted_at),
        age: age == null ? '' : String(age),
        ward: [ctx.ward, ctx.bed].filter(Boolean).join(' · '),
    };
}

// Отказ проверки — словами, на языке интерфейса.
function refusalText(e) {
    const fill = (s) => tr(s).replace('{field}', tr(e.field)).replace('{min}', e.min).replace('{max}', e.max);
    switch (e.code) {
        case 'range':     return fill('Проверьте значение: {field} ({min}–{max}).');
        case 'number':    return fill('{field}: нужно число.');
        case 'integer':   return fill('{field}: нужно целое число.');
        case 'time':      return fill('{field}: проверьте время.');
        case 'datetime':  return fill('{field}: проверьте дату и время.');
        case 'bp_pair':   return fill('{field}: укажите оба числа давления.');
        case 'text_long': return fill('{field}: слишком длинный текст.');
        default:          return fill('{field}: недопустимое значение.');
    }
}

const kv = (k, v) => h('div', { style: { display: 'flex', justifyContent: 'space-between', gap: '12px', padding: '3px 0', fontSize: '12.5px' } },
    h('span', { class: 'muted' }, k), h('span', { style: { fontWeight: 600, textAlign: 'right' } }, v || '—'));

// ---------------------------------------------------------------------------
// Карточка в левой колонке карточки койки
// ---------------------------------------------------------------------------
// Возвращает один элемент на всё время жизни карточки койки: левую колонку
// перерисовывают, и собранная заново карточка каждый раз заново ходила бы на
// сервер.
export function admissionFormCard(admissionId) {
    const el = h('div');   // пусто, пока не пришёл ответ
    // phase: loading | ready | error
    const st = { phase: 'loading', forms: [], ctx: {}, error: '' };

    async function load() {
        try {
            const { data, error } = await supabase.rpc('admission_forms', { admission_id: admissionId });
            if (error) throw error;
            st.forms = (data && data.forms) || [];
            st.ctx = (data && data.context) || {};
            st.phase = 'ready';
        } catch (e) {
            // Не прочитали — так и говорим. «Не заполнено» здесь было бы ложью:
            // документ мог быть заполнен, и его начали бы вести заново.
            console.warn('[ward] admission forms:', errText(e));
            st.phase = 'error';
            st.error = errText(e);
        }
        paint();
    }

    // Какой документ показывать и сохранён ли он уже.
    function current() {
        const want = formKindFor(isBaby(st.ctx.birth_date));
        const saved = st.forms.find((f) => f.kind === want) || st.forms.find((f) => FORMS[f.kind]) || null;
        return { kind: saved ? saved.kind : want, saved };
    }

    async function openForm() {
        await load();   // свежие данные: мать могли привязать минуту назад
        if (st.phase !== 'ready') return;
        const { kind, saved } = current();
        formWindow({ admissionId, kind, saved, ctx: st.ctx, onSaved: load });
    }

    function print() {
        const first = current();
        if (!first.saved) return;
        // Окно открываем СРАЗУ, в обработчике щелчка: открытое после ожидания
        // сервера браузер считает непрошеным и блокирует.
        const w = window.open('', '_blank', 'width=900,height=1100');
        if (!w) { toast(tr('Браузер заблокировал окно печати — разрешите всплывающие окна.'), 'fail'); return; }
        (async () => {
            await load();
            const doc = current().saved || first.saved;
            // PRINT_BRANDING_V1 — шапка из «Настройки → Компания», свежая: логотип,
            // загруженный минуту назад, попадает в бланк без перезагрузки страницы.
            let brand = {};
            try { brand = await loadPrintBranding(); }
            catch (e) { console.warn('[ward] print branding:', errText(e)); }   // без шапки бланк всё равно печатается
            // Бланк клиники ведётся по-узбекски, на каком бы языке ни был экран.
            const uz = (str) => trTo(str, 'uz');
            const html = buildFormPrintHtml({
                kind: doc.kind, docNo: doc.doc_no, docDate: doc.doc_date, data: doc.data,
                auto: autoValues(st.ctx, uz), gender: st.ctx.gender || null,
                logoUrl: brand.logoUrl || null, clinicName: brand.clinicName || '',
                clinicAddress: brand.address || '', clinicPhone: brand.phone || '', accent: brand.accent || null, tr: uz,
            });
            w.document.open(); w.document.write(html); w.document.close();
        })();
    }

    function paint() {
        clear(el);
        if (st.phase === 'loading') return;
        const head = (text, tone) => h('div', { style: { fontSize: '11px', fontWeight: 800, letterSpacing: '.06em', textTransform: 'uppercase', color: tone.title, marginBottom: '8px' } }, text);
        const boxOf = (tone) => {
            const box = h('div', { class: 'card', style: { padding: '16px', background: tone.bg, border: '1px solid ' + tone.border } });
            el.appendChild(box);
            return box;
        };

        if (st.phase === 'error') {
            boxOf(TONE.unknown).appendChild(h('div', { class: 'row', style: { gap: '8px', alignItems: 'center' } },
                h('span', { class: 'muted', style: { flex: 1, fontSize: '12.5px' } }, tr('Не удалось загрузить') + ': ' + st.error),
                h('button', { class: 'btn btn-sm', type: 'button', onclick: () => load() }, 'Повторить')));
            return;
        }

        const { kind, saved } = current();
        const form = FORMS[kind];
        if (!saved) {
            const box = boxOf(TONE.missing);
            box.appendChild(head(form.title, TONE.missing));
            box.appendChild(h('div', { class: 'row', style: { gap: '8px', alignItems: 'center' } },
                h('span', { class: 'muted', style: { flex: 1, fontSize: '12.5px' } }, 'Не заполнено'),
                h('button', { class: 'btn btn-sm', type: 'button', onclick: () => openForm() }, 'Заполнить')));
            return;
        }

        const box = boxOf(TONE.filled);
        box.appendChild(head(form.title, TONE.filled));
        box.appendChild(h('div', { style: { fontWeight: 700, fontSize: '13px', marginBottom: '4px' } }, '№ ' + saved.doc_no + ' · ' + formatYmd(saved.doc_date)));
        for (const r of summaryRows(kind, saved.data, tr)) box.appendChild(kv(r.label, r.value));
        box.appendChild(h('div', { class: 'row', style: { gap: '8px', alignItems: 'center', marginTop: '10px' } },
            h('button', { class: 'btn btn-sm', type: 'button', onclick: () => openForm() }, Icon('Edit', { size: 13 }), ' ', 'Изменить'),
            h('span', { style: { flex: 1 } }),
            h('button', { class: 'btn btn-sm', type: 'button', onclick: () => print() }, Icon('Print', { size: 13 }), ' ', 'Печать')));
    }

    load();
    return el;
}

// ---------------------------------------------------------------------------
// Окно заполнения
// ---------------------------------------------------------------------------
const INPUT_STYLE = { height: '34px', padding: '0 10px', border: '1px solid var(--ink-200)', borderRadius: '9px',
    fontFamily: 'inherit', fontSize: '13.5px', outline: 'none', boxSizing: 'border-box', background: '#fff' };
const PILL_ON = { background: 'var(--primary-600, #1f7a72)', borderColor: 'var(--primary-600, #1f7a72)', color: '#fff', fontWeight: 700 };

// С чем открывается окно: сохранённые значения строками (поля ввода хранят строки).
function initialValues(kind, saved, ctx) {
    const d = (saved && saved.data) || {};
    const vals = {};
    for (const f of formFields(kind)) {
        for (const k of fieldKeys(f)) {
            const v = d[k];
            if (Array.isArray(v)) vals[k] = [...v];
            else if (v !== undefined && v !== null) vals[k] = String(v);
        }
        // Выписку уже провели в системе — подставляем её время, чтобы не набирать.
        if (f.key === 'discharge_at' && vals.discharge_at === undefined && ctx.discharged_at) {
            vals.discharge_at = localInputValue(ctx.discharged_at);
        }
    }
    return vals;
}

function formWindow({ admissionId, kind, saved, ctx, onSaved }) {
    const form = FORMS[kind];
    const vals = initialValues(kind, saved, ctx);
    let dirty = false;
    const touch = () => { dirty = true; };

    const overlay = h('div', { class: 'modal' });
    const close = () => { overlay.remove(); document.removeEventListener('keydown', onKey, true); };
    // Набранное не теряем молча: бланк длинный, а промахнуться мимо окна легко.
    const tryClose = () => { if (dirty && !confirm(tr('Закрыть без сохранения?'))) return; close(); };
    // Escape ловим первыми и дальше не пускаем: иначе он закрыл бы карточку койки
    // ПОД этим окном, а само окно осталось бы висеть.
    const onKey = (ev) => { if (ev.key !== 'Escape') return; ev.stopPropagation(); tryClose(); };
    document.addEventListener('keydown', onKey, true);
    overlay.appendChild(h('div', { class: 'modal-backdrop', onclick: tryClose }));

    // ---- поля ----
    function input(key, { type = 'text', width = '120px', placeholder = null, inputmode = null, align = 'left' } = {}) {
        const inp = h('input', { type, value: vals[key] || '', placeholder, inputmode, autocomplete: 'off', dataset: { field: key },
            style: { ...INPUT_STYLE, width, textAlign: align } });
        inp.addEventListener('input', () => { vals[key] = inp.value; touch(); });
        return inp;
    }
    // Варианты ответа кнопками: одиночный выбор снимается повторным нажатием
    // (у радиокнопки «снять» нельзя, а ошибиться клеткой на бланке — обычное дело).
    function pills(key, options, multi, onChange) {
        const wrap = h('div', { class: 'row', style: { gap: '6px', flexWrap: 'wrap' } });
        const isOn = (v) => (multi ? (vals[key] || []).includes(v) : vals[key] === v);
        const paintPills = () => {
            clear(wrap);
            for (const o of options) {
                const on = isOn(o.value);
                const b = h('button', { type: 'button', class: 'btn btn-sm', 'aria-pressed': on ? 'true' : 'false',
                    dataset: { field: key, value: o.value, on: on ? '1' : '' }, style: on ? PILL_ON : {} }, o.label);
                b.addEventListener('click', () => {
                    if (multi) {
                        const cur = vals[key] || [];
                        vals[key] = cur.includes(o.value) ? cur.filter((x) => x !== o.value) : [...cur, o.value];
                    } else {
                        vals[key] = vals[key] === o.value ? undefined : o.value;
                    }
                    touch(); paintPills();
                    if (onChange) onChange();
                });
                wrap.appendChild(b);
            }
        };
        paintPills();
        return wrap;
    }
    function yesNo(f) {
        const l = yesNoLabels(f);
        const note = h('div');
        // Пояснение («Bor: ____») нужно только при ответе «есть».
        const paintNote = () => {
            clear(note);
            if (vals[f.key] !== 'yes') return;
            note.appendChild(h('div', { style: { marginTop: '6px' } }, input(f.key + '_note', { width: '100%', placeholder: 'Уточните' })));
        };
        const wrap = h('div', null, pills(f.key, [{ value: 'no', label: l.no }, { value: 'yes', label: l.yes }], false, paintNote), note);
        paintNote();
        return wrap;
    }
    function longText(key) {
        const ta = h('textarea', { rows: '2', dataset: { field: key },
            style: { ...INPUT_STYLE, height: 'auto', width: '100%', padding: '8px 10px', resize: 'vertical' } });
        ta.value = vals[key] || '';   // свойством, а не текстом внутри: h() перевёл бы набранное как подпись
        ta.addEventListener('input', () => { vals[key] = ta.value; touch(); });
        return ta;
    }

    const LABEL = { fontSize: '13px', fontWeight: 600 };
    const inline = (label, control) => h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px', padding: '4px 0' } },
        h('span', { style: { ...LABEL, flex: 1, minWidth: 0 } }, label), control);
    const stacked = (label, control) => h('div', { style: { padding: '6px 0' } },
        h('div', { style: { ...LABEL, marginBottom: '6px' } }, label), control);

    function fieldRow(f) {
        const label = (f.no != null ? f.no + '. ' : '') + fieldLabel(f, tr);
        switch (f.type) {
            case 'number':   return inline(label, input(f.key, { inputmode: 'decimal', width: '110px', align: 'right' }));
            case 'time':     return inline(label, input(f.key, { type: 'time', width: '120px' }));
            case 'datetime': return inline(label, input(f.key, { type: 'datetime-local', width: '210px' }));
            case 'bp':       return inline(label, h('span', { class: 'row', style: { gap: '6px', alignItems: 'center' } },
                input(f.key + '_sys', { inputmode: 'numeric', width: '72px', align: 'right' }), h('span', { class: 'muted' }, '/'),
                input(f.key + '_dia', { inputmode: 'numeric', width: '72px', align: 'right' })));
            case 'text':     return f.long ? stacked(label, longText(f.key)) : inline(label, input(f.key, { width: '280px' }));
            case 'choice':   return stacked(label, pills(f.key, f.options, false));
            case 'multi':    return stacked(label, pills(f.key, f.options, true));
            case 'yesno':    return stacked(label, yesNo(f));
            default:         return null;
        }
    }

    const sectionTitle = (text) => h('div', { style: { fontSize: '11.5px', fontWeight: 800, letterSpacing: '.05em', textTransform: 'uppercase',
        color: 'var(--primary-700)', margin: '14px 0 6px', paddingBottom: '5px', borderBottom: '1px solid var(--ink-100)' } }, text);

    // ---- тело окна ----
    const dateInp = h('input', { type: 'date', value: (saved && saved.doc_date) || todayYmd(), dataset: { field: 'doc_date' }, style: { ...INPUT_STYLE, width: '160px' } });
    dateInp.addEventListener('input', touch);

    const auto = autoValues(ctx);
    const body = h('div');
    body.appendChild(inline('Дата документа', dateInp));
    if (form.intro.title) body.appendChild(sectionTitle(form.intro.title));
    // Это система знает сама — показываем, но набирать не даём.
    body.appendChild(h('div', { style: { padding: '8px 12px', borderRadius: '10px', background: 'var(--ink-25, #fafbfc)', border: '1px solid var(--ink-100)', margin: '6px 0' } },
        ...form.intro.auto.map((a) => kv(a.label, auto[a.from]))));
    for (const f of form.intro.fields || []) body.appendChild(fieldRow(f));
    for (const s of form.sections) {
        body.appendChild(sectionTitle(s.title));
        for (const f of s.fields) body.appendChild(fieldRow(f));
    }

    // ---- сохранение ----
    const saveBtn = h('button', { class: 'btn btn-primary', type: 'button' }, 'Сохранить');
    saveBtn.addEventListener('click', async () => {
        const docDate = dateInp.value;
        if (!isYmd(docDate)) { toast(tr('Проверьте дату документа.'), 'fail'); return; }
        // Та же проверка, что сделает сервер: опечатку видно сразу, без запроса.
        const { data, error } = cleanFormData(kind, vals);
        if (error) { toast(refusalText(error), 'fail'); return; }
        if (!Object.keys(data).length) { toast(tr('Заполните хотя бы одно поле.'), 'fail'); return; }
        saveBtn.disabled = true;
        const res = await supabase.rpc('save_admission_form', { admission_id: admissionId, kind, doc_date: docDate, data });
        saveBtn.disabled = false;
        // Отказ сервера оставляет окно открытым со всем набранным.
        if (res.error) { toast(tr('Не удалось сохранить') + ': ' + errText(res.error), 'fail'); return; }
        toast(tr('Документ сохранён.'), 'ok');   // toast текст сам не переводит
        close();
        if (onSaved) await onSaved();
    });

    overlay.appendChild(h('div', { class: 'modal-card modal-compact', style: { width: '680px', maxWidth: 'calc(100vw - 32px)', maxHeight: 'calc(100vh - 48px)', display: 'flex', flexDirection: 'column' } },
        h('header', { class: 'modal-head' },
            h('h2', null, Icon('Edit', { size: 16 }), ' ', tr(form.title) + (saved ? ' · № ' + saved.doc_no : '')),
            h('button', { class: 'modal-close', type: 'button', onclick: tryClose }, '×')),
        // .modal-body — grid, и он растягивает строки; содержимому нужна своя высота.
        h('div', { class: 'modal-body', style: { display: 'block', flex: 1, minHeight: 0, overflowY: 'auto' } }, body),
        h('footer', { class: 'modal-foot' },
            h('button', { class: 'btn', type: 'button', onclick: tryClose }, 'Отмена'),
            h('span', { class: 'grow' }), saveBtn)));
    document.body.appendChild(overlay);
}
