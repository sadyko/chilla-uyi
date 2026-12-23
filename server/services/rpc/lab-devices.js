// LIS_DEVICES_V1 — «Анализаторы»: какие приборы на связи и что они присылают.
//
// Экран отвечает на один вопрос, который в лаборатории задают каждый день:
// «прибор ещё шлёт?». Без него молчащий анализатор НЕВИДИМ — результатов
// просто нет, и это выглядит ровно как «сегодня не назначали анализы». Так
// можно потерять день, а то и три.
//
// Поэтому главное здесь не список, а ТИШИНА: сколько прошло с последнего
// сообщения и чем кончались последние. Список приборов — следствие.

import { LAB_DEVICE_ROLES, holdsAnyRole } from '../../../public/js/shared/lab-access.js';   // LAB_ACCESS_V1

class RpcError extends Error {
  constructor(msg, status = 400) { super(msg); this.status = status; }
}

// LAB_ACCESS_V1 — список ролей общий с экраном, дополнительные роли считаются.
function requireLab(user) {
  if (!holdsAnyRole(user, LAB_DEVICE_ROLES)) throw new RpcError('Доступ только лаборатории.', 403);
}

// Порог тишины. Прибор молчит ночью и в выходные — это норма, поэтому не
// минуты и не часы работы, а сутки: столько клиника точно сдаёт анализы.
const QUIET_HOURS = 24;

export function labDevicesList(db, _args, user) {
  requireLab(user);

  const devices = db.prepare(`
    SELECT d.id, d.name, d.peer, d.messages, d.last_seen_at, d.created_at
      FROM lab_devices d
     ORDER BY d.last_seen_at IS NULL, d.last_seen_at DESC`).all();

  // Исходы за последние сутки — по ним видно не «работает/не работает», а КАК
  // работает: прибор может исправно слать и при этом всё класть мимо заказов,
  // если на пробирках не те этикетки.
  const outcomes = db.prepare(`
    SELECT device, status, COUNT(*) n
      FROM lab_device_messages
     WHERE received_at >= strftime('%Y-%m-%dT%H:%M:%SZ','now','-1 day')
     GROUP BY device, status`).all();

  const byDevice = new Map();
  for (const o of outcomes) {
    const e = byDevice.get(o.device) || { applied: 0, unmatched: 0, unmapped: 0, rejected: 0 };
    e[o.status] = o.n;
    byDevice.set(o.device, e);
  }

  const openByDevice = new Map(
    db.prepare(`SELECT device, COUNT(*) n FROM lab_device_messages
                 WHERE resolved_at IS NULL GROUP BY device`).all().map((r) => [r.device, r.n]));

  const nowMs = Date.now();
  return {
    quiet_hours: QUIET_HOURS,
    devices: devices.map((d) => {
      const seen = d.last_seen_at ? Date.parse(d.last_seen_at) : null;
      const hours = seen ? Math.floor((nowMs - seen) / 3600000) : null;
      return {
        ...d,
        hours_silent: hours,
        // Признак считается на СЕРВЕРЕ: иначе два экрана (список и будущий
        // значок) однажды разойдутся в том, что считать молчанием.
        quiet: hours == null || hours >= QUIET_HOURS,
        today: byDevice.get(d.name) || { applied: 0, unmatched: 0, unmapped: 0, rejected: 0 },
        open: openByDevice.get(d.name) || 0,
      };
    }),
  };
}

// Переопределения «код прибора → код анализа». Нужны, когда прибор называет
// анализ не так, как панель, а менять панель нельзя — её коды уже совпадают с
// другим прибором.
export function labDeviceMapList(db, _args, user) {
  requireLab(user);
  return {
    rows: db.prepare(`SELECT id, device, device_code, analyte_code, created_at
                        FROM lab_device_map ORDER BY device, device_code`).all(),
  };
}

export function labDeviceMapSave(db, args, user) {
  requireLab(user);
  const a = args || {};
  const device = String(a.device || '').trim();
  const deviceCode = String(a.device_code || '').trim().toUpperCase();
  const analyteCode = String(a.analyte_code || '').trim().toUpperCase();
  if (!deviceCode) throw new RpcError('Укажите код прибора.', 400);
  if (!analyteCode) throw new RpcError('Укажите код показателя в панели.', 400);

  // Пустой device означает «для любого прибора»: так правило заводится один
  // раз, когда одинаково ошибаются все модели одного производителя.
  const id = Number(a.id) || 0;
  if (id) {
    db.prepare('UPDATE lab_device_map SET device = ?, device_code = ?, analyte_code = ? WHERE id = ?')
      .run(device, deviceCode, analyteCode, id);
    return { id };
  }
  const dup = db.prepare('SELECT id FROM lab_device_map WHERE device = ? AND UPPER(device_code) = ?')
    .get(device, deviceCode);
  if (dup) throw new RpcError(`Для «${deviceCode}» правило уже есть.`, 400);
  const row = db.prepare(`INSERT INTO lab_device_map (device, device_code, analyte_code)
                          VALUES (?,?,?) RETURNING id`).get(device, deviceCode, analyteCode);
  return { id: row.id };
}

export function labDeviceMapDelete(db, args, user) {
  requireLab(user);
  const id = Number(args && args.id);
  if (!Number.isInteger(id) || id <= 0) throw new RpcError('id обязателен.', 400);
  db.prepare('DELETE FROM lab_device_map WHERE id = ?').run(id);
  return { ok: true };
}
