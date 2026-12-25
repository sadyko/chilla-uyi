// Easy-Med — admin shell (left sidebar, design-sample layout).
// BUILD_STAMP_V1 — visible in the browser tab so anyone can tell which bundle a
// workstation is actually running (diagnoses cache staleness at a glance).
try { document.title = (document.title || 'EasyMed Light') + ' · b2107a'; } catch (e) {}
// Sidebar nav (Clinical / Operations / Insights / Settings) with breadcrumbs.

import { supabase, pingSupabase } from './supabase.js';
import { SECTIONS } from './admin/sections.js?v=rolecmp1';
import { h, Icon, clear, initials, toast } from './admin/ui.js';   // toast: EASYMED_REVIEW client-shell-3 — «Пароль изменён.»
import { phoneInput } from './admin/phone-input.js?v=fin2';
import {
    isModuleAllowed, isRouteAllowed,
    setFullAccess, setEffectiveFromRole, setEffectiveFromRoles, currentRoleLabel,
    scopedProviderId,
    setPreviewRole,   // FIN_ROLE_V1 — «Дашборд»/«Финансы» в предпросмотре роли
} from './admin/permissions.js';
// NAV_VISIBILITY_V1 — разделы, выключенные клиникой (не права, а нужность).
import { loadNavVisibility, isNavHidden, setNavCatalog } from './admin/nav-visibility.js?v=navvis1';
import { renderNavVisibility } from './admin/views/nav-visibility-settings.js?v=navcols1';
import { renderLicense } from './admin/views/license.js?v=lic1';   // LICENSE_V1 — «Активация программы»
import { installLicenseGuard } from './admin/license-guard.js?v=lic1';   // LICENSE_V1 — заслон и полоса предупреждения
import { wireNavDrawer, applyStoredCollapse, isNarrowViewport } from './admin/nav-drawer.js?v=tabletnav1';   // TABLET_NAV_V1 — меню на планшете/телефоне
import {
    verifyLogin, actorFromUser,
    rehydrateUserFromSession, completeFirstLoginReset, signOutAndReload,
    changeOwnPassword,   // EASYMED_REVIEW client-shell-3 — «Сменить пароль»
} from './admin/auth.js?v=fin2';
import { t, tr, getLang, setLang, onLangChange } from './admin/i18n.js?v=fin2';   // TS_TAB_I18N_V1 — tr() for tab labels
import { versionLine, paintVersion } from './admin/app-version.js?v=fin2';   // APP_VERSION_V1 — «Версия X» в меню пользователя
import { initClinicContext, ensureClinicContext } from './admin/clinic-context.js?v=fin2';   // CLINIC_AFTER_LOGIN_V1
import { renderVerificationBanner } from './admin/verify-banner.js?v=vb2';   // MODEL_A_VERIFY_V1
import { renderSetupChecklist } from './admin/setup-checklist.js?v=nolicense1';     // ONBOARDING_CHECKLIST_V1
import { renderNotifications } from './admin/notifications.js?v=nolicense1';      // NOTIF_CENTER_V1
import { initBranchContext, onBranchChange } from './admin/branch-context.js?v=bc3';
import { renderBranchPicker } from './admin/branch-picker.js';
import { loadDocBrandingAsync } from './admin/views/doc-settings.js?v=fin2';   // DOC_SETTINGS_UNIFY_V1

import { renderDashboard }    from './admin/views/dashboard.js?v=dash4';
import { renderFinance }      from './admin/views/finance.js?v=fin2';   // FIN_ROLE_V1 — «Финансы»
import { renderPublicSite }   from './admin/views/public-site.js?v=pub6';   // PUBLIC_SITE_V1
import { renderPatients }     from './admin/views/patients.js?v=fin2';
import { renderVisits }       from './admin/views/visits.js?v=fin2';   // VISITS_V1 — money-free scheduling
import { renderServices }     from './admin/views/services.js?v=fin2';   // SERVICES_CATALOG_V1 — + routing type + Type/Doctor/Lab columns + radiology
import { renderRegistration } from './admin/views/registration.js?v=fin2';
import { renderRoomCalendar } from './admin/views/room-calendar.js?v=fin2';   // RESCAL_WIRE_V1 — «Календарь записи» (legacy Scheduling retired)
import { renderConsultation }     from './admin/views/consultation.js?v=fin2';
import { renderServiceWorkspace } from './admin/views/service-workspace.js?v=fin2';
import { renderPatientCard }  from './admin/views/patient-card.js?v=fin2';   // PATIENT_CARD_DESIGN_V2 + SVC_ROW_ACTIONS_V1 (?v must match service-workspace.js)
import { renderPlaceholder }  from './admin/views/placeholder.js';
import { renderSectionCrud }  from './admin/views/section-crud.js?v=fin2';
import { renderCashier, renderCashierHead } from './admin/views/cashier-desk.js?v=fin2';   // CASHIER_DESIGN_V2 + CASHIER_ROW_FIT_V1 — patient cell width, RU status, compact date
import { renderReport }       from './admin/views/report.js';
import { renderLaboratory }   from './admin/views/laboratory.js?v=fin2';   // LAB_GROUP_V1 — patient-grouped queue + combined worksheet
import { renderProcedures }   from './admin/views/procedures.js?v=fin2';
import { renderQueue }       from './admin/views/queue.js?v=fin2';   // QUEUE_BOARD_V1
import { renderFunds }        from './admin/views/funds.js?v=fin2';   // FUND_CASES_V1
import { renderMedreps }      from './admin/views/medreps.js?v=fin2';   // MEDREPS_V1
import { renderCrm }          from './admin/views/crm.js?v=fin2';   // CRM_V10 — поиск пациента: телефон (и короткая форма), дата рождения; CRM_SERVICE_FILTER_V1 — рейка категорий (тег поднят, иначе браузер оставит старую копию)
import { renderDocsArchive }  from './admin/views/docs-archive.js?v=fin2';   // CLINICAL_DOCS_ARCHIVE_V1 — restored after concurrent clobber
import { renderReports }      from './admin/views/reports.js?v=fin2';
import { renderReportsHub }   from './admin/views/reports-hub.js?v=fin2';   // REPORTS_HUB_RU_V1 — «Отчёты» card grid + full-screen report builder
import { renderWardBeds }     from './admin/views/ward-beds.js?v=fin2';   // INPATIENT_LOCAL_V1 — fresh local ward/bed board (legacy beds.js was cloud-coupled)
import { renderDoctorRoom }   from './admin/views/doctor-room.js?v=docroom1';   // DOCTOR_ROOM_V1 — Кабинет врача (consultation queue)
import { renderEmployees }    from './admin/views/employees.js?v=fin2';   // EMPLOYEE_EDITOR_V3 — per-service rate tables; v11 = RATE_LOAD_V2 (fixed rate survives reopen)
import { renderMarketing }    from './admin/views/marketing.js?v=btnright1';
import { renderCallCenter }   from './admin/views/callcenter.js?v=fin2';   // EASYMED_REVIEW crm-marketing-medreps-9 — демо-данные без настоящих на вид имён
import { renderDocuments }    from './admin/views/documents.js?v=fin2';
import { renderLabSettings } from './admin/views/lab-settings.js?v=lispick1';   // LAB_SETTINGS_V1
import { renderDiscountsSettings } from './admin/views/discounts-settings.js?v=fin2';   // PATIENT_DISCOUNTS_V1
import { renderApiSettings } from './admin/views/api-settings.js?v=api4';   // CLINIC_API_V1
import { renderDoctorPay } from './admin/views/doctor-pay.js?v=fin2';   // DOCTOR_PAY_BULK_V1
import { renderReferralSettings } from './admin/views/referral-settings.js?v=rr1';   // REFERRAL_REWARDS_V1
import { renderCashierSettings } from './admin/views/cashier-settings.js?v=shiftmode1';   // CASHIER_SHIFT_MODE_V1
import { renderTelegramSettings } from './admin/views/telegram-settings.js?v=fin2';   // TELEGRAM_BOT_V1
import { renderTelegramDeeplinks } from './admin/views/telegram-deeplinks.js?v=funnel2';   // TELEGRAM_DEEPLINK_V1
import { renderCommercialTools } from './admin/views/commercial-tools.js?v=fin2';   // COMMERCIAL_TOOLS_V1
import { renderTelegramChat } from './admin/views/telegram-chat.js?v=tgc7';   // TELEGRAM_CHAT_V1
import { renderConsultationTypes } from './admin/views/consultation-types.js?v=ct5';   // CONSULTATION_TYPES_RESTORE
import { renderPharmacy }    from './admin/views/pharmacy.js?v=ph2';   // PHARMACY_V1
import { renderRequestsInbox } from './admin/views/requests-inbox.js?v=btnright1';
import { renderPacs }         from './admin/views/pacs.js';
import { renderInventory }    from './admin/views/inventory.js?v=fin2';   // INVENTORY_UI_V1 — Suppliers/PO/Requisitions/Counts tabs live
import { renderSettingsHub }  from './admin/views/settings-hub.js?v=fin2';   // SETTINGS_HUB_V1 — Документы -> rich designer; Пациенты -> settings:patients route
import { renderPatientDocuments } from './admin/views/patient-documents.js?v=fin2';   // PATIENT_DOCUMENTS_V1
import { renderDocumentsSettings } from './admin/views/documents-settings.js?v=fin2';   // DOCUMENTS_SETTINGS_V1
import { renderWebsiteSettings } from './admin/views/website-settings.js?v=web1';   // WEBSITE_ADMIN_V1
import { renderWebsiteRequests } from './admin/views/website-requests.js?v=fin2';   // WEBSITE_ADMIN_V1
import { renderWebsiteReport } from './admin/views/website-report.js?v=fin2';   // WEBSITE_ADMIN_V1 (W3 Task 4)
import { renderSalesKpiReport } from './admin/views/sales-kpi-report.js?v=fin2';   // SALES_KPI_V1, SALES_KPI_I18N_V1

// ---------------------------------------------------------------------------
// Nav definition — mirrors design-sample/src/app.jsx exactly + Settings group
// ---------------------------------------------------------------------------
// NAV_ORDER_V2 — sidebar grouped/ordered to mirror easymed exactly:
// Clinical → Operations → Analytics (Procurement sits under Operations with the
// cashier desks; Dashboard/Reports/Settings form the Analytics block at the
// bottom). Visits are reached per-patient; the services catalog lives in Settings.
const NAV = [
    { section: 'Clinical' },
    { id: 'patients', label: 'Patients', icon: 'Patients' },
    { id: 'consultation', label: 'My services', icon: 'Stethoscope' },   // DOCTOR_WORKSPACE_V1 — easymed's provider queue (was the simplified doctor-room stand-in; that route still works, just unlisted)
    // QUEUE_BOARD_V1 — доска номеров по назначениям. Стоит сразу под кабинетом
    // врача: отвечает на вопрос «кто ко мне ещё стоит», а номера для неё
    // выдаёт issue_queue_numbers при заведении услуги.
    { id: 'queue',    label: 'Очередь', icon: 'Clock' },
    { id: 'labs',     label: 'Laboratory', icon: 'Flask' },   // LABS_UI_V1
    { id: 'procedures', label: 'Процедуры', icon: 'Pulse' },   // PROCEDURES_V1 — очередь процедур (медсестра)
    { id: 'beds',     label: 'Ward & beds', icon: 'Bed' },   // INPATIENT_LOCAL_V1 — Стационар и палаты
    { id: 'patient-documents', label: 'Documents', icon: 'Doc' },   // PATIENT_DOCUMENTS_V1
    { section: 'Operations' },
    // CRM_IN_OPERATIONS_V1 — «CRM · Заявки» переехал из «Клиники» в «Операции».
    //
    // В «Клинике» он стоял среди приёма — пациенты, кабинет врача, очередь,
    // лаборатория, — но заявка это ещё не пациент: ею занимается стойка, пока
    // человек только думает прийти. Рядом с «Чатом с пациентами» и кассой он
    // описывает один и тот же рабочий день одних и тех же людей.
    //
    // Первым в разделе, а не под чатом: заявка — начало воронки, а переписка
    // и деньги идут после.
    { id: 'crm',      label: 'CRM · Заявки', icon: 'Headset' },   // CRM_V1
    { id: 'funds', label: 'Фонды', icon: 'Folder' },   // FUND_CASES_V1
    // MEDREPS_V1 — представители и закреплённые за ними врачи-источники.
    { id: 'medreps', label: 'Реферирование', icon: 'User' },
    // TELEGRAM_CHAT_V1 — переписка с пациентами это работа стойки, а не приём:
    // её ведут регистратура и call-центр, поэтому раздел живёт в «Операциях».
    // TELEGRAM_CHAT_BADGE_V1 — непрочитанные пациентские сообщения — это работа,
    // которая ждёт: значок красный, как у остальных «требует действия».
    { id: 'telegram-chat', label: 'Чат с пациентами', icon: 'Msg', badgeKind: 'alert' },
    { id: 'cashier-shifts', label: 'Cashier', icon: 'Wallet' },   // CASHIER_LOCAL_V1 — Касса (module key 'cashier')
    { id: 'cashier-head', label: 'Head cashier', icon: 'Coins' },   // CASHIER_LOCAL_V1 — Старший кассир (key 'cashier-head')
    { id: 'inventory', label: 'Procurement', icon: 'Pill' },   // INVENTORY_UI_V1 — Закупки
    // COMMERCE_SECTION_V1 — внешние каналы клиники: сайт, заявки с него и
    // Telegram. Раньше сайт и заявки стояли в «Аналитике» — рядом с дашбордом
    // и отчётами, то есть среди того, что СМОТРЯТ. Но сайт и переписка — это
    // то, чем РАБОТАЮТ: их ведёт маркетолог, а не тот, кто читает выручку.
    // Своя секция отделяет одно от другого и даёт месту для Telegram-канала.
    { section: 'Commerce' },
    // COMMERCIAL_TOOLS_V1 — один пункт вместо трёх.
    //
    // Здесь стояли «Веб-сайт», «Заявки с сайта» и «Telegram-бот» отдельными
    // строками (WEBSITE_ADMIN_V1, TELEGRAM_BOT_V1). Три строки занимали место в
    // сайдбаре весь день ради раздела, куда заходят по поводу. Владелец
    // попросил свести их внутрь одного пункта.
    //
    // Маршруты всех трёх НАМЕРЕННО остались рабочими — как у 'sales-kpi-report'
    // и 'telegram-deeplinks': на них ведут плитки хаба, и сохранённые ссылки
    // должны открываться, а не отдавать «не найдено».
    //
    // Бейдж — РОЛЛ-АП: счётчик новых заявок висел на «Заявках с сайта», и, уехав
    // внутрь, перестал бы попадаться на глаза. Счётчик работы, которого никто
    // не видит, бесполезен; поэтому его показывает пункт-хаб.
    { id: 'commercial-tools', label: 'Коммерческие инструменты', icon: 'Megaphone', badgeKind: 'alert' },
    // TELEGRAM_DEEPLINK_IN_BOT_V1 — «Ссылки в бота» ПУНКТА МЕНЮ НЕ ИМЕЮТ: вход
    // плиткой внутри «Telegram-бот», рядом с остальным, что настраивают у бота.
    // Отдельная строка в «Коммерции» делала вид, что это ещё один раздел
    // наравне с сайтом, хотя это часть бота.
    //
    // Маршрут 'telegram-deeplinks' ниже НАМЕРЕННО оставлен рабочим — ровно как
    // у 'sales-kpi-report', убранного тем же способом: плитка ведёт по нему, и
    // по сохранённой ссылке страница должна открываться, а не отдавать «не
    // найдено» тому, кто её забукмарчил.
    { section: 'Analytics' },
    // FIN_ROLE_V1 — «Дашборд» и «Финансы» видят только администратор и финансист
    // (permissions.js hasFinRole), а не тот, кому раздел выдан в «Настройки → Роли».
    { id: 'dashboard', label: 'Dashboard', icon: 'Dashboard' },
    { id: 'finance', label: 'Финансы', icon: 'Trend' },   // FIN_ROLE_V1
    { id: 'reports-hub', label: 'Reports', icon: 'Chart' },   // REPORTS_HUB_V1
    // SALES_KPI_V1 — «KPI менеджеров»: свой пункт меню, но гейтится тем же
    // ключом, что и «Отчёты» ('reports-hub' — permissions.js аксессует
    // isModuleAllowed('sales-kpi-report') через алиас, как website-report.js
    // делит ключ 'website' с website-settings/website-requests).
    // SALES_KPI_IN_REPORTS_V1 — пункт меню убран: отчёт переехал в «Отчёты»
    // карточкой. Маршрут 'sales-kpi-report' ниже НАМЕРЕННО оставлен рабочим —
    // по сохранённой ссылке страница должна открываться, а не отдавать «не
    // найдено» тому, кто её забукмарчил.
    { id: 'settings', label: 'Settings', icon: 'Settings' },   // SETTINGS_HUB_V1
];

// Live nav badges — populated by loadNavCounts() from Supabase. Updated on
// boot + after every navigate() so they always reflect current DB state.
const navCounts = {
    patients:     null,    // total active patients
    requests:     null,    // pending Symptex requests (visits.status='requested')
    appointments: null,    // today's visits
    consultation: null,    // queued + in_progress visit_services (active work)
    'cashier-shifts': null,   // unpaid + partial invoices for this clinic (money to collect)
    pacs:         12,      // studies awaiting read — TODO: wire to a `studies` count once table exists
    'telegram-chat': null,   // TELEGRAM_CHAT_BADGE_V1 — входящие без read_at
    'website-requests': null,   // WEBSITE_ADMIN_V1 (W2 Task 7) — новые заявки с сайта
};

