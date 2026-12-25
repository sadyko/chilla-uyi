// server/services/rpc/fund-cases.js
// FUND_CASES_V1 — «Фонды»: случаи пациентов, лечение которых оплачивает фонд.
//
// Все записи идут через эти функции, а не прямой записью в таблицы: правила
// (кто может, какой документ к какому фонду, запрет «Документы готовы», пока
// чего-то не хватает) живут в одном месте и не обходятся с экрана.
// Счетов и плательщиков здесь нет намеренно — это воронка (см. спецификацию).
import { hasAnyRole } from '../roles.js';
import { localDate } from '../domain/day.js';
import { FUND_KEYS, FUND_LABEL, requiredDocs, docLabel } from '../../../public/js/shared/fund-docs.js';

export class RpcError extends Error {
  constructor(msg, status = 400) { super(msg); this.status = status; }
}

const ROLES = ['admin', 'fund_manager'];
// FUND_STAGES_V2 (mig 101) — «Госпитализация», «Выписан», «Отправлено в фонд».
const STAGES = ['new', 'collecting', 'ready', 'hospitalized', 'discharged', 'sent', 'rejected'];
const GATED = new Set(['ready', 'hospitalized', 'discharged', 'sent']);
// Подписи нужны ровно для одного — объяснить сотруднику отказ его словами.
// «Нельзя удалить документ на этапе hospitalized» заставляет догадываться, о
// чём речь, хотя на экране он видит «Госпитализация».
const STAGE_RU = {
  new: 'Новый', collecting: 'Сбор документов', ready: 'Документы готовы',
  hospitalized: 'Госпитализация', discharged: 'Выписан',
  sent: 'Отправлено в фонд', rejected: 'Отказ',
};
const NOW = "strftime('%Y-%m-%dT%H:%M:%SZ','now')";

function requireRole(user) {
  if (!hasAnyRole(user, ROLES)) throw new RpcError('Your role is not allowed to perform this action.', 403);
}
const posInt = (v) => Number.isInteger(v) && v > 0;
const str = (v) => (typeof v === 'string' ? v.trim() : '');

function loadCase(db, id) {
  if (!posInt(id)) throw new RpcError('case_id must be a positive integer.', 400);
  const c = db.prepare('SELECT * FROM fund_cases WHERE id = ?').get(id);
  if (!c) throw new RpcError('fund case not found.', 404);
  // FUND_CASE_DELETE_V1 — удалённую заявку не открыть и не изменить: через
  // loadCase проходят ВСЕ действия над случаем, поэтому запрет стоит здесь,
  // а не в каждом из них по отдельности. Вернуть её может администратор
  // (fund_case_restore), и только после этого с ней снова работают.
  if (c.deleted_at) throw new RpcError('Заявка удалена. Её может вернуть администратор.', 404);
  return c;
}

function logEvent(db, caseId, kind, detail, user) {
  db.prepare('INSERT INTO fund_case_events (case_id, kind, detail, user_id) VALUES (?,?,?,?)')
    .run(caseId, kind, detail || '', (user && user.id) || null);
}

function currentDocs(db, caseId) {
  return db.prepare(`
    SELECT d.*, u.full_name AS user_name
      FROM fund_case_documents d LEFT JOIN users u ON u.id = d.created_by
     WHERE d.case_id = ? AND d.replaced_at IS NULL AND d.removed_at IS NULL
     ORDER BY d.id`).all(caseId);
}

function missingFor(db, c) {
  const have = new Set(currentDocs(db, c.id).map((d) => d.doc_key));
  return requiredDocs(c.fund).filter((k) => !have.has(k));
}

function touch(db, caseId) {
  db.prepare(`UPDATE fund_cases SET updated_at = ${NOW} WHERE id = ?`).run(caseId);
}

