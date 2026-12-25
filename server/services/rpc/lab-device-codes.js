// LIS_DEVICE_CODES_V1 — «что этот прибор уже присылал».
//
// Коды каналов приходится проставлять в каждой панели, и набирать их руками —
// значит угадывать: лаборант пишет «HGB», а BC-5300 шлёт «HGB_B», и расхождение
// обнаруживается только на следующей пробирке, в виде результата, застрявшего
// в лотке. Шестьдесят шесть панелей так не настроить.
//
// Но угадывать и не нужно: каждое сообщение сохранено целиком, а значит коды
// УЖЕ ЛЕЖАТ В БАЗЕ. Отсюда и порядок работы, который советует инструкция:
// прогнать одну пробирку, посмотреть, как прибор назвал анализы, и выбрать из
// присланного — вместо того чтобы вспоминать.
//
// Разбираем тем же parseMessage, что и приём. Своя «быстрая» выборка кодов
// регуляркой разошлась бы с настоящим разбором на первом же приборе с
// нестандартными разделителями — и подсказала бы код, которого приём не видит.

import { parseMessage } from '../../lis/hl7.js';
import { LAB_DEVICE_ROLES, holdsAnyRole } from '../../../public/js/shared/lab-access.js';   // LAB_ACCESS_V1

class RpcError extends Error {
  constructor(msg, status = 400) { super(msg); this.status = status; }
}

// Сколько сообщений просматриваем. Коды повторяются из пробы в пробу, так что
// несколько сотен последних описывают прибор полностью; читать всю историю ради
// списка из двадцати мнемоник незачем.
const SCAN_LIMIT = 400;

export function labDeviceCodes(db, args, user) {
  // Роли — вместе с дополнительными, как у lab_devices_list и у панелей: иначе
  // совместитель с доп. ролью «lab» правит панели, а подсказка кодов у него пуста.
  if (!holdsAnyRole(user, LAB_DEVICE_ROLES)) throw new RpcError('Доступ только лаборатории.', 403);

  const device = String((args && args.device) || '').trim();
  const rows = device
    ? db.prepare(`SELECT device, raw, received_at FROM lab_device_messages
                   WHERE device = ? ORDER BY id DESC LIMIT ?`).all(device, SCAN_LIMIT)
    : db.prepare(`SELECT device, raw, received_at FROM lab_device_messages
                   ORDER BY id DESC LIMIT ?`).all(SCAN_LIMIT);

  // Код → что про него известно. Пример значения нужен не для красоты: по нему
  // видно, тот ли это анализ. «WBC 6.2» и «WBC 0.350» — разные вещи, и второе
  // означает, что прибор шлёт доли, а не проценты.
  const byCode = new Map();
  for (const r of rows) {
    const parsed = parseMessage(r.raw);
    if (!parsed.ok) continue;
    for (const obs of parsed.observations) {
      const code = String(obs.code || '').trim();
      if (!code) continue;
      const key = code.toUpperCase();
      let e = byCode.get(key);
      if (!e) {
        e = { code, name: obs.name || '', devices: new Set(), seen: 0, sample: '', unit: '', last_at: null };
        byCode.set(key, e);
      }
      e.seen++;
      e.devices.add(r.device || '—');
      if (!e.sample && obs.value) { e.sample = obs.value; e.unit = obs.unit || ''; }
      if (!e.last_at || r.received_at > e.last_at) e.last_at = r.received_at;
    }
  }

  // Какие коды уже где-то назначены — чтобы не присвоить один и тот же канал
  // двум показателям и не гадать, в какой из них ляжет результат.
  const used = new Set(
    db.prepare("SELECT UPPER(code) c FROM lab_panel_analytes WHERE COALESCE(code,'') <> ''")
      .all().map((x) => x.c));
  const overridden = new Set(
    db.prepare('SELECT UPPER(device_code) c FROM lab_device_map').all().map((x) => x.c));

  const codes = [...byCode.values()]
    .map((e) => ({
      code: e.code,
      name: e.name,
      devices: [...e.devices],
      seen: e.seen,
      sample: e.sample,
      unit: e.unit,
      last_at: e.last_at,
      assigned: used.has(e.code.toUpperCase()) || overridden.has(e.code.toUpperCase()),
    }))
    .sort((a, b) => (a.assigned - b.assigned) || b.seen - a.seen || a.code.localeCompare(b.code));

  return { scanned: rows.length, codes };
}
