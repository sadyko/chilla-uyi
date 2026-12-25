import { FIN_ROLES } from '../services/roles.js';

// CALLCENTER_ROLE_V1 — 'callcenter' joins the staff READ set like every other
// role: the CRM board needs patients, users and services, and the app shell
// loads reference tables for whoever is logged in. What makes the role narrow
// is its WRITE grants (the CRM pair plus the patient card it registers), not a
// bespoke read surface.
const ALL_STAFF = ['admin','registrar','doctor','cashier','lab','nurse','inventory','callcenter','fund_manager'];   // FUND_CASES_V1 — форма регистрации читает справочники
// FIN_ROLE_V1 — финансист в ALL_STAFF НЕ входит: таблицы пациентов через /api/db
// ему закрыты. Он читает только то, что оболочка (admin.js и её помощники) грузит
// у любого вошедшего: users и role_permissions (права), doc_settings, doc_branding
// и companies (шапка клиники), user_branches и branches (филиалы, фильтр отчётов).
// ФИО, карту (МРН) и телефон пациента он видит только в денежных отчётах «Отчётов»,
// как кассир: счета и долги, детализация «Зарплаты врачей» (doctor_salary_detail),
// детализация направлений (referral_detail), строки выручки (total_revenue) —
// решение владельца, 2026-12-24. Медицинские данные и списки пациентов и визитов
// закрыты: старые выборки run_report (visits, patients, …) отдаются только тому,
// кто читает их таблицы здесь (reports.js runReport).
const SHELL_READERS = [...ALL_STAFF, 'finance'];

// MEDICAL_READERS_V1 — кто читает медицинские данные через /api/db: результаты
// анализов, диагнозы (patient_conditions), документы визитов, заключение визита,
// аллергии и хронические болезни. Склад, колл-центр и менеджер фондов остаются в
// ALL_STAFF ради справочников и карточки пациента (ФИО, телефон), но медицинского
// экрана у них нет — анализ на ВИЧ им не нужен. Кассир остаётся: роль по умолчанию
// открывает ему «Пациенты» (карту пациента целиком); сузить и его — решение владельца.
const MEDICAL_READERS = ['admin','registrar','doctor','cashier','lab','nurse'];

// COLUMN_GUARD_V1 — `read.guard`: колонка, которую видят не все читатели таблицы.
// Читателю вне `roles` колонка приходит как null (строка та же, экраны, что её
// перечисляют, не ломаются), а со `strip` — JSON-массив без этих ключей в каждой
// записи. `self: 'id'` — свою строку (id = id вошедшего) читатель видит целиком.
// Сортировать и фильтровать по закрытой колонке такому читателю нельзя.
// Правило: кто правит колонку (write.update), тот её и читает — иначе пустое
// значение вернулось бы в базу поверх настоящего (тест db-medical-readers).
const MEDICAL_COLUMN = { roles: MEDICAL_READERS };
// PAY_TERMS_GUARD_V1 — оклад, процент, KPI и ставки — данные «Финансов» (зарплатные
// RPC открыты только FIN_ROLES). Свои условия врач видит в «Моём дашборде».
const PAY_TERMS = { roles: FIN_ROLES, self: 'id' };
// service_rates нужен всем: мастер записи, CRM и стационар выбирают по нему, кто
// делает услугу и по какой своей цене (price). Ставка врача (pct, fix; percentage —
// старое имя pct, fixed — имя суммы у referral_rates) — нет.
const PAY_RATES = { roles: FIN_ROLES, self: 'id', strip: ['pct', 'percentage', 'fix', 'fixed'] };

