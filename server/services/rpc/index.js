// Registry of server-side RPC handlers. Each is (db, args, user) => result.
// The 25 legacy Postgres functions are ported per-module in later Phase-2
// slices (dispensing, discounts, queue numbers, …).
import { createInvoiceForVisit, recordPayment, recordPaymentSplit, markInvoiceDebt, changeUnpaidService, removeUnpaidService, refundPayment, createInvoiceForAdmission, removeAdmissionLineFromInvoice } from './billing.js';
import { receiveStock, dispenseItem, voidDispense, dispenseAdmissionItem, voidDispensedAdmissionItem } from './inventory.js';
import { dashboardForUser, reportGuard, websiteGuard } from './report-access.js';   // REPORT_ACCESS_V1 — сводка и отчёты по праву «Отчёты»
import { receiveStockLines, adjustStock, receivePurchaseOrder, approveRequisitionAndIssue, postStockCount, issueStockLines, importProductsExcel } from './procurement.js';
import { doctorSalaryDetail, reportsOverview, runReport, ownerReport } from './reports.js';
import { telegramDeeplinksList, telegramDeeplinkSave, telegramDeeplinkDelete } from './telegram-deeplinks.js';
import { labInboxList, labInboxAttach, labInboxDismiss, labInboxCount } from './lab-inbox.js';   // LIS_INGEST_V1
import { labDeviceCodes } from './lab-device-codes.js';   // LIS_DEVICE_CODES_V1
import { labDevicesList, labDeviceMapList, labDeviceMapSave, labDeviceMapDelete } from './lab-devices.js';   // LIS_DEVICES_V1
import { openCashShift, closeCashShift, cashShiftSummary, cashMove, shiftReport, cashierInvoices, voidInvoice, deleteInvoice } from './cashier.js';
import { admitPatient, dischargePatient, setBedStatus, requestAdmission, transferAdmission, setAdmissionDiscount, cancelAdmissionRequest } from './inpatient.js';
import { ensureVisit, moveBooking } from './visits.js';
import { patientBaseAggregates } from './patient-base.js';   // EASYMED_REVIEW clinical-visits-queue-3 — итоги «Базы пациентов»
import { mergePatients } from './patient-merge.js';   // EASYMED_REVIEW client-shell-1 — «Дубликаты → Объединить»
import { issueQueueNumbers, queueBoard } from './queue.js';
import { reservedNumbers, reserveQueueNumber, checkInReserved } from './queue-reservation.js';   // QUEUE_RESERVATION_V1
import { fundCaseCreate, fundCaseAttach, fundCaseReuseDoc, fundCaseRemoveDoc, fundCaseSetStage, fundCaseSetFund, fundCaseBoard, fundCaseGet } from './fund-cases.js';   // FUND_CASES_V1
import { createDeposit, acceptDeposit, cancelDeposit, refundDeposit, listDeposits, depositBalance,
  cashDeposit, cashDepositAttach, cashDepositsUnassigned, cashDepositCancel } from './deposits.js';   // DEPOSIT_V1, CASH_DEPOSIT_V1
