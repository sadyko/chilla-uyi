// FIN_LEDGER_V1, FIN_SHIFT_V1, PAYROLL_V1, FIN_REPORTS_V1 — каждый модуль браузера,
// который поменял этот выпуск («Финансы», шаг 2), подключён с меткой ?v=fin2: браузер,
// державший код 1.2.0, берёт новый по новому адресу. Метка у модуля одна на все
// подключения — иначе браузер загрузит его дважды (два экземпляра, два состояния).
// Выпуск меняет модуль — сюда его, и метку в каждом подключении.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const JS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');   // public/js
const PUBLIC = path.dirname(JS);
const TAG = 'fin2';

const CHANGED = [
  'admin/i18n-strings.js', 'admin/i18n.js',
  'admin/views/finance.js', 'admin/views/finance-ops.js', 'admin/views/finance-shifts.js',
  'admin/views/finance-payroll.js', 'admin/views/finance-reports.js',
  'admin/views/cashier-desk.js', 'admin/views/reports-hub.js',
  'admin/views/employees.js', 'admin/views/consultation.js', 'admin/views/doctor-pay.js', 'admin/views/salary-money.js',
  // SALES_KPI_I18N_V1 — «KPI менеджеров»: шапка Excel и тосты на языке экрана.
  'admin/views/sales-kpi-report.js',
  // APP_VERSION_V1 — «Версия X»: новый модуль, «Настройки» и medreps.js, что подключает «Настройки».
  'admin/app-version.js', 'admin/views/settings-hub.js', 'admin/views/medreps.js',
  // LOGIN_LOCKED_V1 — auth.js и два вида, что его подключают (метка в подключении — правка модуля).
  'admin/auth.js', 'admin/views/employee-editor.js', 'admin/views/section-crud.js',
  // DEPOSIT_REFRESH_V1, CALC_BILL_RPC_V1 — карточка пациента и мастер калькулятора; остальные —
  // виды, что их подключают (и подключающие тех), потому что в них сменилась метка.
  'admin/views/patient-card.js', 'admin/views/service-picker-modal.js',
  'admin/views/service-workspace.js', 'admin/views/admission-modal.js', 'admin/views/patients.js',
  'admin/views/registration.js', 'admin/views/room-calendar.js', 'admin/views/visit-modal.js',
  'admin/views/crm.js', 'admin/views/funds.js', 'admin/views/ward-beds.js',
  // CONTRACT_PERIOD_YEAR_V1 — текст договора; остальные — модули, что его подключают
  // (метка в подключении — правка модуля), их подключает patient-card.js.
  'shared/contract-print.js', 'admin/contract-company.js',
  'admin/views/patient-contract.js', 'admin/views/patient-contracts.js',
  // RECEIPT_PAID_DEBT_V1 — кассовый чек при долге: шаблон чека (doc-variants.js) и раскладка
  // принятого по чекам (receipt-print.js); остальные — модули, что подключают их (и подключающие
  // тех), потому что в них сменилась метка: doc-render → doc-settings → экраны печати.
  'admin/views/receipt-print.js', 'admin/views/doc-variants.js', 'shared/doc-render.js',
  'admin/views/doc-settings.js', 'admin/print-branding.js', 'admin/views/admission-forms.js',
  'admin/views/baby-hourly.js', 'admin/views/docs-archive.js', 'admin/views/documents-settings.js',
  'admin/views/documents.js', 'admin/views/laboratory.js', 'admin/views/patient-documents.js',
  'admin/views/visit-wizard.js',
  // REPORT_TOTALS_V1 — «Цена» без итога (report-totals.js); остальные — модули, что его
  // подключают (и подключающие тех), потому что в них сменилась метка.
  'admin/views/report-totals.js', 'admin/views/reports-export.js', 'admin/views/reports.js',
  // EASYMED_REVIEW clinical-visits-queue-7/-10 — «Визиты» (новые сверху) и табло очереди
  // (приход по брони на операцию без номера).
  'admin/views/visits.js', 'admin/views/queue.js',
  // EASYMED_REVIEW doctor-workspace-3/-4 — окно выдачи товаров читает products; «Процедуры»
  // подключают его (метка в подключении — правка модуля).
  'admin/views/item-picker-modal.js', 'admin/views/procedures.js',
  // EASYMED_REVIEW lab-diagnostics-2/-5 — этикетка пробирки (экранирование кавычек);
  // laboratory.js (очередь читает число и норму) уже в списке выше. procurement.js тоже
  // подключает lab-barcode.js, но сам ниоткуда не подключается — поэтому его здесь нет.
  'admin/views/lab-barcode.js',
  // EASYMED_REVIEW lab-diagnostics-8/-10 — лоток «Необработанные» («Привязать» только без
  // заказа) и даты бланка по Ташкенту (lab-doc.js); lab-analyte-index.js подключает
  // lab-doc.js (метка в подключении — правка модуля). laboratory.js, patient-card.js и
  // patient-documents.js, что подключают их, уже в списке выше.
  'admin/views/lab-inbox.js', 'admin/views/lab-doc.js', 'admin/views/lab-analyte-index.js',
  // EASYMED_REVIEW inventory-procurement-1/-2/-4 — «Поставщики» (contact_name/notes),
  // «Принять» (пустая цена) и строки заказа на закупку в единице закупки;
  // inventory-sklad.js и inventory.js подключают их (метка в подключении — правка модуля).
  'admin/views/inventory-suppliers.js', 'admin/views/inventory-products.js', 'admin/views/inventory-docs.js',
  'admin/views/inventory-sklad.js', 'admin/views/inventory.js',
  // EASYMED_REVIEW inventory-procurement-10 — общие помощники «Закупок» («Выдача» по заявке,
  // «Кто» в Журнале); все пять видов, что их подключают, уже в списке выше.
  'admin/views/inventory-shared.js',
  // EASYMED_REVIEW crm-marketing-medreps-8/-9 — «Cust Dev» на en/uz (custdev.js, его подключает
  // crm.js из списка выше) и демо-данные «Колл-центра» (callcenter.js, подключает admin.js).
  'admin/views/custdev.js', 'admin/views/callcenter.js',
  // EASYMED_REVIEW telegram-7 — предпросмотр пуш-рассылки: кнопка без надписи
  // подписана «Подробнее», как её отправит сервер (подключает admin.js).
  'admin/views/telegram-settings.js',
  // EASYMED_REVIEW website-admin-4/-5 — «Заявки с сайта» (метка заметки по часам клиники)
  // и «Отчёт по сайту» («Все заявки» в UTC-днях, как KPI); оба подключает admin.js.
  'admin/views/website-requests.js', 'admin/views/website-report.js',
  // EASYMED_REVIEW website-admin-8 — заголовок хаба «Коммерческие инструменты» (PageHead
  // объектом); подключает admin.js.
  'admin/views/commercial-tools.js',
  // EASYMED_REVIEW settings-catalog-1/-3/-4 — «Импорт из Excel» (пустая ячейка не пишет
  // поверх карточки, сверка постранично) и окно услуги (стёртое поле — null, пустая цена).
  // Их подключают employees.js, section-crud.js, settings-hub.js, website-report.js (уже
  // в списке), procurement.js (сам ниоткуда не подключается) и admin.js.
  'admin/views/section-import-export.js', 'admin/views/services.js',
  // EASYMED_REVIEW client-shell-1/-4/-5 — слияние дублей через сервер и поиск дублей по всей
  // базе (data.js), вырезание <noscript> и других контейнеров (sanitize.js); остальные —
  // модули, что подключают data.js (метка в подключении — правка модуля), и подключающие их.
  // procurement.js тоже подключает data.js, но сам ниоткуда не подключается.
  'admin/data.js', 'admin/sanitize.js',
  'admin/views/cashback.js', 'admin/views/discounts-settings.js', 'admin/views/registrar-header.js',
  // EASYMED_REVIEW client-shell-6/-7 — поле телефона: местный номер из 9 цифр — узбекский
  // (phone-format.js), подсказка кнопки страны через tr() (phone-input.js). upgrade-modal.js
  // подключает phone-input.js, clinic-context.js — upgrade-modal.js (метка в подключении —
  // правка модуля); остальные подключающие уже в списке выше, procurement.js ниоткуда не подключается.
  'admin/phone-format.js', 'admin/phone-input.js', 'admin/upgrade-modal.js', 'admin/clinic-context.js',
  // EASYMED_REVIEW client-i18n-4 — окно «Курс доллара» показывает отказы сервера через
  // serverText (fx-window.js); его подключают cashier-desk.js и finance.js (уже в списке).
  'admin/views/fx-window.js',
  // SALARY_DISPENSE_V1 — окно «Выдать зарплату» (подключает finance-ops.js); общие помощники
  // «Операций» (finance-shared.js) и правило курса выплаты (payroll-shared.js), которые
  // подключают finance-ops.js, finance-payroll.js и само окно.
  'admin/views/finance-dispense.js', 'admin/views/finance-shared.js', 'admin/views/payroll-shared.js',
];
// i18n.js и раньше подключали и без метки (ui.js и другие виды): такой адрес браузер
// всё равно сверяет с сервером (NO_STALE_CODE_V1, server/app.js). Метку несёт
// подключение из admin.js.
const UNTAGGED_OK = new Set(['admin/i18n.js']);
// PATIENT_FORM_REUSE_V1 — форму пациента в CRM, «Фондах» и палатах берут из ОТДЕЛЬНОГО
// экземпляра registration.js: patientFormCard() зовёт resetState() на состоянии модуля
// (пол, фото, опекун), и общий с экраном регистрации экземпляр стёр бы его черновик.
// Поэтому у этих трёх подключений своя метка выпуска — и только у них.
const OWN_INSTANCE = {
  'admin/views/registration.js': {
    tag: 'fin2pf',
    by: ['admin/views/crm.js', 'admin/views/funds.js', 'admin/views/ward-beds.js'],
  },
};
const ownInstanceOk = (mod, x) => !!OWN_INSTANCE[mod]
  && x.tag === OWN_INSTANCE[mod].tag && OWN_INSTANCE[mod].by.includes(x.by);

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (['vendor', '__tests__', 'node_modules'].includes(e.name)) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (/\.m?js$/.test(e.name) && !/\.test\./.test(e.name)) out.push(p);
  }
  return out;
}

