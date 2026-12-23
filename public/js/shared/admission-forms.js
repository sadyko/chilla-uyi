// ADMISSION_FORMS_V1 — документы госпитализации: описание бланков и проверка
// значений.
//
// После поступления сестра заполняет бумажный бланк: на ребёнка — «Chaqaloq
// holati toʻgʻrisida maʼlumotnoma», на мать — «Tugʻruqdan keyingi holatni
// baholash uchun chek-list». Здесь каждый бланк описан ОДИН раз — разделы, поля,
// варианты, допустимые границы, — и этим описанием пользуются все трое:
//   · окно заполнения (views/admission-forms.js) рисует по нему поля;
//   · сервер (rpc/admission-forms.js) проверяет им запрос;
//   · печать (shared/admission-form-print.js) собирает по нему бланк.
// Поправить бланк вслед за бумагой — значит поправить описание здесь; ни экран,
// ни сервер, ни база (поля лежат одним JSON) менять не нужно.
//
// Подписи — по-русски: это ключи словаря i18n-strings.js, как и везде в приложении.
// Узбекские переводы в словаре взяты с бумажных бланков.
//
// Здесь только чистые правила, без сети и без DOM — их проверяет Node.

// Варианты ответа «нет / есть» (на бланке — «Yoʻq / Bor: ____»).
const NO = 'Нет';
const YES = 'Есть';