const CRUMBS = {
    dashboard:     ['Insights', 'Dashboard'],
    finance:       ['Insights', 'Финансы'],   // FIN_ROLE_V1
    patients:      ['Clinical', 'Patients'],
    'doctor-room': ['Clinical', "Doctor's room"],   // DOCTOR_ROOM_V1
    crm:           ['Operations', 'CRM · Заявки'],   // CRM_IN_OPERATIONS_V1
    funds:         ['Operations', 'Фонды'],   // FUND_CASES_V1
    medreps:       ['Operations', 'Реферирование'],   // MEDREPS_V1
    employees:     ['Настройки', 'Сотрудники'],   // EMPLOYEE_EDITOR_V1
    visits:        ['Clinical', 'Visits'],   // VISITS_V1
    services:      ['Clinical', 'Services'],   // SERVICES_CATALOG_V1
    requests:      ['Clinical', 'Заявки'],
    'patient-card':['Clinical', 'Patients', 'Patient'],
    appointments:  ['Clinical', 'Календарь записи'],
    consultation:       ['Clinical', 'My services'],
    'service-workspace':['Clinical', 'My services', 'Patient workspace'],
    registration:  ['Clinical', 'New patient registration'],
    queue:         ['Clinical', 'Очередь'],   // QUEUE_BOARD_V1
    labs:          ['Clinical', 'Laboratory'],
    inventory:     ['Clinical', 'Procurement'],   // INVENTORY_UI_V1 — PROCUREMENT_WORKSPACE_V1
    'patient-documents': ['Clinical', 'Documents'],   // PATIENT_DOCUMENTS_V1
    procedures:    ['Clinical', 'Procedures'],
    beds:          ['Clinical', 'Ward & beds'],
    pacs:          ['Clinical', 'Imaging · PACS'],
    pharmacy:      ['Operations', 'Pharmacy'],
    'cashier-shifts': ['Operations', 'Касса'],
    'cashier-head':   ['Operations', 'Старший кассир'],   // CASHIER_HEAD_NAV_V1
    marketing:     ['Operations', 'Marketing'],
    callcenter:    ['Operations', 'Call center'],
    reports:       ['Insights', 'Reports'],
    'reports-hub': ['Insights', 'Reports'],   // REPORTS_HUB_V1 — distinct route from legacy 'reports'
    settings:      ['Insights', 'Settings'],
    documents:     ['Insights', 'Settings', 'Documents'],
    'documents-settings': ['Insights', 'Settings', 'Documents'],   // DOCUMENTS_SETTINGS_V1 — new letterhead editor, distinct route from 'documents' above
    'discounts-settings': ['Insights', 'Settings', 'Скидки пациентов'],   // PATIENT_DISCOUNTS_V1
    'api-settings': ['Insights', 'Settings', 'API'],   // CLINIC_API_V1
    'telegram-settings': ['Commerce', 'Telegram-бот'],   // COMMERCE_SECTION_V1 — переехал из «Настроек» в свою секцию
    'telegram-deeplinks': ['Commerce', 'Ссылки в бота'],   // TELEGRAM_DEEPLINK_V1
    'commercial-tools': ['Commerce', 'Коммерческие инструменты'],   // COMMERCIAL_TOOLS_V1
    'telegram-chat': ['Insights', 'Чат с пациентами'],   // TELEGRAM_CHAT_V1
    'consultation-types': ['Insights', 'Settings', 'Консультации врачей'],   // CONSULTATION_TYPES_RESTORE
    'doctor-pay': ['Insights', 'Settings', 'Зарплата врачей'],   // DOCTOR_PAY_BULK_V1
    'website-settings': ['Commerce', 'Веб-сайт'],   // COMMERCE_SECTION_V1
    'nav-visibility': ['Insights', 'Settings', 'Разделы меню'],   // NAV_VISIBILITY_V1
    'license': ['Insights', 'Settings', 'Активация программы'],   // LICENSE_V1
    'website-requests': ['Commerce', 'Заявки с сайта'],   // COMMERCE_SECTION_V1
    'website-report': ['Настройки', 'Отчёт по сайту'],   // WEBSITE_ADMIN_V1 (W3 Task 4) — нет своего пункта меню, только кнопка с двух страниц выше
    'sales-kpi-report': ['Insights', 'KPI менеджеров'],   // SALES_KPI_V1
};

const PLACEHOLDERS = new Set([]);   // PHARMACY_V1 — pharmacy is now a real view

// ---------------------------------------------------------------------------
// State + DOM
// ---------------------------------------------------------------------------
const state = {
    view:    'dashboard',
    payload: null,
    user:    { full_name: 'Super Admin', role: 'admin', is_super_admin: true },
    // Browser-style multi-tab. Each entry mounts its own DOM node inside
    // #view-root; switching tabs toggles visibility — the view is never
    // re-rendered, so filters, scroll position, form input, computed
    // results all survive.
    //   { id, view, payload, label, root, scrollY }
    tabs:        [],
    activeTabId: null,
};
const viewRoot  = document.getElementById('view-root');
const tabStripEl = document.getElementById('ts-tabs-area');
const sidebarEl = document.getElementById('sidebar-body');

// SIDEBAR_COLLAPSE_V1 — restore the persisted collapsed state before first paint (no flash).
// TABLET_NAV_V1 — only on a wide screen: on a tablet/phone the menu is a
// slide-out drawer and must keep its labels (nav-drawer.js).
applyStoredCollapse(document.querySelector('.app'));
const crumbsEl  = document.getElementById('crumbs');
const statusEl  = document.getElementById('supabase-status');
const searchEl  = document.getElementById('topbar-search');

// ---------------------------------------------------------------------------
// Router
// ---------------------------------------------------------------------------
// First sidebar module the active role can reach — used as the landing page
// and the fallback when a route is denied (since Dashboard is now role-gated
// and may not be available).
function firstAllowedView() {
    // LANDING_VISITS_V1 — фиксированная стартовая страница: журнал «Визиты»
    // (для всех ролей с модулем «Пациенты»); иначе — первый доступный пункт меню.
    if (isRouteAllowed('visits')) return 'visits';
    for (const item of NAV) {
        if (item.section) continue;
        if (isModuleAllowed(item.id) && !isNavHidden(item.id)) return item.id;
    }
    return 'dashboard';   // unreachable in practice (super admin sees all)
}

function navigate(view, payload, opts = {}) {
    if (!view) return;
    if (view === 'procurement') view = 'inventory';   // PROCUREMENT_LISTS_V1 — старый адрес «Закупок», до любой работы с вкладками и историей
    const tabId = tabIdFor(view, payload);

    // Tab already open? Just switch to it — never re-render.
    const existing = state.tabs.find(t => t.id === tabId);
    if (existing) {
        // ONE_TAB_PER_SECTION_V1 — the shared patient-card tab re-renders in
        // place when a DIFFERENT patient is opened into it.
        if (view === 'patient-card' && (existing.payload?.id ?? null) !== (payload?.id ?? null)) {
            existing.payload = payload ?? null;
            existing.label   = initialTabLabel(view, payload);
            existing.scrollY = 0;
            clear(existing.root);
            switchToTab(tabId);
            paintTabStrip();
            renderViewInto(existing);
            if (!opts.skipHistory) pushHistory(view, payload);
            return;
        }
        switchToTab(tabId);
        if (!opts.skipHistory) pushHistory(view, payload);
        return;
    }

    // First navigation since boot — drop the "Loading…" placeholder.
    if (state.tabs.length === 0) clear(viewRoot);

    // New tab — mount a fresh root for it inside #view-root, render the
    // view into that root, append it to the strip.
    const tabRoot = document.createElement('div');
    tabRoot.className = 'view-tab-root';
    tabRoot.dataset.tabId = tabId;
    viewRoot.appendChild(tabRoot);

    const tab = {
        id:       tabId,
        view,
        payload:  payload ?? null,
        label:    initialTabLabel(view, payload),
        root:     tabRoot,
        scrollY:  0,
    };
    state.tabs.push(tab);

    // Save current tab's scroll before swapping.
    snapshotActiveScroll();

    state.activeTabId = tabId;
    state.view        = view;
    state.payload     = payload ?? null;

    if (!opts.skipHistory) pushHistory(view, payload);
    saveRoute(view);
    renderSidebar();
    renderCrumbs();
    paintTabStrip();
    showOnlyActiveTab();
    renderViewInto(tab);
    loadNavCounts();
}

function pushHistory(view, payload) {
    try {
        history.pushState({ view, payload: payload ?? null }, '', '#' + view);
    } catch {
        try { history.pushState({ view }, '', '#' + view); } catch {}
    }
}

// ---------------------------------------------------------------------------
// Tab identity, labels, switching, closing, reordering
// ---------------------------------------------------------------------------
function tabIdFor(view, payload) {
    // Detail views need a unique tab per record so a second patient
    // doesn't reuse the first patient's tab.
    // ONE_TAB_PER_SECTION_V1 — patient-card is a SINGLE reusable tab (owner
    // request: one tab per section); opening another patient re-renders it.
    if (view === 'service-workspace' && payload?.serviceId) return `service-workspace:${payload.serviceId}`;
    if (view === 'service-workspace' && payload?.visitId)   return `service-workspace:visit:${payload.visitId}`;
    if (view === 'consultation'      && payload?.visitId)   return `consultation:${payload.visitId}`;
    if (view.startsWith('settings:')) return view;
    if (view.startsWith('report:'))   return view;
    return view;
}

function initialTabLabel(view, payload) {
    // Use the last crumb as the label, or a hint if it's a record view.
    if (view === 'patient-card')      return payload?.label || 'Patient';
    if (view === 'service-workspace') return payload?.label || 'Workspace';
    if (view === 'consultation')      return payload?.label || 'Consultation';
    const cr = CRUMBS[view];
    if (cr && cr.length) return cr[cr.length - 1];
    if (view.startsWith('settings:')) {
        const key = view.slice('settings:'.length);
        return (SECTIONS?.[key]?.label) || key;
    }
    if (view.startsWith('report:')) {
        const key = view.slice('report:'.length);
        return 'Report · ' + ((SECTIONS?.[key]?.label) || key);
    }
    return view;
}

// EASYMED_REVIEW client-shell-7 — the tab keeps its raw label (so a language
// switch repaints it) and is translated when painted. «Report · <section>» is two
// dictionary entries, not one (initialTabLabel above), so it is translated in two halves.
function tabText(label) {
    const s = String(label ?? '');
    const report = 'Report · ';
    if (s.startsWith(report)) return tr('Report') + ' · ' + tr(s.slice(report.length));
    return tr(s);
}

// Called by views (or anyone) to update their tab's label once they
// know the real one (e.g. patient name fetched async).
window.easymedSetTabLabel = function setTabLabel(tabId, label) {
    const t = state.tabs.find(t => t.id === tabId);
    if (!t || !label) return;
    t.label = label;
    paintTabStrip();
};

function snapshotActiveScroll() {
    const cur = state.tabs.find(t => t.id === state.activeTabId);
    if (cur) cur.scrollY = window.scrollY || document.documentElement.scrollTop || 0;
}

function switchToTab(tabId) {
    if (state.activeTabId === tabId) return;
    snapshotActiveScroll();
    const tab = state.tabs.find(t => t.id === tabId);
    if (!tab) return;
    state.activeTabId = tabId;
    state.view        = tab.view;
    state.payload     = tab.payload;
    saveRoute(tab.view);
    renderSidebar();
    renderCrumbs();
    paintTabStrip();
    showOnlyActiveTab();
    requestAnimationFrame(() => window.scrollTo({ top: tab.scrollY || 0, behavior: 'instant' in window ? 'instant' : 'auto' }));
}

function closeTab(tabId) {
    const idx = state.tabs.findIndex(t => t.id === tabId);
    if (idx < 0) return;
    const wasActive = state.activeTabId === tabId;
    const tab       = state.tabs[idx];
    tab.root.remove();                 // free the DOM tree
    state.tabs.splice(idx, 1);

    if (state.tabs.length === 0) {
        // No tabs left — open the user's landing page (firstAllowedView).
        const fallback = firstAllowedView();
        state.activeTabId = null;
        navigate(fallback);
        return;
    }
    if (wasActive) {
        const neighbour = state.tabs[Math.min(idx, state.tabs.length - 1)];
        switchToTab(neighbour.id);
    } else {
        paintTabStrip();
    }
}

function showOnlyActiveTab() {
    for (const t of state.tabs) {
        t.root.style.display = (t.id === state.activeTabId) ? '' : 'none';
    }
}

function reorderTab(fromId, toId) {
    if (fromId === toId) return;
    const fromIdx = state.tabs.findIndex(t => t.id === fromId);
    const toIdx   = state.tabs.findIndex(t => t.id === toId);
    if (fromIdx < 0 || toIdx < 0) return;
    const [moved] = state.tabs.splice(fromIdx, 1);
    state.tabs.splice(toIdx, 0, moved);
    // Re-append the DOM in the new order so display lines up with strip
    for (const t of state.tabs) viewRoot.appendChild(t.root);
    paintTabStrip();
}

// ---------------------------------------------------------------------------
// Tab strip painter — runs whenever tabs are added/closed/reordered/relabelled
// ---------------------------------------------------------------------------
function paintTabStrip() {
    if (!tabStripEl) return;
    tabStripEl.innerHTML = state.tabs.map(t => `
        <div class="ts-tab ${t.id === state.activeTabId ? 'active' : ''}"
             data-tab-id="${escapeAttr(t.id)}"
             draggable="true"
             title="${escapeAttr(tabText(t.label))}">
            <span class="ts-tab-label">${escapeAttr(tabText(t.label))}</span>
            <button class="ts-tab-close" data-close-id="${escapeAttr(t.id)}" title="Close" aria-label="Close">×</button>
        </div>
    `).join('');

    // Click → switch
    tabStripEl.querySelectorAll('.ts-tab').forEach(el => {
        el.addEventListener('click', (e) => {
            if (e.target.closest('.ts-tab-close')) return;
            switchToTab(el.dataset.tabId);
        });
        el.addEventListener('mousedown', (e) => {
            if (e.button === 1) { e.preventDefault(); closeTab(el.dataset.tabId); }
        });
        el.addEventListener('dragstart', (e) => {
            el.classList.add('dragging');
            e.dataTransfer.effectAllowed = 'move';
            e.dataTransfer.setData('text/plain', el.dataset.tabId);
        });
        el.addEventListener('dragend', () => el.classList.remove('dragging'));
        el.addEventListener('dragover', (e) => { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; el.classList.add('drag-over'); });
        el.addEventListener('dragleave', () => el.classList.remove('drag-over'));
        el.addEventListener('drop', (e) => {
            e.preventDefault();
            el.classList.remove('drag-over');
            const fromId = e.dataTransfer.getData('text/plain');
            reorderTab(fromId, el.dataset.tabId);
        });
    });
    tabStripEl.querySelectorAll('.ts-tab-close').forEach(b => {
        b.addEventListener('click', (e) => {
            e.stopPropagation();
            closeTab(b.dataset.closeId);
        });
    });

    // Make sure the active tab is in view (auto-scroll horizontally).
    const active = tabStripEl.querySelector('.ts-tab.active');
    if (active) active.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}