// Вставка текущего файла слота: прежний текущий получает replaced_at.
function putDocument(db, c, docKey, file, user) {
  const prev = db.prepare('SELECT id FROM fund_case_documents WHERE case_id = ? AND doc_key = ? AND replaced_at IS NULL AND removed_at IS NULL').get(c.id, docKey);
  if (prev) db.prepare(`UPDATE fund_case_documents SET replaced_at = ${NOW} WHERE id = ?`).run(prev.id);
  const id = db.prepare(`
    INSERT INTO fund_case_documents (case_id, doc_key, file_name, file_path, file_size, content_type, created_by)
    VALUES (?,?,?,?,?,?,?)`).run(c.id, docKey, file.file_name, file.file_path,
      Number.isFinite(file.file_size) ? file.file_size : null, file.content_type || null, (user && user.id) || null).lastInsertRowid;
  logEvent(db, c.id, prev ? 'doc_replaced' : 'doc_added', docLabel(docKey) + ': ' + file.file_name, user);
  touch(db, c.id);
  return { document: db.prepare('SELECT * FROM fund_case_documents WHERE id = ?').get(id), replaced: !!prev };
}

export function fundCaseCreate(db, args, user) {
  requireRole(user);
  const a = args || {};
  if (!posInt(a.patient_id)) throw new RpcError('patient_id must be a positive integer.', 400);
  if (!FUND_KEYS.includes(a.fund)) throw new RpcError('fund must be one of: ' + FUND_KEYS.join(', '), 400);
  if (!db.prepare('SELECT 1 FROM patients WHERE id = ?').get(a.patient_id)) throw new RpcError('patient not found.', 400);
  return db.transaction(() => {
    const id = db.prepare('INSERT INTO fund_cases (patient_id, fund, note, created_by) VALUES (?,?,?,?)')
      .run(a.patient_id, a.fund, str(a.note), (user && user.id) || null).lastInsertRowid;
    logEvent(db, id, 'created', '', user);
    return { case: db.prepare('SELECT * FROM fund_cases WHERE id = ?').get(id) };
  })();
}

export function fundCaseAttach(db, args, user) {
  requireRole(user);
  const a = args || {};
  const c = loadCase(db, a.case_id);
  if (!requiredDocs(c.fund).includes(a.doc_key)) {
    throw new RpcError(`document ${a.doc_key} is not required for fund ${c.fund}.`, 400);
  }
  const fileName = str(a.file_name);
  const filePath = str(a.file_path);
  if (!fileName) throw new RpcError('file_name is required.', 400);
  // Путь — только в папке этого случая и слота: иначе к случаю можно было бы
  // «приложить» чужой файл, просто передав его путь.
  if (!filePath.startsWith(`fund-cases/${c.id}/${a.doc_key}/`) || filePath.includes('..')
      || !/^[^/]+$/.test(filePath.slice(`fund-cases/${c.id}/${a.doc_key}/`.length))) {
    throw new RpcError('file_path must be inside this case and document folder.', 400);
  }
  return db.transaction(() => putDocument(db, c, a.doc_key, {
    file_name: fileName, file_path: filePath, file_size: a.file_size, content_type: a.content_type,
  }, user))();
}