// Тип поля              что хранится в data
//   number   число      key                     (min, max, integer)
//   time     ЧЧ:ММ      key
//   datetime            key = 'YYYY-MM-DDTHH:MM' (как отдаёт <input type=datetime-local>)
//   choice   один из    key = value варианта
//   multi    несколько  key = [value, …]
//   yesno    нет/есть   key = 'no' | 'yes', key_note — пояснение при «есть»
//   bp       давление   key_sys, key_dia
//   text     строка     key                     (max, long — многострочное)
export const FORMS = {
  // -------------------------------------------------------------------------
  // CHAQALOQ HOLATI TOʻGʻRISIDA MAʼLUMOTNOMA
  // -------------------------------------------------------------------------
  baby_status: {
    title: 'Справка о состоянии ребёнка',
    numberLabel: 'Справка №',
    intro: {
      title: 'Сведения о ребёнке',
      // Это система знает сама — сестра их не набирает.
      auto: [
        { label: 'Ф.И.О.', from: 'patient_name' },
        { label: 'Дата рождения', from: 'birth_date' },
        { label: 'Пол', from: 'sex' },
        { label: 'Ф.И.О. матери', from: 'mother_name' },
        { label: 'Дата и время поступления', from: 'admitted_at' },
      ],
      fields: [
        // Справку отдают родителям при выписке — обычно раньше, чем выписку
        // проведут в системе. Поэтому время выписки можно вписать заранее.
        { key: 'discharge_at', label: 'Дата и время выписки домой', type: 'datetime' },
      ],
    },
    sections: [
      { title: 'Антропометрические показатели', table: true, fields: [
        { key: 'weight_g',  label: 'Масса тела',                unit: 'г',        type: 'number', min: 300, max: 20000, integer: true, summary: true },
        { key: 'length_cm', label: 'Рост',                      unit: 'см',       type: 'number', min: 20,  max: 120,  summary: true },
        { key: 'head_cm',   label: 'Окружность головы',         unit: 'см',       type: 'number', min: 15,  max: 70 },
        { key: 'chest_cm',  label: 'Окружность грудной клетки', unit: 'см',       type: 'number', min: 15,  max: 80 },
        { key: 'temp_c',    label: 'Температура тела',          unit: '°C',       type: 'number', min: 30,  max: 43,   summary: true },
        { key: 'bilirubin', label: 'Билирубин',                 unit: 'мкмоль/л', type: 'number', min: 0,   max: 1000, summary: true },
      ] },
      { title: 'Сведения о кормлении', fields: [
        { key: 'last_feed_time', label: 'Время последнего кормления', type: 'time' },
        { key: 'feed_type', label: 'Вид питания', type: 'choice', summary: true, options: [
          { value: 'breast',  label: 'Грудное молоко' },
          { value: 'formula', label: 'Молочная смесь' },
          { value: 'mixed',   label: 'Смешанное вскармливание' },
        ] },
      ] },
      { title: 'Физиологическое состояние', fields: [
        { key: 'last_urine_time', label: 'Время последнего мочеиспускания', type: 'time' },
        { key: 'last_stool_time', label: 'Время последнего стула', type: 'time' },
      ] },
    ],
  },

  // -------------------------------------------------------------------------
  // TUGʻRUQDAN KEYINGI HOLATNI BAHOLASH UCHUN CHEK-LIST
  // Пока здесь пункты 1–11 — то, что было видно на присланном бланке. Остальные
  // пункты добавляются сюда же, новыми строками.
  // -------------------------------------------------------------------------
  postpartum_check: {
    title: 'Чек-лист состояния после родов',
    numberLabel: 'Чек-лист №',
    intro: {
      title: null,
      auto: [
        { label: 'Ф.И.О.', from: 'patient_name' },
        { label: 'Возраст', from: 'age' },
        { label: 'Палата', from: 'ward' },
      ],
      fields: [
        { key: 'bp',     label: 'АД',                    unit: 'мм рт.ст.', type: 'bp', summary: true },
        { key: 'temp_c', label: 'Температура пациентки', unit: '°C',        type: 'number', min: 30, max: 43, summary: true },
        { key: 'pulse',  label: 'Пульс пациентки',       unit: 'уд/мин',    type: 'number', min: 30, max: 250, integer: true, summary: true },
        { key: 'skin',   label: 'Цвет кожных покровов', type: 'text', max: 200 },
        { key: 'mood',   label: 'Настроение',           type: 'text', max: 200 },
      ],
    },
    sections: [
      { title: 'Общее состояние', fields: [
        { no: 1, key: 'complaints',    label: 'Жалобы', type: 'yesno', summary: true },
        { no: 2, key: 'delivery_type', label: 'Вид родов', type: 'choice', summary: true, options: [
          { value: 'natural',  label: 'Естественные' },
          { value: 'cesarean', label: 'Кесарево сечение' },
        ] },
        { no: 3, key: 'pregnancy_no',  label: 'Какая по счёту беременность', type: 'number', min: 1, max: 30, integer: true },
        { no: 4, key: 'child_no',      label: 'Какой по счёту ребёнок',      type: 'number', min: 1, max: 30, integer: true },
        { no: 5, key: 'complications', label: 'Осложнения', type: 'yesno' },
      ] },
      { title: 'Лекарственные средства', fields: [
        { no: 6, key: 'medications', label: 'Принимаемые лекарства', type: 'text', max: 2000, long: true },
        { no: 7, key: 'allergy',     label: 'Аллергия у пациентки', type: 'yesno', yesLabel: 'Есть (какая)' },
      ] },
      { title: 'Состояние матки', fields: [
        // На бланке три галочки, и третья не исключает первых двух: матка может
        // сокращаться и при этом быть болезненной.
        { no: 8, key: 'uterus', label: 'Матка', type: 'multi', options: [
          { value: 'contracting',     label: 'Сокращается' },
          { value: 'not_contracting', label: 'Не сокращается' },
          { value: 'painful',         label: 'Болезненна при пальпации' },
        ] },
        { no: 9,  key: 'fundus_level', label: 'Высота дна матки', type: 'text', max: 200 },
        { no: 10, key: 'consistency',  label: 'Консистенция', type: 'choice', options: [
          { value: 'firm', label: 'Плотная' },
          { value: 'soft', label: 'Мягкая' },
        ] },
      ] },
      { title: 'Лохии', fields: [
        { no: 11, key: 'lochia', label: 'Наличие лохий', type: 'yesno' },
      ] },
    ],
  },
};

export const FORM_KINDS = Object.keys(FORMS);

// Какой документ положен пациенту: младенцу — справка, остальным — чек-лист.
// «Младенец» решает карточка, тем же правилом, что и блок «Мать» (isBaby).
export function formKindFor(baby) { return baby ? 'baby_status' : 'postpartum_check'; }

// Все поля бланка одним списком, в порядке бумаги.
export function formFields(kind) {
  const form = FORMS[kind];
  if (!form) return [];
  return [...(form.intro.fields || []), ...form.sections.flatMap((s) => s.fields)];
}

