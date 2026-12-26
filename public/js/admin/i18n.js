// Lightweight i18n for the admin app.
//
// Usage in views:
//   import { t, onLangChange } from '../i18n.js';
//   const title = t('myservices.title');           // returns the localized string
//   onLangChange(() => repaint());                 // re-render on switch
//
// Switcher (in admin.html topbar) calls setLang('ru' | 'en' | 'uz').
// The choice is persisted to localStorage so the next visit honours it.
// First-time visitors get auto-detected from navigator.language (handy in
// Tashkent where browsers commonly default to ru/uz).
//
// Missing keys fall back to the EN string, then to the `fallback` arg, then to
// the raw key — so partially translated views never blow up; they just show
// English alongside whatever has been translated.

import { STRINGS } from './i18n-strings.js?v=fin2';

const I18N = {
    en: {
        sidebar: {
            newPatient: 'New patient',
            publicSite: 'Public site',
            // COMMERCE_SECTION_V1 — Analytics стоит рядом с Insights не от
            // небрежности: в NAV секция называется 'Analytics', а словарь знал
            // только 'Insights', поэтому заголовок молча падал на запасной
            // вариант и светился в сайдбаре по-английски на русском языке.
            sections: { Clinical: 'Clinical', Operations: 'Operations', Commerce: 'Commerce', Analytics: 'Analytics', Insights: 'Insights', Soon: 'Soon' },
            nav: {
                patients:     'Patients',
                appointments: 'Reception',
                consultation: "Doctor's cabinet",
                labs:         'Laboratory',
                beds:         'Ward & beds',
                pharmacy:     'Pharmacy',
                cashier:      'Cashier',
                procurement:  'Procurement',
                marketing:    'Marketing',
                callcenter:   'Call center',
                dashboard:    'Dashboard',
                finance:      'Finance',   // FIN_ROLE_V1
                reports:      'Reports',
                settings:     'Settings',
                requests:     'Requests',
                procedures:   'Procedures',
                'docs-archive': 'Documents',
                'cashier-shifts': 'Cashier',
                pacs:         'Imaging · PACS',
                // EASYMED_REVIEW client-shell-7 — these four had no key and fell back to the NAV label.
                queue:        'Queue',
                crm:          'CRM · Requests',
                'telegram-chat': 'Patient chat',
                'cashier-head':  'Head cashier',
            },
            logout: 'Log out',
            viewAsRole: 'View as role',
            viewAs: 'View as',
            superAdmin: 'Super Admin (full access)',
        },
        branch: { label: 'Branch', all: 'All branches', selectAll: 'Select all', clear: 'Clear', none: 'No branch', nSelected: '{n} branches' },
        topbar: {
            search: 'Search patients, MRN, phone…',
            connected: 'Connected',
            connecting: 'Connecting…',
            notConnected: 'Not connected',
            bootFailed: 'Boot failed',
        },
        crumbs: {
            dashboard:    'Dashboard',
            patients:     'Patients',
            patient:      'Patient',
            clinical:     'Clinical',
            scheduling:   'Scheduling',
            myservices:   'My services',
            workspace:    'Patient workspace',
            registration: 'New patient registration',
            laboratory:   'Laboratory',
            beds:         'Ward & beds',
            operations:   'Operations',
            pharmacy:     'Pharmacy',
            cashier:      'Cashier',
            procurement:  'Procurement',
            marketing:    'Marketing',
            callcenter:   'Call center',
            insights:     'Insights',
            reports:      'Reports',
            settings:     'Settings',
            documents:    'Documents',
        },
        myservices: {
            tabs:     { appointments: 'My appointments', dashboard: 'My dashboard' },
            title:    'My appointments',
            subtitle: 'Services unlocked once the cashier accepts payment or records a debt. Start when the patient is with you, then mark complete.',
            view:     { list: 'List', grid: 'Grid' },
            stat:     { all: 'All', toStart: 'To start', inProgress: 'In progress', completed: 'Completed' },
            search:   'Search patient, MRN, phone, service…',
            showing:  'Showing',
            of:       'of',
            empty:    'No services to show. Items appear here once the cashier accepts payment or marks the invoice as debt.',
            col:      { patient: 'Patient', service: 'Service', staff: 'Doctor / staff', price: 'Price', accepted: 'Accepted', status: 'Status', action: 'Action' },
            action:   { start: 'Start service', complete: 'Complete service' },
            status:   { toStart: 'To start', inProgress: 'In progress', completed: 'Completed', done: 'Done' },
        },
        common: {
            cancel: 'Cancel', save: 'Save', edit: 'Edit', delete: 'Delete',
            confirm: 'Confirm', close: 'Close', add: 'Add', remove: 'Remove',
            view: 'View', open: 'Open',
        },
    },

    ru: {
        sidebar: {
            newPatient: 'Новый пациент',
            publicSite: 'Публичный сайт',
            sections: { Clinical: 'Клиника', Operations: 'Операции', Commerce: 'Коммерция', Analytics: 'Аналитика', Insights: 'Аналитика', Soon: 'Скоро' },
            nav: {
                patients:     'Пациенты',
                appointments: 'Регистратура',
                consultation: 'Кабинет врача',
                labs:         'Лаборатория',
                beds:         'Стационар и палаты',
                pharmacy:     'Аптека',
                cashier:      'Касса',
                procurement:  'Закупки',
                marketing:    'Маркетинг',
                callcenter:   'Колл-центр',
                dashboard:    'Дашборд',
                finance:      'Финансы',   // FIN_ROLE_V1
                reports:      'Отчёты',
                settings:     'Настройки',
                requests:     'Заявки',
                procedures:   'Процедуры',
                'docs-archive': 'Документы',
                'cashier-shifts': 'Касса',
                pacs:         'Снимки · PACS',
                queue:        'Очередь',   // EASYMED_REVIEW client-shell-7
                crm:          'CRM · Заявки',
                'telegram-chat': 'Чат с пациентами',
                'cashier-head':  'Старший кассир',
            },
            logout: 'Выйти',
            viewAsRole: 'Просмотр как роль',
            viewAs: 'Смотреть как',
            superAdmin: 'Super Admin (полный доступ)',
        },
        branch: { label: 'Филиал', all: 'Все филиалы', selectAll: 'Выбрать все', clear: 'Очистить', none: 'Нет филиала', nSelected: 'Филиалов: {n}' },
        topbar: {
            search: 'Поиск пациентов, MRN, телефон…',
            connected: 'Подключено',
            connecting: 'Подключение…',
            notConnected: 'Не подключено',
            bootFailed: 'Ошибка загрузки',
        },
        crumbs: {
            dashboard:    'Дашборд',
            patients:     'Пациенты',
            patient:      'Пациент',
            clinical:     'Клиника',
            scheduling:   'Расписание',
            myservices:   'Мои услуги',
            workspace:    'Рабочая область пациента',
            registration: 'Новая регистрация пациента',
            laboratory:   'Лаборатория',
            beds:         'Стационар и палаты',
            operations:   'Операции',
            pharmacy:     'Аптека',
            cashier:      'Касса',
            procurement:  'Закупки',
            marketing:    'Маркетинг',
            callcenter:   'Колл-центр',
            insights:     'Аналитика',
            reports:      'Отчёты',
            settings:     'Настройки',
            documents:    'Документы',
        },
        myservices: {
            tabs:     { appointments: 'Мои записи', dashboard: 'Моя панель' },
            title:    'Мои записи',
            subtitle: 'Услуги разблокируются, когда касса принимает оплату или фиксирует долг. Начните, когда пациент с вами, затем отметьте как выполнено.',
            view:     { list: 'Список', grid: 'Сетка' },
            stat:     { all: 'Все', toStart: 'К началу', inProgress: 'В работе', completed: 'Завершено' },
            search:   'Поиск: пациент, MRN, телефон, услуга…',
            showing:  'Показано',
            of:       'из',
            empty:    'Услуг для отображения нет. Записи появляются здесь, когда касса принимает оплату или помечает счёт как долг.',
            col:      { patient: 'Пациент', service: 'Услуга', staff: 'Врач / персонал', price: 'Цена', accepted: 'Принято', status: 'Статус', action: 'Действие' },
            action:   { start: 'Начать услугу', complete: 'Завершить услугу' },
            status:   { toStart: 'К началу', inProgress: 'В работе', completed: 'Завершено', done: 'Выполнено' },
        },
        common: {
            cancel: 'Отмена', save: 'Сохранить', edit: 'Изменить', delete: 'Удалить',
            confirm: 'Подтвердить', close: 'Закрыть', add: 'Добавить', remove: 'Удалить',
            view: 'Просмотр', open: 'Открыть',
        },
    },

    // UZ — falls back to EN for any key not yet translated. Filled in over time.
    uz: {
        sidebar: {
            newPatient: 'Yangi bemor',
            publicSite: 'Ommaviy sayt',
            sections: { Clinical: 'Klinika', Operations: 'Operatsiyalar', Commerce: 'Tijorat', Analytics: 'Tahlil', Insights: 'Tahlil', Soon: 'Tez orada' },
            nav: {
                patients:     'Bemorlar',
                appointments: 'Registratura',
                consultation: 'Shifokor kabineti',
                labs:         'Laboratoriya',
                beds:         'Statsionar va palatalar',
                pharmacy:     'Dorixona',
                cashier:      'Kassa',
                procurement:  'Xaridlar',
                marketing:    'Marketing',
                callcenter:   'Call-markaz',
                dashboard:    'Boshqaruv paneli',
                finance:      'Moliya',   // FIN_ROLE_V1
                reports:      'Hisobotlar',
                settings:     'Sozlamalar',
                requests:     'Arizalar',
                procedures:   'Muolajalar',
                'docs-archive': 'Hujjatlar',
                'cashier-shifts': 'Kassa',
                pacs:         'Tasvirlar · PACS',
                queue:        'Navbat',   // EASYMED_REVIEW client-shell-7
                crm:          'CRM · Arizalar',
                'telegram-chat': 'Bemorlar bilan chat',
                'cashier-head':  'Katta kassir',
            },
            logout: 'Chiqish',
            viewAsRole: 'Rol sifatida koʻrish',
            viewAs: 'Sifatida koʻrish',
            superAdmin: 'Super Admin (toʻliq huquq)',
        },
        branch: { label: 'Filial', all: 'Barcha filiallar', selectAll: 'Hammasini tanlash', clear: 'Tozalash', none: 'Filial yoʻq', nSelected: '{n} ta filial' },
        topbar: {
            search: 'Bemor, MRN, telefon qidirish…',
            connected: 'Ulangan',
            connecting: 'Ulanmoqda…',
            notConnected: 'Ulanmagan',
            bootFailed: 'Yuklash xatosi',
        },
        myservices: {
            tabs:     { appointments: 'Mening yozuvlarim', dashboard: 'Mening panelim' },
            title:    'Mening yozuvlarim',
            subtitle: 'Xizmatlar kassa toʻlovni qabul qilgach yoki qarz sifatida qayd etgach ochiladi. Bemor yoningizda boʻlganda boshlang, soʻng tugatilgan deb belgilang.',
            search:   'Bemor, MRN, telefon, xizmat qidirish…',
            showing:  'Koʻrsatilmoqda',
            of:       'dan',
            empty:    'Koʻrsatiladigan xizmatlar yoʻq. Kassa toʻlovni qabul qilgach yoki hisobni qarz deb belgilagach, yozuvlar shu yerda paydo boʻladi.',
            view:     { list: 'Roʻyxat', grid: 'Tarmoq' },
            stat:     { all: 'Hammasi', toStart: 'Boshlash kerak', inProgress: 'Jarayonda', completed: 'Tugatilgan' },
            col:      { patient: 'Bemor', service: 'Xizmat', staff: 'Shifokor / xodim', price: 'Narx', accepted: 'Qabul qilingan', status: 'Holat', action: 'Amal' },
            action:   { start: 'Xizmatni boshlash', complete: 'Xizmatni tugatish' },
            status:   { toStart: 'Boshlash kerak', inProgress: 'Jarayonda', completed: 'Tugatilgan', done: 'Bajarildi' },
        },
        crumbs: {
            dashboard: 'Boshqaruv paneli', patients: 'Bemorlar', patient: 'Bemor', clinical: 'Klinika',
            scheduling: 'Jadval', myservices: 'Mening xizmatlarim', workspace: 'Bemor ish maydoni',
            registration: 'Yangi bemorni roʻyxatga olish', laboratory: 'Laboratoriya', beds: 'Statsionar va palatalar',
            operations: 'Operatsiyalar', pharmacy: 'Dorixona', cashier: 'Kassa', procurement: 'Xaridlar',
            marketing: 'Marketing', callcenter: 'Call-markaz', insights: 'Tahlil', reports: 'Hisobotlar',
            settings: 'Sozlamalar', documents: 'Hujjatlar',
        },
        common: {
            cancel: 'Bekor qilish', save: 'Saqlash', edit: 'Tahrirlash', delete: 'Oʻchirish',
            confirm: 'Tasdiqlash', close: 'Yopish', add: 'Qoʻshish', remove: 'Olib tashlash',
            view: 'Koʻrish', open: 'Ochish',
        },
    },
};

