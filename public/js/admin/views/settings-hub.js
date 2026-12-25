// Settings hub — SETTINGS_HUB_V2 — grouped card-grid config landing page that
// mirrors easymed's «Настройки» page 1:1. Group headings use easymed's exact
// Russian titles (Основное, Настройки услуг, Управление персоналом, Управление
// филиалами, Управление плательщиками, Кабинеты и этажи, Стационар, Направления,
// Зарплата врача — see public/js/admin/sections.js `group` fields + i18n-strings.js),
// with English one-line sub-descriptions per item, matching the surrounding
// English app chrome. Structure mirrors public/js/admin/views/services.js
// (mount / fetchAndPaint / DOM via h()) and its modal chrome.
//
// Two internal states, both driven by one module-level `state` object:
//   state.section === null            -> HUB (card grid of groups/items)
//   state.section === '<LOOKUP key>'  -> shared, config-driven lookup editor
//
// The lookup tables are admin-writable via /api/db (see
// server/db/schema-registry.js) — insert does NOT accept `active` (DB defaults
// it to 1); update may send it. The settings-match config tables
// (payer_policies / payment_providers / cashback_rules /
// referral_source_categories / referral_rewards / patient_discounts /
// api_tokens / doctor_rates) were added in migration 012.

import { supabase } from '../../supabase.js';
import { h, Icon, clear, toast, Tag, field, checkField } from '../ui.js';
import { getLang, tr } from '../i18n.js';
import { phoneInput } from '../phone-input.js?v=fin2';
import { NAV_MODULES } from '../permissions.js';   // ROLE_KEYS_V2 — one source of truth for grantable modules
import { importExportButtons } from './section-import-export.js?v=fin2';   // SETTINGS_IMPORT_EXPORT_V1
import { mergeSuggestions, normalizeFreeText } from './suggest-merge.js';   // REFERRAL_SOURCE_SPECIALTY_V1
import { readFolded, writeFolded, toggleFolded, isFolded } from './settings-fold.js';   // SETTINGS_FOLD_V1
import { versionLine } from '../app-version.js?v=fin2';   // APP_VERSION_V1 — «Версия X» наверху у администратора

let state = { section: null };   // null = hub; else one of LOOKUP_CONFIG's keys

const refs = { container: null, onNavigate: null };

export async function renderSettingsHub(container, { onNavigate } = {}) {
    refs.container  = container;
    refs.onNavigate = onNavigate;
    state = { section: null };
    hubQuery = '';
    await repaint();
}

async function repaint() {
    clear(refs.container);
    if (state.section === 'roles') await renderRolesEditor(refs.container);
    else if (state.section) await renderEditor(refs.container, state.section);
    else renderHub(refs.container);
}

function openSection(key) { state.section = key; repaint(); }
function backToHub()      { state.section = null; repaint(); }

const nav = (route) => () => { if (refs.onNavigate) refs.onNavigate(route); };
const goto = (url) => () => { window.location.href = url; };

// -----------------------------------------------------------------------------
// HUB — SETTINGS_HUB_V4. Grouped card grid mirroring easymed's «Настройки»:
// colored group-icon tiles + «N разделов», a search box and greyed «· Скоро»
// (soon) rows. Group order and labels match the easymed screenshot.
//
// Two things were broken here and are fixed in V4:
//   1. LAYOUT — the grid track was `minmax(640px, 1fr)`, so on a real clinic
//      monitor auto-fill only ever fitted ONE column: cards stretched the full
//      content width and every row became a thin band with its chevron marooned
//      on the far right. Now the layout lives in CSS (.set-* in admin-views.css)
//      on a 400px track, so it lands on 2–3 natural columns and degrades to one
//      only on narrow screens. Cards stretch to their row's tallest and groups
//      are ordered by section count, so each row's cards match in size.
//   2. LANGUAGE — labels/descriptions were a mix of Russian and English source
//      strings, and ui.js `h()` runs every text child through i18n `tr()`. Only
//      the strings that happened to exist in i18n-strings.js got translated, so
//      the card read «Список услуг / Laboratory & diagnostics / Товары и
//      препараты». Every label and description is now a Russian source string
//      with a full ru/en/uz entry in i18n-strings.js, so the whole page renders
//      in one language.
// -----------------------------------------------------------------------------
// SETTINGS_GROUPS_V5 — группы пересобраны по смыслу, а не по истории добавления:
//   · «Основное» было свалкой из семи пунктов: пациентские справочники лежали
//     рядом с реквизитами клиники и токенами API. Пациенты, их категории,
//     скидки и кэшбэк теперь своя группа «Пациенты».
//   · Кэшбэк и скидки — программы лояльности пациента, а не плательщики.
//   · «Ставки врачей» и «Вознаграждение за направления» — обе про то, сколько
//     клиника платит СВОИМ врачам; раньше одна жила одна в «Зарплате врача»,
//     другая — среди сотрудников.
//   · «Компании» (юрлица сети) и «Компания» (реквизиты на документах) стояли в
//     разных группах под почти одинаковым именем; юрлица переименованы.
//   · Описания сверены с таблицами: у отделов нет поля «руководитель», у
//     кабинетов — признака «приёмный/процедурный», а «Типы услуг» — это группы
//     услуг (Консультации, Диагностика, Лаборатория…), не категории.
// `key` — стабильный идентификатор для SETTINGS_FOLD_V1: заголовок переводится
// и может переименоваться, а свёрнутость должна пережить и то, и другое.
const GROUPS = [
    {
        key: 'general', title: 'Основное', icon: 'Folder', color: { bg: '#fdf3e1', fg: '#b07d1f' },
        items: [
            // COMPANY_SECTION_V1 — «Компания» было НЕКУДА открыть.
            //
            // Печатные формы, шапка приложения и window.CLINIC берут название,
            // логотип и контакты клиники из doc_settings (см. get_clinic_by_slug).
            // Редактор этой записи существовал (views/documents-settings.js,
            // маршрут 'documents-settings'), но на него никто не ссылался: плитка
            // «Документы» вела в дизайнер шаблонов ('documents'). А дизайнер, в
            // свою очередь, писал «данные берутся из раздела «Компания»» —
            // раздела, которого в меню не было.
            { label: 'Компания',     desc: 'Название, логотип, цвет и контакты клиники — во всех документах', icon: 'ID',  live: true, action: nav('documents-settings') },
            { label: 'Документы',    desc: 'Печатные шаблоны и настройки документов', icon: 'Doc', live: true, action: nav('documents') },
            // NAV_VISIBILITY_V1 — что клиника показывает в боковом меню. Не права:
            // права («кому можно») живут в «Сотрудники и доступ», здесь — «нужен ли
            // раздел клинике вообще». «Настройки» выключить нельзя ни отсюда, ни
            // запросом в обход формы — иначе выключивший их админ теряет дверь обратно.
            { label: 'Разделы меню', desc: 'Какие разделы видны в боковом меню клиники', icon: 'Menu', live: true, action: nav('nav-visibility') },
            { label: 'API',          desc: 'Токены интеграции для партнёров', icon: 'Settings', live: true, action: () => openSection('api_tokens') },
            // LICENSE_V1 — срок действия программы: код установки, ввод кода активации; у поставщика — выдача кодов.
            { label: 'Активация программы', desc: 'Код установки, срок действия и ввод кода активации', icon: 'Clock', live: true, action: nav('license') },
        ],
    },
    {
        key: 'patients', title: 'Пациенты', icon: 'ID', color: { bg: '#fdeee6', fg: '#b0582f' },
        items: [
            { label: 'Пациенты',            desc: 'Картотека пациентов · данные, контакты, номер карты', icon: 'ID',     live: true, action: nav('settings:patients') },   // PATIENTS_SECTION_V1 — easymed's section-CRUD register (route, NOT openSection: that's the hub's own lookup editor and has no patients config)
            { label: 'Категории пациентов', desc: 'Категории пациентов (VIP, обычные, …)',               icon: 'Layers', live: true, action: () => openSection('patient_categories') },
            { label: 'Скидки пациентов',    desc: 'Промокоды, подарочные карты и сертификаты',           icon: 'Coins',  live: true, action: () => openSection('patient_discounts') },
            { label: 'Кэшбэк',              desc: 'Правила кэшбэка для пациентов',                       icon: 'Coins',  live: true, action: () => openSection('cashback_rules') },
        ],
    },
    {
        key: 'services', title: 'Настройки услуг', icon: 'Flask', color: { bg: '#efeafb', fg: '#6b4fb0' },
        items: [
            { label: 'Список услуг',  desc: 'Все услуги клиники · цены и маршрутизация', icon: 'Receipt', live: true, action: nav('services') },
            // Таблица service_types — это ГРУППЫ услуг: Консультации, Диагностика,
            // Лаборатория, Процедуры, Хирургия… Под этим именем их знают ставки
            // врачей и источников («ставки по группам услуг»).
            { label: 'Группы услуг',  desc: 'Консультации, диагностика, лаборатория, процедуры, хирургия', icon: 'Layers', live: true, action: () => openSection('service_types') },
            { label: 'Консультации врачей', desc: 'Виды консультаций и их стоимость', icon: 'Stethoscope', live: true, action: () => openSection('consultation_types') },
            // LAB_SETTINGS_ROW_V1 — the lab panel editor belongs on this card, which
            // is where the production easymed.uz puts it. The route and the view
            // have existed all along; only the row was never carried across.
            { label: 'Лаборатория и диагностика', desc: 'Панели, показатели, референсные значения', icon: 'Flask', live: true, action: nav('lab-settings') },
            { label: 'Товары и препараты', desc: 'Склад · остатки, цены, точки заказа', icon: 'Pill', live: true, action: nav('inventory') },
        ],
    },
    {
        key: 'staff', title: 'Сотрудники и доступ', icon: 'ID', color: { bg: '#e4f3f1', fg: '#1f8a80' },
        items: [
            { label: 'Сотрудники', desc: 'Врачи, медсёстры, регистратура, администрация', icon: 'ID',       live: true, action: nav('employees') },
            { label: 'Роли',       desc: 'Роли доступа и разрешённые разделы меню',       icon: 'Settings', live: true, action: () => openSection('roles') },
            { label: 'Отделы',     desc: 'Клинические, диагностические и служебные отделения', icon: 'Building', live: true, action: () => openSection('departments') },
        ],
    },
    {
        key: 'pay', title: 'Оплата труда врачей', icon: 'Coins', color: { bg: '#fbeae9', fg: '#b0453b' },
        items: [
            // Отчёт по зарплате берёт ставку из ОБОИХ мест — отсюда и из карточки
            // сотрудника («Услуги и ставки»), — поэтому описание называет оба.
            { label: 'Ставки врачей', desc: 'Процент врача по услуге — вместе со ставками из карточки сотрудника', icon: 'Coins', live: true, action: () => openSection('doctor_rates') },
            // REFERRAL_REWARD_STAFF_V1 — стандарт вознаграждения ВНУТРЕННИМ врачам
            // за направление; действует там, где в карточке своя ставка не задана.
            { label: 'Вознаграждение за направления', desc: 'Стандартный % врачам клиники — по группам услуг', icon: 'Coins', live: true, action: () => openSection('referral_rewards') },
        ],
    },
    {
        key: 'payers', title: 'Плательщики и оплата', icon: 'Coins', color: { bg: '#e9ebfb', fg: '#4b52b0' },
        items: [
            { label: 'Компании-плательщики',       desc: 'Страховые, корпоративные и государственные плательщики', icon: 'Coins', live: true, action: () => openSection('payers') },
            { label: 'Страховые полисы',           desc: 'Программы покрытия и % покрытия по плательщикам', icon: 'Doc',   live: true, action: () => openSection('payer_policies') },
            { label: 'Провайдеры онлайн-платежей', desc: 'Payme, Click, Uzum — комиссии клиники', icon: 'Coins', live: true, action: () => openSection('payment_providers') },
            // FX_DESK_V1 — «Курс доллара» переехал в «Финансы» и в шапку кассы (fx-window.js).
        ],
    },
    // MEDREPS_V1 — группа «Направления» («Список источников», «Категории
    // источников») переехала в раздел «Медпредставители» вкладками: врачей-
    // источников заводят и закрепляют за представителями в одном месте.
    // Редактор тот же (renderLookupSection ниже), конфиги в LOOKUP_CONFIG
    // остались здесь.
    {
        key: 'branches', title: 'Филиалы', icon: 'Building', color: { bg: '#eaf1fb', fg: '#3b6fb0' },
        items: [
            // COMPANY_SECTION_LIVE_V1 — таблица companies: юрлица сети.
            { label: 'Юридические лица', desc: 'Юрлица сети: ИНН, лицензия, директор', icon: 'Building', live: true, action: () => openSection('companies') },
            { label: 'Список филиалов',  desc: 'Адреса, телефоны и часы работы филиалов', icon: 'Building', live: true, action: () => openSection('branches') },
        ],
    },
    {
        key: 'rooms', title: 'Кабинеты и этажи', icon: 'Grid', color: { bg: '#e8f6ed', fg: '#2e8b52' },
        items: [
            { label: 'Этажи',    desc: 'Этажи и уровни здания', icon: 'Layers', live: true, action: () => openSection('floors') },
            { label: 'Кабинеты', desc: 'Кабинеты клиники по этажам', icon: 'Grid', live: true, action: () => openSection('rooms') },
        ],
    },
    {
        key: 'inpatient', title: 'Стационар', icon: 'Bed', color: { bg: '#fbe8f0', fg: '#b0417a' },
        items: [
            { label: 'Палаты',  desc: 'Палаты, цена и режим оплаты пребывания', icon: 'Bed', live: true, action: () => openSection('wards') },
            { label: 'Кровати', desc: 'Койки по палатам', icon: 'Bed', live: true, action: () => openSection('beds') },
        ],
    },
    // COMMERCIAL_TOOLS_V1 — инструменты, которыми клиника РАБОТАЕТ С ПАЦИЕНТОМ
    // за пределами приёма: связь, рассылки, каналы привлечения.
    //
    // Telegram-бот переехал сюда из «Основного» по просьбе владельца. В
    // «Основном» он лежал рядом с реквизитами клиники и токенами API — то есть
    // среди того, что настраивают один раз при запуске. Бот — не реквизит: им
    // пользуются постоянно, и искать его в «Основном» никто не станет.
    //
    // Группа идёт последней намеренно: порядок карточек — это порядок GROUPS
    // (см. renderGrid, SETTINGS_LIST_V1), и «после стационара» означает здесь
    // ровно то, что написано.
    {
        key: 'commercial', title: 'Коммерческие инструменты', icon: 'Megaphone', color: { bg: '#eceef5', fg: '#4a5578' },
        items: [
            // TELEGRAM_BOT_V1 — токен бота и режимы выдачи документов пациентам.
            // Раздел админский: isRouteAllowed('telegram-settings') пускает только
            // полный доступ, остальные упрутся в отказ на самом экране.
            { label: 'Telegram-бот', desc: 'Пациент получает свои документы в Telegram по номеру телефона', icon: 'Bot', live: true, action: nav('telegram-settings') },
        ],
    },
];