function escapeAttr(s) { return String(s ?? '').replace(/[&<>"']/g, c => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); }

// ---------------------------------------------------------------------------
// Tab strip styles — injected once on boot. Keeps the change contained to
// admin.js; no need to touch admin.css.
// ---------------------------------------------------------------------------
(function injectTabStyles() {
    if (document.getElementById('ts-tab-styles')) return;
    const s = document.createElement('style');
    s.id = 'ts-tab-styles';
    s.textContent = `
:root {
    --ts-brand:       #355c7d;
    --ts-brand-soft:  #e6f5f3;
    --ts-brand-tint:  rgba(53, 92, 125, 0.08);
    --ts-brand-glow:  rgba(53, 92, 125, 0.20);
    --ts-strip-bg:    linear-gradient(180deg, #eaf2f1 0%, #dfeaea 100%);
    --ts-strip-line:  rgba(53, 92, 125, 0.18);
    --ts-ink:         #0b1d28;
    --ts-ink-muted:   #5b6c75;
}

/* ---------- strip (now the only top bar — replaces the old topbar) ---------- */
.tab-strip {
    display: flex; align-items: stretch; gap: 0;
    padding: 0;
    background: var(--ts-strip-bg);
    border-bottom: 1px solid var(--ts-strip-line);
    position: sticky; top: 0; z-index: 30;
    min-height: 48px;
    box-shadow: inset 0 -1px 0 rgba(255,255,255,0.4);
}
.ts-tabs-area {
    display: flex; align-items: flex-end; gap: 4px;
    padding: 8px 12px 0 18px;
    flex: 1; min-width: 0;
    overflow-x: auto;
    /* Hide the scrollbar — wheel/swipe still scroll, just no visual bar */
    scrollbar-width: none; -ms-overflow-style: none;
}
.ts-tabs-area::-webkit-scrollbar { display: none; width: 0; height: 0; }
.ts-tabs-area:empty::after { content: ''; height: 0; }

/* ---------- right-side controls (search · language · status) ---------- */
.ts-controls {
    display: flex; align-items: center; gap: 12px;
    padding: 0 18px 0 14px;
    flex-shrink: 0;
    border-left: 1px solid rgba(53,92,125,0.10);
    background: linear-gradient(180deg, rgba(255,255,255,0.35), rgba(255,255,255,0.0));
}
/* Search box: keep the magnifying-glass on the left (provided by the
   existing .topbar-search::before in admin.css) but make room for it
   inside the input so the placeholder text starts AFTER the icon. */
.ts-controls .topbar-search { position: relative; display: inline-flex; align-items: center; }
.ts-controls .topbar-search input {
    width: 260px; max-width: 32vw;
    padding: 7px 12px 7px 34px;     /* 34px on the left so text starts after the 🔍 */
    background: rgba(255,255,255,0.85);
    border: 1px solid rgba(53,92,125,0.20);
    border-radius: 8px;
    font-size: 12.5px; color: var(--ts-ink);
    outline: none;
    transition: border-color .15s, box-shadow .15s, background .15s;
}
.ts-controls .topbar-search input::placeholder { color: rgba(91,108,117,0.7); }
.ts-controls .topbar-search input:focus {
    border-color: var(--ts-brand);
    box-shadow: 0 0 0 3px var(--ts-brand-tint);
    background: white;
}
.ts-controls .topbar-lang {
    display: inline-flex; gap: 2px;
    padding: 2px;
    background: rgba(255,255,255,0.55);
    border: 1px solid rgba(53,92,125,0.18);
    border-radius: 8px;
}
.ts-controls .topbar-lang button {
    border: none; background: transparent;
    padding: 4px 10px;
    font-family: inherit; font-size: 11.5px; font-weight: 700; letter-spacing: 0.02em;
    color: var(--ts-ink-muted);
    border-radius: 6px;
    cursor: pointer;
    transition: background .12s, color .12s;
}
.ts-controls .topbar-lang button:hover { color: var(--ts-ink); }
.ts-controls .topbar-lang button.on {
    background: var(--ts-brand); color: white;
    box-shadow: 0 1px 4px var(--ts-brand-glow);
}
.ts-controls #supabase-status {
    font-size: 11.5px; font-weight: 600; color: var(--ts-ink-muted);
    display: inline-flex; align-items: center; gap: 6px;
    white-space: nowrap;
}
.ts-controls #supabase-status .dot {
    width: 8px; height: 8px; border-radius: 50%;
    background: #1fb574;
    box-shadow: 0 0 6px rgba(31,181,116,0.55);
    transition: background .2s, box-shadow .2s;
    display: inline-block;
}
.ts-controls #supabase-status.is-off .dot {
    background: var(--ts-ink-muted);
    box-shadow: 0 0 4px rgba(91,108,117,0.35);
}

/* ---------- inactive tab ---------- */
.ts-tab {
    display: inline-flex; align-items: center; gap: 8px;
    padding: 9px 10px 9px 16px;
    background: rgba(255, 255, 255, 0.55);
    color: var(--ts-ink-muted);
    border: 1px solid transparent;
    border-bottom: none;
    border-radius: 10px 10px 0 0;
    font-size: 13px; font-weight: 600; letter-spacing: -0.005em;
    cursor: pointer; user-select: none;
    max-width: 240px; min-width: 110px; flex-shrink: 0;
    transition:
        background .18s cubic-bezier(.2,.7,.3,1),
        color .18s,
        border-color .18s,
        transform .12s,
        box-shadow .18s;
    margin-bottom: -1px;
    position: relative;
    backdrop-filter: blur(2px);
}
.ts-tab::after {
    /* divider on the right edge of inactive tabs — disappears on hover/active */
    content: '';
    position: absolute; right: -2px; top: 30%; bottom: 30%;
    width: 1px; background: var(--ts-strip-line);
    opacity: 0.6; transition: opacity .15s;
}
.ts-tab:hover {
    background: var(--ts-brand-soft);
    color: var(--ts-ink);
    transform: translateY(-1px);
}
.ts-tab:hover::after,
.ts-tab.active::after,
.ts-tab.active + .ts-tab::after { opacity: 0; }

/* ---------- active tab — whole pill filled with brand teal ---------- */
.ts-tab.active {
    background: linear-gradient(180deg, var(--ts-brand) 0%, #0a7575 100%);
    color: white;
    border-color: var(--ts-brand);
    border-bottom-color: var(--ts-brand);
    z-index: 2; cursor: default;
    box-shadow:
        0 4px 14px -3px rgba(53, 92, 125, 0.38),
        inset 0 1px 0 rgba(255,255,255,0.18);
    /* No top accent bar — the whole tab IS the accent */
}
.ts-tab.active::before { display: none; }

/* ---------- drag states ---------- */
.ts-tab.dragging  { opacity: 0.4; transform: scale(0.96); }
.ts-tab.drag-over {
    background: var(--ts-brand-soft);
    box-shadow: inset 0 0 0 2px var(--ts-brand);
}

/* ---------- label + close button ---------- */
.ts-tab-label {
    overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
    flex: 1; min-width: 0;
}
.ts-tab-close {
    width: 20px; height: 20px; flex-shrink: 0;
    border: none; background: transparent; color: inherit;
    border-radius: 50%; line-height: 1;
    font-size: 15px; font-weight: 400;
    cursor: pointer; opacity: 0;
    display: grid; place-items: center;
    transition: opacity .15s, background .15s, color .15s, transform .12s;
}
.ts-tab:hover .ts-tab-close { opacity: 0.55; }
.ts-tab.active .ts-tab-close { opacity: 0.85; color: white; }
.ts-tab-close:hover {
    background: var(--ts-brand);
    color: white;
    opacity: 1 !important;
    transform: scale(1.05);
}
/* On the active (already-teal) tab, hovering the close should pop white */
.ts-tab.active .ts-tab-close:hover {
    background: rgba(255,255,255,0.22);
    color: white;
}

/* ---------- subtle micro-animation on mount ---------- */
.ts-tab {
    animation: ts-tab-in .2s cubic-bezier(.2,.7,.3,1);
}
@keyframes ts-tab-in {
    from { transform: translateY(6px); opacity: 0.0; }
    to   { transform: translateY(0);   opacity: 1.0; }
}

.view-tab-root { /* Each tab's mounted view container. */ }

/* ============================================================================
   TS_TAB_PILL_V2 — pill tabs like the doctor page («Мои приёмы» chips), per
   user 2026-06-10. Appended last so these override the folder-tab rules above.
   ========================================================================= */
.ts-tabs-area { align-items: center; padding: 7px 12px 7px 18px; gap: 8px; }
/* TS_TAB_PILL_V3 (2026-07-21) — same FIXED size for every tab, softer 10px
   rounding (like the shift-action buttons, not a full pill), label ellipsized
   inside the fixed width. */
.ts-tab, .ts-tab:hover, .ts-tab.active {
    border-radius: 10px; margin-bottom: 0; transform: none; box-shadow: none;
}
.ts-tab {
    background: white; border: 1px solid var(--ink-200, #d4dee0); border-bottom: 1px solid var(--ink-200, #d4dee0);
    color: var(--ink-700, #33474f); padding: 8px 10px 8px 14px; font-weight: 500; backdrop-filter: none;
    width: 128px; min-width: 128px; max-width: 128px;
}
.ts-tab::after { display: none; }
.ts-tab:hover { background: var(--ts-brand-soft); border-color: var(--ts-brand); border-bottom-color: var(--ts-brand); color: var(--ts-ink); }
.ts-tab.active {
    background: var(--ts-brand-soft); border: 1px solid var(--ts-brand); color: var(--ts-brand); font-weight: 600;
}
.ts-tab.active .ts-tab-label, .ts-tab.active .ts-tab-close { color: var(--ts-brand); }
.ts-tab.active .ts-tab-close:hover { background: rgba(53,92,125,0.14); color: var(--ts-brand); }
`;
    document.head.appendChild(s);
})();

// Browser back/forward — replay the navigation without pushing a new entry.
window.addEventListener('popstate', (e) => {
    const s = e.state;
    if (s && s.view) navigate(s.view, s.payload || null, { skipHistory: true });
});

// Browser-style keyboard shortcuts (Ctrl/Cmd + W / Tab / 1..9). Ignored
// when the focus is in a text field — typing shouldn't trigger nav.
window.addEventListener('keydown', (e) => {
    const tag = (document.activeElement?.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'textarea' || document.activeElement?.isContentEditable) return;
    if (!(e.ctrlKey || e.metaKey)) return;

    if (e.key === 'w' || e.key === 'W') {
        e.preventDefault();
        if (state.activeTabId) closeTab(state.activeTabId);
        return;
    }
    if (e.key === 'Tab') {
        e.preventDefault();
        if (state.tabs.length < 2) return;
        const i = state.tabs.findIndex(t => t.id === state.activeTabId);
        const j = e.shiftKey
            ? (i - 1 + state.tabs.length) % state.tabs.length
            : (i + 1) % state.tabs.length;
        switchToTab(state.tabs[j].id);
        return;
    }
    if (e.key >= '1' && e.key <= '9') {
        const n = parseInt(e.key, 10) - 1;
        if (n < state.tabs.length) {
            e.preventDefault();
            switchToTab(state.tabs[n].id);
        }
    }
});

// New entry-point: each tab renders into its OWN root div. This is called
// once per tab (when it's first opened). After that the DOM stays mounted
// and we just toggle visibility on tab switch.
async function renderViewInto(tab) {
    const root = tab.root;
    clear(root);
    if (!isRouteAllowed(tab.view)) {
        root.appendChild(accessDenied());
        return;
    }
    // Pass the tab id so views can call window.easymedSetTabLabel(tabId, name)
    // once they've fetched their data.
    const ctx = { onNavigate: navigate, payload: tab.payload, tabId: tab.id };
    // Below: the existing switch was modified to use `root` instead of
    // `viewRoot` and `tab.view` instead of `state.view` so it renders into
    // the per-tab container.
    return renderViewInner(root, tab.view, ctx);
}

// Legacy renderView shim — kept so any caller still pointing here ends up
// rendering into the currently-active tab's root.
async function renderView() {
    const tab = state.tabs.find(t => t.id === state.activeTabId);
    if (!tab) return;
    return renderViewInto(tab);
}

// COMING_SOON_V1 — render a parked module's real view (blurred, in the background)
// behind a non-interactive "coming soon" panel. The content stays visible but
// unclickable (the overlay intercepts pointer events); the sidebar still works so
// the user can navigate away. The overlay is a SIBLING of the view wrapper, so a
// view's own async re-render can never remove it.
function comingSoonOverlay() {
    return h('div', { class: 'coming-soon-overlay', style: {
            position: 'absolute', inset: '0', zIndex: '60',
            display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '24px',
            background: 'rgba(248, 250, 252, 0.55)',
            backdropFilter: 'blur(7px)', WebkitBackdropFilter: 'blur(7px)',
        } },
        h('div', { style: {
                background: '#fff', borderRadius: '18px', textAlign: 'center',
                padding: '34px 36px', maxWidth: '440px',
                boxShadow: '0 14px 50px rgba(15, 23, 42, 0.20)',
                border: '1px solid var(--ink-100)',
            } },
            h('div', { style: {
                    display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
                    width: '60px', height: '60px', borderRadius: '50%', marginBottom: '16px',
                    background: 'var(--primary-50)', color: 'var(--primary-600)',
                } }, Icon('Clock', { size: 30 })),
            h('div', { style: { fontWeight: '600', fontSize: '18px', color: 'var(--ink-900)', marginBottom: '14px' } },
                'Скоро · Tez orada · Coming soon'),
            h('div', { style: { color: 'var(--ink-600)', fontSize: '14px', lineHeight: '1.7' } },
                h('div', null, 'Этот раздел скоро будет доступен.'),
                h('div', null, 'Bu bo‘lim tez orada ishga tushadi.'),
                h('div', null, 'This section will be available soon.'))));
}

async function renderComingSoon(viewRoot, ctx, renderFn) {
    viewRoot.style.position = 'relative';
    viewRoot.style.minHeight = '72vh';
    const bg = h('div', { class: 'coming-soon-bg', style: { position: 'relative' } });
    viewRoot.appendChild(bg);
    try { await renderFn(bg, ctx); } catch (e) { /* background is decorative — never block the gate */ }
    viewRoot.appendChild(comingSoonOverlay());
}

async function renderViewInner(viewRoot, viewName, ctx) {
    if (!isRouteAllowed(viewName)) {
        viewRoot.appendChild(accessDenied());
        return;
    }
    // PLATFORM_ONLY_SECTIONS_V1 — block direct navigation to platform-only settings sections.
    if (viewName && viewName.startsWith('settings:') && isPlatformOnlySection(viewName.slice('settings:'.length)) && !isPlatformSuperAdmin()) {
        viewRoot.appendChild(accessDenied());
        return;
    }
    // SERVICE_SOON_V1 — these catalog sub-sections are parked behind a "coming soon" gate.
    if (viewName && viewName.startsWith('settings:') && !!SECTIONS[viewName.slice('settings:'.length)]?.comingSoon) {
        viewRoot.appendChild(h('div', { class: 'empty', style: { padding: '48px 24px', textAlign: 'center' } },
            h('div', { style: { fontWeight: '600', color: 'var(--ink-900)', marginBottom: '4px' } }, 'Скоро'),
            h('div', { class: 'muted' }, 'Этот раздел скоро будет доступен.')));
        return;
    }
    const state = { view: viewName, payload: ctx.payload };   // local shadow for the switch below
    try {
        switch (state.view) {
            case 'dashboard':     return void await renderDashboard(viewRoot, ctx);
            case 'finance':       return void await renderFinance(viewRoot, ctx);   // FIN_ROLE_V1
            case 'public-site':   return void await renderPublicSite(viewRoot, ctx);   // PUBLIC_SITE_V1
            case 'patients':      return void await renderPatients(viewRoot, ctx);
            case 'visits':        return void await renderVisits(viewRoot, ctx);   // VISITS_V1
            case 'services':      return void await renderServices(viewRoot, ctx);   // SERVICES_CATALOG_V1
            case 'requests':      return void await renderRequestsInbox(viewRoot, ctx);   // REQUESTS_INBOX_V1
            case 'patient-card':  return void renderPatientCard(viewRoot, ctx);
            case 'appointments':  return void await renderRoomCalendar(viewRoot, ctx);   // RESCAL_WIRE_V1
            case 'consultation':       return void renderConsultation(viewRoot, ctx);
            case 'service-workspace':  return void renderServiceWorkspace(viewRoot, ctx);
            case 'registration':  return void renderRegistration(viewRoot, ctx);
            case 'cashier-shifts': return void await renderCashier(viewRoot, ctx);   // CASHIER_LOCAL_V1 — Касса workspace
            case 'cashier-head':   return void await renderCashierHead(viewRoot, ctx);   // CASHIER_LOCAL_V1 — head-cashier overview
            case 'labs':          return void await renderLaboratory(viewRoot, ctx);
            case 'inventory':     return void await renderInventory(viewRoot, ctx);   // INVENTORY_UI_V1
            case 'patient-documents': return void await renderPatientDocuments(viewRoot, ctx);   // PATIENT_DOCUMENTS_V1
            case 'procedures':    return void await renderProcedures(viewRoot, ctx);
            case 'queue':         return void await renderQueue(viewRoot, ctx);   // QUEUE_BOARD_V1
            case 'crm':           return void await renderCrm(viewRoot, ctx);   // CRM_V1
            case 'funds': return void await renderFunds(viewRoot, ctx);   // FUND_CASES_V1
            case 'medreps': return void await renderMedreps(viewRoot, ctx);   // MEDREPS_V1
            case 'docs-archive':  return void await renderDocsArchive(viewRoot, ctx);   // CLINICAL_DOCS_ARCHIVE_V1
            case 'beds':          return void await renderWardBeds(viewRoot, ctx);   // INPATIENT_LOCAL_V1
            case 'doctor-room':   return void await renderDoctorRoom(viewRoot, ctx);   // DOCTOR_ROOM_V1
            case 'pacs':          return void await renderComingSoon(viewRoot, ctx, renderPacs);          // COMING_SOON_V1
            case 'pharmacy':      return void await renderComingSoon(viewRoot, ctx, renderPharmacy);      // COMING_SOON_V1 / PHARMACY_V1
            case 'marketing':     return void await renderComingSoon(viewRoot, ctx, renderMarketing);     // COMING_SOON_V1
            case 'callcenter':    return void await renderComingSoon(viewRoot, ctx, renderCallCenter);    // COMING_SOON_V1
            case 'reports':       return void await renderReports(viewRoot, ctx);
            case 'reports-hub':   return void await renderReportsHub(viewRoot, ctx);   // REPORTS_HUB_V1
            case 'documents':     return void await renderDocuments(viewRoot, ctx);
            case 'lab-settings':  return void await renderLabSettings(viewRoot, ctx);   // LAB_SETTINGS_V1
            case 'consultation-types': return void await renderConsultationTypes(viewRoot, ctx);   // CONSULTATION_TYPES_RESTORE
            case 'discounts-settings': return void await renderDiscountsSettings(viewRoot, ctx);   // PATIENT_DISCOUNTS_V1
            case 'api-settings': return void await renderApiSettings(viewRoot, ctx);   // CLINIC_API_V1
            case 'telegram-settings': return void await renderTelegramSettings(viewRoot, ctx);   // TELEGRAM_BOT_V1
            case 'telegram-deeplinks': return void await renderTelegramDeeplinks(viewRoot, ctx);   // TELEGRAM_DEEPLINK_V1
            case 'commercial-tools': return void await renderCommercialTools(viewRoot, { ...ctx, navCounts });   // COMMERCIAL_TOOLS_V1
            case 'telegram-chat': return void await renderTelegramChat(viewRoot, ctx);   // TELEGRAM_CHAT_V1
            case 'doctor-pay': return void await renderDoctorPay(viewRoot, ctx);   // DOCTOR_PAY_BULK_V1
            case 'referral-settings': return void await renderReferralSettings(viewRoot);   // REFERRAL_REWARDS_V1
            case 'cashier-settings':  return void await renderCashierSettings(viewRoot);    // CASHIER_SHIFT_MODE_V1
            case 'settings':      return void await renderSettingsHub(viewRoot, ctx);   // SETTINGS_HUB_V1
            // NAV_VISIBILITY_V1 — экран «Разделы меню» внутри «Настроек».
            case 'nav-visibility': return void renderNavVisibility(viewRoot, ctx);
            case 'license': return void await renderLicense(viewRoot, ctx);   // LICENSE_V1
            case 'employees':     return void await renderEmployees(viewRoot, ctx);   // EMPLOYEE_EDITOR_V1 — Сотрудники
            case 'documents-settings': return void await renderDocumentsSettings(viewRoot, ctx);   // DOCUMENTS_SETTINGS_V1
            case 'website-settings': return void await renderWebsiteSettings(viewRoot, ctx);   // WEBSITE_ADMIN_V1
            case 'website-requests': return void await renderWebsiteRequests(viewRoot, ctx);   // WEBSITE_ADMIN_V1 (W2 Task 7)
            case 'website-report':   return void await renderWebsiteReport(viewRoot, ctx);   // WEBSITE_ADMIN_V1 (W3 Task 4) — нет пункта в NAV, открывается кнопкой
            case 'sales-kpi-report': return void await renderSalesKpiReport(viewRoot, ctx);   // SALES_KPI_V1
        }
        // Settings drilldown:  settings:<section_key>
        if (state.view.startsWith('settings:')) {
            const key = state.view.slice('settings:'.length);
            return void await renderSectionCrud(viewRoot, { sectionKey: key, onNavigate: navigate });
        }
        // Reports drilldown
        if (state.view.startsWith('report:')) {
            const key = state.view.slice('report:'.length);
            const def = SECTIONS[key];
            return void renderReport(viewRoot, { def: def || { label: key, description: '' }, onNavigate: navigate });
        }
        if (PLACEHOLDERS.has(state.view)) return void renderPlaceholder(viewRoot, { def: PLACEHOLDER_META[state.view], onNavigate: navigate });
        renderPlaceholder(viewRoot, { def: { label: 'EasyMed Light', description: 'Pick a section from the sidebar.' }, onNavigate: navigate });
    } catch (e) {
        console.error('[EasyMed Light] view error:', e);
        clear(viewRoot);
        viewRoot.appendChild(h('div', { class: 'error-state' },
            h('div', null, 'View failed to render.'),
            h('div', null, h('code', null, e.message || String(e))),
            h('button', { class: 'btn btn-outline', style: { marginTop: '12px' }, onclick: () => navigate(firstAllowedView()) }, 'Back to home'),
        ));
    }
}

// Shown when the active role tries to reach a section it isn't allowed.
function accessDenied() {
    const role = currentRoleLabel();
    return h('div', { class: 'error-state', style: { textAlign: 'center', padding: '48px 24px' } },
        h('div', { style: { color: 'var(--crit-700)', display: 'flex', justifyContent: 'center', marginBottom: '10px' } },
            Icon('Warning', { size: 28 })),
        h('div', { style: { fontSize: '16px', fontWeight: 700, color: 'var(--ink-900)' } }, 'No access'),
        // EASYMED_REVIEW client-shell-7 — the role sentence was an English template
        // string, so tr() never found it. The role name goes into a {role} slot.
        h('div', { class: 'muted', style: { marginTop: '4px', fontSize: '13px' } },
            role ? tr('У роли «{role}» нет доступа к этому разделу.').replace('{role}', tr(role)) : 'У вас нет доступа к этому разделу.'),
        h('button', { class: 'btn btn-outline', style: { marginTop: '16px' }, onclick: () => navigate(firstAllowedView()) },
            'Go to my home page'),
    );
}

const PLACEHOLDER_META = {
    labs:     { label: 'Laboratory',           description: 'Order labs, view results, manage test catalog.' },
    procedures: { label: 'Procedures',          description: 'Очередь процедур — медсестра отмечает выполнение.' },
    pharmacy: { label: 'Pharmacy',             description: 'Inventory, dispensing, formulary management.' },
    beds:     { label: 'Ward & beds',          description: 'Real-time bed status, admissions, transfers.' },
};

// ---------------------------------------------------------------------------
// Sidebar render
// ---------------------------------------------------------------------------
function renderSidebar() {
    clear(sidebarEl);

    // Prominent "+ New patient" CTA at the very top — replaces the buried
    // "Patient registration" nav item. Hidden for roles without access.
    if (isModuleAllowed('registration')) {
        const onReg = state.view === 'registration';
        sidebarEl.appendChild(h('button', {
            class: 'sidebar-cta' + (onReg ? ' active' : ''),
            title: t('sidebar.newPatient', 'New patient'),   // SIDEBAR_RAIL_V1
            onclick: () => navigate('registration'),
        },
            Icon('Plus', { size: 16 }),
            h('span', null, t('sidebar.newPatient', 'New patient')),
        ));
    }

    // PUBLIC_SITE_V1 — prominent Symptex public-profile button (clinic users only;
    // hidden for the company-less platform super-admin).
    if (isModuleAllowed('public-site') && window.easymed?.state?.user?.company_id) {
        const onPS = state.view === 'public-site';
        sidebarEl.appendChild(h('button', {
            class: 'sidebar-cta',
            title: 'Публичный сайт — профиль клиники для Symptex',
            style: onPS
                ? { marginTop: '4px', background: 'var(--primary-600)', color: '#fff', border: '1px solid var(--primary-600)' }
                : { marginTop: '4px', background: 'color-mix(in srgb, var(--primary-600) 8%, #fff)', color: 'var(--primary-700)', border: '1px solid color-mix(in srgb, var(--primary-600) 24%, transparent)' },
            onclick: () => navigate('public-site'),
        },
            Icon('Globe', { size: 16 }),
            h('span', null, t('sidebar.publicSite', 'Публичный сайт')),
        ));
    }

    // SIDEBAR_FOLD_V1 — какие секции сворачиваются.
    //
    // Не все: «Clinical» и «Operations» — это работа смены, по ним ходят весь
    // день, и прятать их значит добавить щелчок к каждому переходу. Свёрнуты по
    // умолчанию те, куда заходят по поводу: коммерция, аналитика и
    // припаркованные модули.
    const FOLDABLE = new Set(['Commerce', 'Analytics', 'Soon']);
    const foldKey = (s) => (s === 'Soon' ? 'easymed_soon_collapsed' : 'easymed_nav_collapsed_' + s);

    // Какой пункт сейчас открыт — правило одно на два места (подсветка пункта
    // ниже и «не прячь секцию, в которой человек стоит»). Второй копией оно
    // разошлось бы, и свёрнутая секция прятала бы активную страницу: сайдбар
    // без единого подсвеченного пункта читается как сломанный.
    const isActiveItem = (item) =>
        state.view === item.id
        || (item.id === 'settings' && (state.view.startsWith('settings') || state.view === 'documents'))
        || (item.id === 'reports'  && state.view.startsWith('report'))
        || (item.id === 'consultation' && state.view === 'service-workspace');

    // Секция, внутри которой открытая страница. Считаем ДО отрисовки: заголовок
    // секции рисуется раньше своих пунктов, и спросить «есть ли активный among
    // них» в тот момент иначе не у кого.
    let activeSection = null;
    {
        let s = null;
        for (const item of NAV) {
            if (item.section) { s = item.section; continue; }
            if (isActiveItem(item)) { activeSection = s; break; }
        }
    }

    let currentHeaderEl = null;   // pending section header, appended lazily
    let currentNav = null;
    let currentNavHasItems = false;
    for (const item of NAV) {
        if (item.section) {
            // Defer rendering the section header + nav container until we know
            // at least one item under it is visible for the active role —
            // otherwise an empty "Operations" header would dangle.
            const navEl = h('div', { class: 'nav' });
            currentNav = navEl;
            currentNavHasItems = false;
            if (FOLDABLE.has(item.section)) {
                // SIDEBAR_FOLD_V1 (бывш. COMING_SOON_V1, только для «Soon») —
                // секция-аккордеон: шеврон сворачивает, состояние помнится.
                //
                // Свёрнуто ПО УМОЛЧАНИЮ: сюда заходят по поводу, а не весь день.
                // Ключ хранения у «Soon» прежний — иначе у всех, кто её когда-то
                // развернул, она схлопнулась бы обратно без причины.
                const key = foldKey(item.section);
                let collapsed;
                try { collapsed = localStorage.getItem(key) !== '0'; } catch (e) { collapsed = true; }

                // Но НЕ прячем секцию, внутри которой открытая страница.
                // Свёрнутая секция с активным пунктом внутри даёт сайдбар, где
                // не подсвечено ничего: человек не видит, где он находится, и
                // это читается как поломка, а не как «свёрнуто».
                // Сохранённый выбор при этом не трогаем — он вернётся, как
                // только человек уйдёт на другую страницу.
                if (activeSection === item.section) collapsed = false;

                if (collapsed) navEl.style.display = 'none';
                const chevEl = h('span', { class: 'nav-soon-chevron', style: {
                        marginLeft: 'auto', display: 'inline-flex',
                        transition: 'transform .18s ease',
                        transform: collapsed ? 'rotate(-90deg)' : 'none' } },
                    Icon('ChevronDown', { size: 14 }));
                currentHeaderEl = h('div', { class: 'nav-section nav-section--toggle', style: {
                        display: 'flex', alignItems: 'center', gap: '6px', cursor: 'pointer', userSelect: 'none' },
                    onclick: () => {
                        const willCollapse = navEl.style.display !== 'none';
                        navEl.style.display = willCollapse ? 'none' : '';
                        chevEl.style.transform = willCollapse ? 'rotate(-90deg)' : 'none';
                        try { localStorage.setItem(key, willCollapse ? '1' : '0'); } catch (e) {}
                    } },
                    h('span', null, t('sidebar.sections.' + item.section, item.section)),
                    chevEl);
            } else {
                currentHeaderEl = h('div', { class: 'nav-section' },
                    t('sidebar.sections.' + item.section, item.section));
            }
            continue;
        }
        // Hide modules the active role can't access (super admin = all).
        if (!isModuleAllowed(item.id)) continue;
        // NAV_VISIBILITY_V1 — и те, что клиника выключила у себя.
        //
        // Проверка стоит ПОСЛЕ прав, а не вместо них: видимость не делает
        // запрещённое доступным. Она отвечает на другой вопрос — нужен ли
        // клинике этот раздел вообще. У одной нет стационара, у другой
        // лаборатории, и пустой экран каждый день отнимает внимание.
        //
        // «Настройки» сюда не попадут никогда: сервер вычищает их из списка
        // скрытых (nav-visibility.js), иначе выключивший их администратор
        // остался бы без двери обратно.
        if (isNavHidden(item.id)) continue;
        if (currentNav && !currentNavHasItems) {
            if (currentHeaderEl) sidebarEl.appendChild(currentHeaderEl);
            sidebarEl.appendChild(currentNav);
            currentNavHasItems = true;
        }
        if (!currentNav) {
            currentNav = h('div', { class: 'nav' });
            sidebarEl.appendChild(currentNav);
            currentNavHasItems = true;
        }
        const active = isActiveItem(item);   // SIDEBAR_FOLD_V1 — то же правило, что у activeSection выше
        const badgeText = formatBadge(navCounts[item.id]);
        currentNav.appendChild(h('button', {
            class: 'nav-item' + (active ? ' active' : ''),
            title: t('sidebar.nav.' + item.id, item.label),   // SIDEBAR_RAIL_V1 — readable when collapsed
            onclick: () => navigate(item.id),
        },
            h('span', { class: 'nav-icon' }, Icon(item.icon, { size: 18 })),
            h('span', null, t('sidebar.nav.' + item.id, item.label)),
            badgeText && h('span', {
                class: 'nav-badge' + (item.badgeKind === 'alert' && navCounts[item.id] > 0 ? ' alert' : ''),
            }, badgeText),
        ));
    }
}

// Format a count for the sidebar badge. Returns null when there's nothing to
// show (count unloaded or zero) — the caller skips rendering the chip then.
function formatBadge(n) {
    if (n == null) return null;
    if (n === 0)   return null;
    if (n < 1000)  return String(n);
    const k = n / 1000;
    return (k >= 10 ? Math.round(k) : k.toFixed(1).replace(/\.0$/, '')) + 'K';
}

// Pull real counts from Supabase + re-render the sidebar. Errors fail silent —
// the badges just don't appear, the rest of the app keeps working.
async function loadNavCounts() {
    // EASYMED_REVIEW client-shell-10 — the 20 s timer starts at module load, before
    // login. Until onAuthed() sets CURRENT_USER every request here is a 401 (and the
    // access check reads «full access»), so the login screen asks for nothing.
    if (!window.CURRENT_USER) return;
    // PHASE2A_SHELL — trimmed to the Patients count only. The other badge
    // queries (visits, visit_services, invoices) target tables that don't
    // exist yet in local mode; each returned a non-fatal 403 individually,
    // but their NAV entries are gone too (see NAV above) so there's nothing
    // left to badge. Restore alongside those modules in a later slice.
    try {
        const navCid = (window.CLINIC && window.CLINIC.id) || null;
        const scopeCid = (q) => navCid ? q.eq('company_id', navCid) : q;   // M1 — badge counts must match their clinic-scoped lists (RLS-bypass roles)
        // FIN_ROLE_V1 — финансисту таблица пациентов закрыта: без проверки он
        // получал бы 403 каждые 20 секунд фонового опроса.
        if (isModuleAllowed('patients')) {
            const pRes = await scopeCid(supabase.from('patients').select('id', { count: 'exact', head: true }).eq('active', true));
            if (!pRes.error) navCounts.patients = pRes.count ?? 0;
        }
    } catch (e) {
        console.warn('[nav counts]', e.message);
    }
    // TELEGRAM_CHAT_BADGE_V1 — непрочитанные сообщения пациентов.
    //
    // Свой try, а не общий с пациентами: один упавший счётчик не должен гасить
    // остальные (ровно это и случилось у прежних badge-запросов выше).
    // isModuleAllowed — потому что telegram_chat_unread закрыт requireChatView:
    // у врача или кассира раздела нет, и без проверки они получали бы 403
    // каждые 20 секунд фонового опроса.
    if (isModuleAllowed('telegram-chat')) {
        try {
            const { data, error } = await supabase.rpc('telegram_chat_unread');
            if (!error && data) navCounts['telegram-chat'] = data.unread ?? 0;
        } catch (e) {
            console.warn('[nav counts] telegram:', e.message);
        }
    }
    // WEBSITE_ADMIN_V1 (W2 Task 7) — новые заявки с сайта. Без isModuleAllowed
    // guard: website_counts НИКОГДА не бросает 403 (см. комментарий над
    // websiteCounts в server/services/rpc/website.js) — ролям без раздела
    // «Веб-сайт» она молча отвечает {new_requests: 0}, поэтому фоновому опросу
    // незачем знать заранее, выдан ли грант.
    try {
        const { data, error } = await supabase.rpc('website_counts');
        if (!error && data) {
            navCounts['website-requests'] = data.new_requests ?? 0;
            // COMMERCIAL_TOOLS_V1 — тот же счётчик на пункте-хабе: «Заявки с
            // сайта» уехали внутрь, и снаружи их новизну больше ничего не
            // показывает. Присваиваем, а не прибавляем: renderSidebar зовут
            // несколько раз, и += накрутил бы число при каждом опросе.
            navCounts['commercial-tools'] = navCounts['website-requests'];
        }
    } catch (e) {
        console.warn('[nav counts] website:', e.message);
    }
    renderSidebar();
}

// SERVICE_SCOPE_V1 — self-heal the badges so they clear shortly after the user acts
// (completes a service / takes a payment) even without navigating.
if (typeof window !== 'undefined') {
    window.easymed = window.easymed || {};
    window.easymed.refreshNav = loadNavCounts;
    // NAV_VISIBILITY_V1 — экран «Разделы меню» перерисовывает сайдбар сразу
    // после сохранения; иначе изменение видно только после перезагрузки.
    window.easymed.renderSidebar = renderSidebar;
    if (!window.__emNavTimer) window.__emNavTimer = setInterval(() => loadNavCounts(), 20000);
    // SERVICE_REALTIME_V1 — instant badge updates when a patient is routed to a section,
    // paid at the cashier, or a service is completed. Debounced; fails silent if realtime
    // isn't enabled (the 20s poll above is the fallback).
    if (!window.__emNavRealtime) {
        try {
            let _rt = null;
            const ping = () => { clearTimeout(_rt); _rt = setTimeout(() => loadNavCounts(), 800); };
            window.__emNavRealtime = supabase.channel('em-nav-badges')
                .on('postgres_changes', { event: '*', schema: 'public', table: 'visit_services' }, ping)
                .on('postgres_changes', { event: '*', schema: 'public', table: 'invoices' }, ping)
                .on('postgres_changes', { event: '*', schema: 'public', table: 'visits' }, ping)
                .subscribe();
        } catch (e) { console.warn('[nav realtime]', e.message); }
    }
}

// ---------------------------------------------------------------------------
// Breadcrumbs
// ---------------------------------------------------------------------------
function renderCrumbs() {
    // Crumbs element was removed from the topbar — bail out cleanly so
    // no caller crashes if it still invokes renderCrumbs() out of habit.
    if (!crumbsEl) return;
    let crumbs = CRUMBS[state.view];
    if (!crumbs) {
        if (state.view.startsWith('settings:')) {
            const def = SECTIONS[state.view.slice(9)];
            crumbs = ['Insights', 'Settings', def?.label || state.view.slice(9)];
        } else if (state.view.startsWith('report:')) {
            const def = SECTIONS[state.view.slice(7)];
            crumbs = ['Insights', 'Reports', def?.label || state.view.slice(7)];
        } else {
            crumbs = [state.view];
        }
    }
    // Translate known segments (sections + standard module labels). Anything
    // not in the dictionary (e.g. a settings-section label coming from
    // sections.js) is shown as-is. Mapping keys are the raw English strings.
    const TR_SEG = {
        'Clinical':   t('sidebar.sections.Clinical',   'Clinical'),
        'Operations': t('sidebar.sections.Operations', 'Operations'),
        'Commerce':   t('sidebar.sections.Commerce',   'Commerce'),   // COMMERCE_SECTION_V1
        'Analytics':  t('sidebar.sections.Analytics',  'Analytics'),   // COMMERCE_SECTION_V1
        'Insights':   t('sidebar.sections.Insights',   'Insights'),
        'Patients':              t('sidebar.nav.patients',     'Patients'),
        'Календарь записи':      t('sidebar.nav.appointments', 'Календарь записи'),
        'My services':           t('sidebar.nav.consultation', 'My services'),
        'Laboratory':            t('sidebar.nav.labs',         'Laboratory'),
        'Ward & beds':           t('sidebar.nav.beds',         'Ward & beds'),
        'Pharmacy':              t('sidebar.nav.pharmacy',     'Pharmacy'),
        'Cashier':               t('sidebar.nav.cashier',      'Cashier'),
        'Procurement':           t('sidebar.nav.procurement',  'Procurement'),
        'Marketing':             t('sidebar.nav.marketing',    'Marketing'),
        'Call center':           t('sidebar.nav.callcenter',   'Call center'),
        'Dashboard':             t('sidebar.nav.dashboard',    'Dashboard'),
        'Reports':               t('sidebar.nav.reports',      'Reports'),
        'Settings':              t('sidebar.nav.settings',     'Settings'),
        'Patient':               t('crumbs.patient',           'Patient'),
        'Patient workspace':     t('crumbs.workspace',         'Patient workspace'),
        'New patient registration': t('crumbs.registration',   'New patient registration'),
        'Documents':             t('crumbs.documents',         'Documents'),
    };
    crumbs = crumbs.map(c => TR_SEG[c] || c);

    // Map a NAV label (e.g. "Patients", "Settings") back to its route id so the
    // breadcrumb can navigate. Section labels (Clinical / Operations / Insights)
    // aren't routes and stay as plain text. Built from both raw and translated
    // labels so a clicked translated crumb still routes correctly.
    const labelToView = {};
    for (const item of NAV) if (item.id) {
        labelToView[item.label] = item.id;
        labelToView[t('sidebar.nav.' + item.id, item.label)] = item.id;
    }

    clear(crumbsEl);
    crumbs.forEach((c, i) => {
        if (i > 0) crumbsEl.appendChild(h('span', { class: 'sep' }, '›'));
        const isLast = i === crumbs.length - 1;
        const target = !isLast ? labelToView[c] : null;
        if (target) {
            crumbsEl.appendChild(h('button', {
                style: { background: 'none', border: 0, padding: 0, margin: 0, color: 'inherit', cursor: 'pointer', fontFamily: 'inherit', fontSize: 'inherit' },
                onmouseover: (e) => { e.currentTarget.style.textDecoration = 'underline'; },
                onmouseout:  (e) => { e.currentTarget.style.textDecoration = 'none'; },
                onclick: () => navigate(target),
            }, c));
        } else {
            crumbsEl.appendChild(h('span', { class: isLast ? 'current' : '' }, c));
        }
    });
}

// ---------------------------------------------------------------------------
// Settings + Reports landing pages
// ---------------------------------------------------------------------------
// Icon assignments — keep the visual cue consistent across the sidebar,
// header crumbs, and this index. New sections inherit the Folder icon
// until somebody adds them here.
const SECTION_ICONS = {
    patients:                   'Patients',
    services:                   'Flask',
    service_categories:         'Folder',
    service_types:              'Filter',
    ikpu_codes:                 'ID',
    product_nnm:                'Pill',
    users:                      'User',
    positions:                  'ID',
    roles:                      'Settings',
    cashiers:                   'Wallet',
    virtual_doctors:            'Stethoscope',
    departments:                'Building',
    payer_policies:             'Doc',
    payers:                     'Wallet',
    payment_providers:          'Coins',
    cashback:                   'Coins',
    companies:                  'Building',
    branches:                   'MapPin',
    referral_sources:           'Send',
    referral_source_categories: 'Folder',
    doctor_prices:              'Wallet',
    doctor_referral_bonuses:    'Wallet',
    patient_categories:         'Patients',
    wards:                      'Bed',
    beds_settings:              'Bed',
    floors:                     'Layers',
    rooms:                      'MapPin',
};
const GROUP_META = {
    'General':                  { icon: 'Folder',     color: '#0ea5e9' },
    'Service settings':         { icon: 'Flask',      color: '#a855f7' },
    'User & staff management':  { icon: 'Patients',   color: 'var(--primary-600)' },
    'Payer management':         { icon: 'Wallet',     color: '#16a34a' },
    'Branch management':        { icon: 'Building',   color: '#0284c7' },
    'Referrals':                { icon: 'Send',       color: '#f97316' },
    'Doctor salary':            { icon: 'Wallet',     color: '#16a34a' },
    'Rooms & floors':           { icon: 'Building',   color: '#0d9488' },
    'Inpatient':                { icon: 'Bed',        color: '#a855f7' },
};
const SECTION_DESCRIPTIONS = {
    patients:                   'Patient register · demographics, contacts, MRN',
    services:                   'All bookable services · pricing · tube colours',
    service_categories:         'Category / direction tree under each type',
    service_types:              'Top-level buckets (Consultation, Lab, Diagnostics…)',
    ikpu_codes:                 'IKPU codes for fiscal receipts',
    product_nnm:                'Marked goods (NNM) catalogue',
    users:                      'Employees · doctors, nurses, reception, admin',
    positions:                  'Job titles for the employee directory',
    roles:                      'Access roles with allowed sidebar sections',
    cashiers:                   'Cashier-desk assignments',
    virtual_doctors:            'Tele-medicine doctor profiles',
    departments:                'Clinical departments and their heads',
    payer_policies:             'Insurance + corporate plans',
    payers:                     'Payer companies — insurers, employers, government',
    payment_providers:          'Online payment channels + processing fee %',
    cashback:                   'Cashback rules returned to patients on payment',
    companies:                  'Legal entities owning the clinic network',
    branches:                   'Physical clinic locations',
    referral_sources:           'Where patients come from',
    referral_source_categories: 'Referral source buckets',
    doctor_prices:              'Per-doctor service pricing overrides',
    doctor_referral_bonuses:    'Doctor referral bonus rules',
    patient_categories:         'Patient tiers (VIP, regular, …)',
    wards:                      'Inpatient wards',
    beds_settings:              'Bed inventory per ward',
    floors:                     'Building floors / levels',
    rooms:                      'Consulting & procedure rooms per floor',
};

// PLATFORM_ONLY_SECTIONS_V1 — Geography + Access-requests settings are EasyMed-PLATFORM
// reference/admin data, NOT clinic-configurable. Clinic owners/admins (even with full
// access) must not see or open them; only a platform super-admin (users.is_super_admin)
// may. Hardcoded here rather than a sections.js flag because permissions.js/sections.js are
// BARE imports (CF-cached ~4h) — enforcing in the cache-busted admin.js takes effect now.
// ROLE_EDITOR_AVAIL_V1 — platform-only + coming-soon now live as flags on each section in sections.js
// (platformOnly / comingSoon) so the gating here and the Roles editor share ONE source of truth.
function isPlatformOnlySection(key) { return !!SECTIONS[key]?.platformOnly; }
function isPlatformSuperAdmin() { try { return window?.easymed?.state?.user?.is_super_admin === true; } catch (e) { return false; } }

function renderSettingsIndex(container) {
    clear(container);
    const buckets = new Map();
    const top = [];
    for (const [key, def] of Object.entries(SECTIONS)) {
        if (def.hidden || !def.table) continue;
        // Only list sub-sections the active role can open.
        if (!isRouteAllowed('settings:' + key)) continue;
        if (isPlatformOnlySection(key) && !isPlatformSuperAdmin()) continue;   // PLATFORM_ONLY_SECTIONS_V1
        if (def.group) {
            if (!buckets.has(def.group)) buckets.set(def.group, []);
            buckets.get(def.group).push([key, def]);
        } else top.push([key, def]);
    }
    const cardEls = [];
    // 'Documents' isn't a table-backed section — it opens its own view. It now
    // lives inside Settings under the General card (subject to the same route
    // permission it had as a top-level nav item).
    const generalExtras = [
        ...(isRouteAllowed('documents') ? [documentsRow()] : []),
        ...(isRouteAllowed('discounts-settings') ? [discountsRow()] : []),   // PATIENT_DISCOUNTS_V1
        ...(isRouteAllowed('api-settings') ? [apiRow()] : []),   // CLINIC_API_V1
    ];
    const labExtras = isRouteAllowed('lab-settings') ? [labRow()] : [];   // LAB_SETTINGS_V1
    const consultExtras = isRouteAllowed('consultation-types') ? [consultRow()] : [];   // CONSULTATION_TYPES_RESTORE
    const doctorPayExtras = isRouteAllowed('doctor-pay') ? [doctorPayRow()] : [];   // DOCTOR_PAY_BULK_V1
    const referralExtras = isRouteAllowed('referral-settings') ? [referralRewardRow()] : [];   // REFERRAL_REWARDS_V1
    const cashierSetExtras = isRouteAllowed('cashier-settings') ? [cashierSettingsRow()] : [];   // CASHIER_SHIFT_MODE_V1
    // SETTINGS_ORDER_V1 — explicit card order; any unlisted group is appended after.
    const _cardByName = new Map();
    if (top.length || generalExtras.length) _cardByName.set('General', groupCard('General', top, generalExtras));
    for (const [name, items] of buckets) _cardByName.set(name, groupCard(name, items, name === 'Service settings' ? [...consultExtras, ...labExtras] : name === 'Referrals' ? referralExtras : name === 'User & staff management' ? cashierSetExtras : []));   // REFERRAL_REWARDS_V1 + CASHIER_SHIFT_MODE_V1
    // LAB_ROLE_SETTINGS_V2 — the non-table extras (lab settings, consultation
    // types, referrals, doctor pay) attach to their group card above ONLY when
    // a table-backed section already created it. A role granted just the extra
    // (e.g. Lab → settings:lab_settings, no table service-section) would lose
    // the row. Create the card here when its group is absent but has extras.
    if ((consultExtras.length || labExtras.length) && !_cardByName.has('Service settings'))
        _cardByName.set('Service settings', groupCard('Service settings', [], [...consultExtras, ...labExtras]));
    if (referralExtras.length && !_cardByName.has('Referrals'))
        _cardByName.set('Referrals', groupCard('Referrals', [], referralExtras));
    if (doctorPayExtras.length && !_cardByName.has('Doctor salary')) _cardByName.set('Doctor salary', groupCard('Doctor salary', [], doctorPayExtras));   // DOCTOR_PAY_BULK_V1
    const _groupOrder = ['Branch management', 'User & staff management', 'Service settings', 'General', 'Rooms & floors', 'Inpatient', 'Payer management', 'Referrals', 'Doctor salary'];
    for (const _n of _groupOrder) { if (_cardByName.has(_n)) { cardEls.push(_cardByName.get(_n)); _cardByName.delete(_n); } }
    for (const _c of _cardByName.values()) cardEls.push(_c);

    // Filter every row + collapse empty cards as the user types. Pure
    // client-side, no re-render — keeps the cursor in the input.
    const searchInput = h('input', {
        placeholder: 'Search settings…',
        style: {
            height: '38px', padding: '0 14px 0 36px',
            border: '1px solid var(--ink-200)', borderRadius: '10px',
            fontSize: '13.5px', width: '280px',
            background: 'white', outline: 'none',
            fontFamily: 'inherit',
        },
        oninput: (e) => {
            const t = e.target.value.trim().toLowerCase();
            for (const card of cardEls) {
                let visible = 0;
                for (const btn of card.querySelectorAll('[data-settings-key]')) {
                    const lbl  = (btn.dataset.label || '').toLowerCase();
                    const desc = (btn.dataset.desc  || '').toLowerCase();
                    const ok = !t || lbl.includes(t) || desc.includes(t);
                    btn.style.display = ok ? '' : 'none';
                    if (ok) visible++;
                }
                card.style.display = visible === 0 ? 'none' : '';
            }
        },
    });

    container.appendChild(h('div', { class: 'fade-in' },
        h('div', { class: 'page-head' },
            h('div', null,
                h('h1', { class: 'page-title' }, 'Settings'),
                h('p',  { class: 'page-subtitle' }, 'Manage clinic data — services, users, payers, branches, referrals, doctor pricing, and more.'),
            ),
            h('div', { style: { position: 'relative', display: 'flex', alignItems: 'center' } },
                h('span', { style: { position: 'absolute', left: '12px', top: '50%', transform: 'translateY(-50%)', color: 'var(--ink-400)', pointerEvents: 'none' } },
                    Icon('Search', { size: 14 })),
                searchInput,
            ),
        ),
        h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '16px', alignItems: 'stretch' } }, ...cardEls),
    ));

    function groupCard(name, items, extraRows = []) {
        const meta = GROUP_META[name] || { icon: 'Folder', color: 'var(--primary-600)' };
        const count = items.length + extraRows.length;
        return h('div', { class: 'card', style: { overflow: 'hidden', display: 'flex', flexDirection: 'column', height: '100%' } },
            // Group header — coloured icon chip + name + section count.
            h('div', { style: {
                display: 'flex', alignItems: 'center', gap: '12px',
                padding: '14px 16px',
                borderBottom: '1px solid var(--ink-100)',
            } },
                h('div', {
                    style: {
                        width: '34px', height: '34px', borderRadius: '9px',
                        display: 'grid', placeItems: 'center',
                        background: meta.color + '1a',   // 10% tint
                        color: meta.color,
                        flex: '0 0 34px',
                    },
                }, Icon(meta.icon, { size: 17 })),
                h('div', { style: { flex: 1, minWidth: 0 } },
                    h('div', { style: { fontSize: '13.5px', fontWeight: 700, color: 'var(--ink-900)' } }, name),
                    h('div', { class: 'muted', style: { fontSize: '11px', marginTop: '1px' } },
                        `${count} section${count === 1 ? '' : 's'}`),
                ),
            ),
            h('div', { style: { padding: '6px 6px 8px' } }, ...items.map(([key, def]) => sectionRow(key, def)), ...extraRows),
        );
    }

    function sectionRow(key, def) {
        const _soon = !!SECTIONS[key]?.comingSoon;   // SERVICE_SOON_V1 / ROLE_EDITOR_AVAIL_V1
        return settingsRow({
            key,
            iconName: SECTION_ICONS[key] || 'Folder',
            label:    (def.label || key) + (_soon ? '  \u00b7  Скоро' : ''),
            desc:     _soon ? 'Раздел скоро будет доступен' : (SECTION_DESCRIPTIONS[key] || ''),
            onClick:  _soon ? () => {} : () => navigate('settings:' + key),
            soon:     _soon,
        });
    }

    // Non-table General entry: opens the standalone Documents view.
    function documentsRow() {
        return settingsRow({
            key:      'documents',
            iconName: 'Doc',
            label:    'Documents',
            desc:     'Printable templates & document settings',
            onClick:  () => navigate('documents'),
        });
    }
    // LAB_SETTINGS_V1 — opens the standalone lab/diagnostics panel manager.
    function consultRow() {
        return settingsRow({
            key:      'consultation-types',
            iconName: 'Stethoscope',
            label:    'Консультации врачей',
            desc:     'Типы консультаций (RU/UZ/EN) и цены по каждому врачу',
            onClick:  () => navigate('consultation-types'),
        });
    }
    function labRow() {
        return settingsRow({
            key:      'lab-settings',
            iconName: 'Flask',
            label:    'Лаборатория и диагностика',
            desc:     'Панели, показатели, референсные значения',
            onClick:  () => navigate('lab-settings'),
        });
    }
    function cashierSettingsRow() {   // CASHIER_SHIFT_MODE_V1
        return settingsRow({
            key:      'cashier-settings',
            iconName: 'Wallet',
            label:    'Смены кассы',
            desc:     'Вручную или автоматическое закрытие/открытие смены в 00:00',
            onClick:  () => navigate('cashier-settings'),
        });
    }
    function referralRewardRow() {   // REFERRAL_REWARDS_V1
        return settingsRow({
            key:      'referral-settings',
            iconName: 'Coins',
            label:    'Реферальное вознаграждение',
            desc:     'Общие ставки % по группам услуг — для источников с режимом «Общий»',
            onClick:  () => navigate('referral-settings'),
        });
    }
    function doctorPayRow() {   // DOCTOR_PAY_BULK_V1
        return settingsRow({
            key:      'doctor-pay',
            iconName: 'Wallet',
            label:    'Зарплата врачей',
            desc:     'Массово задать долю врача (%) по услугам — всем или выбранным',
            onClick:  () => navigate('doctor-pay'),
        });
    }
    function discountsRow() {
        return settingsRow({
            key:      'discounts-settings',
            iconName: 'Coins',
            label:    'Скидки пациентов',
            desc:     'Промокоды, подарочные карты и сертификаты — лимиты и привязка к пациентам',
            onClick:  () => navigate('discounts-settings'),
        });
    }
    function apiRow() {
        return settingsRow({
            key:      'api-settings',
            iconName: 'Key',
            label:    'API',
            desc:     'Токены для интеграции с Symptex и партнёрами + документация',
            onClick:  () => navigate('api-settings'),
        });
    }

    function settingsRow({ key, iconName, label, desc, onClick, soon }) {
        return h('button', {
            class: 'settings-row' + (soon ? ' settings-row--soon' : ''),
            dataset: { settingsKey: key, label, desc },
            style: {
                width: '100%',
                display: 'flex', alignItems: 'center', gap: '12px',
                padding: '10px 12px',
                border: '0', borderRadius: '8px',
                background: 'transparent',
                textAlign: 'left',
                cursor: soon ? 'default' : 'pointer',
                opacity: soon ? '0.5' : '1',
                fontFamily: 'inherit',
                transition: 'background-color 120ms ease',
            },
            onmouseover: soon ? () => {} : (e) => { e.currentTarget.style.background = 'var(--ink-25)'; },
            onmouseout:  soon ? () => {} : (e) => { e.currentTarget.style.background = 'transparent'; },
            onclick: onClick,
        },
            h('div', {
                style: {
                    width: '32px', height: '32px', borderRadius: '8px',
                    display: 'grid', placeItems: 'center',
                    background: 'var(--ink-25)',
                    color: 'var(--ink-600)',
                    flex: '0 0 32px',
                },
            }, Icon(iconName, { size: 15 })),
            h('div', { style: { flex: 1, minWidth: 0 } },
                h('div', { style: { fontSize: '13px', fontWeight: 600, color: 'var(--ink-900)' } }, label),
                desc && h('div', { class: 'muted', style: { fontSize: '11.5px', marginTop: '1px', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' } }, desc),
            ),
            h('span', { style: { color: 'var(--ink-300)', flex: '0 0 14px', display: 'flex' } },
                Icon('ChevronRight', { size: 14 })),
        );
    }
}

function renderReportsIndex(container) {
    clear(container);
    const buckets = new Map();
    for (const [key, def] of Object.entries(SECTIONS)) {
        if (def.type !== 'report') continue;
        const g = def.group || 'General';
        if (!buckets.has(g)) buckets.set(g, []);
        buckets.get(g).push([key, def]);
    }
    const cardEls = [];
    for (const [name, items] of buckets) {
        cardEls.push(h('div', { class: 'card' },
            h('div', { class: 'card-header' }, h('h3', null, name)),
            h('div', { style: { padding: '6px 0' } }, ...items.map(([key, def]) =>
                h('button', {
                    class: 'nav-item',
                    style: { margin: '1px 10px', width: 'calc(100% - 20px)' },
                    onclick: () => navigate('report:' + key),
                }, h('span', { class: 'nav-icon' }, Icon('Chart', { size: 14 })), h('span', null, def.label || key)),
            )),
        ));
    }
    container.appendChild(h('div', { class: 'fade-in' },
        h('div', { class: 'page-head' },
            h('div', null,
                h('h1', { class: 'page-title' }, 'Reports & analytics'),
                h('p',  { class: 'page-subtitle' }, 'Operational KPIs, financial reports, clinical metrics.'),
            ),
        ),
        h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: '16px' } }, ...cardEls),
    ));
}