const STORAGE_KEY = 'admin.lang';
const LISTENERS = new Set();
let currentLang = 'en';

function readStored() {
    try { return localStorage.getItem(STORAGE_KEY); } catch { return null; }
}
function writeStored(code) {
    try { localStorage.setItem(STORAGE_KEY, code); } catch {}
}
function detect() {
    const stored = readStored();
    if (stored && I18N[stored]) return stored;
    const langs = (navigator.languages && navigator.languages.length)
        ? navigator.languages : [navigator.language || 'en'];
    for (const raw of langs) {
        const code = String(raw || '').toLowerCase().slice(0, 2);
        if (I18N[code]) return code;
    }
    return 'en';
}

// Look up a dotted key in the current locale, falling back to EN and finally
// to the caller's default. Never throws.
export function t(key, fallback) {
    const path = String(key || '').split('.');
    const dig = (obj) => path.reduce((o, k) => (o == null ? o : o[k]), obj);
    let v = dig(I18N[currentLang]);
    if (v != null) return v;
    if (currentLang !== 'en') {
        v = dig(I18N.en);
        if (v != null) return v;
    }
    return fallback != null ? fallback : key;
}

export function tr(str) {
    if (str == null || str === '') return str;
    let e = STRINGS[str];
    if (e) return e[currentLang] || e.en || str;
    const key = String(str).trim();
    if (key !== str) {
        e = STRINGS[key];
        if (e) return (str.startsWith(' ') ? ' ' : '') + (e[currentLang] || e.en || key) + (str.endsWith(' ') ? ' ' : '');
    }
    return str;
}