import { documentsFeed } from './documents.js';   // DOCS_FEED_V1
import { getClinicBySlug } from './clinic.js';
import { callcenterReport } from './callcenter.js';
import { billAccommodation, unbillAccommodation, accommodationState } from './accommodation.js';
import { admissionHealth, updateAdmissionHealth } from './admission-health.js';   // ADMISSION_HEALTH_V1
import { saveBabyVitals } from './admission-baby.js';   // BABY_VITALS_V1
import { admissionForms, saveAdmissionForm } from './admission-forms.js';   // ADMISSION_FORMS_V1
import { babyHourly, saveBabyHourly } from './baby-hourly.js';   // BABY_HOURLY_V1
import { patientContracts, savePatientContract, deletePatientContract } from './patient-contracts.js';   // PATIENT_CONTRACTS_V1
import { bedBookings, createBedBooking, updateBedBooking, cancelBedBooking, arriveBedBooking } from './bed-bookings.js';   // BED_BOOKING_V1
import { setAdmissionDate } from './admission-date.js';   // ADMISSION_DATE_EDIT_V1   // ACCOMMODATION_AS_SERVICE_V1   // CALLCENTER_REPORT_V1
import { deleteService, serviceDeleteCheck, deleteDepartment, departmentDeleteCheck } from './catalog.js';   // SERVICE_DELETE_V1 + DEPARTMENT_CRUD_V1
import { saveLabResults } from './lab.js';   // LAB_SAVE_BATCH_V1
import { cashierReport } from './cashier-report.js';   // CASHIER_REPORT_V1
import { cashierMonthly } from './cashier-monthly.js';   // CASHIER_MONTHLY_V1
import { custdevBoard, custdevSave, custdevServices } from './custdev.js';   // CUSTDEV_V1
import { telegramSettingsGet, telegramSettingsSave, telegramTokenClear, telegramTestConnection, telegramLinksList, telegramLinkRevoke, telegramDeliveriesList, telegramStats, telegramBroadcastPreview, telegramBroadcastSend, telegramBroadcastStatus, telegramBroadcastHistory, telegramPushSend, telegramPushHistory, telegramChatsList, telegramChatMessages, telegramChatSend, telegramChatSendFile, telegramChatUnread, telegramFolderSave, telegramFolderSetChat, telegramChatLink } from './telegram.js';   // TELEGRAM_BOT_V1 / TELEGRAM_BROADCAST_V1 / TELEGRAM_CHAT_V1
import { navVisibilityGet, navVisibilitySave } from './nav-visibility.js';   // NAV_VISIBILITY_V1
import { websiteSettingsGet, websiteSettingsSave, websiteRequestsList, websiteRequestUpdate, websiteRequestToCrm, websiteCounts } from './website.js';   // WEBSITE_ADMIN_V1
import { websitePickLists, websiteContentList, websiteContentSave, websiteContentPublish, websiteContentDelete, websiteContentReorder } from './website-content.js';   // WEBSITE_ADMIN_V1 — контент сайта
import { websiteReport } from './website-report.js';   // WEBSITE_ADMIN_V1 (задача W3-3) — «Аналитика сайта»
import { salesKpiReport } from './sales-kpi.js';   // SALES_KPI_V1 — KPI менеджеров продаж
import { fundCaseDelete, fundCaseRestore, fundCaseDeletedList } from './fund-case-delete.js';   // FUND_CASE_DELETE_V1
import { medrepBoard, medrepAssignDoctor, medrepDoctorActivity, medrepDoctorDetail, medrepInternalReferrals, medrepDoctorStatement } from './medreps.js';   // MEDREPS_V1
import { partnerBotGet, partnerBotSave, partnerBotTest, partnerBotLinkRevoke } from './partner-bot.js';   // TELEGRAM_PARTNER_BOT_V1
import { fxRateFor, fxRatesList, fxRateSet, fxFetchNow, fxSettingsSave, fxRatesMonth } from './fx-rates.js';   // FX_RATE_V1, FX_DESK_V1
import { finSettingsGet, finStartSet, finOpeningsSave, finCategoriesList, finCategorySave, finEntriesList, finEntryCreate, finEntryVoid, finBalances, finCounterparties } from './finance.js';   // FIN_LEDGER_V1
import { finShiftsList, finShiftGet, finShiftReconcile, tillCategories } from './finance-shifts.js';   // FIN_SHIFT_V1
import { payrollMonthGet, payrollFill, payrollLineSave, payrollConfirm, payrollReopen, payrollPayoutCreate, payrollPayoutsCreate, payrollTermsSet, payrollLogList } from './payroll.js';   // PAYROLL_V1
import { finReport } from './finance-reports.js';   // FIN_REPORTS_V1 — «Финансы → Отчёты»
import { appVersion } from './app-version.js';   // APP_VERSION_V1 — «Версия X»