// Перенос документа (паспорта) из прошлого случая ТОГО ЖЕ пациента: та же
// запись файла, без повторной загрузки.
export function fundCaseReuseDoc(db, args, user) {
  requireRole(user);
  const a = args || {};
  const c = loadCase(db, a.case_id);
  if (!posInt(a.from_document_id)) throw new RpcError('from_document_id must be a positive integer.', 400);
  // EASYMED_REVIEW clinical-documents-funds-8 — только ТЕКУЩИЙ документ ЖИВОГО случая:
  // fundCaseGet предлагает именно такие, но окно, открытое до «Удалить»/«Заменить»
  // в соседнем случае или до удаления заявки, прислало бы id убранного файла —
  // и чужой паспорт вернулся бы через «Взять из прошлого случая».
  const src = db.prepare(`
    SELECT d.*, fc.patient_id FROM fund_case_documents d JOIN fund_cases fc ON fc.id = d.case_id
     WHERE d.id = ? AND d.replaced_at IS NULL AND d.removed_at IS NULL AND fc.deleted_at IS NULL`).get(a.from_document_id);
  if (!src) throw new RpcError('Документ больше не приложен к прошлому случаю: его заменили или удалили. Обновите окно случая.', 404);
  if (src.patient_id !== c.patient_id) throw new RpcError('document must belong to the same patient.', 400);
  if (src.case_id === c.id) throw new RpcError('document already belongs to this case.', 400);
  if (!requiredDocs(c.fund).includes(src.doc_key)) {
    throw new RpcError(`document ${src.doc_key} is not required for fund ${c.fund}.`, 400);
  }
  return db.transaction(() => {
    const r = putDocument(db, c, src.doc_key, src, user);
    return { document: r.document };
  })();
}

// FUND_DOC_REMOVE_V1 — убрать ошибочно приложенный документ.
//
// Нужно затем же, зачем «Заменить», но для случая, когда правильного файла под
// рукой ещё нет: приложили паспорт вместо направления — слот должен вернуться
// в «Не приложен», а не держать неверный документ до тех пор, пока найдётся
// замена. Этап, требующий этого документа, снова закрывается — так и надо.
//
// Удаление МЯГКОЕ: строка остаётся, файл в хранилище не трогается. Ту же
// запись мог перенести к себе соседний случай того же пациента
// (fund_case_reuse_doc), и физическое удаление выбило бы документ у него.
// История случая сохраняет и загрузку, и удаление — по документам фондов
// спрашивают именно тогда, когда случай дошёл до проверки.
export function fundCaseRemoveDoc(db, args, user) {
  requireRole(user);
  const a = args || {};
  const c = loadCase(db, a.case_id);
  if (!posInt(a.document_id)) throw new RpcError('document_id must be a positive integer.', 400);
  const doc = db.prepare('SELECT * FROM fund_case_documents WHERE id = ?').get(a.document_id);
  if (!doc) throw new RpcError('document not found.', 404);
  // Документ ДРУГОГО случая не трогаем, даже если он того же пациента: иначе
  // удаление из одного случая выбило бы документ у соседнего.
  if (doc.case_id !== c.id) throw new RpcError('document belongs to another case.', 400);
  if (doc.replaced_at || doc.removed_at) throw new RpcError('document is already gone.', 400);
  // Этап, который ТРЕБУЕТ документов, нельзя оставить без них задним числом.
  //
  // Иначе случай останется стоять на «Документы готовы» или дальше, а
  // документов не будет — и обещание, которое даёт эта проверка при переходе
  // вперёд, окажется ложью ровно там, где на него полагаются: при сверке с
  // фондом.
  //
  // ВЫХОД У СОТРУДНИКА РАЗНЫЙ, и сообщение обязано называть тот, который
  // работает. С «Документы готовы» случай возвращают на «Сбор документов» в
  // один щелчок. Но из «Госпитализации» и «Выписан» (FUND_INPATIENT_V1) назад
  // ходу НЕТ — эти этапы ставит стационар, и ручной возврат сервер отклоняет.
  // Совет «верните на Сбор документов» там был бы тупиком: сотрудник пошёл бы
  // его выполнять и получил второй отказ. Неверный файл в этих этапах
  // исправляют «Заменить» — она не гейтится и не оставляет комплект неполным.
  if (GATED.has(c.stage)) {
    const back = c.stage === 'ready';
    throw new RpcError(
      `Нельзя удалить документ на этапе «${STAGE_RU[c.stage] || c.stage}»: `
      + (back
        ? 'сначала верните случай на «Сбор документов».'
        : 'замените неверный файл кнопкой «Заменить» — она работает на любом этапе.'), 400);
  }

  return db.transaction(() => {
    db.prepare(`UPDATE fund_case_documents SET removed_at = ${NOW} WHERE id = ?`).run(doc.id);
    logEvent(db, c.id, 'doc_removed', docLabel(doc.doc_key) + ': ' + doc.file_name, user);
    touch(db, c.id);
    return { removed: true, doc_key: doc.doc_key };
  })();
}

