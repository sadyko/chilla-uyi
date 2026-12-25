// LAB_SAVE_BATCH_V1 — сохранение всей панели ОДНИМ запросом и одной транзакцией.
//
// Было: клиент слал по HTTP-запросу на КАЖДЫЙ показатель. На loopback это
// незаметно, но лаборатория работает по сети клиники, и общий анализ крови из
// 28 показателей превращался в 29 последовательных обращений: при RTT 40 мс —
// больше секунды ожидания на пустом месте (сама вставка в SQLite занимает
// 0.06 мс).
//
// Хуже задержки была НЕАТОМАРНОСТЬ: обрыв связи на четырнадцатом показателе
// оставлял панель наполовину записанной, а статус услуги — непереведённым.
// Для результатов анализов это опаснее медленного сохранения: половина бланка
// выглядит как полный бланк.
//
// Теперь весь бланк уходит одним вызовом и пишется в одной транзакции: либо
// сохраняются все показатели и статус, либо не меняется ничего.

import { hasAnyRole } from '../roles.js';

export class RpcError extends Error {
  constructor(msg, status = 400) { super(msg); this.status = status; }
}

// Те же роли, что у прямой записи в lab_results (schema-registry): RPC не
// должен становиться обходным путём для тех, кому таблица закрыта.
const WRITE_ROLES = ['admin', 'lab'];

const FLAGS = new Set(['normal', 'high', 'low', 'abnormal', 'critical']);

