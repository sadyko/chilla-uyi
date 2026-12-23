// EMP_SCHED_MODE_V1 — как врач принимает: по записи или живой очередью.
//
// Хранится в users.scheduling_mode. Значений два, и одно из них — умолчание:
// 'schedulable' (по записи, расписание) и 'live_queue' (живая очередь).
//
// Пустое поле значит «по записи», и это НЕ мелочь: у большинства врачей оно
// никогда не заполнялось, и если считать пустоту живой очередью, половина
// клиники внезапно окажется без расписания. Правило вынесено сюда, потому что
// то же самое выражение уже стояло в мастере визита в двух местах — а
// разойдись они, врач в одном окне принимал бы по записи, в другом живой
// очередью.
export const SCHEDULABLE = 'schedulable';
export const LIVE_QUEUE = 'live_queue';

export function schedulingMode(user) {
    const m = user && user.scheduling_mode;
    return m === LIVE_QUEUE ? LIVE_QUEUE : SCHEDULABLE;
}

export function isLiveQueue(user) {
    return schedulingMode(user) === LIVE_QUEUE;
}

// Подпись для списков. Для НЕ врача возвращает '' — приём услуг к кассиру или
// администратору не относится, и «По записи» в его строке был бы неправдой.
export function schedulingLabel(user) {
    if (!user || !(user.is_doctor || user.staff_type === 'doctor')) return '';
    return isLiveQueue(user) ? 'Живая очередь' : 'По записи';
}