// Какие ключи data принадлежат полю.
export function fieldKeys(f) {
  if (f.type === 'bp') return [f.key + '_sys', f.key + '_dia'];
  if (f.type === 'yesno') return [f.key, f.key + '_note'];
  return [f.key];
}

const same = (s) => s;

// Подпись поля вместе с единицей: «Масса тела, г».
export function fieldLabel(f, tr = same) {
  return tr(f.label) + (f.unit ? ', ' + tr(f.unit) : '');
}

// ---------------------------------------------------------------------------
// Проверка значений
// ---------------------------------------------------------------------------
const BP_LIMITS = { sys: { min: 40, max: 300 }, dia: { min: 20, max: 200 } };
const MAX_NOTE = 500;   // пояснение к «есть»
const DEFAULT_TEXT_MAX = 500;

const blank = (v) => v === undefined || v === null || (typeof v === 'string' && v.trim() === '');
const pad2 = (n) => String(n).padStart(2, '0');

// Число из поля ввода: «36,6» набирают так же часто, как «36.6».
function toNumber(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : NaN;
  if (typeof v !== 'string') return NaN;
  const s = v.trim().replace(',', '.');
  return /^-?\d+(\.\d+)?$/.test(s) ? Number(s) : NaN;
}

function cleanNumber(v, lim, label) {
  const n = toNumber(v);
  if (Number.isNaN(n)) return { error: { code: 'number', field: label } };
  if (lim.integer && !Number.isInteger(n)) return { error: { code: 'integer', field: label } };
  if (n < lim.min || n > lim.max) return { error: { code: 'range', field: label, min: lim.min, max: lim.max } };
  return { value: n };
}