let hubQuery = '';

// adminOnly — пункт, который сервер отдаёт только администратору (роль или
// дополнительная роль, как effectiveRoles на сервере). Остальным его не показываем:
// иначе они нажмут и получат отказ сервера на английском.
function isAdminUser() {
    const u = (typeof window !== 'undefined' && window.easymed && window.easymed.state && window.easymed.state.user) || null;
    if (!u) return false;
    return u.role === 'admin' || (Array.isArray(u.extra_roles) && u.extra_roles.includes('admin'));
}
const itemAllowed = (it) => !it.adminOnly || isAdminUser();

// «N разделов» — Russian needs 3 plural forms, so build the count outside tr()
// (which keys on whole source strings and cannot interpolate).
function sectionsLabel(n) {
    const lang = getLang();
    if (lang === 'en') return n + (n === 1 ? ' section' : ' sections');
    if (lang === 'uz') return n + ' boʻlim';   // ʻ (U+02BB), not a straight apostrophe
    const d10 = n % 10, d100 = n % 100;
    const word = (d10 === 1 && d100 !== 11) ? 'раздел'
        : (d10 >= 2 && d10 <= 4 && (d100 < 12 || d100 > 14)) ? 'раздела'
        : 'разделов';
    return n + ' ' + word;
}

function renderHub(container) {
    const searchInp = h('input', { type: 'search', class: 'set-search', placeholder: 'Поиск настроек…', value: hubQuery });
    const grid = h('div', { class: 'set-grid' });
    searchInp.addEventListener('input', () => { hubQuery = searchInp.value; renderGrid(grid); });

    container.appendChild(h('div', { class: 'fade-in' },
        h('div', { class: 'page-head' },
            h('div', null,
                h('h1', { class: 'page-title' }, 'Настройки'),
                h('p', { class: 'page-subtitle' }, 'Управление данными клиники — услуги, пользователи, плательщики, филиалы, направления и многое другое.'),
                // APP_VERSION_V1 — администратор видит, какая версия программы работает.
                isAdminUser() ? versionLine('p', { class: 'page-subtitle app-version', style: { marginTop: '4px', fontSize: '12px' } }) : null,
            ),
            h('div', { class: 'set-head-tools' }, foldAllButton(grid), searchInp),
        ),
        grid,
    ));
    renderGrid(grid);
}

function renderGrid(grid) {
    clear(grid);
    const q = hubQuery.trim().toLowerCase();
    // Search both the Russian source strings and what is actually on screen, so
    // typing "patients" finds Пациенты while the app is in English.
    const haystack = (it) => [it.label, it.desc, tr(it.label), tr(it.desc || '')].join(' ').toLowerCase();
    const match = (it) => !q || haystack(it).includes(q);
    // Cards in a grid row stretch to the tallest one, so order by section count
    // (desc) to keep each row's cards close in size — otherwise a 1-section card
    // lands beside a 5-section one and grows four empty rows of padding. Sort is
    // stable, so same-sized groups keep their declaration order (easymed's).
    //
    // SETTINGS_LIST_V1 — в списке (одна колонка) выравнивать нечего, поэтому
    // сортировки больше нет: группы идут в порядке GROUPS, «Основное» первым.
    const visible = GROUPS
        .map(group => ({ group, items: group.items.filter(itemAllowed).filter(match) }))
        .filter(x => x.items.length);
    // Кнопка «Свернуть/Развернуть всё» сверяется с состоянием при КАЖДОЙ
    // перерисовке: иначе, свернув группы по одной, видишь «Свернуть всё» над
    // уже свёрнутым списком.
    if (foldAllRefresh) foldAllRefresh();
    if (!visible.length) { grid.appendChild(h('div', { class: 'empty set-empty' }, 'Ничего не найдено.')); return; }
    for (const v of visible) grid.appendChild(buildGroupCard(v.group, v.items, () => renderGrid(grid)));
}

let foldAllRefresh = null;