export function fundCaseSetStage(db, args, user) {
  requireRole(user);
  const a = args || {};
  const c = loadCase(db, a.case_id);
  if (!STAGES.includes(a.stage)) throw new RpcError('stage must be one of: ' + STAGES.join(', '), 400);
  // FUND_INPATIENT_V1 — эти два этапа ставит стационар (поступление и выписка),
  // руками — никто, включая админа: иначе доска фондов разошлась бы с тем, кто
  // на самом деле лежит в палате.
  if (SYSTEM_STAGES[a.stage]) throw new RpcError(SYSTEM_STAGES[a.stage], 400);
  // И назад из них — тоже нет: вернуть госпитализированного на «Сбор
  // документов» значит, что пациент лежит в палате, а доска говорит иное, и
  // обратно в «Госпитализацию» его уже никто не поставит. Вперёд («Отправлено
  // в фонд») и в «Отказ» — можно. Неверный скан на этом этапе — «Заменить».
  if (SYSTEM_STAGES[c.stage] && PRE_HOSPITAL.has(a.stage)) {
    throw new RpcError('Случай уже в стационаре («' + STAGE_RU[c.stage] + '»): вернуть его на «'
      + STAGE_RU[a.stage] + '» нельзя. Неверный документ — «Заменить» в карточке.', 400);
  }
  if (GATED.has(a.stage)) {
    const missing = missingFor(db, c);
    if (missing.length) throw new RpcError('Не хватает документов: ' + missing.map(docLabel).join(', '), 400);
  }
  return db.transaction(() => {
    db.prepare(`UPDATE fund_cases SET stage = ?, updated_at = ${NOW} WHERE id = ?`).run(a.stage, c.id);
    logEvent(db, c.id, 'stage', c.stage + ' → ' + a.stage, user);
    return { case: db.prepare('SELECT * FROM fund_cases WHERE id = ?').get(c.id) };
  })();
}

// FUND_SET_FUND_V1 — исправить фонд у случая, заведённого не на тот фонд.
//
// Документы остаются при случае: что нужно новому фонду — засчитывается, что
// не нужно (сертификат VAQF после перехода на гос. страхование) — хранится, но
// не считается (см. docs_have в доске). Правило «без документов дальше нельзя»
// действует и здесь: на «Документы готовы» и дальше фонд меняется, только если
// у НОВОГО фонда всё приложено, — иначе случай оказался бы за воротами с
// недостающими документами. Тогда сначала назад на «Сбор документов».
export function fundCaseSetFund(db, args, user) {
  requireRole(user);
  const a = args || {};
  const c = loadCase(db, a.case_id);
  if (!FUND_KEYS.includes(a.fund)) throw new RpcError('fund must be one of: ' + FUND_KEYS.join(', '), 400);
  if (a.fund === c.fund) throw new RpcError('Случай уже на фонде «' + FUND_LABEL[c.fund] + '».', 400);
  if (GATED.has(c.stage)) {
    const missing = missingFor(db, { ...c, fund: a.fund });
    if (missing.length) {
      throw new RpcError('Нельзя сменить фонд на этапе «' + STAGE_RU[c.stage] + '»: у фонда «' + FUND_LABEL[a.fund]
        + '» не хватает документов: ' + missing.map(docLabel).join(', ')
        + '. Сначала верните случай на «Сбор документов».', 400);
    }
  }
  return db.transaction(() => {
    db.prepare(`UPDATE fund_cases SET fund = ?, updated_at = ${NOW} WHERE id = ?`).run(a.fund, c.id);
    logEvent(db, c.id, 'fund', FUND_LABEL[c.fund] + ' → ' + FUND_LABEL[a.fund], user);
    return { case: db.prepare('SELECT * FROM fund_cases WHERE id = ?').get(c.id) };
  })();
}