export const REGISTRY = {
  // CRM_V1 (mig 044) — журнал обращений; конверсия в пациента выставляет
  // patient_id + status 'converted' (обычный /api/db, денег нет).
  crm_requests: {
    read:  { roles: ALL_STAFF, columns: ['id','full_name','phone','source','note','status','patient_id','assigned_to','created_by','created_at','updated_at','service_id','scheduled_date'] },   // service_id: CRM_V3 (045); scheduled_date: CRM_V7 (047)
    // CALLCENTER_ROLE_V1 — running this board IS the call centre's job. Deleting
    // a request stays admin-only: the operator closes a lead by status, and the
    // journal is what the clinic audits calls with.
    write: { insert: { roles: ['admin','registrar','callcenter'], columns: ['full_name','phone','source','note','status','assigned_to','created_by','service_id','patient_id','scheduled_date'] },   // patient_id: CRM_V5; scheduled_date: CRM_V7
             update: { roles: ['admin','registrar','callcenter'], columns: ['full_name','phone','source','note','status','patient_id','assigned_to','service_id','scheduled_date'] },
             delete: { roles: ['admin'] } },
    filters: ['id','status','source','phone','full_name','created_at','patient_id','scheduled_date'],
    embed:   { patients: { table:'patients', fk:'patient_id', columns:['id','full_name','mrn'] },
               users:    { table:'users',    fk:'assigned_to', columns:['id','full_name'] },
               services: { table:'services', fk:'service_id',  columns:['id','name','price'] } },
  },

  // CRM_MULTI_SERVICE_V1 (mig 057) — the services a call-centre request covers,
  // one row per service with its OWN date. The registrar's prefill reads this
  // table; crm_requests.service_id/scheduled_date remain only as a mirror of the
  // first line for the kanban card and the Excel export.
  crm_request_services: {
    // doctor_id: CRM_LINE_DOCTOR_V1 (mig 058) — a service that requires a doctor
    // is booked WITH one; the registrar's prefill carries it into the смета.
    read:  { roles: ALL_STAFF, columns: ['id','request_id','service_id','scheduled_date','status','note','doctor_id','created_at'] },
    // CALLCENTER_ROLE_V1 — «Сохранить и записать» writes the dated lines here,
    // and re-booking cancels the superseded ones by UPDATE, so the call centre
    // needs insert+update. It never deletes: saveLines() cancels, so that a line
    // the registrar already closed survives an edit of the request.
    write: { insert: { roles: ['admin','registrar','callcenter'], columns: ['request_id','service_id','scheduled_date','status','note','doctor_id'] },
             update: { roles: ['admin','registrar','callcenter'], columns: ['service_id','scheduled_date','status','note','doctor_id'] },
             delete: { roles: ['admin','registrar'] } },
    filters: ['id','request_id','service_id','scheduled_date','status','doctor_id'],
    embed:   { services: { table:'services', fk:'service_id', columns:['id','name','price','requires_doctor'] },
               users:    { table:'users',    fk:'doctor_id',  columns:['id','full_name','specialty'] },
               crm_requests: { table:'crm_requests', fk:'request_id', columns:['id','patient_id','full_name','phone','status'] } },
  },

  patients: {
    // PATIENTS_SECTION_V1 (mig 034) — marital/emergency-relation/insurance
    // columns + writable mrn/active/registration_date so easymed's Settings →
    // Пациенты section (full form + Excel import) round-trips every field.
    // PATIENT_PASSPORT_V1 (mig 109) - passport_number / passport_issued_by feed the patient agreement.
    read:   { roles: ALL_STAFF, columns: ['id','mrn','full_name','first_name','last_name','middle_name',
              'date_of_birth','gender','blood_type','phone','email','national_id','address','nationality',
              'occupation','emergency_contact_name','emergency_contact_phone','allergies','chronic_conditions',
              'branch_id','primary_doctor_id','payer_id','referral_source_id','notes','photo_url','active',
              'registration_date','created_by','created_at','updated_at',
              'marital_status','emergency_contact_relation','payer_policy_id','insurance_policy_number','insurance_expiry_date',
                'passport_number','passport_issued_by',
                'phone_secondary','language','country','region','district','mahalla','patient_category','behavior_note','citizenship','telegram_opt_in'],   // EASYMED_REVIEW clinical-visits-queue-5 (mig 121)
              guard: { allergies: MEDICAL_COLUMN, chronic_conditions: MEDICAL_COLUMN } },   // MEDICAL_READERS_V1
    write:  {
      // CALLCENTER_ROLE_V1 — «Зарегистрировать» on a CRM card creates the patient
      // card from the call. INSERT only: the call centre opens a card for the
      // person it is talking to, it does not edit the existing register.
      insert: { roles: ['admin','registrar','callcenter','fund_manager'],   // FUND_CASES_V1
        columns: ['mrn','full_name','first_name','last_name','middle_name',
                'date_of_birth','gender','blood_type','phone','email','national_id','address','nationality',
                'occupation','emergency_contact_name','emergency_contact_phone','allergies','chronic_conditions',
                'branch_id','primary_doctor_id','payer_id','referral_source_id','notes','photo_url','created_by',
                'active','registration_date',
                'marital_status','emergency_contact_relation','payer_policy_id','insurance_policy_number','insurance_expiry_date',
                'passport_number','passport_issued_by',
                'phone_secondary','language','country','region','district','mahalla','patient_category','behavior_note','citizenship','telegram_opt_in'] },   // EASYMED_REVIEW clinical-visits-queue-5 (mig 121)
      update: { roles: ['admin','registrar'], columns: ['mrn','full_name','first_name','last_name','middle_name',
                'date_of_birth','gender','blood_type','phone','email','national_id','address','nationality',
                'occupation','emergency_contact_name','emergency_contact_phone','allergies','chronic_conditions',
                'branch_id','primary_doctor_id','payer_id','referral_source_id','notes','photo_url','created_by',
                'active','registration_date',
                'marital_status','emergency_contact_relation','payer_policy_id','insurance_policy_number','insurance_expiry_date',
                'passport_number','passport_issued_by',
                'phone_secondary','language','country','region','district','mahalla','patient_category','behavior_note','citizenship','telegram_opt_in'] },   // EASYMED_REVIEW clinical-visits-queue-5 (mig 121)
      // Settings → Пациенты exposes per-row + bulk delete (admin only). A
      // patient with clinical history is still protected by FK constraints —
      // the delete errors cleanly and the row survives.
      delete: { roles: ['admin'] },
    },
    // date_of_birth: CRM_V9 — поиск пациента по дате рождения в форме заявки.
    // PAGED_LIST_V1 — email/gender/payer_id/payer_policy_id: раздел «Пациенты»
    // ищет и фильтрует по ним, а на 70k строк это считает SQL, а не браузер;
    // без них серверная фильтрация отвергала бы запрос как unknown column.
    // PHONE_KEY_V1 — phone_local фильтруется, но НЕ читается и НЕ пишется:
    // это служебный ключ поиска. Браузеру он не нужен в ответе, а право его
    // задать означало бы право увести поиск на чужую карточку.
    // PATIENT_DUP_NAMES_V1 — first_name/last_name: проверка дублей при регистрации
    // ищет по началу фамилии и имени. Колонки и так читаются всеми сотрудниками.
    filters: ['id','mrn','phone','phone_local','national_id','full_name','first_name','last_name','email','gender','date_of_birth','branch_id','primary_doctor_id','payer_id','payer_policy_id','active','created_at','registration_date'],
    // EASYMED_REVIEW clinical-visits-queue-5 — created_by: «кто зарегистрировал» в окне визита
    // (visit-modal.js loadPatientMeta: `creator:created_by(full_name)`); без этой связи запрос
    // падал, и окно не показывало ни регистратора, ни предупреждение о поведении.
    embed:   { branches: { table:'branches', fk:'branch_id', columns:['id','name'] },
               payers:   { table:'payers',   fk:'payer_id',  columns:['id','name'] },
               created_by: { table:'users', fk:'created_by', columns:['id','full_name'] } },
  },
  visits: {
    read:  { roles: ALL_STAFF, columns: ['id','patient_id','doctor_id','branch_id','visit_date',
             'duration_minutes','visit_kind','visit_type','status','referral_source_id','notes',
             'conclusion','conclusion_type','created_by','created_at','updated_at'],
             guard: { conclusion: MEDICAL_COLUMN } },   // MEDICAL_READERS_V1
    write: {
      insert: { roles: ['admin','registrar','doctor'], columns: ['patient_id','doctor_id','branch_id','visit_date',
                'duration_minutes','visit_kind','visit_type','status','referral_source_id','notes','created_by'] },
      update: { roles: ['admin','registrar','doctor'], columns: ['status','visit_date','duration_minutes','doctor_id','notes','conclusion','conclusion_type'] },
      delete: { roles: ['admin'] },
    },
    filters: ['id','patient_id','doctor_id','branch_id','status','visit_date'],
    // payer_id: COVERAGE_PATIENT_QUEUED_V1 — «Мои приёмы» показывают строку
    // пациента по госгарантии как покрытую, а не «ожидает кассу». Само поле уже
    // читается на таблице patients теми же ролями — embed ничего не расширяет.
    embed:   { patients: { table:'patients', fk:'patient_id', columns:['id','mrn','full_name','first_name','last_name','middle_name','phone','date_of_birth','gender','payer_id'] },
               doctor:   { table:'users',    fk:'doctor_id',  columns:['id','full_name'] } },
  },
  services: {
    read:  { roles: ALL_STAFF, columns: ['id','name','code','price','tax_rate','duration_minutes','requires_doctor','active','created_at','updated_at',
             'is_lab','specimen','result_unit','ref_low','ref_high','ref_text','type','type_id','category_id','department_id','tube_color'] },   // tube_color: LAB_HANDLING_V1 (mig 041)
    write: { insert: { roles: ['admin'], columns: ['name','code','price','tax_rate','duration_minutes','requires_doctor','active',
             'is_lab','specimen','result_unit','ref_low','ref_high','ref_text','type','type_id','category_id','department_id','tube_color'] },
             update: { roles: ['admin'], columns: ['name','code','price','tax_rate','duration_minutes','requires_doctor','active',
             'is_lab','specimen','result_unit','ref_low','ref_high','ref_text','type','type_id','category_id','department_id','tube_color'] },
             delete: { roles: [] } },
    // `type` is the routing column ('lab','consultation','procedure','imaging',
    // 'other') and was readable but not filterable, so "give me the lab services"
    // had to fetch everything and sift client-side. It is already exposed on read;
    // allowing it as a filter grants nothing new. LAB_SERVICE_ROUTING_V1.
    filters: ['id','active','code','name','type','type_id','category_id','department_id'],
    // DOCTOR_WORKSPACE_V1 — nested-embed hops used by My services / the workspace:
    // services(service_types(name), departments(kind), service_categories(name)).
    embed: { service_types:      { table:'service_types',      fk:'type_id',       columns:['id','name','code'] },
             departments:        { table:'departments',        fk:'department_id', columns:['id','name','kind'] },
             service_categories: { table:'service_categories', fk:'category_id',   columns:['id','name','code'] } },
  },
  visit_services: {
    read:  { roles: ALL_STAFF, columns: ['id','visit_id','service_id','clinic_item_id','doctor_id','quantity','unit_price','total','status','invoice_item_id','created_by','created_at','consultation_type_id','scheduled_at','queue_key','queue_no','notes',
             'sample_collected_at','verified_by','verified_at'] },   // queue_* set ONLY by issue_queue_numbers; notes = WS consult document JSON (mig 039); sample/verify: LAB_HANDLING_V1 (mig 041)
    write: { insert: { roles: ['admin','registrar','doctor'], columns: ['visit_id','service_id','doctor_id','quantity','unit_price','total','status','created_by','consultation_type_id','scheduled_at'] },
             update: { roles: ['admin','registrar','doctor','lab','nurse'], columns: ['status','doctor_id','consultation_type_id','notes',
             'sample_collected_at','verified_by','verified_at'] },   // LAB_HANDLING_V1 (lab) + PROCEDURES_V1 (nurse отмечает выполнение)
             delete: { roles: ['admin','registrar'] } },
    filters: ['id','visit_id','service_id','status','invoice_item_id','doctor_id','created_at','notes',   // notes filter: WS_DERIVED_DOCS_V1 (.not('notes','is',null))
              // EASYMED_REVIEW doctor-workspace-3 — dispensed product lines: the workspace «Назначения»,
              // «Процедуры» (.not('clinic_item_id','is',null)) and «Мои приёмы» (.is(..., null)). The
              // column was already readable; without the filter each of those lists answered 400.
              'clinic_item_id'],
    // DOCTOR_WORKSPACE_V1 — the My-services queue joins the whole clinical
    // context off one row: services (+nested type/department), the booked
    // consultation type, the provider (doctor_id -> users, easymed aliases it
    // `users:doctor_id(...)`), the visit (+nested patient), and the dispensed
    // product (easymed calls that relation clinic_items; the table is products).
    // code: EASYMED_REVIEW doctor-workspace-8 — карта приёмов в рабочем месте врача
    // (service-workspace.js loadPatientEmr) показывает код услуги; services.code читают все сотрудники.
    embed:   { services: { table:'services', fk:'service_id', columns:['id','name','price','is_lab','result_unit','ref_low','ref_high','ref_text','specimen','type','duration_minutes','tax_rate','type_id','category_id','tube_color','department_id','code'] },   // department_id: PROCEDURES_V1
               products: { table:'products', fk:'clinic_item_id', columns:['id','name','unit'] },
               clinic_items: { table:'products', fk:'clinic_item_id', columns:['id','name','unit'] },
               consultation_types: { table:'consultation_types', fk:'consultation_type_id', columns:['id','name','name_ru','name_uz','price'] },
               // RECEIPT_DOB_PERFORMER_V1 — `role` нужен чеку: он печатает, КТО оказал
               // услугу — врач, лаборант или медсестра. Специальности хватает только
               // врачам, у медсестры и лаборанта она пустая.
               doctor_id: { table:'users', fk:'doctor_id', columns:['id','full_name','specialty','role'] },
               verified_by: { table:'users', fk:'verified_by', columns:['id','full_name'] },   // performer:verified_by(...) в процедурах
               // EASYMED_REVIEW clinical-visits-queue-9 — «кто добавил услугу» в карточке визита
               // (visit-modal.js loadServices: `creator:created_by(full_name)`). Без связи запрос
               // падал 403 «unknown embed», и список услуг визита был пуст — выставлять счёт было не из чего.
               created_by: { table:'users', fk:'created_by', columns:['id','full_name'] },
               visits: { table:'visits', fk:'visit_id', columns:['id','visit_date','patient_id','status','doctor_id'] } },
  },
  // LIS_INGEST_V1 — приём результатов с анализаторов.
  //
  // Только ЧТЕНИЕ: строки этих таблиц пишет сервер, принимая сообщение с
  // прибора. Дать сюда запись из браузера значило бы разрешить подделать
  // результат анализа через обычный табличный доступ.
  lab_device_messages: {
    read:  { roles: ALL_STAFF, columns: ['id','device','peer','raw','sample_id','visit_service_id',
             'status','detail','received_at','resolved_at','resolved_by'] },
    write: { insert: { roles: [] }, update: { roles: [] }, delete: { roles: [] } },
    filters: ['id','status','device','visit_service_id','resolved_at','received_at'],
  },
  lab_devices: {
    read:  { roles: ALL_STAFF, columns: ['id','name','peer','model','messages','last_seen_at','created_at'] },
    write: { insert: { roles: [] }, update: { roles: [] }, delete: { roles: [] } },
    filters: ['id','name'],
  },
  // Соответствие «код прибора → код анализа» настраивает лаборатория: это
  // справочник, а не результат, и ошибка в нём видна сразу на первой пробе.
  lab_device_map: {
    read:  { roles: ALL_STAFF, columns: ['id','device','device_code','analyte_code','created_at'] },
    write: { insert: { roles: ['admin','lab'], columns: ['device','device_code','analyte_code'] },
             update: { roles: ['admin','lab'], columns: ['device','device_code','analyte_code'] },
             delete: { roles: ['admin','lab'] } },
    filters: ['id','device','device_code'],
  },
  lab_results: {
    read:  { roles: MEDICAL_READERS, columns: ['id','visit_service_id','parameter','value','numeric_value','unit','reference_range','flag','notes','entered_by','entered_at','verified_by','verified_at','created_at','ref_low','ref_high','source'] },   // ref_low/high: LAB_HANDLING_V1 (mig 041); source: LIS_INGEST_V1 — только чтение, ставит сервер
    write: { insert: { roles: ['admin','lab'], columns: ['visit_service_id','parameter','value','numeric_value','unit','reference_range','flag','notes','entered_by','ref_low','ref_high'] },
             update: { roles: ['admin','lab'], columns: ['parameter','value','numeric_value','unit','reference_range','flag','notes','verified_by','verified_at','ref_low','ref_high'] },
             delete: { roles: ['admin'] } },
    filters: ['id','visit_service_id'],
    embed:   {},
  },
  invoices: {
    // payer_id: COVERAGE_SPLIT_V1 (mig 054) — кому выставлен счёт (null = пациенту)
    read:  { roles: ALL_STAFF, columns: ['id','invoice_number','visit_id','patient_id','branch_id','subtotal','discount_amount','total_amount','paid_amount','status','created_by','created_at','paid_at','admission_id','payer_id'] },   // admission_id: BED_CONSOLE_V1 (mig 040)
    write: { insert: { roles: [] }, update: { roles: [] }, delete: { roles: [] } },  // invoices are created/updated ONLY via billing RPCs (server-computed money)
    filters: ['id','visit_id','patient_id','branch_id','status','admission_id','payer_id'],
    embed:   { patients: { table:'patients', fk:'patient_id', columns:['id','mrn','full_name'] },
               payers:   { table:'payers',   fk:'payer_id',   columns:['id','name','kind'] } },
  },
  invoice_items: {
    read:  { roles: ALL_STAFF, columns: ['id','invoice_id','service_id','description','quantity','unit_price','total','created_at'] },
    write: { insert: { roles: [] }, update: { roles: [] }, delete: { roles: [] } },  // written only by billing RPCs
    filters: ['id','invoice_id','service_id'],
    embed:   { services: { table:'services', fk:'service_id', columns:['id','name'] } },
  },
  payments: {
    read:  { roles: ALL_STAFF, columns: ['id','invoice_id','amount','method','cashier_id','notes','paid_at','created_at','shift_id','usd_amount','fx_rate','change_uzs'] },   // USD_PAY_V1
    write: { insert: { roles: [] }, update: { roles: [] }, delete: { roles: [] } },  // written only by the record_payment RPC
    filters: ['id','invoice_id','method','shift_id'],
    embed:   {},
  },
  cash_shifts: {
    // Drawer figures (counted / over-short) are sensitive → cashier + admin only,
    // not ALL_STAFF. The cashier workspace reads its own shift via the
    // cash_shift_summary RPC; this raw read backs the Head-cashier overview.
    read:  { roles: ['admin','cashier'], columns: ['id','cashier_id','branch_id','opening_float','opened_at','closed_at','counted_amount','expected_amount','expected_usd','over_short','status','notes','created_at'] },   // USD_PAY_V1
    write: { insert: { roles: [] }, update: { roles: [] }, delete: { roles: [] } },  // written only by the cash-shift RPCs (money)
    filters: ['id','cashier_id','status','branch_id'],
    embed:   { users: { table:'users', fk:'cashier_id', columns:['id','full_name'] } },
  },
  cash_movements: {
    // «Внести»/«Изъять» drawer movements — read backs the cashier «История»
    // feed (CASHIER_HISTORY_ALL_V1); written only by the cash_move RPC (money).
    read:  { roles: ['admin','cashier'], columns: ['id','shift_id','kind','amount','currency','article','note','created_by','created_at'] },   // USD_PAY_V1
    write: { insert: { roles: [] }, update: { roles: [] }, delete: { roles: [] } },
    filters: ['id','shift_id','kind'],
    embed:   {},
  },
  branches: { read:{roles:SHELL_READERS, columns:['id','name','phone','address','is_24_7','working_hours','active']},
              write:{ insert:{roles:['admin'],columns:['name','phone','address','license_number','is_24_7','working_hours']},
                      update:{roles:['admin'],columns:['name','phone','address','license_number','is_24_7','working_hours','active']},
                      delete:{roles:[]} },
              filters:['id','active'], embed:{} },
  payers:    { read:{roles:ALL_STAFF,columns:['id','name','kind','active']},
               write:{insert:{roles:['admin'],columns:['name','kind']},update:{roles:['admin'],columns:['name','kind','active']},delete:{roles:[]}},
               filters:['id','active','kind'], embed:{} },
  // REFERRAL_SOURCE_PERSON_V1 (mig 058) — a source is usually a person the clinic
  // pays a commission to: ФИО in parts, contact, workplace, district, and the
  // payout details. `name` stays the display label every consumer reads and is
  // composed from the name parts by the editor.
  // REFERRAL_SOURCE_OWN_REWARD_V1 — свой договор с врачом: флаг + те же три
  // поля ставки, что у категории. group_rates хранит карту { type_id: ставка },
  // поэтому обязан быть объявлен как json — иначе объект не сериализуется.
  referral_sources: { read:{roles:ALL_STAFF,columns:['id','name','code','category','last_name','first_name','middle_name',
                 'phone','workplace','district','specialty','payment_type','card_number','active','custom_reward','default_pct','group_rates']},
               write:{insert:{roles:['admin','registrar'],columns:['name','code','category','last_name','first_name','middle_name',
                 'phone','workplace','district','specialty','payment_type','card_number','custom_reward','default_pct','group_rates']},
                 update:{roles:['admin'],columns:['name','category','last_name','first_name','middle_name',
                 'phone','workplace','district','specialty','payment_type','card_number','active','custom_reward','default_pct','group_rates']},
                 // REFERRAL_SOURCE_DELETE_V1 — админ может стереть источник, но
                 // только НЕИСПОЛЬЗОВАННЫЙ: patients/visits.referral_source_id
                 // ссылаются на него (FK), и внешний ключ не даст удалить того,
                 // через кого уже приходили пациенты — там остаётся «снять
                 // Активен» (клиент это и предлагает при ошибке).
                 delete:{roles:['admin']}},
               filters:['id','active','code'], json:['group_rates'], embed:{} },
  // DOCTOR_WORKSPACE_V1 — columns the My-services doctor dashboard and the
  // workspace read. `active` is a generated mirror of is_active (mig 032) so
  // easymed's `.eq('active', true)` filters work unchanged; the rates/KPI
  // columns are JSON blobs. rooms embed = the doctor's cabinet
  // (users:doctor_id(rooms(name, floors(name))) in the queue).
  users:     { read:{roles:SHELL_READERS, columns:['id','username','full_name','role','is_active','active','extra_roles',
                'phone','email','specialty','is_doctor','doctor_category','salary_type','salary_fixed','salary_currency','salary_percent',
                'service_rates','referral_rates','kpi_links','license_expiry_date','room_id',
                'working_hours','scheduling_mode'],   // SCHED_V1 — the wizard's slot engine
                // PAY_TERMS_GUARD_V1 — деньги сотрудника видят admin и finance, остальные — только свои.
                guard: { salary_type: PAY_TERMS, salary_fixed: PAY_TERMS, salary_currency: PAY_TERMS, salary_percent: PAY_TERMS,
                         referral_rates: PAY_TERMS, kpi_links: PAY_TERMS, service_rates: PAY_RATES } },
               write:{insert:{roles:[]},update:{roles:[]},delete:{roles:[]}},
               filters:['id','role','is_active','active','is_doctor'],
               json:['service_rates','referral_rates','kpi_links'],
               embed:{ rooms: { table:'rooms', fk:'room_id', columns:['id','name'] } } },
  products: {
    read:  { roles: ALL_STAFF, columns: ['id','name','code','unit','category','sale_price','on_hand','reorder_level','active','created_at','updated_at',
             'base_unit','purchase_unit','pack_factor','consumption_unit','consumption_factor','is_drug','avg_cost','track_batches','procurement_category','supplier_id'] },
    write: { insert: { roles: ['admin','inventory'], columns: ['name','code','unit','category','sale_price','reorder_level','active',
                'base_unit','purchase_unit','pack_factor','consumption_unit','consumption_factor','is_drug','track_batches','procurement_category','supplier_id'] },
             update: { roles: ['admin','inventory'], columns: ['name','code','unit','category','sale_price','reorder_level','active',
                'base_unit','purchase_unit','pack_factor','consumption_unit','consumption_factor','is_drug','track_batches','procurement_category','supplier_id'] },
             delete: { roles: [] } },
    filters: ['id','active','category','code','name','procurement_category','is_drug'],
    embed:   { suppliers: { table:'suppliers', fk:'supplier_id', columns:['id','name'] } },
  },
  stock_movements: {
    read:  { roles: ALL_STAFF, columns: ['id','product_id','kind','qty','unit_cost','reference_type','reference_id','note','created_by','created_at','supplier_id','batch_no','expiry_date'] },   // RECEIVE_EASYMED_V1 (mig 037)
    write: { insert: { roles: [] }, update: { roles: [] }, delete: { roles: [] } },
    filters: ['id','product_id','kind'],
    // EASYMED_REVIEW inventory-procurement-10 — users: «Кто» в Журнале движений.
    embed:   { products: { table:'products', fk:'product_id', columns:['id','name','unit','base_unit'] },
               users:    { table:'users',    fk:'created_by', columns:['id','full_name'] } },
  },
  // COMPANY_REQUISITES_V1 (mig 113) — legal_name … director_genitive: реквизиты
  // компании для договора с пациентом. Читают их только сотрудники после входа;
  // get_clinic_by_slug (до входа) их не отдаёт.
  doc_settings: {
    read:  { roles: SHELL_READERS, columns: ['id','clinic_name','address','phone','email','license','logo_data_url','accent_color','paper_size','show_watermark','footer_note','legal_note','updated_at',
                                         'legal_name','tax_id','bank_account','bank_name','bank_code','director','director_genitive'] },
    write: { insert: { roles: [] },
             update: { roles: ['admin'], columns: ['clinic_name','address','phone','email','license','logo_data_url','accent_color','paper_size','show_watermark','footer_note','legal_note',
                                                   'legal_name','tax_id','bank_account','bank_name','bank_code','director','director_genitive'] },
             delete: { roles: [] } },
    filters: ['id'],
    embed:   {},
  },
  // Clinic-wide print/branding for the rich 6-type document designer (documents.js /
  // doc-settings.js). `settings` is a JSON blob (declared in `json` below), keyed by
  // company_id — allow-listed here so it survives the tenancy no-op and can serve as
  // the upsert conflict target (ON CONFLICT (company_id)).
  doc_branding: {
    read:  { roles: SHELL_READERS, columns: ['id','company_id','settings','updated_at'] },
    write: { insert: { roles: ['admin'], columns: ['company_id','settings','updated_at'] },
             update: { roles: ['admin'], columns: ['company_id','settings','updated_at'] },
             delete: { roles: [] } },
    filters: ['id','company_id'],
    json:    ['settings'],
    embed:   {},
  },
  departments: { read:{roles:ALL_STAFF,columns:['id','name','code','kind','active','created_at']},
    write:{insert:{roles:['admin'],columns:['name','code','kind','active']},update:{roles:['admin'],columns:['name','code','kind','active']},delete:{roles:[]}},
    filters:['id','active','kind'], embed:{} },
  service_types: { read:{roles:ALL_STAFF,columns:['id','name','code','billing_mode','active','created_at']},
    write:{insert:{roles:['admin'],columns:['name','code','billing_mode','active']},update:{roles:['admin'],columns:['name','code','billing_mode','active']},delete:{roles:[]}},
    filters:['id','active'], embed:{} },
  consultation_types: { read:{roles:ALL_STAFF,columns:['id','name','name_ru','name_uz','sort_order','price','active','created_at']},
    write:{insert:{roles:['admin'],columns:['name','name_ru','name_uz','sort_order','price','active']},update:{roles:['admin'],columns:['name','name_ru','name_uz','sort_order','price','active']},delete:{roles:[]}},
    filters:['id','active'], embed:{} },
  patient_categories: { read:{roles:ALL_STAFF,columns:['id','name','tier','active','created_at']},
    write:{insert:{roles:['admin'],columns:['name','tier','active']},update:{roles:['admin'],columns:['name','tier','active']},delete:{roles:[]}},
    filters:['id','active'], embed:{} },
  floors: { read:{roles:ALL_STAFF,columns:['id','name','level','active','created_at']},
    write:{insert:{roles:['admin'],columns:['name','level','active']},update:{roles:['admin'],columns:['name','level','active']},delete:{roles:[]}},
    filters:['id','active'], embed:{} },
  rooms: { read:{roles:ALL_STAFF,columns:['id','name','floor_id','active','created_at']},
    write:{insert:{roles:['admin'],columns:['name','floor_id','active']},update:{roles:['admin'],columns:['name','floor_id','active']},delete:{roles:[]}},
    filters:['id','active','floor_id'], embed:{ floors:{table:'floors',fk:'floor_id',columns:['id','name']} } },
  // WHOLE_WARD_V1 — у палаты два тарифа: за койку и за палату целиком.
  wards: { read:{roles:ALL_STAFF,columns:['id','name','active','created_at','type','billing_mode','price_per_day','price_per_hour','price_whole_day','price_whole_hour','color']},
    write:{insert:{roles:['admin'],columns:['name','active','type','billing_mode','price_per_day','price_per_hour','price_whole_day','price_whole_hour','color']},update:{roles:['admin'],columns:['name','active','type','billing_mode','price_per_day','price_per_hour','price_whole_day','price_whole_hour','color']},
    // WARD_DELETE_V1 — удалять может администратор, но только НЕИСПОЛЬЗОВАННУЮ
    // палату: на неё ссылаются койки, госпитализации, переводы и строки
    // проживания, и внешние ключи не дадут стереть ту, где кто-то лежал.
    delete:{roles:['admin']}},
    filters:['id','active'], embed:{} },
  // `status` is intentionally NOT writable via /api/db — bed occupancy/housekeeping
  // is changed only by the inpatient RPCs (admit → occupied, discharge → cleaning,
  // set_bed_status → free/cleaning/maintenance), so a config edit can never desync a
  // bed from an active admission. Insert defaults status to 'free' at the DB level.
  // WARD_DECIDES_V1 — type/price_per_day/price_per_hour у койки больше не
  // читаются и не пишутся: цену и тип задаёт палата (shared/ward-rate.js).
  // Колонки остаются в таблице обнулёнными (миграция 077) — удалять их на
  // работающей базе ради опрятности не стоит, а через API до них не добраться.
  beds: { read:{roles:ALL_STAFF,columns:['id','code','ward_id','status','active','created_at','notes']},
    write:{insert:{roles:['admin'],columns:['code','ward_id','active','notes']},update:{roles:['admin'],columns:['code','ward_id','active','notes']},
    // WARD_DELETE_V1 — койку тоже: палату не убрать, пока в ней числятся койки.
    delete:{roles:['admin']}},
    filters:['id','active','ward_id'], embed:{ wards:{table:'wards',fk:'ward_id',columns:['id','name']} } },
  // SURGICAL_RATE_V1 — единый тариф хирургического проживания. Одна строка.
  inpatient_settings: {
    read:  { roles: ALL_STAFF, columns: ['id','surgical_price_per_day','surgical_price_per_hour','updated_at'] },
    write: { insert: { roles: [] }, update: { roles: ['admin'], columns: ['surgical_price_per_day','surgical_price_per_hour'] }, delete: { roles: [] } },
    filters: ['id'], json: [], embed: {},
  },

  admissions: {
    // EASYMED_REVIEW clinical-inpatient-11 — жалоба и диагноз поступления —
    // медицинские данные (MEDICAL_READERS_V1). Строку поступления (койка,
    // палата, статус) читают все, как раньше: табло, CRM и семья пациента.
    read:  { roles: ALL_STAFF, columns: ['id','admission_no','patient_id','bed_id','ward_id','doctor_id','pathway',
             'chief_complaint','admission_diagnosis','admitted_at','discharged_at','status',
             'accommodation_discount_percent','charge_amount','invoice_id','created_by','created_at',
             'whole_ward','payer_id'],   // WHOLE_WARD_V1; payer_id: ADMISSION_PAYER_V1 (коверер)
             guard: { chief_complaint: MEDICAL_COLUMN, admission_diagnosis: MEDICAL_COLUMN } },
    write: { insert: { roles: [] }, update: { roles: [] }, delete: { roles: [] } },  // admissions are created/updated ONLY via inpatient RPCs (server-computed money)
    filters: ['id','patient_id','bed_id','ward_id','status','doctor_id'],
    embed: {
      patients: { table:'patients', fk:'patient_id', columns:['id','mrn','full_name'] },
      beds:     { table:'beds',     fk:'bed_id',     columns:['id','code'] },
      wards:    { table:'wards',    fk:'ward_id',    columns:['id','name'] },
      users:    { table:'users',    fk:'doctor_id',  columns:['id','full_name'] },
      payers:   { table:'payers',   fk:'payer_id',   columns:['id','name','kind'] },   // ADMISSION_PAYER_V1
    },
  },
  payer_policies: { read:{roles:ALL_STAFF,columns:['id','name','payer_id','coverage_percent','active','created_at']},
    write:{insert:{roles:['admin'],columns:['name','payer_id','coverage_percent','active']},update:{roles:['admin'],columns:['name','payer_id','coverage_percent','active']},delete:{roles:[]}},
    filters:['id','active','payer_id'], embed:{ payers:{table:'payers',fk:'payer_id',columns:['id','name']} } },
  payment_providers: { read:{roles:ALL_STAFF,columns:['id','name','fee_percent','active','created_at']},
    write:{insert:{roles:['admin'],columns:['name','fee_percent','active']},update:{roles:['admin'],columns:['name','fee_percent','active']},delete:{roles:[]}},
    filters:['id','active'], embed:{} },
  cashback_rules: { read:{roles:ALL_STAFF,columns:['id','name','percent','active','created_at']},
    write:{insert:{roles:['admin'],columns:['name','percent','active']},update:{roles:['admin'],columns:['name','percent','active']},delete:{roles:[]}},
    filters:['id','active'], embed:{} },
  // REFERRAL_CATEGORY_RATES_V1 — default_pct: общий стандарт категории;
  // group_rates: JSON-ставки по группам услуг [{type_id, pct}].
  referral_source_categories: { read:{roles:ALL_STAFF,columns:['id','name','active','created_at','default_pct','group_rates']},
    write:{insert:{roles:['admin'],columns:['name','active','default_pct','group_rates']},update:{roles:['admin'],columns:['name','active','default_pct','group_rates']},delete:{roles:[]}},
    filters:['id','active'], json:['group_rates'], embed:{} },
  // REFERRAL_DEFAULT_REWARD_V1 — is_default: правило-стандарт, из него берётся
  // процент, когда у врача своей ставки на услугу нет.
  referral_rewards: { read:{roles:ALL_STAFF,columns:['id','name','percent','active','is_default','group_rates','created_at']},
    write:{insert:{roles:['admin'],columns:['name','percent','active','is_default','group_rates']},update:{roles:['admin'],columns:['name','percent','active','is_default','group_rates']},delete:{roles:[]}},
    // REFERRAL_FIXED_RATE_V1 — group_rates хранит карту { type_id: ставка }.
    // Без объявления json компилятор не сериализует объект и запись падает
    // «unsupported value type» — форма ставок молча теряла всё набранное.
    filters:['id','active','is_default'], json:['group_rates'], embed:{} },
  patient_discounts: { read:{roles:ALL_STAFF,columns:['id','name','kind','percent','amount','active','created_at']},
    write:{insert:{roles:['admin'],columns:['name','kind','percent','amount','active']},update:{roles:['admin'],columns:['name','kind','percent','amount','active']},delete:{roles:[]}},
    filters:['id','active','kind'], embed:{} },
  api_tokens: { read:{roles:['admin'],columns:['id','name','token','active','created_at']},
    write:{insert:{roles:['admin'],columns:['name','token','active']},update:{roles:['admin'],columns:['name','token','active']},delete:{roles:[]}},
    filters:['id','active'], embed:{} },
  doctor_rates: { read:{roles:ALL_STAFF,columns:['id','doctor_id','service_id','percent','active','created_at']},
    write:{insert:{roles:['admin'],columns:['doctor_id','service_id','percent','active']},update:{roles:['admin'],columns:['doctor_id','service_id','percent','active']},delete:{roles:[]}},
    filters:['id','active','doctor_id','service_id'],
    embed:{ users:{table:'users',fk:'doctor_id',columns:['id','full_name']}, services:{table:'services',fk:'service_id',columns:['id','name']} } },
  role_permissions: {
    read:  { roles: SHELL_READERS, columns: ['id','role','permissions','updated_at'] },
    write: { insert: { roles: ['admin'], columns: ['role','permissions'] },
             update: { roles: ['admin'], columns: ['permissions'] },
             delete: { roles: [] } },
    filters: ['id','role'], embed: {},
  },

  // ─── Clinical spine (migration 024) ──────────────────────────────────────
  // Doctor orders / referrals. consultation.js, service-workspace.js, visit-modal.js.
  recommended_services: {
    read:  { roles: ALL_STAFF, columns: ['id','patient_id','service_id','service_name','recommended_by',
             'recommended_by_name','source_visit_id','notes','status','closed_at','created_at'] },
    // EASYMED_REVIEW crm-marketing-medreps-4 — без 'status' при создании: направление
    // всегда начинается «ожидает» (DEFAULT 'pending'); «выполнено» ставит регистратура,
    // добавляя услугу в визит (update). Единственная запись, sendReferral, и так шлёт 'pending'.
    write: { insert: { roles: ['admin','registrar','doctor','nurse'], columns: ['patient_id','service_id','service_name',
               'recommended_by','recommended_by_name','source_visit_id','notes'] },
             update: { roles: ['admin','registrar','doctor','nurse'], columns: ['status','closed_at','notes'] },
             delete: { roles: ['admin'] } },
    filters: ['id','patient_id','service_id','recommended_by','status','created_at'],
    // EASYMED_REVIEW doctor-workspace-6 — tax_rate/type_id/category_id: «Дашборд» врача считает
    // вознаграждение за направления по ставке группы и налогу услуги (consultation.js
    // loadDashboardData). Без них запрос отвечал 400, и направлений у врача было всегда ноль.
    // Колонки services и так читают все сотрудники — связь ничего не открывает.
    embed:   { services: { table:'services', fk:'service_id', columns:['id','name','price','duration_minutes','tax_rate','type_id','category_id'] },
               patients: { table:'patients', fk:'patient_id', columns:['id','full_name','first_name','last_name','mrn'] },
               recommended_by: { table:'users', fk:'recommended_by', columns:['id','full_name','specialty'] } },
  },
  // Signed encounter snapshots + document archive. service-workspace.js, docs-archive.js.
  visit_documents: {
    read:  { roles: MEDICAL_READERS, columns: ['id','title','file_name','file_path','file_size','content_type','doc_type',
             'visit_id','visit_service_id','patient_id','body','created_by','created_at'] },
    write: { insert: { roles: ['admin','registrar','doctor','nurse'], columns: ['title','file_name','file_path','file_size',
               'content_type','doc_type','visit_id','visit_service_id','patient_id','body','created_by'] },
             update: { roles: ['admin','doctor'], columns: ['title','doc_type','body'] },
             delete: { roles: ['admin','doctor'] } },   // workspace deletes the prior protocol/diag before re-signing
    filters: ['id','patient_id','visit_id','visit_service_id','doc_type','created_at'],
    json:    ['body'],   // WS sign-archive stores the document snapshot as an object (AURORA_PATIENT_DOCS_V1)
    embed:   {},
  },
  // Vitals strip (latest reading per patient). service-workspace.js.
  // EASYMED_REVIEW clinical-inpatient-11 — показатели (и лист наблюдения
  // ребёнка) — медицинские данные: MEDICAL_READERS_V1.
  patient_vitals: {
    read:  { roles: MEDICAL_READERS, columns: ['id','patient_id','visit_id','bp_sys','bp_dia','pulse_bpm','temp_c',
             'spo2','resp_rate','height_cm','weight_kg','notes','recorded_by','recorded_at','created_at'] },
    write: { insert: { roles: ['admin','registrar','doctor','nurse'], columns: ['patient_id','visit_id','bp_sys','bp_dia',
               'pulse_bpm','temp_c','spo2','resp_rate','height_cm','weight_kg','notes','recorded_by'] },
             update: { roles: ['admin','doctor','nurse'], columns: ['bp_sys','bp_dia','pulse_bpm','temp_c','spo2',
               'resp_rate','height_cm','weight_kg','notes'] },
             delete: { roles: ['admin'] } },
    filters: ['id','patient_id','visit_id','recorded_at'],
    embed:   {},
  },
  // Chronic conditions / structured medcard. data.js, service-workspace.js.
  patient_conditions: {
    read:  { roles: MEDICAL_READERS, columns: ['id','patient_id','code','label','since_date','resolved_date','status',
             'severity','note','created_at'] },
    write: { insert: { roles: ['admin','registrar','doctor','nurse'], columns: ['patient_id','code','label','since_date',
               'resolved_date','status','severity','note'] },
             update: { roles: ['admin','registrar','doctor','nurse'], columns: ['code','label','since_date','resolved_date',
               'status','severity','note'] },
             delete: { roles: ['admin','doctor'] } },   // workspace drops the matching active dx when removed
    filters: ['id','patient_id','code','status','since_date','created_at'],
    embed:   {},
  },
  // Legal representative / guardian links written at registration. registration.js, data.js.
  patient_guardians: {
    read:  { roles: ALL_STAFF, columns: ['id','patient_id','guardian_patient_id','name','relationship','phone','created_at'] },
    write: { insert: { roles: ['admin','registrar'], columns: ['patient_id','guardian_patient_id','name','relationship','phone'] },
             update: { roles: ['admin','registrar'], columns: ['patient_id','guardian_patient_id','name','relationship','phone'] },
             delete: { roles: ['admin'] } },
    filters: ['id','patient_id','guardian_patient_id'],
    embed:   {},
  },
  // Prepaid balance ledger. Read by the patient card, the cashier and the booking wizard.
  // DEPOSIT_RPC_ONLY_V1 — written ONLY by the deposit and payment RPCs (create/accept/
  // cancel/refund_deposit, cash_deposit, record_payment «Кошелёк», refund_payment), in SQL
  // and in one transaction with the DEP invoice / payment. A row here is spendable money:
  // a browser insert, a status flip or a delete of a 'spent' row would change the wallet
  // with no invoice, payment or shift behind it.
  patient_deposits: {
    read:  { roles: ALL_STAFF, columns: ['id','deposit_number','patient_id','branch_id','amount','method','status',
             'notes','refund_amount','created_by','created_by_name','received_by','received_by_name','received_at',
             'closed_at','created_at'] },
    write: { insert: { roles: [] }, update: { roles: [] }, delete: { roles: [] } },
    filters: ['id','patient_id','status','notes','created_at'],
    embed:   { patients: { table:'patients', fk:'patient_id', columns:['id','full_name','first_name','last_name','mrn','phone'] } },
  },
  // Shared SOAP templates. documents.js, service-workspace.js. (doctor/admin own them)
  consultation_templates: {
    read:  { roles: ALL_STAFF, columns: ['id','name','doc_type','scope','body','author_id','author_name','created_at','updated_at'] },
    write: { insert: { roles: ['admin','doctor'], columns: ['name','doc_type','scope','body','author_id','author_name'] },
             update: { roles: ['admin','doctor'], columns: ['name','doc_type','scope','body'] },
             delete: { roles: ['admin','doctor'] } },
    filters: ['id','author_id','scope','updated_at'],
    embed:   {},
  },
  // Per-doctor consultation prices (admin config). appointments.js, consultation-types.js, employee-editor.js.
  doctor_consultation_prices: {
    read:  { roles: ALL_STAFF, columns: ['id','doctor_id','consultation_type_id','price','available','is_free',
             'name_ru','name_uz','name_en','created_at'] },
    write: { insert: { roles: ['admin'], columns: ['doctor_id','consultation_type_id','price','available','is_free',
               'name_ru','name_uz','name_en'] },
             update: { roles: ['admin'], columns: ['price','available','is_free','name_ru','name_uz','name_en'] },
             delete: { roles: ['admin'] } },   // save = reconcile (delete this doctor's rows, re-insert)
    filters: ['id','doctor_id','consultation_type_id'],
    embed:   {},
  },
  // Append-only invoice action trail. invoice-actions.js, visit-modal.js, cashier.js.
  invoice_audit_log: {
    read:  { roles: ALL_STAFF, columns: ['id','invoice_id','invoice_number','visit_id','action','from_status','to_status',
             'amount','refund_amount','actor_user_id','actor_name','actor_role','reason','notes','created_at'] },
    write: { insert: { roles: ['admin','registrar','cashier','doctor'], columns: ['invoice_id','invoice_number','visit_id',
               'action','from_status','to_status','amount','refund_amount','actor_user_id','actor_name','actor_role','reason','notes'] },
             update: { roles: [] },     // audit trail is append-only
             delete: { roles: [] } },
    filters: ['id','invoice_id','visit_id','created_at'],
    embed:   { actor_user_id: { table:'users', fk:'actor_user_id', columns:['id','full_name'] } },
  },
  // Queue numbers issued per service. cashier.js, service-picker-modal.js.
  service_queue_tickets: {
    read:  { roles: ALL_STAFF, columns: ['id','visit_service_id','visit_id','service_id','room_id','number','label',
             'queue_key','status','issued_at','created_at'] },
    write: { insert: { roles: ['admin','registrar'], columns: ['visit_service_id','visit_id','service_id','room_id','number',
               'label','queue_key','status'] },
             update: { roles: ['admin','registrar'], columns: ['status','number','label','queue_key','room_id'] },
             delete: { roles: ['admin'] } },
    filters: ['id','visit_service_id','visit_id','number','queue_key','issued_at'],
    embed:   {},
  },

  // ─── Inpatient + lab panels (migration 025) ──────────────────────────────
  // Inpatient line items — services, dispensed products, and accommodation
  // charges. beds.js, admission-modal.js, cashier.js, reports-export.js.
  // Nurses run the bed board; cashier touches these when billing the stay.
  admission_services: {
    read:  { roles: ALL_STAFF, columns: ['id','admission_id','service_id','clinic_item_id','doctor_id','bed_id',
             'ward_id','quantity','unit_price','total','status','notes','billable','performed_at','invoice_item_id','created_at'] },
    write: { insert: { roles: ['admin','registrar','doctor','nurse','cashier'], columns: ['admission_id','service_id',
               'clinic_item_id','doctor_id','bed_id','ward_id','quantity','unit_price','total','status','notes','billable','performed_at'] },
             // ADMISSION_BILLED_LINK_V1 — invoice_item_id ("already billed") is NOT here: only the
             // billing RPCs write it (create_invoice_for_admission, «Из счёта»). Open, a cleared link
             // billed the line twice and a borrowed one made billing skip it.
             update: { roles: ['admin','registrar','doctor','nurse','cashier'], columns: ['status','billable','notes'] },
             delete: { roles: ['admin','registrar','doctor','nurse'] } },   // unbilled lines are removed from the bed detail list
    filters: ['id','admission_id','service_id','invoice_item_id','performed_at'],
    embed:   { services: { table:'services', fk:'service_id',     columns:['id','name','price'] },
               products: { table:'products', fk:'clinic_item_id', columns:['id','name','unit'] },
               users:    { table:'users',    fk:'doctor_id',      columns:['id','full_name'] },
               beds:     { table:'beds',     fk:'bed_id',         columns:['id','code'] },
               wards:    { table:'wards',    fk:'ward_id',        columns:['id','name'] } },
  },
  // Bed movement log + accommodation billing-segment boundaries. beds.js,
  // admission-modal.js. Append-only (never updated/deleted in the UI).
  // The frontend selects aliased dual embeds (from/to beds, from/to wards, and
  // the acting user) via Supabase `alias:fk(cols)` syntax. The embed map is
  // keyed by the FK COLUMN (from_bed_id/to_bed_id/…), so the compiler resolves
  // `from:from_bed_id(code)` → an ALIASED `LEFT JOIN "beds" AS "from"` and can
  // emit two joins on the same table without colliding (Phase 2 compiler).
  admission_transfers: {
    read:  { roles: ALL_STAFF, columns: ['id','admission_id','from_bed_id','to_bed_id','from_ward_id','to_ward_id',
             'kind','reason','transferred_at','transferred_by','created_at'] },
    write: { insert: { roles: ['admin','registrar','doctor','nurse'], columns: ['admission_id','from_bed_id','to_bed_id',
               'from_ward_id','to_ward_id','kind','reason','transferred_at','transferred_by'] },
             update: { roles: [] },       // movement log is append-only
             delete: { roles: ['admin'] } },
    filters: ['id','admission_id','kind','transferred_at'],
    embed:   { from_bed_id:  { table:'beds',  fk:'from_bed_id',  columns:['id','code'] },
               to_bed_id:    { table:'beds',  fk:'to_bed_id',    columns:['id','code'] },
               from_ward_id: { table:'wards', fk:'from_ward_id', columns:['id','name'] },
               to_ward_id:   { table:'wards', fk:'to_ward_id',   columns:['id','name'] } },
  },
  // Doctor's inpatient orders on a stay. beds.js, admission-modal.js.
  // Cancelled via active=0 (not deleted).
  // EASYMED_REVIEW clinical-inpatient-11 — назначения: MEDICAL_READERS_V1.
  admission_prescriptions: {
    read:  { roles: MEDICAL_READERS, columns: ['id','admission_id','patient_id','name','dose','freq','dur','nurse_notes',
             'prescribed_by','prescribed_by_name','active','created_at'] },
    write: { insert: { roles: ['admin','registrar','doctor','nurse'], columns: ['admission_id','patient_id','name','dose',
               'freq','dur','nurse_notes','prescribed_by','prescribed_by_name','active'] },
             update: { roles: ['admin','registrar','doctor','nurse'], columns: ['active','nurse_notes','dose','freq','dur'] },
             delete: { roles: ['admin'] } },
    filters: ['id','admission_id','active','created_at'],
    embed:   {},
  },
  // Nurse execution journal. beds.js, admission-modal.js, pharmacy.js. Append-only.
  // EASYMED_REVIEW clinical-inpatient-11 — журнал введения: MEDICAL_READERS_V1.
  // «Аптека» (pharmacy.js) пока за заглушкой «Скоро»: под ней открыта вкладка
  // остатков, а «Выдачи» (единственное чтение этой таблицы) за заглушкой не
  // открыть. Живого читателя вне медицинских ролей у таблицы нет.
  med_administrations: {
    read:  { roles: MEDICAL_READERS, columns: ['id','admission_id','patient_id','med_name','dose','instructions',
             'administered_by','administered_by_name','administered_at','created_at'] },
    write: { insert: { roles: ['admin','registrar','doctor','nurse'], columns: ['admission_id','patient_id','med_name',
               'dose','instructions','administered_by','administered_by_name','administered_at'] },
             update: { roles: [] },       // execution journal is append-only
             delete: { roles: ['admin'] } },
    filters: ['id','admission_id','administered_at','created_at'],
    embed:   { patients: { table:'patients', fk:'patient_id', columns:['id','full_name','first_name','last_name'] } },
  },
  // Lab/diagnostic panel definitions (config). lab-settings.js. Owned by admin/lab.
  lab_panels: {
    read:  { roles: ALL_STAFF, columns: ['id','name','code','modality','has_narrative','service_id','core_panel_id','active','created_at'] },
    write: { insert: { roles: ['admin','lab'], columns: ['name','code','modality','has_narrative','service_id','core_panel_id','active'] },
             update: { roles: ['admin','lab'], columns: ['name','code','modality','has_narrative','service_id','active'] },
             delete: { roles: ['admin','lab'] } },
    filters: ['id','modality','name','active'],
    embed:   {},
  },
  // Analytes within a panel (config). lab-settings.js. Saved by delete-then-insert
  // reconcile, so the lab role needs insert + delete.
  lab_panel_analytes: {
    read:  { roles: ALL_STAFF, columns: ['id','panel_id','code','name','unit','value_type','value_options','decimals',
             'ref_low','ref_high','ref_text','ref_low_m','ref_high_m','ref_low_f','ref_high_f','group_label','sort_order','ref_ranges','active','created_at'] },
    write: { insert: { roles: ['admin','lab'], columns: ['panel_id','code','name','unit','value_type','value_options','decimals',
               'ref_low','ref_high','ref_text','ref_low_m','ref_high_m','ref_low_f','ref_high_f','group_label','sort_order','ref_ranges','active'] },
             update: { roles: ['admin','lab'], columns: ['code','name','unit','value_type','value_options','decimals',
               'ref_low','ref_high','ref_text','ref_low_m','ref_high_m','ref_low_f','ref_high_f','group_label','sort_order','ref_ranges','active'] },
             delete: { roles: ['admin','lab'] } },
    // LAB_SVC_ANALYTE_FALLBACK_V1 — поиск по ИМЕНИ показателя: услуга без
    // панели («Д-димер» отдельной строкой в прайсе) берёт единицы и норму у
    // одноимённого показателя из справочника. Только чтение справочной
    // таблицы, доступной всему персоналу и без того.
    filters: ['id','panel_id','sort_order','name','code'],
    // LAB_MULTI_REF_V1 — ref_ranges holds the named age/sex/phase ranges as a JSON
    // array. Without this declaration bindWrite() never serialises it, bindable()
    // rejects the array with a 400, and saving ANY panel that has a named range
    // fails outright. Declaring it here also parses the value back on read, so
    // lab-settings.js and laboratory.js receive the array they expect.
    json:    ['ref_ranges'],
    embed:   {},
  },

  // LAB_TEMPLATES_V1 — the seeded laboratory catalogue (migrations 050/051) that
  // «Из каталога» browses. READ-ONLY through the API: it is reference content, not
  // clinic data, and it changes only by migration. Importing a template COPIES it
  // into lab_panels / lab_panel_analytes, which the clinic then owns and edits.
  lab_panel_templates: {
    read:  { roles: ALL_STAFF, columns: ['id','code','name','category','specimen','modality','description','preparation','sort_order','active','created_at'] },
    write: { insert: { roles: [] }, update: { roles: [] }, delete: { roles: [] } },
    filters: ['id','code','category','specimen','modality','active','name'],
    embed:   {},
  },
  lab_panel_template_analytes: {
    read:  { roles: ALL_STAFF, columns: ['id','template_id','code','name','unit','value_type','value_options','decimals','group_label','sort_order'] },
    write: { insert: { roles: [] }, update: { roles: [] }, delete: { roles: [] } },
    filters: ['id','template_id'],
    embed:   {},
  },

  // LAB_ANALYTE_LIBRARY_V1 — the parameter dictionary (migration 052) behind
  // «Из справочника» in the panel editor. Read-only for the same reason as the
  // panel catalogue above: reference content, changed only by migration. Picking a
  // parameter COPIES its name/unit/type into the panel's own analyte row, which the
  // clinic then owns — including the reference ranges, which this table has no
  // columns for and never supplies.
  lab_analyte_templates: {
    read:  { roles: ALL_STAFF, columns: ['id','code','name','category','unit','value_type','value_options','decimals','group_label','sort_order','active'] },
    write: { insert: { roles: [] }, update: { roles: [] }, delete: { roles: [] } },
    filters: ['id','code','category','value_type','active','name'],
    embed:   {},
  },

  // ─── Staff / RBAC / branch config (migration 026) ─────────────────────────
  // Dynamic RBAC roles (easymed's editable roles; separate from role_permissions).
  // admin.js, sections.js "Roles", section-crud.js, permissions.js. `permissions`
  // is the section_picker JSON blob. Config table → admin owns writes.
  roles: {
    read:  { roles: ALL_STAFF, columns: ['id','name','description','permissions','active','created_at'] },
    write: { insert: { roles: ['admin'], columns: ['name','description','permissions','active'] },
             update: { roles: ['admin'], columns: ['name','description','permissions','active'] },
             delete: { roles: ['admin'] } },
    filters: ['id','active','name'],
    embed:   {},
  },
  // User ↔ branch assignment junction. branch-context.js (selects `branches` embed),
  // employee-editor.js/cashier-shifts.js/consultation-types.js. Staff management → admin.
  user_branches: {
    read:  { roles: SHELL_READERS, columns: ['id','user_id','branch_id','created_at'] },
    write: { insert: { roles: ['admin'], columns: ['user_id','branch_id'] },
             update: { roles: ['admin'], columns: ['user_id','branch_id'] },
             delete: { roles: ['admin'] } },   // save = delete this user's rows, re-insert the ticked set
    filters: ['id','user_id','branch_id'],
    embed:   { branches: { table:'branches', fk:'branch_id', columns:['id','name','active'] } },
  },
  // Doctor specialties junction. employee-editor.js, doctor-profile.js. Admin-managed.
  user_specialties: {
    read:  { roles: ALL_STAFF, columns: ['id','user_id','specialty_slug','name_ru','name_uz','is_primary','created_at'] },
    write: { insert: { roles: ['admin'], columns: ['user_id','specialty_slug','name_ru','name_uz','is_primary'] },
             update: { roles: ['admin'], columns: ['specialty_slug','name_ru','name_uz','is_primary'] },
             delete: { roles: ['admin'] } },   // save = delete-then-insert reconcile
    filters: ['id','user_id','is_primary'],
    embed:   {},
  },
  // Job positions (config). sections.js "Positions", employee-editor.js. Admin config.
  positions: {
    read:  { roles: ALL_STAFF, columns: ['id','name','department_id','is_doctor','active','created_at'] },
    write: { insert: { roles: ['admin'], columns: ['name','department_id','is_doctor','active'] },
             update: { roles: ['admin'], columns: ['name','department_id','is_doctor','active'] },
             delete: { roles: ['admin'] } },
    filters: ['id','active','name','department_id','is_doctor'],
    embed:   {},
  },
  // Tele-medicine doctor profiles (parked catalog). sections.js "Virtual doctors". Admin config.
  virtual_doctors: {
    read:  { roles: ALL_STAFF, columns: ['id','user_id','specialty','consultation_fee','platforms','availability_note','active','created_at'] },
    write: { insert: { roles: ['admin'], columns: ['user_id','specialty','consultation_fee','platforms','availability_note','active'] },
             update: { roles: ['admin'], columns: ['user_id','specialty','consultation_fee','platforms','availability_note','active'] },
             delete: { roles: ['admin'] } },
    filters: ['id','active','user_id','created_at'],
    embed:   {},
  },
  // Doctor's saved conditions / quick-picks. doctor-profile.js (doctor self-edit).
  // Doctor owns their own set (delete-then-insert); admin can also manage.
  doctor_conditions: {
    read:  { roles: ALL_STAFF, columns: ['id','doctor_id','kind','slug','name_ru','name_uz','created_at'] },
    write: { insert: { roles: ['admin','doctor'], columns: ['doctor_id','kind','slug','name_ru','name_uz'] },
             update: { roles: ['admin','doctor'], columns: ['kind','slug','name_ru','name_uz'] },
             delete: { roles: ['admin','doctor'] } },   // save = delete-then-insert reconcile
    filters: ['id','doctor_id','kind'],
    embed:   {},
  },
  // Clinic company / legal entity. sections.js "Companies", cash-shifts-store.js. Admin config.
  companies: {
    read:  { roles: SHELL_READERS, columns: ['id','name','legal_name','tax_id','license_number','director','phone',
             'email','website','logo_url','address','active','created_at'] },
    write: { insert: { roles: ['admin'], columns: ['name','legal_name','tax_id','license_number','director','phone',
               'email','website','logo_url','address','active'] },
             update: { roles: ['admin'], columns: ['name','legal_name','tax_id','license_number','director','phone',
               'email','website','logo_url','address','active'] },
             delete: { roles: ['admin'] } },
    filters: ['id','active','name'],
    embed:   {},
  },

  // ─── Reference / catalog tables (migration 027) ───────────────────────────
  // Mostly read-only dropdown sources. Writes are catalog config → admin only.
  // These ship empty; seeding reference rows is a separate follow-up.

  // Geography — patient-registration country→region→district cascade.
  // registration.js selects id/name filtered by active (+ parent FK for the
  // cascade); sections.js "Geography" maintains the catalog. No frontend embeds.
  countries: {
    read:  { roles: ALL_STAFF, columns: ['id','name','code','active','created_at'] },
    write: { insert: { roles: ['admin'], columns: ['name','code','active'] },
             update: { roles: ['admin'], columns: ['name','code','active'] },
             delete: { roles: ['admin'] } },
    filters: ['id','active','name','code'],
    embed:   {},
  },
  regions: {
    read:  { roles: ALL_STAFF, columns: ['id','country_id','name','active','created_at'] },
    write: { insert: { roles: ['admin'], columns: ['country_id','name','active'] },
             update: { roles: ['admin'], columns: ['country_id','name','active'] },
             delete: { roles: ['admin'] } },
    filters: ['id','active','name','country_id'],   // registration.js filters by country_id (cascade)
    embed:   {},
  },
  districts: {
    read:  { roles: ALL_STAFF, columns: ['id','region_id','name','active','created_at'] },
    write: { insert: { roles: ['admin'], columns: ['region_id','name','active'] },
             update: { roles: ['admin'], columns: ['region_id','name','active'] },
             delete: { roles: ['admin'] } },
    filters: ['id','active','name','region_id'],     // registration.js filters by region_id (cascade)
    embed:   {},
  },
  // Fiscal IKPU codes. sections.js "IKPU codes", section-import-export.js.
  ikpu_codes: {
    read:  { roles: ALL_STAFF, columns: ['id','code','name','group_code','unit','default_tax_rate','active','created_at'] },
    write: { insert: { roles: ['admin'], columns: ['code','name','group_code','unit','default_tax_rate','active'] },
             update: { roles: ['admin'], columns: ['code','name','group_code','unit','default_tax_rate','active'] },
             delete: { roles: ['admin'] } },
    filters: ['id','active','code','name','group_code'],
    embed:   {},
  },
  // Marked-goods (NNM) catalogue, linked to an IKPU code. sections.js "Product NNM".
  product_nnm: {
    read:  { roles: ALL_STAFF, columns: ['id','nnm_code','name','ikpu_code_id','manufacturer','packaging','active','created_at'] },
    write: { insert: { roles: ['admin'], columns: ['nnm_code','name','ikpu_code_id','manufacturer','packaging','active'] },
             update: { roles: ['admin'], columns: ['nnm_code','name','ikpu_code_id','manufacturer','packaging','active'] },
             delete: { roles: ['admin'] } },
    filters: ['id','active','nnm_code','name','manufacturer','ikpu_code_id'],
    embed:   {},
  },
  // Service category / direction tree (self-nesting). sections.js "Product categories".
  service_categories: {
    read:  { roles: ALL_STAFF, columns: ['id','code','name','parent_id','description','active','created_at'] },
    write: { insert: { roles: ['admin'], columns: ['code','name','parent_id','description','active'] },
             update: { roles: ['admin'], columns: ['code','name','parent_id','description','active'] },
             delete: { roles: ['admin'] } },
    filters: ['id','active','name','code','parent_id'],   // tree filters by parent_id
    embed:   {},
  },
  // ICD-10 diagnosis catalogue. service-workspace.js diagnosis picker (read-only in UI).
  icd10: {
    read:  { roles: ALL_STAFF, columns: ['id','code','name','active','created_at'] },
    write: { insert: { roles: ['admin'], columns: ['code','name','active'] },
             update: { roles: ['admin'], columns: ['code','name','active'] },
             delete: { roles: ['admin'] } },
    filters: ['id','active','code','name'],
    embed:   {},
  },
  // Units of measure (unit-engine catalogue). procurement.js.
  units: {
    read:  { roles: ALL_STAFF, columns: ['id','code','name_ru','name_en','name_uz','kind','active','created_at'] },
    write: { insert: { roles: ['admin'], columns: ['code','name_ru','name_en','name_uz','kind','active'] },
             update: { roles: ['admin'], columns: ['code','name_ru','name_en','name_uz','kind','active'] },
             delete: { roles: ['admin'] } },
    filters: ['id','active','code','kind'],
    embed:   {},
  },
  // Subscription/price tariffs (read-only plan catalogue). upgrade-modal.js.
  // Uses is_active/visible_in_modal booleans (no `active` column).
  tariffs: {
    read:  { roles: ALL_STAFF, columns: ['id','key','display_name','tagline','price_monthly','currency','sort_order','visible_in_modal','is_active','created_at'] },
    write: { insert: { roles: ['admin'], columns: ['key','display_name','tagline','price_monthly','currency','sort_order','visible_in_modal','is_active'] },
             update: { roles: ['admin'], columns: ['key','display_name','tagline','price_monthly','currency','sort_order','visible_in_modal','is_active'] },
             delete: { roles: ['admin'] } },
    filters: ['id','key','is_active','visible_in_modal','sort_order'],
    embed:   {},
  },
  // Reusable service-order templates (bundle of service ids). service-picker-modal.js.
  service_templates: {
    read:  { roles: ALL_STAFF, columns: ['id','name','service_ids','active','created_at'] },
    // WIZ_TEMPLATES_REGISTRAR_V1 — saving a смета as a template is done by the
    // role that builds the смета. Retiring one is an UPDATE (active = 0), which
    // is what the template list's «×» sends, so the registrar gets that too;
    // hard DELETE stays admin-only.
    write: { insert: { roles: ['admin','registrar'], columns: ['name','service_ids','active'] },
             update: { roles: ['admin','registrar'], columns: ['name','service_ids','active'] },
             delete: { roles: ['admin'] } },
    filters: ['id','active','name'],
    // service_ids is a JSON array of service ids in a TEXT column (mig 027).
    // Without this declaration bindWrite() never serialises it, bindable()
    // rejects the array with a 400, and «Сохранить как шаблон» fails for EVERY
    // role — admin included. On read it also parses the value back, so the
    // pickers receive the array they map over instead of the string "[1,2]"
    // (which Array.isArray() rejects, showing every template as «услуг: 0»).
    json:    ['service_ids'],
    embed:   {},
  },

  // ---------------------------------------------------------------------------
  // Procurement documents (migration 028) — single-warehouse model on `products`.
  // These are purchasing/counting PAPERWORK; they never move stock. Receiving a
  // PO, issuing a requisition, and posting a stock count all go through RPCs that
  // write stock_movements + products.on_hand — so on_hand can never desync.
  // ---------------------------------------------------------------------------
  suppliers: {
    read:  { roles: ALL_STAFF, columns: ['id','name','contact_name','phone','email','notes','active','created_at'] },
    write: { insert: { roles: ['admin','inventory'], columns: ['name','contact_name','phone','email','notes','active'] },
             update: { roles: ['admin','inventory'], columns: ['name','contact_name','phone','email','notes','active'] },
             delete: { roles: [] } },   // retired via active=0, never removed (POs reference it)
    filters: ['id','active','name'],
    embed:   {},
  },
  item_suppliers: {
    read:  { roles: ALL_STAFF, columns: ['id','product_id','supplier_id','last_price','pack_factor','purchase_unit','created_at'] },
    write: { insert: { roles: ['admin','inventory'], columns: ['product_id','supplier_id','last_price','pack_factor','purchase_unit'] },
             update: { roles: ['admin','inventory'], columns: ['last_price','pack_factor','purchase_unit'] },
             delete: { roles: ['admin','inventory'] } },
    filters: ['id','product_id','supplier_id'],
    embed:   { products:  { table:'products',  fk:'product_id',  columns:['id','name','base_unit'] },
               suppliers: { table:'suppliers', fk:'supplier_id', columns:['id','name'] } },
  },
  purchase_orders: {
    read:  { roles: ALL_STAFF, columns: ['id','po_number','supplier_id','status','order_date','expected_date','total','notes','created_by','created_at','received_at'] },
    // A PO is a purchasing DOCUMENT (no stock effect). Receiving it — the only
    // step that adds stock — is a Phase-2 RPC, not a write here.
    write: { insert: { roles: ['admin','inventory'], columns: ['po_number','supplier_id','status','order_date','expected_date','total','notes','created_by'] },
             update: { roles: ['admin','inventory'], columns: ['supplier_id','status','order_date','expected_date','total','notes','received_at'] },
             delete: { roles: ['admin','inventory'] } },
    filters: ['id','status','supplier_id'],
    embed:   { suppliers: { table:'suppliers', fk:'supplier_id', columns:['id','name'] },
               users:     { table:'users',     fk:'created_by',  columns:['id','full_name'] } },
  },
  purchase_order_items: {
    read:  { roles: ALL_STAFF, columns: ['id','po_id','product_id','qty_ordered','qty_received','unit_cost','line_total'] },
    write: { insert: { roles: ['admin','inventory'], columns: ['po_id','product_id','qty_ordered','unit_cost'] },  // line_total is GENERATED
             update: { roles: ['admin','inventory'], columns: ['qty_ordered','unit_cost','qty_received'] },
             delete: { roles: ['admin','inventory'] } },
    filters: ['id','po_id','product_id'],
    embed:   { products: { table:'products', fk:'product_id', columns:['id','name','base_unit'] } },
  },
  purchase_requisitions: {
    read:  { roles: ALL_STAFF, columns: ['id','req_number','status','department_id','notes','reject_reason','requested_by','converted_po_id','created_at'] },
    // Any department head may raise a requisition; approving/issuing (the stock
    // move) and converting to a PO are Phase-2 RPCs.
    write: { insert: { roles: ['admin','inventory','doctor','nurse'], columns: ['req_number','status','department_id','notes','requested_by'] },
             update: { roles: ['admin','inventory'], columns: ['status','notes','reject_reason','converted_po_id'] },
             delete: { roles: ['admin','inventory'] } },
    filters: ['id','status','department_id','requested_by'],
    embed:   { departments: { table:'departments', fk:'department_id', columns:['id','name'] },
               users:       { table:'users',       fk:'requested_by',  columns:['id','full_name'] } },
  },
  purchase_requisition_items: {
    read:  { roles: ALL_STAFF, columns: ['id','req_id','product_id','qty','note'] },
    write: { insert: { roles: ['admin','inventory','doctor','nurse'], columns: ['req_id','product_id','qty','note'] },
             update: { roles: ['admin','inventory'], columns: ['qty','note'] },
             delete: { roles: ['admin','inventory'] } },
    filters: ['id','req_id','product_id'],
    embed:   { products: { table:'products', fk:'product_id', columns:['id','name','base_unit'] } },
  },
  stock_counts: {
    read:  { roles: ALL_STAFF, columns: ['id','count_number','status','note','counted_by','posted_at','created_at'] },
    // posted_at / status='posted' are set ONLY by the post_stock_count RPC (which
    // applies variances to on_hand) — hence not in the update column set.
    write: { insert: { roles: ['admin','inventory'], columns: ['count_number','status','note','counted_by'] },
             update: { roles: ['admin','inventory'], columns: ['status','note'] },
             delete: { roles: ['admin','inventory'] } },
    filters: ['id','status'],
    embed:   { users: { table:'users', fk:'counted_by', columns:['id','full_name'] } },
  },
  stock_count_items: {
    read:  { roles: ALL_STAFF, columns: ['id','count_id','product_id','system_qty','counted_qty','variance'] },
    write: { insert: { roles: ['admin','inventory'], columns: ['count_id','product_id','system_qty','counted_qty'] },  // variance is GENERATED
             update: { roles: ['admin','inventory'], columns: ['counted_qty'] },
             delete: { roles: ['admin','inventory'] } },
    filters: ['id','count_id','product_id'],
    embed:   { products: { table:'products', fk:'product_id', columns:['id','name','base_unit'] } },
  },

  // ---------------------------------------------------------------------------
  // Patient history (migration 029). data.js / activity-log.js.
  // ---------------------------------------------------------------------------
  patient_relationships: {
    read:  { roles: ALL_STAFF, columns: ['id','patient_id_a','patient_id_b','relation_type','created_at'] },
    write: { insert: { roles: ['admin','registrar','doctor','nurse'], columns: ['patient_id_a','patient_id_b','relation_type'] },
             update: { roles: ['admin','registrar','doctor','nurse'], columns: ['relation_type'] },
             delete: { roles: ['admin','registrar','doctor','nurse'] } },
    filters: ['id','patient_id_a','patient_id_b'],
    embed:   {},
  },
  patient_activity_log: {
    read:  { roles: ALL_STAFF, columns: ['id','patient_id','visit_id','entity_type','entity_id','entity_label','action','summary','detail','actor_user_id','actor_name','actor_role','created_at'] },
    // Append-only audit trail: any role may record an event; nobody edits/deletes.
    write: { insert: { roles: ALL_STAFF, columns: ['patient_id','visit_id','entity_type','entity_id','entity_label','action','summary','detail','actor_user_id','actor_name','actor_role'] },
             update: { roles: [] }, delete: { roles: [] } },
    filters: ['id','patient_id','visit_id','entity_type','action'],
    // colon-aliased embed: `users:actor_user_id(full_name, role)` — nests under `users`.
    embed:   { actor_user_id: { table:'users', fk:'actor_user_id', columns:['id','full_name','role'] } },
  },
};