// SETTINGS_FOLD_V1 — localStorage может бросить уже на обращении к свойству.
function foldStore() { try { return window.localStorage; } catch (_) { return null; } }

function buildGroupCard(group, items, repaint) {
    const c = group.color || { bg: 'var(--ink-50)', fg: 'var(--ink-600)' };
    const folded = isFolded(readFolded(foldStore()), group.key, hubQuery);
    // SETTINGS_FOLD_V1 — заголовок группы сворачивает её; состояние помнит
    // браузер сотрудника. Во время поиска группа с совпадением всегда раскрыта.
    const toggle = () => {
        writeFolded(foldStore(), toggleFolded(readFolded(foldStore()), group.key));
        repaint();
    };
    return h('div', { class: 'card set-card' + (folded ? ' is-folded' : '') },
        h('div', {
            class: 'set-card-head set-card-toggle',
            role: 'button', tabindex: '0',
            'aria-expanded': folded ? 'false' : 'true',
            onclick: toggle,
            onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); } },
        },
            h('span', { class: 'set-card-ico', style: { background: c.bg, color: c.fg } }, Icon(group.icon, { size: 17 })),
            h('div', { class: 'set-card-headtxt' },
                h('div', { class: 'set-card-title' }, group.title),
                // Counts what is on screen, so it stays honest while searching.
                h('div', { class: 'set-card-sub' }, sectionsLabel(items.length)),
            ),
            h('span', { class: 'set-card-fold' }, Icon('ChevronDown', { size: 16 })),
        ),
        folded ? null : h('div', { class: 'set-card-body' }, ...items.map(buildItemRow)),
    );
}

// SETTINGS_FOLD_V1 — «Свернуть всё / Развернуть всё»: подпись следует за
// состоянием — если раскрыта хоть одна группа, кнопка сворачивает.
function foldAllButton(grid) {
    const keys = GROUPS.map(g => g.key);
    const anyOpen = () => { const f = readFolded(foldStore()); return keys.some(k => !f.has(k)); };
    const btn = h('button', { class: 'btn btn-sm set-fold-all', type: 'button' });
    const label = () => { clear(btn); btn.appendChild(document.createTextNode(tr(anyOpen() ? 'Свернуть всё' : 'Развернуть всё'))); };
    btn.addEventListener('click', () => {
        writeFolded(foldStore(), anyOpen() ? new Set(keys) : new Set());
        renderGrid(grid);
    });
    foldAllRefresh = label;
    label();
    return btn;
}

function buildItemRow(item) {
    const chip = h('span', { class: 'set-row-ico' }, Icon(item.icon, { size: 15 }));
    const name = item.live
        ? item.label
        : h('span', null, item.label, h('span', { class: 'set-soon-tag' }, ' · Скоро'));
    // Both lines ellipsize, and at three columns there is less room to do it in —
    // so each carries its full text as a tooltip rather than being unreadable.
    const desc = item.live ? item.desc : 'Раздел скоро будет доступен';
    const text = h('div', { class: 'set-row-txt' },
        h('div', { class: 'set-row-name', title: item.label }, name),
        h('div', { class: 'set-row-desc', title: desc }, desc),
    );

    if (!item.live) return h('div', { class: 'set-row set-row-soon' }, chip, text);

    const row = h('div', {
        class: 'set-row set-row-link',
        role: 'button',
        tabindex: '0',
        onclick: item.action,
        onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); item.action(); } },
    },
        chip, text,
        h('span', { class: 'set-row-chev' }, Icon('ChevronRight', { size: 14 })));
    return row;
}