// FUND_INPATIENT_V1 — этапы до стационара: из системных этапов в них не вернуться.
const PRE_HOSPITAL = new Set(['new', 'collecting', 'ready']);

// FUND_INPATIENT_V1 — этапы, которые ставит только стационар, и почему.
const SYSTEM_STAGES = {
  hospitalized: 'Этап «Госпитализация» ставится автоматически при поступлении пациента в стационар.',
  discharged: 'Этап «Выписан» ставится автоматически при выписке пациента из стационара.',
};

// Зовётся из admitPatient ВНУТРИ его транзакции: поступление и перевод случаев
// либо случаются вместе, либо не случаются вовсе. Переводятся ВСЕ случаи
// пациента в «Документы готовы» (владелец так решил: по каждому направлению
// лечение одно и то же поступление). Случай с неполными документами не
// трогаем — правило «без документов дальше нельзя» действует и здесь.
// Роль не проверяем: вызывающий уже прошёл проверку стационара.
export function fundCasesOnAdmit(db, patientId, admissionId, user) {
  const rows = db.prepare("SELECT id FROM fund_cases WHERE patient_id = ? AND stage = 'ready' AND deleted_at IS NULL").all(patientId);
  for (const { id } of rows) {
    db.prepare(`UPDATE fund_cases SET stage = 'hospitalized', admission_id = ?, updated_at = ${NOW} WHERE id = ?`).run(admissionId, id);
    logEvent(db, id, 'stage', 'ready → hospitalized · автоматически: поступление в стационар', user);
  }
  return rows.length;
}

// Зовётся из dischargePatient внутри его транзакции. Только случаи ЭТОГО
// поступления и только из «Госпитализации» — случай, который уже увели в
// «Отправлено в фонд» или «Отказ», выписка назад не тянет.
export function fundCasesOnDischarge(db, admissionId, user) {
  const rows = db.prepare("SELECT id FROM fund_cases WHERE admission_id = ? AND stage = 'hospitalized' AND deleted_at IS NULL").all(admissionId);
  for (const { id } of rows) {
    db.prepare(`UPDATE fund_cases SET stage = 'discharged', updated_at = ${NOW} WHERE id = ?`).run(id);
    logEvent(db, id, 'stage', 'hospitalized → discharged · автоматически: выписка из стационара', user);
  }
  return rows.length;
}