function importsOf() {
  const RE = /(?:from\s+|import\s*\(\s*)['"](\.{1,2}\/[^'"]+?\.m?js)(?:\?v=([\w.-]+))?['"]/g;
  const seen = new Map();   // модуль -> [{ by, tag }]
  for (const file of walk(JS)) {
    for (const m of fs.readFileSync(file, 'utf8').matchAll(RE)) {
      const target = path.relative(JS, path.resolve(path.dirname(file), m[1])).split(path.sep).join('/');
      if (!CHANGED.includes(target)) continue;
      if (!seen.has(target)) seen.set(target, []);
      seen.get(target).push({ by: path.relative(JS, file).split(path.sep).join('/'), tag: m[2] || null });
    }
  }
  return seen;
}

test('admin.html подключает admin.js с меткой выпуска', () => {
  const html = fs.readFileSync(path.join(PUBLIC, 'admin.html'), 'utf8');
  assert.match(html, new RegExp(`<script type="module" src="js/admin\\.js\\?v=${TAG}"></script>`));
});

test('каждый изменённый модуль подключён с ?v=fin2 — везде, где он подключён', () => {
  const seen = importsOf();
  const bad = [];
  for (const mod of CHANGED) {
    const list = seen.get(mod) || [];
    if (!list.some((x) => x.tag === TAG)) bad.push(`${mod}: нет подключения с ?v=${TAG}`);
    for (const x of list) {
      if (x.tag === TAG || (x.tag === null && UNTAGGED_OK.has(mod)) || ownInstanceOk(mod, x)) continue;
      bad.push(`${mod} <= ${x.by}: ${x.tag ? '?v=' + x.tag : 'без метки'}`);
    }
  }
  assert.deepEqual(bad, []);
});

test('форма пациента в CRM, «Фондах» и палатах — свой экземпляр registration.js, не общий с admin.js', () => {
  const mod = 'admin/views/registration.js';
  const list = importsOf().get(mod) || [];
  const { tag, by } = OWN_INSTANCE[mod];
  for (const f of by) {
    assert.deepEqual(list.filter((x) => x.by === f).map((x) => x.tag), [tag], `${f}: registration.js?v=${tag}`);
  }
  const shell = list.filter((x) => x.by === 'admin.js').map((x) => x.tag);
  assert.deepEqual(shell, [TAG], 'экран регистрации (admin.js) — со своей меткой выпуска');
});