// ---------------------------------------------------------------------------
// Connection chip
// ---------------------------------------------------------------------------
// Last-known status key + ok flag — so we can re-render the chip in the new
// language whenever the user switches.
let _lastStatusKey = 'connecting';
let _lastStatusOk  = true;

function setStatus(key, ok) {
    _lastStatusKey = key; _lastStatusOk = ok;
    if (!statusEl) return;
    statusEl.classList.toggle('is-off', !ok);
    clear(statusEl);
    statusEl.appendChild(h('span', { class: 'dot' }));
    statusEl.appendChild(document.createTextNode(' ' + t('topbar.' + key, key)));
}

// ---------------------------------------------------------------------------
// Route persistence
// ---------------------------------------------------------------------------
const ROUTE_KEY = 'easymed:route';
function saveRoute(v) { try { localStorage.setItem(ROUTE_KEY, v); } catch {} }
function loadRoute()  { try { return localStorage.getItem(ROUTE_KEY); } catch { return null; } }

// ---------------------------------------------------------------------------
// User card
// ---------------------------------------------------------------------------
function paintUserCard() {
    document.getElementById('user-avatar').textContent = initials(state.user.full_name);
    document.getElementById('user-name').textContent   = state.user.full_name;
    const label = currentRoleLabel();
    document.getElementById('user-role').textContent = label
        || ((state.user.role || 'user').charAt(0).toUpperCase() + (state.user.role || 'user').slice(1));
    // TABLET_NAV_V1 — на узком экране от карточки остаётся один аватар
    // (admin.css): имя и роль — в подсказке, и экранный диктор читает их же.
    const cardBtn = document.getElementById('user-card-btn');
    if (cardBtn) {
        const who = state.user.full_name + ' — ' + document.getElementById('user-role').textContent;
        cardBtn.title = who;
        cardBtn.setAttribute('aria-label', who);
    }
}