export function fundCaseBoard(db, args, user) {
  requireRole(user);
  const a = args || {};
  // FUND_CASE_DELETE_V1 — удалённые заявки не показываем НИГДЕ, где заявки
  // считают или перечисляют. Условие первое в списке: добавится новый фильтр
  // ниже — оно уже на месте.
  const where = ['c.deleted_at IS NULL'];
  const params = [];
  if (a.fund) {
    if (!FUND_KEYS.includes(a.fund)) throw new RpcError('unknown fund.', 400);
    where.push('c.fund = ?'); params.push(a.fund);
  }
  // Период — по дате создания случая, в МЕСТНЫХ сутках (как весь остальной код,
  // domain/day.js). Границы необязательны и независимы.
  for (const [key, op] of [['from', '>='], ['to', '<=']]) {
    if (a[key] == null || a[key] === '') continue;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(a[key]))) throw new RpcError(key + ' must be YYYY-MM-DD.', 400);
    where.push(`${localDate('c.created_at')} ${op} date(?)`); params.push(a[key]);
  }
  const q = str(a.search);
  if (q) {
    // lower_uni, а не LIKE: встроенный LIKE складывает регистр только для ASCII.
    const like = '%' + q.replace(/[%_]/g, '') + '%';
    const digits = q.replace(/\D/g, '');
    const conds = [
      "lower_uni(COALESCE(p.full_name,'')) LIKE lower_uni(?)",
      "lower_uni(COALESCE(p.phone,'')) LIKE lower_uni(?)",
      "lower_uni(COALESCE(p.mrn,'')) LIKE lower_uni(?)",
    ];
    params.push(like, like, like);
    // Телефоны хранятся отформатированными («+998 90 000 00 39») — ищем и по цифрам.
    if (digits.length >= 5) {
      conds.push("REPLACE(REPLACE(REPLACE(COALESCE(p.phone,''),' ',''),'+',''),'-','') LIKE ?");
      params.push('%' + digits + '%');
    }
    where.push('(' + conds.join(' OR ') + ')');
  }
  const rows = db.prepare(`
    SELECT c.id, c.patient_id, c.fund, c.stage, c.note, c.created_at,
           p.full_name AS patient_name, p.phone, p.mrn,
           (SELECT GROUP_CONCAT(DISTINCT d.doc_key) FROM fund_case_documents d
             WHERE d.case_id = c.id AND d.replaced_at IS NULL AND d.removed_at IS NULL) AS doc_keys
      FROM fund_cases c JOIN patients p ON p.id = c.patient_id
     ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
     ORDER BY c.created_at DESC, c.id DESC
     LIMIT 1000`).all(...params);
  // FUND_SET_FUND_V1 — «приложено» считаем только по документам, которые
  // нужны ТЕКУЩЕМУ фонду: после смены фонда лишний документ остаётся при
  // случае, но значок не должен показать «4/3».
  return {
    rows: rows.map(({ doc_keys, ...r }) => {
      const need = requiredDocs(r.fund);
      const have = new Set(String(doc_keys || '').split(',').filter(Boolean));
      return { ...r, docs_have: need.filter((k) => have.has(k)).length, docs_need: need.length };
    }),
  };
}

export function fundCaseGet(db, args, user) {
  requireRole(user);
  const c = loadCase(db, (args || {}).case_id);
  const p = db.prepare('SELECT full_name, phone, mrn FROM patients WHERE id = ?').get(c.patient_id) || {};
  const docs = currentDocs(db, c.id);
  const have = new Set(docs.map((d) => d.doc_key));
  const events = db.prepare(`
    SELECT e.kind, e.detail, e.created_at, u.full_name AS user_name
      FROM fund_case_events e LEFT JOIN users u ON u.id = e.user_id
     WHERE e.case_id = ? ORDER BY e.id DESC LIMIT 100`).all(c.id);
  // Кандидаты на перенос: текущие документы других случаев этого пациента по
  // слотам, которые здесь нужны и ещё пусты. Самый свежий на каждый слот.
  // Удалённые заявки (EASYMED_REVIEW clinical-documents-funds-8) не в счёт: «записи не
  // должно было быть», и её файлы не предлагаются, пока администратор её не вернёт.
  const reusable = [];
  const seen = new Set();
  for (const r of db.prepare(`
      SELECT d.id, d.doc_key, d.file_name, d.created_at, d.case_id
        FROM fund_case_documents d JOIN fund_cases fc ON fc.id = d.case_id
       WHERE fc.patient_id = ? AND fc.id <> ? AND fc.deleted_at IS NULL
         AND d.replaced_at IS NULL AND d.removed_at IS NULL
       ORDER BY d.id DESC`).all(c.patient_id, c.id)) {
    if (seen.has(r.doc_key) || have.has(r.doc_key) || !requiredDocs(c.fund).includes(r.doc_key)) continue;
    seen.add(r.doc_key);
    reusable.push(r);
  }
  return {
    case: { ...c, patient_name: p.full_name || '', phone: p.phone || '', mrn: p.mrn || '' },
    docs,
    missing: requiredDocs(c.fund).filter((k) => !have.has(k)),
    events,
    reusable,
  };
}