// EASYMED_REVIEW client-i18n-4 — отказы сервера, в которые вставлено значение («Нет курса
// доллара на 24.12.2026 — …», «Статья «Аренда» уже есть.», «Сначала сверьте смену №5 — …»).
// Точного ключа у них нет: значение каждый раз своё. Здесь — тот же текст, что пишет
// сервер, со {слотами} на месте значений; перевод каждого — обычный ключ STRINGS.
// Список явный: подбор по всем ключам со слотами «съел» бы, например, «{n} сум» любую
// фразу, кончающуюся на «сум». Новый такой отказ сервера — сюда и в STRINGS.
export const SERVER_TEMPLATES = [
    // finance.js
    'Нет курса доллара на {d} — впишите его на вкладке «Курс доллара».',
    'Статья «{name}» уже есть.',
    'Статью «{name}» программа ставит сама — выберите другую.',
    'Статья «{name}» отключена.',
    'Курс обмена {x} — вне пределов: проверьте обе суммы.',
    // finance-shifts.js
    'Нет курса доллара на {d} — задайте его на вкладке «Курс доллара».',
    'Смена раньше даты начала учёта ({d}) — её не сверяют.',
    'Сначала сверьте смену №{n} — её деньги в том же ящике.',
    // payroll.js
    'Валюта оклада изменилась у: {names} — Премия и Удержание введены в старой валюте. Обнулите их и нажмите «Заполнить» снова.',
    // deposits.js
    'Вернуть можно только принятый депозит — этот в статусе «{s}».',
    'На балансе пациента только {n} — остальное уже ушло в оплату услуг. Вернуть больше остатка нельзя.',
    // payroll.js — «Выдать зарплату» (SALARY_DISPENSE_V1): отказ строки пакета начинается с
    // имени сотрудника, у неизвестного id — с номера строки; дальше — причина, сама отказ
    // сервера (переводится, как отказ). Имя ({person}) — как пришло.
    '«{person}»: {r}',
    'Строка {n}: {r}',
];
// SALARY_DISPENSE_V1 — слоты, чьё значение показывается как есть, даже если оно совпало с
// ключом словаря: имя человека — не надпись (сотрудник «Финансист» остаётся «Финансист»).
// person — «ФИО»: причина; names — имена в «Валюта оклада изменилась у: {names} …».
const VERBATIM_SLOTS = new Set(['person', 'names']);
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
let compiledTemplates = null;
function templates() {
    if (!compiledTemplates) {
        compiledTemplates = SERVER_TEMPLATES.map((t) => ({
            t,
            keys: (t.match(/\{\w+\}/g) || []).map((k) => k.slice(1, -1)),
            re: new RegExp('^' + t.split(/\{\w+\}/).map(escapeRe).join('([\\s\\S]+?)') + '$'),
        }));
    }
    return compiledTemplates;
}