// -----------------------------------------------------------------------------
// LOOKUP EDITOR — shared, config-driven CRUD.
//   field types: text | number | select (static options) | fk (async options)
//     fk fields: { fkTable, fkLabel, fkActiveCol?='active', fkFilter?={col:val} }
//   column types: plain (row[key]) | embed (row[key][embedLabel||'name'])
//     embed cfg: cfg.embed = 'table(col)[, table2(col2)]'  (matches select())
// -----------------------------------------------------------------------------
const LOOKUP_CONFIG = {
    // ---- Основное / General ----------------------------------------------
    patient_categories: {
        table: 'patient_categories', title: 'Patient categories', icon: 'ID',
        columns: [{ key: 'name', label: 'Name' }, { key: 'tier', label: 'Tier' }],
        fields: [
            { key: 'name', label: 'Name', type: 'text', required: true },
            { key: 'tier', label: 'Tier', type: 'text' },
        ],
    },
    patient_discounts: {
        table: 'patient_discounts', title: 'Discounts & certificates', icon: 'Coins',
        columns: [{ key: 'name', label: 'Name' }, { key: 'kind', label: 'Kind' }, { key: 'percent', label: 'Percent %' }, { key: 'amount', label: 'Amount' }],
        fields: [
            { key: 'name', label: 'Name', type: 'text', required: true },
            { key: 'kind', label: 'Kind', type: 'select', options: [['promo', 'Промокод'], ['gift_card', 'Подарочная карта'], ['certificate', 'Сертификат']] },
            { key: 'percent', label: 'Percent off (%)', type: 'number' },
            { key: 'amount', label: 'Fixed amount (UZS)', type: 'number' },
        ],
    },
    api_tokens: {
        table: 'api_tokens', title: 'API tokens', icon: 'Settings',
        columns: [{ key: 'name', label: 'Name' }, { key: 'token', label: 'Token' }],
        fields: [
            { key: 'name', label: 'Token name / purpose', type: 'text', required: true },
            { key: 'token', label: 'Token value', type: 'text' },
        ],
    },

    // ---- Настройки услуг / Service settings -------------------------------
    service_types: {
        table: 'service_types', title: 'Service types', icon: 'Layers',
        columns: [{ key: 'name', label: 'Name' }, { key: 'code', label: 'Code' }, { key: 'billing_mode', label: 'Billing' }],
        fields: [
            { key: 'name', label: 'Name', type: 'text', required: true },
            { key: 'code', label: 'Code', type: 'text' },
            { key: 'billing_mode', label: 'Billing mode', type: 'select', options: [['one_time', 'Разовая'], ['continuable', 'Продлеваемая']] },
        ],
    },
    consultation_types: {
        table: 'consultation_types', title: 'Consultation types', icon: 'Flask',
        columns: [{ key: 'name', label: 'Name' }, { key: 'price', label: 'Price' }],
        fields: [
            { key: 'name', label: 'Name', type: 'text', required: true },
            { key: 'price', label: 'Price', type: 'number' },
        ],
    },

    // ---- Управление персоналом / Staff -----------------------------------
    departments: {
        table: 'departments', title: 'Departments', icon: 'Building',
        columns: [{ key: 'name', label: 'Name' }, { key: 'code', label: 'Code' }, { key: 'kind', label: 'Kind' }],
        fields: [
            { key: 'name', label: 'Name', type: 'text', required: true },
            { key: 'code', label: 'Code', type: 'text' },
            { key: 'kind', label: 'Kind', type: 'select', options: [['clinical', 'Клиническое'], ['laboratory', 'Лабораторное'], ['diagnostics', 'Диагностическое'], ['procedure', 'Процедурное'], ['inpatient', 'Стационарное'], ['administrative', 'Административное']] },
        ],
    },

    // ---- Управление филиалами / Branch management ------------------------
    branches: {
        table: 'branches', title: 'Branches', icon: 'Building',
        columns: [{ key: 'name', label: 'Name' }, { key: 'phone', label: 'Phone' }, { key: 'address', label: 'Address' }],
        fields: [
            { key: 'name', label: 'Name', type: 'text', required: true },
            { key: 'phone', label: 'Phone', type: 'phone' },
            { key: 'address', label: 'Address', type: 'text' },
        ],
    },

    // ---- Управление плательщиками / Payer management ---------------------
    payers: {
        table: 'payers', title: 'Payer companies', icon: 'Coins',
        columns: [{ key: 'name', label: 'Name' }, { key: 'kind', label: 'Kind' }],
        fields: [
            { key: 'name', label: 'Name', type: 'text', required: true },
            { key: 'kind', label: 'Kind', type: 'select', options: [['insurance', 'Страховая'], ['corporate', 'Корпоративный'], ['government', 'Государственный']] },
        ],
    },
    payer_policies: {
        table: 'payer_policies', title: 'Payer policies', icon: 'Doc', embed: 'payers(name)',
        columns: [{ key: 'name', label: 'Policy' }, { key: 'payers', label: 'Payer', embed: true }, { key: 'coverage_percent', label: 'Coverage %' }],
        fields: [
            { key: 'name', label: 'Policy name (e.g. Gold 2026)', type: 'text', required: true },
            { key: 'payer_id', label: 'Payer company', type: 'fk', fkTable: 'payers', fkLabel: 'name' },
            { key: 'coverage_percent', label: 'Coverage % (insurer pays)', type: 'number' },
        ],
    },
    payment_providers: {
        table: 'payment_providers', title: 'Online payment providers', icon: 'Coins',
        columns: [{ key: 'name', label: 'Provider' }, { key: 'fee_percent', label: 'Fee %' }],
        fields: [
            { key: 'name', label: 'Provider name (Payme, Click, Uzum…)', type: 'text', required: true },
            { key: 'fee_percent', label: 'Processing fee charged to the clinic (%)', type: 'number' },
        ],
    },
    cashback_rules: {
        table: 'cashback_rules', title: 'Cashback', icon: 'Coins',
        columns: [{ key: 'name', label: 'Rule' }, { key: 'percent', label: 'Cashback %' }],
        fields: [
            { key: 'name', label: 'Rule name (e.g. Self-pay 3%)', type: 'text', required: true },
            { key: 'percent', label: 'Cashback % (returned to patient)', type: 'number' },
        ],
    },

    // ---- Кабинеты и этажи / Rooms & floors -------------------------------
    floors: {
        table: 'floors', title: 'Floors', icon: 'Layers',
        columns: [{ key: 'name', label: 'Name' }, { key: 'level', label: 'Level' }],
        fields: [
            { key: 'name', label: 'Name', type: 'text', required: true },
            { key: 'level', label: 'Level', type: 'number' },
        ],
    },
    rooms: {
        table: 'rooms', title: 'Rooms', icon: 'Grid', embed: 'floors(name)',
        columns: [{ key: 'name', label: 'Name' }, { key: 'floors', label: 'Floor', embed: true }],
        fields: [
            { key: 'name', label: 'Name', type: 'text', required: true },
            { key: 'floor_id', label: 'Floor', type: 'fk', fkTable: 'floors', fkLabel: 'name' },
        ],
    },

    // ---- Стационар / Inpatient -------------------------------------------
    // SURGICAL_RATE_V1 — единый тариф хирургического проживания. Строка одна
    // (id=1), поэтому её только редактируют: «Добавить» здесь бессмысленно.
    inpatient_settings: {
        table: 'inpatient_settings', title: 'Тариф хирургии', icon: 'Bed', singleton: true,
        columns: [{ key: 'surgical_price_per_day', label: 'Хирургия · сутки' },
                  { key: 'surgical_price_per_hour', label: 'Хирургия · час' }],
        fields: [
            { key: 'surgical_price_per_day', label: 'Хирургическое проживание — цена за сутки (сум)', type: 'number' },
            { key: 'surgical_price_per_hour', label: 'Хирургическое проживание — цена за час (сум)', type: 'number' },
        ],
    },
    wards: {
        table: 'wards', title: 'Wards', icon: 'Bed', deletable: true,   // WARD_DELETE_V1
        columns: [{ key: 'name', label: 'Название' }, { key: 'type', label: 'Тип' }, { key: 'billing_mode', label: 'Начисление' }, { key: 'price_per_day', label: 'За койку/сутки' }, { key: 'price_whole_day', label: 'За палату/сутки' }],
        fields: [
            // WARD_DECIDES_V1 — всё, что задано здесь, действует на ВСЕ койки палаты:
            // ни тип, ни цену у койки отдельно больше не задают.
            { key: 'name', label: 'Название', type: 'text', required: true },
            { key: 'type', label: 'Тип палаты (у всех её коек)', type: 'select', options: [['general', 'Общая'], ['icu', 'Реанимация'], ['maternity', 'Родильная'], ['pediatrics', 'Детская'], ['surgery', 'Хирургическая'], ['oncology', 'Онкологическая'], ['isolation', 'Изолятор'], ['other', 'Прочая']] },
            { key: 'billing_mode', label: 'Как считать проживание', type: 'select', options: [['daily', 'Посуточно'], ['hourly', 'Почасово']] },
            { key: 'price_per_day', label: 'Цена за сутки (сум) — за одну койку', type: 'number' },
            { key: 'price_per_hour', label: 'Цена за час (сум) — за одну койку', type: 'number' },
            // WHOLE_WARD_V1 — отдельный тариф, когда пациент забирает палату себе
            // одному. Это НЕ цена койки × число коек: клиника назначает свою.
            { key: 'price_whole_day', label: 'Цена за сутки (сум) — за всю палату целиком', type: 'number' },
            { key: 'price_whole_hour', label: 'Цена за час (сум) — за всю палату целиком', type: 'number' },
        ],
    },
    beds: {
        // `status` is operational (managed on the Ward & beds board via the inpatient
        // RPCs), not config — so it is shown read-only in the list but not editable here.
        table: 'beds', title: 'Beds', icon: 'Bed', deletable: true, embed: 'wards(name)', orderBy: 'code',   // beds has no `name` column — order by `code`
        columns: [{ key: 'code', label: 'Код' }, { key: 'wards', label: 'Палата', embed: true }, { key: 'status', label: 'Статус' }],
        // WARD_DECIDES_V1 — у койки осталось два поля, и это не упрощение ради
        // краткости. Своя цена и свой тип у койки были «необязательными», но
        // форма показывала пустые поля, их заполняли — и койка начинала стоить
        // не то, что палата (на боевой базе: палата 304 по 400 000, её койки по
        // 360 000). Тип койки при этом был вторым словарём, которым никто не
        // пользовался: 68 коек из 69 стояли со значением по умолчанию.
        //
        // Теперь цену, режим начисления и тип задаёт палата — сразу для всех
        // своих коек. Завести десять коек стало десятью вводами кода.
        fields: [
            { key: 'code', label: 'Код', type: 'text', required: true },
            { key: 'ward_id', label: 'Палата — от неё цена и тип', type: 'fk', fkTable: 'wards', fkLabel: 'name' },
        ],
    },

    // ---- Направления / Referrals -----------------------------------------
    // REFERRAL_SOURCE_PERSON_V1 (mig 058) — a source is normally a PERSON the
    // clinic pays a commission to, so the card carries ФИО in three parts, how to
    // reach them, where they work, and the payout details. The `name` column is
    // still what every consumer displays (визит-мастер «Кто направил», отчёт
    // «Рефералы», подбор услуг) — beforeSave composes it from the ФИО parts, so
    // none of them had to change and non-person rows («Instagram») keep working.
    referral_sources: {
        table: 'referral_sources', title: 'Source list', icon: 'MapPin', deletable: true,   // REFERRAL_SOURCE_DELETE_V1
        // SETTINGS_IMPORT_EXPORT_V1 — «Шаблон / Импорт / Экспорт». Флаг, а не
        // умолчание: шаблон строится из описания раздела в sections.js, и у
        // разделов, которых там нет, кнопки отвечали бы «нет шаблона».
        importable: true,
        addTitle: 'Новый источник направления', editTitle: 'Источник направления',
        modalWidth: '820px', modalCols: '1fr 1fr',   // REFERRAL_SOURCE_OWN_REWARD_V1 — плюс таблица ставок
        // Показываем ВСЁ, что заведено на источнике. Тип оплаты и номер карты
        // жили только внутри карточки, а нужны они как раз списком: по ним
        // платят вознаграждение, и открывать ради этого каждую карточку —
        // ровно та работа, которую список должен снимать.
        columns: [
            // REFERRAL_SOURCE_CODE_V1 — код первым: по нему источник и ищут.
            { key: 'code', label: 'Код' },
            { key: 'name', label: 'ФИО' },
            { key: 'phone', label: 'Телефон' },
            { key: 'workplace', label: 'Место работы' },
            { key: 'district', label: 'Район' },
            { key: 'specialty', label: 'Специальность' },   // REFERRAL_SOURCE_SPECIALTY_V1
            { key: 'category', label: 'Категория' },
            { key: 'payment_type', label: 'Тип оплаты' },
            { key: 'card_number', label: 'Номер карты' },
        ],
        fields: [
            { key: 'last_name',   label: 'Фамилия', type: 'text' },
            { key: 'first_name',  label: 'Имя', type: 'text', required: true },
            { key: 'middle_name', label: 'Отчество', type: 'text' },
            { key: 'phone',       label: 'Телефон', type: 'phone' },
            { key: 'workplace',   label: 'Место работы', type: 'text' },
            { key: 'district',    label: 'Район', type: 'text' },
            // REFERRAL_SOURCE_SPECIALTY_V1 — специальность внешнего врача
            // («Невролог», «Кардиолог»). Свободный текст с подсказками сразу из
            // двух мест: специальности СВОИХ врачей и уже заведённых источников —
            // список наполняется сам, печатать можно и новое.
            { key: 'specialty',   label: 'Специальность', type: 'suggest',
              listSources: [
                  { table: 'users', label: 'specialty', filters: { role: 'doctor' } },
                  { table: 'referral_sources', label: 'specialty' },
              ] },
            { key: 'payment_type', label: 'Тип оплаты', type: 'select',
              options: [['cash', 'Наличные'], ['card', 'На карту'], ['transfer', 'Перечислением']] },
            { key: 'card_number', label: 'Номер карты', type: 'text' },
            // Свободный текст с подсказками из «Категорий источников»: визит-мастер
            // группирует источники ПО ЭТОЙ СТРОКЕ, и три написания одной категории
            // дали бы три отдельные группы.
            { key: 'category',    label: 'Категория', type: 'suggest',
              listTable: 'referral_source_categories', listLabel: 'name' },
            // REFERRAL_SOURCE_OWN_REWARD_V1 — договорённости с врачами разные.
            // По умолчанию галочка стоит и работает ставка категории; снятая —
            // открывает свои поля, и дальше платим по ним.
            //
            // Галочка названа положительно («по категории»), а не «своя ставка»:
            // так включённое состояние совпадает с обычным случаем, и снимать её
            // приходится только под настоящее исключение.
            { key: 'custom_reward', label: 'Вознаграждение по категории (общая ставка)',
              type: 'bool_inverted', default: true, fullRow: true,
              reveals: ['default_pct', 'group_rates'] },
            { key: 'default_pct', label: 'Свой процент — со всех услуг, кроме перечисленных ниже',
              type: 'number', nullable: true, fullRow: true },
            { key: 'group_rates', label: 'Свои ставки по группам услуг', type: 'group_pct', fullRow: true },
        ],
        // `name` — производная колонка: её не показываем, но она NOT NULL и
        // остаётся тем, что видят все остальные экраны.
        beforeSave(payload) {
            // REFERRAL_SOURCE_SPECIALTY_V1 — нормализация при записи, чтобы
            // «Кардиолог», « кардиолог » и «Кардиолог  » не стали тремя
            // подсказками у следующего оператора.
            if ('specialty' in payload) payload.specialty = normalizeFreeText(payload.specialty);
            const full = [payload.last_name, payload.first_name, payload.middle_name]
                .map(v => (v || '').trim()).filter(Boolean).join(' ');
            if (!full) return 'Укажите хотя бы имя источника.';
            payload.name = full;
        },
    },
    referral_source_categories: {
        table: 'referral_source_categories', title: 'Source categories', icon: 'Folder',
        // REFERRAL_RATES_UI_V1 — в узкой колонке таблица ставок съезжала в
        // столбик из обрезанных названий и полей на 96px.
        modalWidth: '760px',
        columns: [
            { key: 'name', label: 'Name' },
            { key: 'default_pct', label: 'Стандарт, %' },
        ],
        // REFERRAL_CATEGORY_RATES_V1 — стандарт вознаграждения задаётся ПРИ
        // СОЗДАНИИ типа источника: общий процент на все услуги и, при
        // необходимости, ставки по группам услуг, которые его перекрывают.
        // Отдельная таблица referral_rewards остаётся ручным исключением для
        // конкретного источника (режим «Вручную») и считается первой.
        fields: [
            { key: 'name', label: 'Category name', type: 'text', required: true },
            { key: 'default_pct', label: 'Стандартный процент — со всех услуг, кроме перечисленных ниже', type: 'number', nullable: true },
            { key: 'group_rates', label: 'Ставки по группам услуг', type: 'group_pct' },
        ],
    },
    // REFERRAL_DEFAULT_REWARD_V1 — правило со «Стандартом» задаёт процент,
    // который получает врач за направление, когда своей ставки на эту услугу в
    // его карточке нет. Стандарт может быть только один — второй не сохранится.
    referral_rewards: {
        table: 'referral_rewards', title: 'Вознаграждение врачам за направления', icon: 'Coins',
        modalWidth: '760px',   // REFERRAL_RATES_UI_V1 — та же таблица ставок
        columns: [{ key: 'name', label: 'Название' }, { key: 'percent', label: 'Вознаграждение, %' },
                  // enum_label, а не bool: у bool подписи «Active/Inactive», и
                  // обычное правило читалось бы как «неактивное».
                  { key: 'is_default', label: 'Стандарт',
                    type: 'enum_label', options: [[1, 'Стандарт', 'ok'], [0, '—', '']] }],
        fields: [
            { key: 'name', label: 'Название правила', type: 'text', required: true },
            { key: 'percent', label: 'Общий % от стоимости услуги (для групп, где ставка ниже не задана)', type: 'number' },
            // REFERRAL_REWARD_GROUPS_V1 — по строке на каждую группу услуг.
            // Клиника платит за направление в лабораторию и за направление на
            // операцию по-разному, и одна ставка на весь каталог — это либо
            // переплата за дорогое, либо копейки за дешёвое.
            { key: 'group_rates', label: 'Ставки по группам услуг', type: 'group_pct' },
            // default: false — новое правило стандартом НЕ становится само:
            // иначе первая же заведённая строка молча перебила бы прежний
            // стандарт (а точнее — не сохранилась бы из-за уникального индекса).
            { key: 'is_default', label: 'Стандарт по умолчанию — применяется ко всем врачам, где своя ставка на услугу не задана. Стандарт может быть только один.',
              type: 'bool', default: false },
        ],
    },

    // ---- Зарплата врача / Doctor salary ----------------------------------
    doctor_rates: {
        table: 'doctor_rates', title: 'Doctor rates', icon: 'Coins',
        embed: 'users(full_name), services(name)', orderBy: 'id',   // doctor_rates has no `name` column
        columns: [
            { key: 'users', label: 'Doctor', embed: true, embedLabel: 'full_name' },
            { key: 'services', label: 'Service', embed: true },
            { key: 'percent', label: 'Percent %' },
        ],
        fields: [
            { key: 'doctor_id', label: 'Doctor', type: 'fk', fkTable: 'users', fkLabel: 'full_name', fkActiveCol: 'is_active', fkFilter: { role: 'doctor' }, required: true },
            { key: 'service_id', label: 'Service', type: 'fk', fkTable: 'services', fkLabel: 'name', required: true },
            { key: 'percent', label: 'Doctor % of service price', type: 'number' },
        ],
    },
};

