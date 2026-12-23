// LIS_INGEST_V1 — что Easy-Med делает с пришедшим результатом.
//
// Одно сообщение — одна транзакция. Либо всё сложилось, либо не изменилось
// ничего; ответ прибору уходит ТОЛЬКО после фиксации (см. mllp-server.js).
//
// Главное свойство (D3 спеки): машина ПЕЧАТАЕТ, подписывает человек.
// Приём ставит заказу статус 'resulted' — это существующий шаг «Проверить и
// выдать», — и никогда не заполняет verified_by/verified_at. Худшее, что может
// сделать враждебное или сломанное сообщение, — положить неверные числа перед
// человеком, чья работа в том и состоит, чтобы их проверить. Это ограничение
// снимать нельзя ни ради удобства, ни ради скорости.

import { parseMessage } from './hl7.js';
import { pickOrderId, rejectReason } from '../../public/js/shared/lab-sample-id.js';

const nowSql = "strftime('%Y-%m-%dT%H:%M:%SZ','now')";

// Исходы, которые видит вызывающий. 'stored' значит «записано в лоток» — для
// прибора это успех: результат у нас и не потеряется.
const STORED = (status, detail, extra = {}) => ({ ok: true, status, detail, ...extra });

// OBX-11: пишем только окончательные (F) и те, где статус не указан вовсе.
// Предварительный (P) и неполученный (X) попадают в лоток, но не в бланк:
// предварительное число, подписанное врачом как результат, — это неверный
// результат с подписью.
const isFinal = (s) => !s || s === 'F' || s === 'C';

// Флаг прибора → наш. LL/HH/AA — паника: они и зажигают счётчик критических
// результатов на дашборде, который уже существует.
const DEVICE_FLAG = { N: 'normal', '': 'normal', L: 'low', H: 'high', LL: 'critical', HH: 'critical', AA: 'critical' };

function flagFromRange(num, low, high) {
  if (num == null || !Number.isFinite(num)) return null;
  if (low != null && num < low) return 'low';
  if (high != null && num > high) return 'high';
  if (low == null && high == null) return null;
  return 'normal';
}

// Числовое значение — только когда прибор назвал строку числовой (OBX-2 = NM)
// И текст действительно число. «<0.01» и «>1000» остаются ТЕКСТОМ с пустым
// numeric_value: это не «ноль» и не «тысяча», это «вне диапазона измерения»,
// и превратив их в число, мы соврали бы в обе стороны.
function numericOf(valueType, value) {
  if (valueType && valueType.toUpperCase() !== 'NM') return null;
  const t = String(value).trim().replace(',', '.');
  if (!/^[+-]?\d+(\.\d+)?$/.test(t)) return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}

// Панель заказа: visit_services → services → lab_panels.service_id.
function panelFor(db, visitServiceId) {
  return db.prepare(`
    SELECT p.* FROM visit_services vs
      JOIN lab_panels p ON p.service_id = vs.service_id AND p.active = 1
     WHERE vs.id = ?`).get(visitServiceId) || null;
}

// Код прибора → анализ панели. Порядок важен: ручная настройка побеждает
// совпадение по коду, иначе переопределить ошибочное совпадение было бы нечем.
function analyteFor(db, panel, device, code) {
  const override = db.prepare(
    'SELECT analyte_code FROM lab_device_map WHERE device IN (?, \'\') AND UPPER(device_code) = UPPER(?) ORDER BY device DESC LIMIT 1')
    .get(device || '', code);
  const wanted = (override && override.analyte_code) || code;
  if (!panel) return null;
  return db.prepare(
    'SELECT * FROM lab_panel_analytes WHERE panel_id = ? AND UPPER(code) = UPPER(?) AND active = 1')
    .get(panel.id, wanted) || null;
}

function rememberDevice(db, name, peer) {
  db.prepare(`INSERT INTO lab_devices (name, peer, model, messages, last_seen_at)
              VALUES (?,?,?,1,${nowSql})
              ON CONFLICT(name) DO UPDATE SET peer = excluded.peer,
                messages = messages + 1, last_seen_at = ${nowSql}`)
    .run(name, peer || '', name);
}

