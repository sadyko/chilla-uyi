// Ward & beds — INPATIENT_LOCAL_V1. Fresh local bed board + admit/discharge,
// built on the local /api (the legacy cloud beds.js was Supabase/RLS-coupled).
// Occupancy is DERIVED from active admissions (not trusted from beds.status),
// mirroring easymed's currentByBed map. Money is server-side:
//   admit_patient / discharge_patient / set_bed_status (server/services/rpc/inpatient.js)
//   discharge computes the accommodation charge and creates an unpaid invoice,
//   which then appears in the Cashier's outstanding list.
// Deferred vs easymed (flagged): transfers/home-bed, per-stay service/product
// line-items, prescriptions, monthly continuable accrual, full-screen console.

import { supabase } from '../../supabase.js';
import { isAccommodationLine, isServiceLine, isGoodsLine, ACCOMMODATION_LABEL } from '../../shared/accommodation-line.js';
import { selectionState, toggleAll } from '../../shared/line-selection.js?v=ls1';   // LINE_SELECT_ALL_V1
import { CAT_ORDER, categoryOf, filterCatalog, categoryCounts } from '../../shared/service-categories.js';   // SERVICE_CATALOG_FILTER_V1   // ACCOMMODATION_AS_SERVICE_V1
import { h, Icon, clear, toast, Tag, field, fmtDateTime, initials } from '../ui.js';
import { tr } from '../i18n.js';
import { loadMotherForPatient, addPatientRelationship, removePatientRelationship, loadChildrenForPatient } from '../data.js?v=fin2';   // MOTHER_LINK_V1, CHILD_LINK_V1
import { babyAge, ymdLocal } from '../../shared/baby-sheet.js?v=bv1';   // CHILD_LINK_V1 — возраст ребёнка в днях
import { isBaby } from '../../shared/mother-link.js';   // MOTHER_LINK_V1
import { searchableSelect } from './searchable-select.js?v=ss2';   // SEARCHABLE_SELECT_V1
import { searchTokens, searchOrTerms } from '../patient-search.js?v=ps3';   // PATIENT_SEARCH_ORDER_V1
import { renderAdmissionHealth } from './admission-health.js?v=ahx3';   // ADMISSION_HEALTH_V1
import { admissionFormCard } from './admission-forms.js?v=fin2';   // ADMISSION_FORMS_V1
import { babyHourlyCard } from './baby-hourly.js?v=fin2';   // BABY_HOURLY_V1
import { bookingModal, bookingsTab, bookingLine, isDue } from './bed-bookings.js?v=bb1';   // BED_BOOKING_V1
import { nextBookingForBed } from '../../shared/bed-bookings.js';   // BED_BOOKING_V1
import { todayYmd } from '../../shared/admission-forms.js';   // BED_BOOKING_V1
// PATIENT_FORM_REUSE_V1 — своя метка ?v=, а НЕ та же, что у admin.js.
//
// registration.js держит состояние формы (пол, фото, опекун) на уровне модуля,
// и экран регистрации намеренно переживает уход с него: начатая карточка
// сохраняется как черновик. Общий экземпляр означал бы, что открытое отсюда
// окно стирает этот черновик своим resetState(). Отдельная метка даёт
// отдельный экземпляр — черновик регистратуры остаётся нетронутым.
import { patientFormCard, openDuplicatePatientDialog } from './registration.js?v=fin2pf';
// WARD_DECIDES_V1 — тип койки берётся у её палаты, своего у койки нет.
import { bedType, wardRate, wardsTakenWhole, bedBlockedByWholeWard, wardHasWholePrice } from '../../shared/ward-rate.js?v=wr4';

const STATUS = {
    free:        { label: 'Free',        bg: 'var(--ok-50, #e9f7ef)',   fg: 'var(--ok-700, #1a7a44)',   bd: 'var(--ok-200, #bde5cd)' },
    occupied:    { label: 'Occupied',    bg: 'var(--primary-50, #e8f3f2)', fg: 'var(--primary-700, #1f7a72)', bd: 'var(--primary-200, #bcdedb)' },
    cleaning:    { label: 'Cleaning',    bg: 'var(--warn-50, #fdf5e6)', fg: 'var(--warn-700, #9a6b00)', bd: 'var(--warn-200, #f0dca8)' },
    maintenance: { label: 'Out of svc.', bg: 'var(--ink-50, #f1f2f4)',  fg: 'var(--ink-600, #545b66)',  bd: 'var(--ink-200, #d5d8dd)' },
    // WHOLE_WARD_V1 — койка пуста, но палата оплачена целиком: занять нельзя.
    // Цвет намеренно НЕ зелёный: зелёное на этом табло значит «сюда можно».
    whole:       { label: 'Whole ward',  bg: 'var(--ink-50, #f1f2f4)',  fg: 'var(--ink-600, #545b66)',  bd: 'var(--ink-200, #d5d8dd)' },
};
const PATHWAYS = [['therapy', 'Therapy (medical)'], ['surgical', 'Surgical']];

// BED_BOOKING_V1 — «16.11.2026» из 'YYYY-MM-DD'.
const fmtDmy = (ymd) => (ymd && /^\d{4}-\d{2}-\d{2}/.test(ymd) ? ymd.slice(8, 10) + '.' + ymd.slice(5, 7) + '.' + ymd.slice(0, 4) : '');

function fmtPrice(n) {
    const v = Math.round(Number(n) || 0);
    const sign = v < 0 ? '-' : '';
    return sign + String(Math.abs(v)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
}
function lengthOfStay(fromIso) {
    const ms = Date.now() - Date.parse(fromIso);
    if (!Number.isFinite(ms) || ms < 0) return '—';
    const h = Math.floor(ms / 3600000);
    if (h < 48) return h + ' h';
    return Math.floor(h / 24) + ' d';
}
// Client-side ESTIMATE only (server is authoritative on discharge).
// WARD_DECIDES_V1 / WHOLE_WARD_V1 — ставку берём из ОБЩЕГО правила
// (shared/ward-rate.js), тем же, которым считает сервер.
//
// Здесь была третья его копия, и она успела разойтись с остальными дважды: всё
// ещё перебивала палату ценой койки (отменено миграцией 077) и не знала про
// «палату целиком». В карточке из-за этого стояло «Ставка 360 000 / день», а
// счёт выставлялся на 410 000 — сотрудник и пациент видели одну цену, платили
// другую.
function estimateCharge(ward, adm, discountPct = 0) {
    // SURGICAL_RATE_V1 — тариф хирургии тоже участвует: без него карточка снова
    // показывала бы цену палаты, а счёт выставлялся бы по тарифу.
    const { mode, rate } = wardRate(ward, {
        wholeWard: !!(adm && adm.whole_ward === 1),
        surgical: (adm && adm.pathway === 'surgical') ? _inpatientSettings : null,
    });
    const ms = Math.max(0, Date.now() - Date.parse(adm && adm.admitted_at));
    let units;
    if (mode === 'daily') { let d = Math.floor(ms / 86400000) + 1; if (d > 1) d -= 1; units = Math.max(1, d); }
    else units = Math.max(1, Math.ceil(ms / 3600000));
    const gross = Math.round(units * (rate || 0));
    const net = Math.round(gross * (1 - Math.min(100, Math.max(0, discountPct)) / 100));
    return { mode, rate: rate || 0, units, gross, net, unitLabel: mode === 'daily' ? 'day' : 'hour' };
}

// SURGICAL_RATE_V1 — настройки стационара (тариф хирургии). Грузятся один раз
// при отрисовке раздела; до загрузки тариф не применяется, и оценка совпадает с
// прежней — по палате.
let _inpatientSettings = null;
// ADMISSION_PAYER_COVER_V1 — плательщиков берём отдельным плоским запросом, а
// НЕ embed'ом admissions→payers: embed требует свежего schema-registry на
// сервере, и на не перезапущенном сервере он валит всё табло («unknown embed»).
// Плоский select payers таблицы поддерживается давно — табло не зависит от
// перезапуска. id→{name,kind}.
let _payersById = new Map();

let state = { tab: 'board', wardFilter: 'all', statusFilter: 'all' };

// MOTHER_LINK_V1 — переход в другой раздел (admin.js передаёт его вторым
// аргументом). Нужен карточке койки: из неё открывают профиль матери.
let navigateRef = null;

export async function renderWardBeds(container, ctx = {}) {
    navigateRef = (ctx && ctx.onNavigate) || null;
    clear(container);
    state = { tab: 'board', wardFilter: 'all', statusFilter: 'all' };
    const root = h('div', { class: 'fade-in' });
    container.appendChild(root);
    await paint(root);
}

async function loadData() {
    const [wardsR, bedsR, admR, setR, payR, bookR] = await Promise.all([
        supabase.from('wards').select('*').eq('active', 1).order('name'),
        supabase.from('beds').select('*, wards(name)').eq('active', 1).order('code'),
        supabase.from('admissions').select('*, patients(mrn, full_name), users(full_name)').eq('status', 'active'),
        supabase.from('inpatient_settings').select('surgical_price_per_day, surgical_price_per_hour').eq('id', 1),   // SURGICAL_RATE_V1
        supabase.from('payers').select('id, name, kind').eq('active', 1),   // ADMISSION_PAYER_COVER_V1 — имя коверера для плашки
        supabase.rpc('bed_bookings', {}),   // BED_BOOKING_V1 — действующие брони коек
    ]);
    if (wardsR.error) throw wardsR.error;
    if (bedsR.error) throw bedsR.error;
    if (admR.error) throw admR.error;
    // SURGICAL_RATE_V1 — тариф хирургии. Ошибка не роняет табло: без тарифа
    // оценка просто считается по палате, как до его появления.
    _inpatientSettings = (!setR.error && setR.data && setR.data[0]) || null;
    // Плательщики — тоже не критично: нет имени → плашка скажет «организация».
    _payersById = new Map(((!payR.error && payR.data) || []).map(p => [p.id, p]));
    const currentByBed = new Map();
    for (const a of (admR.data || [])) if (a.bed_id != null) currentByBed.set(a.bed_id, a);
    // WHOLE_WARD_V1 — какие палаты выкуплены целиком (правило общее с сервером).
    const takenWhole = wardsTakenWhole(admR.data || []);
    // BED_BOOKING_V1 — ближайшая бронь каждой койки. Сбой чтения броней табло не
    // роняет: плитки просто остаются без строки брони (и об этом сказано в консоли).
    if (bookR.error) console.warn('[ward] bookings:', bookR.error.message || bookR.error);
    const bookings = (!bookR.error && bookR.data && bookR.data.bookings) || [];
    const today = (!bookR.error && bookR.data && bookR.data.today) || todayYmd();
    const bookingByBed = new Map();
    for (const b of (bedsR.data || [])) { const bk = nextBookingForBed(bookings, b, today); if (bk) bookingByBed.set(b.id, bk); }
    const data = { wards: wardsR.data || [], beds: bedsR.data || [], admissions: admR.data || [], currentByBed, takenWhole, bookings, bookingByBed, today };
    _lastData = data;
    return data;
}
// BED_BOOKING_V1 — последние прочитанные справочники табло: окну брони нужны
// палаты и койки, а звать сервер ради них второй раз незачем.
let _lastData = null;

// Effective status of a bed = occupied if an active admission points at it,
// else the housekeeping status stored on the bed.
function bedStatus(bed, currentByBed, takenWhole) {
    if (currentByBed.has(bed.id)) return 'occupied';
    // WHOLE_WARD_V1 — свободная койка в палате, занятой целиком, не свободна:
    // сервер сюда никого не пустит, и звать «Tap to admit» значит обещать то,
    // что закончится отказом после заполненной формы.
    if (bedBlockedByWholeWard(bed, takenWhole)) return 'whole';
    return bed.status === 'occupied' ? 'occupied' : bed.status;
}

async function paint(root) {
    clear(root);
    let bookingsTabBtn = null;   // BED_BOOKING_V1 — счётчик броней дописывается после загрузки
    root.appendChild(h('div', { class: 'page-head' },
        h('div', null,
            h('h1', { class: 'page-title' }, 'Ward & beds'),
            h('p', { class: 'page-subtitle' }, 'Live bed board, admissions and discharges. Click a bed to act on it.'),
        ),
        h('div', { class: 'row', style: { gap: '10px', alignItems: 'center', flexWrap: 'wrap' } },
            h('div', { class: 'segmented' },
                tabBtn('Bed board', 'board', root),
                tabBtn('Admissions', 'admissions', root),
                bookingsTabBtn = tabBtn('Бронь', 'bookings', root),   // BED_BOOKING_V1
            ),
            // BED_BOOKING_V1 — забронировать койку на будущее: с любой вкладки табло.
            h('button', { class: 'btn btn-primary btn-sm', type: 'button',
                onclick: () => bookingModal({ wards: (_lastData && _lastData.wards) || [], beds: (_lastData && _lastData.beds) || [], onSaved: () => paint(root) }) },
                Icon('Calendar', { size: 14 }), ' Забронировать'),
        ),
    ));

    let data;
    try { data = await loadData(); }
    catch (e) {
        root.appendChild(h('div', { class: 'card', style: { padding: '18px' } }, h('div', { class: 'empty' }, 'Could not load: ' + ((e && e.message) || e))));
        return;
    }

    // BED_BOOKING_V1 — сколько броней действует (в том числе на сегодня).
    if (bookingsTabBtn && data.bookings.length) {
        bookingsTabBtn.appendChild(h('span', { style: { marginLeft: '6px', padding: '0 7px', borderRadius: '999px', background: 'var(--warn-100, #fde68a)', color: 'var(--warn-800, #8a6116)', fontSize: '11px', fontWeight: 700 } }, String(data.bookings.length)));
    }
    if (state.tab === 'admissions') { root.appendChild(await admissionsTable()); return; }
    if (state.tab === 'bookings') {
        root.appendChild(bookingsTab({ wards: data.wards, beds: data.beds,
            onAdmit: (b) => admitForBooking(b, root),
            onChanged: () => paint(root) }));
        return;
    }

    // KPI strip (also status filters)
    const counts = { all: data.beds.length, free: 0, occupied: 0, cleaning: 0, maintenance: 0, whole: 0 };
    for (const b of data.beds) counts[bedStatus(b, data.currentByBed, data.takenWhole)]++;
    root.appendChild(kpiStrip(counts, root));

    // Ward filter pills
    root.appendChild(wardPills(data, root));

    // Ward cards
    const grid = h('div', { style: { display: 'grid', gap: '16px' } });
    const wards = state.wardFilter === 'all' ? data.wards : data.wards.filter(w => String(w.id) === String(state.wardFilter));
    let shownBeds = 0;
    for (const w of wards) {
        const wardBeds = data.beds.filter(b => b.ward_id === w.id
            && (state.statusFilter === 'all' || bedStatus(b, data.currentByBed, data.takenWhole) === state.statusFilter));
        if (!wardBeds.length) continue;
        shownBeds += wardBeds.length;
        grid.appendChild(wardCard(w, wardBeds, data, root));
    }
    if (!shownBeds) grid.appendChild(h('div', { class: 'card', style: { padding: '20px' } }, h('div', { class: 'empty' }, 'No beds match. Add wards & beds in Settings → Стационар.')));
    root.appendChild(grid);
}

function tabBtn(label, tab, root) {
    const b = h('button', { class: 'segmented-btn' + (state.tab === tab ? ' on' : ''), type: 'button', onclick: () => { state.tab = tab; paint(root); } }, label);
    return b;
}

function kpiStrip(counts, root) {
    const occPct = counts.all ? Math.round(counts.occupied / counts.all * 100) : 0;
    const tile = (key, label, sub) => {
        const active = state.statusFilter === key;
        return h('div', {
            class: 'card', style: {
                flex: '1 1 120px', minWidth: '120px', padding: '12px 14px', cursor: 'pointer',
                outline: active ? '2px solid var(--primary-400, #7cc4bd)' : 'none',
            },
            onclick: () => { state.statusFilter = active ? 'all' : key; paint(root); },
        },
            h('div', { class: 'muted', style: { fontSize: '11px', textTransform: 'uppercase', letterSpacing: '.04em' } }, label),
            h('div', { style: { fontSize: '22px', fontWeight: 700, marginTop: '2px' } }, String(counts[key])),
            sub ? h('div', { class: 'muted', style: { fontSize: '11px' } }, sub) : null,
        );
    };
    return h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '12px', marginBottom: '14px' } },
        tile('all', 'All beds', occPct + '% occupied'),
        tile('free', 'Free', 'available'),
        tile('occupied', 'Occupied', 'in care'),
        tile('cleaning', 'Cleaning', 'turning over'),
        tile('maintenance', 'Out of svc.', 'maintenance'),
    );
}