// Render a table cell, treating 0 as a real value (not "empty").
function fmtCell(v) {
    if (v === 0) return '0';
    return (v === null || v === undefined || v === '') ? '—' : String(v);
}

// ENUM_LABELS_V1 — a select's options as [storedValue, humanLabel] pairs.
// Older entries were bare strings used as BOTH, which is how «insurance» and
// «gift_card» ended up in front of a registrar. Bare strings still work (they
// become their own label) so a config can be migrated one list at a time.
function optionPairs(f) {
    return (f.options || []).map(o => (Array.isArray(o) ? o : [o, o]));
}

// The label for a stored enum value, for the LIST view — without this the table
// would keep printing the raw value while the editor showed the translated one.
function enumLabel(cfg, key, value) {
    const f = (cfg.fields || []).find(x => x.key === key && x.type === 'select');
    if (!f) return value;
    const hit = optionPairs(f).find(([val]) => val === value);
    return hit ? hit[1] : value;
}

// MEDREPS_V1 — тот же редактор справочника, но внутри чужой страницы: без
// кнопки «Назад в настройки» и без своего заголовка (их даёт страница-хозяин).
// Форма, проверки и сохранение — ровно те же, что в «Настройках».
export async function renderLookupSection(container, key) {
    await renderEditor(container, key, { embedded: true });
}