// ---------------------------------------------------------------------------
// Role preview — until a real login lands, this lets an admin see the app
// exactly as a given role would. Super admin always has full access; picking
// a role applies that role's section permissions to the sidebar + routes.
// ---------------------------------------------------------------------------
const PREVIEW_KEY = 'easymed:preview-role';
let rolesCache = [];

async function loadRolesForPreview() {
    const { data, error } = await supabase
        .from('roles')
        .select('id, name, permissions, active')
        .order('name', { ascending: true });
    if (error) { console.warn('[role preview] load failed:', error.message); rolesCache = []; return; }
    rolesCache = data || [];
}

// FIN_ROLE_V1 — «Дашборд» и «Финансы» открывает роль, а не строка разделов, и в
// предпросмотре правило должно отвечать за предпросматриваемую роль
// (permissions.js setPreviewRole). Ключа роли в строке `roles` нет, только имя:
// две роли правила узнаём по имени, остальным передаём имя как есть — правило
// их не пускает, как не пустило бы кассира или врача.
// Работает только при is_super_admin: переключатель рисуется лишь супер-админу, а
// этот сервер is_super_admin не присылает — в этой сборке путь не выполняется.
// Поведение оставлено для сборки, где флаг есть.
const PREVIEW_FIN_KEYS = { admin: 'admin', 'администратор': 'admin', finance: 'finance', 'финансист': 'finance' };
function previewRoleKey(role) {
    const name = String((role && role.name) || '').trim().toLowerCase();
    return PREVIEW_FIN_KEYS[name] || name || 'role';
}