function wardPills(data, root) {
    const pill = (id, label) => h('button', {
        class: 'segmented-btn' + (String(state.wardFilter) === String(id) ? ' on' : ''),
        type: 'button', onclick: () => { state.wardFilter = id; paint(root); },
    }, label);
    const wrap = h('div', { class: 'segmented', style: { flexWrap: 'wrap', marginBottom: '14px' } }, pill('all', 'All wards · ' + data.beds.length));
    for (const w of data.wards) {
        const n = data.beds.filter(b => b.ward_id === w.id).length;
        wrap.appendChild(pill(w.id, w.name + ' · ' + n));
    }
    return wrap;
}

function wardCard(ward, beds, data, root) {
    const tiles = h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(160px, 1fr))', gap: '10px', padding: '12px 14px' } });
    for (const bed of beds) tiles.appendChild(bedTile(bed, ward, data, root));
    return h('div', { class: 'card' },
        h('div', { class: 'card-header' },
            h('h3', null,
                ward.color ? h('span', { style: { display: 'inline-block', width: '10px', height: '10px', borderRadius: '3px', background: ward.color, marginRight: '7px' } }) : null,
                ward.name,
                h('span', { class: 'muted', style: { fontWeight: 400, fontSize: '12px', marginLeft: '8px' } }, (ward.type || 'general') + ' · ' + (ward.billing_mode || 'daily'))),
            h('span', { class: 'muted', style: { fontSize: '12px' } }, beds.length + ' beds'),
        ),
        tiles,
    );
}

