// UPDATER_V1 — a PC that stays on switches versions only in this quiet half hour.
// (A PC that was off updates at start-up instead, before the server runs.)
export const WINDOW_START_MIN = 7 * 60 + 30;
export const WINDOW_END_MIN = 8 * 60;

export function inMorningWindow(date) {
  const m = date.getHours() * 60 + date.getMinutes();
  return m >= WINDOW_START_MIN && m < WINDOW_END_MIN;
}

export function localDay(date) {
  const p = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())}`;
}