function applyPreview(roleId, { persist = true } = {}) {
    if (!roleId) {
        setFullAccess('Super Admin');
        setPreviewRole(null);   // FIN_ROLE_V1 — предпросмотр кончился: решает сам вошедший
    } else {
        const role = rolesCache.find(r => r.id === roleId);
        if (role) { setEffectiveFromRole(role); setPreviewRole(previewRoleKey(role)); }   // FIN_ROLE_V1
        else      { setFullAccess('Super Admin'); setPreviewRole(null); }
    }
    if (persist) {
        try { roleId ? localStorage.setItem(PREVIEW_KEY, roleId) : localStorage.removeItem(PREVIEW_KEY); } catch {}
    }
    paintUserCard();
    renderSidebar();
    // If the current view is no longer permitted, bounce to the first
    // module the previewed role can reach.
    if (!isRouteAllowed(state.view)) navigate(firstAllowedView());
    else renderView();
}

// Account controls — the "View as role" switcher (super admin only) +
// Log out button. Mounts inside the topbar user-card popover; the popover
// is toggled by the avatar button next to the language switcher.
function renderAccountControls() {
    const foot = document.getElementById('user-popover');
    if (!foot) return;
    const old = document.getElementById('account-controls');
    if (old) old.remove();

    const wrap = h('div', { id: 'account-controls', style: { marginTop: '10px', display: 'flex', flexDirection: 'column', gap: '8px' } });

    // Role-preview switcher — only super admins may impersonate roles.
    if (state.user.is_super_admin) {
        let saved = null;
        try { saved = localStorage.getItem(PREVIEW_KEY); } catch {}
        if (saved && !rolesCache.some(r => r.id === saved)) saved = null;
        const select = h('select', {
            id: 'role-preview-select',
            style: {
                width: '100%', height: '32px', padding: '0 8px',
                border: '1px solid var(--ink-200)', borderRadius: '8px',
                fontSize: '12px', fontFamily: 'inherit', background: 'white',
                color: 'var(--ink-800)', cursor: 'pointer',
            },
            onchange: (e) => applyPreview(e.target.value || null),
        },
            h('option', { value: '', selected: !saved }, 'Super Admin (full access)'),
            ...rolesCache.map(r => h('option', { value: r.id, selected: saved === r.id }, r.name || 'Role')),
        );
        wrap.appendChild(h('div', null,
            h('div', { style: { fontSize: '10px', fontWeight: 700, color: 'var(--ink-500)', textTransform: 'uppercase', letterSpacing: '0.06em', marginBottom: '4px' } }, 'View as role'),
            select,
        ));
        if (saved) applyPreview(saved, { persist: false });
    }

    // Self-service password change — available to every signed-in user.
    wrap.appendChild(h('button', {
        class: 'btn btn-outline',
        style: { width: '100%', justifyContent: 'center', fontSize: '12.5px' },
        onclick: () => { document.getElementById('user-popover')?.setAttribute('hidden', ''); openChangePasswordModal(); },
    }, Icon('Shield', { size: 13 }), ' Сменить пароль'));

    wrap.appendChild(h('button', {
        class: 'btn btn-outline',
        style: { width: '100%', justifyContent: 'center', fontSize: '12.5px' },
        onclick: logout,
    }, Icon('ArrowRight', { size: 13 }), ' Log out'));

    // APP_VERSION_V1 — какая версия программы работает: тихая строка внизу меню, у всех.
    wrap.appendChild(versionLine('div', { id: 'app-version', class: 'app-version', style: { fontSize: '11px', color: 'var(--ink-400)', textAlign: 'center' } }));

    foot.appendChild(wrap);
}

// Change-password modal — the CURRENT session's user changes their own password.
// No admin rights needed; every role can change their own password here.
// EASYMED_REVIEW client-shell-3 — asks for the current password and calls
// POST /api/auth/password (changeOwnPassword, admin/auth.js). It used to call the
// supabase.auth.updateUser shim, which always answered «not supported», and the
// success branch called toast() without importing it. Texts set through
// textContent and toast() do not pass through h(), so they go through tr().
function openChangePasswordModal() {
    const overlay = h('div', { class: 'modal', style: { zIndex: '9000' } });
    const close = () => overlay.remove();
    overlay.appendChild(h('div', { class: 'modal-backdrop', onclick: close }));

    const errEl  = h('div', { style: { color: 'var(--crit-700)', fontSize: '12.5px', minHeight: '16px' } });
    const inpStyle = {
        width: '100%', height: '38px', padding: '0 12px', boxSizing: 'border-box',
        border: '1px solid var(--ink-200)', borderRadius: '9px',
        fontSize: '13.5px', fontFamily: 'inherit', outline: 'none',
    };
    const curInp   = h('input', { type: 'password', placeholder: 'Текущий пароль', autocomplete: 'current-password', style: inpStyle });
    const passInp  = h('input', { type: 'password', placeholder: 'Новый пароль (мин. 8 символов)', autocomplete: 'new-password', style: inpStyle });
    const pass2Inp = h('input', { type: 'password', placeholder: 'Повторите пароль', autocomplete: 'new-password', style: inpStyle });
    // bcrypt берёт только первые 72 байта: длиннее — сервер откажет (кириллица — 2 байта на букву).
    const tooLong = (s) => new TextEncoder().encode(s).length > 72;
    const fail = (msg, inp) => { errEl.textContent = tr(msg); if (inp) inp.focus(); };

    const saveBtn = h('button', { class: 'btn btn-primary', style: { minWidth: '120px', justifyContent: 'center' } }, 'Сохранить');
    saveBtn.addEventListener('click', async () => {
        errEl.textContent = '';
        const cur = curInp.value, p1 = passInp.value, p2 = pass2Inp.value;
        if (!cur)           return fail('Введите текущий пароль.', curInp);
        if (p1.length < 8)  return fail('Минимум 8 символов.', passInp);
        if (tooLong(p1))    return fail('Пароль слишком длинный.', passInp);
        if (p1 !== p2)      return fail('Пароли не совпадают.', pass2Inp);
        saveBtn.disabled = true;
        try {
            const res = await changeOwnPassword(cur, p1);
            if (res.error) {
                const code = res.error.code;
                if (code === 'wrong_password') return fail('Текущий пароль неверен.', curInp);
                if (code === 'locked')         return fail('Слишком много попыток. Попробуйте через несколько минут.');
                if (code === 'weak_password')  return fail(tooLong(p1) ? 'Пароль слишком длинный.' : 'Минимум 8 символов.', passInp);
                return fail('Не удалось сменить пароль. Проверьте связь с сервером и повторите.');
            }
            close();
            toast(tr('Пароль изменён.'), 'ok');
        } finally {
            saveBtn.disabled = false;
        }
    });

    const card = h('div', { class: 'modal-card', style: { width: '380px', maxWidth: 'calc(100vw - 32px)' } },
        h('header', { class: 'modal-head' },
            h('h2', null, Icon('Shield', { size: 16 }), ' Сменить пароль'),
            h('button', { class: 'modal-close', onclick: close }, '×'),
        ),
        h('div', { class: 'modal-body', style: { display: 'flex', flexDirection: 'column', gap: '10px' } },
            h('div', { class: 'muted', style: { fontSize: '12.5px' } },
                'Новый пароль вступает в силу сразу; на других устройствах нужно будет войти заново.'),
            curInp, passInp, pass2Inp, errEl,
        ),
        h('footer', { class: 'modal-foot' },
            h('span', { class: 'grow' }),   // BTNS_RIGHT_V1
            h('button', { class: 'btn', onclick: close }, 'Отмена'),
            saveBtn,
        ),
    );
    overlay.appendChild(card);
    document.body.appendChild(overlay);
    setTimeout(() => curInp.focus(), 0);
    const onKey = (ev) => { if (ev.key === 'Escape') { close(); document.removeEventListener('keydown', onKey); } };
    document.addEventListener('keydown', onKey);
}

function logout() {
    // Clear role-preview pick (Supabase Auth's session is wiped by signOut
    // inside signOutAndReload — see js/admin/auth.js).
    try { localStorage.removeItem(PREVIEW_KEY); } catch {}
    signOutAndReload();
}

// Resolve which section permissions are in force for the signed-in actor.
//   Super Admin (is_super_admin === true) → god-mode, sidebar label "Super Admin".
//   Plain Admin (role text 'admin' + is_super_admin false) → role_id flow,
//       label comes from the role row ("Admin"). Functionally full access
//       since the Admin role grants every section, but the user is labeled
//       distinctly and could later be restricted by editing the Admin role.
//   Any other role_id → that role's permissions + label.
//   No role_id → fallback by classification (doctor label or none).
async function applyActorPermissions(actor) {
    if (actor.is_super_admin) { setFullAccess('Super Admin'); return; }
    // CLINIC_ADMIN_FULL_ACCESS_V1 — the clinic owner/admin (role 'admin' + a company)
    // always has full access; staff roles apply only to non-admin users. Wins over any
    // role that may have been assigned, so an admin can never be locked out of their clinic.
    if (actor.is_admin) { setFullAccess('Администратор клиники'); return; }
    // LOCAL_ROLES_V1 — this local app has no dynamic roles table; access for the
    // 7 fixed staff roles is configured in Settings → Roles & permissions and
    // stored one row per role in `role_permissions` (permissions = a JSON string
    // { sections:[...navIds], levels:{navId:'viewer'|'editor'|'admin'} } consumed
    // verbatim by setEffectiveFromRole). Admins never reach here (full access is
    // granted above). A missing/invalid row falls through to the fail-closed
    // defaults below.
    if (actor.role) {
        // MULTI_ROLE_V1 — a user's UI access is the UNION of their primary role plus
        // any extra_roles (Employees → «Дополнительные роли»). Load every role's row
        // and union via setEffectiveFromRoles (primary first, so its name stays the
        // label).
        //
        // MULTI_ROLE_SERVER_V1 — extras now widen SERVER data access too
        // (services/roles.js effectiveRoles), so this union no longer promises
        // screens the API will refuse. It used to: extras moved the sidebar only,
        // and a склад employee given the registrar role saw the CRM board and got a
        // bare «not allowed» on save. What still does NOT grant data access is the
        // module matrix below — ticking a module opens a MENU, never a table.
        let extra = [];
        if (actor.id) {
            try {
                const { data: u } = await supabase.from('users').select('extra_roles').eq('id', actor.id).maybeSingle();
                let e = u && u.extra_roles;
                if (typeof e === 'string') { try { e = JSON.parse(e); } catch (_) { e = []; } }
                if (Array.isArray(e)) extra = e.filter(Boolean);
            } catch (_) { /* column absent pre-migration 020 → primary role only */ }
        }
        const roleNames = [actor.role, ...extra].filter((r, i, a) => r && a.indexOf(r) === i);
        try {
            const { data, error } = await supabase.from('role_permissions').select('role, permissions').in('role', roleNames);
            if (!error && Array.isArray(data) && data.length) {
                const rows = roleNames.map((rn) => {
                    const d = data.find((x) => x.role === rn);
                    if (!d || !d.permissions) return null;
                    let p = d.permissions;
                    if (typeof p === 'string') { try { p = JSON.parse(p); } catch (_) { p = null; } }
                    return (p && Array.isArray(p.sections)) ? { name: rn, permissions: p } : null;
                }).filter(Boolean);
                if (rows.length) { setEffectiveFromRoles(rows); return; }
            }
        } catch (_) { /* table absent pre-migration 013 → fail-closed fallback below */ }
    }
    // Fallback when no configured row exists: doctors keep a minimal clinical set
    // (their data stays self-scoped via scopedDoctorId()); everyone else is
    // fail-closed until an admin grants access in Settings → Roles & permissions.
    if (actor.is_doctor) {
        // ROLE_KEYS_V2 — «consultation» (Мои услуги) is the doctor's OWN cabinet;
        // it was missing here, so even the fallback left a doctor unable to open
        // their queue. Its absence was invisible because the key the Roles editor
        // wrote (`doctor-room`) is not a gate either.
        setEffectiveFromRole({ name: 'Doctor', permissions: {
            sections: ['patients', 'consultation', 'labs', 'patient-documents'],   // FIN_ROLE_V1 — без «Дашборда»
            levels: { patients: 'editor', consultation: 'editor', labs: 'editor', 'patient-documents': 'editor' },
        } });
    } else {
        setEffectiveFromRole({ name: actor.role || 'Без роли', permissions: { sections: ['__no_access__'], levels: {} } });
    }
}