export function isYmd(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(typeof s === 'string' ? s : '');
  if (!m) return false;
  const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
  const dt = new Date(Date.UTC(y, mo - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d;
}
const isTime = (s) => typeof s === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(s);
const isDateTime = (s) => typeof s === 'string' && s.length === 16 && s[10] === 'T' && isYmd(s.slice(0, 10)) && isTime(s.slice(11));

function cleanText(v, max, label) {
  if (typeof v !== 'string') return { error: { code: 'text', field: label } };
  const s = v.trim();
  if (s.length > max) return { error: { code: 'text_long', field: label, max } };
  return { value: s };
}

/**
 * Привести присланные значения к виду, в котором документ хранится.
 * Возвращает { data, error }: data — только известные поля с непустыми
 * значениями; error — первая найденная ошибка ({ code, field, min, max }) или
 * null. Чужие ключи молча отбрасываются: бланк задаёт, что в нём бывает.
 */
export function cleanFormData(kind, input) {
  if (!FORMS[kind]) return { data: {}, error: { code: 'kind', field: String(kind) } };
  const src = (input && typeof input === 'object') ? input : {};
  const data = {};
  const fail = (error) => ({ data: {}, error });

  for (const f of formFields(kind)) {
    const v = src[f.key];
    if (f.type === 'bp') {
      const sys = src[f.key + '_sys'], dia = src[f.key + '_dia'];
      if (blank(sys) && blank(dia)) continue;
      if (blank(sys) || blank(dia)) return fail({ code: 'bp_pair', field: f.label });
      const a = cleanNumber(sys, { ...BP_LIMITS.sys, integer: true }, f.label);
      if (a.error) return fail(a.error);
      const b = cleanNumber(dia, { ...BP_LIMITS.dia, integer: true }, f.label);
      if (b.error) return fail(b.error);
      data[f.key + '_sys'] = a.value; data[f.key + '_dia'] = b.value;
      continue;
    }
    if (f.type === 'multi') {
      if (v === undefined || v === null) continue;
      if (!Array.isArray(v)) return fail({ code: 'choice', field: f.label });
      const known = f.options.map((o) => o.value);
      if (v.some((x) => !known.includes(x))) return fail({ code: 'choice', field: f.label });
      const picked = known.filter((x) => v.includes(x));   // без повторов, в порядке бланка
      if (picked.length) data[f.key] = picked;
      continue;
    }
    if (blank(v)) continue;   // пояснение к «есть» без самого ответа сюда и попадает: не хранится
    if (f.type === 'number') {
      const r = cleanNumber(v, f, f.label);
      if (r.error) return fail(r.error);
      data[f.key] = r.value;
    } else if (f.type === 'time') {
      if (!isTime(v)) return fail({ code: 'time', field: f.label });
      data[f.key] = v;
    } else if (f.type === 'datetime') {
      if (!isDateTime(v)) return fail({ code: 'datetime', field: f.label });
      data[f.key] = v;
    } else if (f.type === 'choice') {
      if (!f.options.some((o) => o.value === v)) return fail({ code: 'choice', field: f.label });
      data[f.key] = v;
    } else if (f.type === 'yesno') {
      if (v !== 'yes' && v !== 'no') return fail({ code: 'choice', field: f.label });
      data[f.key] = v;
      const note = src[f.key + '_note'];
      if (v === 'yes' && !blank(note)) {
        const r = cleanText(note, MAX_NOTE, f.label);
        if (r.error) return fail(r.error);
        data[f.key + '_note'] = r.value;
      }
    } else if (f.type === 'text') {
      const r = cleanText(v, f.max || DEFAULT_TEXT_MAX, f.label);
      if (r.error) return fail(r.error);
      if (r.value) data[f.key] = r.value;
    }
  }
  return { data, error: null };
}

// ---------------------------------------------------------------------------
// Показ значений (карточка и печать)
// ---------------------------------------------------------------------------

// «2026-11-09T11:30» → «09.11.2026 11:30». Без new Date(): значение и так
// местное, а разбор через Date сдвинул бы его на часовой пояс.
export function formatDateTime(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(String(s || ''));
  return m ? `${m[3]}.${m[2]}.${m[1]} ${m[4]}:${m[5]}` : '';
}
// «2026-11-06» → «06.11.2026».
export function formatYmd(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(s || ''));
  return m ? `${m[3]}.${m[2]}.${m[1]}` : '';
}

// Значение поля строкой; пустая строка — поле не заполнено.
export function displayValue(f, data, tr = same) {
  const d = data || {};
  const v = d[f.key];
  if (f.type === 'bp') {
    const sys = d[f.key + '_sys'], dia = d[f.key + '_dia'];
    return sys == null || dia == null ? '' : sys + '/' + dia;
  }
  if (f.type === 'multi') {
    return (Array.isArray(v) ? v : []).map((x) => (f.options.find((o) => o.value === x) || {}).label).filter(Boolean).map((l) => tr(l)).join(', ');
  }
  if (v === undefined || v === null || v === '') return '';
  if (f.type === 'choice') { const o = f.options.find((x) => x.value === v); return o ? tr(o.label) : ''; }
  if (f.type === 'yesno') {
    if (v === 'no') return tr(NO);
    const note = d[f.key + '_note'];
    return tr(YES) + (note ? ': ' + note : '');
  }
  if (f.type === 'datetime') return formatDateTime(v);
  return String(v);
}

// Подписи вариантов «нет / есть» для поля (у аллергии — «Есть (какая)»).
export function yesNoLabels(f) { return { no: f.noLabel || NO, yes: f.yesLabel || YES }; }

// Что показать на карточке под заголовком: заполненные поля из отмеченных summary.
export function summaryRows(kind, data, tr = same) {
  return formFields(kind)
    .filter((f) => f.summary)
    .map((f) => ({ label: fieldLabel(f, tr), value: displayValue(f, data, tr) }))
    .filter((r) => r.value !== '');
}

// Полных лет по дате рождения (для строки «Возраст» в чек-листе матери).
// По календарю, а не через new Date(dob): дата без времени читается как полночь
// UTC, и западнее Гринвича день рождения съехал бы на сутки.
export function ageYears(dob, now = new Date()) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(dob || ''));
  if (!m) return null;
  const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
  let age = now.getFullYear() - y;
  if (now.getMonth() + 1 < mo || (now.getMonth() + 1 === mo && now.getDate() < d)) age -= 1;
  return age >= 0 ? age : null;
}

// Сегодня по местному календарю, 'YYYY-MM-DD' — дата нового документа.
export function todayYmd(now = new Date()) {
  return now.getFullYear() + '-' + pad2(now.getMonth() + 1) + '-' + pad2(now.getDate());
}