async function renderEditor(container, key, { embedded = false } = {}) {
    const cfg = LOOKUP_CONFIG[key];
    if (!cfg) { if (!embedded) backToHub(); return; }   // unknown section — safety net, never happens from the hub UI

    const tbody = h('tbody');
    const emptyEl = h('div', { class: 'empty', style: { display: 'none' } },
        `No ${cfg.title.toLowerCase()} yet — add the first one.`);

    const addBtn = h('button', { class: 'btn btn-primary btn-sm', type: 'button', onclick: () => openRowModal(null) },
        Icon('Plus', { size: 14 }), ' Add');

    // SETTINGS_IMPORT_EXPORT_V1 — те же три кнопки, что в «Услугах» и
    // «Сотрудниках»: шаблон, загрузка, выгрузка.
    //
    // Экспорт читает таблицу ЗАНОВО и постранично, а не отдаёт нарисованные
    // строки: список показывает первые 500, и выгрузка из него молча теряла бы
    // всё остальное — файл выглядел бы полным.
    const fetchAllRows = async () => {
        const PAGE = 500;
        const out = [];
        for (let from = 0; ; from += PAGE) {
            const { data, error } = await supabase.from(cfg.table).select('*')
                .order(cfg.orderBy || 'name').range(from, from + PAGE - 1);
            if (error) throw new Error(error.message || error);
            out.push(...(data || []));
            if (!data || data.length < PAGE) break;
        }
        return out;
    };
    const ioButtons = cfg.importable
        ? importExportButtons({
            sectionKey:   key,
            filenameStem: key,
            // Описание раздела берём ОТСЮДА, а не из sections.js: там под тем
            // же ключом лежит прошлая версия «Списка источников» с другими
            // полями (contact_person, commission_mode вместо ФИО, места работы
            // и района). Шаблон по ней выгружал бы колонки, которых на экране
            // нет, и терял те, что есть.
            def:          cfg,
            fetchRows:    fetchAllRows,
            onImported:   () => load(),
        })
        : [];

    container.appendChild(h('div', { class: 'fade-in' },
        embedded ? null : h('button', { class: 'btn btn-outline btn-sm', type: 'button', style: { marginBottom: '14px' }, onclick: backToHub },
            Icon('ChevronLeft', { size: 14 }), ' Back to settings'),
        embedded ? null : h('div', { class: 'page-head' },
            h('div', null, h('h1', { class: 'page-title' }, cfg.title)),
        ),
        h('div', { class: 'card' },
            h('div', { class: 'card-header' },
                h('h3', null, Icon(cfg.icon, { size: 16 }), ' ', cfg.title),
                h('span', { class: 'grow' }),
                ...ioButtons,
                addBtn,
            ),
            h('table', { class: 'tbl' },
                h('thead', null, h('tr', null,
                    ...cfg.columns.map(c => h('th', null, c.label)),
                    h('th', null, 'Active'),
                )),
                tbody,
            ),
            emptyEl,
        ),
    ));

    await load();

    async function load() {
        clear(tbody);
        tbody.appendChild(h('tr', null,
            h('td', { colspan: String(cfg.columns.length + 1), style: { textAlign: 'center', padding: '24px', color: 'var(--ink-500)', fontSize: '12.5px' } }, 'Loading…')));
        emptyEl.style.display = 'none';
        try {
            const cols = cfg.embed ? '*, ' + cfg.embed : '*';
            const { data, error } = await supabase.from(cfg.table).select(cols).order(cfg.orderBy || 'name').limit(500);
            if (error) { toast(`Failed to load ${cfg.title.toLowerCase()}: ` + (error.message || error), 'fail'); paintRows([]); return; }
            paintRows(data || []);
        } catch (e) {
            toast(`Failed to load ${cfg.title.toLowerCase()}: ` + (e && e.message || e), 'fail');
            paintRows([]);
        }
    }

    function paintRows(rows) {
        clear(tbody);
        if (!rows || rows.length === 0) { emptyEl.style.display = ''; return; }
        emptyEl.style.display = 'none';
        for (const row of rows) tbody.appendChild(rowEl(row));
    }

    function rowEl(row) {
        const inactive = !row.active;
        return h('tr', {
            class: 'row-click',
            style: { cursor: 'pointer', opacity: inactive ? '0.55' : '' },
            onclick: () => openRowModal(row),
        },
            ...cfg.columns.map(c => h('td', {
                // Колонок стало больше, и длинные значения («Poliklinika 16,
                // 3-этаж») перестают помещаться. Переносим их по словам, а не
                // растягиваем таблицу за край экрана и не режем текст: в
                // справочнике важно видеть значение целиком.
                style: { whiteSpace: 'normal', wordBreak: 'break-word', verticalAlign: 'top', minWidth: '90px' },
            },
                c.embed ? fmtCell(row[c.key] ? row[c.key][c.embedLabel || 'name'] : null)
                        : fmtCell(enumLabel(cfg, c.key, row[c.key])))),
            h('td', null, Tag(row.active ? 'Yes' : 'No', { kind: row.active ? 'ok' : '', dot: true })),
        );
    }

    // -------------------------------------------------------------------
    // ADD / EDIT MODAL — shared across all tables, built from cfg.fields.
    // -------------------------------------------------------------------
    function openRowModal(row) {
        const isEdit = !!row;
        const overlay = h('div', { class: 'modal' });
        const close = () => overlay.remove();
        overlay.appendChild(h('div', { class: 'modal-backdrop', onclick: close }));

        const controls = {};   // field key -> input/select element
        const fkFields = [];
        const revealFields = [];   // REFERRAL_SOURCE_OWN_REWARD_V1   // fk fields whose <select> options load async, after mount
        const suggestFields = [];   // SUGGEST_FIELD_V1 — datalists filled after mount
        const fieldEls = cfg.fields.map(f => {
            let control;
            if (f.type === 'select') {
                // ENUM_LABELS_V1 — options are [storedValue, humanLabel]. The
                // value that reaches the DB is unchanged; only what the user
                // reads is different, and h() runs the label through tr(), so
                // the same list serves ru / en / uz.
                control = h('select', null,
                    !f.required ? h('option', { value: '' }, '—') : null,
                    ...optionPairs(f).map(([val, label]) =>
                        h('option', { value: val, selected: !!(row && row[f.key] === val) }, label)));
            } else if (f.type === 'number') {
                control = h('input', { type: 'number', value: row && row[f.key] != null ? String(row[f.key]) : '' });
            } else if (f.type === 'bool') {
                // У этого раздела СВОЙ рендерер форм, и ветки для галочки в нём
                // не было — поле типа 'bool' молча падало в общий случай и
                // рисовалось текстовым полем. Именно так «Стандарт по умолчанию»
                // и вышел строкой ввода вместо чекбокса.
                control = h('input', { type: 'checkbox' });
                const cur = row ? row[f.key] : null;
                control.checked = cur == null ? (f.default === true) : !!cur;
            } else if (f.type === 'phone') {
                // PHONE_INPUT_V1 — country picker, Uzbekistan by default. Its
                // .value reads '' while only the dialling code is present, so
                // save() below treats an untouched field as empty.
                control = phoneInput(f.key, f.placeholder || '+998 90 000 00 40', { value: row ? row[f.key] : '' });
            } else if (f.type === 'fk') {
                // Options populated after mount by loadFkOptions() (see below) — starts
                // with just the "— none —" placeholder so the modal can render immediately.
                control = h('select', null, h('option', { value: '' }, '— none —'));
                fkFields.push(f);
            } else if (f.type === 'bool_inverted') {
                // REFERRAL_SOURCE_OWN_REWARD_V1 — галочка читается наоборот
                // колонке: в базе custom_reward = 1 значит «своя ставка», на
                // экране галочка значит «по категории». Хранить в базе
                // «use_category» было бы честнее, но колонка уже названа по
                // исключению, а переучивать на неё пользователя незачем.
                control = h('input', { type: 'checkbox',
                    checked: row ? !row[f.key] : (f.default !== false) });
                revealFields.push(f);
            } else if (f.type === 'group_pct') {
                // REFERRAL_CATEGORY_RATES_V1 / REFERRAL_FIXED_RATE_V1 — по строке
                // на каждую группу услуг (service_types). Пустое поле = группа
                // живёт по общему стандарту; заполненное — перекрывает его.
                // Каждая ставка — процент ИЛИ фиксированная сумма за единицу
                // (переключатель % / сум). save() собирает карту
                // { type_id: pct } (процент — числом, для совместимости) либо
                // { type_id: { k:'fix', v } } (фикс).
                let cur = {};
                const rawCur = row ? row[f.key] : null;
                if (rawCur && typeof rawCur === 'object') cur = rawCur;
                else if (typeof rawCur === 'string' && rawCur.trim()) { try { cur = JSON.parse(rawCur) || {}; } catch (e) { cur = {}; } }
                // Значение группы: число = процент; объект { k, v } = явный вид.
                const readEntry = (val) => (val && typeof val === 'object')
                    ? { k: val.k === 'fix' ? 'fix' : 'pct', v: val.v }
                    : { k: 'pct', v: val };
                // REFERRAL_RATES_UI_V1 — таблицей, а не столбиком полей.
                //
                // Шесть строк «название … [96px] [%]» без заголовков не говорили
                // ни что значит пустое поле, ни что вообще вводить: процент или
                // сумму. Даём рамку, шапку столбцов и одну поясняющую строку —
                // правило «пусто = стандарт сверху» здесь главное, без него
                // прочерк читается как «ставки нет вообще».
                const hint = h('div', { class: 'muted', style: { fontSize: '11.5px', lineHeight: '1.5', marginBottom: '7px' } },
                    'Пусто — действует стандартный процент сверху. Заполненная строка его перекрывает: ',
                    h('b', null, '%'), ' — доля от стоимости услуги, ',
                    h('b', null, 'сум'), ' — фиксированная сумма за услугу.');
                const table = h('div', { style: {
                    border: '1px solid var(--ink-100)', borderRadius: '10px', overflow: 'hidden',
                } });
                control = h('div', null, hint, table);
                table.appendChild(h('div', { class: 'muted' }, 'Загрузка групп услуг…'));
                (async () => {
                    try {
                        const { data } = await supabase.from('service_types').select('id, name').order('name').limit(200);
                        clear(table);
                        if (!data || !data.length) { table.appendChild(h('div', { class: 'muted', style: { padding: '12px 14px' } }, 'Групп услуг нет.')); return; }
                        const cellRow = (a, b, head) => h('div', {
                            style: {
                                display: 'flex', alignItems: 'center', gap: '10px', padding: head ? '7px 14px' : '6px 14px',
                                background: head ? 'var(--ink-25, #f6f8f9)' : 'var(--white, #fff)',
                                borderTop: head ? 'none' : '1px solid var(--ink-50, #f1f4f5)',
                                fontSize: head ? '10.5px' : '13px',
                                fontWeight: head ? 700 : 500,
                                textTransform: head ? 'uppercase' : 'none',
                                letterSpacing: head ? '.05em' : 'normal',
                                color: head ? 'var(--ink-500)' : 'var(--ink-900)',
                            },
                        }, a, b);
                        table.appendChild(cellRow(
                            h('span', { style: { flex: 1 } }, 'Группа услуг'),
                            h('span', { style: { flex: '0 0 190px', textAlign: 'right' } }, 'Ставка'), true));
                        for (const t of data) {
                            const entry = readEntry(cur[t.id]);
                            const kindSel = h('select', { 'data-gp-kind': t.id,
                                style: { flex: 'none', width: '76px', height: '34px', padding: '0 8px', borderRadius: '8px', border: '1px solid var(--ink-200)', fontFamily: 'inherit', fontSize: '13px' } },
                                h('option', { value: 'pct', selected: entry.k !== 'fix' }, '%'),
                                h('option', { value: 'fix', selected: entry.k === 'fix' }, 'сум'));
                            const amountInp = h('input', { type: 'number', min: '0', step: '0.1', 'data-gp-type': t.id,
                                value: entry.v != null && entry.v !== '' ? String(entry.v) : '', placeholder: 'по стандарту',
                                style: { width: '104px', height: '34px', textAlign: 'right', flex: 'none' } });
                            table.appendChild(cellRow(
                                h('span', { style: { flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' } }, t.name),
                                h('span', { style: { flex: '0 0 190px', display: 'flex', gap: '8px', justifyContent: 'flex-end' } },
                                    amountInp, kindSel), false));
                        }
                    } catch (e) {
                        clear(table);
                        // Молчащий catch прятал причину: ставок нет — и непонятно,
                        // это «групп не завели» или «запрос не прошёл».
                        table.appendChild(h('div', { class: 'muted', style: { padding: '12px 14px' } },
                            'Не удалось загрузить группы услуг: ' + (e && e.message || e)));
                        console.warn('[group_pct]', e && e.message);
                    }
                })();
            } else if (f.type === 'suggest') {
                // SUGGEST_FIELD_V1 — a plain TEXT column with a <datalist> of the
                // values already in use elsewhere (f.listTable/f.listLabel). Free
                // text still saves, so nothing that groups on the string breaks —
                // the list only stops the same category being spelled three ways.
                const listId = 'sg-' + f.key + '-' + Math.floor(performance.now());
                const dl = h('datalist', { id: listId });
                control = h('span', { style: { display: 'block' } },
                    h('input', { type: 'text', list: listId, value: row ? (row[f.key] || '') : '', style: { width: '100%' } }),
                    dl);
                // .value on the wrapper must read the input's — save() is generic.
                const inner = control.firstChild;
                Object.defineProperty(control, 'value', { get: () => inner.value, set: (v) => { inner.value = v; } });
                suggestFields.push({ f, dl });
            } else {
                control = h('input', { type: 'text', value: row ? (row[f.key] || '') : '' });
            }
            controls[f.key] = control;
            // Галочка — не поле ввода: в обычной обёртке .field её растягивает
            // правилом «.field input { width:100% }» до огромного синего квадрата
            // во всю строку. Для неё есть checkField (.field.checkbox): 18×18 и
            // подпись справа — так же, как выглядит «Активен» внизу формы.
            const isCheck = f.type === 'bool' || f.type === 'bool_inverted';
            const el = isCheck
                ? checkField(f.label, control)
                : field(f.label, control, { required: !!f.required });
            // REFERRAL_SOURCE_OWN_REWARD_V1 — таблица ставок в половине
            // двухколоночной формы нечитаема: разворачиваем на всю ширину.
            if (f.fullRow) el.style.gridColumn = '1 / -1';
            return el;
        });
        const activeChk = h('input', { type: 'checkbox', checked: row ? !!row.active : true });

        // REFERRAL_SOURCE_OWN_REWARD_V1 — поля своей ставки прячем, пока стоит
        // галочка «по категории». Показывать их всегда значило бы предлагать
        // заполнить то, что всё равно не применится: заполненный процент рядом
        // с включённой категорией читается как действующая ставка, хотя платят
        // по другой.
        for (const f of revealFields) {
            const chk = controls[f.key];
            const apply = () => {
                for (const key of f.reveals || []) {
                    const el = controls[key];
                    const box = el && el.closest ? el.closest('.field') : null;
                    if (box) box.style.display = chk.checked ? 'none' : '';
                }
            };
            chk.addEventListener('change', apply);
            apply();
        }

        // FK_OPTIONS_V2 — load each fk <select>'s options from its lookup table
        // (active rows only, alphabetical), then re-select the row's current value.
        // Supports a custom active column (f.fkActiveCol, e.g. users.is_active) and
        // an extra equality filter (f.fkFilter, e.g. { role: 'doctor' }).
        async function loadFkOptions(f) {
            const select = controls[f.key];
            try {
                let q = supabase.from(f.fkTable).select('id,' + f.fkLabel).eq(f.fkActiveCol || 'active', 1);
                if (f.fkFilter) for (const [col, val] of Object.entries(f.fkFilter)) q = q.eq(col, val);
                const { data, error } = await q.order(f.fkLabel);
                if (error) throw error;
                const current = row && row[f.key] != null ? Number(row[f.key]) : null;
                clear(select);
                select.appendChild(h('option', { value: '' }, '— none —'));
                for (const opt of (data || [])) {
                    select.appendChild(h('option', { value: String(opt.id), selected: current !== null && current === Number(opt.id) }, opt[f.fkLabel]));
                }
            } catch (e) {
                toast(`Failed to load ${f.label.toLowerCase()} options: ` + (e && e.message || e), 'fail');
            }
        }

        // SUGGEST_FIELD_V1 — fill a datalist with the distinct values already used
        // in f.listTable. Failure is silent: the field is free text either way.
        async function loadSuggestions({ f, dl }) {
            try {
                // REFERRAL_SOURCE_SPECIALTY_V1 — у поля может быть НЕСКОЛЬКО
                // источников подсказок (f.listSources); одиночный listTable
                // остаётся прежней короткой записью. Слияние и сортировка — в
                // mergeSuggestions: без пустых, дубликаты без учёта регистра.
                const sources = f.listSources || [{ table: f.listTable, label: f.listLabel }];
                const lists = [];
                for (const s of sources) {
                    let q = supabase.from(s.table).select(s.label).limit(300);
                    for (const [col, val] of Object.entries(s.filters || {})) q = q.eq(col, val);
                    const { data } = await q;
                    lists.push((data || []).map(r => r[s.label]));
                }
                for (const v of mergeSuggestions(lists)) dl.appendChild(h('option', { value: v }));
            } catch (e) { /* suggestions are a convenience, never a blocker */ }
        }

        const saveBtn = h('button', { class: 'btn btn-primary', type: 'button' }, isEdit ? 'Save' : 'Add');
        saveBtn.addEventListener('click', save);

        // WARD_DELETE_V1 — «Удалить» для справочников, которые заводят руками и
        // где поэтому заводят опечатки. Кнопка живёт СЛЕВА, отдельно от
        // «Сохранить»: это единственное необратимое действие в окне.
        //
        // Сервер удалит только НЕИСПОЛЬЗОВАННУЮ запись — на палату ссылаются
        // койки, госпитализации, переводы и строки проживания, и внешние ключи
        // не дадут стереть ту, где кто-то лежал. Такой отказ приходит с 409 и
        // человеческим текстом; мы предлагаем то, что и правда решает задачу, —
        // снять «Активен».
        const delBtn = (isEdit && cfg.deletable) ? h('button', {
            class: 'btn', type: 'button',
            style: { color: 'var(--crit-600, #dc2626)', borderColor: 'var(--crit-300, #fca5a5)', fontWeight: 700 },
            onclick: async () => {
                const label = (row && (row.name || row.code)) || 'запись';
                if (!confirm(`Удалить «${label}» насовсем?\n\nЕсли запись где-то используется, удаление не пройдёт — тогда снимите «Активен».`)) return;
                delBtn.disabled = true;
                const { error } = await supabase.from(cfg.table).delete().eq('id', row.id);
                if (!error) { toast('Удалено', 'ok'); close(); await load(); return; }
                delBtn.disabled = false;
                const used = /409|использ|foreign key|constraint/i.test(error.message || '');
                if (used && confirm((error.message || 'Удалить нельзя.') + '\n\nСнять отметку «Активен» сейчас?')) {
                    const { error: e2 } = await supabase.from(cfg.table).update({ active: 0 }).eq('id', row.id);
                    if (e2) { toast(e2.message || 'Не удалось изменить.', 'fail'); return; }
                    toast('Убрано из списков', 'ok'); close(); await load(); return;
                }
                if (!used) toast(error.message || 'Не удалось удалить.', 'fail');
            },
        }, 'Удалить') : null;

        async function save() {
            const payload = {};
            for (const f of cfg.fields) {
                if (f.type === 'number') {
                    // nullable: пустое поле = «не задано» (NULL), а не 0. Для
                    // стандарта категории разница принципиальна: 0% — явный
                    // ноль, NULL — стандарта нет и работает наследие «Общий».
                    const raw = String(controls[f.key].value ?? '').trim();
                    payload[f.key] = f.nullable && raw === '' ? null : (Number(raw) || 0);
                    continue;
                }
                if (f.type === 'bool') {
                    payload[f.key] = controls[f.key].checked ? 1 : 0;
                    continue;
                }
                if (f.type === 'bool_inverted') {
                    // Галочка «по категории» — это custom_reward = 0.
                    payload[f.key] = controls[f.key].checked ? 0 : 1;
                    continue;
                }
                if (f.type === 'group_pct') {
                    // REFERRAL_FIXED_RATE_V1 — вид ставки берём из парного
                    // select[data-gp-kind]. Процент пишем голым числом (старый
                    // формат, обратная совместимость), фикс — как { k:'fix', v }.
                    const kindBy = {};
                    for (const s of controls[f.key].querySelectorAll('select[data-gp-kind]')) kindBy[s.dataset.gpKind] = s.value;
                    const map = {};
                    for (const inp of controls[f.key].querySelectorAll('input[data-gp-type]')) {
                        const raw = String(inp.value ?? '').trim();
                        if (raw === '') continue;   // пусто = по общему стандарту
                        const v = Number(raw) || 0;
                        map[inp.dataset.gpType] = kindBy[inp.dataset.gpType] === 'fix' ? { k: 'fix', v } : v;
                    }
                    payload[f.key] = map;
                    continue;
                }
                if (f.type === 'fk') {
                    const raw = controls[f.key].value;
                    if (f.required && !raw) { toast(`Choose ${f.label.toLowerCase()}.`, 'fail'); return; }
                    payload[f.key] = raw ? Number(raw) : null;
                    continue;
                }
                const raw = controls[f.key].value;
                const v = typeof raw === 'string' ? raw.trim() : raw;
                if (f.required && !v) { toast(`Enter ${f.label.toLowerCase()}.`, 'fail'); return; }
                if (v) payload[f.key] = v;   // skip empties — omitted, never sent as ''
            }
            if (isEdit) payload.active = activeChk.checked ? 1 : 0;   // insert never accepts `active`

            // DERIVED_COLUMN_V1 — a config may compute columns the form does not
            // show (referral_sources.name from the three ФИО parts). Returning a
            // string aborts the save with that message.
            if (cfg.beforeSave) {
                const problem = cfg.beforeSave(payload, { isEdit, row });
                if (typeof problem === 'string') { toast(problem, 'fail'); return; }
            }

            saveBtn.disabled = true;
            const prevLabel = saveBtn.textContent;
            saveBtn.textContent = isEdit ? 'Saving…' : 'Adding…';
            try {
                const { error } = isEdit
                    ? await supabase.from(cfg.table).update(payload).eq('id', row.id).select().single()
                    : await supabase.from(cfg.table).insert(payload).select().single();
                if (error) throw error;
                toast('Saved', 'ok');
                close();
                await load();
            } catch (e) {
                toast((e && e.message) || 'Failed to save.', 'fail');
                saveBtn.disabled = false;
                saveBtn.textContent = prevLabel;
            }
        }

        // A config with many fields can ask for a wider, two-column body — a
        // nine-field form in the default 440px column is a scrollbar.
        overlay.appendChild(h('div', { class: 'modal-card modal-compact', style: { width: (cfg.modalWidth || '440px'), maxWidth: 'calc(100vw - 32px)' } },
            h('header', { class: 'modal-head' },
                h('h2', null, Icon(cfg.icon, { size: 16 }), ' ',
                    isEdit ? (cfg.editTitle || ('Edit ' + cfg.title)) : (cfg.addTitle || ('Add ' + cfg.title))),
                h('button', { class: 'modal-close', onclick: close }, '×')),
            h('div', { class: 'modal-body', style: cfg.modalCols ? { display: 'grid', gridTemplateColumns: cfg.modalCols, gap: '0 14px' } : null },
                ...fieldEls,
                isEdit ? checkField('Active', activeChk) : null,
            ),
            h('footer', { class: 'modal-foot' },
                h('button', { class: 'btn', type: 'button', onclick: close }, 'Cancel'),
                delBtn,
                h('span', { class: 'grow' }),
                saveBtn),
        ));
        document.body.appendChild(overlay);
        for (const f of fkFields) loadFkOptions(f);
        for (const s of suggestFields) loadSuggestions(s);
    }
}

// -----------------------------------------------------------------------------
// ROLES & PERMISSIONS — ROLES_EDITOR_V1. Per-role access matrix: for each of the
// fixed staff roles, tick which sidebar modules that role sees and at what level
// (View / Edit / Full). Stored one row per role in `role_permissions`
// (permissions = JSON { sections:[navId], levels:{navId:'viewer'|'editor'|'admin'} })
// and consumed verbatim by admin.js applyActorPermissions() +
// admin/permissions.js at login. Admin always has full access and is NOT editable
// here (can never be locked out). This gates the CLIENT UI (sidebar + edit/delete
// buttons); the server independently enforces DATA access by the base role
// (server/db/schema-registry.js), so this is an access layer on top of that.
// -----------------------------------------------------------------------------

// ROLE_KEYS_V2 — the matrix is built from permissions.js NAV_MODULES, the SAME
// list the sidebar gates read. It used to be a second hand-maintained copy, and
// it had drifted: it offered «Doctor's room» → wrote the key `doctor-room`,
// which nothing checks (the cabinet is gated on `consultation`), so a ticked box
// granted nothing. It also had no row for CRM, Процедуры or Регистрация, so
// those gates could never be opened for any role.
const ROLE_MODULES = NAV_MODULES;

// The editable staff roles (admin is always full access — handled separately).
const ROLE_LIST = [
    { key: 'registrar', label: 'Регистратор' },
    { key: 'doctor',    label: 'Врач' },
    { key: 'cashier',   label: 'Кассир' },
    { key: 'lab',       label: 'Лаборант' },
    { key: 'nurse',     label: 'Медсестра' },
    { key: 'inventory', label: 'Склад' },
    { key: 'callcenter', label: 'Колл-центр' },   // CALLCENTER_ROLE_V1
    { key: 'medrep',    label: 'Медпредставитель' },   // MEDREP_ROLE_V1
    { key: 'fund_manager', label: 'Менеджер по фондам' },   // FUND_CASES_V1
    { key: 'finance',   label: 'Финансист' },   // FIN_ROLE_V1
];
const ROLE_LEVELS = [['viewer', 'View'], ['editor', 'Edit'], ['admin', 'Full']];
const roleLabel = (key) => (ROLE_LIST.find(r => r.key === key) || { label: key }).label;

async function renderRolesEditor(container) {
    let selected = ROLE_LIST[0].key;
    const controls = {};   // moduleKey -> { chk, level }

    const roleBtns  = h('div', { class: 'segmented', style: { flexWrap: 'wrap' } });
    const matrixWrap = h('div');
    const saveBtn = h('button', { class: 'btn btn-primary btn-sm', type: 'button' }, 'Save role');
    saveBtn.addEventListener('click', save);

    container.appendChild(h('div', { class: 'fade-in' },
        h('button', { class: 'btn btn-outline btn-sm', type: 'button', style: { marginBottom: '14px' }, onclick: backToHub },
            Icon('ChevronLeft', { size: 14 }), ' Back to settings'),
        h('div', { class: 'page-head' },
            h('div', null,
                h('h1', { class: 'page-title' }, 'Roles & permissions'),
                h('p', { class: 'page-subtitle' }, 'Choose what each staff role sees in the app. Admin always has full access.'),
            ),
        ),
        h('div', { class: 'card', style: { marginBottom: '14px', padding: '11px 14px', display: 'flex', gap: '10px', alignItems: 'flex-start' } },
            h('span', { style: { color: 'var(--ink-400)', flex: '0 0 16px', marginTop: '1px' } }, Icon('Help', { size: 15 })),
            h('div', { class: 'muted', style: { fontSize: '12px', lineHeight: '1.5' } },
                'This controls the sidebar and edit/delete buttons each role sees. Data access is also enforced on the server by the base role — so this is a UI-access layer on top of that, not the only lock.',
                // FIN_ROLE_V1 — эти два экрана открывает роль, а не галочка ниже.
                h('div', { style: { marginTop: '4px' } }, 'Дашборд и «Финансы» видят только администратор и финансист — их здесь не выдают.')),
        ),
        h('div', { style: { marginBottom: '14px' } }, roleBtns),
        matrixWrap,
    ));

    for (const r of ROLE_LIST) {
        const b = h('button', { class: 'segmented-btn', type: 'button', onclick: () => selectRole(r.key) }, r.label);
        b.dataset.role = r.key;
        roleBtns.appendChild(b);
    }

    await selectRole(selected);

    function paintActive() {
        for (const b of roleBtns.children) b.classList.toggle('on', b.dataset.role === selected);
    }

    async function selectRole(key) {
        selected = key;
        paintActive();
        clear(matrixWrap);
        matrixWrap.appendChild(h('div', { class: 'empty' }, 'Loading…'));
        let perms = { sections: [], levels: {} };
        try {
            const { data, error } = await supabase.from('role_permissions').select('permissions').eq('role', key).maybeSingle();
            if (error) throw error;
            if (data && data.permissions) {
                let p = data.permissions;
                if (typeof p === 'string') p = JSON.parse(p);
                if (p && Array.isArray(p.sections)) perms = { sections: p.sections, levels: p.levels || {} };
            }
        } catch (e) {
            toast('Failed to load role: ' + (e && e.message || e), 'fail');
        }
        paintMatrix(perms);
    }

    function paintMatrix(perms) {
        clear(matrixWrap);
        for (const k of Object.keys(controls)) delete controls[k];
        const granted = new Set(perms.sections || []);

        const card = h('div', { class: 'card' },
            h('div', { class: 'card-header' },
                h('h3', null, Icon('Settings', { size: 16 }), ' ', roleLabel(selected) + ' — module access'),
                saveBtn,
            ),
        );
        for (const grp of ROLE_MODULES) {
            card.appendChild(h('div', { class: 'muted', style: { fontSize: '11px', textTransform: 'uppercase', letterSpacing: '.04em', padding: '12px 14px 2px' } }, grp.group));
            for (const it of grp.items) {
                const chk = h('input', { type: 'checkbox', checked: granted.has(it.key) });
                const lvl = h('select', null, ...ROLE_LEVELS.map(([v, l]) => h('option', { value: v, selected: (perms.levels && perms.levels[it.key] || 'editor') === v }, l)));
                lvl.disabled = !chk.checked;
                chk.addEventListener('change', () => { lvl.disabled = !chk.checked; });
                controls[it.key] = { chk, level: lvl };
                card.appendChild(h('div', { style: { display: 'flex', alignItems: 'center', gap: '12px', padding: '9px 14px', borderTop: '1px solid var(--ink-25)' } },
                    h('label', { style: { display: 'flex', alignItems: 'center', gap: '9px', flex: 1, minWidth: 0, cursor: 'pointer' } },
                        chk,
                        h('div', { style: { minWidth: 0 } },
                            h('div', { style: { fontSize: '13px', fontWeight: 600, color: 'var(--ink-900)' } }, it.label),
                            it.desc ? h('div', { class: 'muted', style: { fontSize: '11px' } }, it.desc) : null,
                        ),
                    ),
                    h('div', { style: { flex: '0 0 auto' } }, lvl),
                ));
            }
        }
        matrixWrap.appendChild(card);
    }

    async function save() {
        const sections = [];
        const levels = {};
        for (const [key, ctl] of Object.entries(controls)) {
            if (ctl.chk.checked) { sections.push(key); levels[key] = ctl.level.value; }
        }
        const permissions = JSON.stringify({ sections, levels });
        saveBtn.disabled = true;
        const prev = saveBtn.textContent;
        saveBtn.textContent = 'Saving…';
        try {
            const { error } = await supabase.from('role_permissions').update({ permissions }).eq('role', selected).select().single();
            if (error) throw error;
            toast('Saved ' + roleLabel(selected) + ' role — users see it on next sign-in', 'ok');
        } catch (e) {
            toast((e && e.message) || 'Failed to save.', 'fail');
        } finally {
            saveBtn.disabled = false;
            saveBtn.textContent = prev;
        }
    }
}