// ---------------------------------------------------------------------------
// Login screen
// ---------------------------------------------------------------------------
function showLogin() {
    const existing = document.getElementById('login-overlay');
    if (existing) existing.remove();

    const errEl = h('div', { style: { color: 'var(--crit-700)', fontSize: '12.5px', minHeight: '16px', textAlign: 'center' } });
    const userInp = h('input', {
        type: 'text', placeholder: 'Username or email', autocomplete: 'username',
        style: loginInputStyle(),
    });
    const passInp = h('input', {
        type: 'password', placeholder: 'Password', autocomplete: 'current-password',
        style: loginInputStyle(),
    });
    const btn = h('button', {
        type: 'submit', class: 'btn btn-primary',
        style: { width: '100%', justifyContent: 'center', height: '40px', fontSize: '14px' },
    }, 'Sign in');

    const submit = async () => {
        errEl.textContent = '';
        btn.disabled = true;
        try {
            const res = await verifyLogin(userInp.value, passInp.value);
            if (res.error) { errEl.textContent = tr(res.error); passInp.focus(); passInp.select(); return; }   // LOGIN_LOCKED_V1 — отказ входа переведённым
            const overlay = document.getElementById('login-overlay');
            if (overlay) overlay.remove();
            // First-login force-reset: signed in successfully with the temp
            // password from migration 032's distribution table, but never
            // set their own password yet. Render the reset screen instead
            // of dropping into the dashboard.
            if (res.needsPasswordReset) {
                showFirstLoginReset(res.user);
                return;
            }
            await onAuthed(res.user);
        } catch (e) {
            console.error('[login]', e);
            errEl.textContent = 'Login failed — ' + (e.message || e);
        } finally {
            btn.disabled = false;
        }
    };

    const form = h('form', {
        onsubmit: (e) => { e.preventDefault(); submit(); },
        style: { display: 'flex', flexDirection: 'column', gap: '12px', width: '100%' },
    },
        userInp, passInp, btn, errEl,
    );

    // EASYMED_REVIEW client-shell-9 — the sign-up button that stood here opened the
    // hosted cloud sign-up (a free trial on the public site) and sent the clinic PC
    // to the internet. Here staff accounts are made by the clinic administrator.
    const askAdmin = h('div', { style: { color: 'var(--ink-500)', fontSize: '12px', textAlign: 'center' } },
        'Нет учётной записи? Обратитесь к администратору клиники.');

    const card = h('div', {
        style: {
            width: '360px', maxWidth: 'calc(100vw - 32px)',
            background: 'white', borderRadius: '16px', padding: '28px 26px',
            boxShadow: '0 24px 60px rgba(11,20,24,0.22)', display: 'flex',
            flexDirection: 'column', alignItems: 'center', gap: '16px',
        },
    },
        h('div', {
            style: {
                width: '52px', height: '52px', borderRadius: '14px',
                background: 'linear-gradient(135deg, var(--primary-600, #355c7d), var(--primary-800, #213a50))',
                display: 'grid', placeItems: 'center', color: 'white',
            },
            html: '<svg viewBox="0 0 24 24" fill="none" stroke="white" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" width="26" height="26"><path d="M4 12 L8 12 L10 6 L12 18 L14 9 L16 12 L20 12"/></svg>',
        }),
        h('div', { style: { textAlign: 'center' } },
            h('div', { style: { fontSize: '18px', fontWeight: 700, color: 'var(--ink-900)' } }, 'EasyMed Light'),
            h('div', { style: { fontSize: '12.5px', color: 'var(--ink-500)', marginTop: '2px' } }, 'Sign in to continue'),
        ),
        form,
        askAdmin,
    );

    // LOGIN_HERO_V1 — экран входа на два поля: слева живая медицинская
    // панель (видео или анимация), справа та же форма, что и была.
    const overlay = h('div', { id: 'login-overlay', class: 'login-split' },
        loginHero(),
        h('div', { class: 'login-split__form' }, card));

    document.body.appendChild(overlay);
    setTimeout(() => userInp.focus(), 0);
}

// LOGIN_HERO_V1 — левая панель экрана входа.
//
// Видео — ЛОКАЛЬНЫЙ файл public/media/login.mp4: проект работает без
// интернета, и ролик со стокового сайта на сервере регистратуры не
// загрузится. Положили файл — играет он; нет файла (ошибка загрузки) — элемент
// убирается, и видна анимация под ним: бегущая кардиограмма, мягкие пятна
// света и плывущие медицинские кресты. Анимация — чистый CSS/SVG, ничего не
// грузит и стоит на месте при «уменьшить движение» в системе.
function loginHero() {
    const hero = h('div', { class: 'login-hero' });
    const ecg = 'M0 100 H180 L200 100 L215 70 L230 125 L248 25 L268 175 L285 100 L320 100 H520 L540 100 L555 70 L570 125 L588 25 L608 175 L625 100 L660 100 H860 L880 100 L895 70 L910 125 L928 25 L948 175 L965 100 L1000 100 H1200';
    hero.appendChild(h('div', {
        class: 'login-hero__anim', 'aria-hidden': 'true',
        html:
            '<div class="lh-orb lh-orb--1"></div><div class="lh-orb lh-orb--2"></div><div class="lh-orb lh-orb--3"></div>' +
            '<svg class="lh-ecg" viewBox="0 0 1200 200" preserveAspectRatio="none">' +
                `<path class="lh-ecg__base" d="${ecg}"/><path class="lh-ecg__pulse" d="${ecg}"/></svg>` +
            ['lh-plus--1', 'lh-plus--2', 'lh-plus--3', 'lh-plus--4', 'lh-plus--5', 'lh-plus--6']
                .map((c) => `<span class="lh-plus ${c}"></span>`).join(''),
    }));

    const video = h('video', { class: 'login-hero__video', autoplay: '', loop: '', playsinline: '', preload: 'auto', 'aria-hidden': 'true' });
    video.muted = true;   // без звука браузер не даст автозапуск
    video.addEventListener('error', () => video.remove());
    video.addEventListener('playing', () => hero.classList.add('has-video'));
    video.src = 'media/login.mp4';
    hero.appendChild(video);
    hero.appendChild(h('div', { class: 'login-hero__shade' }));

    const feature = (icon, text) => h('li', null, h('span', { class: 'lh-feat__ico' }, Icon(icon, { size: 16 })), h('span', null, text));
    hero.appendChild(h('div', { class: 'login-hero__content' },
        h('div', { class: 'lh-brand' },
            h('span', { class: 'lh-brand__mark', html: '<svg viewBox="0 0 24 24" fill="none" stroke="white" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" width="22" height="22"><path d="M4 12 L8 12 L10 6 L12 18 L14 9 L16 12 L20 12"/></svg>' }),
            h('span', null, 'EasyMed ', h('b', null, 'Light'))),
        h('div', { class: 'lh-copy' },
            h('h1', null, 'Вся клиника — в одном окне'),
            h('p', null, 'Пациенты, запись, касса, лаборатория и стационар. Данные хранятся в клинике и работают даже без интернета.'),
            h('ul', { class: 'lh-feat' },
                feature('Patients', 'Электронная карта пациента'),
                feature('Flask', 'Лаборатория и готовые результаты'),
                feature('Chart', 'Касса и отчёты в реальном времени'))),
        h('div', { class: 'lh-foot' }, '© ' + new Date().getFullYear() + ' EasyMed Light')));
    return hero;
}

function loginInputStyle() {
    return {
        width: '100%', height: '40px', padding: '0 12px',
        border: '1px solid var(--ink-200)', borderRadius: '9px',
        fontSize: '14px', fontFamily: 'inherit', outline: 'none',
        boxSizing: 'border-box',
    };
}

// ---------------------------------------------------------------------------
// Sign-up screen — "Request access" inbox. Inserts a row into
// public.signup_requests (migration 046). No auth.users row is created
// here; an admin reviews requests under Settings → Sign-up requests and
// provisions the account via the existing Employees flow.
// ---------------------------------------------------------------------------
function showSignup() {
    const existing = document.getElementById('login-overlay');
    if (existing) existing.remove();

    // On the apex (easymed.uz with no clinic context) the staff-request form
    // doesn't make sense — there's no specific clinic to request access at.
    // Skip straight to the create-clinic wizard instead.
    if (!window.CLINIC_SLUG) {
        showCreateClinicOnly();
        return;
    }

    const errEl = h('div', { style: { color: 'var(--crit-700)', fontSize: '12.5px', minHeight: '16px', textAlign: 'center' } });
    const okEl  = h('div', { style: { color: 'var(--ok-700)',   fontSize: '12.5px', minHeight: '16px', textAlign: 'center' } });

    const nameInp  = h('input',    { type: 'text', placeholder: 'Full name',             autocomplete: 'name',  style: loginInputStyle() });
    // PHONE_INPUT_V1 — country control; its inner field carries the login-form
    // styling, minus the left corners the country button occupies.
    const phoneInp = phoneInput('phone', 'Phone (+998 …)');
    Object.assign(phoneInp.input.style, loginInputStyle(), { borderRadius: '0 9px 9px 0', borderLeft: '0' });
    const emailInp = h('input',    { type: 'email',placeholder: 'Email (optional)',      autocomplete: 'email', style: loginInputStyle() });
    const userInp  = h('input',    { type: 'text', placeholder: 'Desired username (optional)', autocomplete: 'off', style: loginInputStyle() });
    const msgInp   = h('textarea', {
        placeholder: 'Why you need access (optional)',
        rows: '3',
        style: { ...loginInputStyle(), height: 'auto', padding: '8px 12px', resize: 'vertical', minHeight: '64px' },
    });

    const btn = h('button', {
        type: 'submit', class: 'btn btn-primary',
        style: { width: '100%', justifyContent: 'center', height: '40px', fontSize: '14px' },
    }, 'Request access');

    const backBtn = h('button', {
        type: 'button', class: 'btn btn-outline',
        style: { width: '100%', justifyContent: 'center', height: '38px', fontSize: '13px' },
        onclick: () => showLogin(),
    }, 'Back to sign in');

    const submit = async () => {
        errEl.textContent = '';
        okEl.textContent  = '';
        const fname = (nameInp.value  || '').trim();
        const phone = (phoneInp.value || '').trim();
        const email = (emailInp.value || '').trim() || null;
        const uname = (userInp.value  || '').trim().toLowerCase() || null;
        const msg   = (msgInp.value   || '').trim() || null;
        if (!fname) { errEl.textContent = 'Full name is required.'; return; }
        if (!phone) { errEl.textContent = 'Phone number is required.'; return; }

        btn.disabled = true;
        try {
            const { error } = await supabase.from('signup_requests').insert({
                full_name: fname, phone, email, username: uname, message: msg,
            });
            if (error) {
                // Most likely cause when this fails is that migration 046
                // hasn't been applied yet. Surface that clearly.
                if (/relation .* does not exist|signup_requests/i.test(error.message || '')) {
                    errEl.textContent = 'Sign-up requests table is missing — ask the admin to run migration 046.';
                } else {
                    errEl.textContent = error.message || 'Could not submit your request.';
                }
                return;
            }
            okEl.textContent = 'Request submitted. An admin will reach out once your account is ready.';
            // Lock the form so the user can't double-submit.
            for (const el of [nameInp, phoneInp, emailInp, userInp, msgInp]) el.disabled = true;
            btn.disabled = true;
            btn.textContent = 'Submitted';
        } catch (e) {
            console.error('[signup-request]', e);
            errEl.textContent = 'Submission failed — ' + (e.message || e);
        } finally {
            // Re-enable only if we didn't succeed.
            if (!okEl.textContent) btn.disabled = false;
        }
    };

    const form = h('form', {
        onsubmit: (e) => { e.preventDefault(); submit(); },
        style: { display: 'flex', flexDirection: 'column', gap: '10px', width: '100%' },
    },
        nameInp, phoneInp, emailInp, userInp, msgInp, btn, errEl, okEl,
    );

    const card = h('div', {
        style: {
            width: '360px', maxWidth: 'calc(100vw - 32px)',
            background: 'white', borderRadius: '16px', padding: '28px 26px',
            boxShadow: '0 24px 60px rgba(11,20,24,0.22)', display: 'flex',
            flexDirection: 'column', alignItems: 'center', gap: '14px',
        },
    },
        h('div', {
            style: {
                width: '52px', height: '52px', borderRadius: '14px',
                background: 'linear-gradient(135deg, var(--primary-600, #355c7d), var(--primary-800, #213a50))',
                display: 'grid', placeItems: 'center', color: 'white',
            },
            html: '<svg viewBox="0 0 24 24" fill="none" stroke="white" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" width="26" height="26"><path d="M4 12 L8 12 L10 6 L12 18 L14 9 L16 12 L20 12"/></svg>',
        }),
        h('div', { style: { textAlign: 'center' } },
            h('div', { style: { fontSize: '18px', fontWeight: 700, color: 'var(--ink-900)' } },
                window.CLINIC?.name || 'EasyMed Light'),
            h('div', { style: { fontSize: '12.5px', color: 'var(--ink-500)', marginTop: '2px', lineHeight: '1.45' } },
                'For staff joining ',
                h('strong', null, window.CLINIC?.name || 'an existing clinic'),
                ' — an admin will review your request.'),
        ),
        form,
        backBtn,
        h('div', {
            style: {
                marginTop: '8px', paddingTop: '14px', borderTop: '1px solid var(--ink-100, #e6ecf0)',
                fontSize: '12.5px', color: 'var(--ink-600, #5a6c78)', textAlign: 'center', lineHeight: '1.45',
            },
        }, 'Not joining ', h('strong', null, window.CLINIC?.name || 'a clinic'), ' — opening your own?'),
        h('button', {
            type: 'button', class: 'btn btn-outline',
            style: {
                width: '100%', justifyContent: 'center', height: '40px', fontSize: '13.5px',
                fontWeight: '700', color: 'var(--primary-700, #355c7d)',
                borderColor: 'var(--primary-700, #355c7d)', marginTop: '2px',
            },
            onclick: (e) => {
                e.preventDefault();
                if (typeof window.openClinicSignup === 'function') {
                    window.openClinicSignup();
                } else {
                    window.location.href = 'https://easymed.uz/';
                }
            },
        }, 'Create a new clinic →'),
    );

    const overlay = h('div', {
        id: 'login-overlay',
        style: {
            position: 'fixed', inset: '0', zIndex: '9999',
            display: 'grid', placeItems: 'center',
            background: 'linear-gradient(160deg, #e7ebee, #f3f5f7)',
        },
    }, card);

    document.body.appendChild(overlay);
    setTimeout(() => nameInp.focus(), 0);
}

// ---------------------------------------------------------------------------
// Apex-only screen — when someone clicks "Request access" on easymed.uz
// (no clinic context), there's nothing to join. Show only the create-clinic
// CTA so the next click opens the wizard, not the irrelevant staff form.
// ---------------------------------------------------------------------------
function showCreateClinicOnly() {
    const existing = document.getElementById('login-overlay');
    if (existing) existing.remove();

    const card = h('div', {
        style: {
            width: '420px', maxWidth: 'calc(100vw - 32px)',
            background: 'white', borderRadius: '16px', padding: '36px 30px',
            boxShadow: '0 24px 60px rgba(11,20,24,0.22)', display: 'flex',
            flexDirection: 'column', alignItems: 'center', gap: '18px', textAlign: 'center',
        },
    },
        h('div', {
            style: {
                width: '56px', height: '56px', borderRadius: '14px',
                background: 'linear-gradient(135deg, var(--primary-600, #355c7d), var(--primary-800, #213a50))',
                display: 'grid', placeItems: 'center', color: 'white',
            },
            html: '<svg viewBox="0 0 24 24" fill="none" stroke="white" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" width="28" height="28"><path d="M4 12 L8 12 L10 6 L12 18 L14 9 L16 12 L20 12"/></svg>',
        }),
        h('div', null,
            h('div', { style: { fontSize: '22px', fontWeight: 800, color: 'var(--ink-900)', letterSpacing: '-0.01em' } }, 'Open your clinic'),
            h('div', { style: { fontSize: '13.5px', color: 'var(--ink-500)', marginTop: '8px', lineHeight: '1.5' } },
                'Pick a name, get your own subdomain at ',
                h('strong', null, '<your-clinic>.easymed.uz'),
                ', and start a 7-day free trial. No card required.'),
        ),
        h('button', {
            type: 'button', class: 'btn btn-primary',
            style: { width: '100%', justifyContent: 'center', height: '46px', fontSize: '15px', fontWeight: '700' },
            onclick: () => {
                if (typeof window.openClinicSignup === 'function') {
                    window.openClinicSignup();
                } else {
                    window.location.href = 'https://easymed.uz/';
                }
            },
        }, 'Create my clinic →'),
        h('button', {
            type: 'button', class: 'btn btn-outline',
            style: { width: '100%', justifyContent: 'center', height: '40px', fontSize: '13px' },
            onclick: () => showLogin(),
        }, 'Back to sign in'),
        h('div', { style: { fontSize: '12px', color: 'var(--ink-500)', marginTop: '4px', lineHeight: '1.45' } },
            'Already on a clinic? Sign in at ',
            h('strong', null, '<your-slug>.easymed.uz'),
            ' instead.'),
    );

    const overlay = h('div', {
        id: 'login-overlay',
        style: {
            position: 'fixed', inset: '0', zIndex: '9999',
            display: 'grid', placeItems: 'center',
            background: 'linear-gradient(160deg, #e7ebee, #f3f5f7)',
        },
    }, card);

    document.body.appendChild(overlay);
}

