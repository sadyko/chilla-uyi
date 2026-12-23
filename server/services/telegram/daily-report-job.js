// DAILY_REPORT_V1 — когда отправлять итог дня.
//
// Задача выглядит тривиальной ровно до первого перезапуска сервера. Три
// ловушки, из-за которых «раз в сутки в 20:00» обычно работает неправильно:
//
//   1. setInterval(24 часа) отсчитывает от СТАРТА ПРОЦЕССА, а не от часов.
//      Сервер перезапустили в 11:40 — отчёт начнёт приходить в 11:40.
//   2. Проверка «сейчас ровно 20:00» промахивается: тик может прийти в 20:00:59
//      или не прийти вовсе, если машина спала. День молча пропадает.
//   3. Без отметки «за какой день уже слали» перезапуск в 20:05 шлёт второй
//      отчёт, а перезапуск каждые десять минут — шесть отчётов за вечер.
//
// Поэтому: часто проверяем условие «местное время >= часа отправки И за этот
// местный день ещё не слали», а отметку храним в базе (telegram_settings.
// daily_report_last_day). Условие «>=», а не «==», поэтому пропущенный тик
// не теряет день: отчёт уйдёт на следующей проверке. Отметка в базе, а не в
// памяти, поэтому перезапуск ничего не дублирует.

import { sendMessage } from './api.js';
import { getDecryptedToken } from './settings.js';
import { collectDailyReport, formatDailyReport } from './daily-report.js';
import { today } from '../domain/day.js';

// Проверяем каждые пять минут. Чаще незачем — отчёт не срочный; реже значит,
// что после ночного перезапуска вчерашний отчёт придёт с заметной задержкой.
const CHECK_MS = 5 * 60 * 1000;

// Chat ID у Telegram — строка цифр, у групп с минусом. Всё остальное («@name»,
// ссылка, мусор из формы) — это «не настроено», а не повод падать.
export function validChatId(v) {
  const s = String(v || '').trim();
  return /^-?\d+$/.test(s) ? s : '';
}

// Местный час клиники. Берём из той же функции, что считает местные сутки во
// всех отчётах, — чтобы «день» значил одно и то же везде.
function localHourNow(db) {
  const r = db.prepare("SELECT CAST(strftime('%H', 'now', 'localtime') AS INTEGER) h").get();
  return r ? r.h : new Date().getHours();
}

// Пора ли слать. Вынесено отдельной чистой функцией: у «раз в сутки» нет
// способа проверить себя вручную, не подождав сутки.
export function shouldSend({ enabled, chatId, hour, lastDay, nowHour, todayStr }) {
  if (!enabled) return false;
  if (!validChatId(chatId)) return false;          // некуда слать
  if (lastDay === todayStr) return false;          // за сегодня уже слали
  return nowHour >= hour;
}

export async function runDailyReportOnce(db, deps = {}) {
  const row = db.prepare('SELECT * FROM telegram_settings WHERE id = 1').get();
  if (!row || !row.enabled) return { sent: false, why: 'бот выключен' };

  const todayStr = today(db);
  const ok = shouldSend({
    enabled: row.daily_report_enabled === 1,
    chatId: row.daily_report_chat_id,
    hour: Number(row.daily_report_hour),
    lastDay: row.daily_report_last_day,
    nowHour: localHourNow(db),
    todayStr,
  });
  if (!ok) return { sent: false, why: 'ещё не время или уже отправлено' };

  let token = '';
  try { token = getDecryptedToken(db); } catch { return { sent: false, why: 'токен не читается' }; }
  if (!token) return { sent: false, why: 'токен не задан' };

  const text = formatDailyReport(collectDailyReport(db, todayStr));

  // Отметку ставим ПОСЛЕ успешной отправки: упавшая отправка не должна
  // «съедать» день — иначе один сбой связи молча стоит отчёта.
  const send = deps.send || sendMessage;
  await send(token, row.daily_report_chat_id, text, {}, deps);
  db.prepare('UPDATE telegram_settings SET daily_report_last_day = ? WHERE id = 1').run(todayStr);
  return { sent: true, day: todayStr, text };
}

export function startDailyReportJob(db) {
  const tick = () => {
    runDailyReportOnce(db).then((r) => {
      if (r && r.sent) console.log('[daily-report] отправлен за', r.day);
    }).catch((e) => {
      // Сбой отправки не должен ронять сервер и не должен терять день: отметка
      // не поставлена, значит следующая проверка попробует снова.
      console.warn('[daily-report]', (e && e.message) || e);
    });
  };
  // Первая проверка — не сразу: при старте база ещё мигрируется, а сервер
  // поднимает порты. Минута задержки ничего не стоит и снимает гонку.
  setTimeout(tick, 60 * 1000).unref?.();
  return setInterval(tick, CHECK_MS).unref?.();
}