export function tableEntry(t) { return Object.prototype.hasOwnProperty.call(REGISTRY, t) ? { table: t, ...REGISTRY[t] } : null; }
// MULTI_ROLE_SERVER_V1 — `role` is a single role name OR the caller's full
// effective set (primary + extra_roles). A grant to ANY role in the set allows
// the op: that is what «Дополнительные роли» means. An empty set allows nothing.
const asRoles = (role) => (Array.isArray(role) ? role : [role]);
export function canRead(t, role) { const e = REGISTRY[t]; return !!e && asRoles(role).some((r) => e.read.roles.includes(r)); }
export function canWrite(t, op, role) { const e = REGISTRY[t]; return !!e && !!e.write[op] && asRoles(role).some((r) => e.write[op].roles.includes(r)); }
export function readableColumns(t) { return REGISTRY[t] ? [...REGISTRY[t].read.columns] : []; }
// COLUMN_GUARD_V1 — правило закрытой колонки (см. MEDICAL_COLUMN / PAY_TERMS выше) или null.
export function columnGuard(t, col) {
  const g = REGISTRY[t] && REGISTRY[t].read.guard;
  return g && Object.prototype.hasOwnProperty.call(g, col) ? g[col] : null;
}
// Видит ли колонку целиком (во всех строках) читатель с этими ролями.
export function canSeeColumn(t, col, role) {
  const g = columnGuard(t, col);
  return !g || asRoles(role).some((r) => g.roles.includes(r));
}
export function writableColumns(t, op) { const e = REGISTRY[t]; return e && e.write[op] ? [...e.write[op].columns] : []; }
export function filterAllowed(t, col) { return !!REGISTRY[t] && REGISTRY[t].filters.includes(col); }
export function jsonColumns(t) { return (REGISTRY[t] && REGISTRY[t].json) ? [...REGISTRY[t].json] : []; }
export function embedEntry(t, name) {
  const e = REGISTRY[t];
  return e && Object.prototype.hasOwnProperty.call(e.embed, name) ? e.embed[name] : null;
}