// ---------------------------------------------------------------------------
// Pending-review screen — shown when a clinic logs in before its license
// and certificate have been approved in the Platform Console.
// ---------------------------------------------------------------------------
function showPendingReview(clinic) {
    const existing = document.getElementById('login-overlay');
    if (existing) existing.remove();
    const status = clinic.verification_status;

    const titleMap = {
        pending_documents: 'Upload your documents to continue',
        pending_review:    'Your clinic is under review',
        rejected:          'Application not approved',
    };
    const bodyMap = {
        pending_documents: 'We received your signup but no license / certificate files are on file yet. Please re-open the signup wizard to upload them, or contact support if you think this is a mistake.',
        pending_review:    'Thanks — we received your license and certificate. Our review team is checking them now and will email you (and ping your Telegram if you provided one) as soon as your workspace is open. Usually within 24 hours.',
        rejected:          'Unfortunately we could not verify the documents you submitted. Please contact us so we can sort this out together.',
    };

    const card = h('div', {
        style: {
            width: '460px', maxWidth: 'calc(100vw - 32px)',
            background: 'white', borderRadius: '16px', padding: '36px 32px',
            boxShadow: '0 24px 60px rgba(11,20,24,0.22)', display: 'flex',
            flexDirection: 'column', alignItems: 'center', gap: '14px', textAlign: 'center',
        },
    },
        h('div', {
            style: {
                width: '64px', height: '64px', borderRadius: '16px',
                background: status === 'rejected' ? '#fff0f0' : '#fffbe6',
                color: status === 'rejected' ? '#c83434' : '#a07810',
                display: 'grid', placeItems: 'center', fontSize: '28px', fontWeight: '700',
            },
        }, status === 'rejected' ? '!' : '⏱'),
        h('div', null,
            h('div', { style: { fontSize: '22px', fontWeight: 800, color: 'var(--ink-900)', letterSpacing: '-0.01em' } }, titleMap[status] || 'Account pending'),
            h('div', { style: { fontSize: '13px', color: 'var(--ink-500)', marginTop: '10px', lineHeight: '1.6' } }, bodyMap[status] || ''),
        ),
        clinic.rejection_reason
            ? h('div', { style: { background: '#fff0f0', color: '#7a1a1a', padding: '12px 14px', borderRadius: '10px', fontSize: '13px', width: '100%', lineHeight: '1.45', textAlign: 'left' } },
                h('strong', null, 'Reason: '),
                clinic.rejection_reason,
              )
            : null,
        h('a', {
            href: 'mailto:hello@easymed.uz?subject=' + encodeURIComponent('Clinic verification — ' + (clinic.name || clinic.slug)),
            class: 'btn btn-primary',
            style: { width: '100%', justifyContent: 'center', height: '44px', fontSize: '14px', textDecoration: 'none', marginTop: '6px' },
        }, 'Contact support'),
        h('button', {
            type: 'button', class: 'btn btn-outline',
            style: { width: '100%', justifyContent: 'center', height: '40px', fontSize: '13px' },
            onclick: () => { window.location.href = 'https://easymed.uz/'; },
        }, 'Back to easymed.uz'),
    );

    const overlay = h('div', {
        id: 'login-overlay',
        style: {
            position: 'fixed', inset: '0', zIndex: '9999',
            display: 'grid', placeItems: 'center',
            background: 'linear-gradient(160deg, #e7ebee, #f3f5f7)',
        },
    }, card);
    document.body.appendChild(overlay);
}

// ---------------------------------------------------------------------------
// First-login force-reset screen — rendered once per user, right after
// their first successful sign-in with the temp password from migration 032.
// Locked from being skipped: closes only on successful password update,
// then drops into onAuthed() as if they'd logged in normally.
// ---------------------------------------------------------------------------
function showFirstLoginReset(user) {
    const existing = document.getElementById('login-overlay');
    if (existing) existing.remove();

    const errEl = h('div', { style: { color: 'var(--crit-700)', fontSize: '12.5px', minHeight: '16px', textAlign: 'center' } });
    const newPwd  = h('input', { type: 'password', placeholder: 'New password (min 8 characters)', autocomplete: 'new-password', style: loginInputStyle() });
    const confirm = h('input', { type: 'password', placeholder: 'Repeat new password',            autocomplete: 'new-password', style: loginInputStyle() });
    const btn = h('button', {
        type: 'submit', class: 'btn btn-primary',
        style: { width: '100%', justifyContent: 'center', height: '40px', fontSize: '14px' },
    }, 'Set new password');

    const submit = async () => {
        errEl.textContent = '';
        if (newPwd.value !== confirm.value) {
            errEl.textContent = 'Passwords do not match.';
            confirm.focus(); confirm.select();
            return;
        }
        if ((newPwd.value || '').length < 8) {
            errEl.textContent = 'Use at least 8 characters.';
            newPwd.focus(); newPwd.select();
            return;
        }
        btn.disabled = true;
        try {
            const res = await completeFirstLoginReset(newPwd.value);
            if (res.error) { errEl.textContent = res.error; return; }
            const overlay = document.getElementById('login-overlay');
            if (overlay) overlay.remove();
            await onAuthed(user);
        } catch (e) {
            console.error('[first-login reset]', e);
            errEl.textContent = 'Reset failed — ' + (e.message || e);
        } finally {
            btn.disabled = false;
        }
    };

    const form = h('form', {
        onsubmit: (e) => { e.preventDefault(); submit(); },
        style: { display: 'flex', flexDirection: 'column', gap: '12px', width: '100%' },
    }, newPwd, confirm, btn, errEl);

    const card = h('div', {
        style: {
            width: '380px', maxWidth: 'calc(100vw - 32px)',
            background: 'white', borderRadius: '16px', padding: '28px 26px',
            boxShadow: '0 24px 60px rgba(11,20,24,0.22)', display: 'flex',
            flexDirection: 'column', alignItems: 'center', gap: '16px',
        },
    },
        h('div', {
            style: {
                width: '52px', height: '52px', borderRadius: '14px',
                background: 'linear-gradient(135deg, var(--primary-600, #355c7d), var(--primary-800, #213a50))',
                display: 'grid', placeItems: 'center', color: 'white',
            },
            html: '<svg viewBox="0 0 24 24" fill="none" stroke="white" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" width="26" height="26"><rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/></svg>',
        }),
        h('div', { style: { textAlign: 'center' } },
            h('div', { style: { fontSize: '18px', fontWeight: 700, color: 'var(--ink-900)' } }, 'Set your password'),
            h('div', { style: { fontSize: '12.5px', color: 'var(--ink-500)', marginTop: '4px', lineHeight: '1.5' } },
                'Signed in as ', h('b', null, user.username || user.full_name || ''),
                '. Replace the temporary password to continue.'),
        ),
        form,
    );

    const overlay = h('div', {
        id: 'login-overlay',
        style: {
            position: 'fixed', inset: '0', zIndex: '9999',
            display: 'grid', placeItems: 'center',
            background: 'linear-gradient(160deg, #e7ebee, #f3f5f7)',
        },
    }, card);

    document.body.appendChild(overlay);
    setTimeout(() => newPwd.focus(), 0);
}

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------
async function boot() {
    setStatus('connecting', true);
    pingSupabase().then(ok => setStatus(ok ? 'connected' : 'notConnected', ok));

    // Resolve which clinic this subdomain belongs to (sets window.CLINIC).
    // Await this so we can gate login on the clinic's verification state.
    const { slug, clinic } = await initClinicContext(supabase);
    const sub = document.querySelector('.brand-sub');
    if (sub) {
        if (clinic?.name) sub.textContent = clinic.name;
        else if (slug)    sub.textContent = slug;
    }

    const userRow = await rehydrateUserFromSession();
    if (!userRow) { showLogin(); return; }

    // MODEL_A_VERIFY_V1 — let an un-verified clinic into its OWN private workspace; only a
    // REJECTED clinic is blocked at the door. A non-blocking banner (renderVerificationBanner)
    // handles the license upload; going public on Symptex / accepting patient bookings stays gated
    // on verification elsewhere (medcore verified+active + platform-approved publication).
    if (slug && clinic && clinic.verification_status === 'rejected' && !userRow.is_super_admin) {
        await signOutAndShowPendingReview(clinic);
        return;
    }

    await onAuthed(userRow);   // also paints the bell and banners (EASYMED_REVIEW client-shell-11)
}

async function signOutAndShowPendingReview(clinic) {
    try { await supabase.auth.signOut(); } catch {}
    showPendingReview(clinic);
}

// Called after a successful login OR session rehydrate. Sets the actor,
// resolves their permissions, then starts the app shell. Supabase Auth
// persists its own session under the storageKey set in js/supabase.js;
// nothing for us to save here.
async function onAuthed(userRow) {
    window.CURRENT_USER = userRow;
    // CLINIC_AFTER_LOGIN_V1 — boot() resolves the clinic BEFORE the session
    // exists, and /api/rpc is behind requireAuth, so on a fresh login that call
    // 401s and window.CLINIC is parked at null. Logging in through the form does
    // NOT reload the page (submit → onAuthed), so nothing ever asked again and
    // every screen gated on currentClinicId() stayed broken for the whole
    // session — lab-settings says so out loud, right after a laborant saves a
    // panel. This is the one place all three entries converge (login submit,
    // first-login reset, boot-with-session), so it is the only place that can
    // fix all three. No-op when the clinic already resolved.
    await ensureClinicContext(supabase);
    // Clinic-global document branding, and the company ИНН / legal name the
    // printed forms carry (COMPANY_REQUISITES_V1). Both need a session, so they
    // are read here, after login, not at boot: a fresh login never reloads the
    // page, and a boot-time read skipped them for the whole session.
    loadDocBrandingAsync().catch(() => {});
    await initBranchContext(supabase, userRow);
    // NAV_VISIBILITY_V1 — список выключенных разделов нужен ДО первой отрисовки
    // сайдбара, иначе меню мигнёт полным составом и схлопнется.
    // Каталог отдаём экрану настроек отсюда: импортировать NAV оттуда нельзя,
    // admin.js сам импортирует экраны — вышел бы круг.
    setNavCatalog(NAV);
    await loadNavVisibility();
    state.user = actorFromUser(userRow);
    await applyActorPermissions(state.user);
    startApp();
    // EASYMED_REVIEW client-shell-11 — the bell and banners are painted here, not in
    // boot(): a login through the form or the first-login reset never reloads the page,
    // so a boot-only call left them missing until F5. Not awaited, as before.
    if (!userRow.is_super_admin) {
        renderNotifications(window.CLINIC).catch((e) => console.warn('[notifications]', e));   // NOTIF_CENTER_V1 — unified bell + dismissible banners
    }
}

// SIDEBAR_COLLAPSE_V1 — chevron collapses the global left nav; the floating
// re-open button restores it. Wired once; state persisted to localStorage.
function wireSidebarCollapse() {
    const app = document.querySelector('.app');
    if (!app || app._sbCollapseWired) return;
    app._sbCollapseWired = true;
    const setCollapsed = (on) => {
        app.classList.toggle('sidebar-collapsed', on);
        try { localStorage.setItem('easymed_sidebar_collapsed', on ? '1' : '0'); } catch (_) {}
    };
    // TABLET_NAV_V1 — на узком экране (≤1024px) меню — выдвижная панель, её
    // открывает #nav-open в полосе вкладок. Стрелка и знак в шапке панели
    // там закрывают её, а не сворачивают колонку в рейку.
    const drawer = wireNavDrawer({
        app,
        sidebar: document.getElementById('app-sidebar'),
        opener: document.getElementById('nav-open'),
        scrim: document.getElementById('nav-scrim'),
        // Экран под открытой панелью (вместе с полосой вкладок) — inert.
        inertTargets: [document.querySelector('.app > .main')],
        onModeChange: () => applyStoredCollapse(app),
    });
    const toggle = () => {
        if (isNarrowViewport()) { drawer?.close(); return; }
        setCollapsed(!app.classList.contains('sidebar-collapsed'));
    };
    // APP_RELOAD_BTN_V1 — the topbar reload button is wired here (not via inline
    // onclick, which the CSP blocks) so it works in standalone/app mode.
    document.getElementById('topbar-reload')?.addEventListener('click', () => location.reload());
    // Chevron collapses; the logo toggles (and is the only control left on the rail).
    document.getElementById('sidebar-toggle')?.addEventListener('click', () => {
        if (isNarrowViewport()) { drawer?.close(); return; }
        setCollapsed(true);
    });
    const logo = document.getElementById('sidebar-logo');
    if (logo) {
        logo.addEventListener('click', toggle);
        logo.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); } });
    }
}

// Renders the app shell for the now-authenticated actor.
function startApp() {
    // EASYMED_REVIEW client-shell-8 — merge, not replace: refreshNav and renderSidebar
    // were put here at module load, and «Разделы меню» / the Telegram chat call them.
    window.easymed = Object.assign(window.easymed || {}, { state, supabase, navigate });
    // LICENSE_V1 — заслон активации отключён (activation lock disabled).
    if (false) installLicenseGuard({
        isAdmin: !!(state.user && state.user.is_admin),
        onNavigate: navigate,
        onLogout: async () => { try { await supabase.auth.signOut(); } catch (_) {} location.reload(); },
    }).catch((e) => console.warn('[license]', e));
    paintUserCard();
    wireSidebarCollapse();   // SIDEBAR_COLLAPSE_V1
    searchEl?.addEventListener('keydown', (e) => { if (e.key === 'Enter') navigate('patients'); });

    // Apply the current language to anything painted statically (search
    // placeholder), wire the language switcher buttons, and re-render
    // language-sensitive chrome whenever the user switches.
    applyTopbarLang();
    wireLangSwitcher();
    wireUserPopover();
    renderBranchPicker(document.getElementById('branch-picker'));
    onLangChange(() => {
        applyTopbarLang();
        renderSidebar();
        renderCrumbs();
        setStatus(_lastStatusKey, _lastStatusOk);
        paintVersion(document.getElementById('app-version'));   // APP_VERSION_V1 — меню пользователя само не перерисовывается
        for (const tab of state.tabs) { try { renderViewInto(tab); } catch (e) { console.warn('[lang] re-render', e); } }   // LANG_RERENDER_V1 — navigate() no-ops on open tabs, so re-render them directly
    });
    onBranchChange(() => {
        // BRANCH_RERENDER_V1 — re-render every OPEN tab so the branch filter actually
        // re-applies. navigate(state.view) no-ops on an already-open tab (see ~L171
        // "Tab already open? Just switch — never re-render"), which left lists showing
        // the previously-selected branch's data after the FILIAL picker changed.
        for (const tab of state.tabs) { try { renderViewInto(tab); } catch (e) { console.warn('[branch] re-render', e); } }
    });

    let last = loadRoute();
    if (last === 'procurement') last = 'inventory';   // PROCUREMENT_LISTS_V1
    const valid = last && (CRUMBS[last] || PLACEHOLDERS.has(last) || last.startsWith('settings') || last.startsWith('report'));
    let target = valid ? last : firstAllowedView();
    if (!isRouteAllowed(target)) target = firstAllowedView();
    navigate(target);

    // Load roles (for the super-admin "View as" switcher) then render the
    // footer account controls (switcher + logout). loadRolesForPreview fails
    // soft, so the .then always runs and the logout button always appears.
    // FIN_ROLE_V1 — роли читает только супер-админ: переключатель только у него,
    // а таблица roles открыта лишь ALL_STAFF — финансист (и медпред) получали бы
    // 403 от /api/db на каждом старте. Кнопки аккаунта рисуются всем.
    (state.user && state.user.is_super_admin ? loadRolesForPreview() : Promise.resolve()).then(renderAccountControls);
}

function applyTopbarLang() {
    if (searchEl) searchEl.placeholder = t('topbar.search', searchEl.placeholder);
    // EASYMED_REVIEW client-shell-7 — admin.html writes this hint in Russian.
    const reload = document.getElementById('topbar-reload');
    if (reload) {
        reload.title = tr('Обновить приложение');
        reload.setAttribute('aria-label', tr('Обновить приложение'));
    }
    const langBox = document.getElementById('topbar-lang');
    if (langBox) {
        langBox.querySelectorAll('button[data-lang]').forEach(b =>
            b.classList.toggle('on', b.dataset.lang === getLang()));
    }
}

function wireLangSwitcher() {
    const box = document.getElementById('topbar-lang');
    if (!box) return;
    box.addEventListener('click', (e) => {
        const b = e.target.closest('button[data-lang]');
        if (b) setLang(b.dataset.lang);
    });
}

// Click the avatar pill in the topbar to reveal the View-as-role switcher +
// Log out. Click outside or press Escape to dismiss.
function wireUserPopover() {
    const btn = document.getElementById('user-card-btn');
    const pop = document.getElementById('user-popover');
    if (!btn || !pop) return;
    const close = () => { pop.hidden = true; btn.setAttribute('aria-expanded', 'false'); };
    const open  = () => { pop.hidden = false; btn.setAttribute('aria-expanded', 'true'); };
    btn.addEventListener('click', (e) => {
        e.stopPropagation();
        pop.hidden ? open() : close();
    });
    document.addEventListener('click', (e) => {
        if (pop.hidden) return;
        if (!pop.contains(e.target) && e.target !== btn && !btn.contains(e.target)) close();
    });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !pop.hidden) close(); });
}

boot().catch(e => {
    console.error('[EasyMed Light] boot failed:', e);
    setStatus('bootFailed', false);
    clear(viewRoot);
    viewRoot.appendChild(h('div', { class: 'error-state' }, 'Failed to boot — ', h('code', null, e.message)));
});


// PWA_V1 — register the service worker so EasyMed is installable («Открыть в приложении»).
if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
    try { window.addEventListener('load', () => { navigator.serviceWorker.register('/sw.js').catch(() => {}); }); } catch (e) {}
}
// PWA_INSTALL_FAB_V1 — a prominent, pulsating install button (the native address-bar icon is easy to miss).
if (typeof window !== 'undefined') {
    let __emInstallPrompt = null;
    const __emStandalone = () => !!(window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) || window.navigator.standalone === true;
    const __emDlSvg = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>';
    function __emShowInstall() {
        if (__emStandalone() || document.getElementById('em-install-btn')) return;
        const btn = document.createElement('button');
        btn.id = 'em-install-btn'; btn.type = 'button'; btn.className = 'em-install-fab';
        btn.title = tr('Установить EasyMed Light как приложение');   // EASYMED_REVIEW client-shell-7
        btn.innerHTML = __emDlSvg;
        const label = document.createElement('span');
        label.textContent = tr('Установить приложение');
        btn.appendChild(label);
        btn.addEventListener('click', async () => {
            if (!__emInstallPrompt) return;
            btn.disabled = true;
            try { __emInstallPrompt.prompt(); await __emInstallPrompt.userChoice; } catch (e) {}
            __emInstallPrompt = null; btn.remove();
        });
        (document.body || document.documentElement).appendChild(btn);
    }
    window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); __emInstallPrompt = e; __emShowInstall(); });
    window.addEventListener('appinstalled', () => { const b = document.getElementById('em-install-btn'); if (b) b.remove(); __emInstallPrompt = null; });
}