// Текст отказа сервера на языке экрана: точный ключ (как tr), иначе шаблон из
// SERVER_TEMPLATES. Значение в слоте переводится, если оно само есть в словаре
// (системная статья «Инкассация» → «Cash Collection»), иначе остаётся как есть.
// SALARY_DISPENSE_V1 — значение слота переводится тем же serverText: причина в
// «ФИО»: причина бывает и отказом со значением внутри. Слоты VERBATIM_SLOTS — как есть.
// Значение короче текста (у шаблона есть знаки вне слотов — server-text.test.mjs); равное
// всему тексту — только tr(), чтобы разбор не ходил по кругу.
export function serverText(msg) {
    if (msg == null || msg === '') return msg;
    const s = String(msg);
    if (STRINGS[s] || STRINGS[s.trim()]) return tr(s);
    for (const { t, keys, re } of templates()) {
        const m = re.exec(s);
        if (!m) continue;
        const vars = Object.fromEntries(keys.map((k, i) => [k, m[i + 1]]));
        const inner = (v) => (v === s ? tr(v) : serverText(v));
        return tr(t).replace(/\{(\w+)\}/g, (all, k) => (!(k in vars) ? all : VERBATIM_SLOTS.has(k) ? vars[k] : inner(vars[k])));
    }
    return s;
}

// ADMISSION_FORMS_V1 — перевод на ЗАДАННЫЙ язык, а не на язык интерфейса.
// Печатный бланк клиники ведётся на одном языке (узбекском), на каком бы языке
// ни работал сотрудник за экраном.
export function trTo(str, lang) {
    if (str == null || str === '') return str;
    const e = STRINGS[str];
    return (e && (e[lang] || e.en)) || str;
}

export function getLang() { return currentLang; }

export function setLang(code) {
    if (!I18N[code]) code = 'en';
    if (currentLang === code) return;
    currentLang = code;
    writeStored(code);
    document.documentElement.lang = code;
    for (const fn of LISTENERS) { try { fn(code); } catch (e) { console.warn('[i18n] listener:', e); } }
    // Also fire a window-level event so non-module code can react.
    window.dispatchEvent(new CustomEvent('langchange', { detail: { lang: code } }));
}

export function onLangChange(fn) {
    LISTENERS.add(fn);
    return () => LISTENERS.delete(fn);
}

// init — pick a language at module load.
currentLang = detect();
document.documentElement.lang = currentLang;