export function saveLabResults(db, args, user) {
  if (!hasAnyRole(user, WRITE_ROLES)) {
    throw new RpcError('Сохранять результаты анализов может лаборатория или администратор.', 403);
  }
  const a = args || {};
  const vsId = Number(a.visit_service_id);
  if (!Number.isInteger(vsId) || vsId <= 0) throw new RpcError('Не указана услуга.', 400);

  const order = db.prepare('SELECT id, status FROM visit_services WHERE id = ?').get(vsId);
  if (!order) throw new RpcError('Услуга не найдена.', 400);

  const rows = Array.isArray(a.rows) ? a.rows : [];
  if (!rows.length) throw new RpcError('Нет ни одного показателя для сохранения.', 400);

  // notes и flag NOT NULL (миграция 006): передать null — значит перебить
  // умолчание колонки и получить отказ на вставке. Нормализуем здесь, чтобы
  // правило жило в одном месте.
  const notes = String(a.notes == null ? '' : a.notes);
  const enteredBy = user && user.id ? user.id : null;

  const clean = rows.map((r, i) => {
    const parameter = String((r && r.parameter) || '').trim();
    if (!parameter) throw new RpcError('Показатель №' + (i + 1) + ': пустое название.', 400);
    const flag = FLAGS.has(r && r.flag) ? r.flag : 'normal';
    const num = r && r.numeric_value;
    return {
      id: r && r.id != null ? Number(r.id) : null,
      parameter,
      value: r && r.value != null ? String(r.value) : null,
      numeric_value: Number.isFinite(num) ? num : null,
      unit: r && r.unit ? String(r.unit) : null,
      reference_range: r && r.reference_range ? String(r.reference_range) : null,
      ref_low: Number.isFinite(r && r.ref_low) ? r.ref_low : null,
      ref_high: Number.isFinite(r && r.ref_high) ? r.ref_high : null,
      flag,
    };
  });

  // EASYMED_REVIEW lab-diagnostics-3 — правка строки — это НОВЫЙ ручной ввод:
  // подпись снимается, источник становится 'manual', автор и время — того, кто
  // правил. Раньше UPDATE их не трогал: изменённое выданное число оставалось
  // «проверенным» (бот и карта показывали его пациенту), а исправленное руками
  // число прибора — с пометкой «прибор» и без автора.
  const upd = db.prepare(`UPDATE lab_results SET
      parameter=@parameter, value=@value, numeric_value=@numeric_value, unit=@unit,
      reference_range=@reference_range, ref_low=@ref_low, ref_high=@ref_high,
      flag=@flag, notes=@notes,
      verified_by=NULL, verified_at=NULL, source='manual',
      entered_by=@entered_by, entered_at=strftime('%Y-%m-%dT%H:%M:%SZ','now')
    WHERE id=@id AND visit_service_id=@vs`);
  const updNotes = db.prepare('UPDATE lab_results SET notes=@notes WHERE id=@id AND visit_service_id=@vs');
  // Только единица и норма (лаборант вписал их в пустое поле листа): число и
  // его источник — прибор или человек — остаются как были.
  const updRef = db.prepare(`UPDATE lab_results SET unit=@unit, reference_range=@reference_range,
      ref_low=@ref_low, ref_high=@ref_high WHERE id=@id AND visit_service_id=@vs`);
  const getRow = db.prepare('SELECT * FROM lab_results WHERE id=? AND visit_service_id=?');
  const ins = db.prepare(`INSERT INTO lab_results
      (visit_service_id, parameter, value, numeric_value, unit, reference_range, ref_low, ref_high, flag, notes, entered_by)
    VALUES (@vs, @parameter, @value, @numeric_value, @unit, @reference_range, @ref_low, @ref_high, @flag, @notes, @entered_by)`);
  const setStatus = db.prepare("UPDATE visit_services SET status='resulted' WHERE id=?");
  // Заказ, в котором что-то поменялось, снова идёт на «Проверить и выдать»
  // ЦЕЛИКОМ: бот отдаёт пациенту строки с verified_at, и подпись на остальных
  // выдала бы ему половину бланка как проверенную. «Проверить и выдать»
  // подписывает все строки заказа заново.
  const unverify = db.prepare(
    'UPDATE lab_results SET verified_by=NULL, verified_at=NULL WHERE visit_service_id=? AND verified_at IS NOT NULL');

  // «Сохранить всё» шлёт заново и нетронутые строки, а единицу и норму берёт
  // не из сохранённой строки, а из НАСТРОЕК показателя (refFor/wsRowPayload в
  // laboratory.js). В строке прибора там другое: своя единица прибора, если у
  // показателя её нет; свой диапазон прибора, если у клиники нормы нет; норма
  // текстом против диапазона; «–5» у старых строк вместо «≤ 5». Сравнивать их
  // буквально — значит возвращать выданный заказ на проверку, когда никто
  // ничего не трогал. Поэтому:
  //  - правка — это другое ЧИСЛО или ФЛАГ (пустое и NULL — одно и то же);
  //  - пустая единица/норма из листа значит «не знаю»: сохранённую не стираем;
  //  - непустая заменяет сохранённую вместе с правкой числа, а без неё — только
  //    там, где в строке было пусто (лаборант вписал в пустое поле).
  const txt = (v) => String(v == null ? '' : v).trim();
  const hasNorm = (r) => txt(r.reference_range) !== '' || r.ref_low != null || r.ref_high != null;
  const done = order.status === 'completed';

  let inserted = 0, updated = 0;
  db.transaction(() => {
    for (const row of clean) {
      const p = { ...row, vs: vsId, notes, entered_by: enteredBy };
      if (row.id) {
        // Правку строки ограничиваем ЭТОЙ услугой: id приходит от клиента, и
        // без привязки к vsId им можно было бы переписать чужой результат.
        const old = getRow.get(row.id, vsId);
        if (old) {
          const measured = txt(old.value) !== txt(row.value) || old.flag !== row.flag;
          const takeUnit = txt(row.unit) !== '' && (measured || txt(old.unit) === '');
          const takeNorm = hasNorm(row) && (measured || !hasNorm(old));
          const q = {
            ...p,
            unit: takeUnit ? row.unit : old.unit,
            reference_range: takeNorm ? row.reference_range : old.reference_range,
            ref_low: takeNorm ? row.ref_low : old.ref_low,
            ref_high: takeNorm ? row.ref_high : old.ref_high,
          };
          if (measured) { upd.run(q); updated++; continue; }
          // Число не менялось — строку прибора ручной не делаем. Вписанная в
          // пустое поле единица или норма меняет бланк: её пишем (и заказ снова
          // идёт на проверку), остальное не трогаем — «Сохранить всё» шлёт
          // заново и выданные заказы визита.
          if (takeUnit || takeNorm) { updRef.run(q); updated++; }
          // Комментарий лаборатории (в бланк он не печатается) до выдачи
          // правится как раньше; у выданного заказа его не трогаем — лист
          // пациента шлёт заключение пустым.
          if (!done && old.notes !== notes) updNotes.run(p);
          continue;
        }
        // Строки с таким id в этой услуге нет — заводим новую, а не молча
        // теряем введённое лаборантом значение.
      }
      ins.run(p);
      inserted++;
    }
    // Выданный заказ возвращается на проверку только если в нём что-то
    // действительно поменялось; до выдачи сохранение, как и раньше, переводит
    // услугу в «resulted».
    if (inserted || updated) unverify.run(vsId);
    if (inserted || updated || !done) setStatus.run(vsId);
  })();

  return { visit_service_id: vsId, inserted, updated, saved: inserted + updated };
}