// Запись одного наблюдения в бланк. Возвращает код анализа, если он не лёг.
function writeObservation(db, vsId, panel, device, obs) {
  const analyte = analyteFor(db, panel, device, obs.code);
  if (!analyte) return obs.code;

  // D6 — имя и единица берутся из ПАНЕЛИ, а не с провода. В карте пациента и
  // в печатном бланке стоит «Лейкоциты (WBC)» и «10^9/л», а не Mindray'евское
  // «WBC» и «10*9/L»: отчёт клиники остаётся на одном языке.
  const parameter = analyte.name || analyte.code || obs.code;
  const unit = analyte.unit || obs.unit || '';

  const num = numericOf(obs.valueType, obs.value);

  // D5 — диапазоны принадлежат КЛИНИКЕ, а не прибору: они зависят от метода и
  // от того, на чём лаборатория считает. Прибор используется только там, где
  // у клиники диапазона нет.
  const hasClinicRange = analyte.ref_low != null || analyte.ref_high != null;
  const flag = (hasClinicRange ? flagFromRange(num, analyte.ref_low, analyte.ref_high) : null)
    || DEVICE_FLAG[obs.flag] || (obs.flag ? 'abnormal' : 'normal');

  const refRange = hasClinicRange
    ? [analyte.ref_low, analyte.ref_high].map((v) => (v == null ? '' : v)).join('–')
    : (obs.range || '');

  // D8 — повторный прогон пробирки ОБНОВЛЯЕТ строку, а не добавляет вторую:
  // иначе бланк показал бы два разных гемоглобина и не сказал, какой верный.
  const existing = db.prepare(
    'SELECT id FROM lab_results WHERE visit_service_id = ? AND parameter = ?').get(vsId, parameter);
  if (existing) {
    db.prepare(`UPDATE lab_results SET value = ?, numeric_value = ?, unit = ?, reference_range = ?,
                  ref_low = ?, ref_high = ?, flag = ?, source = 'analyzer', entered_at = ${nowSql}
                WHERE id = ?`)
      .run(obs.value, num, unit, refRange, analyte.ref_low, analyte.ref_high, flag, existing.id);
  } else {
    // entered_by остаётся NULL: строку завёл не пользователь, и подставить
    // сюда чьё-то имя значило бы испортить служебный след — потом не докажешь,
    // кто на самом деле набирал.
    db.prepare(`INSERT INTO lab_results (visit_service_id, parameter, value, numeric_value, unit,
                  reference_range, ref_low, ref_high, flag, entered_by, source)
                VALUES (?,?,?,?,?,?,?,?,?,NULL,'analyzer')`)
      .run(vsId, parameter, obs.value, num, unit, refRange, analyte.ref_low, analyte.ref_high, flag);
  }
  return null;
}

// Приём одного сообщения. `forceVisitServiceId` — ручная привязка из лотка.
export function ingestMessage(db, { raw, peer = '', forceVisitServiceId = null } = {}) {
  const parsed = parseMessage(raw);
  const device = (parsed.device || '').trim() || (peer ? `Анализатор ${peer}` : 'Анализатор');

  const run = db.transaction(() => {
    rememberDevice(db, device, peer);

    // Не разобралось — в лоток как 'rejected' и ОТКАЗ прибору: пусть пришлёт
    // ещё раз. Молча проглотить непонятое сообщение — худший исход из всех.
    if (!parsed.ok) {
      db.prepare(`INSERT INTO lab_device_messages (device, peer, raw, status, detail)
                  VALUES (?,?,?,'rejected',?)`).run(device, peer, raw, parsed.reason || 'не разобрано');
      return { ok: false, status: 'rejected', detail: parsed.reason || 'не разобрано', controlId: parsed.controlId };
    }

    const vsId = forceVisitServiceId != null ? Number(forceVisitServiceId) : pickOrderId(parsed.candidates);
    const sampleId = (parsed.candidates || [])[0] || '';

    const vs = vsId ? db.prepare('SELECT * FROM visit_services WHERE id = ?').get(vsId) : null;
    if (!vs) {
      const detail = vsId ? `заказ ${vsId} не найден` : rejectReason(parsed.candidates);
      db.prepare(`INSERT INTO lab_device_messages (device, peer, raw, sample_id, status, detail)
                  VALUES (?,?,?,?,'unmatched',?)`).run(device, peer, raw, sampleId, detail);
      // Для прибора это УСПЕХ: результат сохранён у нас и ждёт лаборанта.
      return STORED('unmatched', detail, { controlId: parsed.controlId });
    }

    const panel = panelFor(db, vs.id);
    const unmapped = [];
    let written = 0;
    for (const obs of parsed.observations) {
      if (!isFinal(obs.status)) continue;
      const miss = writeObservation(db, vs.id, panel, device, obs);
      if (miss) unmapped.push(miss); else written++;
    }

    // D3 — только до «Проверить и выдать». Уже выданный результат не
    // переоткрываем: подпись человека снимать автоматически нельзя.
    if (written && vs.status !== 'completed') {
      db.prepare("UPDATE visit_services SET status = 'resulted' WHERE id = ?").run(vs.id);
    }

    const status = unmapped.length ? 'unmapped' : 'applied';
    const detail = unmapped.length
      ? `не найдены в панели: ${unmapped.join(', ')}`
      : `записано показателей: ${written}`;
    db.prepare(`INSERT INTO lab_device_messages (device, peer, raw, sample_id, visit_service_id, status, detail,
                  resolved_at) VALUES (?,?,?,?,?,?,?, CASE WHEN ? = 'applied' THEN ${nowSql} ELSE NULL END)`)
      .run(device, peer, raw, sampleId, vs.id, status, detail, status);

    return STORED(status, detail, { controlId: parsed.controlId, visitServiceId: vs.id, written });
  });

  return run();
}