function bedTile(bed, ward, data, root) {
    const st = bedStatus(bed, data.currentByBed, data.takenWhole);
    const style = STATUS[st] || STATUS.free;
    const adm = data.currentByBed.get(bed.id);
    const booking = data.bookingByBed ? data.bookingByBed.get(bed.id) : null;   // BED_BOOKING_V1
    const tile = h('div', {
        dataset: { bedId: String(bed.id) },
        style: {
            border: '1px solid ' + style.bd, background: style.bg, borderRadius: '10px', padding: '10px',
            cursor: 'pointer', minHeight: '84px', display: 'flex', flexDirection: 'column', gap: '4px',
        },
        onclick: () => onBedClick(bed, ward, adm, root, st === 'whole', booking),
    },
        h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '4px' } },
            h('strong', { style: { fontSize: '13px' } }, bed.code),
            h('span', { style: { fontSize: '10px', fontWeight: 700, textTransform: 'uppercase', color: style.fg, marginLeft: 'auto' } }, style.label),
            // BED_BOOKING_V1 — забронировать именно эту койку: кнопка в углу плитки,
            // щелчок по ней плитку не открывает.
            h('button', { type: 'button', title: 'Бронь', class: 'btn btn-ghost btn-sm',
                style: { padding: '2px 5px', minHeight: 0, lineHeight: 1, color: style.fg },
                onclick: (e) => { e.stopPropagation(); bookingModal({ wards: data.wards, beds: data.beds, preset: { ward, bed }, onSaved: () => paint(root) }); } },
                Icon('Calendar', { size: 12 })),
        ),
    );
    if (adm) {
        const p = adm.patients || {};
        tile.appendChild(h('div', { style: { display: 'flex', alignItems: 'center', gap: '7px', marginTop: '2px' } },
            h('span', { style: { width: '26px', height: '26px', borderRadius: '6px', background: 'linear-gradient(135deg, var(--primary-500), var(--primary-700))', color: '#fff', fontSize: '9px', fontWeight: 700, display: 'grid', placeItems: 'center', flex: '0 0 22px' } }, initials(p.full_name || '?')),
            h('div', { style: { minWidth: 0 } },
                h('div', { style: { fontSize: '12px', fontWeight: 600, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' } }, p.full_name || '—'),
                h('div', { class: 'muted', style: { fontSize: '10.5px' } }, (p.mrn ? p.mrn + ' · ' : '') + lengthOfStay(adm.admitted_at)),
            ),
        ));
        if (adm.users && adm.users.full_name) tile.appendChild(h('div', { class: 'muted', style: { fontSize: '10.5px', display: 'flex', alignItems: 'center', gap: '4px' } }, Icon('Stethoscope', { size: 11 }), adm.users.full_name));
    } else {
        tile.appendChild(h('div', { class: 'muted', style: { fontSize: '11px', marginTop: 'auto' } },
            st === 'free' ? 'Tap to admit'
                : st === 'whole' ? 'Палата занята целиком'
                : (bedType(ward) || '—')));
    }
    // BED_BOOKING_V1 — ближайшая бронь койки (или её палаты целиком).
    if (booking) tile.appendChild(bookingLine(booking, data.today));
    return tile;
}

function onBedClick(bed, ward, adm, root, blocked = false, booking = null) {
    const st = adm ? 'occupied' : bed.status;
    if (adm) return bedDetailModal(bed, ward, adm, root);
    // BED_BOOKING_V1 — день заезда наступил, койка свободна: госпитализируем того,
    // кому она обещана. Будущая бронь койку не держит — до неё сюда кладут кого угодно.
    if (st === 'free' && !blocked && booking && isDue(booking, (_lastData && _lastData.today) || todayYmd())) {
        return admitModal(bed, ward, root, { booking });
    }
    // WHOLE_WARD_V1 — койка свободна, но палата выкуплена целиком. Открывать
    // здесь приём нельзя: сервер откажет, и человек узнает об этом, уже
    // заполнив форму.
    if (blocked) {
        toast('Палата занята целиком — пока пациент здесь, класть сюда никого нельзя.', 'info');
        return;
    }
    if (st === 'free') return admitModal(bed, ward, root);
    return housekeepingModal(bed, ward, root);   // cleaning / maintenance
}

// ---------------------------------------------------------------------------
// Admit
// ---------------------------------------------------------------------------
// PATIENT_SEARCH_ORDER_V1 — сколько строк показывать в выпадающем списке.
// Двенадцать, а не восемь: однофамильцев в картотеке десятки, и восьмёрка
// обрывалась раньше, чем регистратор успевал разглядеть нужного. Больше
// двенадцати в выпадашку не помещается — дальше сужают запрос, а не листают.
const ADMIT_SEARCH_LIMIT = 12;

// Один запрос поиска пациента на оба места этого экрана — окно госпитализации
// и привязку матери (MOTHER_LINK_V1). Почему он устроен именно так (слова по
// отдельности, свежие сверху, архивные не отсеиваются) — в admitModal.
function findPatients(q, limit) {
    let sel = supabase.from('patients').select('id, mrn, full_name, active', { count: 'exact' });
    for (const token of searchTokens(q)) sel = sel.or(searchOrTerms(token).join(','));
    return sel.order('id', { ascending: false }).limit(limit);
}

// PATIENT_FORM_REUSE_V1 — пациента из стационара заводят ТОЙ ЖЕ формой, что и
// в регистратуре.
//
// Здесь была своя карточка на три поля — ФИО, телефон, дата рождения — и свой
// прямой insert в patients. Мимо проходило всё остальное: пол, ПИНФЛ и паспорт,
// адрес и махалля, фотография, предупреждение о поведении и, что важнее всего,
// проверка на дубликат. Пациент, поступивший через палату, получал заведомо
// неполную карточку, а дозаполнять её потом никто не возвращался.
//
// Форма и её сохранение теперь одни на оба входа (registration.js,
// patientFormCard). Рамку окна рисуем свою — у каждого экрана она своя, и
// заводить четвёртую копию незачем.
function quickCreatePatient(onCreated) {
    // Выбор уже заведённого пациента в шапке формы: в регистратуре это уход в
    // его карту, здесь — «этот и есть нужный», окно закрывается и человек
    // подставляется в госпитализацию. Уводить со страницы посреди оформления
    // койки нельзя: место и палата потерялись бы.
    const pick = (patient) => {
        if (!patient) return;
        const card = form.card;
        const overlay = card && card.closest ? card.closest('.modal') : null;
        if (overlay) overlay.remove();
        onCreated({ id: patient.id, full_name: patient.fullName || patient.full_name, mrn: patient.mrn });
        toast('Выбран существующий пациент: ' + (patient.fullName || patient.full_name || ''), 'ok');
    };
    const form = patientFormCard({ onPickExisting: pick });

    const submit = async ({ force = false } = {}) => {
        try {
            const patient = await form.save({ force });
            if (!patient) return false;          // форма сама объяснила, чего не хватает
            onCreated(patient);
            toast('Пациент создан: ' + (patient.full_name || '') + (patient.mrn ? ' · ' + patient.mrn : ''), 'ok');
            return true;
        } catch (e) {
            // Дубликат — не ошибка сохранения, а вопрос: тот же это человек или
            // однофамилец. В стационаре ответ «тот же» означает «его и кладём».
            if (e && e.code === 'DUPLICATE_PATIENT' && e.existing) {
                openDuplicatePatientDialog(e, {
                    onOpenExisting: (c) => pick(c),
                    onForceCreate: () => submit({ force: true }).then((ok) => {
                        if (ok) {
                            const overlay = form.card.closest ? form.card.closest('.modal') : null;
                            if (overlay) overlay.remove();
                        }
                    }),
                });
                return false;
            }
            throw e;
        }
    };

    // Ширина как у каталога услуг: форма трёхколоночная, на 520px её секции
    // схлопываются в столбик и перестают читаться.
    modal('Новый пациент', 'User', [form.card], 'Создать', () => submit(), { width: 1000 });
}

// BED_BOOKING_V1 — заселение по брони с вкладки «Бронь»: та же форма, койка и пациент из брони.
function admitForBooking(booking, root) {
    const d = _lastData || { beds: [], wards: [] };
    const bed = d.beds.find((b) => b.id === booking.bed_id);
    const ward = d.wards.find((w) => w.id === booking.ward_id);
    if (!bed) { toast('Койка брони не найдена на табло.', 'fail'); return; }
    admitModal(bed, ward, root, { booking });
}

// opts.booking — BED_BOOKING_V1: пациент уже выбран, после госпитализации бронь закрывается.
function admitModal(bed, ward, root, opts = {}) {
    let patientId = null;
    const searchInp = h('input', {
        type: 'text', placeholder: 'Поиск пациента по имени, MRN, телефону…', autocomplete: 'off',
        style: { width: '100%', boxSizing: 'border-box', padding: '11px 12px 11px 34px', border: '1px solid var(--ink-200)',
                 borderRadius: '10px', fontFamily: 'inherit', fontSize: '13.5px', outline: 'none', transition: 'border-color .12s, box-shadow .12s' },
    });
    searchInp.addEventListener('focus', () => { searchInp.style.borderColor = 'var(--primary-400, #4bb39a)'; searchInp.style.boxShadow = '0 0 0 3px var(--primary-50, #f2faf8)'; });
    searchInp.addEventListener('blur', () => { searchInp.style.borderColor = 'var(--ink-200)'; searchInp.style.boxShadow = 'none'; });
    const searchWrap = h('div', { style: { position: 'relative', flex: 1 } },
        h('span', { style: { position: 'absolute', left: '11px', top: '21px', transform: 'translateY(-50%)', color: 'var(--ink-400)', display: 'flex', pointerEvents: 'none' } }, Icon('Search', { size: 14 })),
        searchInp);
    const results = h('div', { style: { border: '1px solid var(--ink-100)', borderRadius: '8px', marginTop: '4px', maxHeight: '160px', overflow: 'auto', display: 'none' } });
    const chosen = h('div', { class: 'muted', style: { fontSize: '12px', marginTop: '4px' } });
    const booking = opts.booking || null;
    if (booking) {   // BED_BOOKING_V1
        patientId = booking.patient_id;
        searchInp.value = booking.patient_name || '';
        chosen.textContent = 'Выбран: ' + (booking.patient_name || '') + (booking.patient_mrn ? ' · ' + booking.patient_mrn : '');
    }
    let timer = null;
    searchInp.addEventListener('input', () => {
        patientId = null; chosen.textContent = '';
        clearTimeout(timer);
        const q = searchInp.value.trim();
        if (q.length < 2) { results.style.display = 'none'; return; }
        timer = setTimeout(async () => {
          // SEARCH_FAILS_LOUDLY_V1 — сбой поиска обязан быть ВИДЕН.
          //
          // Исключение внутри этого обработчика не показывалось никак: список
          // оставался скрытым, и окно выглядело так, будто пациента в базе нет.
          // Для регистратуры это неотличимо от пустого результата, и разбираться
          // начинают не с той стороны. Теперь ошибка пишется прямо в список.
          try {
            // PATIENT_SEARCH_ORDER_V1 — поиск здесь был свой, мимо общего правила,
            // и «терял» пациентов тремя способами сразу.
            //
            // 1. LIMIT 8 БЕЗ порядка. Компилятор ставит ORDER BY только если его
            //    просили, поэтому SQLite отдавал строки в порядке rowid — самые
            //    СТАРЫЕ. В картотеке 72 тысячи человек, «Абдул» встречается у
            //    1329 из них, и карточка, заведённая сегодня, стояла в конце
            //    этого списка: в восьмёрку она не попадала никогда. Со стойки
            //    это выглядело как «часть пациентов не видна».
            // 2. Вся строка искалась одной НЕПРЕРЫВНОЙ подстрокой: «Тес Дем» не
            //    находило «Тестов Демобек», а перепутанные местами фамилия с
            //    именем — тем более.
            // 3. Телефон искался по написанию, а он лежит в базе двумя видами.
            //
            // Теперь тот же searchTokens/searchOrTerms, что и в списке пациентов,
            // плюс порядок «новые сверху»: ищут почти всегда того, кого только
            // что завели.
            // ARCHIVED_PATIENTS_VISIBLE_V1 — архивных ПОКАЗЫВАЕМ, помечая.
            //
            // Раньше стоял .eq('active', 1), и карточки со снятой отметкой
            // «активен» не находились вовсе. Со стойки это неотличимо от «такого
            // пациента нет», и дальше происходит ровно то, с чем мы боремся всю
            // дорогу: регистратор заводит человеку ВТОРУЮ карточку, а его
            // история остаётся в первой.
            //
            // «Неактивен» — это административное решение о том, лечится ли
            // человек сейчас, а не о том, чья это карта. Тот же довод записан в
            // telegram/documents.js, где архивные тоже не отсеиваются.
            //
            // Порядок — ТОЛЬКО по свежести, без «активные сначала». Сортировка,
            // уводящая архивных в конец, выглядит аккуратнее, но при
            // ограничении в 12 строк и распространённой фамилии она срезает их
            // ровно так же, как раньше срезал фильтр: категория снова
            // становится невидимой. Поэтому архивные стоят в общем порядке и
            // отличаются пометкой, а не местом.
            const { data, error, count } = await findPatients(q, ADMIT_SEARCH_LIMIT);
            clear(results);
            if (error) { console.warn('[admit] search:', error.message); }
            if (!data || !data.length) {
                // SEARCH_EMPTY_HINT_V1 — пустой результат объясняет себя,
                // а не выглядит сломанным поиском.
                results.appendChild(h('div', { class: 'muted', style: { padding: '9px 10px', fontSize: '12.5px' } },
                    'Не найдено «' + q + '» — проверьте написание или создайте пациента кнопкой «+».'));
                results.style.display = '';
                return;
            }
            for (const p of data) {
                results.appendChild(h('div', {
                    style: { padding: '7px 10px', cursor: 'pointer', fontSize: '13px' },
                    onmouseover: (e) => e.currentTarget.style.background = 'var(--ink-25)',
                    onmouseout: (e) => e.currentTarget.style.background = 'transparent',
                    onclick: () => { patientId = p.id; searchInp.value = p.full_name; chosen.textContent = 'Выбран: ' + p.full_name + (p.mrn ? ' · ' + p.mrn : ''); results.style.display = 'none'; },
                },
                    p.full_name + (p.mrn ? '  ·  ' + p.mrn : ''),
                    // Пометка обязательна: молча положить в палату карточку,
                    // снятую с учёта, хуже, чем не найти её вовсе.
                    Number(p.active) === 0
                        ? h('span', {
                            style: {
                                marginLeft: '8px', padding: '1px 7px', borderRadius: '999px',
                                background: 'var(--ink-100)', color: 'var(--ink-600)',
                                fontSize: '11px', fontWeight: '600',
                            },
                        }, 'в архиве')
                        : null));
            }
            // Однофамильцев в картотеке сотни, и весь список в выпадашку не
            // отдают. Но молча обрезанный хвост читается как «этого человека
            // нет» — поэтому говорим, сколько всего нашлось, и что делать.
            if (count != null && count > data.length) {
                results.appendChild(h('div', {
                    class: 'muted',
                    style: { padding: '7px 10px', fontSize: '12px', borderTop: '1px solid var(--ink-100)' },
                }, 'Показаны ' + data.length + ' из ' + count + ' — добавьте имя, номер карты или телефон.'));
            }
            results.style.display = '';
          } catch (e) {
            console.error('[admit] search failed:', e);
            clear(results);
            results.appendChild(h('div', {
                style: { padding: '9px 10px', fontSize: '12.5px', color: 'var(--danger-700, #b42318)' },
            }, 'Поиск не сработал: ' + ((e && e.message) || e) + ' — покажите это сообщение администратору.'));
            results.style.display = '';
          }
        }, 220);
    });

    const doctorSel = h('select', null, h('option', { value: '' }, 'Лечащий врач'));
    supabase.from('users').select('id, full_name').eq('is_active', 1).eq('role', 'doctor').order('full_name').then(({ data }) => {
        for (const d of (data || [])) doctorSel.appendChild(h('option', { value: String(d.id) }, d.full_name));
    });
    // SEARCHABLE_SELECT_V1 — врачей в списке больше двух десятков, и обычный
    // <select> раскрывался стеной имён поверх всей формы. Оборачиваем: сам
    // doctorSel остаётся и читается ниже как раньше (doctorSel.value).
    const doctorPick = searchableSelect(doctorSel, { placeholder: 'Врач — начните вводить фамилию…' });
    // ADMISSION_PAYER_V1 — коверер поступления: пациент по умолчанию, либо ДМС /
    // госпрограмма / контрагент из справочника плательщиков. Тот же список, что
    // у кассы; счёт стационара уйдёт выбранному плательщику.
    const payerSel = h('select', null, h('option', { value: '' }, 'Пациент (по умолчанию)'));
    supabase.from('payers').select('id, name, kind').eq('active', 1).order('name').then(({ data }) => {
        for (const p of (data || [])) payerSel.appendChild(h('option', { value: String(p.id) }, p.name));
    });

    // ADMIT_DIALOG_TRIM_V1 — окно спрашивает только то, без чего на койку не
    // положить: кого, к какому врачу и кто платит. Убраны (решение клиники):
    //   • «Профиль лечения» — сервер ставит терапию, а у заявки от врача
    //     оставляет тот профиль, что записал врач;
    //   • «Основная жалоба» и «Диагноз при поступлении» — у заявки от врача они
    //     сохраняются как есть. Карточку «Госпитализация», где их вносили после
    //     поступления, с карточки койки тоже убрали (HEALTH_TRIM_V1), так что при
    //     прямом поступлении внести их теперь негде;
    //   • «Занимает всю палату» — поступление всегда на одну койку.
    //
    // ADMIT_PRETTY_V1 — короткий заголовок + бирюзовый чип места; поиск с
    // иконкой и жёлтым «+» (быстрое создание пациента).
    const newPatientBtn = h('button', {
        type: 'button', title: 'Создать пациента',
        style: { flex: '0 0 40px', height: '40px', borderRadius: '10px', cursor: 'pointer', fontWeight: 800, fontSize: '17px',
                 background: 'var(--warn-50, #fdf3e1)', border: '1px solid var(--warn-200, #f2d9a6)', color: 'var(--warn-800, #8a6116)' },
        onclick: () => quickCreatePatient((p) => {
            patientId = p.id; searchInp.value = p.full_name;
            chosen.textContent = 'Выбран: ' + p.full_name + (p.mrn ? ' · ' + p.mrn : '');
            results.style.display = 'none';
        }),
    }, '+');

    modal('Госпитализировать пациента', 'Bed',
        [
            h('div', {
                style: { padding: '9px 12px', background: 'var(--primary-25, #f2faf8)', border: '1px solid var(--primary-100, #d7efe9)',
                         borderRadius: '10px', fontSize: '13px', fontWeight: 700, color: 'var(--primary-700)',
                         display: 'flex', alignItems: 'center', gap: '7px' },
            }, Icon('Bed', { size: 14 }), 'Палата ' + (ward ? ward.name : '—') + ' · Койка ' + bed.code),
            // BED_BOOKING_V1 — из какой брони пришли: даты видны, чтобы сверить с тем, что говорит пациентка.
            booking ? h('div', { style: { padding: '8px 12px', background: 'var(--warn-50, #fdf5e6)', border: '1px solid var(--warn-200, #f0dca8)', borderRadius: '10px', fontSize: '12.5px', color: 'var(--warn-800, #8a6116)' } },
                'По брони: заезд ' + fmtDmy(booking.check_in) + ', выезд ' + fmtDmy(booking.check_out) + (Number(booking.whole_ward) === 1 ? ' · палата целиком' : '')) : null,
            field('Пациент', h('div', null,
                h('div', { class: 'row', style: { gap: '8px', alignItems: 'center' } }, searchWrap, newPatientBtn),
                results, chosen), { required: true }),
            field('Лечащий врач', doctorPick),
            field('Плательщик', payerSel),
        ],
        'Госпитализировать',
        async () => {
            if (!patientId) { toast('Выберите пациента.', 'fail'); return false; }
            // BED_BOOKING_V1 — бронь на всю палату так и заселяется; без брони
            // «всю палату» по-прежнему не передаём (ADMIT_DIALOG_TRIM_V1).
            const wholeFromBooking = booking && Number(booking.whole_ward) === 1 ? { whole_ward: true } : {};
            const { data, error } = await supabase.rpc('admit_patient', {
                patient_id: patientId, bed_id: bed.id,
                doctor_id: doctorSel.value ? Number(doctorSel.value) : null,
                // ADMIT_DIALOG_TRIM_V1 — профиль, жалобу, диагноз и «всю палату»
                // не передаём: сервер ставит значения по умолчанию.
                payer_id: payerSel.value ? Number(payerSel.value) : null,   // ADMISSION_PAYER_V1
                ...wholeFromBooking,
            });
            if (error) { toast((error.message) || 'Failed to admit.', 'fail'); return false; }
            toast('Пациент госпитализирован.', 'ok');
            // BED_BOOKING_V1 — бронь закрывается номером госпитализации. Если не
            // вышло, пациент всё равно лежит: говорим, а не откатываем.
            if (booking && data && data.admission) {
                const r = await supabase.rpc('arrive_bed_booking', { id: booking.id, admission_id: data.admission.id });
                if (r.error) toast('Бронь не закрылась: ' + (r.error.message || r.error), 'fail');
            }
            await paint(root);
            return true;
        });
}

// ---------------------------------------------------------------------------
// MOTHER_LINK_V1 — блок «Мать» в карточке койки младенца.
//
// Младенец лежит как отдельный пациент, а телефон, история и счёт — у матери.
// Блок показывается только пациентам младше года (shared/mother-link.js) и
// даёт привязать мать из картотеки и открыть её профиль.
//
// Связь — строка «родитель/ребёнок» в общей таблице родственников, а не поле
// у госпитализации: она про людей, а не про это поступление, и при следующей
// госпитализации ребёнка мать уже будет на месте.
//
// Кнопки видны всем ролям, а права проверяет сервер. У сотрудника бывают
// дополнительные роли, браузер о них не знает, и скрытая «по роли» кнопка
// пропадала бы у тех, кому сервер привязку как раз разрешает.
// ---------------------------------------------------------------------------
const MOTHER_SEARCH_LIMIT = 8;

// MOTHER_TONE_V1 — цвет плашки отвечает на вопрос «мать привязана?» с одного
// взгляда. Раньше она была зелёной всегда, и «Не привязана» на зелёном читалось
// как «всё в порядке».
//   зелёная — мать привязана;
//   красная — не привязана (в том числе пока её только ищут);
//   жёлтая  — связь не удалось прочитать: привязана ли мать, неизвестно, и ни
//             зелёный, ни красный здесь не были бы правдой.
const MOTHER_TONE = {
    linked:  { bg: 'var(--ok-50, #ecfdf5)',   border: 'var(--ok-200, #bde5cd)',   title: 'var(--ok-700, #047857)' },
    missing: { bg: 'var(--crit-50, #fef2f2)', border: 'var(--crit-200, #fecaca)', title: 'var(--crit-700, #b91c1c)' },
    unknown: { bg: 'var(--warn-50, #fffbeb)', border: 'var(--warn-200, #fde68a)', title: 'var(--warn-700, #b45309)' },
};

function motherBlock(patientId, { onNavigate, onLeave } = {}) {
    const el = h('div');   // пусто, пока не выяснилось, что пациент — младенец
    // phase: hidden | none | picking | linked | error
    const st = { phase: 'hidden', mother: null, error: '' };
    const errText = (e) => (e && e.message) || String(e);

    async function load() {
        let baby = false;
        try {
            const { data, error } = await supabase.from('patients').select('id, date_of_birth').eq('id', patientId);
            if (error) throw error;
            baby = isBaby(data && data[0] && data[0].date_of_birth);
            if (!baby) { st.phase = 'hidden'; paint(); return; }
            st.mother = await loadMotherForPatient(patientId);
            st.phase = st.mother ? 'linked' : 'none';
        } catch (e) {
            // Не прочитали — так и говорим. «Не привязана» здесь было бы ложью:
            // мать могла быть привязана, и к ребёнку привязали бы вторую.
            console.warn('[ward] mother:', errText(e));
            st.phase = baby ? 'error' : 'hidden';
            st.error = errText(e);
        }
        paint();
    }

    async function link(candidate) {
        try {
            await addPatientRelationship({ currentId: patientId, otherId: candidate.id, relation: 'parent' });
        } catch (e) {
            toast(tr('Не удалось привязать мать') + ': ' + errText(e), 'fail');
            return;
        }
        toast(tr('Мать привязана.'), 'ok');   // toast текст сам не переводит
        await load();
    }

    async function unlink() {
        if (!confirm(tr('Отвязать мать от пациента?'))) return;
        try {
            await removePatientRelationship(st.mother.relId);
        } catch (e) {
            toast(tr('Не удалось отвязать мать') + ': ' + errText(e), 'fail');
            return;
        }
        toast(tr('Мать отвязана.'), 'ok');
        await load();
    }

    function openProfile() {
        const m = st.mother;
        if (onLeave) onLeave();   // карточка койки — окно поверх раздела; уходя, закрываем
        onNavigate('patient-card', { id: m.id, full_name: m.name, mrn: m.mrn });
    }

    function picker() {
        const results = h('div', { style: { border: '1px solid var(--ink-100)', borderRadius: '8px', marginTop: '4px', maxHeight: '190px', overflow: 'auto', display: 'none' } });
        const say = (text, color) => {
            clear(results);
            results.appendChild(h('div', { style: { padding: '8px 10px', fontSize: '12.5px', color: color || 'var(--ink-500)' } }, text));
            results.style.display = '';
        };
        const inp = h('input', {
            type: 'text', autocomplete: 'off', placeholder: 'Поиск матери: имя, номер карты, телефон…',
            style: { width: '100%', boxSizing: 'border-box', height: '34px', padding: '0 10px', border: '1px solid var(--ink-200)',
                     borderRadius: '9px', fontFamily: 'inherit', fontSize: '13px', outline: 'none' },
        });
        // Поле с «Поиск…» в подсказке h() сам придерживает до паузы в наборе.
        inp.addEventListener('input', async () => {
            const q = inp.value.trim();
            if (q.length < 2) { results.style.display = 'none'; return; }
            try {
                const { data, error, count } = await findPatients(q, MOTHER_SEARCH_LIMIT + 1);
                if (error) throw error;
                if (inp.value.trim() !== q) return;   // пока ждали ответа, запрос уже другой
                // Сам ребёнок под свой же запрос подходит часто (фамилия общая).
                const others = (data || []).filter((p) => String(p.id) !== String(patientId));
                const rows = others.slice(0, MOTHER_SEARCH_LIMIT);
                // Всего подходящих кандидаток: count минус сам ребёнок, если он в выдаче.
                const total = count == null ? null : count - ((data || []).length - others.length);
                if (!rows.length) { say(tr('Не найдено') + ' «' + q + '». ' + tr('Мать должна быть заведена как пациент.')); return; }
                clear(results);
                for (const p of rows) {
                    results.appendChild(h('button', {
                        type: 'button',
                        style: { display: 'block', width: '100%', textAlign: 'left', padding: '7px 10px', border: 'none', background: 'transparent',
                                 cursor: 'pointer', fontFamily: 'inherit', fontSize: '13px' },
                        onmouseover: (e) => { e.currentTarget.style.background = 'var(--ink-25)'; },
                        onmouseout: (e) => { e.currentTarget.style.background = 'transparent'; },
                        onclick: () => link(p),
                    },
                        p.full_name,
                        p.mrn ? h('span', { class: 'muted' }, '  ·  ' + p.mrn) : null,
                        Number(p.active) === 0 ? h('span', { class: 'muted', style: { marginLeft: '8px', fontSize: '11px' } }, 'в архиве') : null));
                }
                if (total != null && total > rows.length) {
                    results.appendChild(h('div', { class: 'muted', style: { padding: '7px 10px', fontSize: '12px', borderTop: '1px solid var(--ink-100)' } },
                        tr('Показаны не все') + ' (' + rows.length + ' / ' + total + '). ' + tr('Уточните запрос.')));
                }
                results.style.display = '';
            } catch (e) {
                // Сбой поиска обязан быть виден: молчащий список читается как «такой нет».
                console.error('[ward] mother search failed:', e);
                say(tr('Поиск не сработал') + ': ' + errText(e), 'var(--danger-700, #b42318)');
            }
        });
        setTimeout(() => inp.focus(), 0);
        return h('div', null,
            inp, results,
            h('div', { style: { marginTop: '6px', textAlign: 'right' } },
                h('button', { class: 'btn btn-ghost btn-sm', type: 'button', onclick: () => { st.phase = 'none'; paint(); } }, 'Отмена')));
    }

    function paint() {
        clear(el);
        if (st.phase === 'hidden') return;
        // Цветная плашка: блок про другого человека, и в карточке пациента он
        // должен читаться отдельно от строк о самой госпитализации. Какой цвет —
        // см. MOTHER_TONE_V1.
        const tone = st.phase === 'linked' ? MOTHER_TONE.linked
            : st.phase === 'error' ? MOTHER_TONE.unknown
            : MOTHER_TONE.missing;
        const box = h('div', { style: { marginTop: '12px', padding: '10px 12px', borderRadius: '10px',
            background: tone.bg, border: '1px solid ' + tone.border } });
        el.appendChild(box);
        box.appendChild(h('div', { style: { fontSize: '11px', fontWeight: 800, letterSpacing: '.06em', textTransform: 'uppercase', color: tone.title, marginBottom: '6px' } }, 'Мать'));

        if (st.phase === 'error') {
            box.appendChild(h('div', { class: 'row', style: { gap: '8px', alignItems: 'center' } },
                h('span', { class: 'muted', style: { flex: 1, fontSize: '12.5px' } }, tr('Не удалось загрузить') + ': ' + st.error),
                h('button', { class: 'btn btn-sm', type: 'button', onclick: () => load() }, 'Повторить')));
            return;
        }
        if (st.phase === 'picking') { box.appendChild(picker()); return; }
        if (st.phase === 'none') {
            box.appendChild(h('div', { class: 'row', style: { gap: '8px', alignItems: 'center' } },
                h('span', { class: 'muted', style: { flex: 1, fontSize: '12.5px' } }, 'Не привязана'),
                h('button', { class: 'btn btn-sm', type: 'button', onclick: () => { st.phase = 'picking'; paint(); } }, 'Привязать мать')));
            return;
        }
        const m = st.mother;
        box.appendChild(h('div', { style: { fontWeight: 600, fontSize: '13px' } }, m.name));
        const sub = [m.mrn, m.phone].filter(Boolean).join(' · ');
        if (sub) box.appendChild(h('div', { class: 'muted', style: { fontSize: '12px', marginTop: '1px' } }, sub));
        box.appendChild(h('div', { class: 'row', style: { gap: '8px', alignItems: 'center', marginTop: '8px' } },
            onNavigate
                ? h('button', { class: 'btn btn-sm', type: 'button', onclick: openProfile }, Icon('User', { size: 13 }), ' ', 'Профиль матери')
                : null,
            h('span', { style: { flex: 1 } }),
            h('button', { class: 'btn btn-ghost btn-sm', type: 'button', style: { color: 'var(--ink-500)' }, onclick: unlink }, 'Отвязать')));
    }

    load();
    return el;
}

// ---------------------------------------------------------------------------
// CHILD_LINK_V1 — блок «Дети» в карточке койки матери: зеркало блока «Мать».
// Показывается, только когда к пациенту привязан ребёнок (с его карточки или с
// её — связь одна): имя, возраст в днях, где лежит; оттуда — профиль ребёнка и
// его карточка койки. У младенцев блока нет; без привязки — тоже (решение
// клиники: показывать ребёнка, если он привязан).
// ---------------------------------------------------------------------------
function childBlock(patientId, { onNavigate, onLeave, root } = {}) {
    const el = h('div');
    // phase: hidden | linked | error
    const st = { phase: 'hidden', kids: [], error: '' };
    const errText = (e) => (e && e.message) || String(e);
    const fmtVars = (key, vars) => tr(key).replace(/\{(\w+)\}/g, (_, k) => String(vars[k]));

    async function load() {
        try {
            const { data, error } = await supabase.from('patients').select('id, date_of_birth').eq('id', patientId);
            if (error) throw error;
            if (isBaby(data && data[0] && data[0].date_of_birth)) { st.phase = 'hidden'; paint(); return; }
            st.kids = await loadChildrenForPatient(patientId);
            st.phase = st.kids.length ? 'linked' : 'hidden';
        } catch (e) {
            // Не прочитали — так и говорим, а не прячем блок: пустота читалась бы как «детей нет».
            console.warn('[ward] children:', errText(e));
            st.phase = 'error';
            st.error = errText(e);
        }
        paint();
    }

    function openProfile(k) {
        if (onLeave) onLeave();   // карточка койки — окно поверх раздела; уходя, закрываем
        if (onNavigate) onNavigate('patient-card', { id: k.id, full_name: k.name, mrn: k.mrn });
    }

    // Карточка койки ребёнка — поверх материнской: сестре нужно глянуть лист
    // наблюдения и вернуться, а не ходить по табло.
    async function openBed(k) {
        const a = await supabase.from('admissions').select('*, patients(mrn, full_name), users(full_name)').eq('id', k.admission.id).single();
        const b = a.error ? null : await supabase.from('beds').select('*').eq('id', a.data.bed_id).single();
        const w = a.error ? null : await supabase.from('wards').select('*').eq('id', a.data.ward_id).single();
        const err = a.error || (b && b.error) || (w && w.error);
        if (err) { toast(tr('Не удалось открыть карточку койки') + ': ' + errText(err), 'fail'); return; }
        bedDetailModal(b.data, w.data, a.data, root || document.body);
    }

    const ageText = (dob) => {
        const a = babyAge(dob, ymdLocal(new Date()));
        return a ? fmtVars(a.unit === 'day' ? '{n} дн.' : '{n} мес.', { n: a.n }) : '';
    };

    function paint() {
        clear(el);
        if (st.phase === 'hidden') return;
        const tone = st.phase === 'error' ? MOTHER_TONE.unknown : MOTHER_TONE.linked;
        const box = h('div', { style: { marginTop: '12px', padding: '10px 12px', borderRadius: '10px', background: tone.bg, border: '1px solid ' + tone.border } });
        el.appendChild(box);
        const title = st.phase === 'linked' && st.kids.length === 1 ? 'Ребёнок' : 'Дети';
        box.appendChild(h('div', { style: { fontSize: '11px', fontWeight: 800, letterSpacing: '.06em', textTransform: 'uppercase', color: tone.title, marginBottom: '6px' } }, title));
        if (st.phase === 'error') {
            box.appendChild(h('div', { class: 'row', style: { gap: '8px', alignItems: 'center' } },
                h('span', { class: 'muted', style: { flex: 1, fontSize: '12.5px' } }, tr('Не удалось загрузить') + ': ' + st.error),
                h('button', { class: 'btn btn-sm', type: 'button', onclick: () => load() }, 'Повторить')));
            return;
        }
        st.kids.forEach((k, i) => {
            const where = k.admission ? (k.admission.ward_name || '—') + ' · ' + (k.admission.bed_code || '—') : tr('не в стационаре');
            box.appendChild(h('div', { style: i ? { borderTop: '1px dashed ' + tone.border, marginTop: '8px', paddingTop: '8px' } : null },
                h('div', { style: { fontWeight: 600, fontSize: '13px' } }, k.name),
                h('div', { class: 'muted', style: { fontSize: '12px', marginTop: '1px' } }, [k.mrn, ageText(k.dob), where].filter(Boolean).join(' · ')),
                h('div', { class: 'row', style: { gap: '8px', alignItems: 'center', marginTop: '6px' } },
                    onNavigate ? h('button', { class: 'btn btn-sm', type: 'button', onclick: () => openProfile(k) }, Icon('User', { size: 13 }), ' ', 'Профиль') : null,
                    k.admission ? h('button', { class: 'btn btn-sm', type: 'button', onclick: () => openBed(k) }, Icon('Bed', { size: 13 }), ' ', 'Койка') : null)));
        });
    }

    load();
    return el;
}

// ---------------------------------------------------------------------------
// Bed detail + discharge
// ---------------------------------------------------------------------------
function bedDetailModal(bed, ward, adm, root) {
    const overlay = h('div', { class: 'modal' });
    const close = () => { overlay.remove(); document.removeEventListener('keydown', onKey); };
    const onKey = (ev) => { if (ev.key === 'Escape') close(); };
    document.addEventListener('keydown', onKey);
    overlay.appendChild(h('div', { class: 'modal-backdrop', onclick: close }));

    const st = { lines: [], transfers: [], selected: new Set(), catalog: [], products: [], payByItem: new Map() };
    const p = adm.patients || {};
    const me = () => (window.easymed && window.easymed.state && window.easymed.state.user) || {};

    // TABLET_FIT_V1 — раскладка колонок в CSS (.bed-detail__*, admin-views.css):
    // на узком экране они встают друг под другом. Здесь жёсткие 340px не
    // отменить, и на телефоне правая колонка сжималась до нуля.
    const rightEl = h('div', { class: 'bed-detail__right' });
    const leftEl = h('div', { class: 'bed-detail__left' });
    const healthEl = h('div');   // ADMISSION_HEALTH_V1
    // BABY_VITALS_V1 — место для листа наблюдения ребёнка: наверху карточки,
    // над услугами и товарами. Заполняет его блок здоровья; у взрослого оно
    // пустое и скрыто.
    const babySheetEl = h('div');
    renderAdmissionHealth(healthEl, adm.id, { babySheetEl });
    // MOTHER_LINK_V1 — один элемент на всё время жизни окна: paintLeft
    // перерисовывается на каждую цифру в поле скидки, и собранный заново блок
    // терял бы открытый поиск вместе с набранным текстом.
    const motherEl = motherBlock(adm.patient_id, { onNavigate: navigateRef, onLeave: close });
    // CHILD_LINK_V1 — ребёнок матери, если привязан; тот же единственный узел на всё окно.
    const childEl = childBlock(adm.patient_id, { onNavigate: navigateRef, onLeave: close, root });
    // ADMISSION_FORMS_V1 — документ госпитализации: тоже один элемент на всё
    // время жизни окна, иначе каждая перерисовка колонки заново ходила бы на сервер.
    const formsEl = admissionFormCard(adm.id);
    // BABY_HOURLY_V1 — почасовой лист наблюдения ребёнка (ведут, когда у ребёнка
    // есть проблемы). Один элемент на всё время жизни окна: в нём может быть
    // открыта форма часа. У взрослого он пуст и скрыт.
    const babyHourlyEl = babyHourlyCard(adm.id);

    async function reloadAll() {
        const [ls, ts] = await Promise.all([
            supabase.from('admission_services')
                // ACCOMMODATION_AS_SERVICE_V1 — notes несёт метку строки проживания;
                // без неё строку не отличить от услуги, удалённой из каталога.
                .select('id, service_id, clinic_item_id, quantity, unit_price, total, status, invoice_item_id, billable, notes, performed_at, created_at, services(name), products(name, unit)')
                .eq('admission_id', adm.id).order('id', { ascending: false }),
            supabase.from('admission_transfers')
                .select('*').eq('admission_id', adm.id).order('id', { ascending: true }),
        ]);
        st.lines = ls.data || [];
        st.transfers = ts.data || [];
        await loadPayState();
        for (const id of [...st.selected]) if (!st.lines.some(l => l.id === id && !l.invoice_item_id)) st.selected.delete(id);
        paintLeft(); paintRight();
    }

    // ADMISSION_LINE_PAID_V1 — «Invoiced» не значит «оплачено».
    //
    // Статус строки считался одним признаком — есть ли у неё invoice_item_id, —
    // и потому оплаченная услуга и неоплаченная выглядели одинаково: «Invoiced».
    // В стационаре это дороже, чем кажется: счета выставляют по ходу лечения, и
    // на выписке никто не мог сказать по этой таблице, за что деньги уже взяли.
    //
    // Оплата живёт в СЧЁТЕ, а не в строке, поэтому её надо подтянуть: строка ->
    // invoice_items -> invoices. Два запроса, а не вложенный select, потому что
    // компилятор запросов умеет один переход (см. LAB_SERVICE_ROUTING_V1) — и
    // делаются они на весь список разом, а не на каждую строку.
    async function loadPayState() {
        st.payByItem = new Map();
        const itemIds = st.lines.map((l) => l.invoice_item_id).filter((v) => v != null);
        if (!itemIds.length) return;
        try {
            const { data: items } = await supabase.from('invoice_items').select('id, invoice_id').in('id', itemIds);
            const invIds = [...new Set((items || []).map((i) => i.invoice_id))];
            if (!invIds.length) return;
            const { data: invs } = await supabase.from('invoices')
                .select('id, invoice_number, status, total_amount, paid_amount').in('id', invIds);
            const byInvoice = new Map((invs || []).map((i) => [i.id, i]));
            for (const it of items || []) {
                const inv = byInvoice.get(it.invoice_id);
                if (inv) st.payByItem.set(it.id, inv);
            }
        } catch (e) {
            // Оплата — уточнение, а не сама таблица: не смогли узнать — покажем
            // строку как «в счёте», но экран стационара из-за этого не упадёт.
            console.warn('[ward] pay state:', e && e.message);
        }
    }

    // Состояние строки одним словом. Возвращает подпись, пояснение к ней и то,
    // можно ли ещё вынуть строку из счёта: оплаченную вынимать нельзя (сервер
    // откажет — billing.js, removeAdmissionLineFromInvoice).
    //
    // ВАЖНО про «частично». Деньги в системе принимаются за СЧЁТ, а не за
    // строку: в payments нет ссылки на позицию. Поэтому у двух услуг одного
    // счёта, оплаченного наполовину, честный ответ один и тот же — «оплачено
    // частично», и сумма остатка в подсказке. Разложить платёж по строкам
    // здесь — значит выдумать распределение, которого касса не делала, а это
    // деньги. Чтобы услуги отличались по оплате, им нужны разные счета.
    function lineState(l) {
        if (!l.invoice_item_id) {
            return l.billable
                ? { key: 'unbilled', label: 'Не в счёте', kind: 'warn', hint: 'Строка ещё не выставлена в счёт' }
                : { key: 'expense', label: 'В учёте', kind: '', hint: 'В учёте расходов — пациенту не выставляется' };
        }
        const inv = st.payByItem.get(l.invoice_item_id);
        if (!inv) return { key: 'invoiced', label: 'В счёте', kind: 'info', removable: true, hint: 'Счёт не удалось прочитать' };

        const num = (n) => Number(n || 0).toLocaleString('ru-RU');
        const inv_no = 'Счёт ' + (inv.invoice_number || ('#' + inv.id));
        if (inv.status === 'void' || inv.status === 'refunded') {
            return { key: 'void', label: 'Счёт отменён', kind: 'crit', hint: inv_no + ' отменён' };
        }
        const paid = Number(inv.paid_amount) || 0;
        const total = Number(inv.total_amount) || 0;
        const money = inv_no + ': оплачено ' + num(paid) + ' из ' + num(total) + ' сум';

        if (inv.status === 'paid' || (total > 0 && paid >= total)) {
            return { key: 'paid', label: 'Оплачено', kind: 'ok', hint: money };
        }
        if (paid > 0) {
            return {
                key: 'partial', label: 'Оплачено частично', kind: 'warn',
                note: 'остаток ' + num(total - paid),
                hint: money + '. Деньги принимаются за счёт целиком, поэтому по строке отдельно оплата не считается.',
            };
        }
        // Ни сум не взято — строку ещё можно вынуть из счёта.
        return { key: 'invoiced', label: 'Ждёт оплаты', kind: 'info', removable: true, hint: money };
    }

    // ---------------- LEFT: пациент + госпитализация + ACCOMMODATION ----------------
    function paintLeft() {
        clear(leftEl);
        // PATIENT_CARD_BORDER_V1 — карточка пациента белая, с жёлтой рамкой
        // (решение клиники, 2026-11-06; до этого была залита жёлтым): она первая
        // в окне койки, и по ней находят, чья это койка. Вид — в CSS
        // (.bed-patient-card), у остальных карточек рамка обычная.
        leftEl.appendChild(h('div', { class: 'card bed-patient-card', style: { padding: '16px' } },
            h('div', { class: 'row', style: { gap: '10px' } },
                h('span', { style: { width: '44px', height: '44px', borderRadius: '9px', flex: 'none', background: 'linear-gradient(135deg, var(--primary-500), var(--primary-700))', color: '#fff', display: 'grid', placeItems: 'center', fontWeight: 700 } }, initials(p.full_name || '?')),
                h('div', { style: { minWidth: 0 } },
                    h('div', { style: { fontWeight: 700, fontSize: '15px' } }, p.full_name || '—'),
                    h('div', { class: 'muted', style: { fontSize: '12px' } }, [p.mrn, adm.chief_complaint].filter(Boolean).join(' · ')))),
            h('div', { style: { borderTop: '1px solid var(--ink-100)', margin: '12px 0' } }),
            kvRow('Admission #', adm.admission_no || ('#' + adm.id)),
            kvRow('Pathway', adm.pathway === 'surgical' ? 'Surgical' : 'Therapy'),
            kvRow('Attending', (adm.users && adm.users.full_name) || '—'),
            // ADMISSION_DATE_EDIT_V1 — дату поступления правят прямо здесь: из неё
            // считаются койко-дни, а значит и счёт за проживание, и опечатка во
            // времени поступления стоит клинике суток.
            admittedRow(adm, reloadAll),
            kvRow('Койка', (ward ? ward.name + ' · ' : '') + (bed.code || bed.id)),
            motherEl,   // MOTHER_LINK_V1 — пуст, если пациент не младенец
            childEl,    // CHILD_LINK_V1 — пуст, если детей не привязано
        ));

        // DISCOUNT_TYPING_V1 — в расчёт идёт СОХРАНЁННАЯ скидка, а не то, что
        // сейчас набрано в поле: сервер выставит счёт именно с сохранённой.
        const est = estimateCharge(ward, adm, Number(adm.accommodation_discount_percent) || 0);
        // ACCOMMODATION_COMPACT_V1 — карточка короче и без противоречий.
        //
        // Здесь стояли «Дата поступления» (она уже есть выше, строкой «Поступил»)
        // и «Длительность» в часах от поступления — рядом с «Всего в стационаре»
        // в оплачиваемых сутках. Два срока на одной карточке, «0 h» и «1 сут.»,
        // читались как ошибка в расчёте. Срок теперь один, и он в той единице, в
        // которой палата оплачивается (accommodationDueRows). Ставка переехала в
        // заголовок: отдельная строка под одно число была лишней.
        leftEl.appendChild(h('div', { class: 'card', style: { padding: '14px 16px', background: 'var(--primary-25, #f2faf8)', border: '1px solid var(--primary-100, #d7efe9)' } },
            h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: '12px', marginBottom: '6px' } },
                h('span', { style: { fontSize: '11px', fontWeight: 800, letterSpacing: '.06em', color: 'var(--primary-700)' } }, 'ACCOMMODATION'),
                h('span', { style: { fontSize: '12.5px', fontWeight: 600, whiteSpace: 'nowrap' } },
                    fmtPrice(est.rate) + ' / ' + tr(est.unitLabel === 'day' ? 'день' : 'час'))),
            h('div', { class: 'row', style: { gap: '8px', alignItems: 'center' } },
                h('span', { class: 'muted', style: { flex: 1, fontSize: '12.5px' } }, 'Скидка, %'), discInp, saveDiscBtn),
            h('div', { style: { borderTop: '1px dashed var(--primary-100, #d7efe9)', margin: '8px 0 5px' } }),
            // ACCOMMODATION_DAILY_V1 — «к оплате» это ОСТАТОК: сутки, за которые
            // ещё не выставляли счёт. Числа берём у сервера (accommodation_state),
            // а не из локального estimateCharge: тот считает весь срок и про уже
            // оплаченные дни не знает — экран обещал бы одно, а счёт нёс другое.
            // Пока состояние не пришло, показываем локальный расчёт: до первого
            // счёта он совпадает с остатком.
            accommodationDueRows(adm, est),
            // ACCOMMODATION_AS_SERVICE_V1 — проживание попадает в счёт ТОЛЬКО по
            // этой кнопке. Клиника, которая за койку не берёт, просто её не
            // нажимает; выписка сама ничего больше не выставляет.
            // EASYMED_REVIEW clinical-inpatient-8 — после внесения тот же путь,
            // что у услуг (afterLineAdd): у плательщика кнопки «Сформировать
            // счёт» нет, и строка проживания без автосписания оставалась
            // невыставленной навсегда.
            accommodationBox(adm, est, afterLineAdd),
        ));
        // ADMISSION_FORMS_V1 — документ госпитализации (справка ребёнка или
        // чек-лист матери) стоит под «Проживанием».
        leftEl.appendChild(formsEl);
    }
    function kvRow(k, v) {
        return h('div', { style: { display: 'flex', justifyContent: 'space-between', gap: '12px', padding: '3px 0', fontSize: '12.5px' } },
            h('span', { class: 'muted' }, k), h('span', { style: { fontWeight: 600, textAlign: 'right' } }, v || '—'));
    }
    const discInp = h('input', { type: 'number', min: '0', max: '100', step: '1',
        value: String(adm.accommodation_discount_percent || 0), style: { width: '64px', height: '30px', padding: '0 8px', textAlign: 'right', border: '1px solid var(--ink-200)', borderRadius: '8px', fontFamily: 'inherit', fontSize: '13px', outline: 'none' } });
    // DISCOUNT_TYPING_V1 — на ввод поле НЕ перерисовывает колонку.
    //
    // Раньше здесь стояло «на каждый символ — paintLeft()». Тот очищает колонку и
    // собирает её заново, то есть вынимает из документа и само это поле, а
    // браузер снимает фокус с элемента, которого на странице нет. Набрать «15»
    // было нельзя: после «1» курсор пропадал, и вторая цифра уходила в никуда.
    // Толку от перерисовки при этом не было: суммы на карточке считает сервер
    // по СОХРАНЁННОЙ скидке, а набранную он ещё не видел.
    //
    // Поэтому суммы меняются по «Сохранить» — и меняются на месте, без пересборки
    // колонки: раньше скидка сохранялась, а на карточке оставалась прежняя сумма.
    const saveDiscBtn = h('button', {
        class: 'btn btn-sm', type: 'button',
        onclick: async () => {
            const percent = Number(discInp.value) || 0;
            const { error } = await supabase.rpc('set_admission_discount', { admission_id: adm.id, percent });
            if (error) { toast(error.message, 'fail'); return; }
            adm.accommodation_discount_percent = percent;
            toast('Скидка сохранена.', 'ok');
            await refreshAccommodation(adm.id, _accBoxRepaint[adm.id]);
        },
    }, 'Сохранить');

    // ---------------- RIGHT ----------------
    function unbilledSelectedTotal() {
        return st.lines.filter(l => st.selected.has(l.id) && !l.invoice_item_id)
            .reduce((s, l) => s + Number(l.total || 0), 0);
    }
    function paintRight() {
        clear(rightEl);
        const selCount = [...st.selected].length;
        // -- панель действий --
        rightEl.appendChild(h('div', { class: 'card', style: { padding: '12px 16px', display: 'flex', gap: '10px', alignItems: 'center', flexWrap: 'wrap' } },
            h('button', { class: 'btn', style: { background: 'var(--warn-500, #e8a23d)', borderColor: 'var(--warn-500, #e8a23d)', color: '#fff', fontWeight: 700 },
                onclick: () => transferDialog() }, '→ Перевести'),
            // ADMISSION_PAYER_COVER_V1 — счёт «Сформировать» есть ТОЛЬКО когда
            // платит пациент (счёт идёт в кассу). Если коверер — страховая /
            // госпрограмма / контрагент — услуги списываются на него
            // автоматически по мере добавления, и ручной кнопки нет.
            adm.payer_id
                ? h('span', {
                    style: { display: 'inline-flex', alignItems: 'center', gap: '7px', padding: '7px 12px',
                             borderRadius: '10px', background: 'var(--primary-25, #f2faf8)',
                             border: '1px solid var(--primary-100, #d7efe9)', color: 'var(--primary-700)',
                             fontSize: '12.5px', fontWeight: 700 },
                    title: 'Услуги списываются на плательщика автоматически; в кассу счёт не попадает.',
                  }, Icon('Coins', { size: 14 }),
                    'Плательщик: ' + ((_payersById.get(adm.payer_id) || {}).name || 'организация') + ' · счёт формируется автоматически')
                : h('button', { class: 'btn btn-primary', disabled: !selCount,
                    onclick: () => generateInvoice() }, Icon('Plus', { size: 14 }), ' Сформировать счёт' + (selCount ? ' (' + selCount + ')' : '')),
            h('button', { class: 'btn', style: { background: 'var(--ok-600, #16a34a)', borderColor: 'var(--ok-600, #16a34a)', color: '#fff', fontWeight: 700 },
                onclick: () => dischargeDialog() }, Icon('Check', { size: 14 }), ' Выписать'),
            h('span', { class: 'grow' }),
            h('span', { style: { fontSize: '13px', fontWeight: 700 } }, 'К ОПЛАТЕ ', h('span', { class: 'num', style: { fontSize: '15px' } }, fmtPrice(unbilledSelectedTotal()) + ' UZS')),
        ));
        // -- лист наблюдения ребёнка -- BABY_VITALS_V1. Первым после панели
        // действий: сестра открывает койку младенца ради него. Один и тот же
        // узел при каждой перерисовке, как и блок здоровья ниже: в нём может
        // быть открыта форма.
        rightEl.appendChild(babySheetEl);
        // -- почасовой лист ребёнка -- BABY_HOURLY_V1. Сразу под листом
        // показателей: это вторая половина того же сестринского наблюдения.
        rightEl.appendChild(babyHourlyEl);
        // ADMISSION_HEALTH_V1 — «Назначения врача» переехали в блок «Здоровье
        // пациента» (ниже услуг и товаров) вместе с остальной медицинской частью.
        // -- услуги --
        // ACCOMMODATION_AS_SERVICE_V1 — у проживания нет ни service_id, ни
        // clinic_item_id, поэтому оно проваливалось между двумя списками и не
        // показывалось НИГДЕ — при этом продолжало попадать в счёт. Строка,
        // которую нельзя увидеть, но можно выставить, — худший вариант.
        const svcLines = st.lines.filter(isServiceLine);
        rightEl.appendChild(sectionCard('Услуги (services performed)', 'Добавить услугу', () => addServiceDialog(), svcLines, false));
        // -- товары --
        const itemLines = st.lines.filter(isGoodsLine);
        rightEl.appendChild(sectionCard('Товары (расходные материалы)', 'Добавить товары', () => addItemsDialog(), itemLines, true));
        // -- здоровье пациента -- ADMISSION_HEALTH_V1. Один и тот же узел при
        // каждой перерисовке: paintRight зовут на каждую галочку, и пересобирать
        // медкарту (с запросом к серверу и открытой формой) из-за неё нельзя.
        rightEl.appendChild(healthEl);
        // -- журнал --
        const j = h('div', null);
        for (const t of st.transfers) {
            const to = bedNameById(t.to_bed_id);
            j.appendChild(h('div', { class: 'row', style: { gap: '8px', padding: '7px 0', borderBottom: '1px solid var(--ink-50)', fontSize: '12.5px' } },
                // ADMISSION_DATE_EDIT_V1 — правка даты это НЕ перевод: койка не
                // менялась, и строка «Перевод 201·1 → 201·1» только сбивала бы.
                h('span', { style: { color: t.kind === 'admitted_at' ? 'var(--warn-600, #d97706)' : 'var(--ok-600)', fontWeight: 800 } },
                    t.kind === 'admit' ? '+' : t.kind === 'admitted_at' ? '✎' : '→'),
                h('span', { style: { flex: 1 } },
                    t.kind === 'admit' ? h('span', null, h('b', null, 'Поступил'), ' (new) → ' + to)
                        : t.kind === 'admitted_at' ? h('span', null, h('b', null, 'Изменена дата поступления'), t.reason ? ' · ' + t.reason : '')
                        : h('span', null, h('b', null, 'Перевод'), ' ' + bedNameById(t.from_bed_id) + ' → ' + to + (t.reason ? ' · ' + t.reason : ''))),
                h('span', { class: 'muted num' }, fmtDateTime(t.transferred_at || t.created_at))));
        }
        rightEl.appendChild(h('div', { class: 'card', style: { padding: '14px 16px' } },
            secTitle('Журнал движения пациента'),
            st.transfers.length ? j : h('div', { class: 'muted', style: { fontSize: '12.5px' } }, 'Записей нет.')));
    }
    const secTitle = (t) => h('div', { style: { fontSize: '11.5px', fontWeight: 800, letterSpacing: '.05em', textTransform: 'uppercase', color: 'var(--ink-700)', marginBottom: '10px' } }, t);
    function bedNameById(id) {
        if (id == null) return '—';
        const b = (bedsCache || []).find(x => x.id === id);
        return b ? ((b.wards && b.wards.name ? b.wards.name + ' · ' : '') + b.code) : ('Койка #' + id);
    }
    let bedsCache = null;
    supabase.from('beds').select('id, code, ward_id, status, active, wards(name)').then(({ data }) => { bedsCache = data || []; paintRight(); });

    function sectionCard(title, addLabel, onAdd, lines, withChecks) {
        const card = h('div', { class: 'card', style: { padding: '14px 16px' } });
        card.appendChild(h('div', { class: 'row', style: { gap: '8px', marginBottom: '10px' } },
            secTitle(title), h('span', { class: 'grow' }),
            h('button', { class: 'btn btn-primary btn-sm', type: 'button', onclick: onAdd }, Icon('Plus', { size: 13 }), ' ' + addLabel)));
        if (!lines.length) {
            card.appendChild(h('div', { class: 'muted', style: { border: '1px dashed var(--ink-200)', borderRadius: '10px', padding: '14px', textAlign: 'center', fontSize: '12.5px' } },
                withChecks ? 'Товаров пока нет — выдайте препараты кнопкой «Добавить товары».' : 'Услуг пока нет — добавьте выполненную услугу.'));
            return card;
        }
        const tbody = h('tbody');
        for (const l of lines) {
            const billed = !!l.invoice_item_id;
            const state = lineState(l);   // ADMISSION_LINE_PAID_V1
            const expenseOnly = !billed && !l.billable;   // «в учёте расходов» — не биллуется, пока не переключат
            const chk = (!billed && !expenseOnly) ? h('input', { type: 'checkbox', checked: st.selected.has(l.id) }) : null;
            if (chk) chk.addEventListener('change', () => { chk.checked ? st.selected.add(l.id) : st.selected.delete(l.id); paintRight(); });
            const name = isAccommodationLine(l)
                ? ACCOMMODATION_LABEL   // переводится через tr() в h(), как и всё остальное
                : ((l.services && l.services.name) || (l.products && l.products.name) || '—');
            const unit = l.products && l.products.unit ? l.products.unit : '';
            tbody.appendChild(h('tr', null,
                h('td', { style: { width: '30px' } }, billed ? null : chk),
                h('td', null, h('span', { style: { fontWeight: 600 } }, name), unit ? h('span', { class: 'muted', style: { fontSize: '11.5px' } }, ' ' + unit) : null),
                h('td', { class: 'num' }, String(l.quantity)),
                h('td', { class: 'num' }, fmtPrice(l.unit_price)),
                h('td', { class: 'num', style: { fontWeight: 700 } }, fmtPrice(l.total)),
                h('td', { class: 'num', style: { fontSize: '12px' } }, fmtDateTime(l.performed_at || l.created_at)),
                h('td', { title: state.hint || '' }, billed ? h('span', { class: 'row', style: { gap: '6px' } },
                        Tag(state.label, { kind: state.kind, dot: true }),
                        state.note ? h('span', { class: 'muted', style: { fontSize: '11px', whiteSpace: 'nowrap' } }, state.note) : null,
                        // Кнопку показываем, только пока строку действительно
                        // можно вынуть: на оплаченном счёте сервер откажет, и
                        // предлагать это значит обещать несбыточное.
                        !state.removable ? null :
                        h('button', { class: 'btn btn-sm', type: 'button', title: 'Убрать строку из неоплаченного счёта',
                            onclick: async () => {
                                if (!confirm('Убрать «' + name + '» из счёта? Счёт будет пересчитан (пустой — удалён).')) return;
                                const { data: rr, error } = await supabase.rpc('remove_admission_line_from_invoice', { line_id: l.id });
                                if (error) { toast(error.message, 'fail'); return; }
                                toast(rr && rr.invoice_deleted ? 'Строка убрана, пустой счёт удалён.' : 'Строка убрана из счёта.');
                                await reloadAll();
                            } }, 'Из счёта'))
                    : expenseOnly ? h('span', { class: 'row', style: { gap: '6px' } }, Tag('В учёте', { kind: '', dot: true }),
                        h('button', { class: 'btn btn-sm', type: 'button', title: 'Выставить в счёт пациенту',
                            onclick: async () => { const { error } = await supabase.from('admission_services').update({ billable: 1 }).eq('id', l.id); if (error) { toast(error.message, 'fail'); return; } toast('Строка пойдёт в счёт.'); await afterLineAdd(); } }, 'В счёт'))
                    : h('span', { class: 'row', style: { gap: '6px' } }, Tag('Unbilled', { kind: 'warn', dot: true }),
                        h('button', { class: 'btn btn-sm', type: 'button', title: 'Перевести в учёт расходов (не биллуется)',
                            onclick: async () => { const { error } = await supabase.from('admission_services').update({ billable: 0 }).eq('id', l.id); if (error) { toast(error.message, 'fail'); return; } st.selected.delete(l.id); toast('Строка переведена в учёт.'); await reloadAll(); } }, 'В учёт'))),
                h('td', { style: { textAlign: 'right' } }, billed ? null : h('button', {
                    class: 'btn btn-ghost btn-sm', type: 'button', title: 'Убрать', style: { color: 'var(--crit-600, #dc2626)' },
                    onclick: async () => {
                        if (!confirm('Убрать строку «' + name + '»?')) return;
                        const { error } = l.clinic_item_id != null
                            ? await supabase.rpc('void_dispensed_admission_item', { p_line: l.id })
                            : await supabase.from('admission_services').delete().eq('id', l.id);
                        if (error) { toast(error.message, 'fail'); return; }
                        toast('Строка убрана.'); await reloadAll();
                    },
                }, Icon('Trash', { size: 13 }))),
            ));
        }
        // LINE_SELECT_ALL_V1 — общая галочка в шапке. Отмечать по одной при
        // десятке процедур — работа ради работы. Берёт она только то, что и
        // правда можно выбрать: выставленные в счёт и «в учёте расходов»
        // строки своих галочек не имеют и общей тоже не подчиняются.
        const sel = selectionState(lines, st.selected);
        const allChk = h('input', {
            type: 'checkbox', title: 'Выбрать все',
            style: { cursor: 'pointer' },
        });
        allChk.checked = sel === 'all';
        // Промежуточное состояние — свойство, не атрибут: h() кладёт неизвестные
        // ключи через setAttribute, а на indeterminate это не действует вовсе.
        allChk.indeterminate = sel === 'some';
        allChk.addEventListener('change', () => {
            const { add, remove } = toggleAll(lines, st.selected);
            for (const id of add) st.selected.add(id);
            for (const id of remove) st.selected.delete(id);
            paintRight();
        });

        const total = lines.reduce((s, l) => s + Number(l.total || 0), 0);
        card.appendChild(h('div', { style: { overflowX: 'auto' } }, h('table', { class: 'tbl' },
            h('thead', null, h('tr', null, h('th', { style: { width: '30px' } }, allChk), h('th', null, withChecks ? 'Товар' : 'Услуга'),
                h('th', { style: { textAlign: 'right' } }, 'Кол-во'), h('th', { style: { textAlign: 'right' } }, 'Цена'),
                h('th', { style: { textAlign: 'right' } }, 'Сумма'), h('th', null, 'Когда'), h('th', null, 'Статус'), h('th', null, ''))),
            tbody)));
        card.appendChild(h('div', { style: { textAlign: 'right', fontSize: '12.5px', fontWeight: 800, marginTop: '8px' } },
            (withChecks ? 'ТОВАРЫ ИТОГО ' : 'УСЛУГИ ИТОГО ') + fmtPrice(total) + ' UZS'));
        return card;
    }

    // -- добавить услугу --
    // SVC_DIALOG_EASYMED_V1 — поиск + несколько строк + Итого (как «Товары для пациента»).
    function addServiceDialog() {
        const picked = [];   // [{ s, qty }]
        let servicesAll = [];
        const listEl = h('div', { style: { display: 'flex', flexDirection: 'column', gap: '8px' } });
        const totalEl = h('span', { style: { fontWeight: 800 } }, '0');
        const refreshTotal = () => {
            totalEl.textContent = fmtPrice(picked.reduce((s2, x) => s2 + (Number(x.qty) || 0) * Number(x.s.price || 0), 0));
        };
        function paintPicked() {
            clear(listEl);
            if (!picked.length) {
                listEl.appendChild(h('div', { class: 'muted', style: { textAlign: 'center', fontSize: '12.5px', padding: '6px' } },
                    'Найдите услугу в поиске выше — можно добавить несколько.'));
                refreshTotal(); return;
            }
            for (const x of picked) {
                const qtyInp = h('input', { type: 'number', min: '1', step: '1', value: String(x.qty),
                    style: { width: '76px', height: '34px', padding: '0 10px', textAlign: 'right', border: '1px solid var(--ink-200)', borderRadius: '9px', fontFamily: 'inherit', fontSize: '13.5px', outline: 'none' } });
                qtyInp.addEventListener('input', () => { x.qty = qtyInp.value === '' ? 0 : Number(qtyInp.value); refreshTotal(); });
                listEl.appendChild(h('div', { class: 'row', style: { gap: '8px', alignItems: 'center', padding: '9px 12px', border: '1px solid var(--ink-100)', borderRadius: '12px', background: 'var(--ink-25, #f8fafa)' } },
                    h('span', { style: { flex: 1, minWidth: 0, fontWeight: 600, fontSize: '13px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } },
                        x.s.name, h('span', { class: 'muted', style: { fontWeight: 400, fontSize: '11.5px' } }, ' · ' + fmtPrice(x.s.price) + ' сум')),
                    qtyInp,
                    h('button', { type: 'button', title: 'Убрать', style: { width: '28px', height: '28px', borderRadius: '999px', border: '1px solid var(--ink-150, var(--ink-200))', background: 'var(--white, #fff)', cursor: 'pointer', color: 'var(--ink-500)', fontWeight: 700, lineHeight: 1, flex: '0 0 auto' }, onmouseenter: (e) => { e.currentTarget.style.background = 'var(--crit-50, #fdecec)'; e.currentTarget.style.color = 'var(--crit-600, #dc2626)'; e.currentTarget.style.borderColor = 'var(--crit-200, #f5c2c2)'; }, onmouseleave: (e) => { e.currentTarget.style.background = 'var(--white, #fff)'; e.currentTarget.style.color = 'var(--ink-500)'; e.currentTarget.style.borderColor = 'var(--ink-150, var(--ink-200))'; },
                        onclick: () => { picked.splice(picked.indexOf(x), 1); paintPicked(); paintCatalog(); } }, '×')));
            }
            refreshTotal();
        }
        const svcSearch = h('input', {
            type: 'text', placeholder: 'Поиск услуги…',
            style: { width: '100%', height: '40px', boxSizing: 'border-box', padding: '0 12px', border: '1px solid var(--ink-200)', borderRadius: '10px', fontFamily: 'inherit', fontSize: '13.5px', outline: 'none' },
        });
        svcSearch.addEventListener('input', () => { filt.q = svcSearch.value; paintChips(); paintCatalog(); });

        // SERVICE_CATALOG_FILTER_V1 — каталог с разделами и отбором по врачу.
        //
        // Было: одна строка поиска и выпадающий список на 10 позиций. По каталогу
        // в 542 услуги так можно только искать точное название — просмотреть
        // «что вообще есть в процедурах» было нельзя. Теперь список постоянный,
        // сверху чипы разделов со счётчиками (те же, что в мастере записи —
        // правила общие, см. shared/service-categories.js), и отдельный выбор
        // врача: он сужает каталог до услуг из его ставок, чтобы услугу не
        // записали на врача, который её не делает.
        const filt = { q: '', cat: '', doctorId: '' };
        let doctorsAll = [];

        const chipsEl = h('div', { style: { display: 'flex', gap: '6px', flexWrap: 'wrap', marginBottom: '8px' } });
        const docSel = h('select', { title: 'Показать только услуги выбранного врача' },
            h('option', { value: '' }, 'Все врачи'));
        docSel.addEventListener('change', () => { filt.doctorId = docSel.value; paintChips(); paintCatalog(); });
        // SEARCHABLE_SELECT_V1 — врачей под два десятка, и обычный <select>
        // раскрывался стеной имён поверх окна. Тот же компонент, что и в форме
        // поступления: настоящий docSel остаётся источником правды, его change
        // по-прежнему слушается выше, а варианты читаются лениво — врачи
        // догружаются асинхронно и на момент создания списка ещё пусты.
        // Жёлтый фон — признак СУЖАЮЩЕГО фильтра: пока он выбран, каталог
        // показывает не все услуги, и это должно бросаться в глаза, иначе
        // «услуга пропала» читается как поломка каталога.
        const docPick = searchableSelect(docSel, { placeholder: 'Все врачи — введите фамилию…', background: '#fffbe6' });

        const catalogEl = h('div', { style: { border: '1px solid var(--ink-100)', borderRadius: '12px', maxHeight: '300px', overflow: 'auto' } });

        const currentDoctor = () => (filt.doctorId ? doctorsAll.find(d => String(d.id) === String(filt.doctorId)) : null) || null;

        function paintChips() {
            clear(chipsEl);
            const counts = categoryCounts(servicesAll, { query: filt.q, doctor: currentDoctor() });
            const chip = (label, value, n) => {
                const on = filt.cat === value;
                const b = h('button', {
                    type: 'button',
                    style: {
                        padding: '5px 12px', borderRadius: '999px', cursor: 'pointer', fontFamily: 'inherit',
                        fontSize: '12.5px', fontWeight: on ? 700 : 500,
                        border: '1px solid ' + (on ? 'var(--primary-400, #4fb3a0)' : 'var(--ink-200)'),
                        background: on ? 'var(--primary-50, #f2faf8)' : 'var(--white, #fff)',
                        color: on ? 'var(--primary-700)' : 'var(--ink-700)',
                    },
                    onclick: () => { filt.cat = on ? '' : value; paintChips(); paintCatalog(); },
                }, label + ' · ' + n);
                return b;
            };
            chipsEl.appendChild(chip('Все', '', counts['']));
            for (const c of CAT_ORDER) if (counts[c]) chipsEl.appendChild(chip(c, c, counts[c]));
        }

        function paintCatalog() {
            clear(catalogEl);
            const pool = filterCatalog(servicesAll, { query: filt.q, category: filt.cat, doctor: currentDoctor() });
            if (!pool.length) {
                // Три разных причины пустоты — три разных подсказки: каталог не
                // загрузился, врач ничего такого не делает, или поиск ничего не нашёл.
                const why = !servicesAll.length ? 'Каталог услуг не загрузился.'
                    : currentDoctor() ? 'У этого врача нет услуг в «Услуги и ставки».'
                    : 'Ничего не найдено — измените поиск или раздел.';
                catalogEl.appendChild(h('div', { class: 'muted', style: { padding: '18px', textAlign: 'center', fontSize: '12.5px' } }, why));
                return;
            }
            for (const s2 of pool.slice(0, 200)) {
                const already = picked.some(x => x.s.id === s2.id);
                catalogEl.appendChild(h('div', {
                    style: { display: 'flex', gap: '10px', alignItems: 'center', padding: '9px 12px', borderBottom: '1px solid var(--ink-50)', cursor: already ? 'default' : 'pointer', opacity: already ? '.55' : '1' },
                    onmouseenter: (e) => { if (!already) e.currentTarget.style.background = 'var(--ink-25, #f6f8f9)'; },
                    onmouseleave: (e) => { e.currentTarget.style.background = ''; },
                    onclick: () => { if (already) return; picked.push({ s: s2, qty: 1 }); paintPicked(); paintCatalog(); },
                },
                    h('span', { style: { flex: 1, minWidth: 0, fontSize: '13px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } },
                        s2.name,
                        h('span', { class: 'muted', style: { fontSize: '11.5px' } }, ' · ' + categoryOf(s2))),
                    h('span', { class: 'num', style: { fontSize: '12.5px', fontWeight: 700, whiteSpace: 'nowrap' } }, fmtPrice(s2.price) + ' сум'),
                    h('span', { style: { fontSize: '15px', fontWeight: 800, color: already ? 'var(--ink-300)' : 'var(--primary-600)', width: '16px', textAlign: 'center' } }, already ? '✓' : '+')));
            }
            if (pool.length > 200) {
                catalogEl.appendChild(h('div', { class: 'muted', style: { padding: '10px', textAlign: 'center', fontSize: '11.5px' } },
                    'Показаны первые 200 из ' + pool.length + ' — уточните поиск.'));
            }
        }

        // Каталог и врачи грузятся параллельно; список услуг рисуем сразу, как
        // он пришёл, — ждать врачей незачем, фильтр по врачу просто появится.
        supabase.from('services').select('id, name, price, is_lab, type').eq('active', 1).order('name').limit(2000)
            .then(({ data }) => { servicesAll = data || []; paintChips(); paintCatalog(); });
        supabase.from('users').select('id, full_name, service_rates').eq('role', 'doctor').eq('is_active', 1).order('full_name')
            .then(({ data }) => {
                doctorsAll = data || [];
                for (const d of doctorsAll) docSel.appendChild(h('option', { value: String(d.id) }, d.full_name));
            });

        modalWide('Услуги для пациента', 'Plus',
            [
                // SERVICE_CATALOG_FILTER_V1 — строка отбора: поиск и врач рядом,
                // одинаковой высоты и с подписями. Раньше это были голые поля
                // разной высоты, и что делает выпадающий список, было неясно.
                h('div', { style: { display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 280px)', gap: '10px', alignItems: 'end' } },
                    h('div', { style: { minWidth: 0 } },
                        h('div', { class: 'muted', style: { fontSize: '11px', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '.04em', marginBottom: '4px' } }, 'Поиск услуги'),
                        svcSearch),
                    h('div', { style: { minWidth: 0 } },
                        h('div', { class: 'muted', style: { fontSize: '11px', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '.04em', marginBottom: '4px' } }, 'Врач'),
                        docPick)),
                chipsEl,
                catalogEl,
                listEl,
                h('div', { class: 'row', style: { justifyContent: 'flex-end', alignItems: 'baseline', gap: '7px', padding: '10px 14px', background: 'var(--primary-25, #f2faf8)', border: '1px solid var(--primary-100, #d7efe9)', borderRadius: '10px' } }, h('span', { class: 'muted', style: { fontSize: '12.5px' } }, 'Итого:'), h('span', { style: { fontSize: '17px', fontWeight: 800, color: 'var(--primary-700)' } }, totalEl), h('span', { class: 'muted', style: { fontSize: '12px' } }, 'UZS')),
            ],
            '+ Добавить',
            async () => {
                const lines = picked.filter(x => Number(x.qty) > 0);
                if (!lines.length) { toast('Добавьте хотя бы одну услугу.', 'fail'); return false; }
                let ok = 0; const fails = [];
                for (const x of lines) {
                    const qty = Math.max(1, Math.round(Number(x.qty)));
                    const price = Number(x.s.price) || 0;
                    const { error } = await supabase.from('admission_services').insert({
                        admission_id: adm.id, service_id: x.s.id, doctor_id: adm.doctor_id || null,
                        bed_id: adm.bed_id, ward_id: adm.ward_id,
                        quantity: qty, unit_price: price, total: price * qty, status: 'added', billable: 1,
                    });
                    if (error) fails.push(x.s.name + ': ' + error.message); else ok++;
                }
                if (fails.length) toast('Добавлено: ' + ok + '. Ошибки — ' + fails.join('; '), 'fail');
                else toast('Добавлено услуг: ' + ok + '.', 'ok');
                await afterLineAdd();
                return fails.length === 0;
            });
    }

    // -- добавить товары (выдача) --
    // ITEMS_EASYMED_V1 — «Товары для пациента» как в easymed: поиск сверху,
    // несколько строк, Итого, Примечание и чекбокс «Выставить в счёт пациенту»
    // (по умолчанию — только в учёт расходов, billable=0).
    function addItemsDialog() {
        const picked = [];   // [{ p, qty }]
        let productsAll = [];
        const listEl = h('div', { style: { display: 'flex', flexDirection: 'column', gap: '8px' } });
        const totalEl = h('span', { style: { fontWeight: 800 } }, '0');
        const refreshTotal = () => {
            totalEl.textContent = fmtPrice(picked.reduce((s2, x) => s2 + (Number(x.qty) || 0) * Number(x.p.sale_price || 0), 0));
        };
        function paintPicked() {
            clear(listEl);
            if (!picked.length) {
                listEl.appendChild(h('div', { class: 'muted', style: { textAlign: 'center', fontSize: '12.5px', padding: '6px' } },
                    'Найдите товар в поиске выше — можно добавить несколько.'));
                refreshTotal(); return;
            }
            for (const x of picked) {
                const qtyInp = h('input', { type: 'number', min: '0', step: 'any', value: String(x.qty),
                    style: { width: '76px', height: '34px', padding: '0 10px', textAlign: 'right', border: '1px solid var(--ink-200)', borderRadius: '9px', fontFamily: 'inherit', fontSize: '13.5px', outline: 'none' } });
                qtyInp.addEventListener('input', () => { x.qty = qtyInp.value === '' ? 0 : Number(qtyInp.value); refreshTotal(); });
                listEl.appendChild(h('div', { class: 'row', style: { gap: '8px', alignItems: 'center', padding: '9px 12px', border: '1px solid var(--ink-100)', borderRadius: '12px', background: 'var(--ink-25, #f8fafa)' } },
                    h('span', { style: { flex: 1, minWidth: 0, fontWeight: 600, fontSize: '13px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } },
                        x.p.name, h('span', { class: 'muted', style: { fontWeight: 400, fontSize: '11.5px' } }, ' ' + (x.p.base_unit || '') + ' · ' + fmtPrice(x.p.sale_price) + ' сум')),
                    qtyInp,
                    h('button', { type: 'button', title: 'Убрать', style: { width: '28px', height: '28px', borderRadius: '999px', border: '1px solid var(--ink-150, var(--ink-200))', background: 'var(--white, #fff)', cursor: 'pointer', color: 'var(--ink-500)', fontWeight: 700, lineHeight: 1, flex: '0 0 auto' }, onmouseenter: (e) => { e.currentTarget.style.background = 'var(--crit-50, #fdecec)'; e.currentTarget.style.color = 'var(--crit-600, #dc2626)'; e.currentTarget.style.borderColor = 'var(--crit-200, #f5c2c2)'; }, onmouseleave: (e) => { e.currentTarget.style.background = 'var(--white, #fff)'; e.currentTarget.style.color = 'var(--ink-500)'; e.currentTarget.style.borderColor = 'var(--ink-150, var(--ink-200))'; },
                        onclick: () => { picked.splice(picked.indexOf(x), 1); paintPicked(); paintCatalog(); } }, '×')));
            }
            refreshTotal();
        }
        const prodSearch = h('input', {
            type: 'text', placeholder: 'Поиск товара — выберите, чтобы добавить в список…',
            style: { width: '100%', boxSizing: 'border-box', padding: '11px 12px', border: '1px solid var(--ink-200)', borderRadius: '10px', fontFamily: 'inherit', fontSize: '13.5px', outline: 'none' },
        });
        const prodResults = h('div', { style: { display: 'none', position: 'absolute', left: 0, right: 0, top: 'calc(100% + 4px)', zIndex: 40, maxHeight: '220px', overflow: 'auto', background: 'var(--white, #fff)', border: '1px solid var(--ink-200)', borderRadius: '10px', boxShadow: '0 8px 24px rgba(0,0,0,0.12)' } });
        function paintProdResults() {
            clear(prodResults);
            const q = prodSearch.value.trim().toLowerCase();
            const pool = productsAll.filter(p2 => !q || (p2.name || '').toLowerCase().includes(q)).slice(0, 10);
            if (!pool.length) { prodResults.style.display = q ? '' : 'none'; if (q) prodResults.appendChild(h('div', { class: 'muted', style: { padding: '9px 12px', fontSize: '12.5px' } }, 'Не найдено')); return; }
            prodResults.style.display = '';
            for (const p2 of pool) {
                // PRICE_AT_LINE_END_V1 — остаток на складе так же уходит вправо:
                // это тот же список, и две разные раскладки рядом читались бы хуже,
                // чем одна.
                prodResults.appendChild(h('div', {
                    style: { padding: '9px 12px', cursor: 'pointer', fontSize: '13px',
                             display: 'flex', alignItems: 'baseline', gap: '12px' },
                    onmouseenter: (e) => { e.currentTarget.style.background = 'var(--ink-25, #f6f8f9)'; },
                    onmouseleave: (e) => { e.currentTarget.style.background = ''; },
                    onmousedown: (e) => { e.preventDefault(); picked.push({ p: p2, qty: 1 }); prodSearch.value = ''; prodResults.style.display = 'none'; paintPicked(); },
                },
                    h('span', { style: { flex: '1 1 auto', minWidth: 0, overflowWrap: 'anywhere' } }, p2.name),
                    h('span', { class: 'muted', style: { flex: '0 0 auto', fontSize: '12px', whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' } },
                        'остаток ' + (p2.on_hand || 0) + ' ' + (p2.base_unit || ''))));
            }
        }
        prodSearch.addEventListener('input', paintProdResults);
        prodSearch.addEventListener('focus', paintProdResults);
        prodSearch.addEventListener('blur', () => setTimeout(() => { prodResults.style.display = 'none'; }, 150));
        supabase.from('products').select('id, name, base_unit, on_hand, sale_price').eq('active', 1).order('name').limit(1000)
            .then(({ data }) => { productsAll = data || []; });

        const noteInp = h('input', { type: 'text', placeholder: 'Необязательно' });
        const billChk = h('input', { type: 'checkbox', style: { width: '17px', height: '17px', accentColor: 'var(--primary-600)' } });

        modalWide('Товары для пациента', 'Pill',
            [
                h('div', { style: { position: 'relative' } }, prodSearch, prodResults),
                listEl,
                h('div', { class: 'row', style: { justifyContent: 'flex-end', alignItems: 'baseline', gap: '7px', padding: '10px 14px', background: 'var(--primary-25, #f2faf8)', border: '1px solid var(--primary-100, #d7efe9)', borderRadius: '10px' } }, h('span', { class: 'muted', style: { fontSize: '12.5px' } }, 'Итого:'), h('span', { style: { fontSize: '17px', fontWeight: 800, color: 'var(--primary-700)' } }, totalEl), h('span', { class: 'muted', style: { fontSize: '12px' } }, 'UZS')),
                field('Примечание', noteInp),
                h('label', { style: { display: 'flex', gap: '10px', alignItems: 'flex-start', padding: '10px 12px', background: 'var(--ink-25, #f8fafa)', border: '1px solid var(--ink-100)', borderRadius: '10px', cursor: 'pointer' } },
                    billChk,
                    h('span', { style: { minWidth: 0 } },
                        h('span', { style: { display: 'block', fontSize: '13px', fontWeight: 700 } }, 'Выставить в счёт пациенту'),
                        h('span', { class: 'muted', style: { display: 'block', fontSize: '11.5px', marginTop: '1px' } },
                            'По умолчанию товары идут только в учёт расходов. Отметьте, чтобы выставить их в счёт пациенту.'))),
            ],
            '+ Добавить',
            async () => {
                const lines = picked.filter(x => Number(x.qty) > 0);
                if (!lines.length) { toast('Добавьте хотя бы один товар.', 'fail'); return false; }
                let ok = 0; const fails = [];
                for (const x of lines) {
                    const { error } = await supabase.rpc('dispense_admission_item', {
                        p_admission_id: adm.id, p_item_id: x.p.id, p_qty: Number(x.qty),
                        p_doctor_id: adm.doctor_id || null,
                        p_billable: billChk.checked, p_note: noteInp.value.trim() || null,
                    });
                    if (error) fails.push(x.p.name + ': ' + error.message); else ok++;
                }
                if (fails.length) toast('Выдано: ' + ok + '. Ошибки — ' + fails.join('; '), 'fail');
                else toast('Выдано позиций: ' + ok + (billChk.checked ? ' — в счёт пациента.' : ' — в учёт расходов.'), 'ok');
                await afterLineAdd();
                return fails.length === 0;
            });
    }

    // -- счёт по выбранным строкам (ПАЦИЕНТ: платит сам, счёт идёт в кассу) --
    async function generateInvoice() {
        const ids = st.lines.filter(l => st.selected.has(l.id) && !l.invoice_item_id).map(l => l.id);
        if (!ids.length) { toast('Отметьте небиллованные строки.', 'fail'); return; }
        const { data, error } = await supabase.rpc('create_invoice_for_admission', {
            admission_id: adm.id, admission_service_ids: ids, payer_id: null,
        });
        if (error) { toast(error.message, 'fail'); return; }
        toast('Счёт ' + ((data.invoice && data.invoice.invoice_number) || '') + ' выставлен — виден в кассе.', 'ok');
        st.selected = new Set();
        await reloadAll();
    }

    // ADMISSION_PAYER_COVER_V1 — автосписание на коверера. Все небиллованные
    // оплачиваемые строки дописываются в счёт плательщика поступления (RPC
    // склеивает их в один счёт). В кассу такой счёт не попадает. Тихо: это
    // фоновое действие после добавления услуги, а не отдельная кнопка.
    async function autoBillCoverer() {
        if (!adm.payer_id) return;
        const ids = st.lines.filter(l => l.billable && !l.invoice_item_id).map(l => l.id);
        if (!ids.length) return;
        const { error } = await supabase.rpc('create_invoice_for_admission', {
            admission_id: adm.id, admission_service_ids: ids, payer_id: adm.payer_id,
        });
        if (error) { console.warn('[ward] autoBillCoverer:', error.message); toast('Автосписание: ' + error.message, 'fail'); }
    }

    // После добавления/включения оплачиваемой строки: у коверера — списываем
    // на его счёт автоматически (RPC работает по актуальному st.lines, поэтому
    // сначала перечитываем строки, затем биллуем, затем перечитываем снова,
    // чтобы показать проставленный invoice_item_id). У пациента — просто reload.
    async function afterLineAdd() {
        await reloadAll();
        if (adm.payer_id) { await autoBillCoverer(); await reloadAll(); }
    }

    // -- перевод --
    function transferDialog() {
        const bedSel = h('select', null, h('option', { value: '' }, 'Выберите свободную койку…'));
        // EASYMED_REVIEW clinical-inpatient-10 — правила палаты «целиком» те же,
        // что на сервере (transfer_admission): не предлагаем койку, перевод на
        // которую он отклонит. Сам переводимый пациент себе не сосед.
        const others = ((_lastData && _lastData.admissions) || []).filter(a => a.id !== adm.id);
        const takenWhole = wardsTakenWhole(others);
        const busyWards = new Set(others.map(a => a.ward_id).filter(id => id != null));
        const wardById = new Map(((_lastData && _lastData.wards) || []).map(w => [w.id, w]));
        const wholeOk = (b) => adm.whole_ward !== 1 || b.ward_id === adm.ward_id || !_lastData
            || (!busyWards.has(b.ward_id) && wardHasWholePrice(wardById.get(b.ward_id)));
        for (const b of (bedsCache || []).filter(b => b.active && b.status === 'free' && b.id !== adm.bed_id
                && !bedBlockedByWholeWard(b, takenWhole) && wholeOk(b))) {
            bedSel.appendChild(h('option', { value: String(b.id) }, (b.wards && b.wards.name ? b.wards.name + ' · ' : '') + b.code));
        }
        const reasonInp = h('input', { type: 'text', placeholder: 'Причина (необязательно)' });
        modal('Перевести пациента', 'ArrowRight',
            [field('Куда', bedSel, { required: true }), field('Причина', reasonInp)],
            'Перевести',
            async () => {
                if (!bedSel.value) { toast('Выберите койку.', 'fail'); return false; }
                const { error } = await supabase.rpc('transfer_admission', { admission_id: adm.id, to_bed_id: Number(bedSel.value), reason: reasonInp.value.trim() });
                if (error) { toast(error.message, 'fail'); return false; }
                toast('Пациент переведён.', 'ok');
                close(); await paint(root); return true;
            });
    }

    // -- выписка (существующий RPC discharge_patient) --
    // EASYMED_REVIEW clinical-inpatient-2 — выписка счёт НЕ создаёт
    // (ACCOMMODATION_AS_SERVICE_V1), а окно обещало «Итог посчитает сервер и
    // добавит в новый счёт», и тост — «счёт за проживание в кассе». Выписанный
    // пациент уходит с табло коек, и невнесённое проживание и строки без счёта
    // выставить становилось негде. Окно теперь говорит, что осталось без счёта,
    // пока это ещё можно выставить. Остаток проживания — от сервера
    // (accommodation_state), свежий на момент открытия окна.
    async function dischargeDialog() {
        await refreshAccommodation(adm.id, _accBoxRepaint[adm.id]);
        const acc = _accState[adm.id];
        const est = estimateCharge(ward, adm, Number(adm.accommodation_discount_percent) || 0);
        const accUnits = acc && acc.current ? acc.current.units : est.units;
        const accNet = acc && acc.current ? acc.current.net : est.net;
        const accDue = accUnits > 0 && accNet > 0 ? accNet : 0;
        // Проживание уже посчитано строкой выше — здесь только услуги и товары.
        const open = st.lines.filter(l => !l.invoice_item_id && l.billable && !isAccommodationLine(l));
        const openSum = open.reduce((s, l) => s + Number(l.total || 0), 0);
        const left = accDue + openSum;
        const unit = tr(est.unitLabel === 'day' ? 'сут.' : 'ч.');
        const sum = (n) => fmtPrice(n) + ' ' + tr('сум');
        const row = (k, v) => h('div', { style: { display: 'flex', justifyContent: 'space-between', gap: '12px' } },
            h('span', { class: 'muted' }, k), h('span', { style: { fontWeight: 600, whiteSpace: 'nowrap' } }, v));
        modal('Выписать пациента', 'Check',
            [h('div', { style: { fontSize: '13px', lineHeight: 1.6 } },
                h('div', { style: { fontWeight: 700 } }, 'Выписка сама счёт не выставляет.'),
                accDue > 0 ? row('Проживание, ещё не в счёте', accUnits + ' ' + unit + ' · ' + sum(accDue)) : null,
                open.length ? row('Услуги и товары без счёта', open.length + ' · ' + sum(openSum)) : null,
                h('div', { class: 'muted', style: { marginTop: '6px' } }, left > 0
                    ? 'Внесите проживание и сформируйте счёт до выписки: после выписки пациента не будет на табло коек.'
                    : 'Всё выставлено в счёт.'))],
            'Выписать',
            async () => {
                // EASYMED_REVIEW clinical-inpatient-9 — скидку НЕ присылаем: сервер
                // берёт сохранённую сам, а присланный процент он считает новой
                // скидкой, и медсестра с регистратором получали отказ (403).
                const { error } = await supabase.rpc('discharge_patient', { admission_id: adm.id });
                if (error) { toast(error.message, 'fail'); return false; }
                toast(left > 0
                    ? tr('Пациент выписан. Без счёта осталось {sum} сум.').replace('{sum}', fmtPrice(left))
                    : tr('Пациент выписан.'), left > 0 ? 'warn' : 'ok');
                close(); await paint(root); return true;
            });
    }

    // ---------------- shell ----------------
    overlay.appendChild(h('div', { class: 'modal-card bed-detail' },
        h('header', { class: 'modal-head' },
            h('div', null,
                h('h2', { style: { margin: 0 } }, 'Bed ' + (bed.code || bed.id)),
                h('div', { class: 'muted', style: { fontSize: '12px', marginTop: '2px' } }, (ward ? ward.name : '') + (bedType(ward) ? ' · ' + bedType(ward) : ''))),
            h('div', { class: 'row', style: { gap: '10px' } },
                Tag('ЗАНЯТО', { kind: 'ok', dot: true }),
                h('button', { class: 'modal-close', onclick: close }, '×'))),
        h('div', { class: 'modal-body bed-detail__body' },
            leftEl, rightEl),
    ));
    document.body.appendChild(overlay);
    paintLeft(); paintRight();
    reloadAll();
}

// ---------------------------------------------------------------------------
// Housekeeping (cleaning / maintenance beds)
// ---------------------------------------------------------------------------
function housekeepingModal(bed, ward, root) {
    const setStatus = async (status) => {
        const { error } = await supabase.rpc('set_bed_status', { bed_id: bed.id, status });
        if (error) { toast((error.message) || 'Failed.', 'fail'); return; }
        toast('Bed updated', 'ok');
        await paint(root);
    };
    const overlay = h('div', { class: 'modal' });
    const close = () => overlay.remove();
    overlay.appendChild(h('div', { class: 'modal-backdrop', onclick: close }));
    const actionBtn = (label, status, primary) => h('button', { class: 'btn ' + (primary ? 'btn-primary' : 'btn-outline'), type: 'button', style: { width: '100%', marginBottom: '8px' }, onclick: async () => { await setStatus(status); close(); } }, label);
    const body = [];
    if (bed.status === 'cleaning') { body.push(actionBtn('Cleaning done · free the bed', 'free', true)); body.push(actionBtn('Mark out of service', 'maintenance')); }
    else if (bed.status === 'maintenance') { body.push(actionBtn('Back in service · free', 'free', true)); }
    else { body.push(actionBtn('Mark cleaning', 'cleaning')); body.push(actionBtn('Mark out of service', 'maintenance')); }
    overlay.appendChild(h('div', { class: 'modal-card modal-compact', style: { width: '380px', maxWidth: 'calc(100vw - 32px)' } },
        h('header', { class: 'modal-head' }, h('h2', null, Icon('Bed', { size: 16 }), ' Bed ' + bed.code + ' · ' + (STATUS[bed.status] ? STATUS[bed.status].label : bed.status)), h('button', { class: 'modal-close', onclick: close }, '×')),
        h('div', { class: 'modal-body' }, ...body),
        h('footer', { class: 'modal-foot' }, h('button', { class: 'btn', type: 'button', onclick: close }, 'Close')),
    ));
    document.body.appendChild(overlay);
}

// ---------------------------------------------------------------------------
// Admissions history tab
// ---------------------------------------------------------------------------
async function admissionsTable() {
    const tbody = h('tbody');
    const card = h('div', { class: 'card' },
        h('div', { class: 'card-header' }, h('h3', null, Icon('Doc', { size: 16 }), ' Admissions')),
        h('table', { class: 'tbl' },
            h('thead', null, h('tr', null,
                h('th', null, 'Adm #'), h('th', null, 'Patient'), h('th', null, 'Ward / Bed'), h('th', null, 'Attending'),
                h('th', null, 'Admitted'), h('th', null, 'Discharged'),
                h('th', { style: { textAlign: 'right' } }, 'Charge'), h('th', null, 'Status'),
            )),
            tbody,
        ),
    );
    tbody.appendChild(h('tr', null, h('td', { colspan: '8', style: { textAlign: 'center', padding: '20px', color: 'var(--ink-500)' } }, 'Loading…')));
    let rows = [];
    try {
        const { data, error } = await supabase.from('admissions')
            .select('*, patients(mrn, full_name), beds(code), wards(name), users(full_name)')
            .order('id', { ascending: false }).limit(200);
        if (error) throw error;
        rows = data || [];
    } catch (e) {
        clear(tbody); tbody.appendChild(h('tr', null, h('td', { colspan: '8', style: { textAlign: 'center', padding: '18px', color: 'var(--crit-600)' } }, 'Failed: ' + ((e && e.message) || e)))); return card;
    }
    clear(tbody);
    if (!rows.length) { tbody.appendChild(h('tr', null, h('td', { colspan: '8', style: { textAlign: 'center', padding: '20px', color: 'var(--ink-500)' } }, 'No admissions yet.'))); return card; }
    for (const a of rows) {
        const active = a.status === 'active';
        tbody.appendChild(h('tr', null,
            h('td', null, a.admission_no || ('#' + a.id)),
            h('td', null, (a.patients && a.patients.full_name) || '—'),
            h('td', null, ((a.wards && a.wards.name) || '—') + ' / ' + ((a.beds && a.beds.code) || '—')),
            h('td', null, (a.users && a.users.full_name) || '—'),
            h('td', null, fmtDateTime(a.admitted_at)),
            h('td', null, a.discharged_at ? fmtDateTime(a.discharged_at) : '—'),
            h('td', { style: { textAlign: 'right' } }, a.charge_amount != null ? fmtPrice(a.charge_amount) : '—'),
            h('td', null, Tag(active ? 'Active' : (a.status === 'discharged' ? 'Discharged' : 'Cancelled'), { kind: active ? 'ok' : '', dot: true })),
        ));
    }
    return card;
}

// Shared minimal modal (mirrors cashier-desk.js / settings-hub.js chrome).
function modalWide(title, icon, bodyEls, submitLabel, onSubmit) {
    // SERVICE_CATALOG_FILTER_V1 — окно шире и выше: в нём теперь чипы разделов,
    // выбор врача, постоянный список каталога и корзина. На 680px они лепились
    // друг на друга, и каталог был виден на три строки.
    return modal(title, icon, bodyEls, submitLabel, onSubmit, { width: 900, bodyMinHeight: 560 });
}

function modal(title, icon, bodyEls, submitLabel, onSubmit, opts = {}) {
    const overlay = h('div', { class: 'modal' });
    const close = () => overlay.remove();
    overlay.appendChild(h('div', { class: 'modal-backdrop', onclick: close }));
    const submitBtn = h('button', { class: 'btn btn-primary', type: 'button' }, submitLabel);
    submitBtn.addEventListener('click', async () => {
        submitBtn.disabled = true; const prev = submitBtn.textContent; submitBtn.textContent = 'Выполняем…';
        let ok = false;
        try { ok = await onSubmit(); } catch (e) { toast((e && e.message) || 'Failed.', 'fail'); }
        if (ok) { close(); return; }
        submitBtn.disabled = false; submitBtn.textContent = prev;
    });
    overlay.appendChild(h('div', { class: 'modal-card modal-compact', style: { width: (opts.width || 520) + 'px', maxWidth: 'calc(100vw - 32px)' } },
        h('header', { class: 'modal-head' }, h('h2', null, Icon(icon, { size: 16 }), ' ', title), h('button', { class: 'modal-close', onclick: close }, '×')),
        // MODAL_BODY_ALIGN_V1 — .modal-body это grid (admin.css), а grid по
        // умолчанию РАСТЯГИВАЕТ строки, когда контейнер выше содержимого. С
        // bodyMinHeight свободная высота делилась между строками, и обёртка
        // поля поиска становилась на ~75px выше самого поля. Выпадающий список
        // позиционируется от неё (top: calc(100% + 4px)) — отсюда и провал
        // между строкой поиска и результатами. Строкам нужна своя высота, а
        // остаток пусть копится внизу: min-height задаёт РАЗМЕР ОКНА, а не
        // высоту его строк.
        h('div', { class: 'modal-body', style: { alignContent: 'start', ...(opts.bodyMinHeight ? { minHeight: opts.bodyMinHeight + 'px' } : {}) } }, ...bodyEls.filter(Boolean)),
        h('footer', { class: 'modal-foot' }, h('button', { class: 'btn', type: 'button', onclick: close }, 'Cancel'), h('span', { class: 'grow' }), submitBtn),
    ));
    document.body.appendChild(overlay);
}

// ---------------------------------------------------------------------------
// ACCOMMODATION_AS_SERVICE_V1 — «внести проживание в счёт».
// ---------------------------------------------------------------------------
// Раньше выписка молча выставляла отдельный счёт за койку, и не брать за неё
// денег было нельзя. Теперь проживание — обычная строка стационара: внесли —
// попадёт в общий счёт госпитализации вместе с процедурами; не внесли — нет.
//
// Сумма в строке — СНИМОК на момент внесения: проживание дорожает каждый день.
// Когда снимок отстал от текущего расчёта, карточка говорит об этом и предлагает
// обновить — молча недосчитаться денег хуже, чем лишний раз спросить.
const _accState = {};   // admission_id -> ответ accommodation_state

// onChanged — перезагрузка всей консоли (afterLineAdd: reloadAll и, у
// плательщика, автосписание на его счёт). Проживание становится
// СТРОКОЙ в «Услугах», то есть меняет соседний список и итог по счёту, а не
// только эту карточку. Без этого вызова строка появлялась лишь после F5:
// карточка говорила «в счёте», а список услуг был пуст — и это выглядело как
// потерянные деньги.
// ACCOMMODATION_DAILY_V1 — три строки вместо одной: сколько пациент лежит,
// сколько за это уже выставлено и сколько предстоит внести. Без средней строки
// «к оплате 250 000» на третьи сутки читается как потеря двух дней.
const _accDueRepaint = {};   // admission_id -> перерисовать строки «к оплате»
// DISCOUNT_TYPING_V1 — то же для блока «Внести в счёт»: сохранённая скидка
// меняет и его сумму, а пересобирать ради этого всю колонку нельзя.
const _accBoxRepaint = {};   // admission_id -> перерисовать блок «Внести в счёт»

function accommodationDueRows(adm, est) {
    // Своя строка «ключ — значение»: kvRow живёт ВНУТРИ рендера консоли и сюда,
    // в модульную область, не виден. Стиль тот же, чтобы блок читался одним
    // колонкой — расхождение в пару пикселей заметнее, чем кажется.
    const kvRow = (k, v) => h('div', { style: { display: 'flex', justifyContent: 'space-between', gap: '12px', padding: '3px 0', fontSize: '12.5px' } },
        h('span', { class: 'muted' }, k), h('span', { style: { fontWeight: 600, textAlign: 'right' } }, v || '—'));
    const box = h('div');
    const paint = () => {
        clear(box);
        const st = _accState[adm.id];
        const units = st ? st.current.units : est.units;
        const net = st ? st.current.net : est.net;
        // Единица — та, в которой палата оплачивается: сутки, а у почасовой
        // палаты часы. Других сроков на карточке нет (ACCOMMODATION_COMPACT_V1).
        const unit = tr(est.unitLabel === 'day' ? 'сут.' : 'ч.');
        const sum = (n) => fmtPrice(n) + ' ' + tr('сум');

        if (st && st.stay_units != null) {
            box.appendChild(kvRow('В стационаре', st.stay_units + ' ' + unit));
        }
        // ACCOMMODATION_PAID_V1 — «оплачено» и «выставлено» показываем ПОРОЗНЬ.
        // Счёт может висеть неоплаченным или закрытым лишь частично, и объединять
        // их одной строкой значит показывать деньги, которых в кассе нет.
        if (st && st.paid && st.paid.units > 0) {
            box.appendChild(kvRow('Оплачено',
                h('span', { style: { color: 'var(--ok-700, #047857)' } },
                    st.paid.units + ' ' + unit + ' · ' + sum(st.paid.total))));
        }
        if (st && st.awaiting && st.awaiting.units > 0) {
            box.appendChild(kvRow('Выставлено, не оплачено',
                h('span', { style: { color: 'var(--warn-700, #a16207)' } },
                    st.awaiting.units + ' ' + unit + ' · ' + sum(st.awaiting.total))));
        }
        // ACCOMMODATION_COMPACT_V1 — «к оплате» одной строкой: сколько единиц и
        // сколько денег. Раньше это были три строки («К оплате, дней», крупная
        // сумма и формула «9 × 200 000» под ней), и формула со скидкой не
        // сходилась с суммой над собой: скидку она не показывала.
        box.appendChild(h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: '12px', paddingTop: '4px', color: 'var(--primary-700)' } },
            h('span', { style: { fontSize: '12.5px', fontWeight: 700 } }, tr('К оплате') + ' · ' + units + ' ' + unit),
            h('span', { style: { fontSize: '15px', fontWeight: 800, textAlign: 'right', whiteSpace: 'nowrap' } }, sum(net))));
    };
    _accDueRepaint[adm.id] = paint;
    paint();
    return box;
}


function accommodationBox(adm, est, onChanged) {
    const box = h('div', { style: { marginTop: '8px', borderTop: '1px dashed var(--primary-100, #d7efe9)', paddingTop: '8px' } });
    const paint = () => {
        clear(box);
        const st = _accState[adm.id];
        const billed = st && st.billed;

        if (!billed) {
            // ACCOMMODATION_DAILY_V1 — новых суток пока нет: всё, что пациент
            // пролежал, уже в счетах. Кнопка, которая ответит отказом, хуже её
            // отсутствия — тот же принцип, что у поля ответа в чате.
            // ACCOMMODATION_PREPAID_V1 — «новых суток нет» больше не тупик:
            // заплатить ВПЕРЁД можно в любой день, и чаще всего именно в первый.
            const prepaid = (st && st.prepaid_units) || 0;
            if (prepaid > 0) {
                box.appendChild(h('div', {
                    style: { fontSize: '11.5px', textAlign: 'center', marginBottom: '6px',
                             color: 'var(--ok-700, #047857)' },
                }, tr('Оплачено вперёд') + ': ' + prepaid + ' ' + tr(est.unitLabel === 'day' ? 'сут.' : 'ч.')));
            } else if (st && st.current && st.current.units <= 0) {
                box.appendChild(h('div', { class: 'muted', style: { fontSize: '11.5px', textAlign: 'center', marginBottom: '6px' } },
                    'Новых суток пока нет — можно внести вперёд'));
            }
            // ACCOMMODATION_PARTIAL_V1 — пациент не всегда закрывает весь срок:
            // «за три дня заплачу сейчас, остальное потом». Сколько суток внести
            // — выбирается здесь; по умолчанию весь остаток, как было раньше.
            const dueUnits = (st && st.current) ? st.current.units : est.units;
            // ACCOMMODATION_PREPAID_V1 — верхняя граница поля больше не «сколько
            // начислено», а «сколько начислено плюс предоплата». Тот же потолок
            // стоит на сервере: он от описки («500» вместо «5»), а не правило.
            const MAX_PREPAID = 180;
            const maxUnits = dueUnits + MAX_PREPAID;
            const defUnits = Math.max(1, dueUnits);
            const rate = (st && st.current) ? st.current.rate : est.rate;
            const pct = (st && st.current) ? (st.current.discount_pct || 0) : 0;
            const unitsInp = h('input', {
                type: 'number', min: '1', max: String(maxUnits), step: '1', value: String(defUnits),
                style: { width: '64px', height: '30px', padding: '0 8px', textAlign: 'right',
                         border: '1px solid var(--ink-200)', borderRadius: '8px',
                         fontFamily: 'inherit', fontSize: '13px', outline: 'none' },
            });
            // ACCOMMODATION_COMPACT_V1 — сумма, которую внесут, стоит на самой
            // кнопке и меняется вместе с числом в поле. Отдельной строки-формулы
            // «9 × 200 000 = …» больше нет: со скидкой она не сходилась.
            const btnLabel = h('span');
            // EASYMED_REVIEW clinical-inpatient-4 — после перевода остаток стоит
            // по палатам (current.parts от сервера): сутки в прежней палате — по
            // её цене. Сверх остатка — вперёд, по текущей ставке. Так сумма на
            // кнопке совпадает с тем, что выставит сервер.
            const parts = (st && st.current && Array.isArray(st.current.parts)) ? st.current.parts : [];
            const grossFor = (n) => {
                let rest = n, g = 0;
                for (const p of parts) {
                    const k = Math.min(rest, Math.max(0, Number(p.units) || 0));
                    g += k * (Number(p.rate) || 0);
                    rest -= k;
                    if (rest <= 0) break;
                }
                return g + Math.max(0, rest) * rate;
            };
            const syncSum = () => {
                let n = Math.round(Number(unitsInp.value) || 0);
                n = Math.max(1, Math.min(maxUnits, n));
                const net = Math.round(grossFor(n) * (1 - pct / 100));
                btnLabel.textContent = ' ' + tr('Внести в счёт') + ' · ' + fmtPrice(net) + ' ' + tr('сум');
            };
            unitsInp.addEventListener('input', syncSum);
            syncSum();
            // Сколько начислено, сказано строкой выше («К оплате»); здесь остаётся
            // только то, чего там нет: внести можно и больше — вперёд.
            box.appendChild(h('div', { class: 'row', style: { gap: '8px', alignItems: 'center', marginBottom: '6px' } },
                h('span', { class: 'muted', style: { fontSize: '12.5px', flex: 1 } },
                    tr(est.unitLabel === 'day' ? 'Внести суток' : 'Внести часов')
                    + ' (' + tr(dueUnits > 0 ? 'можно вперёд' : 'вперёд') + ')'),
                unitsInp));

            // Правило «пока не внесено — не выставляется» раньше висело строкой под
            // кнопкой; теперь это её подсказка — на карточке одной строкой меньше.
            const btn = h('button', { class: 'btn btn-primary btn-sm', type: 'button', style: { width: '100%' },
                title: 'Пока не внесено — за проживание не выставляется' },
                Icon('Plus', { size: 13 }), btnLabel);
            btn.addEventListener('click', async () => {
                let units = Math.round(Number(unitsInp.value) || 0);
                units = Math.max(1, Math.min(maxUnits, units));
                btn.disabled = true;
                const { data, error } = await supabase.rpc('bill_accommodation', { admission_id: adm.id, units });
                if (error) { toast(error.message || 'Не удалось внести проживание.', 'fail'); btn.disabled = false; return; }
                toast('Проживание внесено в счёт: ' + fmtPrice(data.line.total) + ' сум', 'ok');
                await refreshAccommodation(adm.id, paint);
                if (onChanged) await onChanged();   // строка появилась в «Услугах» — обновляем списки
            });
            box.appendChild(btn);
            return;
        }

        box.appendChild(h('div', { class: 'row', style: { gap: '8px', alignItems: 'center' } },
            h('span', { style: { flex: 1, fontSize: '12.5px', fontWeight: 700, color: 'var(--ok-700, #047857)' } },
                Icon('Check', { size: 12 }), ' В счёте: ' + fmtPrice(billed.total) + ' сум'),
            billed.invoiced
                ? h('span', { class: 'muted', style: { fontSize: '11px' } }, 'выставлено')
                : h('button', { class: 'btn btn-ghost btn-sm', type: 'button', style: { color: 'var(--crit-600)' },
                    onclick: async () => {
                        if (!confirm('Убрать проживание из счёта? За койку тогда денег не возьмут.')) return;
                        const { error } = await supabase.rpc('unbill_accommodation', { admission_id: adm.id });
                        if (error) { toast(error.message || 'Не удалось убрать.', 'fail'); return; }
                        toast('Проживание убрано из счёта.', 'info');
                        await refreshAccommodation(adm.id, paint);
                        if (onChanged) await onChanged();
                    } }, 'Убрать')));

        // Снимок устарел: пациент лежит дольше, чем когда проживание вносили.
        if (st.stale) {
            const upd = h('button', { class: 'btn btn-sm', type: 'button', style: { width: '100%', marginTop: '6px' } }, 'Обновить до ' + fmtPrice(st.current.net) + ' сум');
            upd.addEventListener('click', async () => {
                upd.disabled = true;
                const { error } = await supabase.rpc('bill_accommodation', { admission_id: adm.id });
                if (error) { toast(error.message || 'Не удалось обновить.', 'fail'); upd.disabled = false; return; }
                toast('Проживание обновлено.', 'ok');
                await refreshAccommodation(adm.id, paint);
                if (onChanged) await onChanged();
            });
            box.appendChild(h('div', { style: { fontSize: '11px', color: 'var(--warn-700, #92400e)', marginTop: '6px' } },
                'Срок вырос: в счёте ' + fmtPrice(billed.total) + ', сейчас ' + fmtPrice(st.current.net)));
            box.appendChild(upd);
        }
    };
    _accBoxRepaint[adm.id] = paint;
    paint();
    refreshAccommodation(adm.id, paint);
    return box;
}

async function refreshAccommodation(admissionId, paint) {
    const { data, error } = await supabase.rpc('accommodation_state', { admission_id: admissionId });
    if (!error) _accState[admissionId] = data;
    // Строки «всего / выставлено / к оплате» живут выше кнопки и читают тот же
    // ответ — иначе кнопка знала бы про новые сутки, а цифры над ней нет.
    const rows = _accDueRepaint[admissionId];
    if (rows) { try { rows(); } catch (e) {} }
    if (paint) paint();
}

// Тестовая точка входа: консоль целиком без DOM не поднимается, а поведение
// кнопки проверить надо — от неё зависит, увидит ли медсестра строку сразу.
export const __test_accommodationBox = accommodationBox;
// Консоль койки целиком — для проверок, которым нужна настоящая связка колонок
// (см. __tests__/discount-field-typing.test.mjs).
export const __test_bedDetailModal = bedDetailModal;
export const __test_motherBlock = motherBlock;   // MOTHER_LINK_V1
export const __test_childBlock = childBlock;   // CHILD_LINK_V1

// ---------------------------------------------------------------------------
// ADMISSION_DATE_EDIT_V1 — строка «Поступил» с правкой.
// ---------------------------------------------------------------------------
// Обычная строка карточки, пока на неё не нажали: дату меняют редко, и поле
// ввода на видном месте только приглашает задеть его случайно. По щелчку
// появляется datetime-local и «ОК».
//
// Сервер принимает время БЕЗ зоны как местное (см. rpc/admission-date.js), а
// datetime-local именно такое и отдаёт — поэтому значение уходит как есть, без
// toISOString(), который сдвинул бы дату на часовой пояс.
function admittedRow(adm, onChanged) {
    const wrap = h('div', { style: { display: 'flex', justifyContent: 'space-between', gap: '12px', padding: '3px 0', fontSize: '12.5px', alignItems: 'center' } });
    const paint = () => {
        clear(wrap);
        wrap.appendChild(h('span', { class: 'muted' }, 'Поступил'));
        wrap.appendChild(h('button', {
            type: 'button', title: 'Изменить дату поступления',
            style: { border: '0', background: 'none', padding: '0', cursor: 'pointer', font: 'inherit', fontWeight: 600, textAlign: 'right', color: 'var(--ink-900)', textDecoration: 'underline dotted' },
            onclick: () => edit(),
        }, fmtDateTime(adm.admitted_at) + ' · ' + lengthOfStay(adm.admitted_at)));
    };
    const edit = () => {
        clear(wrap);
        // datetime-local хочет 'YYYY-MM-DDTHH:MM' в МЕСТНОМ времени; в базе UTC.
        const d = new Date(adm.admitted_at);
        const local = new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
        const inp = h('input', { type: 'datetime-local', value: local,
            style: { flex: 1, minWidth: 0, height: '30px', padding: '0 8px', border: '1px solid var(--ink-200)', borderRadius: '8px', fontFamily: 'inherit', fontSize: '12.5px' } });
        const ok = h('button', { class: 'btn btn-primary btn-sm', type: 'button' }, 'ОК');
        ok.addEventListener('click', async () => {
            ok.disabled = true;
            const { data, error } = await supabase.rpc('set_admission_date', { admission_id: adm.id, admitted_at: inp.value });
            if (error) { toast(error.message || 'Не удалось изменить дату.', 'fail'); ok.disabled = false; return; }
            adm.admitted_at = data.admission.admitted_at;
            toast('Дата поступления изменена.', 'ok');
            // Срок пребывания изменился — с ним койко-дни, расчёт проживания и
            // журнал движения. Перечитываем консоль целиком.
            if (onChanged) await onChanged(); else paint();
        });
        wrap.appendChild(h('span', { class: 'muted' }, 'Поступил'));
        wrap.appendChild(h('span', { class: 'row', style: { gap: '6px', flex: 1, justifyContent: 'flex-end' } }, inp, ok,
            h('button', { class: 'btn btn-sm', type: 'button', onclick: paint }, 'Отмена')));
    };
    paint();
    return wrap;
}