export const RPC = {
  // APP_VERSION_V1 — the running version (package.json of the code folder), any logged-in role.
  app_version:              (db, args, user) => appVersion(db, args, user),
  get_clinic_by_slug:       (db, args, user) => getClinicBySlug(db, args, user),
  callcenter_report:        reportGuard(callcenterReport),   // REPORT_ACCESS_V1
  // ACCOMMODATION_AS_SERVICE_V1 — проживание становится услугой по кнопке
  bill_accommodation:       (db, args, user) => billAccommodation(db, args, user),
  unbill_accommodation:     (db, args, user) => unbillAccommodation(db, args, user),
  accommodation_state:      (db, args, user) => accommodationState(db, args, user),
  set_admission_date:       (db, args, user) => setAdmissionDate(db, args, user),   // ADMISSION_DATE_EDIT_V1   // CALLCENTER_REPORT_V1
  create_invoice_for_visit: (db, args, user) => createInvoiceForVisit(db, args, user),
  record_payment:           (db, args, user) => recordPayment(db, args, user),
  record_payment_split:     (db, args, user) => recordPaymentSplit(db, args, user),
  mark_invoice_debt:        (db, args, user) => markInvoiceDebt(db, args, user),   // DEBT_BTN_V1
  change_unpaid_service:    (db, args, user) => changeUnpaidService(db, args, user),   // SVC_CHANGE_V1 — замена услуги + пересчёт счёта   // SPLIT_PAY_V1 — оплата двумя+ способами
  refund_payment:           (db, args, user) => refundPayment(db, args, user),   // CASHIER_REFUND_V1 — возврат оплаты (отрицательный платёж)
  receive_stock:            (db, args, user) => receiveStock(db, args, user),
  dispense_item:            (db, args, user) => dispenseItem(db, args, user),
  void_dispense:            (db, args, user) => voidDispense(db, args, user),
  dashboard_summary:        (db, args, user) => dashboardForUser(db, args, user),   // REPORT_ACCESS_V1 — без «Отчётов» без денег
  receive_stock_lines:      (db, args, user) => receiveStockLines(db, args, user),
  adjust_stock:             (db, args, user) => adjustStock(db, args, user),
  receive_purchase_order:        (db, args, user) => receivePurchaseOrder(db, args, user),          // PROC_P2 — book a delivery against a PO
  approve_requisition_and_issue: (db, args, user) => approveRequisitionAndIssue(db, args, user),    // PROC_P2 — issue a requisition from the pool
  post_stock_count:              (db, args, user) => postStockCount(db, args, user),                // PROC_P2 — reconcile a physical count
  issue_stock_lines:             (db, args, user) => issueStockLines(db, args, user),               // PROCUREMENT_REDESIGN_V1 — Выдача со склада
  import_products_excel:         (db, args, user) => importProductsExcel(db, args, user),           // PROCUREMENT_REDESIGN_V1 — Импорт из Excel
  reports_overview:         reportGuard(reportsOverview),   // REPORT_ACCESS_V1
  run_report:               reportGuard(runReport),         // REPORT_ACCESS_V1
  owner_report:             reportGuard(ownerReport),   // REPORTS_HUB_RU_V1 — «Отчёт владельца» charts
  open_cash_shift:          (db, args, user) => openCashShift(db, args, user),
  close_cash_shift:         (db, args, user) => closeCashShift(db, args, user),
  cash_shift_summary:       (db, args, user) => cashShiftSummary(db, args, user),
  cash_move:                (db, args, user) => cashMove(db, args, user),          // CASHIER_DESIGN_V2 — «Внести» / «Изъять»
  shift_report:             (db, args, user) => shiftReport(db, args, user),       // CASHIER_DESIGN_V2 — X-отчёт / история смены
  cashier_invoices:         (db, args, user) => cashierInvoices(db, args, user),   // CASHIER_DESIGN_V2 — «Приём оплат» list + chips
  // CUSTDEV_V1 — обзвон пациентов на следующий день после оплаты
  custdev_board:            (db, args, user) => custdevBoard(db, args, user),
  custdev_save:             (db, args, user) => custdevSave(db, args, user),
  custdev_services:         (db, args, user) => custdevServices(db, args, user),   // CUSTDEV_SERVICES_V1
  void_invoice:             (db, args, user) => voidInvoice(db, args, user),       // CASHIER_DESIGN_V2 — отмена счёта без денег
  delete_invoice:            (db, args, user) => deleteInvoice(db, args, user),   // INVOICE_DELETE_V1
  admit_patient:            (db, args, user) => admitPatient(db, args, user),
  discharge_patient:        (db, args, user) => dischargePatient(db, args, user),
  set_bed_status:           (db, args, user) => setBedStatus(db, args, user),

  // DAY_VISIT_V1 — a visit is one calendar day per patient; services land on
  // their date's visit. Find-or-create lives server-side so visit counts are
  // computed, never hand-managed.
  ensure_visit:              (db, args, user) => ensureVisit(db, args, user),
  // EASYMED_REVIEW clinical-visits-queue-6 — «Календарь записи»: перенос записи (время, день, врач).
  move_booking:              (db, args, user) => moveBooking(db, args, user),
  // EASYMED_REVIEW clinical-visits-queue-3 — «База пациентов»: визиты, последний визит,
  // регистратор, плательщик и баланс (депозит минус свой долг) одной выборкой на страницу.
  patient_base_aggregates:   (db, args, user) => patientBaseAggregates(db, args, user),
  // EASYMED_REVIEW client-shell-1 — «Пациенты → Дубликаты → Объединить»: все ссылки на
  // дубликат переходят к основной карте и дубликат удаляется — одной транзакцией. Только admin.
  merge_patients:            (db, args, user) => mergePatients(db, args, user),
  // QUEUE_TICKET_V1 — easymed's queue-number allocator (Postgres mig 122):
  // per-doctor for consultations, one shared number for a patient's labs,
  // doctor-or-room for procedures, per-apparatus for imaging. Idempotent.
  issue_queue_numbers:       (db, args, user) => issueQueueNumbers(db, args, user),
  // DEPOSIT_V1 — предоплата пациента: регистратура заводит, касса принимает.
  create_deposit:            (db, args, user) => createDeposit(db, args, user),
  accept_deposit:            (db, args, user) => acceptDeposit(db, args, user),
  cancel_deposit:            (db, args, user) => cancelDeposit(db, args, user),
  refund_deposit:            (db, args, user) => refundDeposit(db, args, user),   // DEPOSIT_REFUND_V1
  list_deposits:             (db, args, user) => listDeposits(db, args, user),
  deposit_balance:           (db, args, user) => depositBalance(db, args, user),
  // CASH_DEPOSIT_V1 — «Внести» → «Депозит пациента» в окне кассы; пациент необязателен,
  // депозит без пациента прикрепляют к пациенту потом.
  cash_deposit:              (db, args, user) => cashDeposit(db, args, user),
  cash_deposit_attach:       (db, args, user) => cashDepositAttach(db, args, user),
  cash_deposits_unassigned:  (db, args, user) => cashDepositsUnassigned(db, args, user),
  // EASYMED_REVIEW final-fix F1 — отменить депозит без пациента (ошиблись в сумме, отдали назад).
  cash_deposit_cancel:       (db, args, user) => cashDepositCancel(db, args, user),
  // QUEUE_BOARD_V1 — читающая сторона тех же номеров: доска «кто у кого
  // стоит» по назначениям за день. Доступ по выданному разделу 'queue'
  // (canViewSection), а не по списку ролей: раздел раздаётся в «Настройки →
  // Роли», как «Чат с пациентами».
  queue_board:               (db, args, user) => queueBoard(db, args, user),
  reserved_numbers:          (db, args, user) => reservedNumbers(db, args, user),   // QUEUE_RESERVATION_V1
  reserve_queue_number:      (db, args, user) => reserveQueueNumber(db, args, user),   // QUEUE_RESERVATION_V1
  fund_case_create:          (db, args, user) => fundCaseCreate(db, args, user),      // FUND_CASES_V1
  fund_case_attach:          (db, args, user) => fundCaseAttach(db, args, user),
  fund_case_reuse_doc:       (db, args, user) => fundCaseReuseDoc(db, args, user),
  fund_case_remove_doc:      (db, args, user) => fundCaseRemoveDoc(db, args, user),   // FUND_DOC_REMOVE_V1
  fund_case_set_stage:       (db, args, user) => fundCaseSetStage(db, args, user),
  fund_case_set_fund:        (db, args, user) => fundCaseSetFund(db, args, user),   // FUND_SET_FUND_V1
  fund_case_board:           (db, args, user) => fundCaseBoard(db, args, user),
  fund_case_get:             (db, args, user) => fundCaseGet(db, args, user),
  // FUND_CASE_DELETE_V1 — мягкое удаление заявки (не путать с этапом «Отказ»).
  fund_case_delete:          (db, args, user) => fundCaseDelete(db, args, user),
  fund_case_restore:         (db, args, user) => fundCaseRestore(db, args, user),
  fund_cases_deleted:        (db, args, user) => fundCaseDeletedList(db, args, user),
  medrep_board:              (db, args, user) => medrepBoard(db, args, user),          // MEDREPS_V1
  medrep_assign_doctor:      (db, args, user) => medrepAssignDoctor(db, args, user),
  medrep_doctor_activity:    (db, args, user) => medrepDoctorActivity(db, args, user),   // MEDREPS_ACTIVITY_V1
  medrep_doctor_detail:      (db, args, user) => medrepDoctorDetail(db, args, user),     // MEDREPS_DOCTOR_DETAIL_V1
  medrep_internal_referrals: (db, args, user) => medrepInternalReferrals(db, args, user),   // INTERNAL_REFERRALS_V1
  medrep_doctor_statement:   (db, args, user) => medrepDoctorStatement(db, args, user),     // INTERNAL_REFERRALS_PRINT_V1
  partner_bot_get:           (db, args, user) => partnerBotGet(db, args, user),          // TELEGRAM_PARTNER_BOT_V1
  partner_bot_save:          (db, args, user) => partnerBotSave(db, args, user),
  partner_bot_test:          (db, args, user) => partnerBotTest(db, args, user),
  partner_bot_link_revoke:   (db, args, user) => partnerBotLinkRevoke(db, args, user),
  check_in_reserved:         (db, args, user) => checkInReserved(db, args, user),   // QUEUE_RESERVATION_V1
  // DOCS_FEED_V1 - лента готовых документов по всей клинике: анализы,
  // диагностика и подписанные заключения одним списком с фильтрами.
  documents_feed:            (db, args, user) => documentsFeed(db, args, user),
  // SVC_UNPAID_REMOVE_V1 — patient-card trash: drop a service line + repair
  // its UNPAID invoice (shrink or delete) in one transaction.
  remove_unpaid_service:     (db, args, user) => removeUnpaidService(db, args, user),

  // DOCTOR_WORKSPACE_V1 — easymed's service-workspace RPC names (p_* args from
  // the original Postgres functions) mapped onto the local handlers above.
  dispense_visit_item:       (db, args, user) => dispenseItem(db, { product_id: args.p_item_id, quantity: args.p_qty, visit_id: args.p_visit_id, doctor_id: args.p_doctor_id ?? null }, user),
  void_dispensed_visit_item: (db, args, user) => voidDispense(db, { visit_service_id: args.p_line }, user),
  request_admission:         (db, args, user) => requestAdmission(db, { patient_id: args.p_patient_id, doctor_id: args.p_doctor_id ?? null, pathway: args.p_pathway, chief_complaint: args.p_chief_complaint ?? '', diagnosis: args.p_diagnosis ?? '' }, user),

  // BED_CONSOLE_V1 — стационарная консоль койки: выдача препаратов (easymed
  // p_* имена), счёт по госпитализации, перевод и скидка на проживание.
  dispense_admission_item:        (db, args, user) => dispenseAdmissionItem(db, { admission_id: args.p_admission_id, product_id: args.p_item_id, quantity: args.p_qty, doctor_id: args.p_doctor_id ?? null, billable: args.p_billable === undefined ? true : !!args.p_billable, note: args.p_note ?? null }, user),
  void_dispensed_admission_item:  (db, args, user) => voidDispensedAdmissionItem(db, { line_id: args.p_line }, user),
  create_invoice_for_admission:   (db, args, user) => createInvoiceForAdmission(db, args, user),
  remove_admission_line_from_invoice: (db, args, user) => removeAdmissionLineFromInvoice(db, args, user),   // BED_CONSOLE_V3 — «Из счёта»
  transfer_admission:             (db, args, user) => transferAdmission(db, args, user),
  set_admission_discount:         (db, args, user) => setAdmissionDiscount(db, args, user),
  admission_health:               (db, args, user) => admissionHealth(db, args, user),          // ADMISSION_HEALTH_V1
  update_admission_health:        (db, args, user) => updateAdmissionHealth(db, args, user),
  // BABY_VITALS_V1 — клетка листа наблюдения ребёнка. Чтение идёт в ответе
  // admission_health (поле baby_sheet).
  save_baby_vitals:               (db, args, user) => saveBabyVitals(db, args, user),
  // ADMISSION_FORMS_V1 — документы госпитализации: справка о состоянии ребёнка
  // и чек-лист матери после родов. Состав бланков — shared/admission-forms.js.
  admission_forms:                (db, args, user) => admissionForms(db, args, user),
  save_admission_form:            (db, args, user) => saveAdmissionForm(db, args, user),
  // BABY_HOURLY_V1 — почасовой лист наблюдения ребёнка (ведут, когда у ребёнка
  // есть проблемы). Состав строк — shared/baby-hourly.js.
  baby_hourly:                    (db, args, user) => babyHourly(db, args, user),
  save_baby_hourly:               (db, args, user) => saveBabyHourly(db, args, user),
  // PATIENT_CONTRACTS_V1 — договоры пациента: вкладка «Договоры» карты пациента.
  patient_contracts:              (db, args, user) => patientContracts(db, args, user),
  save_patient_contract:          (db, args, user) => savePatientContract(db, args, user),
  delete_patient_contract:        (db, args, user) => deletePatientContract(db, args, user),
  // BED_BOOKING_V1 — бронь койки: пациент + койка (или палата целиком) + даты заезда и выезда.
  bed_bookings:                   (db, args, user) => bedBookings(db, args, user),
  create_bed_booking:             (db, args, user) => createBedBooking(db, args, user),
  update_bed_booking:             (db, args, user) => updateBedBooking(db, args, user),
  cancel_bed_booking:             (db, args, user) => cancelBedBooking(db, args, user),
  arrive_bed_booking:             (db, args, user) => arriveBedBooking(db, args, user),

  // ADM_REQUEST_LIFECYCLE_V1 — «Отклонить заявку»: закрыть заявку на
  // госпитализацию, которая не будет выполнена. Без неё статус 'requested'
  // был тупиком: выйти из него не мог никто, и пациента больше нельзя было
  // направить в стационар. (Выполнение заявки делает admit_patient.)
  cancel_admission_request:       (db, args, user) => cancelAdmissionRequest(db, args, user),

  // SERVICE_DELETE_V1 — «Удалить услугу». Hard-deletes only a service with no
  // visit / invoice / admission / queue / lab / CRM history; anything used is
  // refused (409) and deactivated instead, so billing history keeps its names.
  service_delete_check:           (db, args, user) => serviceDeleteCheck(db, args, user),
  delete_service:                 (db, args, user) => deleteService(db, args, user),
  // DEPARTMENT_CRUD_V1 — удаление отделения идёт через RPC, а не через /api/db:
  // сначала проверка ссылок, потом удаление (см. catalog.js).
  department_delete_check:        (db, args, user) => departmentDeleteCheck(db, args, user),
  delete_department:              (db, args, user) => deleteDepartment(db, args, user),

  // LAB_SAVE_BATCH_V1 — вся панель одним запросом и одной транзакцией.
  // Заменяет цикл «HTTP-запрос на каждый показатель»: 29 обращений по сети
  // превращались в секунду ожидания, а обрыв связи посередине оставлял
  // половину бланка сохранённой.
  save_lab_results:               (db, args, user) => saveLabResults(db, args, user),

  // CASHIER_REPORT_V1 — «Отчёт кассира»: приход, расход и итог за ПЕРИОД
  // (в отличие от X-отчёта смены, который смотрит на одну смену).
  cashier_report:                 reportGuard(cashierReport),   // REPORT_ACCESS_V1
  cashier_monthly:                reportGuard(cashierMonthly),   // CASHIER_MONTHLY_V1
  // FX_RATE_V1 — курс доллара OFB. fx_fetch_now асинхронный (ходит на ofb.uz),
  // routes/rpc.js ждёт промис так же, как telegram_test_connection.
  fx_rate_for:                    (db, args, user) => fxRateFor(db, args, user),
  fx_rates_list:                  (db, args, user) => fxRatesList(db, args, user),
  fx_rate_set:                    (db, args, user) => fxRateSet(db, args, user),
  fx_fetch_now:                   (db, args, user) => fxFetchNow(db, args, user),
  fx_settings_save:               (db, args, user) => fxSettingsSave(db, args, user),
  fx_rates_month:                 (db, args, user) => fxRatesMonth(db, args, user),   // FX_DESK_V1 — окно «Курс доллара»
  // FIN_LEDGER_V1 — «Финансы»: дата начала, остатки на начало, статьи, операции,
  // остатки мест. Только администратор и финансист (finance/ledger.js requireFin).
  fin_settings_get:               (db, args, user) => finSettingsGet(db, args, user),
  fin_start_set:                  (db, args, user) => finStartSet(db, args, user),
  fin_openings_save:              (db, args, user) => finOpeningsSave(db, args, user),
  fin_categories_list:            (db, args, user) => finCategoriesList(db, args, user),
  fin_category_save:              (db, args, user) => finCategorySave(db, args, user),
  fin_entries_list:               (db, args, user) => finEntriesList(db, args, user),
  fin_entry_create:               (db, args, user) => finEntryCreate(db, args, user),
  fin_entry_void:                 (db, args, user) => finEntryVoid(db, args, user),
  fin_balances:                   (db, args, user) => finBalances(db, args, user),
  fin_counterparties:             (db, args, user) => finCounterparties(db, args, user),
  // FIN_SHIFT_V1 — «Финансы → Сверка смен» (админ, финансист) и статьи кассы для
  // окна «Внести» / «Изъять» (админ, кассир: список статей «Финансов» кассиру не выдан).
  fin_shifts_list:                (db, args, user) => finShiftsList(db, args, user),
  fin_shift_get:                  (db, args, user) => finShiftGet(db, args, user),
  fin_shift_reconcile:            (db, args, user) => finShiftReconcile(db, args, user),
  till_categories:                (db, args, user) => tillCategories(db, args, user),
  // PAYROLL_V1 — «Финансы → Зарплата»: месяц, «Заполнить», премия/удержание, подтверждение,
  // выплата (операция fin_entries) и «Условия» (пять полей сотрудника). Админ и финансист.
  payroll_month_get:              (db, args, user) => payrollMonthGet(db, args, user),
  payroll_fill:                   (db, args, user) => payrollFill(db, args, user),
  payroll_line_save:              (db, args, user) => payrollLineSave(db, args, user),
  payroll_confirm:                (db, args, user) => payrollConfirm(db, args, user),
  payroll_reopen:                 (db, args, user) => payrollReopen(db, args, user),
  payroll_payout_create:          (db, args, user) => payrollPayoutCreate(db, args, user),
  payroll_payouts_create:         (db, args, user) => payrollPayoutsCreate(db, args, user),   // SALARY_DISPENSE_V1 — «Выдать зарплату»
  payroll_terms_set:              (db, args, user) => payrollTermsSet(db, args, user),
  payroll_log_list:               (db, args, user) => payrollLogList(db, args, user),   // PAYROLL_LOG_V1 — «История»
  // FIN_REPORTS_V1 — «Финансы → Отчёты»: шесть видов отчёта, только admin и finance (requireFin внутри).
  fin_report:                     (db, args, user) => finReport(db, args, user),

  // TELEGRAM_BOT_V1 — раздел «Telegram-бот» в настройках: токен, режимы
  // выдачи, проверка связи. Только admin; сам токен наружу не отдаётся.
  // telegram_test_connection ходит в api.telegram.org — асинхронный RPC
  // (как и некоторые другие); routes/rpc.js ждёт промис.
  telegram_settings_get:          (db, args, user) => telegramSettingsGet(db, args, user),
  telegram_settings_save:         (db, args, user) => telegramSettingsSave(db, args, user),
  telegram_token_clear:           (db, args, user) => telegramTokenClear(db, args, user),
  telegram_test_connection:       (db, args, user) => telegramTestConnection(db, args, user),
  // Связанные чаты и журнал выдач: доступ по одному номеру телефона принят
  // осознанно, и «Отвязать» — то, чем клиника закрывает доступ, если номер
  // перешёл к другому человеку.
  // TELEGRAM_DEEPLINK_V1 — рекламные ссылки в бота.
  // LIS_INGEST_V1 — лоток результатов, не нашедших заказ.
  // LIS_DEVICE_CODES_V1 — коды, которые приборы уже присылали.
  lab_device_codes:               (db, args, user) => labDeviceCodes(db, args, user),
  // LIS_DEVICES_V1 — «Анализаторы»: кто на связи и что присылает.
  lab_devices_list:               (db, args, user) => labDevicesList(db, args, user),
  lab_device_map_list:            (db, args, user) => labDeviceMapList(db, args, user),
  lab_device_map_save:            (db, args, user) => labDeviceMapSave(db, args, user),
  lab_device_map_delete:          (db, args, user) => labDeviceMapDelete(db, args, user),
  lab_inbox_list:                 (db, args, user) => labInboxList(db, args, user),
  lab_inbox_attach:               (db, args, user) => labInboxAttach(db, args, user),
  lab_inbox_dismiss:              (db, args, user) => labInboxDismiss(db, args, user),
  lab_inbox_count:                (db, args, user) => labInboxCount(db, args, user),
  telegram_deeplinks_list:        (db, args, user) => telegramDeeplinksList(db, args, user),
  telegram_deeplink_save:         (db, args, user) => telegramDeeplinkSave(db, args, user),
  telegram_deeplink_delete:       (db, args, user) => telegramDeeplinkDelete(db, args, user),
  telegram_links_list:            (db, args, user) => telegramLinksList(db, args, user),
  telegram_link_revoke:           (db, args, user) => telegramLinkRevoke(db, args, user),
  telegram_deliveries_list:       (db, args, user) => telegramDeliveriesList(db, args, user),

  // TELEGRAM_BROADCAST_V1 — «Отчёты → Telegram-бот»: охват подключений и
  // рассылка сообщений пациентам. Отправка требует подтверждения числом
  // получателей, и это проверяется на сервере, а не только в диалоге.
  telegram_stats:                 (db, args, user) => telegramStats(db, args, user),
  telegram_broadcast_preview:     (db, args, user) => telegramBroadcastPreview(db, args, user),
  telegram_broadcast_send:        (db, args, user) => telegramBroadcastSend(db, args, user),
  telegram_broadcast_status:      (db, args, user) => telegramBroadcastStatus(db, args, user),
  telegram_broadcast_history:     (db, args, user) => telegramBroadcastHistory(db, args, user),
  // TELEGRAM_CHANNEL_PUSH_V1 — публикация в канал клиники. Второй асинхронный
  // RPC после telegram_test_connection: тоже ходит в сеть.
  telegram_push_send:             (db, args, user) => telegramPushSend(db, args, user),
  telegram_push_history:          (db, args, user) => telegramPushHistory(db, args, user),

  // TELEGRAM_CHAT_V1 — «Чат с пациентами» в левом меню. Единственные RPC бота,
  // которые НЕ admin-only: раздел выдаётся ролям, и его уровень (viewer /
  // editor) решает, читать переписку или ещё и отвечать в неё.
  telegram_chats_list:            (db, args, user) => telegramChatsList(db, args, user),
  telegram_chat_messages:         (db, args, user) => telegramChatMessages(db, args, user),
  telegram_chat_unread:           (db, args, user) => telegramChatUnread(db, args, user),
  telegram_chat_link:       (db, args, user) => telegramChatLink(db, args, user),   // TELEGRAM_ORPHAN_CHAT_V1
  doctor_salary_detail:     reportGuard(doctorSalaryDetail),   // DOCTOR_SALARY_DETAIL_V1
  telegram_chat_send:             (db, args, user) => telegramChatSend(db, args, user),
  telegram_chat_send_file:        (db, args, user) => telegramChatSendFile(db, args, user),   // TELEGRAM_CHAT_FILE_V1
  // TELEGRAM_CHAT_FOLDERS_V1 — папки чатов («Долги», «VIP»). Общие для клиники:
  // регистратура работает сменами, и личная папка исчезала бы вместе со сменой.
  telegram_folder_save:           (db, args, user) => telegramFolderSave(db, args, user),
  telegram_folder_set_chat:       (db, args, user) => telegramFolderSetChat(db, args, user),

  // WEBSITE_ADMIN_V1 — «Веб-сайт» в настройках: публичный контент и заявки.
  // NAV_VISIBILITY_V1 — какие разделы меню клиника показывает. Читают все
  // вошедшие (сайдбар рисуется у каждого), меняет только администратор.
  nav_visibility_get:             (db, args, user) => navVisibilityGet(db, args, user),
  nav_visibility_save:            (db, args, user) => navVisibilitySave(db, args, user),
  website_settings_get:           (db, args, user) => websiteSettingsGet(db, args, user),
  website_settings_save:          (db, args, user) => websiteSettingsSave(db, args, user),
  // WEBSITE_ADMIN_V1 — «Входящие заявки»: список/фильтры, триаж, конверсия в
  // CRM-лид и бейдж «новых» для левого меню.
  website_requests_list:          (db, args, user) => websiteRequestsList(db, args, user),
  website_request_update:         (db, args, user) => websiteRequestUpdate(db, args, user),
  website_request_to_crm:         (db, args, user) => websiteRequestToCrm(db, args, user),
  website_counts:                 (db, args, user) => websiteCounts(db, args, user),
  // WEBSITE_ADMIN_V1 — карточки врачей/услуг/отделений/отзывов/FAQ на сайте:
  // списки ЕРП-кандидатов, CRUD оверлея, публикация и ручной порядок.
  website_pick_lists:             (db, args, user) => websitePickLists(db, args, user),
  website_content_list:           (db, args, user) => websiteContentList(db, args, user),
  website_content_save:           (db, args, user) => websiteContentSave(db, args, user),
  website_content_publish:        (db, args, user) => websiteContentPublish(db, args, user),
  website_content_delete:         (db, args, user) => websiteContentDelete(db, args, user),
  website_content_reorder:        (db, args, user) => websiteContentReorder(db, args, user),
  // WEBSITE_ADMIN_V1 (задача W3-3) — «Аналитика сайта»: KPI/график/разрезы за
  // период. Доступ любому авторизованному (правило W3-R5, см. website-report.js).
  website_report:                 websiteGuard(websiteReport),   // REPORT_ACCESS_V1 — по разделу «Веб-сайт»
  // SALES_KPI_V1 — «Отчёты → KPI менеджеров продаж»: деньги, реально
  // полученные кассой за период, приписанные тому, кто завёл пациента.
  sales_kpi_report:               (db, args, user) => salesKpiReport(db, args, user),
};

export function getRpc(name) {
  return Object.prototype.hasOwnProperty.call(RPC, name) ? RPC[name] : null;
}
